package com.aus.notelikeus.data.guest

import com.aus.notelikeus.data.attachments.ATTACHMENT_PENDING_PREFIX
import com.aus.notelikeus.data.attachments.AttachmentLocalStorage
import com.aus.notelikeus.data.attachments.AttachmentStagingStore
import com.aus.notelikeus.data.attachments.GUEST_STAGING_OWNER
import com.aus.notelikeus.data.attachments.decodeAttachments
import com.aus.notelikeus.data.attachments.isFileAttachment
import com.aus.notelikeus.data.attachments.isPendingAttachment
import com.aus.notelikeus.data.attachments.isR2Attachment
import com.aus.notelikeus.data.local.entity.ParkedGuestNote
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.data.sync.NoteSyncStateStore
import com.aus.notelikeus.data.sync.SignedOutAccountVault
import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.domain.platform.PlatformWidgetManager
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.platform.SyncCoordinator
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.util.AppLog
import com.aus.notelikeus.util.DateUtils
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Android's production guest-adoption state machine (`docs/GUEST_ADOPTION.md`).
 *
 * ## Ownership model
 *
 * One live library (the Room tables the UI and sync engine read) plus the `parked_guest_*` tables
 * for the guest library while an account is active. The durable [GuestAdoptionState] records which
 * owner the live tables belong to and any transition in flight; the legacy `DatasetEpochAuthority`
 * / `LocalCommitGate.isolate` boundary is the only epoch protocol, so this never mixes with the
 * test-only `GuestLibraryStore` protocol.
 *
 * ## Transitions
 *
 * Every transition writes its intent to [GuestAdoptionStore] **before** crossing the epoch
 * boundary, moves rows in one Room transaction, clears the departing owner's sync state / pending
 * queue / caches, and completes the epoch. Recovery uses the intent plus the live/parked row state:
 * a crash between intent and row switch retries the switch; a crash after the row switch never
 * repeats it. Until recovery finishes, the coordinator reports [isBlockingNow] so
 * `LocalCommitGate` refuses account-owned commits and every sync entry point refuses to run.
 *
 * ## Sign-in, choice, sign-out
 *
 *  - Auth alone moves nothing. [onSignedIn] parks guest rows out of the live tables (so account
 *    download cannot upload or display them), clears guest sync state, restores this account's
 *    armed sealed work, and exposes an [offer] when the parked guest set is undecided for this
 *    account.
 *  - Account sync stays gated while [offer] is non-null. "Import" copies the parked set into the
 *    account as new ids and clears the parked rows in one transaction; "Keep separate" records the
 *    decision for account + fingerprint; "Not now" records nothing and only opens this session's
 *    gate, so the question returns at the next sign-in or process start.
 *  - Sign-out seals the departing account's unsynced work (unless it is being deleted), evacuates
 *    the live account rows and restores the parked guest rows in one transaction, rotates the
 *    epoch, and re-arms the guest's reminders/widget.
 */
/**
 * One class owns the whole owner state machine on purpose: splitting transitions, recovery and
 * import across helpers would make the fail-closed ordering harder to audit. The constructor takes
 * the platform collaborators directly so production DI and tests wire the same object.
 */
@Suppress("LargeClass", "LongParameterList")
internal class GuestAdoptionCoordinator(
    private val rows: GuestAdoptionRows,
    private val store: GuestAdoptionStore,
    private val syncStateStore: NoteSyncStateStore,
    /**
     * Resolved lazily because the sync coordinator's own flush/scheduling gate consults this
     * coordinator, so an eager constructor dependency would be a cycle in production DI.
     */
    private val syncCoordinatorProvider: () -> SyncCoordinator,
    private val vault: SignedOutAccountVault,
    private val staging: AttachmentStagingStore,
    private val localStorage: AttachmentLocalStorage,
    private val reminderManager: ReminderManager,
    private val widgetManager: PlatformWidgetManager,
    private val sessionUidProvider: () -> String?,
    private val clearInMemoryState: suspend () -> Unit,
    private val clearStagingCache: suspend () -> Unit = {},
    private val clearAccountScopedPreferences: suspend () -> Unit = {},
    /**
     * Queues imported notes for upload using the originating dataset token captured with the
     * import's commit. Fenced so an account boundary that lands after the commit refuses stale
     * work instead of stamping it into the replacement dataset.
     */
    private val scheduleImportedNotes: suspend (List<Long>, LocalCommitToken) -> Unit = { _, _ -> },
    private val now: () -> Long = { DateUtils.currentTimeMillis() },
) : GuestAdoptionController {

    private val syncCoordinator: SyncCoordinator get() = syncCoordinatorProvider()

    private val workMutex = Mutex()
    private val _offer = MutableStateFlow<GuestAdoptionOffer?>(null)
    override val offer: StateFlow<GuestAdoptionOffer?> = _offer.asStateFlow()

    @Volatile
    private var initialized = false

    @Volatile
    private var failClosed = true
        set(value) {
            if (field != value) {
                field = value
                GuestAdoptionBlocking.notifyStateChanged()
            }
        }

    @Volatile
    private var transitionInFlight = false

    /**
     * True only when the live tables, the owner marker and the epoch agree on a settled owner.
     * Deliberately distinct from [transitionInFlight]: once a park/switch/restore has committed its
     * rows and owner, the coordinator's own sealed-vault restore is an account-owned local write and
     * must be allowed to pass the commit gate; external commits are safe from that same point too.
     */
    @Volatile
    private var settled = false
        set(value) {
            if (field != value) {
                field = value
                GuestAdoptionBlocking.notifyStateChanged()
            }
        }

    @Volatile
    private var intentPending = false
        set(value) {
            if (field != value) {
                field = value
                GuestAdoptionBlocking.notifyStateChanged()
            }
        }

    @Volatile
    private var liveOwner: GuestLiveOwner = GuestLiveOwner.Unknown

    @Volatile
    private var unattributedArchiveNotes: Int = 0

    /**
     * Restored account notes whose uploads were deferred because resolve's transition gate was
     * still closed (or an undecided guest offer is blocking account sync). Cleared when scheduled,
     * on the next resolve, or when a transition leaves the account.
     */
    private var deferredRestoredUploads: SignedOutAccountVault.RestoredLibrary? = null

    /** Not-now dismissals are per process and per guest set: the next sign-in asks again. */
    private var dismissedOfferKey: String? = null

    init {
        GuestAdoptionBlocking.install(
            { isBlockingNow() },
            { if (isBlockingNow()) null else liveOwner.ownerKey() },
        )
    }

    // ---- gates --------------------------------------------------------------------------------

    private fun isBlockingNow(): Boolean =
        !settled || failClosed || intentPending

    override fun hasPendingTransitionIntent(): Boolean = isBlockingNow()

    override fun quarantinedLegacyNoteCount(): Int = unattributedArchiveNotes

    override fun syncAllowed(uid: String?): Boolean {
        if (!initialized || transitionInFlight || isBlockingNow()) return false
        if (uid == null || sessionUidProvider() != uid) return false
        if (liveOwner != GuestLiveOwner.Account(uid)) return false
        if (_offer.value != null) return false
        return true
    }

    // ---- UI-facing choices --------------------------------------------------------------------

    override fun dismissGuestAdoptionOffer() {
        val current = _offer.value ?: return
        dismissedOfferKey = offerKey(current.accountUid, current.fingerprint)
        _offer.value = null
    }

    override suspend fun keepGuestNotesSeparate(): Result<Unit> = runCatching {
        workMutex.withLock {
            val accountUid = currentAccountUid()
            val currentOffer = currentOfferFor(accountUid)
            requireOwner(accountUid)
            val snapshot = rows.snapshotParked()
            if (snapshot.fingerprint != currentOffer.fingerprint) {
                updateOffer(liveOwnerState(), accountUid)
                throw GuestAdoptionException(
                    GuestAdoptionFailure.OFFER_CHANGED,
                    "Guest notes changed after the prompt opened",
                )
            }
            try {
                store.recordDecision(accountUid, currentOffer.fingerprint)
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                throw GuestAdoptionException(
                    GuestAdoptionFailure.DECISION_NOT_SAVED,
                    "Could not remember the choice; guest notes stay separate for now",
                    failure,
                )
            }
            _offer.value = null
            flushDeferredRestoredUploads()
        }
    }

    @Suppress("LongMethod")
    override suspend fun importGuestNotes(): Result<GuestImportResult> = runCatching {
        workMutex.withLock {
            val accountUid = currentAccountUid()
            val currentOffer = currentOfferFor(accountUid)
            requireOwner(accountUid)
            val snapshot = rows.snapshotParked()
            if (snapshot.fingerprint != currentOffer.fingerprint) {
                updateOffer(liveOwnerState(), accountUid)
                throw GuestAdoptionException(
                    GuestAdoptionFailure.OFFER_CHANGED,
                    "Guest notes changed after the prompt opened",
                )
            }
            val prepared = prepareGuestAttachments(snapshot, accountUid)
            var capturedToken: LocalCommitToken? = null
            val commit = try {
                LocalCommitGate.mutex.withLock {
                    if (sessionUidProvider() != accountUid || liveOwner != GuestLiveOwner.Account(accountUid)) {
                        throw GuestAdoptionException(
                            GuestAdoptionFailure.NOT_READY,
                            "Account changed before the guest notes could be imported",
                        )
                    }
                    rows.importParkedIntoAccount(currentOffer.fingerprint, prepared).also { committed ->
                        if (committed != null) {
                            // Captured while the gate is held and the account check above holds, so
                            // this token names the exact dataset the imports were committed into.
                            capturedToken = LocalCommitGate.captureCoherent { sessionUidProvider() }
                        }
                    }
                }
            } catch (failure: CancellationException) {
                cleanupPrepared(prepared, accountUid)
                throw failure
            } catch (failure: GuestAdoptionException) {
                cleanupPrepared(prepared, accountUid)
                throw failure
            } catch (failure: Exception) {
                cleanupPrepared(prepared, accountUid)
                throw GuestAdoptionException(
                    GuestAdoptionFailure.IMPORT_FAILED,
                    "Could not import the guest notes; they are still in guest mode",
                    failure,
                )
            }
            if (commit == null) {
                cleanupPrepared(prepared, accountUid)
                updateOffer(liveOwnerState(), accountUid)
                throw GuestAdoptionException(
                    GuestAdoptionFailure.OFFER_CHANGED,
                    "Guest notes changed while importing; review the updated set",
                )
            }
            bindPreparedAttachments(prepared, commit, accountUid)
            releaseGuestStagingAfterCommit(prepared)
            recordImportDecisionBestEffort(accountUid, currentOffer.fingerprint)

            // Open this session's sync gate before queueing the imported notes' uploads.
            _offer.value = null
            bestEffort("cancel guest reminder alarms") {
                cancelAlarms(GUEST_LIVE_OWNER_KEY, snapshot.noteIds)
            }
            bestEffort("arm imported reminders") {
                armReminders(rows.activeRemindersAmong(commit.newNoteIds))
            }
            val token = capturedToken ?: LocalCommitGate.captureCoherent { sessionUidProvider() }
            bestEffort("queue imported note uploads") { scheduleImportedNotes(commit.newNoteIds, token) }
            flushDeferredRestoredUploads()
            bestEffort("refresh widget") { widgetManager.refreshWidgets() }
            GuestImportResult(
                notesImported = commit.notesImported,
                picturesImported = commit.picturesImported,
                picturesSkipped = commit.picturesSkipped,
            )
        }
    }

    // ---- lifecycle: startup, sign-in, sync, sign-out -----------------------------------------

    override suspend fun recoverOnStartup(currentUid: String?) {
        resolve(currentUid ?: sessionUidProvider(), resetDismissed = true)
        flushDeferredRestoredUploads()
    }

    override suspend fun onSignedIn(uid: String): Result<Unit> = runCatching {
        // Re-authenticating the already-live account (e.g. "confirm it's you" before a destructive
        // action) is not a new sign-in: keep a Not-now dismissal for this session.
        val sameAccount = initialized && liveOwner == GuestLiveOwner.Account(uid)
        resolve(uid, resetDismissed = !sameAccount)
        flushDeferredRestoredUploads()
    }

    override suspend fun ensureReadyForSession(uid: String?): Boolean {
        if (uid == null) {
            if (needsSignedOutResolve()) {
                runCatching { resolve(null, resetDismissed = false) }
            }
            deferredRestoredUploads = null
            return false
        }
        val actualUid = sessionUidProvider()
        if (actualUid != uid) {
            // A stale caller (e.g. an already-running SyncWorker for another account) must never
            // move the live library to the uid named in its payload. Only the real session may
            // decide ownership; the caller will refuse its work once it sees the mismatch.
            AppLog.warn(TAG, "Refusing guest-library readiness for $uid while session is ${actualUid ?: "signed out"}")
            return false
        }
        val needsResolve = !initialized || intentPending || failClosed || transitionInFlight ||
            liveOwner != GuestLiveOwner.Account(uid)
        if (needsResolve) {
            val result = runCatching { resolve(uid, resetDismissed = false) }
            if (result.isFailure) {
                AppLog.warn(TAG, "Could not establish guest library readiness for $uid", result.exceptionOrNull())
                return false
            }
        }
        flushDeferredRestoredUploads()
        return syncAllowed(uid)
    }

    private fun needsSignedOutResolve(): Boolean =
        !initialized || intentPending || failClosed || liveOwner is GuestLiveOwner.Account

    override suspend fun prepareSignOut(uid: String, keepLocalWork: Boolean) {
        workMutex.withLock {
            check(!failClosed) { "Guest library state is not usable; restart the app" }
            val parkedCount = rows.parkedNoteCount()
            LocalCommitGate.mutex.withLock {
                if (keepLocalWork) vault.seal(uid) else vault.discard(uid)
                syncStateStore.setSignOutPending(true)
            }
            val loaded = store.loadState()
            val next = loaded.copy(intent = GuestTransitionIntent.restore(uid, parkedCount, keepLocalWork))
            deferredRestoredUploads = null
            settled = false
            try {
                persistState(next)
            } catch (failure: Exception) {
                bestEffort("discard seal after failed intent") { runCatching { vault.discard(uid) } }
                syncStateStore.setSignOutPending(false)
                settled = true
                throw failure
            }
        }
    }

    override suspend fun abortSignOut(uid: String, keepLocalWork: Boolean) {
        workMutex.withLock {
            if (syncCoordinator.isDatasetIsolationIncomplete()) return@withLock
            bestEffort("discard seal after failed sign-out") { runCatching { vault.discard(uid) } }
            syncStateStore.setSignOutPending(false)
            val loaded = store.loadState()
            val intent = loaded.intent
            if (intent != null && intent.kind == GuestTransitionIntent.RESTORE && intent.fromUid == uid) {
                persistState(loaded.copy(intent = null))
            }
            settled = true
        }
    }

    override suspend fun completeSignOut(uid: String) {
        workMutex.withLock {
            deferredRestoredUploads = null
            transitionInFlight = true
            settled = false
            try {
                val loaded = store.loadState()
                val existing = loaded.intent?.takeIf {
                    it.kind == GuestTransitionIntent.RESTORE && it.fromUid == uid
                }
                val state = if (existing != null) loaded else {
                    loaded.copy(intent = GuestTransitionIntent.restore(uid, rows.parkedNoteCount(), keepWork = true))
                        .also { persistState(it) }
                }
                val departingIds = rows.liveNoteIds()
                val after = restoreOnSignOut(uid, existing?.keepWork ?: true, state, existing, departingIds)
                _offer.value = null
                dismissedOfferKey = null
                liveOwner = after.owner
                intentPending = after.intent != null
                initialized = true
                failClosed = false
                settled = true
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                failClosed = true
                initialized = false
                intentPending = true
                settled = false
                _offer.value = null
                AppLog.warn(TAG, "Sign-out cleanup failed; durable intent kept for recovery", failure)
                throw failure
            } finally {
                transitionInFlight = false
            }
        }
    }

    // ---- resolution ---------------------------------------------------------------------------

    private suspend fun resolve(currentUid: String?, resetDismissed: Boolean) {
        workMutex.withLock {
            if (resetDismissed) dismissedOfferKey = null
            val previousDeferred = deferredRestoredUploads
            transitionInFlight = true
            settled = false
            try {
                var state = store.loadState()
                liveOwner = state.owner
                intentPending = state.intent != null
                unattributedArchiveNotes = state.unattributedArchive?.noteCount ?: 0
                if (state.intent != null) state = recoverIntent(state, currentUid)
                state = resolveLegacyPending(state, currentUid)
                state = resolveOwner(state, currentUid)
                val owner = state.owner
                liveOwner = owner
                // A recovered/cleared intent must stop blocking before the owner key is read, or
                // reconcileReminders below would be refused from binding/arming under the owner.
                intentPending = state.intent != null
                // A crash between an owner transition and its alarm/notification cancellation leaves
                // the departing owner recorded here. Sweep it while the gate is still closed and
                // before any reminder is re-armed or the live library is exposed; failed ids stay
                // durable for the next resolve/startup.
                state = sweepPendingAlarmCleanups(state, owner)
                // Rows, owner marker and epoch now agree; sealed-vault restoration is a settled
                // account-owned local write and must not be blocked by our own commit quarantine.
                settled = true
                failClosed = false
                val restored = if (owner is GuestLiveOwner.Account && currentUid == owner.uid) {
                    restoreSealedWork(owner.uid)
                } else {
                    null
                }
                updateOffer(state, currentUid)
                // Queue restored uploads only once the transition has fully settled and no offer
                // is blocking the session; the wrappers call flush after transitionInFlight clears.
                deferredRestoredUploads = when {
                    restored != null -> restored
                    owner is GuestLiveOwner.Account && currentUid == owner.uid -> previousDeferred
                    else -> null
                }
                reconcileReminders(owner)
                bestEffort("refresh widget") { widgetManager.refreshWidgets() }
                liveOwner = owner
                intentPending = state.intent != null
                initialized = true
                failClosed = false
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                failClosed = true
                initialized = false
                intentPending = true
                settled = false
                deferredRestoredUploads = null
                liveOwner = GuestLiveOwner.Unknown
                _offer.value = null
                AppLog.warn(TAG, "Guest library resolution failed closed", failure)
                throw failure
            } finally {
                transitionInFlight = false
            }
        }
    }

    @Suppress("CyclomaticComplexMethod")
    private suspend fun resolveLegacyPending(state: GuestAdoptionState, currentUid: String?): GuestAdoptionState {
        if (state.intent != null) return state
        val incomplete = syncCoordinator.isDatasetIsolationIncomplete()
        val pending = syncStateStore.isSignOutPending()
        if (!incomplete && !pending) return state

        if (incomplete && pending && currentUid != null) {
            return finishPendingIsolationWithSession(state, currentUid)
        }

        if (incomplete || (pending && currentUid == null)) {
            return finishLegacyIsolation(state, currentUid)
        }

        // pending && currentUid != null && !incomplete: sign-out never ended; keep the live library.
        return keepLiveLibraryAfterPendingSignOut(state, currentUid)
    }

    /** Finishes a sign-out marker left present while the session was still active, without a wipe. */
    private suspend fun finishPendingIsolationWithSession(
        state: GuestAdoptionState,
        currentUid: String,
    ): GuestAdoptionState {
        settled = false
        LocalCommitGate.isolate {
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncCoordinator.completeDatasetIsolation()
        }
        bestEffort("discard stale seal") { runCatching { vault.discard(currentUid) } }
        val next = state.withOwner(GuestLiveOwner.Account(currentUid), intent = null)
        persistState(next)
        settled = true
        return next
    }

    /** Completes a legacy dataset isolation, preserving the departing account's unsynced work. */
    private suspend fun finishLegacyIsolation(
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        settled = false
        val departingUid = (state.owner as? GuestLiveOwner.Account)?.uid ?: syncStateStore.lastMergedUserId()
        val departingIds = rows.liveNoteIds()
        val departingOwnerKey = departingUid ?: state.owner.ownerKey()
        val withCleanup = state.withPendingAlarmCleanup(departingOwnerKey, departingIds)
        if (withCleanup != state) persistState(withCleanup)
        if (departingUid != null && rows.hasLiveRows()) {
            // A pre-guest-adoption isolation never wrote our intent; make sure its unsynced
            // work is preserved before the wipe. If this cannot be written, fail closed.
            vault.seal(departingUid)
        }
        val target = if (currentUid == null) GuestLiveOwner.Guest else GuestLiveOwner.Account(currentUid)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            rows.wipeLiveAccountRows()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            vault.armAll()
            syncCoordinator.completeDatasetIsolation()
        }
        if (target is GuestLiveOwner.Guest && rows.hasParkedRows()) {
            rows.restoreParkedAsGuest()
        }
        bestEffort("reconcile reminders") { reconcileReminders(target) }
        bestEffort("refresh widget") { widgetManager.refreshWidgets() }
        val next = withCleanup.withOwner(target, intent = null)
        persistState(next)
        settled = true
        return next
    }

    /** A pending sign-out marker whose session never ended: keep the account's live library. */
    private suspend fun keepLiveLibraryAfterPendingSignOut(
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        val activeUid = currentUid ?: return state
        bestEffort("discard stale seal") { runCatching { vault.discard(activeUid) } }
        syncStateStore.setSignOutPending(false)
        val owner = state.owner
        val target = if (owner is GuestLiveOwner.Account) owner else GuestLiveOwner.Account(activeUid)
        val next = state.withOwner(target, intent = null)
        persistState(next)
        settled = true
        return next
    }

    private suspend fun resolveOwner(state: GuestAdoptionState, currentUid: String?): GuestAdoptionState =
        when (val owner = state.owner) {
            GuestLiveOwner.Unknown -> classifyLegacy(state, currentUid)
            GuestLiveOwner.Guest -> resolveGuestOwner(state, currentUid)
            is GuestLiveOwner.Account -> resolveAccountOwner(owner.uid, state, currentUid)
        }

    private suspend fun resolveGuestOwner(state: GuestAdoptionState, currentUid: String?): GuestAdoptionState {
        if (currentUid != null) {
            // Guest rows are live while a session exists: park them before any account work.
            return parkGuestFor(currentUid, state)
        }
        if (rows.hasLiveRows() && rows.hasParkedRows()) {
            return quarantineLiveThenGuest(state, parkedRows = true)
        }
        if (!rows.hasLiveRows() && rows.hasParkedRows()) {
            rows.restoreParkedAsGuest()
            bestEffort("reconcile reminders") { reconcileReminders(GuestLiveOwner.Guest) }
            bestEffort("refresh widget") { widgetManager.refreshWidgets() }
        }
        return state
    }

    private suspend fun resolveAccountOwner(
        ownerUid: String,
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        if (currentUid == null) {
            // The session disappeared without a sign-out completing. Preserve unsynced work and
            // finish the sign-out so the next person at the device sees guest mode only.
            val departingIds = rows.liveNoteIds()
            return restoreOnSignOut(
                uid = ownerUid,
                keepWork = true,
                state = state,
                existingIntent = state.intent,
                departingIds = departingIds,
            )
        }
        if (!accountsMatch(ownerUid, currentUid)) {
            return switchAccount(ownerUid, currentUid, state)
        }
        return state
    }

    // ---- legacy classification (populated pre-adoption databases) -----------------------------

    @Suppress("LongMethod", "CyclomaticComplexMethod")
    private suspend fun classifyLegacy(state: GuestAdoptionState, currentUid: String?): GuestAdoptionState {
        val liveRows = rows.hasLiveRows()
        val parkedRows = rows.hasParkedRows()
        val last = syncStateStore.lastMergedUserId()
        val evidence = accountEvidence()
        val liveIds = if (liveRows) rows.liveNoteIds() else emptyList()

        if (!liveRows) {
            if (currentUid == null) {
                if (parkedRows) {
                    rows.restoreParkedAsGuest()
                    bestEffort("reconcile reminders") { reconcileReminders(GuestLiveOwner.Guest) }
                    bestEffort("refresh widget") { widgetManager.refreshWidgets() }
                }
                if (last != null || evidence) clearSyncStateOnly()
                val next = state.withOwner(GuestLiveOwner.Guest, intent = null)
                persistState(next)
                return next
            }
            if (last != null && !accountsMatch(last, currentUid)) {
                return switchAccount(last, currentUid, state)
            }
            if (last == null && evidence) clearSyncStateOnly()
            val next = state.withOwner(GuestLiveOwner.Account(currentUid), intent = null)
            persistState(next)
            return next
        }

        if (currentUid == null) {
            return when {
                last != null -> restoreOnSignOut(
                    uid = last,
                    keepWork = true,
                    state = state,
                    existingIntent = state.intent,
                    departingIds = liveIds,
                )
                evidence -> quarantineLiveThenGuest(state, parkedRows)
                parkedRows -> quarantineLiveThenGuest(state, parkedRows = true)
                else -> {
                    // Guest rows with no account evidence: they stay live as the guest library.
                    bestEffort("reconcile reminders") { reconcileReminders(GuestLiveOwner.Guest) }
                    bestEffort("refresh widget") { widgetManager.refreshWidgets() }
                    val next = state.withOwner(GuestLiveOwner.Guest, intent = null)
                    persistState(next)
                    next
                }
            }
        }

        // Signed in as currentUid with a populated live library.
        if (last != null && !accountsMatch(last, currentUid)) {
            return switchAccount(last, currentUid, state)
        }
        if (last != null) {
            val next = state.withOwner(GuestLiveOwner.Account(currentUid), intent = null)
            persistState(next)
            return next
        }
        if (!evidence) {
            // No account evidence: these are guest rows live under a signed-in session.
            return parkGuestFor(currentUid, state)
        }
        if (parkedRows || !strongCurrentAccountEvidence(liveIds)) {
            return quarantineLiveForAccount(currentUid, state)
        }
        val next = state.withOwner(GuestLiveOwner.Account(currentUid), intent = null)
        persistState(next)
        return next
    }

    private suspend fun accountEvidence(): Boolean {
        if (syncStateStore.lastMergedUserId() != null) return true
        if (syncStateStore.knownCloudIds().isNotEmpty()) return true
        if (syncStateStore.syncedTimestampById().isNotEmpty()) return true
        if (syncStateStore.syncedBaseById().isNotEmpty()) return true
        if (syncStateStore.knownServerRevisionById().isNotEmpty()) return true
        if (syncStateStore.deletedAtById().isNotEmpty()) return true
        if (syncStateStore.recommitNeededIds().isNotEmpty()) return true
        if (syncStateStore.pendingAttachmentGcEntries().isNotEmpty()) return true
        return rows.hasAnyServerStampedLiveNote()
    }

    /**
     * Strong ownership evidence for the ambiguous `lastMergedUserId == null` + account evidence +
     * signed-in case: every live note is a known cloud note from the account's interrupted first
     * download, and no guest rows are parked alongside. Anything weaker is archived fail-closed.
     */
    private suspend fun strongCurrentAccountEvidence(liveIds: List<Long>): Boolean {
        if (rows.hasParkedRows()) return false
        val known = syncStateStore.knownCloudIds()
        if (known.isEmpty()) return false
        return liveIds.isNotEmpty() && liveIds.all { it in known }
    }

    private suspend fun clearSyncStateOnly() {
        syncCoordinator.clearPending()
        syncStateStore.setSignOutPending(false)
        syncStateStore.clear()
    }

    private suspend fun quarantineLiveThenGuest(
        state: GuestAdoptionState,
        parkedRows: Boolean,
    ): GuestAdoptionState {
        settled = false
        val departingIds = rows.liveNoteIds()
        val withCleanup = state.withPendingAlarmCleanup(state.owner.ownerKey(), departingIds)
        if (withCleanup != state) persistState(withCleanup)
        val archived = archiveLiveUnattributed(state)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            rows.wipeLiveAccountRows()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            vault.armAll()
            syncCoordinator.completeDatasetIsolation()
        }
        if (parkedRows || rows.hasParkedRows()) {
            rows.restoreParkedAsGuest()
        }
        val next = withCleanup.copy(unattributedArchive = archived, intent = null)
            .withOwner(GuestLiveOwner.Guest)
        persistState(next)
        settled = true
        bestEffort("reconcile reminders") { reconcileReminders(GuestLiveOwner.Guest) }
        bestEffort("refresh widget") { widgetManager.refreshWidgets() }
        return next
    }

    private suspend fun quarantineLiveForAccount(
        currentUid: String,
        state: GuestAdoptionState,
    ): GuestAdoptionState {
        settled = false
        val departingIds = rows.liveNoteIds()
        val withCleanup = state.withPendingAlarmCleanup(state.owner.ownerKey(), departingIds)
        if (withCleanup != state) persistState(withCleanup)
        val archived = archiveLiveUnattributed(state)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            rows.wipeLiveAccountRows()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            syncCoordinator.completeDatasetIsolation()
        }
        val next = withCleanup.copy(unattributedArchive = archived, intent = null)
            .withOwner(GuestLiveOwner.Account(currentUid))
        persistState(next)
        settled = true
        bestEffort("reconcile reminders") { reconcileReminders(next.owner) }
        bestEffort("refresh widget") { widgetManager.refreshWidgets() }
        return next
    }

    private suspend fun archiveLiveUnattributed(state: GuestAdoptionState): UnattributedGuestArchive? {
        val count = vault.preserveUnattributed()
        if (count <= 0) return state.unattributedArchive
        AppLog.warn(
            TAG,
            "Legacy account library with no provable owner archived under " +
                "'${UnattributedGuestArchive.RESERVED_ARCHIVE_KEY}' ($count notes); it will not be " +
                "shown, offered or uploaded. Recovery/export is documented in docs/GUEST_ADOPTION.md.",
        )
        return UnattributedGuestArchive(noteCount = count, archivedAt = now())
    }

    // ---- transitions --------------------------------------------------------------------------

    private suspend fun parkGuestFor(accountUid: String, state: GuestAdoptionState): GuestAdoptionState {
        settled = false
        val guestIds = rows.liveNoteIds() + rows.parkedNoteIds()
        // These are guest-owned notes being parked out of the live library; record their ids
        // durably with the intent so a crash after the row move (before cancellation) can still
        // cancel the guest alarms/notifications.
        val withIntent = state.copy(intent = GuestTransitionIntent.park(accountUid))
            .withPendingAlarmCleanup(GUEST_LIVE_OWNER_KEY, guestIds)
        persistState(withIntent)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            rows.parkLiveAsGuest()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            syncCoordinator.completeDatasetIsolation()
        }
        val after = withIntent.copy(intent = null).withOwner(GuestLiveOwner.Account(accountUid))
        persistState(after)
        settled = true
        return finishTransition(after, GuestLiveOwner.Account(accountUid))
    }

    private suspend fun switchAccount(
        fromUid: String,
        toUid: String,
        state: GuestAdoptionState,
    ): GuestAdoptionState {
        deferredRestoredUploads = null
        settled = false
        val departingIds = rows.liveNoteIds()
        // First seal, before the intent or the boundary — but ONLY while A's rows are still live.
        // Recovery can reach here after a switch committed its rows/epoch and crashed before the
        // owner marker was persisted: live is then empty and A's unsynced work is already in the
        // (armed) vault. Calling seal(fromUid) with an empty live library would read "no unsynced
        // work" and DELETE that sealed copy, losing A's work. With no live rows there is nothing to
        // seal; the pending switch below only clears A's stale sync state, arms the preserved vault
        // and records Account(to).
        val liveRowsPresent = rows.hasLiveRows()
        if (liveRowsPresent) {
            vault.seal(fromUid)
        }
        // Persist the departing note ids with the switch intent before the rows are wiped: after a
        // crash the live ids are gone, so recovery could not otherwise know what to cancel.
        val withIntent = state.copy(intent = GuestTransitionIntent.switch(fromUid, toUid))
            .withPendingAlarmCleanup(fromUid, departingIds)
        persistState(withIntent)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            if (rows.hasLiveRows()) {
                bestEffort("second seal before switch") { runCatching { vault.seal(fromUid) } }
            }
            rows.wipeLiveAccountRows()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            vault.armAll()
            syncCoordinator.completeDatasetIsolation()
        }
        val after = withIntent.copy(intent = null).withOwner(GuestLiveOwner.Account(toUid))
        persistState(after)
        settled = true
        // Sweep the departing owner's pending alarm/notification ids here, before returning to the
        // caller: the record was written after resolve()'s own sweep point, and an in-place switch
        // must not leave A's alarm/notification behind for B's session (G-P3-02).
        return finishTransition(after, GuestLiveOwner.Account(toUid))
    }

    private suspend fun restoreOnSignOut(
        uid: String?,
        keepWork: Boolean,
        state: GuestAdoptionState,
        existingIntent: GuestTransitionIntent?,
        departingIds: List<Long>,
    ): GuestAdoptionState {
        settled = false
        val key = uid ?: ""
        val intent = existingIntent?.takeIf {
            it.kind == GuestTransitionIntent.RESTORE && it.fromUid == key
        } ?: run {
            if (keepWork && uid != null && rows.hasLiveRows()) vault.seal(uid)
            GuestTransitionIntent.restore(key, rows.parkedNoteCount(), keepWork)
        }
        // Persist the departing note ids with the restore intent before the rows move: a crash
        // between the row switch and cancellation leaves enough durable state to cancel them later.
        val withIntent = state.copy(intent = intent)
            .withPendingAlarmCleanup(uid ?: state.owner.ownerKey(), departingIds)
        if (withIntent != state) persistState(withIntent)
        val done = finishRestoreAsSignedOut(intent, withIntent)
        val next = done.withOwner(GuestLiveOwner.Guest, intent = null)
        persistState(next)
        settled = true
        // completeSignOut calls this outside resolve(), so sweep here as well as before the gate
        // opens in resolve(); a failed cancel stays durable for the next startup.
        return finishTransition(next, GuestLiveOwner.Guest)
    }

    private suspend fun finishRestoreAsSignedOut(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
    ): GuestAdoptionState {
        settled = false
        val guestNoteCount = intent.guestNoteCount
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            val parkedNow = rows.snapshotParked()
            when {
                parkedNow.noteCount > 0 -> rows.restoreParkedAsGuest()
                guestNoteCount == 0 -> rows.wipeLiveAccountRows()
                else -> check(rows.hasLiveRows()) { "Guest rows missing after a recorded restore" }
            }
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            vault.armAll()
            syncCoordinator.completeDatasetIsolation()
        }
        return state
    }

    // ---- recovery of a recorded transition ----------------------------------------------------

    private suspend fun recoverIntent(state: GuestAdoptionState, currentUid: String?): GuestAdoptionState {
        val intent = state.intent ?: return state
        return when (intent.kind) {
            GuestTransitionIntent.PARK -> recoverPark(intent, state, currentUid)
            GuestTransitionIntent.RESTORE -> recoverRestore(intent, state, currentUid)
            GuestTransitionIntent.SWITCH -> recoverSwitch(intent, state, currentUid)
            else -> error("Unknown guest transition intent '${intent.kind}'")
        }
    }

    private suspend fun recoverPark(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        val targetUid = intent.toUid ?: error("Park intent has no target account")
        return when {
            currentUid == targetUid -> parkGuestFor(targetUid, state)
            currentUid == null -> finishParkSignedOut(state)
            else -> {
                if (!syncCoordinator.isDatasetIsolationIncomplete()) {
                    // The interrupted sign-in target is gone; park for the live account instead.
                    parkGuestFor(currentUid, state)
                } else {
                    finishParkForOtherAccount(currentUid, state)
                }
            }
        }
    }

    private suspend fun finishParkSignedOut(state: GuestAdoptionState): GuestAdoptionState {
        settled = false
        val liveIds = rows.liveNoteIds()
        val parkedNow = rows.snapshotParked()
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            when {
                parkedNow.noteCount > 0 && liveIds.isNotEmpty() ->
                    error("Both live and parked guest rows exist; refusing to merge them")
                parkedNow.noteCount > 0 -> rows.restoreParkedAsGuest()
                // Guest rows that were never parked are already the signed-out guest library.
                else -> Unit
            }
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            syncCoordinator.completeDatasetIsolation()
        }
        val after = state.copy(intent = null).withOwner(GuestLiveOwner.Guest)
        persistState(after)
        settled = true
        return finishTransition(after, GuestLiveOwner.Guest)
    }

    private suspend fun finishParkForOtherAccount(
        currentUid: String,
        state: GuestAdoptionState,
    ): GuestAdoptionState {
        settled = false
        val liveIds = rows.liveNoteIds()
        val parkedBefore = rows.parkedNoteIds()
        if (liveIds.isNotEmpty() && parkedBefore.isNotEmpty()) {
            error("Both live and parked guest rows exist; refusing to merge them")
        }
        val withCleanup = state.withPendingAlarmCleanup(
            GUEST_LIVE_OWNER_KEY,
            liveIds + parkedBefore,
        )
        if (withCleanup != state) persistState(withCleanup)
        syncCoordinator.beginDatasetIsolation()
        LocalCommitGate.isolate {
            if (liveIds.isNotEmpty() && parkedBefore.isEmpty()) rows.parkLiveAsGuest()
            syncCoordinator.clearPending()
            syncStateStore.setSignOutPending(false)
            syncStateStore.clear()
            clearAccountScopedPreferences()
            clearInMemoryState()
            syncCoordinator.completeDatasetIsolation()
        }
        val after = withCleanup.copy(intent = null).withOwner(GuestLiveOwner.Account(currentUid))
        persistState(after)
        settled = true
        return finishTransition(after, GuestLiveOwner.Account(currentUid))
    }

    private suspend fun recoverRestore(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        val fromUid = intent.fromUid?.takeIf { it.isNotBlank() }
        val incomplete = syncCoordinator.isDatasetIsolationIncomplete()
        return when {
            currentUid == null -> restoreOnSignOut(
                uid = fromUid,
                keepWork = intent.keepWork,
                state = state,
                existingIntent = intent,
                departingIds = rows.liveNoteIds(),
            )
            currentUid == fromUid -> cancelRestoreWithLiveSession(intent, state, currentUid, incomplete)
            else -> finishRestoreForOtherAccount(intent, state, currentUid, incomplete)
        }
    }

    private suspend fun cancelRestoreWithLiveSession(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
        currentUid: String,
        incomplete: Boolean,
    ): GuestAdoptionState {
        settled = false
        val parked = rows.snapshotParked()
        val guestNoteCount = intent.guestNoteCount
        val guestRowsAreLive = parked.noteCount == 0 && guestNoteCount > 0 && rows.hasLiveRows()
        if (guestRowsAreLive) {
            // The restore had already moved the guest rows into the live tables (the epoch may or
            // may not have completed) and the owner marker was never persisted. Treat the live rows
            // as guest again: re-park them, keep this account's armed seal, settle Account(uid), and
            // let resolve restore the account's work and offer the guest set. Falling through here
            // would discard the seal and adopt guest rows into the account without consent.
            return parkGuestFor(currentUid, state)
        }
        if (incomplete) {
            val liveEmpty = !rows.hasLiveRows()
            val keepSealed = liveEmpty && intent.keepWork && guestNoteCount == 0
            LocalCommitGate.isolate {
                // Keep the live library the account still owns; only finish the boundary.
                syncCoordinator.clearPending()
                syncStateStore.setSignOutPending(false)
                if (keepSealed) vault.armAll()
                syncCoordinator.completeDatasetIsolation()
            }
        }
        val liveEmpty = !rows.hasLiveRows()
        val keepSealed = liveEmpty && intent.keepWork && guestNoteCount == 0
        if (!keepSealed) {
            bestEffort("discard stale seal") { runCatching { vault.discard(currentUid) } }
        }
        syncStateStore.setSignOutPending(false)
        val next = state.copy(intent = null).withOwner(GuestLiveOwner.Account(currentUid))
        persistState(next)
        settled = true
        return finishTransition(next, GuestLiveOwner.Account(currentUid))
    }

    private suspend fun finishRestoreForOtherAccount(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
        currentUid: String,
        incomplete: Boolean,
    ): GuestAdoptionState {
        settled = false
        val departingIds = rows.liveNoteIds()
        val parked = rows.snapshotParked()
        val sourceUid = intent.fromUid?.takeIf { it.isNotBlank() }
        if (incomplete) {
            val departingOwnerKey = sourceUid ?: state.owner.ownerKey()
            val withCleanup = state.withPendingAlarmCleanup(departingOwnerKey, departingIds)
            if (withCleanup != state) persistState(withCleanup)
            syncCoordinator.beginDatasetIsolation()
            LocalCommitGate.isolate {
                when {
                    parked.noteCount > 0 -> rows.wipeLiveAccountRows()
                    intent.guestNoteCount > 0 && departingIds.isNotEmpty() -> {
                        // The guest switch committed while a new account was signed in: park the
                        // guest rows so the new account gets the offer instead of seeing them live.
                        rows.parkLiveAsGuest()
                    }
                    else -> rows.wipeLiveAccountRows()
                }
                syncCoordinator.clearPending()
                syncStateStore.setSignOutPending(false)
                syncStateStore.clear()
                clearAccountScopedPreferences()
                clearInMemoryState()
                vault.armAll()
                syncCoordinator.completeDatasetIsolation()
            }
            val next = withCleanup.copy(intent = null).withOwner(GuestLiveOwner.Account(currentUid))
            persistState(next)
            settled = true
            return finishTransition(next, GuestLiveOwner.Account(currentUid))
        }
        // The restore never crossed an epoch boundary. Decide from what is actually live.
        return when {
            departingIds.isNotEmpty() && parked.noteCount == 0 && intent.guestNoteCount > 0 ->
                parkGuestFor(currentUid, state)
            sourceUid != null -> switchAccount(sourceUid, currentUid, state)
            else -> {
                val withCleanup = state.withPendingAlarmCleanup(state.owner.ownerKey(), departingIds)
                if (withCleanup != state) persistState(withCleanup)
                syncCoordinator.beginDatasetIsolation()
                LocalCommitGate.isolate {
                    rows.wipeLiveAccountRows()
                    syncCoordinator.clearPending()
                    syncStateStore.setSignOutPending(false)
                    syncStateStore.clear()
                    clearAccountScopedPreferences()
                    clearInMemoryState()
                    vault.armAll()
                    syncCoordinator.completeDatasetIsolation()
                }
                val next = withCleanup.copy(intent = null).withOwner(GuestLiveOwner.Account(currentUid))
                persistState(next)
                settled = true
                finishTransition(next, GuestLiveOwner.Account(currentUid))
            }
        }
    }

    private suspend fun recoverSwitch(
        intent: GuestTransitionIntent,
        state: GuestAdoptionState,
        currentUid: String?,
    ): GuestAdoptionState {
        settled = false
        val fromUid = intent.fromUid ?: error("Switch intent has no source account")
        val toUid = intent.toUid ?: error("Switch intent has no target account")
        if (syncCoordinator.isDatasetIsolationIncomplete()) {
            val departingIds = rows.liveNoteIds()
            val withCleanup = state.withPendingAlarmCleanup(fromUid, departingIds)
            if (withCleanup != state) persistState(withCleanup)
            syncCoordinator.beginDatasetIsolation()
            LocalCommitGate.isolate {
                rows.wipeLiveAccountRows()
                syncCoordinator.clearPending()
                syncStateStore.setSignOutPending(false)
                syncStateStore.clear()
                clearAccountScopedPreferences()
                clearInMemoryState()
                vault.armAll()
                syncCoordinator.completeDatasetIsolation()
            }
            val owner = if (currentUid == null) GuestLiveOwner.Guest else GuestLiveOwner.Account(currentUid)
            if (owner is GuestLiveOwner.Guest && rows.hasParkedRows()) {
                rows.restoreParkedAsGuest()
            }
            val after = withCleanup.copy(intent = null).withOwner(owner)
            persistState(after)
            settled = true
            return finishTransition(after, owner)
        }
        if (currentUid == null) {
            // The switch never began and the session is gone; let owner/session resolution finish
            // a sign-out for the departing account.
            val cleared = state.copy(intent = null)
            persistState(cleared)
            settled = true
            return cleared
        }
        if (currentUid == toUid) return switchAccount(fromUid, toUid, state)
        val cleared = state.copy(intent = null)
        persistState(cleared)
        settled = true
        return cleared
    }

    // ---- import attachment preparation -------------------------------------------------------

    private suspend fun prepareGuestAttachments(
        snapshot: ParkedGuestSnapshot,
        accountUid: String,
    ): PreparedGuestAttachments {
        val preparedByOldNote = mutableMapOf<Long, List<Attachment>>()
        val stagedByOldNote = mutableMapOf<Long, List<String>>()
        val guestPendingToRelease = mutableListOf<String>()
        val stagedThisAttempt = mutableListOf<String>()
        try {
            for (parked in snapshot.notes) {
                val (oldId, kept) = prepareGuestNoteAttachments(
                    parked = parked,
                    accountUid = accountUid,
                    stagedThisAttempt = stagedThisAttempt,
                    guestPendingToRelease = guestPendingToRelease,
                    stagedByOldNote = stagedByOldNote,
                )
                preparedByOldNote[oldId] = kept
            }
        } catch (failure: CancellationException) {
            releaseStagedAttempt(stagedThisAttempt, accountUid)
            throw failure
        } catch (failure: Exception) {
            releaseStagedAttempt(stagedThisAttempt, accountUid)
            throw failure
        }
        val totalPictures = snapshot.notes.sumOf { decodeAttachments(it.row.attachmentsJson).size }
        val imported = preparedByOldNote.values.sumOf { it.size }
        return PreparedGuestAttachments(
            byOldNoteId = preparedByOldNote,
            stagedPendingByOldNoteId = stagedByOldNote,
            guestPendingToRelease = guestPendingToRelease,
            picturesImported = imported,
            picturesSkipped = totalPictures - imported,
        )
    }

    private suspend fun prepareGuestNoteAttachments(
        parked: ParkedGuestNote,
        accountUid: String,
        stagedThisAttempt: MutableList<String>,
        guestPendingToRelease: MutableList<String>,
        stagedByOldNote: MutableMap<Long, List<String>>,
    ): Pair<Long, List<Attachment>> {
        val oldId = parked.row.id
        val kept = mutableListOf<Attachment>()
        val stagedHere = mutableListOf<String>()
        for (attachment in decodeAttachments(parked.row.attachmentsJson)) {
            val copy = copyGuestPictureForImport(
                attachment = attachment,
                accountUid = accountUid,
                stagedHere = stagedHere,
                stagedThisAttempt = stagedThisAttempt,
                guestPendingToRelease = guestPendingToRelease,
            )
            if (copy is GuestPictureCopy.Copied) kept.add(copy.attachment)
        }
        if (stagedHere.isNotEmpty()) stagedByOldNote[oldId] = stagedHere
        return oldId to kept
    }

    private suspend fun releaseStagedAttempt(stagedThisAttempt: List<String>, accountUid: String) {
        stagedThisAttempt.forEach { id ->
            bestEffort("release staged account copy $id") { staging.release(id, accountUid) }
        }
    }

    private sealed interface GuestPictureCopy {
        data class Copied(val attachment: Attachment) : GuestPictureCopy
        data object Missing : GuestPictureCopy
    }

    private suspend fun copyGuestPictureForImport(
        attachment: Attachment,
        accountUid: String,
        stagedHere: MutableList<String>,
        stagedThisAttempt: MutableList<String>,
        guestPendingToRelease: MutableList<String>,
    ): GuestPictureCopy = when {
        isPendingAttachment(attachment.storagePath) -> copyPendingGuestPicture(
            attachment,
            accountUid,
            stagedHere,
            stagedThisAttempt,
            guestPendingToRelease,
        )
        isFileAttachment(attachment.storagePath) -> copyFileGuestPicture(attachment)
        isR2Attachment(attachment.storagePath) -> throw GuestAdoptionException(
            GuestAdoptionFailure.IMPORT_FAILED,
            "Guest picture ${attachment.id} is unexpectedly a cloud reference; guest notes kept",
        )
        else -> throw GuestAdoptionException(
            GuestAdoptionFailure.IMPORT_FAILED,
            "Guest picture ${attachment.id} has an unknown storage path; guest notes kept",
        )
    }

    private suspend fun copyPendingGuestPicture(
        attachment: Attachment,
        accountUid: String,
        stagedHere: MutableList<String>,
        stagedThisAttempt: MutableList<String>,
        guestPendingToRelease: MutableList<String>,
    ): GuestPictureCopy {
        val pendingId = attachment.storagePath.removePrefix(ATTACHMENT_PENDING_PREFIX)
        val bytes = staging.readBytes(pendingId, GUEST_STAGING_OWNER)
        if (bytes == null) {
            if (staging.isStaged(pendingId, GUEST_STAGING_OWNER) == false) return GuestPictureCopy.Missing
            throw GuestAdoptionException(
                GuestAdoptionFailure.IMPORT_FAILED,
                "Could not read guest picture ${attachment.id}; guest notes kept",
            )
        }
        staging.stage(
            attachmentId = pendingId,
            ownerId = accountUid,
            noteId = null,
            bytes = bytes,
            mimeType = attachment.mimeType ?: "image/jpeg",
        ) ?: throw GuestAdoptionException(
            GuestAdoptionFailure.IMPORT_FAILED,
            "Could not copy guest picture ${attachment.id} into the account; guest notes kept",
        )
        stagedHere.add(pendingId)
        stagedThisAttempt.add(pendingId)
        guestPendingToRelease.add(pendingId)
        return GuestPictureCopy.Copied(attachment)
    }

    private suspend fun copyFileGuestPicture(attachment: Attachment): GuestPictureCopy {
        val path = attachment.storagePath
        val bytes = try {
            localStorage.readBytes(path)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            null
        }
        if (bytes != null) return GuestPictureCopy.Copied(attachment)
        val exists = try {
            localStorage.exists(path)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            null
        }
        if (exists == false) return GuestPictureCopy.Missing
        throw GuestAdoptionException(
            GuestAdoptionFailure.IMPORT_FAILED,
            "Could not read guest picture ${attachment.id}; guest notes kept",
        )
    }

    private suspend fun bindPreparedAttachments(
        prepared: PreparedGuestAttachments,
        commit: GuestImportCommit,
        accountUid: String,
    ) {
        for ((oldId, attachmentIds) in prepared.stagedPendingByOldNoteId) {
            val newNoteId = commit.newIdByOldNoteId[oldId] ?: continue
            for (attachmentId in attachmentIds) {
                bestEffort("bind imported attachment $attachmentId") {
                    staging.bindNote(attachmentId, accountUid, newNoteId)
                }
            }
        }
    }

    private suspend fun releaseGuestStagingAfterCommit(prepared: PreparedGuestAttachments) {
        for (attachmentId in prepared.guestPendingToRelease) {
            bestEffort("release guest staging $attachmentId") {
                staging.release(attachmentId, GUEST_STAGING_OWNER)
            }
        }
        bestEffort("clear staging cache") { clearStagingCache() }
    }

    private suspend fun cleanupPrepared(prepared: PreparedGuestAttachments, accountUid: String) {
        for (attachmentId in prepared.stagedPendingByOldNoteId.values.flatten()) {
            bestEffort("release failed import copy $attachmentId") {
                staging.release(attachmentId, accountUid)
            }
        }
    }

    private suspend fun recordImportDecisionBestEffort(accountUid: String, fingerprint: String) {
        try {
            store.recordDecision(accountUid, fingerprint)
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            AppLog.warn(
                TAG,
                "Imported guest notes but could not record the decision; parked copies are already " +
                    "gone so they will not be offered again",
                failure,
            )
        }
    }

    // ---- owner, offer and reminder helpers ----------------------------------------------------

    private suspend fun restoreSealedWork(uid: String): SignedOutAccountVault.RestoredLibrary? {
        try {
            return vault.restoreLibrary(uid)
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            AppLog.warn(TAG, "Could not restore sealed work for $uid; it stays sealed for retry", failure)
            return null
        }
    }

    /**
     * Schedules any restored sealed notes' uploads once the transition has settled and the sync
     * gate is open. While a guest offer is undecided the pending ids stay here; the Not-now / Keep /
     * Import paths call this again, and `ensureReadyForSession` flushes before a sync proceeds.
     */
    private suspend fun flushDeferredRestoredUploads() {
        val restored = deferredRestoredUploads ?: return
        if (!syncAllowed(sessionUidProvider())) return
        deferredRestoredUploads = null
        bestEffort("queue restored note uploads") {
            scheduleImportedNotes(restored.noteIds, restored.token)
        }
    }

    private suspend fun updateOffer(state: GuestAdoptionState, currentUid: String?): GuestAdoptionOffer? {
        val owner = state.owner
        val offer = if (owner is GuestLiveOwner.Account && currentUid == owner.uid) {
            val snapshot = rows.snapshotParked()
            if (snapshot.noteCount > 0) {
                val fingerprint = snapshot.fingerprint
                val decided = try {
                    store.decidedFingerprint(owner.uid)
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: Exception) {
                    AppLog.warn(TAG, "Could not read the remembered guest decision; asking again", failure)
                    null
                }
                val dismissed = dismissedOfferKey == offerKey(owner.uid, fingerprint)
                if (decided != fingerprint && !dismissed) {
                    GuestAdoptionOffer(owner.uid, snapshot.noteCount, snapshot.pictureCount, fingerprint)
                } else {
                    null
                }
            } else {
                null
            }
        } else {
            null
        }
        _offer.value = offer
        return offer
    }

    private suspend fun reconcileReminders(owner: GuestLiveOwner) {
        when (owner) {
            is GuestLiveOwner.Account -> {
                // Parked guest reminders must not ring while the account is the live owner.
                cancelAlarms(GUEST_LIVE_OWNER_KEY, rows.parkedNoteIds())
                armReminders(rows.activeLiveReminders())
            }
            GuestLiveOwner.Guest -> armReminders(rows.activeLiveReminders())
            GuestLiveOwner.Unknown -> Unit
        }
    }

    /**
     * Ends an owner transition for [owner]: cancels any departing-owner alarms/notifications that
     * were recorded during the transition, then re-arms the new owner's reminders and refreshes
     * widgets. Transitions call this before returning even when they run outside [resolve], so a
     * departing owner's alarm/notification does not stay armed for the new owner's session (G-P3-02).
     * A failed cancellation remains durable in [GuestAdoptionState.pendingAlarmCleanups] for the next
     * sweep/startup; a current owner whose note reuses a departing note id keeps its own alarm and
     * notification because cancellation is owner-scoped.
     */
    private suspend fun finishTransition(
        state: GuestAdoptionState,
        owner: GuestLiveOwner,
    ): GuestAdoptionState {
        // The live-owner provider must name the new owner before any reminder is re-armed: otherwise
        // a restored guest reminder could be bound to the departing account's owner key and then
        // rejected by the delivery gate until the next reconcile/launch. persistState usually set
        // this already; making it explicit keeps the invariant local to the transition finish.
        liveOwner = owner
        val swept = sweepPendingAlarmCleanups(state, owner)
        bestEffort("reconcile reminders") { reconcileReminders(owner) }
        bestEffort("refresh widget") { widgetManager.refreshWidgets() }
        return swept
    }

    private suspend fun cancelAlarms(ownerKey: String?, noteIds: Collection<Long>) {
        for (noteId in noteIds.distinct()) {
            bestEffort("cancel reminder $noteId") {
                reminderManager.cancelReminder(ownerKey, noteId)
                reminderManager.cancelReminderNotification(ownerKey, noteId)
            }
        }
    }

    /**
     * Merges departing-owner alarm ids into the durable pending record. Idempotent and additive: a
     * later transition preserves an earlier owner's unswept ids instead of overwriting them.
     */
    private fun GuestAdoptionState.withPendingAlarmCleanup(
        departingOwner: String?,
        noteIds: Collection<Long>,
    ): GuestAdoptionState {
        val ids = noteIds.distinct()
        if (ids.isEmpty()) return this
        val existing = pendingAlarmCleanups.firstOrNull { it.departingOwner == departingOwner }
        val merged = if (existing == null) {
            PendingAlarmCleanup(departingOwner = departingOwner, noteIds = ids)
        } else {
            existing.copy(noteIds = (existing.noteIds + ids).distinct())
        }
        return copy(
            pendingAlarmCleanups = pendingAlarmCleanups
                .filterNot { it.departingOwner == departingOwner } + merged,
        )
    }

    /**
     * Cancels alarms/notifications recorded for departing owners and clears the ids that succeeded.
     * Runs before the gate opens and after transitions, so it is idempotent: already-cancelled ids
     * are harmless to cancel again, ids that failed stay durable for the next sweep/startup, and a
     * departing owner that is live again is dropped without cancelling — its alarms/notifications
     * now belong to the current owner.
     */
    private suspend fun sweepPendingAlarmCleanups(
        state: GuestAdoptionState,
        currentOwner: GuestLiveOwner,
    ): GuestAdoptionState {
        if (state.pendingAlarmCleanups.isEmpty()) return state
        val currentOwnerKey = currentOwner.ownerKey()
        val remaining = mutableListOf<PendingAlarmCleanup>()
        for (entry in state.pendingAlarmCleanups) {
            if (entry.departingOwner == currentOwnerKey) continue
            val failed = mutableListOf<Long>()
            for (noteId in entry.noteIds.distinct()) {
                val alarmCancelled = cancelDepartedAlarm(entry.departingOwner, noteId)
                val notificationCancelled = cancelDepartedNotification(entry.departingOwner, noteId)
                if (!alarmCancelled || !notificationCancelled) failed += noteId
            }
            if (failed.isNotEmpty()) {
                remaining += entry.copy(noteIds = failed.distinct())
            }
        }
        val next = state.copy(pendingAlarmCleanups = remaining)
        persistState(next)
        return next
    }

    private fun cancelDepartedAlarm(ownerKey: String?, noteId: Long): Boolean =
        try {
            reminderManager.cancelReminder(ownerKey, noteId)
            true
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (failure: Exception) {
            AppLog.warn(TAG, "Could not cancel departing reminder alarm for note $noteId; will retry", failure)
            false
        }

    private fun cancelDepartedNotification(ownerKey: String?, noteId: Long): Boolean =
        try {
            reminderManager.cancelReminderNotification(ownerKey, noteId)
            true
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (failure: Exception) {
            AppLog.warn(
                TAG,
                "Could not cancel departing reminder notification for note $noteId; will retry",
                failure,
            )
            false
        }

    private suspend fun armReminders(reminders: List<Pair<Long, Long>>) {
        for ((noteId, timestamp) in reminders) {
            bestEffort("arm reminder $noteId") {
                reminderManager.scheduleReminder(noteId, timestamp)
            }
        }
    }

    private fun currentAccountUid(): String =
        sessionUidProvider() ?: throw GuestAdoptionException(
            GuestAdoptionFailure.NOT_SIGNED_IN,
            "Sign in to answer the guest-notes question",
        )

    private fun currentOfferFor(accountUid: String): GuestAdoptionOffer =
        _offer.value?.takeIf { it.accountUid == accountUid }
            ?: throw GuestAdoptionException(
                GuestAdoptionFailure.NO_OFFER,
                "There are no undecided guest notes to import",
            )

    private fun requireOwner(accountUid: String) {
        if (liveOwner != GuestLiveOwner.Account(accountUid) || intentPending || failClosed) {
            throw GuestAdoptionException(
                GuestAdoptionFailure.NOT_READY,
                "The account library is not ready; try again",
            )
        }
        if (sessionUidProvider() != accountUid) {
            throw GuestAdoptionException(
                GuestAdoptionFailure.NOT_SIGNED_IN,
                "The signed-in account changed; try again",
            )
        }
    }

    private fun liveOwnerState(): GuestAdoptionState = GuestAdoptionState().withOwner(liveOwner)

    private suspend fun persistState(state: GuestAdoptionState) {
        store.saveState(state)
        liveOwner = state.owner
        intentPending = state.intent != null
        unattributedArchiveNotes = state.unattributedArchive?.noteCount ?: 0
    }

    private fun offerKey(accountUid: String, fingerprint: String): String = "$accountUid:$fingerprint"

    private fun accountsMatch(a: String, b: String): Boolean = a == b

    private suspend fun bestEffort(label: String, block: suspend () -> Unit) {
        try {
            block()
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            AppLog.warn(TAG, "$label failed; continuing", failure)
        }
    }

    private companion object {
        const val TAG = "GuestAdoption"
    }
}

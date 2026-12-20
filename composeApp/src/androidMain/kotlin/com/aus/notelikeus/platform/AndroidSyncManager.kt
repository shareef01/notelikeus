package com.aus.notelikeus.platform

import com.aus.notelikeus.data.remote.AccountDeletionTransport
import com.aus.notelikeus.data.remote.CloudSessionManager
import com.aus.notelikeus.data.remote.isAccountDeletedRefusal
import com.aus.notelikeus.data.guest.GuestAdoptionController
import com.aus.notelikeus.data.guest.SignOutLocalCleanupPendingException
import com.aus.notelikeus.data.sync.CloudWipeCoordinator
import com.aus.notelikeus.data.sync.CloudWipeOutcome
import com.aus.notelikeus.data.sync.LocalAccountIsolator
import com.aus.notelikeus.data.sync.NoteSyncEngine
import com.aus.notelikeus.data.sync.runTimedSync
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.domain.repository.UnsyncedWork
import com.aus.notelikeus.ui.main.CloudAccount
import com.aus.notelikeus.ui.main.CloudSyncEvent
import com.aus.notelikeus.ui.main.CloudSyncStatus
import com.aus.notelikeus.util.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.domain.repository.LocalCommitToken
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.cloud_sync_library_not_ready

@Suppress("LongParameterList") // DI composition seam; guest adoption controller is one optional collaborator
class AndroidSyncManager(
    private val sessionManager: CloudSessionManager,
    private val syncEngine: NoteSyncEngine,
    private val isolator: LocalAccountIsolator,
    /** F-8: owns the durable record of an accepted destructive wipe request. */
    private val cloudWipeCoordinator: CloudWipeCoordinator,
    private val accountDeletion: AccountDeletionTransport,
    /**
     * Android's guest-adoption state machine. Null only in tests/legacy constructions; production
     * always supplies it, so auth never leaves guest rows in the live library or uploads them.
     */
    private val guestAdoption: GuestAdoptionController? = null,
    /** Timestamps the accepted request; injected so tests stay deterministic. */
    private val now: () -> Long = { System.currentTimeMillis() },
) : SyncManager {
    /**
     * Re-arms the alarms for reminders that are now stored on this device. A reminder is synced as
     * a note field, but an OS alarm is not: one set on another device arrives here only as data,
     * and a download can delete, archive or clear the note an existing alarm was set for. Called
     * after a download that succeeded; failures here must not turn a finished sync into an error.
     *
     * Wired by the platform module after construction (the same pattern NoteRepositoryImpl's
     * hooks use), so tests that have no reminders need not pass anything.
     */
    var rescheduleReminderAlarms: suspend () -> Unit = {}

    private val accountLifecycle = Mutex()

    private fun captureAccount() = LocalCommitGate.captureCoherent { sessionManager.getCurrentAccount().userId }

    private val _syncStatus = MutableStateFlow<CloudSyncStatus>(CloudSyncStatus.Unknown)
    override val syncStatus: StateFlow<CloudSyncStatus> = _syncStatus.asStateFlow()

    private val _cloudAccount = MutableStateFlow(CloudAccount())
    override val cloudAccount: StateFlow<CloudAccount> = _cloudAccount.asStateFlow()

    private val _pendingEvent = MutableStateFlow<CloudSyncEvent?>(null)
    override val pendingEvent: StateFlow<CloudSyncEvent?> = _pendingEvent.asStateFlow()

    init {
        refreshAccount()
    }

    private suspend fun onSignedIn(): Result<Unit> {
        refreshAccount()
        val uid = sessionManager.getCurrentAccount().userId ?: return Result.success(Unit)
        if (guestAdoption != null) {
            val adopted = guestAdoption.onSignedIn(uid)
            if (adopted.isFailure) {
                // Auth succeeded but the local library could not be established as this account's.
                // End the session so guest rows stay guest rows and report the failure instead of
                // showing or uploading them as account data.
                runCatching { sessionManager.signOut() }
                refreshAccount()
                return adopted
            }
            // F-8: resume an owed cloud wipe only once the account library is safe and unblocked.
            if (guestAdoption.syncAllowed(uid)) resumePendingCloudWipe(uid)
            return Result.success(Unit)
        }
        isolator.isolateIfAccountChanged(uid)
        // F-8: an accepted destructive request that never reached authoritative completion is resumed
        // here — for *this* uid only, and always through a freshly captured identity, never one borrowed
        // from whoever is signed in. A failure leaves it pending and silent; it is not lost.
        resumePendingCloudWipe(uid)
        return Result.success(Unit)
    }

    private suspend fun resumePendingCloudWipe(uid: String) {
        cloudWipeCoordinator.resumeIfPending(uid) { syncEngine.deleteAllCloudData().getOrThrow() }
    }

    override suspend fun requestEmailCode(email: String): Result<Unit> =
        sessionManager.requestEmailCode(email)

    override suspend fun signInWithEmailCode(email: String, code: String): Result<Unit> {
        return accountLifecycle.withLock {
            val signedIn = sessionManager.signInWithEmailCode(email, code)
            if (signedIn.isFailure) return@withLock signedIn
            onSignedIn()
        }
    }

    override suspend fun signInWithEmail(email: String, password: String, create: Boolean): Result<Unit> {
        return accountLifecycle.withLock {
            val signedIn = sessionManager.signInWithEmailPassword(email, password, create)
            if (signedIn.isFailure) return@withLock signedIn
            onSignedIn()
        }
    }

    private fun refreshAccount() {
        val account = sessionManager.getCurrentAccount()
        _cloudAccount.update {
            CloudAccount(
                email = account.email,
                isSignedIn = account.isSignedIn,
                isAnonymous = account.isAnonymous
            )
        }
    }

    /**
     * Signing out destroys the credential [NoteSyncEngine.deleteAllCloudData] needs, so a failure
     * there is permanent once the session is gone: the notes stay in the cloud and nothing can
     * retry. This used to discard the Result and sign out anyway, which reported success for a
     * delete that never happened — and offline or on an expired token is exactly when a user
     * reaches for "sign out and delete". Fail the sign-out instead and leave the session intact so
     * the request can be made again.
     */
    override suspend fun signOut(deleteCloudData: Boolean): Result<Unit> = accountLifecycle.withLock {
        wipeCloudDataIfAsked(deleteCloudData)?.let { return@withLock it }
        val departing = sessionManager.getCurrentAccount().userId
        // NL-03: unsynced work is sealed for this account rather than wiped, and before the session
        // ends, so a seal that cannot be written leaves the user signed in with nothing lost.
        // Deleting the cloud data is a choice to delete everything, so nothing is kept for it.
        val keepFor = departing.takeUnless { deleteCloudData }
        val adoption = guestAdoption
        if (adoption != null) {
            signOutWithGuestAdoption(adoption, departing, keepFor)
        } else {
            signOutLegacy(departing, keepFor)
        }
    }

    /** Returns a failure when a requested cloud wipe did not complete; null when there is nothing to report. */
    private suspend fun wipeCloudDataIfAsked(deleteCloudData: Boolean): Result<Unit>? {
        if (!deleteCloudData) return null
        // Persist the accepted request before any destructive work (F-8): a wipe whose record could
        // not be written does not start at all, and a wipe that fails stays owed rather than
        // forgotten, which is what makes a later session able to finish it.
        val owner = sessionManager.getCurrentAccount().userId
            ?: return Result.failure(IllegalStateException("not signed in"))
        return when (
            val outcome = cloudWipeCoordinator.requestWipe(owner, now()) {
                syncEngine.deleteAllCloudData().getOrThrow()
            }
        ) {
            is CloudWipeOutcome.NotStarted -> Result.failure(outcome.failure)
            is CloudWipeOutcome.Failed -> Result.failure(outcome.failure)
            // Nothing was wiped and the request is not owed; the caller asks for a new code (AUD-005).
            is CloudWipeOutcome.ReauthenticationRequired -> Result.failure(outcome.failure)
            CloudWipeOutcome.Completed, is CloudWipeOutcome.CompletedButStillPending -> null
        }
    }

    /** Legacy (desktop-shared) sign-out path, kept for constructions without guest adoption. */
    private suspend fun signOutLegacy(departing: String?, keepFor: String?): Result<Unit> {
        if (departing != null) {
            runCatching {
                isolator.prepareSignOut(departing, keepLocalWork = keepFor != null)
            }.onFailure { error ->
                if (error is CancellationException) throw error
                return Result.failure(error)
            }
        }
        val ended = sessionManager.signOut()
        if (ended.isFailure) {
            // Still signed in, so the live library is current and the copy just sealed is not.
            keepFor?.let { runCatching { isolator.discardSealedWork(it) } }
            if (departing != null) runCatching { isolator.cancelSignOut() }
            refreshAccount()
            return ended
        }
        // AND-S1: never let a failed local isolation throw uncaught after the session ended,
        // and never report plain success while the old library may still be live.
        val cleaned = runCatching { isolator.isolate() }
        refreshAccount()
        if (cleaned.isFailure) {
            val error = cleaned.exceptionOrNull()!!
            if (error is CancellationException) throw error
            AppLog.warn(
                "AndroidSyncManager",
                "Signed out, but local library cleanup is pending; recovery will finish it",
                error,
            )
            return Result.failure(SignOutLocalCleanupPendingException(error))
        }
        return Result.success(Unit)
    }

    /**
     * Guest-aware sign-out (AND-G1 + AND-S1).
     *
     * The durable seal/intent is written before the session ends. If the session refuses to end,
     * the seal and intent are reverted and the user stays signed in. Once the session is gone, a
     * failure to finish the local evacuation is never thrown uncaught and never reported as a plain
     * success: the guest gate stays closed, [cloudAccount] shows signed out, and a distinct
     * "cleanup pending" failure tells the UI to say a restart finishes it.
     */
    private suspend fun signOutWithGuestAdoption(
        adoption: GuestAdoptionController,
        departing: String?,
        keepFor: String?,
    ): Result<Unit> {
        if (departing != null) {
            val prepared = runCatching {
                adoption.prepareSignOut(departing, keepLocalWork = keepFor != null)
            }
            if (prepared.isFailure) {
                val error = prepared.exceptionOrNull()!!
                if (error is CancellationException) throw error
                return Result.failure(error)
            }
        }
        val ended = sessionManager.signOut()
        if (ended.isFailure) {
            if (departing != null) {
                runCatching { adoption.abortSignOut(departing, keepLocalWork = keepFor != null) }
            }
            refreshAccount()
            return ended
        }
        if (departing == null) {
            refreshAccount()
            return Result.success(Unit)
        }
        val completed = runCatching { adoption.completeSignOut(departing) }
        refreshAccount()
        if (completed.isFailure) {
            val error = completed.exceptionOrNull()!!
            if (error is CancellationException) throw error
            AppLog.warn(
                "AndroidSyncManager",
                "Signed out, but local library cleanup is pending; recovery will finish it",
                error,
            )
            return Result.failure(SignOutLocalCleanupPendingException(error))
        }
        return Result.success(Unit)
    }

    override suspend fun unsyncedWorkBeforeSignOut(): UnsyncedWork =
        syncEngine.unsyncedWorkAfterSyncAttempt()

    override suspend fun deleteAccount(): Result<Unit> {
        val origin = captureAccount()
        return runCatching<Unit> {
            val owner = origin.initiatingUid ?: error("Sign in again to delete your account.")
            accountDeletion.deleteAccount(owner)
            accountLifecycle.withLock { endDeletedAccountSession(origin) }
        }
    }

    /**
     * The account is gone, so its session and this device's copy of its notes go too. Called only on
     * a definite answer from the server. A failure here is not reported as a failed deletion: an
     * interrupted isolation is durable and completes at the next startup.
     */
    private suspend fun endDeletedAccountSession(origin: LocalCommitToken): Boolean {
        if (origin.initiatingUid == null || sessionManager.getCurrentAccount().userId != origin.initiatingUid ||
            LocalCommitGate.currentGeneration() != origin.generation) return false
        val adoption = guestAdoption
        if (adoption != null) {
            val uid = origin.initiatingUid
            // The account is gone, so nothing is kept for it; the parked guest library is restored.
            runCatching { adoption.prepareSignOut(uid, keepLocalWork = false) }
                .onFailure { failure ->
                    if (failure is CancellationException) throw failure
                    AppLog.warn("AndroidSyncManager", "Could not prepare local cleanup after deletion", failure)
                }
            runCatching { sessionManager.signOut() }
            val completed = runCatching { adoption.completeSignOut(uid) }
            refreshAccount()
            completed.onFailure { failure ->
                if (failure is CancellationException) throw failure
                AppLog.warn(
                    "AndroidSyncManager",
                    "Account deleted, but local library cleanup is pending; recovery will finish it",
                    failure,
                )
            }
            return true
        }
        // The account no longer exists, so nothing is kept for it.
        runCatching { isolator.discardSealedWork(origin.initiatingUid) }
        runCatching { isolator.prepareSignOut() }
        runCatching { sessionManager.signOut() }
        val cleaned = runCatching { isolator.isolate() }
        refreshAccount()
        cleaned.onFailure { failure ->
            if (failure is CancellationException) throw failure
            AppLog.warn(
                "AndroidSyncManager",
                "Account deleted, but local library cleanup is pending; recovery will finish it",
                failure,
            )
        }
        return true
    }

    override suspend fun syncNotes() {
        if (!prepareAccountSync()) return
        runSync({ CloudSyncEvent.Uploaded(it) }) { syncEngine.uploadAllNotes() }
    }

    override suspend fun downloadNotes() {
        if (!prepareAccountSync()) return
        var downloaded = false
        runSync({
            CloudSyncEvent.Downloaded(
                it,
                syncEngine.takeDeletedNotesCameBack(),
                syncEngine.takeEditsKeptFromDeletedNotes(),
            )
        }) {
            syncEngine.downloadAllNotes().also { downloaded = it.isSuccess }
        }
        if (downloaded) {
            try {
                rescheduleReminderAlarms()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // The notes are downloaded and reconciled; a reminder alarm that could not be
                // re-armed is retried at the next launch or download, so do not fail the sync.
                AppLog.warn(
                    "AndroidSyncManager",
                    "Could not re-arm reminder alarms after download",
                    error,
                )
            }
        }
    }

    /**
     * Lifts the cloud-wipe block and uploads, in that order: the block is what has been stopping
     * every upload, so it has to go first, and the upload is the whole point of asking.
     */
    override suspend fun allowUploadAfterCloudWipe(): Result<Unit> {
        if (!prepareAccountSync()) {
            return Result.failure(IllegalStateException("Local notes are not ready to sync yet"))
        }
        val lifted = syncEngine.allowUploadAfterCloudWipe()
        if (lifted.isSuccess) syncNotes()
        return lifted
    }

    /**
     * Before any account cloud work: resolve ownership, refuse while an undecided guest offer
     * blocks the session or the live library is not ready, then finish an owed cloud wipe.
     */
    private suspend fun prepareAccountSync(): Boolean {
        val uid = sessionManager.getCurrentAccount().userId ?: return false
        if (guestAdoption == null) {
            isolator.isolateIfAccountChanged(uid)
            return true
        }
        if (!guestAdoption.ensureReadyForSession(uid)) {
            // The offer dialog itself is the feedback while a choice is pending. Anything else
            // (failed transition / unreadable state) is surfaced rather than silently blocking.
            if (guestAdoption.offer.value == null) {
                _pendingEvent.value = CloudSyncEvent.Failure(Res.string.cloud_sync_library_not_ready)
            }
            return false
        }
        if (guestAdoption.offer.value == null) resumePendingCloudWipe(uid)
        return true
    }

    private suspend fun runSync(
        onSuccess: (Int) -> CloudSyncEvent,
        block: suspend () -> Result<Int>
    ) {
        val origin = captureAccount()
        var accountDeleted = false
        runTimedSync(
            status = _syncStatus,
            pendingEvent = _pendingEvent,
            describeError = { sessionManager.diagnose(it) },
            successEvent = onSuccess,
            onFailure = { accountDeleted = it.isAccountDeletedRefusal() },
            block = block
        )
        if (accountDeleted && accountLifecycle.withLock { endDeletedAccountSession(origin) }) {
            _syncStatus.value = CloudSyncStatus.Unknown
            _pendingEvent.value = CloudSyncEvent.AccountDeleted(elsewhere = true)
        }
    }

    override fun clearPendingEvent() {
        _pendingEvent.value = null
    }
}

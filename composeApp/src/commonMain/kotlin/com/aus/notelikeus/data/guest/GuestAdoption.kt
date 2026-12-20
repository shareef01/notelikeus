package com.aus.notelikeus.data.guest

import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Guest notes at sign-in: the explicit Import / Keep separate / Not now question
 * (`docs/GUEST_ADOPTION.md`).
 *
 * Nothing here decides *whether* guest rows are parked or restored — that is the Android
 * [GuestAdoptionCoordinator]'s lifecycle job. This file is only the surface the UI and the sync
 * entry points consume, so the dialog and the fence can be tested without a database.
 */

/** The undecided guest library the signed-in account is being asked about. */
data class GuestAdoptionOffer(
    val accountUid: String,
    val notes: Int,
    val pictures: Int,
    val fingerprint: String,
)

/** What an affirmative Import copied. [picturesSkipped] counts pictures proven absent on disk. */
data class GuestImportResult(
    val notesImported: Int,
    val picturesImported: Int,
    val picturesSkipped: Int = 0,
)

enum class GuestAdoptionFailure {
    NOT_SIGNED_IN,
    NO_OFFER,
    OFFER_CHANGED,
    NOT_READY,
    IMPORT_FAILED,
    DECISION_NOT_SAVED,
}

class GuestAdoptionException(
    val failure: GuestAdoptionFailure,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/**
 * The session ended, but the local library could not be fully evacuated/restored. The durable
 * intent/quarantine keeps account data unreachable and recovery finishes it at the next start; the
 * UI must not report this as a clean sign-out.
 */
class SignOutLocalCleanupPendingException(cause: Throwable? = null) :
    IllegalStateException("Signed out, but local cleanup is pending", cause)

/**
 * The user-facing side of the question. "Not now" is deliberately in-memory only: it decides
 * nothing, so the same set is offered again at the next sign-in or process start.
 */
interface GuestAdoptionManager {
    /** Non-null while the signed-in account has an undecided guest library. */
    val offer: StateFlow<GuestAdoptionOffer?>

    /** "Import guest notes": copy durably, then clear the guest copies. */
    suspend fun importGuestNotes(): Result<GuestImportResult>

    /** "Keep separate": record the decision for this account + fingerprint; never upload. */
    suspend fun keepGuestNotesSeparate(): Result<Unit>

    /** "Not now": decide nothing; allow this session's account sync to proceed. */
    fun dismissGuestAdoptionOffer()
}

/**
 * Fast, in-memory eligibility check for account cloud work.
 *
 * Returns false while a transition intent is pending, the live library is not provably the
 * account's, or an undecided guest offer is blocking this session. It never performs I/O: callers
 * that may need to finish a transition call [GuestAdoptionLifecycle.ensureReadyForSession] first.
 */
fun interface AccountSyncGate {
    fun syncAllowed(uid: String?): Boolean
}

/** Auth/account lifecycle hooks the Android sync manager and startup call. */
interface GuestAdoptionLifecycle {
    /** Runs before the UI is allowed to read local notes after a process start. */
    suspend fun recoverOnStartup(currentUid: String?)

    /**
     * Called immediately after authentication succeeds, before any pull/upload. Completes the
     * guest parking/account-switch transition and exposes an offer if one is pending. A failure
     * means the account's sync gate stays closed; the caller should not treat sign-in as safe.
     */
    suspend fun onSignedIn(uid: String): Result<Unit>

    /** Re-checks/resolves ownership before a sync or worker run; returns whether sync may proceed. */
    suspend fun ensureReadyForSession(uid: String?): Boolean

    /** Seal (when [keepLocalWork]) and record the sign-out intent before the session ends. */
    suspend fun prepareSignOut(uid: String, keepLocalWork: Boolean)

    /** Completes a sign-out after the session has ended: evacuate, restore guest, rotate epoch. */
    suspend fun completeSignOut(uid: String)

    /** Reverts a prepared sign-out whose session removal failed; nothing moved. */
    suspend fun abortSignOut(uid: String, keepLocalWork: Boolean)

    /** True while a crash-recoverable transition intent is recorded (fail-closed gate input). */
    fun hasPendingTransitionIntent(): Boolean

    /** How many notes are preserved in the fail-closed unattributed legacy archive (diagnostics). */
    fun quarantinedLegacyNoteCount(): Int = 0
}

interface GuestAdoptionController : GuestAdoptionManager, AccountSyncGate, GuestAdoptionLifecycle

/**
 * Process-wide read of the adoption coordinator's fail-closed state for `LocalCommitGate`'s
 * quarantine predicate. A registry rather than a Koin lookup because the gate's predicate is
 * installed while the dataset authority is constructed, before the coordinator exists.
 */
object GuestAdoptionBlocking {
    @Volatile
    private var check: (() -> Boolean)? = null

    @Volatile
    private var ownerKeyProvider: (() -> String?)? = null

    @Volatile
    private var required = false

    private val _stateVersion = MutableStateFlow(0L)

    /**
     * Bumped whenever the gate's fail-closed state can have changed. Note-list flows combine with
     * this so rows restored during sign-out become visible as soon as the gate opens instead of
     * waiting for the next database write or process start (P4-QA-002).
     */
    val stateVersion: StateFlow<Long> = _stateVersion.asStateFlow()

    /** Signals that [isBlocking] or the live owner may have changed. */
    fun notifyStateChanged() {
        _stateVersion.update { it + 1 }
    }

    /**
     * Marks this process as one where the adoption gate must fail closed until a coordinator
     * installs its check. Android's Application calls this before any widget, boot or reminder
     * receiver can read the live tables; desktop/common tests that never install a coordinator keep
     * the open default.
     */
    fun requireInstall() {
        required = true
        notifyStateChanged()
    }

    fun install(check: (() -> Boolean)?) {
        install(check, null)
    }

    /**
     * Installs both the fail-closed gate and the settled live-owner key used to bind reminder
     * alarms/notifications and deep links to the owner that armed them. Clearing the check also
     * clears the owner binding, so test resets cannot leave an owner behind.
     */
    fun install(check: (() -> Boolean)?, ownerKey: (() -> String?)?) {
        this.check = check
        ownerKeyProvider = ownerKey
        // Uninstalling is a test-only reset; clear the Android startup requirement with it so a
        // later test that intentionally runs without a coordinator is not blocked.
        if (check == null) required = false
        notifyStateChanged()
    }

    /** Fails closed when the installed check throws: a broken gate must not look open. */
    fun isBlocking(): Boolean = runCatching { check?.invoke() ?: required }.getOrDefault(true)

    /**
     * True once a process requires owner-bound navigation (Android startup) or a coordinator has
     * installed its live-owner provider. Tests that never install either keep the legacy,
     * unbound behaviour.
     */
    fun ownerBindingActive(): Boolean = required || ownerKeyProvider != null

    /**
     * The settled live-owner key (`"guest"` or the account uid), or null while ownership is not
     * established. Callers must treat null as "cannot verify" and fail closed when
     * [ownerBindingActive] is true.
     */
    fun currentOwnerKey(): String? = runCatching { ownerKeyProvider?.invoke() }.getOrNull()

    /** Fails closed a user-facing operation (e.g. backup export) while the gate is closed. */
    fun requireSettled(operation: String) {
        check(!isBlocking()) {
            "$operation is unavailable until the local library has finished opening; restart the app or retry."
        }
    }
}

/** Owner key shared by the adoption state and Android's reminder/navigation owner binding. */
internal const val GUEST_LIVE_OWNER_KEY = "guest"

internal fun GuestLiveOwner.ownerKey(): String? = when (this) {
    GuestLiveOwner.Guest -> GUEST_LIVE_OWNER_KEY
    is GuestLiveOwner.Account -> uid.takeIf { it.isNotBlank() }
    GuestLiveOwner.Unknown -> null
}

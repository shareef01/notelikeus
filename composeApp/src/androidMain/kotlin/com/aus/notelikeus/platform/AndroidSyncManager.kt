package com.aus.notelikeus.platform

import com.aus.notelikeus.data.remote.AccountDeletionTransport
import com.aus.notelikeus.data.remote.CloudSessionManager
import com.aus.notelikeus.data.remote.isAccountDeletedRefusal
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

class AndroidSyncManager(
    private val sessionManager: CloudSessionManager,
    private val syncEngine: NoteSyncEngine,
    private val isolator: LocalAccountIsolator,
    /** F-8: owns the durable record of an accepted destructive wipe request. */
    private val cloudWipeCoordinator: CloudWipeCoordinator,
    private val accountDeletion: AccountDeletionTransport,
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

    private suspend fun onSignedIn() {
        refreshAccount()
        val uid = sessionManager.getCurrentAccount().userId ?: return
        isolator.isolateIfAccountChanged(uid)
        // F-8: an accepted destructive request that never reached authoritative completion is resumed
        // here — for *this* uid only, and always through a freshly captured identity, never one borrowed
        // from whoever is signed in. A failure leaves it pending and silent; it is not lost.
        cloudWipeCoordinator.resumeIfPending(uid) { syncEngine.deleteAllCloudData().getOrThrow() }
    }

    override suspend fun requestEmailCode(email: String): Result<Unit> =
        sessionManager.requestEmailCode(email)

    override suspend fun signInWithEmailCode(email: String, code: String): Result<Unit> {
        return accountLifecycle.withLock {
            sessionManager.signInWithEmailCode(email, code).onSuccess {
                onSignedIn()
            }
        }
    }

    override suspend fun signInWithEmail(email: String, password: String, create: Boolean): Result<Unit> {
        return accountLifecycle.withLock {
            sessionManager.signInWithEmailPassword(email, password, create).onSuccess {
                onSignedIn()
            }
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
    override suspend fun signOut(deleteCloudData: Boolean): Result<Unit> {
        return accountLifecycle.withLock {
            if (deleteCloudData) {
                // Persist the accepted request before any destructive work (F-8): a wipe whose record could
                // not be written does not start at all, and a wipe that fails stays owed rather than
                // forgotten, which is what makes a later session able to finish it.
                val owner = sessionManager.getCurrentAccount().userId
                    ?: return Result.failure(IllegalStateException("not signed in"))
                when (
                    val outcome = cloudWipeCoordinator.requestWipe(owner, now()) {
                        syncEngine.deleteAllCloudData().getOrThrow()
                    }
                ) {
                    is CloudWipeOutcome.NotStarted -> return Result.failure(outcome.failure)
                    is CloudWipeOutcome.Failed -> return Result.failure(outcome.failure)
                    // Nothing was wiped and the request is not owed; the caller asks for a new code (AUD-005).
                    is CloudWipeOutcome.ReauthenticationRequired -> return Result.failure(outcome.failure)
                    CloudWipeOutcome.Completed, is CloudWipeOutcome.CompletedButStillPending -> Unit
                }
            }
            val departing = sessionManager.getCurrentAccount().userId
            // NL-03: unsynced work is sealed for this account rather than wiped, and before the session
            // ends, so a seal that cannot be written leaves the user signed in with nothing lost.
            // Deleting the cloud data is a choice to delete everything, so nothing is kept for it.
            val keepFor = departing.takeUnless { deleteCloudData }
            if (departing != null) {
                runCatching {
                    isolator.prepareSignOut(departing, keepLocalWork = keepFor != null)
                }.onFailure { error ->
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    return Result.failure(error)
                }
            }
            sessionManager.signOut()
                .onSuccess {
                    isolator.isolate()
                    refreshAccount()
                }
                .onFailure {
                    // Still signed in, so the live library is current and the copy just sealed is not.
                    keepFor?.let { runCatching { isolator.discardSealedWork(it) } }
                    if (departing != null) runCatching { isolator.cancelSignOut() }
                }
        }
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
        // The account no longer exists, so nothing is kept for it.
        runCatching { isolator.discardSealedWork(origin.initiatingUid) }
        isolator.prepareSignOut()
        runCatching { sessionManager.signOut() }
        isolator.isolate()
        refreshAccount()
        return true
    }

    override suspend fun syncNotes() {
        isolateIncomingSession()
        runSync({ CloudSyncEvent.Uploaded(it) }) { syncEngine.uploadAllNotes() }
    }

    override suspend fun downloadNotes() {
        isolateIncomingSession()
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
        isolateIncomingSession()
        val lifted = syncEngine.allowUploadAfterCloudWipe()
        if (lifted.isSuccess) syncNotes()
        return lifted
    }

    private suspend fun isolateIncomingSession() {
        sessionManager.getCurrentAccount().userId?.let { isolator.isolateIfAccountChanged(it) }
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

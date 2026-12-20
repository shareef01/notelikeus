package com.aus.notelikeus.platform

import com.aus.notelikeus.data.remote.AccountDeletionTransport
import com.aus.notelikeus.data.remote.CloudSessionAccount
import com.aus.notelikeus.data.remote.CloudSessionManager
import com.aus.notelikeus.data.sync.CloudWipeCoordinator
import com.aus.notelikeus.data.sync.LocalAccountIsolator
import com.aus.notelikeus.data.sync.NoteSyncEngine
import com.aus.notelikeus.ui.main.CloudSyncEvent
import com.aus.notelikeus.ui.main.CloudSyncStatus
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A reminder set on another device reaches this one only as part of a downloaded note. Re-arming
 * the alarms is a local side effect of a successful download; a failed or rejected download must
 * not run it, and an alarm failure must not turn a finished download into a failed sync.
 */
class AndroidSyncManagerReminderTest {

    private class FakeSession(private val uid: String?) : CloudSessionManager {
        override fun getCurrentAccount() = CloudSessionAccount(uid, uid?.let { "$it@example.com" }, uid != null, false)
        override suspend fun requestEmailCode(email: String) = Result.success(Unit)
        override suspend fun signInWithEmailCode(email: String, code: String) = Result.success(Unit)
        override suspend fun signInWithEmailPassword(
            email: String,
            password: String,
            createAccount: Boolean,
        ) = Result.success(Unit)
        override suspend fun signOut() = Result.success(Unit)
        override suspend fun ensureSignedIn() =
            uid?.let { Result.success(it) } ?: Result.failure(IllegalStateException("signed out"))
        override fun diagnose(error: Throwable) = error.message.orEmpty()
    }

    private fun manager(
        engine: NoteSyncEngine,
        rescheduleReminderAlarms: suspend () -> Unit,
    ) = AndroidSyncManager(
        sessionManager = FakeSession("alice"),
        syncEngine = engine,
        isolator = mockk<LocalAccountIsolator>(relaxed = true),
        cloudWipeCoordinator = mockk<CloudWipeCoordinator>(relaxed = true),
        accountDeletion = mockk<AccountDeletionTransport>(relaxed = true),
    ).apply {
        this.rescheduleReminderAlarms = rescheduleReminderAlarms
    }

    @Test
    fun `a successful download re-arms reminder alarms`() = runTest {
        val engine = mockk<NoteSyncEngine>(relaxed = true)
        coEvery { engine.downloadAllNotes() } returns Result.success(2)
        var rearmed = 0
        val subject = manager(engine) { rearmed++ }

        subject.downloadNotes()

        assertEquals(1, rearmed)
        assertEquals(CloudSyncStatus.Synced, subject.syncStatus.value)
    }

    @Test
    fun `a failed download does not re-arm alarms`() = runTest {
        val engine = mockk<NoteSyncEngine>(relaxed = true)
        coEvery { engine.downloadAllNotes() } returns Result.failure(IllegalStateException("offline"))
        var rearmed = 0
        val subject = manager(engine) { rearmed++ }

        subject.downloadNotes()

        assertEquals(0, rearmed)
        assertEquals(CloudSyncStatus.Error, subject.syncStatus.value)
        assertEquals(CloudSyncEvent.Failure("offline"), subject.pendingEvent.value)
    }

    @Test
    fun `an alarm failure does not turn a finished download into an error`() = runTest {
        val engine = mockk<NoteSyncEngine>(relaxed = true)
        coEvery { engine.downloadAllNotes() } returns Result.success(2)
        val subject = manager(engine) { throw IllegalStateException("alarm service unavailable") }

        subject.downloadNotes()

        assertEquals(CloudSyncStatus.Synced, subject.syncStatus.value)
        assertEquals(CloudSyncEvent.Downloaded(2, 0, 0), subject.pendingEvent.value)
    }
}

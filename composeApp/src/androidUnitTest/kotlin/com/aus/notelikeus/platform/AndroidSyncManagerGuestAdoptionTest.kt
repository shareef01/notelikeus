package com.aus.notelikeus.platform

import android.app.Application
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.data.guest.GuestAdoptionHarness
import com.aus.notelikeus.data.guest.SignOutLocalCleanupPendingException
import com.aus.notelikeus.data.remote.AccountDeletionTransport
import com.aus.notelikeus.data.remote.CloudSessionAccount
import com.aus.notelikeus.data.remote.CloudSessionManager
import com.aus.notelikeus.data.sync.CloudWipeCoordinator
import com.aus.notelikeus.data.sync.InMemoryPendingCloudWipeIntentStore
import com.aus.notelikeus.data.sync.LocalAccountIsolator
import com.aus.notelikeus.data.sync.NoteSyncEngine
import com.aus.notelikeus.domain.repository.UnsyncedWork
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

/**
 * Guest adoption through the real [AndroidSyncManager] entry points: sign-in moves nothing and
 * queues nothing, sync is refused while the offer is pending and resumes after Not now, and a
 * failed local cleanup after the session ended is reported as pending rather than as success
 * (AND-S1) and recovered on the next start.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class AndroidSyncManagerGuestAdoptionTest {
    private lateinit var app: Application

    @Before
    fun setUp() {
        app = RuntimeEnvironment.getApplication()
    }

    @After
    fun tearDown() {
        GuestAdoptionBlocking.install(null)
        com.aus.notelikeus.data.sync.LocalCommitGate.installDatasetAuthorityQuarantine(null)
    }

    private class BridgedSession(private val harness: GuestAdoptionHarness) : CloudSessionManager {
        var signOuts = 0
        var signOutFailure: Throwable? = null

        override fun getCurrentAccount(): CloudSessionAccount {
            val uid = harness.uid
            return CloudSessionAccount(uid, uid?.let { "$it@example.com" }, uid != null, false)
        }

        override suspend fun requestEmailCode(email: String) = Result.success(Unit)

        override suspend fun signInWithEmailCode(email: String, code: String): Result<Unit> {
            harness.uid = email.substringBefore('@')
            return Result.success(Unit)
        }

        override suspend fun signInWithEmailPassword(email: String, password: String, createAccount: Boolean) =
            signInWithEmailCode(email, password)

        override suspend fun signOut(): Result<Unit> {
            signOutFailure?.let { return Result.failure(it) }
            signOuts++
            harness.uid = null
            return Result.success(Unit)
        }

        override suspend fun ensureSignedIn(): Result<String> =
            harness.uid?.let { Result.success(it) } ?: Result.failure(IllegalStateException("signed out"))

        override fun diagnose(error: Throwable) = error.message.orEmpty()
    }

    private class ManagerFixture(
        val harness: GuestAdoptionHarness,
        val session: BridgedSession,
        val engine: NoteSyncEngine,
        val manager: AndroidSyncManager,
    )

    private fun managerFixture(harness: GuestAdoptionHarness): ManagerFixture {
        val session = BridgedSession(harness)
        val engine = mockk<NoteSyncEngine>(relaxed = true)
        coEvery { engine.uploadAllNotes() } returns Result.success(0)
        coEvery { engine.downloadAllNotes() } returns Result.success(0)
        coEvery { engine.unsyncedWorkAfterSyncAttempt() } returns UnsyncedWork(edits = 1)
        val manager = AndroidSyncManager(
            sessionManager = session,
            syncEngine = engine,
            isolator = mockk<LocalAccountIsolator>(relaxed = true),
            cloudWipeCoordinator = CloudWipeCoordinator(InMemoryPendingCloudWipeIntentStore()),
            accountDeletion = object : AccountDeletionTransport {
                override suspend fun deleteAccount() = Unit
            },
            guestAdoption = harness.coordinator,
            now = { 1_000L },
        )
        return ManagerFixture(harness, session, engine, manager)
    }

    @Test
    fun `sign-in uploads nothing, blocks sync while the offer is pending, and resumes after Not now`() =
        runTest(timeout = 60.seconds) {
            GuestAdoptionHarness(app).use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                val f = managerFixture(h)

                assertTrue(f.manager.signInWithEmailCode("alice@example.com", "123456").isSuccess)
                assertTrue(f.manager.cloudAccount.value.isSignedIn)
                assertEquals(GuestLiveOwnerForTest.ACCOUNT_ALICE, h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                coVerify(exactly = 0) { f.engine.uploadAllNotes() }
                coVerify(exactly = 0) { f.engine.downloadAllNotes() }
                assertTrue(h.syncCoordinator.uploads.isEmpty())

                // While the question is unanswered, neither pull nor manual sync enters the engine.
                f.manager.downloadNotes()
                f.manager.syncNotes()
                coVerify(exactly = 0) { f.engine.uploadAllNotes() }
                coVerify(exactly = 0) { f.engine.downloadAllNotes() }

                // Not now decides nothing, opens this session's gate, and sync now runs.
                h.coordinator.dismissGuestAdoptionOffer()
                assertTrue(h.coordinator.syncAllowed("alice"))
                f.manager.downloadNotes()
                coVerify(exactly = 1) { f.engine.downloadAllNotes() }
                f.manager.syncNotes()
                coVerify(exactly = 1) { f.engine.uploadAllNotes() }
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
            }
        }

    @Test
    fun `sign-in with no guest notes allows sync immediately`() = runTest(timeout = 60.seconds) {
        GuestAdoptionHarness(app).use { h ->
            h.coordinator.recoverOnStartup(null)
            val f = managerFixture(h)
            assertTrue(f.manager.signInWithEmailCode("alice@example.com", "123456").isSuccess)
            assertNull(h.coordinator.offer.value)
            assertTrue(h.coordinator.syncAllowed("alice"))
            f.manager.downloadNotes()
            coVerify(exactly = 1) { f.engine.downloadAllNotes() }
        }
    }

    @Test
    fun `sign-out after a failed local cleanup reports pending, signs out, hides old rows, and recovers`() =
        runTest(timeout = 90.seconds) {
            GuestAdoptionHarness(app).use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                val f = managerFixture(h)
                assertTrue(f.manager.signInWithEmailCode("alice@example.com", "123456").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                // The marker write fails when the sign-out tries to cross the account boundary.
                h.syncCoordinator.failBegin = true
                val result = f.manager.signOut(deleteCloudData = false)

                assertTrue(result.isFailure)
                assertIs<SignOutLocalCleanupPendingException>(result.exceptionOrNull())
                assertEquals(1, f.session.signOuts)
                assertNull(h.uid)
                assertFalse(f.manager.cloudAccount.value.isSignedIn)
                assertTrue(h.syncState.isSignOutPending())
                assertTrue(GuestAdoptionBlocking.isBlocking())
                assertFalse(h.coordinator.syncAllowed("alice"))
                // Old rows are not reachable through the fail-closed repository/UI path.
                assertNull(h.repository.getNoteById(500L))
                assertTrue(h.db.noteDao.getAllNotesForBackup().any { it.note.title == "Alice offline" })

                // Sync attempts are refused while the gate is shut.
                f.manager.downloadNotes()
                coVerify(exactly = 0) { f.engine.downloadAllNotes() }

                // Next startup completes the durable transition: account rows sealed, guest restored.
                h.buildCoordinator()
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwnerForTest.GUEST, h.store.state.owner)
                assertNull(h.store.state.intent)
                assertFalse(h.syncState.isSignOutPending())
                assertFalse(GuestAdoptionBlocking.isBlocking())
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                val seal = h.sealedStore.all().single()
                assertEquals("alice", seal.ownerUid)
                assertTrue(seal.armed)
                assertTrue(seal.payload.contains("Alice offline"))
                assertNotNull(h.repository.getNoteById(1L))
                assertNull(h.repository.getNoteById(500L))
            }
        }

    @Test
    fun `a session that refuses to end leaves the library intact and keeps the account usable`() =
        runTest(timeout = 60.seconds) {
            GuestAdoptionHarness(app).use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                val f = managerFixture(h)
                assertTrue(f.manager.signInWithEmailCode("alice@example.com", "123456").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)
                f.session.signOutFailure = IllegalStateException("network down")

                val result = f.manager.signOut(deleteCloudData = false)
                assertTrue(result.isFailure)
                assertEquals("alice", h.uid)
                assertEquals(0, f.session.signOuts)
                assertNull(h.store.state.intent)
                assertFalse(h.syncState.isSignOutPending())
                assertTrue(h.sealedStore.all().isEmpty(), "the seal written before the failed sign-out is discarded")
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertFalse(GuestAdoptionBlocking.isBlocking())
            }
        }
}

private object GuestLiveOwnerForTest {
    val GUEST = com.aus.notelikeus.data.guest.GuestLiveOwner.Guest
    val ACCOUNT_ALICE = com.aus.notelikeus.data.guest.GuestLiveOwner.Account("alice")
}

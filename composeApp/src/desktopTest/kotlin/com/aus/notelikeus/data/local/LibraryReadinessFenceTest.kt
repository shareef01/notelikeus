package com.aus.notelikeus.data.local

import androidx.room.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.sync.DatasetEpoch
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.DatasetEpochStore
import com.aus.notelikeus.data.sync.DatasetPending
import com.aus.notelikeus.data.sync.InMemoryDatasetEpochStore
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.data.sync.ScheduledWorkOrigin
import com.aus.notelikeus.domain.platform.PendingSyncKind
import com.aus.notelikeus.domain.repository.LocalCommitResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

class LibraryReadinessFenceTest {
    @Test
    fun `restored credentials do not establish ownership of guest rows`() = runTest(timeout = 30.seconds) {
        withFixture { f ->
            // Marker and epoch are present on disk before the auth process restores its session.
            f.coordinator.claimEmpty(guest)
            f.db.noteDao.insertNote(note)
            f.rawOwner = account
            val startup = LibraryReadinessFence(f.room, DatasetEpochAuthority(f.backing)) { f.rawOwner }

            assertNull(startup.capture())
            startup.refresh()
            assertNull(startup.capture())
            assertNull(startup.captureForSync(account.uid))

            f.rawOwner = null // Auth has not resolved yet, not "guest".
            assertNull(startup.capture())
            f.rawOwner = guest
            assertNull(startup.captureForSync(account.uid))
            val access = assertNotNull(startup.capture())
            val read = startup.readLocal(access) { f.db.noteDao.getNoteEntityById(1)?.title }
            assertEquals("guest note", assertIs<LocalCommitResult.Applied<String?>>(read).value)
        }
    }

    @Test
    fun `a direct read discards its result if raw credentials change while the DAO is suspended`() = runTest(timeout = 30.seconds) {
        withFixture { f ->
            f.coordinator.claimEmpty(guest)
            f.fence.refresh()
            val access = assertNotNull(f.fence.capture())
            assertIs<LocalCommitResult.Applied<Unit>>(f.fence.commitLocal(access) {
                f.db.noteDao.insertNote(note)
                Unit
            })
            val readStarted = CompletableDeferred<Unit>()
            val authChanged = CompletableDeferred<Unit>()
            val reading = async {
                f.fence.readLocal(access) {
                    val oldRows = f.db.noteDao.getNoteEntityById(note.id)
                    readStarted.complete(Unit)
                    authChanged.await()
                    oldRows
                }
            }
            readStarted.await()
            f.rawOwner = account
            authChanged.complete(Unit)
            assertIs<LocalCommitResult.StaleGeneration>(reading.await())
        }
    }

    @Test
    fun `refresh never classifies populated legacy rows or trusts a mismatched stable epoch`() = runTest(timeout = 30.seconds) {
        withFixture { f ->
            f.db.noteDao.insertNote(note)
            f.rawOwner = account
            f.fence.refresh()
            assertNull(f.fence.capture())
            assertNull(f.fence.captureForSync(account.uid))
            assertEquals(LiveLibraryState.Unclassified, f.room.state())
            assertEquals(note, f.db.noteDao.getNoteEntityById(note.id))
        }
        withFixture { f ->
            f.rawOwner = account
            val ready = f.coordinator.claimEmpty(account)
            val wrongEpoch = DatasetEpochAuthority(InMemoryDatasetEpochStore(DatasetPending(epoch = nextEpoch)))
            val startup = LibraryReadinessFence(f.room, wrongEpoch) { f.rawOwner }
            startup.refresh()
            assertNull(startup.captureForSync(account.uid))
            assertEquals(ready, f.room.state())
        }
    }

    @Test
    fun `old access is refused even when owner and epoch still match after generation advances`() = runTest(timeout = 30.seconds) {
        withFixture { f ->
            f.rawOwner = account
            f.coordinator.claimEmpty(account)
            f.fence.refresh()
            val stale = assertNotNull(f.fence.captureForSync(account.uid))
            val origin = assertNotNull(f.fence.schedulingOrigin(stale))
            assertEquals(ScheduledWorkOrigin(account.uid, firstEpoch), origin)
            assertNotNull(f.fence.resolveScheduledOrigin(origin))

            LocalCommitGate.isolate { }
            assertNull(f.fence.capture())
            f.fence.refresh()

            assertNotNull(f.fence.captureForSync(account.uid))
            assertNull(f.fence.schedulingOrigin(stale))
            assertNull(f.fence.authorizeRemoteMutationStart(stale, account.uid, "upload"))
            assertIs<LocalCommitResult.StaleGeneration>(f.fence.commitLocal(stale) { error("stale commit ran") })
        }
    }

    @Test
    fun `cloud schedules and mutation grants require the exact owner and epoch`() = runTest(timeout = 30.seconds) {
        withFixture { f ->
            f.rawOwner = account
            f.coordinator.claimEmpty(account)
            f.fence.refresh()
            val access = assertNotNull(f.fence.captureForSync(account.uid))
            val origin = assertNotNull(f.fence.schedulingOrigin(access))
            assertNull(f.fence.resolveScheduledOrigin(origin.copy(expectedUid = null)))
            assertNull(f.fence.resolveScheduledOrigin(origin.copy(expectedUid = "account-a")))
            assertNull(f.fence.resolveScheduledOrigin(origin.copy(datasetEpoch = nextEpoch)))
            assertNull(f.fence.captureForSync("account-a"))
            assertTrue(f.epochs.enqueueIfCurrent(origin.datasetEpoch, PendingSyncKind.UPLOAD, note.id, origin.expectedUid))
            val command = assertNotNull(f.epochs.takeForDispatch(PendingSyncKind.UPLOAD)).commands.single()
            val dispatched = assertNotNull(f.fence.resolveScheduledOrigin(ScheduledWorkOrigin(command.ownerUid, command.datasetEpoch)))
            assertNull(f.fence.authorizeRemoteMutationStart(dispatched, "account-B", "upload"))
            val grant = assertNotNull(f.fence.authorizeRemoteMutationStart(dispatched, account.uid, "upload"))
            assertEquals("request", grant.consumeOnce { "request" })

            f.rawOwner = LiveLibraryOwner.Account("account-B")
            assertNull(f.fence.schedulingOrigin(access))
            assertNull(f.fence.resolveScheduledOrigin(origin))
            assertNull(f.fence.authorizeRemoteMutationStart(access, account.uid, "upload"))
            assertIs<LocalCommitResult.StaleGeneration>(f.fence.readLocal(access) { error("wrong-owner read ran") })
        }
    }

    @Test
    fun `quarantine refuses all new access before the durable write or generation change`() = runTest(timeout = 30.seconds) {
        val saving = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        withFixture(wrapStore = { backing ->
            object : DatasetEpochStore by backing {
                override suspend fun save(pending: DatasetPending) {
                    if (pending.isIsolating) {
                        saving.complete(Unit)
                        release.await()
                    }
                    backing.save(pending)
                }
            }
        }) { f ->
            f.rawOwner = account
            val from = f.coordinator.claimEmpty(account)
            f.fence.refresh()
            val access = assertNotNull(f.fence.captureForSync(account.uid))
            val origin = assertNotNull(f.fence.schedulingOrigin(access))
            val generation = LocalCommitGate.currentGeneration()

            val switching = async { f.coordinator.transition(from, guest) }
            try {
                saving.await()
                assertEquals(generation, LocalCommitGate.currentGeneration())
                assertEquals(from, f.room.state())
                assertEquals(DatasetPending(epoch = firstEpoch), f.backing.durable)
                assertNull(f.fence.captureForSync(account.uid))
                assertNull(f.fence.schedulingOrigin(access))
                assertNull(f.fence.resolveScheduledOrigin(origin))
                assertNull(f.fence.authorizeRemoteMutationStart(access, account.uid, "upload"))
                assertIs<LocalCommitResult.StaleGeneration>(f.fence.readLocal(access) { error("quarantined read ran") })
            } finally {
                release.complete(Unit)
            }

            switching.await()
            f.fence.refresh()
            assertNull(f.fence.capture()) // Still carrying the departing account's credentials.
            f.rawOwner = guest
            val restored = assertNotNull(f.fence.capture())
            assertNull(f.fence.schedulingOrigin(restored))
            assertNull(f.fence.authorizeRemoteMutationStart(restored, account.uid, "upload"))
            assertNull(f.fence.resolveScheduledOrigin(origin))
        }
    }

    private suspend fun withFixture(
        wrapStore: (DatasetEpochStore) -> DatasetEpochStore = { it },
        block: suspend (Fixture) -> Unit,
    ) {
        val db = Room.inMemoryDatabaseBuilder<NotelikeusDatabase>()
            .setDriver(BundledSQLiteDriver()).build()
        try {
            block(Fixture(db, wrapStore))
        } finally {
            db.close()
        }
    }

    private class Fixture(val db: NotelikeusDatabase, wrapStore: (DatasetEpochStore) -> DatasetEpochStore) {
        val room = GuestLibraryStore(db)
        val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = firstEpoch))
        val epochs = DatasetEpochAuthority(wrapStore(backing)) { nextEpoch }
        val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
        var rawOwner: LiveLibraryOwner? = guest

        val fence = LibraryReadinessFence(room, epochs) { rawOwner }
    }

    private companion object {
        val guest = LiveLibraryOwner.Guest
        val account = LiveLibraryOwner.Account("account-A")
        val firstEpoch = DatasetEpoch("first")
        val nextEpoch = DatasetEpoch("second")
        val note = NoteEntity(
            id = 1, title = "guest note", content = "", timestamp = 0, color = 0,
            isPinned = false, isArchived = false, isTrashed = false, position = 0, reminderTimestamp = null,
        )
    }
}

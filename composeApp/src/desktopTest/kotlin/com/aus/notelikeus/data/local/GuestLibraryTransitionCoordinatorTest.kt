package com.aus.notelikeus.data.local

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.room.Room
import androidx.room.useWriterConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.sync.DatasetAuthority
import com.aus.notelikeus.data.sync.DatasetEpoch
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.DatasetEpochStore
import com.aus.notelikeus.data.sync.DatasetPending
import com.aus.notelikeus.data.sync.InMemoryDatasetEpochStore
import com.aus.notelikeus.data.sync.LibraryIsolationOwners
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.di.DesktopPendingSyncStore
import com.aus.notelikeus.domain.platform.PendingSyncKind
import com.aus.notelikeus.domain.repository.LocalCommitResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest
import okio.Path.Companion.toPath
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

class GuestLibraryTransitionCoordinatorTest {
    @Test
    fun `parking fences the old generation and restores the exact guest note on return`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = guest.epoch))
            val epochs = DatasetEpochAuthority(backing) { account.epoch }
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            assertEquals(guest, coordinator.claimEmpty(LiveLibraryOwner.Guest))
            db.noteDao.insertNote(note)
            val stale = LocalCommitGate.capture(null)
            assertTrue(epochs.enqueueIfCurrent(guest.epoch, PendingSyncKind.DELETE, note.id, null))

            assertEquals(account, coordinator.transition(guest, account.owner))
            assertEquals(account.epoch, epochs.currentEpochOrNull())
            assertTrue(backing.durable.commands.isEmpty())
            assertNull(db.noteDao.getNoteEntityById(note.id))
            assertIs<LocalCommitResult.StaleGeneration>(LocalCommitGate.commit(stale) { error("stale commit ran") })

            val returning = DatasetEpochAuthority(backing) { guestAgain.epoch }
            assertEquals(guestAgain, GuestLibraryTransitionCoordinator(room, returning).transition(account, guest.owner))
            assertEquals(guestAgain.epoch, returning.currentEpochOrNull())
            assertEquals(note, db.noteDao.getNoteEntityById(note.id))
        }
    }

    @Test
    fun `desktop resumes the recorded account after reopening both stores`() = runTest(timeout = 30.seconds) {
        withDirectory { dir ->
            val path = dir.resolve("library.db").absolutePath
            val prefs = dir.resolve("epochs.preferences_pb").absolutePath
            val job = Job()
            val store = DesktopPendingSyncStore(PreferenceDataStoreFactory.createWithPath(
                scope = CoroutineScope(job + Dispatchers.IO), produceFile = { prefs.toPath() },
            ))
            try {
                withDatabase(path) { db ->
                    store.save(DatasetPending(epoch = guest.epoch))
                    val fault = epochFault(store, Cut.AfterQuarantine)
                    val coordinator = GuestLibraryTransitionCoordinator(GuestLibraryStore(db), DatasetEpochAuthority(fault) { account.epoch })
                    coordinator.claimEmpty(guest.owner)
                    db.noteDao.insertNote(note)
                    assertFailsWith<InjectedFailure> { coordinator.transition(guest, account.owner) }
                }
            } finally {
                job.cancelAndJoin()
            }
            val reopenedJob = Job()
            val reopened = DesktopPendingSyncStore(PreferenceDataStoreFactory.createWithPath(
                scope = CoroutineScope(reopenedJob + Dispatchers.IO), produceFile = { prefs.toPath() },
            ))
            try {
                withDatabase(path) { db ->
                    val epochs = DatasetEpochAuthority(reopened) { error("Recovery minted a different epoch") }
                    val coordinator = GuestLibraryTransitionCoordinator(GuestLibraryStore(db), epochs)
                    assertFailsWith<IllegalStateException> { coordinator.transition(guest, LiveLibraryOwner.Account("different")) }
                    assertFailsWith<IllegalStateException> { epochs.beginIsolation() }
                    assertFailsWith<IllegalStateException> { LocalCommitGate.isolate { epochs.completeIsolation() } }
                    assertEquals(note, db.noteDao.getNoteEntityById(note.id))
                    assertEquals(account, coordinator.recover())
                    assertEquals(DatasetPending(epoch = account.epoch), reopened.load())
                    assertNull(db.noteDao.getNoteEntityById(note.id))
                }
            } finally {
                reopenedJob.cancelAndJoin()
            }
        }
    }

    @Test
    fun `each durable cut recovers in both directions without repeating the row move`() = runTest(timeout = 60.seconds) {
        for (returning in listOf(false, true)) for (cut in Cut.entries) withDirectory { dir ->
            val path = dir.resolve("library.db").absolutePath
            val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = guest.epoch))
            interruptTransitionAt(path, backing, returning, cut)
            recoverAfterCut(path, backing, returning, cut)
        }
    }

    private fun endpoints(returning: Boolean): Pair<LiveLibraryState.Ready, LiveLibraryState.Ready> =
        if (returning) account to guestAgain else guest to account

    /** Starts a transition (guest to account, or back) and fails it at [cut]; checks what is durable. */
    private suspend fun interruptTransitionAt(path: String, backing: InMemoryDatasetEpochStore, returning: Boolean, cut: Cut) {
        val (from, to) = endpoints(returning)
        withDatabase(path) { db ->
            val room = GuestLibraryStore(db)
            val initial = GuestLibraryTransitionCoordinator(room, DatasetEpochAuthority(backing) { account.epoch })
            initial.claimEmpty(guest.owner)
            db.noteDao.insertNote(note)
            if (returning) initial.transition(guest, account.owner)

            assertTrue(DatasetEpochAuthority(backing).enqueueIfCurrent(from.epoch, PendingSyncKind.DELETE, note.id, null))
            val epochs = DatasetEpochAuthority(epochFault(backing, cut)) { to.epoch }
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            when (cut) {
                Cut.BeforeRowsSwitched -> installTrigger(db, "NEW.nextEpoch IS NOT NULL")
                Cut.BeforeRoomReady -> installTrigger(db, "NEW.nextEpoch IS NULL")
                else -> Unit
            }
            val failure = runCatching { coordinator.transition(from, to.owner) }.exceptionOrNull()
            assertTrue(failure?.message.orEmpty().contains("injected"), "$returning $cut: $failure")
            assertEquals(when (cut) {
                Cut.BeforeQuarantine, Cut.AfterQuarantine, Cut.BeforeRowsSwitched -> from
                Cut.BeforeRoomReady -> LiveLibraryState.RowsSwitched(from, to)
                Cut.BeforeEpochReady, Cut.AfterEpochReady -> to
            }, room.state(), "$returning $cut")
            val swapped = cut >= Cut.BeforeRoomReady
            val guestRowsLive = if (swapped) returning else !returning
            assertEquals(if (guestRowsLive) note else null, db.noteDao.getNoteEntityById(note.id), "$returning $cut")
            assertEquals(guestRowsLive, db.guestLibraryDao.isParkedLibraryEmpty(), "$returning $cut")
            if (cut != Cut.BeforeQuarantine) {
                assertNull(epochs.currentEpochOrNull(), "$returning $cut: authority was published after a failure")
            }
        }
    }

    /** Reopens after [cut] and recovers: the transition completes once, without repeating the row move. */
    private suspend fun recoverAfterCut(path: String, backing: InMemoryDatasetEpochStore, returning: Boolean, cut: Cut) {
        val (from, to) = endpoints(returning)
        withDatabase(path) { db ->
            // Leave a tripwire behind: recovery after RowsSwitched must not write that marker again.
            removeTrigger(db)
            if (cut >= Cut.BeforeRoomReady) installTrigger(db, "NEW.nextEpoch IS NOT NULL")
            val epochs = DatasetEpochAuthority(backing) {
                check(cut == Cut.BeforeQuarantine) { "Recovery minted a different epoch" }
                to.epoch
            }
            val room = GuestLibraryStore(db)
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            if (cut == Cut.BeforeQuarantine) {
                assertEquals(from, coordinator.recover()) // No durable intent to replay.
                assertEquals(to, coordinator.transition(from, to.owner))
            } else {
                assertEquals(to, coordinator.recover())
            }
            assertEquals(to, coordinator.recover())
            assertEquals(DatasetPending(epoch = to.epoch), backing.durable)
            assertEquals(if (returning) note else null, db.noteDao.getNoteEntityById(note.id))
            assertEquals(returning, db.guestLibraryDao.isParkedLibraryEmpty())
        }
    }

    @Test
    fun `legacy rows and nonempty departing account rows are never cleared`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = account.epoch))
            val coordinator = GuestLibraryTransitionCoordinator(room, DatasetEpochAuthority(backing) { guestAgain.epoch })
            db.noteDao.insertNote(note)
            assertNull(coordinator.recover())
            assertFailsWith<IllegalStateException> { coordinator.claimEmpty(account.owner) }
            assertEquals(LiveLibraryState.Unclassified, room.state())
            assertEquals(note, db.noteDao.getNoteEntityById(note.id))
            db.noteDao.deleteAllNotes()
            coordinator.claimEmpty(account.owner)
            db.noteDao.insertNote(note)
            assertFailsWith<IllegalStateException> { coordinator.transition(account, guest.owner) }
            assertFailsWith<IllegalStateException> { coordinator.recover() }
            assertEquals(account, room.state())
            assertEquals(note, db.noteDao.getNoteEntityById(note.id))
            assertTrue(backing.durable.isIsolating)
        }
    }

    @Test
    fun `mismatched and legacy epochs stop rather than guessing ownership`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            assertTrue(room.claimEmptyLibrary(guest))
            db.noteDao.insertNote(note)
            for (record in listOf(
                DatasetPending(epoch = account.epoch),
                DatasetPending(epoch = guest.epoch, isolationTarget = account.epoch),
            )) {
                val backing = InMemoryDatasetEpochStore(record)
                val coordinator = GuestLibraryTransitionCoordinator(room, DatasetEpochAuthority(backing))
                assertFailsWith<IllegalStateException> { coordinator.recover() }
                assertFailsWith<IllegalStateException> { coordinator.transition(guest, account.owner) }
                assertTrue(backing.writes.isEmpty())
                assertEquals(guest, room.state())
                assertEquals(note, db.noteDao.getNoteEntityById(note.id))
            }
        }
    }

    @Test
    fun `postcommit error retries in the same process without republishing the epoch`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = guest.epoch))
            val epochs = DatasetEpochAuthority(epochFault(backing, Cut.AfterEpochReady)) { account.epoch }
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            coordinator.claimEmpty(guest.owner)
            db.noteDao.insertNote(note)
            assertFailsWith<InjectedFailure> { coordinator.transition(guest, account.owner) }
            assertEquals(account, room.state())
            assertNull(epochs.currentEpochOrNull())
            assertEquals(account, coordinator.recover())
            assertEquals(2, backing.writes.size)
            assertEquals(account.epoch, epochs.currentEpochOrNull())
        }
    }

    @Test
    fun `an unexpected readback after a failed epoch write cannot publish a stable epoch`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            val backing = InMemoryDatasetEpochStore(DatasetPending(epoch = guest.epoch))
            val faulty = epochFault(backing, Cut.BeforeEpochReady)
            var unexpectedReadback = false
            val store = object : DatasetEpochStore by faulty {
                override suspend fun load(): DatasetPending = if (unexpectedReadback) {
                    DatasetPending(epoch = guestAgain.epoch)
                } else {
                    faulty.load()
                }
            }
            val epochs = DatasetEpochAuthority(store) { account.epoch }
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            coordinator.claimEmpty(guest.owner)
            assertFailsWith<InjectedFailure> { coordinator.transition(guest, account.owner) }
            unexpectedReadback = true
            assertFailsWith<IllegalStateException> { coordinator.recover() }
            assertNull(epochs.currentEpochOrNull())
            assertEquals(account, room.state())
        }
    }

    @Test
    fun `a switched Room marker for a different account remains quarantined`() = runTest(timeout = 30.seconds) {
        withFixture { db ->
            val room = GuestLibraryStore(db)
            assertTrue(room.claimEmptyLibrary(guest))
            db.noteDao.insertNote(note)
            val marked = DatasetAuthority.Isolating(guest.epoch, account.epoch)
            assertTrue(LocalCommitGate.isolate { room.parkGuest(account, marked) })
            val inconsistent = DatasetPending(
                epoch = guest.epoch, isolationTarget = account.epoch,
                libraryIsolation = LibraryIsolationOwners(null, "different"),
            )
            val backing = InMemoryDatasetEpochStore(inconsistent)
            val epochs = DatasetEpochAuthority(backing)
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            assertFailsWith<IllegalStateException> { coordinator.recover() }
            assertEquals(inconsistent, backing.durable)
            assertNull(epochs.currentEpochOrNull())
            assertEquals(LiveLibraryState.RowsSwitched(guest, account), room.state())
            assertFalse(db.guestLibraryDao.isParkedLibraryEmpty())
            assertNull(db.noteDao.getNoteEntityById(note.id))
        }
    }

    private enum class Cut { BeforeQuarantine, AfterQuarantine, BeforeRowsSwitched, BeforeRoomReady, BeforeEpochReady, AfterEpochReady }

    private class InjectedFailure : IllegalStateException("injected epoch save fault")

    private fun epochFault(backing: DatasetEpochStore, cut: Cut) = object : DatasetEpochStore by backing {
        override suspend fun load(): DatasetPending {
            assertFalse(LocalCommitGate.mutex.isLocked, "epoch read inside commit gate")
            return backing.load()
        }

        override suspend fun save(pending: DatasetPending) {
            val write = if (pending.isIsolating) Cut.BeforeQuarantine else Cut.BeforeEpochReady
            assertEquals(!pending.isIsolating, LocalCommitGate.mutex.isLocked)
            if (cut == write) throw InjectedFailure()
            backing.save(pending)
            val after = if (pending.isIsolating) Cut.AfterQuarantine else Cut.AfterEpochReady
            if (cut == after) throw InjectedFailure()
        }
    }

    private suspend fun installTrigger(db: NotelikeusDatabase, condition: String) = db.useWriterConnection {
        it.usePrepared("CREATE TRIGGER refuse_marker BEFORE UPDATE ON guest_library WHEN $condition " +
            "BEGIN SELECT RAISE(ABORT, 'injected Room marker fault'); END") { stmt -> stmt.step() }
    }

    private suspend fun removeTrigger(db: NotelikeusDatabase) = db.useWriterConnection {
        it.usePrepared("DROP TRIGGER IF EXISTS refuse_marker") { stmt -> stmt.step() }
    }

    private suspend fun withFixture(block: suspend (NotelikeusDatabase) -> Unit) = withDirectory {
        withDatabase(it.resolve("library.db").absolutePath, block)
    }

    private suspend fun withDirectory(block: suspend (File) -> Unit) {
        val directory = Files.createTempDirectory("guest-transition").toFile()
        try {
            block(directory)
        } finally {
            directory.deleteRecursively()
        }
    }

    private suspend fun withDatabase(path: String, block: suspend (NotelikeusDatabase) -> Unit) {
        val db = open(path)
        try {
            block(db)
        } finally {
            db.close()
        }
    }

    private fun open(path: String) = Room.databaseBuilder<NotelikeusDatabase>(name = path)
        .setDriver(BundledSQLiteDriver())
        .build()

    private val guest = LiveLibraryState.Ready(LiveLibraryOwner.Guest, DatasetEpoch("guest-epoch"))
    private val account = LiveLibraryState.Ready(LiveLibraryOwner.Account("account"), DatasetEpoch("account-epoch"))
    private val guestAgain = guest.copy(epoch = DatasetEpoch("guest-again-epoch"))
    private val note = NoteEntity(
        id = 42, title = "Parked note", content = "exact", timestamp = 41, color = 8,
        isPinned = false, isArchived = false, isTrashed = true, position = 0, reminderTimestamp = null,
        attachmentsJson = """[{"id":"guest-private-picture"}]""",
    )
}

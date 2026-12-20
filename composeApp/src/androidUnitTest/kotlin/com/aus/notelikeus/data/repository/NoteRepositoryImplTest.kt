package com.aus.notelikeus.data.repository

import com.aus.notelikeus.domain.platform.PendingSyncKind
import android.content.Context
import com.aus.notelikeus.data.local.NotelikeusDatabase
import com.aus.notelikeus.data.local.dao.LabelDao
import com.aus.notelikeus.data.local.dao.NoteDao
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.platform.PlatformWidgetManager
import com.aus.notelikeus.domain.platform.SyncCoordinator
import com.aus.notelikeus.data.local.model.NoteWithLabels
import com.aus.notelikeus.data.mapper.toNoteEntity
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.domain.model.Note
import io.mockk.*
import androidx.room.Transactor
import androidx.room.TransactionScope
import androidx.room.useWriterConnection
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class NoteRepositoryImplTest {

private fun Note.toNoteWithLabels(): NoteWithLabels =
    NoteWithLabels(note = toNoteEntity(), labels = emptyList(), checklist = emptyList())


    private lateinit var repository: NoteRepositoryImpl
    private lateinit var database: NotelikeusDatabase
    private lateinit var noteDao: NoteDao
    private lateinit var labelDao: LabelDao
    private lateinit var reminderManager: ReminderManager
    private lateinit var widgetManager: PlatformWidgetManager
    private lateinit var syncCoordinator: SyncCoordinator

    @Before
    fun setup() {
        database = mockk()
        noteDao = mockk(relaxed = true)
        // A relaxed mock would report every id a new note is offered as taken, so the id would never be
        // found. Only those ids (epoch millis * 1000) are answered here; other reads keep the relaxed reply.
        coEvery { noteDao.getNoteById(more(NEW_NOTE_IDS_FROM)) } returns null
        labelDao = mockk(relaxed = true)
        reminderManager = mockk(relaxed = true)
        widgetManager = mockk(relaxed = true)
        syncCoordinator = mockk(relaxed = true)

        // Stand in for the real writer connection: hand the repository a Transactor whose
        // immediateTransaction actually runs its block, so the production code path under test
        // is the transactional one rather than a relaxed no-op.
        // immediateTransaction is an inline extension over Transactor.withTransaction, so the
        // interface method is what actually gets called and therefore what has to be stubbed.
        val transactor = mockk<Transactor>()
        coEvery { transactor.withTransaction<Any?>(any(), any()) } coAnswers {
            val txBlock = it.invocation.args[1] as suspend TransactionScope<Any?>.() -> Any?
            txBlock(mockk(relaxed = true))
        }
        mockkStatic("androidx.room.RoomDatabaseKt")
        coEvery { database.useWriterConnection<Any?>(any()) } coAnswers {
            val block = it.invocation.args[1] as suspend (Transactor) -> Any?
            block(transactor)
        }

        // The repository's only use of this dispatcher is the debounced widget refresh. On
        // Dispatchers.Unconfined that refresh waited 250 ms of real time on a background thread and
        // then ran during a later test, which kotlinx-coroutines-test reported against whichever
        // test happened to be running (UncaughtExceptionsBeforeTest). A dispatcher nothing advances
        // keeps the refresh from ever outliving the test that scheduled it.
        repository = NoteRepositoryImpl(database, noteDao, labelDao, reminderManager, widgetManager, syncCoordinator, StandardTestDispatcher())
    }

    @After
    fun tearDown() {
        unmockkStatic("androidx.room.RoomDatabaseKt")
    }

    /**
     * The editor has no `serverUpdatedAt` — `EditorState` does not carry one — so every save from
     * it builds a Note whose stamp is null, and Room's @Update rewrites the whole row. Blanking
     * that column made `cloudWinsConflict` read the cloud as holding the only confirmed revision,
     * so the next sync replaced the note the user had just edited with the stale cloud copy.
     */
    @Test
    fun `updateNote keeps the existing server stamp when the caller has none`() = runTest {
        val stored = Note(id = 1L, title = "Stored", content = "body", timestamp = 1L, color = 0)
            .copy(serverUpdatedAt = 999L)
        coEvery { noteDao.getNoteById(1L) } returns stored.toNoteWithLabels()

        repository.updateNote(
            Note(id = 1L, title = "Edited", content = "new body", timestamp = 2L, color = 0)
        )

        coVerify { noteDao.updateNote(match { it.serverUpdatedAt == 999L && it.title == "Edited" }) }
    }

    @Test
    fun `updateNote lets the sync engine move the server stamp forward`() = runTest {
        repository.updateNote(
            Note(id = 1L, title = "FromCloud", content = "c", timestamp = 2L, color = 0)
                .copy(serverUpdatedAt = 4242L)
        )

        // A caller that supplies a stamp owns it; the stored value must not be read back over it.
        coVerify { noteDao.updateNote(match { it.serverUpdatedAt == 4242L }) }
        coVerify(exactly = 0) { noteDao.getNoteById(any()) }
    }

    /**
     * The clear has to be a newer revision than the cloud's, or the sync engine's tie-break (cloud
     * wins) puts the reminder straight back, and it has to be uploaded or the cloud never hears of
     * it. Both were missing at different times: first the upload, then the stamp.
     */
    @Test
    fun `clearReminderTimestamp stamps the note as edited and queues an upload so the clear survives sync`() = runTest {
        repository.clearReminderTimestamp(7L)

        coVerify(exactly = 1) { noteDao.clearReminderTimestamp(7L, more(0L)) }
        coVerify(exactly = 1) { syncCoordinator.scheduleCurrentDatasetSync(PendingSyncKind.UPLOAD, 7L) }
    }

    @Test
    fun `insertNoteWithoutSync does not schedule an upload`() = runTest {
        val note = Note(title = "Imported", content = "", timestamp = 0L, color = 0)
        coEvery { noteDao.insertNote(any()) } returns 7L

        val result = repository.insertNoteWithoutSync(note)

        assertEquals(7L, result)
        coVerify { noteDao.insertNote(match { it.title == "Imported" }) }
        coVerify(exactly = 0) { syncCoordinator.scheduleCurrentDatasetSync(any(), any()) }
    }

    @Test
    fun `finalizeImportedNotes schedules current-dataset uploads after the caller commits`() = runTest {
        val stored = Note(id = 3L, title = "Imported", content = "", timestamp = 1L, color = 0)
        coEvery { noteDao.getNoteById(3L) } returns stored.toNoteWithLabels()

        repository.finalizeImportedNotes(listOf(3L))

        coVerify { syncCoordinator.scheduleCurrentDatasetSync(PendingSyncKind.UPLOAD, 3L) }
    }

    @Test
    fun `insertNoteWithResult inserts note and schedules a current-dataset upload`() = runTest {
        val note = Note(title = "Test", content = "Content", timestamp = 0L, color = 0)
        coEvery { noteDao.insertNote(any()) } returns 1L

        val result = repository.insertNoteWithResult(note)

        assertEquals(1L, result)
        coVerify { noteDao.insertNote(match { it.title == "Test" }) }
        coVerify { syncCoordinator.scheduleCurrentDatasetSync(PendingSyncKind.UPLOAD, 1L) }
    }

    @Test
    fun `restoreNote inserts note and schedules a current-dataset restore`() = runTest {
        val note = Note(title = "Restored", content = "Content", timestamp = 0L, color = 0)
        coEvery { noteDao.insertNote(any()) } returns 2L

        val result = repository.restoreNote(note)

        assertEquals(2L, result)
        coVerify { noteDao.insertNote(match { it.title == "Restored" }) }
        coVerify { syncCoordinator.scheduleCurrentDatasetSync(PendingSyncKind.RESTORE, 2L) }
    }

    @Test
    fun `updateNote updates note and schedules reminder`() = runTest {
        val reminderTime = System.currentTimeMillis() + 1000
        val note = Note(id = 1L, title = "Test", content = "Content", timestamp = 0L, color = 0, reminderTimestamp = reminderTime)

        repository.updateNote(note)

        coVerify { noteDao.updateNote(match { it.id == 1L }) }
        coVerify { reminderManager.scheduleReminder(1L, reminderTime) }
    }

    @Test
    fun `deleteNote cancels reminder and deletes from DAO`() = runTest {
        val note = Note(id = 1L, title = "Test", content = "Content", timestamp = 0L, color = 0)

        repository.deleteNote(note)

        coVerify { reminderManager.cancelReminder(1L) }
        coVerify { noteDao.deleteNote(any()) }
    }

    @Test
    fun `restored notes become visible as soon as the guest adoption gate opens`() = runTest {
        // P4-QA-002: sign-out restores the parked guest rows while the adoption gate is still
        // closed. The Room emission arrives during that window; if the note flow only maps each
        // Room emission, it stays empty until another write or a relaunch even though the rows
        // are already restored. The flow must re-map when the gate state changes.
        val restored = Note(id = 5L, title = "Guest note", content = "body", timestamp = 1L, color = 0)
        val roomRows = MutableStateFlow(listOf(restored.toNoteWithLabels()))
        every { noteDao.getActiveNotes() } returns roomRows
        var blocking = true
        GuestAdoptionBlocking.install({ blocking }, { "guest" })
        try {
            val emissions = mutableListOf<List<Note>>()
            val job = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                repository.getActiveNotes().collect { emissions += it }
            }
            assertEquals(emptyList<Note>(), emissions.last())

            // Rows restored and the transition settles: the gate opens with no further Room write.
            blocking = false
            GuestAdoptionBlocking.notifyStateChanged()

            assertEquals(listOf(5L), emissions.last().map { it.id })
            assertEquals("Guest note", emissions.last().single().title)
            job.cancel()
        } finally {
            GuestAdoptionBlocking.install(null)
        }
    }
}

/** The smallest id [com.aus.notelikeus.data.local.NoteIdAllocator] can hand out today. */
private const val NEW_NOTE_IDS_FROM = 1_000_000_000_000_000L

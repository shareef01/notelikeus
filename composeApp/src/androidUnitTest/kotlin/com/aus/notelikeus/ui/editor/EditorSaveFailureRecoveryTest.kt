package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.data.sync.FakeNoteRepository
import com.aus.notelikeus.domain.model.Label
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The editor side of AND-S2: what a failed write reports, and what the Retry/Discard prompt needs
 * from [EditorState] to stay alive across both steps.
 *
 * The prompt used to be keyed on `saveFailed`. Dismissing Retry cleared the flag and discarding
 * cleared it again, cancelling the keyed effect at the next snackbar suspension. The state now
 * exposes a monotonic [EditorState.saveFailureEvent] per failed write, so the prompt can advance
 * and close without its key moving, and a retry that fails again reopens it even though the state
 * flow only ever shows `saveFailed == true` to its collectors.
 *
 * These lanes pin the ViewModel contract the screen and the Compose UI lane
 * (`EditorSaveFailureFlowTest`) rely on, including the discard latch: a write that was already
 * running when the user chose to discard may fail, and that must neither reopen the prompt nor
 * allow a queued write to persist the discarded edit.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorSaveFailureRecoveryTest {

    /**
     * A [FakeNoteRepository] whose writes can be made to fail and whose duration can be stretched,
     * so an in-flight write can be raced deterministically.
     */
    private class ScriptedRepository(private val store: FakeNoteRepository) : NoteRepository by store {
        var failWrites = true
        var writeDelayMs = 0L
        var insertAttempts = 0
            private set
        var updateAttempts = 0
            private set

        override fun getActiveNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getArchivedNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getTrashedNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getLabels(): Flow<List<Label>> = flowOf(emptyList())
        override suspend fun getNextNotePosition(): Int = 0

        override suspend fun insertNoteWithResult(
            note: Note,
            commitToken: LocalCommitToken,
        ): LocalCommitResult<Long> {
            insertAttempts++
            if (writeDelayMs > 0) delay(writeDelayMs)
            if (failWrites) error("disk full")
            return store.insertNoteWithResult(note, commitToken)
        }

        override suspend fun updateNote(
            note: Note,
            commitToken: LocalCommitToken,
        ): LocalCommitResult<Unit> {
            updateAttempts++
            if (writeDelayMs > 0) delay(writeDelayMs)
            if (failWrites) error("disk full")
            return store.updateNote(note, commitToken)
        }
    }

    private lateinit var store: FakeNoteRepository
    private lateinit var repository: ScriptedRepository
    private val provider = FakeLocalCommitTokenProvider()

    @Before
    fun setup() {
        Dispatchers.setMain(StandardTestDispatcher())
        store = FakeNoteRepository()
        repository = ScriptedRepository(store)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel(handle: SavedStateHandle = SavedStateHandle()) = EditorViewModel(
        repository,
        mockk<ReminderManager>(relaxed = true),
        handle,
        null,
        attachmentsEnabled = { false },
        localCommitTokenProvider = provider,
    )

    private suspend fun storedNote(id: Long): Note? = store.getNoteById(id)

    @Test
    fun `every failed write advances the failure event and a retry stores the edit once`() = runTest {
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        val first = subject.saveLocallyAndAwait()
        assertTrue("the first write must fail", first is LocalSaveResult.Failed)
        assertTrue(subject.state.value.saveFailed)
        assertEquals(1L, subject.state.value.saveFailureEvent)
        assertEquals("Groceries", subject.state.value.title)
        assertNull("a failed insert must not adopt an id", subject.state.value.id)
        assertEquals(1, repository.insertAttempts)

        // A second failed attempt must be a new event: consumers that only ever saw saveFailed
        // stay true still need the prompt to open again.
        val second = subject.saveLocallyAndAwait()
        assertTrue(second is LocalSaveResult.Failed)
        assertTrue(subject.state.value.saveFailed)
        assertEquals(2L, subject.state.value.saveFailureEvent)
        assertEquals(2, repository.insertAttempts)

        repository.failWrites = false
        val saved = subject.saveLocallyAndAwait()
        assertTrue("a recovered retry must save", saved is LocalSaveResult.Saved)
        assertFalse(subject.state.value.saveFailed)
        assertEquals("a success does not invent a failure event", 2L, subject.state.value.saveFailureEvent)
        assertEquals("the note is inserted once, on the retry", 3, repository.insertAttempts)

        val savedId = (saved as LocalSaveResult.Saved).noteId
        assertEquals(savedId, subject.state.value.id)
        assertEquals("Groceries", storedNote(savedId)?.title)
        assertEquals("one row, no duplicates", 1, store.getAllNotesForBackup().size)
    }

    @Test
    fun `typing while the failure is unresolved keeps the latest edit and its failure reopens the prompt`() = runTest {
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        assertTrue(subject.saveLocallyAndAwait() is LocalSaveResult.Failed)
        assertEquals(1L, subject.state.value.saveFailureEvent)

        // The person keeps typing while the Retry prompt is up; the debounce fires and fails.
        subject.onTitleChange("Groceries and milk")
        testScheduler.advanceTimeBy(1_100)
        advanceUntilIdle()

        assertEquals("the latest words are still in the editor", "Groceries and milk", subject.state.value.title)
        assertTrue(subject.state.value.saveFailed)
        assertEquals("the autosave failure reopened the prompt", 2L, subject.state.value.saveFailureEvent)
        assertNull(subject.state.value.id)
        assertEquals(2, repository.insertAttempts)

        repository.failWrites = false
        val saved = subject.saveLocallyAndAwait()
        assertTrue(saved is LocalSaveResult.Saved)
        val savedId = (saved as LocalSaveResult.Saved).noteId
        assertEquals("Groceries and milk", storedNote(savedId)?.title)
        assertFalse(subject.state.value.saveFailed)
        assertEquals(2L, subject.state.value.saveFailureEvent)
    }

    @Test
    fun `discarding after a failure latches the discard and refuses later writes`() = runTest {
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        assertTrue(subject.saveLocallyAndAwait() is LocalSaveResult.Failed)
        assertEquals(1L, subject.state.value.saveFailureEvent)
        assertTrue(subject.state.value.saveFailed)

        subject.discardUnsavedChanges()

        assertFalse("the unresolved failure is gone", subject.state.value.saveFailed)
        assertEquals("discard does not invent a failure event", 1L, subject.state.value.saveFailureEvent)
        assertNull(subject.state.value.id)
        assertEquals(1, repository.insertAttempts)

        // The editor is closing, so any edit queued behind the discard must be refused, not saved.
        subject.onTitleChange("Groceries and milk")
        subject.saveNote()
        advanceUntilIdle()

        assertEquals("a queued save must not persist the discarded edit", 1, repository.insertAttempts)
        assertEquals("Groceries and milk", subject.state.value.title)
        assertTrue(store.getAllNotesForBackup().isEmpty())
        assertEquals(1L, subject.state.value.saveFailureEvent)
    }

    @Test
    fun `an in-flight write that fails while discard waits neither reopens the prompt nor blocks the discard`() = runTest {
        repository.writeDelayMs = 500
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1_100) // the autosave countdown is over; the insert is in flight
        runCurrent()
        assertEquals(1, repository.insertAttempts)

        val discard = launch { subject.discardUnsavedChanges() }
        runCurrent()
        assertFalse("discard must wait for the write already running", discard.isCompleted)

        advanceUntilIdle()

        assertTrue("the in-flight failure must not strand the discard", discard.isCompleted)
        assertFalse("the superseded failure must not mark the editor failed", subject.state.value.saveFailed)
        assertEquals(
            "a write that failed after the discard started must not reopen the prompt",
            0L,
            subject.state.value.saveFailureEvent,
        )
        assertNull(subject.state.value.id)
        assertEquals(1, repository.insertAttempts)
        assertTrue(store.getAllNotesForBackup().isEmpty())

        // And the latch still holds: a later edit/save cannot commit what was discarded.
        subject.onTitleChange("Groceries and milk")
        subject.saveNote()
        advanceUntilIdle()
        assertEquals(1, repository.insertAttempts)
        assertTrue(store.getAllNotesForBackup().isEmpty())
    }

    @Test
    fun `a failed update keeps the stored row and the retry writes the latest edit once`() = runTest {
        store.updateNote(
            Note(id = 1L, title = "Original", content = "old body", timestamp = 1L, color = 0),
        )
        val subject = viewModel(SavedStateHandle(mapOf("noteId" to 1L)))
        advanceUntilIdle()
        assertEquals("Original", subject.state.value.title)
        assertTrue(subject.state.value.isSavedLocally)

        subject.onContentValueChange(TextFieldValue("new body"))
        val first = subject.saveLocallyAndAwait()
        assertTrue("the update must fail", first is LocalSaveResult.Failed)
        assertTrue(subject.state.value.saveFailed)
        assertEquals(1L, subject.state.value.saveFailureEvent)
        assertEquals("new body", subject.state.value.content)
        assertEquals("the stored row is untouched by the failed save", "old body", storedNote(1L)?.content)
        assertEquals(1, repository.updateAttempts)

        repository.failWrites = false
        val saved = subject.saveLocallyAndAwait()
        assertTrue(saved is LocalSaveResult.Saved)
        assertFalse(subject.state.value.saveFailed)
        assertEquals(1L, subject.state.value.saveFailureEvent)
        assertEquals("new body", storedNote(1L)?.content)
        assertEquals(2, repository.updateAttempts)
        assertEquals("the retry updates the same row, never inserts", 0, repository.insertAttempts)
    }
}

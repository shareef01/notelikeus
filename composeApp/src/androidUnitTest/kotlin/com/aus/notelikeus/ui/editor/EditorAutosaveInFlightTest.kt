package com.aus.notelikeus.ui.editor

import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * A keystroke (or an explicit save, or Back) that arrives while an autosave write is already
 * running must not cancel that write.
 *
 * [EditorViewModel.triggerAutosave] used to cancel `autosaveJob` unconditionally, and that job is
 * the coroutine running [EditorViewModel.persistNote] once the 1 s countdown has elapsed. Cancelling
 * it can interrupt the save after Room has inserted the row but before the editor has adopted the
 * id Room issued. The next save then sees `id == null` and inserts the note a second time, so the
 * user ends up with two copies. The countdown itself may still be cut short; only a started write
 * is protected.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorAutosaveInFlightTest {

    private lateinit var repository: NoteRepository

    @Before
    fun setup() {
        Dispatchers.setMain(StandardTestDispatcher())
        repository = mockk(relaxed = true)
        every { repository.getLabels() } returns flowOf(emptyList())
        every { repository.getActiveNotes() } returns flowOf(emptyList())
        every { repository.getArchivedNotes() } returns flowOf(emptyList())
        every { repository.getTrashedNotes() } returns flowOf(emptyList())
        coEvery { repository.getNoteById(any()) } returns null
        coEvery { repository.getNextNotePosition() } returns 0
        coEvery { repository.updateNote(any(), any<LocalCommitToken>()) } returns LocalCommitResult.Applied(Unit)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private val provider = FakeLocalCommitTokenProvider()

    private fun viewModel() = EditorViewModel(
        repository,
        mockk<ReminderManager>(relaxed = true),
        SavedStateHandle(),
        null,
        attachmentsEnabled = { false },
        localCommitTokenProvider = provider,
    )

    /**
     * Models the hazard: the insert creates its row and only then suspends before returning the id,
     * which is the window in which a cancellation would leave an unadopted row behind.
     */
    private fun insertThatCommitsBeforeReturning(counter: IntArray) {
        coEvery { repository.insertNoteWithResult(any(), any<LocalCommitToken>()) } coAnswers {
            counter[0]++
            delay(500)
            LocalCommitResult.Applied(7L)
        }
    }

    @Test
    fun `typing while the autosave write is running neither cancels it nor inserts the note twice`() = runTest {
        val inserts = intArrayOf(0)
        insertThatCommitsBeforeReturning(inserts)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1100) // countdown elapsed, the insert is in flight
        runCurrent()
        subject.onTitleChange("Groceries and milk") // a keystroke lands while the write runs
        advanceUntilIdle()

        assertEquals("the started insert must not be repeated", 1, inserts[0])
        assertEquals(7L, subject.state.value.id)
        assertEquals("Groceries and milk", subject.state.value.title)
        coVerify(exactly = 1) {
            repository.updateNote(
                match<Note> { it.id == 7L && it.title == "Groceries and milk" },
                any<LocalCommitToken>(),
            )
        }
    }

    @Test
    fun `leaving the editor while the autosave write is running does not insert the note twice`() = runTest {
        val inserts = intArrayOf(0)
        insertThatCommitsBeforeReturning(inserts)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1100)
        runCurrent()
        val result = subject.saveLocallyAndAwait() // Back pressed while the write runs
        advanceUntilIdle()

        // What started as a countdown became a write; by the time Back's save acquires the mutex
        // the note is already stored, so Saved and Unchanged are both honest answers.
        assertTrue(result is LocalSaveResult.Saved || result is LocalSaveResult.Unchanged)
        assertEquals("the started insert must not be repeated", 1, inserts[0])
        assertEquals(7L, subject.state.value.id)
    }

    @Test
    fun `an explicit save while the autosave write is running does not insert the note twice`() = runTest {
        val inserts = intArrayOf(0)
        insertThatCommitsBeforeReturning(inserts)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1100)
        runCurrent()
        subject.saveNote()
        advanceUntilIdle()

        assertEquals("the started insert must not be repeated", 1, inserts[0])
        assertEquals(7L, subject.state.value.id)
    }

    /**
     * Discard must not race a write that is already running: releasing staged bytes while a save
     * could still bind them, or letting a queued write persist the discarded edit after discard
     * returns, are the gaps left once in-flight writes are no longer cancelled.
     */
    @Test
    fun `discarding waits for an in-flight write and refuses writes queued after it`() = runTest {
        val inserts = intArrayOf(0)
        insertThatCommitsBeforeReturning(inserts)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1100) // countdown elapsed, the insert is in flight
        runCurrent()

        val discard = launch { subject.discardUnsavedChanges() }
        runCurrent()
        assertFalse("discard must wait for the write already running", discard.isCompleted)

        advanceUntilIdle()
        assertTrue("the in-flight write finished and discard completed", discard.isCompleted)
        assertEquals(1, inserts[0])

        // A later edit/save must not commit the content the person just discarded.
        subject.onTitleChange("Groceries and milk")
        subject.saveNote()
        advanceUntilIdle()
        assertEquals(1, inserts[0])
        coVerify(exactly = 0) { repository.updateNote(any(), any<LocalCommitToken>()) }
    }

    @Test
    fun `a keystroke during the countdown still postpones the write`() = runTest {
        val inserts = intArrayOf(0)
        insertThatCommitsBeforeReturning(inserts)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("G")
        testScheduler.advanceTimeBy(600)
        subject.onTitleChange("Groceries") // restarts the 1 s delay
        testScheduler.advanceTimeBy(600) // 1.2 s after the first key, only 0.6 s after the second
        runCurrent()
        assertEquals("the debounce is not over yet", 0, inserts[0])

        advanceUntilIdle()
        assertEquals(1, inserts[0])
    }
}

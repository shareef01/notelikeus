package com.aus.notelikeus.ui.editor

import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.repository.LocalCommitToken
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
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
 * NAT-03: an edit made less than a second before the app was backgrounded and killed was lost,
 * because the 1 s autosave countdown was the only thing that wrote it. Stopping the editor now
 * saves it at once.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorFlushOnStopTest {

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
        coEvery { repository.insertNoteWithResult(any(), any()) } returns LocalCommitResult.Applied(7L)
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

    @Test
    fun `an edit inside the autosave delay is saved when the editor stops`() = runTest {
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        runCurrent() // no time passes: the 1 s countdown has not finished
        coVerify(exactly = 0) { repository.insertNoteWithResult(any(), any()) }

        subject.flushPendingAutosave()
        runCurrent()

        coVerify(exactly = 1) { repository.insertNoteWithResult(any(), any()) }
        advanceUntilIdle()
        // The cancelled countdown does not write a second time.
        coVerify(exactly = 1) { repository.insertNoteWithResult(any(), any()) }
        assertFalse(subject.autosavePending.value)
    }

    @Test
    fun `stopping with nothing waiting writes nothing`() = runTest {
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.flushPendingAutosave()
        advanceUntilIdle()

        coVerify(exactly = 0) { repository.insertNoteWithResult(any(), any()) }
    }

    @Test
    fun `a flush while the write is already running does not cancel or repeat it`() = runTest {
        var inserts = 0
        coEvery { repository.insertNoteWithResult(any(), any<LocalCommitToken>()) } coAnswers {
            inserts++
            delay(500)
            LocalCommitResult.Applied(7L)
        }
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        subject.flushPendingAutosave()
        runCurrent()
        // Pause, resume, pause while the first write is still in flight.
        subject.flushPendingAutosave()
        subject.flushPendingAutosave()
        advanceUntilIdle()

        assertEquals(1, inserts)
        assertEquals(7L, subject.state.value.id)
        assertTrue(subject.state.value.isSavedLocally)
    }

    @Test
    fun `a flush after the countdown has started its write leaves that write alone`() = runTest {
        var inserts = 0
        coEvery { repository.insertNoteWithResult(any(), any<LocalCommitToken>()) } coAnswers {
            inserts++
            delay(500)
            LocalCommitResult.Applied(7L)
        }
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        testScheduler.advanceTimeBy(1100) // countdown done, insert running
        runCurrent()
        subject.flushPendingAutosave()
        advanceUntilIdle()

        assertEquals(1, inserts)
        assertEquals(7L, subject.state.value.id)
    }

    @Test
    fun `an edit after a flush updates the note the flush created`() = runTest {
        coEvery { repository.updateNote(any<Note>(), any<LocalCommitToken>()) } returns LocalCommitResult.Applied(Unit)
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        subject.flushPendingAutosave()
        runCurrent()
        subject.onTitleChange("Groceries and milk")
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.insertNoteWithResult(any(), any()) }
        coVerify(exactly = 1) { repository.updateNote(match<Note> { it.id == 7L && it.title == "Groceries and milk" }, any<LocalCommitToken>()) }
    }

    @Test
    fun `an account change before the pause keeps the old draft out of the new account`() = runTest {
        var committed = 0
        coEvery { repository.insertNoteWithResult(any(), any<LocalCommitToken>()) } coAnswers {
            LocalCommitGate.commit(secondArg<LocalCommitToken>()) {
                committed++
                7L
            }
        }
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Draft from the old account")
        LocalCommitGate.isolate { } // sign-out / switch lands before the pause
        subject.flushPendingAutosave()
        advanceUntilIdle()

        assertEquals("nothing written into the new account", 0, committed)
        assertEquals(null, subject.state.value.id)
        assertFalse("a refusal is not a write failure", subject.state.value.saveFailed)
        assertEquals("Draft from the old account", subject.state.value.title)
    }

    @Test
    fun `a failed flush leaves the draft in the editor and marks it unsaved`() = runTest {
        coEvery { repository.insertNoteWithResult(any(), any<LocalCommitToken>()) } throws RuntimeException("disk full")
        val subject = viewModel()
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        subject.onTitleChange("Groceries")
        subject.flushPendingAutosave()
        advanceUntilIdle()

        assertTrue(subject.state.value.saveFailed)
        assertFalse(subject.state.value.isSavedLocally)
        assertEquals(null, subject.state.value.id)
        assertEquals("Groceries", subject.state.value.title)
    }
}

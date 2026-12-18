package com.aus.notelikeus.ui.editor

import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertFalse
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

    private fun viewModel() = EditorViewModel(
        repository,
        mockk<ReminderManager>(relaxed = true),
        SavedStateHandle(),
        null,
        attachmentsEnabled = { false },
        localCommitTokenProvider = FakeLocalCommitTokenProvider(),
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
}

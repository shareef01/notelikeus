package com.aus.notelikeus.ui.editor

import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * UX27-16: a new note gets its id from its first save, but the route that opened the editor still
 * says "new note". After process death Android restores that route and the editor's
 * [SavedStateHandle], so the id has to live in the handle, and re-applying the same route must not
 * throw it away; otherwise the editor reopens blank and the saved words sit in the library as a
 * note the user is no longer looking at.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorProcessDeathTest {

    private lateinit var repository: NoteRepository
    private lateinit var reminderManager: ReminderManager

    @Before
    fun setup() {
        Dispatchers.setMain(StandardTestDispatcher())
        repository = mockk(relaxed = true)
        reminderManager = mockk(relaxed = true)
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

    private fun viewModel(handle: SavedStateHandle) = EditorViewModel(
        repository,
        reminderManager,
        handle,
        null,
        attachmentsEnabled = { false },
        localCommitTokenProvider = FakeLocalCommitTokenProvider(),
    )

    @Test
    fun `a restored process reopens the new note it saved, not a blank one`() = runTest {
        val handle = SavedStateHandle()
        val first = viewModel(handle)
        first.setRouteArgs(null, null)
        advanceUntilIdle()
        first.onTitleChange("Groceries")
        assertEquals(LocalSaveResult.Saved(7L), first.saveLocallyAndAwait())

        // The process dies; Android rebuilds the editor from the same handle and the same route.
        coEvery { repository.getNoteById(7L) } returns Note(id = 7L, title = "Groceries", content = "", timestamp = 1L, color = 0)
        val restored = viewModel(handle)
        restored.setRouteArgs(null, null)
        advanceUntilIdle()

        assertEquals(7L, restored.state.value.id)
        assertEquals("Groceries", restored.state.value.title)
    }

    @Test
    fun `re-applying the new-note route after a save keeps the note`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        subject.onTitleChange("Groceries")
        subject.saveLocallyAndAwait()

        // A rotation recomposes the route, which applies its arguments again.
        subject.setRouteArgs(null, null)
        advanceUntilIdle()

        assertEquals(7L, subject.state.value.id)
        assertEquals("Groceries", subject.state.value.title)
    }

    @Test
    fun `a route to another note still opens that note`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        subject.onTitleChange("Groceries")
        subject.saveLocallyAndAwait()

        coEvery { repository.getNoteById(9L) } returns Note(id = 9L, title = "Other", content = "", timestamp = 1L, color = 0)
        subject.setRouteArgs(9L, null)
        advanceUntilIdle()

        // Only the id: fields typed earlier in this editor are still merged over a loaded note
        // (the per-field edit flags are never reset), recorded as UX27-44.
        assertEquals(9L, subject.state.value.id)
    }
}

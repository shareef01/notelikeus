package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * UX27-18: the footer kept saying "Saved" while new typing waited for the 1 s autosave, because
 * [EditorState.isSavedLocally] describes the last save and no edit cleared it. An edit now sets
 * [EditorState.autosavePending] (shown as "Saving…") until a save takes it; moving the caret,
 * which changes nothing, does not.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorPendingEditStatusTest {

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
    fun `an edit is pending until the autosave takes it`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        assertFalse(subject.state.value.autosavePending)

        subject.onTitleChange("Groceries")
        assertTrue("typed, not yet saved", subject.state.value.autosavePending)

        advanceUntilIdle()
        assertFalse("the autosave took it", subject.state.value.autosavePending)
        assertEquals(7L, subject.state.value.id)
        assertTrue(subject.state.value.isSavedLocally)
    }

    @Test
    fun `moving the caret in a saved note is not a pending edit`() = runTest {
        coEvery { repository.getNoteById(5L) } returns Note(id = 5L, title = "Trip", content = "passport", timestamp = 1L, color = 0)
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(5L, null)
        advanceUntilIdle()

        subject.onContentValueChange(TextFieldValue("passport", selection = TextRange(3)))
        assertFalse(subject.state.value.autosavePending)
    }
}

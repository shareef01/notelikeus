package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.model.ChecklistItem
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
 * UX27-20: the Android editor had no text undo or redo, and removing a checklist item could not be
 * taken back. Typing is now recorded in steps (a pause starts a new one) for Undo and Redo, and a
 * removed item can be put back where it was.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorTextUndoTest {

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

    private fun type(subject: EditorViewModel, text: String) =
        subject.onContentValueChange(TextFieldValue(text, selection = TextRange(text.length)))

    @Test
    fun `undo takes back a burst of typing and redo puts it back`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        assertFalse(subject.state.value.canUndoText)

        type(subject, "p")
        type(subject, "pa")
        type(subject, "pas")
        assertTrue(subject.state.value.canUndoText)
        assertFalse(subject.state.value.canRedoText)

        subject.undoText()
        assertEquals("one burst is one step", "", subject.state.value.content)
        assertTrue(subject.state.value.canRedoText)

        subject.redoText()
        assertEquals("pas", subject.state.value.content)
        assertEquals(TextRange(3), subject.state.value.contentValue.selection)

        // New typing after an undo drops what could have been redone.
        subject.undoText()
        type(subject, "x")
        assertFalse(subject.state.value.canRedoText)
    }

    @Test
    fun `a moved caret is not a step, and converting the body clears the history`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        subject.onContentValueChange(TextFieldValue("", selection = TextRange(0)))
        assertFalse(subject.state.value.canUndoText)

        type(subject, "milk")
        subject.convertContentToChecklist()
        assertFalse(subject.state.value.canUndoText)
    }

    @Test
    fun `a removed checklist item is put back where it was`() = runTest {
        val subject = viewModel(SavedStateHandle())
        subject.setRouteArgs(null, null)
        advanceUntilIdle()
        type(subject, "milk\neggs\nbread")
        subject.convertContentToChecklist()
        val eggs: ChecklistItem = subject.state.value.checklist[1]

        subject.removeChecklistItem(eggs.id!!)
        assertEquals(listOf("milk", "bread"), subject.state.value.checklist.map { it.text })

        subject.restoreChecklistItem(eggs, 1)
        assertEquals(listOf("milk", "eggs", "bread"), subject.state.value.checklist.map { it.text })
        subject.restoreChecklistItem(eggs, 1)
        assertEquals("restoring twice adds it once", 3, subject.state.value.checklist.size)
    }
}

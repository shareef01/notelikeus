package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.platform.ReminderManager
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * UX27-17: typing `[] ` at the start of a line used to turn the whole note into a checklist —
 * every line trimmed, blank lines dropped, the trigger kept as a literal "[]" item — with no undo,
 * and converting back dropped the ticks. The shortcut now only starts a checklist in an otherwise
 * empty note; in a note with words it leaves the text as typed.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorChecklistShortcutTest {

    private lateinit var repository: NoteRepository
    private lateinit var reminderManager: ReminderManager

    @Before
    fun setup() {
        Dispatchers.setMain(StandardTestDispatcher())
        repository = mockk(relaxed = true)
        reminderManager = mockk(relaxed = true)
        every { repository.getLabels() } returns flowOf(emptyList())
        coEvery { repository.getNoteById(any()) } returns null
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = EditorViewModel(
        repository,
        reminderManager,
        SavedStateHandle(),
        null,
        attachmentsEnabled = { false },
        localCommitTokenProvider = FakeLocalCommitTokenProvider(),
    )

    /** Types [typed] one character at a time at the end of the body. */
    private fun EditorViewModel.type(typed: String) {
        for (character in typed) {
            val text = state.value.contentValue.text + character
            onContentValueChange(TextFieldValue(text, TextRange(text.length)))
        }
    }

    @Test
    fun `in an empty note the shortcut starts a checklist with one empty item`() = runTest {
        val subject = viewModel()
        advanceUntilIdle()

        subject.type("[] ")

        val state = subject.state.value
        assertEquals("", state.content)
        assertEquals(1, state.checklist.size)
        assertEquals("", state.checklist.single().text)
    }

    @Test
    fun `in a note with words the shortcut leaves the text as typed`() = runTest {
        val subject = viewModel()
        advanceUntilIdle()
        val words = "Groceries\n\n  milk\n"
        subject.onContentValueChange(TextFieldValue(words, TextRange(words.length)))

        subject.type("[] ")

        val state = subject.state.value
        assertTrue("still a text note", state.checklist.isEmpty())
        assertEquals("$words[] ", state.content)
    }
}

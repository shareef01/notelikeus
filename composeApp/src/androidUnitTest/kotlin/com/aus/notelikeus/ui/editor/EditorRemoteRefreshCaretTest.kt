package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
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
 * UX27-22: when another device's edit reached a note open with no pending typing, the editor
 * rebuilt the body as `TextFieldValue(content)`, which puts the caret at 0. The caret now stays
 * where the user put it, clamped to the new words (as UX27-06 on the web).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditorRemoteRefreshCaretTest {

    private lateinit var repository: NoteRepository
    private val active = MutableStateFlow<List<Note>>(emptyList())

    private fun note(content: String, serverUpdatedAt: Long) = Note(
        id = 5L,
        title = "Trip",
        content = content,
        timestamp = 1L,
        color = 0,
        serverUpdatedAt = serverUpdatedAt,
    )

    @Before
    fun setup() {
        Dispatchers.setMain(StandardTestDispatcher())
        repository = mockk(relaxed = true)
        every { repository.getLabels() } returns flowOf(emptyList())
        every { repository.getActiveNotes() } returns active
        every { repository.getArchivedNotes() } returns flowOf(emptyList())
        every { repository.getTrashedNotes() } returns flowOf(emptyList())
        coEvery { repository.getNoteById(5L) } returns note("Hello wonderful world", serverUpdatedAt = 1L)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `a remote edit keeps the caret where the user put it, clamped to the new words`() = runTest {
        active.value = listOf(note("Hello wonderful world", serverUpdatedAt = 1L))
        val subject = EditorViewModel(
            repository,
            mockk<ReminderManager>(relaxed = true),
            SavedStateHandle(),
            null,
            attachmentsEnabled = { false },
            localCommitTokenProvider = FakeLocalCommitTokenProvider(),
        )
        subject.setRouteArgs(5L, null)
        advanceUntilIdle()

        // The user puts the caret after "Hello wo"; the words don't change, so nothing is saved.
        subject.onContentValueChange(TextFieldValue("Hello wonderful world", selection = TextRange(8)))
        advanceUntilIdle()

        active.value = listOf(note("Hello brave new world", serverUpdatedAt = 2L))
        advanceUntilIdle()
        assertEquals("Hello brave new world", subject.state.value.content)
        assertEquals(TextRange(8), subject.state.value.contentValue.selection)

        active.value = listOf(note("Hi", serverUpdatedAt = 3L))
        advanceUntilIdle()
        assertEquals("Hi", subject.state.value.content)
        assertEquals(TextRange(2), subject.state.value.contentValue.selection)
    }
}

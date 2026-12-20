package com.aus.notelikeus.ui.editor

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.runComposeUiTest
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.aus.notelikeus.data.sync.FakeNoteRepository
import com.aus.notelikeus.data.sync.actionToken
import com.aus.notelikeus.domain.model.Label
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.model.ThemeBase
import com.aus.notelikeus.domain.model.ThemePreference
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.domain.repository.LocalCommitTokenProvider
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.ui.theme.NotelikeusTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The editor's failed-save prompt, driven through the real [EditorScreen] and a real
 * [EditorViewModel] on the Compose UI test harness.
 *
 * AND-S2: the prompt used to be a `LaunchedEffect(state.saveFailed)`. Dismissing the Retry prompt
 * called `clearSaveFailure()` and the Discard action called `discardUnsavedChanges()`, both of
 * which flip `saveFailed` back to false — so the keyed effect was cancelled at the next snackbar
 * suspension. The Discard snackbar vanished before it could be answered and `onBack()` never ran,
 * leaving the editor open with the edit stranded and `discardInProgress` set.
 *
 * These tests pin the whole hand-off: failure -> Retry (fail again) -> Retry (succeed) -> leave,
 * and failure -> dismiss -> Discard -> leave exactly once, with the edit untouched until it is
 * either saved or explicitly discarded.
 */
@OptIn(ExperimentalTestApi::class, ExperimentalCoroutinesApi::class)
class EditorSaveFailureFlowTest {

    /**
     * The ViewModel's autosave countdown must not fire mid-test: these lanes drive saving through
     * Back and the snackbar only, and a real 1s swing timer racing them made the insert count
     * depend on how long the first composition took. An unconfined *test* dispatcher runs the
     * ViewModel's launches eagerly up to their first delay and never advances that delay.
     */
    @BeforeTest
    fun pinMainDispatcher() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @AfterTest
    fun restoreMainDispatcher() {
        Dispatchers.resetMain()
    }

    private class TestLifecycleOwner : LifecycleOwner {
        // createUnsafe skips the main-thread assertion; the test builds this before composition.
        private val registry = LifecycleRegistry.createUnsafe(this).apply {
            currentState = Lifecycle.State.RESUMED
        }
        override val lifecycle: Lifecycle get() = registry
    }

    private object NoopReminderManager : ReminderManager {
        override fun scheduleReminder(noteId: Long, timestamp: Long) = Unit
        override fun cancelReminder(noteId: Long) = Unit
    }

    /** Models a local disk that refuses the write, as the ViewModel's failure path expects. */
    private class DiskFullException : Exception("disk full")

    /**
     * A [FakeNoteRepository] whose writes can be made to fail on demand, counting attempts so a
     * test can tell a retry from a duplicate insert.
     */
    private class FailWritesRepository(private val store: FakeNoteRepository) : NoteRepository by store {
        var failWrites = true
        var inserts = 0
        var updates = 0

        override fun getActiveNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getArchivedNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getTrashedNotes(): Flow<List<Note>> = flowOf(emptyList())
        override fun getLabels(): Flow<List<Label>> = flowOf(emptyList())
        override suspend fun getNextNotePosition(): Int = 0

        override suspend fun insertNoteWithResult(
            note: Note,
            commitToken: LocalCommitToken,
        ): LocalCommitResult<Long> {
            inserts++
            if (failWrites) throw DiskFullException()
            return store.insertNoteWithResult(note, commitToken)
        }

        override suspend fun updateNote(
            note: Note,
            commitToken: LocalCommitToken,
        ): LocalCommitResult<Unit> {
            updates++
            if (failWrites) throw DiskFullException()
            return store.updateNote(note, commitToken)
        }
    }

    private class Harness(
        val repository: FailWritesRepository,
        val viewModel: EditorViewModel,
    )

    private fun harness(): Harness {
        val repository = FailWritesRepository(FakeNoteRepository())
        val viewModel = EditorViewModel(
            repository = repository,
            reminderManager = NoopReminderManager,
            savedStateHandle = SavedStateHandle(),
            attachmentSync = null,
            attachmentsEnabled = { false },
            localCommitTokenProvider = LocalCommitTokenProvider { actionToken() },
        )
        viewModel.setRouteArgs(null, null)
        return Harness(repository, viewModel)
    }

    private fun ComposeUiTest.awaitText(text: String, timeoutMillis: Long = 10_000) {
        waitUntil(timeoutMillis = timeoutMillis) {
            onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun ComposeUiTest.failurePromptCount(): Int =
        onAllNodesWithText("Couldn’t save this note — your changes are still here")
            .fetchSemanticsNodes().size

    private fun ComposeUiTest.editorContent(
        harness: Harness,
        onBack: () -> Unit,
    ) {
        val lifecycleOwner = TestLifecycleOwner()
        setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides lifecycleOwner) {
                NotelikeusTheme(
                    preference = ThemePreference(base = ThemeBase.LIGHT),
                    darkTheme = false,
                ) {
                    EditorScreen(
                        viewModel = harness.viewModel,
                        onBack = onBack,
                        onStageUndo = { _, _, _ -> },
                    )
                }
            }
        }
    }

    @Test
    fun `a failed save offers retry then discard, and discarding leaves exactly once`() = runComposeUiTest {
        val harness = harness()
        harness.viewModel.onTitleChange("Groceries")
        var backs = 0
        editorContent(harness) { backs++ }
        waitForIdle()

        // Back attempts to save first, and stays on the failure.
        onNodeWithContentDescription("Back").performClick()
        awaitText("Retry")
        assertEquals(1, failurePromptCount(), "the failure is announced once, not queued twice")
        assertEquals("Groceries", harness.viewModel.state.value.title, "the edit stays in the editor")
        assertEquals(0, backs, "a failed save must not leave the editor")
        assertEquals(1, harness.repository.inserts, "the first save was attempted once")
        assertTrue(harness.viewModel.state.value.saveFailed, "the failure is reported")

        // Dismissing Retry asks the second question: throw the edit away.
        onNodeWithContentDescription("Dismiss").performClick()
        awaitText("Discard")
        onNodeWithText("Discard").assertIsDisplayed()
        assertEquals(
            1,
            onAllNodesWithText("Discard").fetchSemanticsNodes().size,
            "there must be one discard prompt, not a pile of them",
        )
        assertEquals(1, failurePromptCount(), "the discard prompt replaces the retry prompt")
        assertEquals(0, backs, "nothing has been discarded or navigated yet")

        onNodeWithText("Discard").performClick()
        awaitText("Changes discarded")
        // Back while the confirmation is finishing must not pop the library behind the editor.
        onNodeWithContentDescription("Back").performClick()
        waitForIdle()
        mainClock.advanceTimeBy(5_000)
        waitUntil(timeoutMillis = 10_000) { backs == 1 }
        // One navigation only: the screen is not popped a second time.
        waitForIdle()
        onNodeWithContentDescription("Back").performClick()
        waitForIdle()
        assertEquals(1, backs, "discarding must leave the editor exactly once")
        assertEquals(1, harness.repository.inserts, "discard must not write the dropped edit")
        assertEquals("Groceries", harness.viewModel.state.value.title, "the editor still held the edit")
        assertNull(harness.viewModel.state.value.id, "the discarded draft was never stored")
    }

    @Test
    fun `retry keeps the edit and leaves once the write succeeds`() = runComposeUiTest {
        val harness = harness()
        harness.viewModel.onTitleChange("Groceries and milk")
        var backs = 0
        editorContent(harness) { backs++ }
        waitForIdle()

        onNodeWithContentDescription("Back").performClick()
        awaitText("Retry")
        assertEquals(0, backs)
        assertEquals(1, harness.repository.inserts)
        assertEquals(1L, harness.viewModel.state.value.saveFailureEvent)

        // Retry while writes still fail: the prompt returns, the edit is still in the editor.
        onNodeWithText("Retry").performClick()
        waitUntil(timeoutMillis = 10_000) {
            harness.repository.inserts == 2 &&
                harness.viewModel.state.value.saveFailureEvent == 2L &&
                harness.viewModel.state.value.saveFailed
        }
        awaitText("Retry")
        assertEquals(1, failurePromptCount(), "the reopened prompt is shown once")
        assertEquals("Groceries and milk", harness.viewModel.state.value.title)
        assertEquals(0, backs, "a failed retry still must not leave")
        assertTrue(harness.viewModel.state.value.saveFailed)

        // The disk recovers; Retry now saves and leaves exactly once.
        harness.repository.failWrites = false
        onNodeWithText("Retry").performClick()
        waitUntil(timeoutMillis = 10_000) { backs == 1 }
        waitForIdle()

        assertEquals(1, backs, "a successful retry leaves exactly once")
        assertEquals(3, harness.repository.inserts, "the retry saved the edit")
        val stored = harness.repository.getAllNotesForBackup().single()
        assertEquals("Groceries and milk", stored.title)
        assertTrue(!harness.viewModel.state.value.saveFailed)
    }

    @Test
    fun `a retry from the bottom bar closes the prompt once the write lands`() = runComposeUiTest {
        val harness = harness()
        harness.viewModel.onTitleChange("Groceries")
        var backs = 0
        editorContent(harness) { backs++ }
        waitForIdle()

        onNodeWithContentDescription("Back").performClick()
        awaitText("Retry")

        // The bottom bar's "Tap to retry" is a save without leaving. When it succeeds the failed
        // state is resolved and the indefinite prompt must go away, not linger over a saved note.
        harness.repository.failWrites = false
        onNodeWithText("Tap to retry").performClick()
        waitUntil(timeoutMillis = 10_000) {
            harness.viewModel.state.value.isSavedLocally &&
                onAllNodesWithText("Retry").fetchSemanticsNodes().isEmpty()
        }
        waitForIdle()
        assertEquals(0, backs, "saving without leaving keeps the editor open")
        assertEquals("Groceries", harness.viewModel.state.value.title)
        assertTrue(!harness.viewModel.state.value.saveFailed)
    }
}

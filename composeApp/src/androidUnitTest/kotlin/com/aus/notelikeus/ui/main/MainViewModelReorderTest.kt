package com.aus.notelikeus.ui.main

import android.util.Log
import com.aus.notelikeus.data.backup.NoteBackupExporter
import com.aus.notelikeus.data.backup.NoteBackupImporter
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.model.NoteSortOrder
import com.aus.notelikeus.domain.model.NoteViewMode
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.domain.repository.SettingsRepository
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.ui.editor.FakeLocalCommitTokenProvider
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkStatic
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Dragging a note across several cards in the main list, step by step. */
@OptIn(ExperimentalCoroutinesApi::class)
class MainViewModelReorderTest {

    private val repository: NoteRepository = mockk(relaxed = true)
    private val settingsRepository: SettingsRepository = mockk(relaxed = true)
    private val syncManager: SyncManager = mockk(relaxed = true)
    private val moved = listOf("A", "E", "B", "C", "D")

    @Before
    fun setup() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        mockkStatic(Log::class)
        every { Log.i(any(), any()) } returns 0
        every { Log.w(any(), any<String>()) } returns 0
        every { Log.w(any(), any<String>(), any()) } returns 0
        every { Log.e(any(), any<String>()) } returns 0
        every { Log.e(any(), any<String>(), any()) } returns 0
        val notes = listOf("A", "B", "C", "D", "E").mapIndexed { i, title ->
            Note(id = i + 1L, title = title, content = "", timestamp = 0L, color = 0, position = i)
        }
        every { repository.getActiveNotes() } returns flowOf(notes)
        coEvery { repository.updateNotePositions(any(), any()) } returns LocalCommitResult.Applied(Unit)
        every { settingsRepository.isAppLockEnabled } returns flowOf(false)
        every { settingsRepository.noteViewMode } returns flowOf(NoteViewMode.LIST)
        every { settingsRepository.noteSortOrder } returns flowOf(NoteSortOrder.MANUAL)
        every { settingsRepository.isCloudAutoSyncEnabled } returns flowOf(true)
        every { syncManager.cloudAccount } returns MutableStateFlow(CloudAccount())
        every { syncManager.syncStatus } returns MutableStateFlow(CloudSyncStatus.Synced)
        every { syncManager.pendingEvent } returns MutableStateFlow<CloudSyncEvent?>(null)
    }

    @After
    fun tearDown() {
        unmockkStatic(Log::class)
        Dispatchers.resetMain()
    }

    /** The query pass runs on a standard dispatcher, so it only finishes when the test advances. */
    private fun TestScope.createViewModel(): MainViewModel {
        val viewModel = MainViewModel(
            repository,
            FakeLocalCommitTokenProvider(),
            settingsRepository,
            mockk<NoteBackupExporter>(relaxed = true),
            mockk<NoteBackupImporter>(relaxed = true),
            syncManager,
            StandardTestDispatcher(testScheduler)
        )
        testScheduler.advanceUntilIdle()
        return viewModel
    }

    /**
     * A drag past several cards calls previewMoveNote once per card, which can be faster than the
     * query pass that rebuilds filteredNotes. Each step read its indices from the list before the
     * previous step, so the second and later steps moved other notes: on a Pixel 7, dragging the
     * last card up three places left it where it was and swapped the two notes above it.
     */
    @Test
    fun `a drag past several cards moves the dragged note, step after step`() = runTest {
        val viewModel = createViewModel()

        viewModel.previewMoveNote(4, 3)
        viewModel.previewMoveNote(3, 2)
        viewModel.previewMoveNote(2, 1)

        assertEquals(moved, viewModel.state.value.filteredNotes.map { it.title })
        testScheduler.advanceUntilIdle()
        assertEquals(moved, viewModel.state.value.filteredNotes.map { it.title })

        viewModel.commitNoteOrder()
        testScheduler.advanceUntilIdle()
        coVerify { repository.updateNotePositions(match { ordered -> ordered.map { it.title } == moved }, any()) }
    }

    /**
     * On the device the query pass usually finishes between two steps of a drag. It sorts manual
     * order by the stored position, which a drag does not change until the drop, so it put the
     * dragged card back and the next step moved the note that now sat at its old index.
     */
    @Test
    fun `a query pass between drag steps does not put the dragged note back`() = runTest {
        val viewModel = createViewModel()

        viewModel.previewMoveNote(4, 3)
        testScheduler.advanceUntilIdle()
        viewModel.previewMoveNote(3, 2)
        testScheduler.advanceUntilIdle()
        viewModel.previewMoveNote(2, 1)
        testScheduler.advanceUntilIdle()

        assertEquals(moved, viewModel.state.value.filteredNotes.map { it.title })
        assertEquals(moved, viewModel.state.value.notes.map { it.title })
    }

    /** The drag follows only a move that happened, so a refused one has to say so. */
    @Test
    fun `a move between pinned and unpinned notes is refused and reported`() = runTest {
        val notes = listOf("A", "B", "C").mapIndexed { i, title ->
            Note(id = i + 1L, title = title, content = "", timestamp = 0L, color = 0, position = i, isPinned = i < 2)
        }
        every { repository.getActiveNotes() } returns flowOf(notes)
        val viewModel = createViewModel()

        assertFalse(viewModel.previewMoveNote(2, 1))
        assertEquals(listOf("A", "B", "C"), viewModel.state.value.filteredNotes.map { it.title })
        assertTrue(viewModel.previewMoveNote(1, 0))
        assertEquals(listOf("B", "A", "C"), viewModel.state.value.filteredNotes.map { it.title })
    }
}

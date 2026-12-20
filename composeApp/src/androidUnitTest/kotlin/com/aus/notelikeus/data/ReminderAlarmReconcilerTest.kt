package com.aus.notelikeus.data

import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.test.runTest
import org.junit.Test

/**
 * A reminder is synced as one of its note's flags, but the OS alarm is device-local: one set on
 * another phone arrives here only as data, and AlarmManager forgets alarms on a force-stop. The
 * reconciler rebuilds them from the stored notes, so this pins that every future reminder is armed
 * and nothing else is.
 */
class ReminderAlarmReconcilerTest {

    private val repository = mockk<NoteRepository>()
    private val reminderManager = mockk<ReminderManager>(relaxed = true)
    private val now = 1_700_000_000_000L
    private val reconciler = ReminderAlarmReconciler(repository, reminderManager) { now }

    private fun note(id: Long?, reminder: Long?) = Note(
        id = id,
        title = "Note",
        content = "",
        timestamp = 1L,
        color = 0,
        reminderTimestamp = reminder,
    )

    @Test
    fun `every future reminder stored on the device is armed`() = runTest {
        coEvery { repository.getNotesWithActiveReminders(now) } returns listOf(
            note(4L, now + 5_000L),
            note(9L, now + 60_000L),
        )

        reconciler.scheduleActiveReminders()

        verify(exactly = 1) { reminderManager.scheduleReminder(4L, now + 5_000L) }
        verify(exactly = 1) { reminderManager.scheduleReminder(9L, now + 60_000L) }
    }

    @Test
    fun `nothing is armed when no reminder is still in the future`() = runTest {
        coEvery { repository.getNotesWithActiveReminders(now) } returns emptyList()

        reconciler.scheduleActiveReminders()

        verify(exactly = 0) { reminderManager.scheduleReminder(any(), any()) }
    }

    @Test
    fun `a note without an id or a reminder is skipped`() = runTest {
        coEvery { repository.getNotesWithActiveReminders(now) } returns listOf(
            note(null, now + 1_000L),
            note(2L, null),
        )

        reconciler.scheduleActiveReminders()

        verify(exactly = 0) { reminderManager.scheduleReminder(any(), any()) }
    }
}

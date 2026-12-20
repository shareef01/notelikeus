package com.aus.notelikeus.data.remote

import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.repository.NoteRepository
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * An Android alarm that was set before a note changed on another device still fires. These pin the
 * check that stops it from showing a reminder for a note that was deleted, archived, trashed or had
 * its reminder cleared, while still delivering one whose reminder is genuinely due.
 */
class ReminderDeliveryGateTest {

    private val repository = mockk<NoteRepository>()
    private val now = 10_000L

    private fun note(
        reminder: Long? = 5_000L,
        isTrashed: Boolean = false,
        isArchived: Boolean = false,
    ) = Note(
        id = 7L,
        title = "Note",
        content = "",
        timestamp = 1L,
        color = 0,
        isTrashed = isTrashed,
        isArchived = isArchived,
        reminderTimestamp = reminder,
    )

    @Test
    fun `a due reminder on an active note is shown`() = runTest {
        coEvery { repository.getNoteById(7L) } returns note()

        assertTrue(reminderStillApplies(repository, 7L, now))
        assertTrue("exactly at the reminder time", reminderStillApplies(repository, 7L, 5_000L))
    }

    @Test
    fun `a note deleted on another device does not show its stale reminder`() = runTest {
        coEvery { repository.getNoteById(7L) } returns null

        assertFalse(reminderStillApplies(repository, 7L, now))
    }

    @Test
    fun `a reminder cleared on another device does not fire`() = runTest {
        coEvery { repository.getNoteById(7L) } returns note(reminder = null)

        assertFalse(reminderStillApplies(repository, 7L, now))
    }

    @Test
    fun `a reminder postponed on another device is not due yet`() = runTest {
        coEvery { repository.getNoteById(7L) } returns note(reminder = now + 60_000L)

        assertFalse(reminderStillApplies(repository, 7L, now))
    }

    @Test
    fun `an archived or trashed note does not fire`() = runTest {
        coEvery { repository.getNoteById(7L) } returns note(isArchived = true)
        assertFalse(reminderStillApplies(repository, 7L, now))

        coEvery { repository.getNoteById(7L) } returns note(isTrashed = true)
        assertFalse(reminderStillApplies(repository, 7L, now))
    }

    @Test
    fun `a read failure keeps the reminder rather than silencing it`() = runTest {
        // A locked database at boot is the realistic case: the alarm was set for a real note, and
        // failing the lookup must not lose the reminder the user is owed.
        coEvery { repository.getNoteById(7L) } throws IllegalStateException("database is locked")

        assertTrue(reminderStillApplies(repository, 7L, now))
    }
}

package com.aus.notelikeus.data.remote

import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.util.AppLog
import kotlinx.coroutines.CancellationException

/**
 * Whether a due reminder alarm should still show its notification.
 *
 * An alarm carries only a note id, and the note can have moved on since it was scheduled: another
 * device may have deleted, archived or trashed it, or cleared or postponed its reminder. Those
 * changes arrive as synced note data and never reach this device's AlarmManager, so the alarm still
 * fires. Rather than trust the alarm, [ReminderReceiver] asks the note as it is now.
 *
 * A note whose reminder was postponed to the future is not yet due, so its old alarm is ignored too.
 * A read failure returns `true`: the alarm was scheduled for a note that existed, and a transient
 * failure (a locked database while the device is booting, for instance) must not silence a reminder
 * the user is owed — the pre-existing behaviour on failure is to show the notification.
 */
internal suspend fun reminderStillApplies(
    repository: NoteRepository,
    noteId: Long,
    now: Long,
): Boolean {
    // A transition in flight or a fail-closed adoption state means the live library's owner is
    // not established; do not publish a reminder that could belong to a parked guest or departed
    // account under a colliding note id.
    if (GuestAdoptionBlocking.isBlocking()) return false
    val note = try {
        repository.getNoteById(noteId)
    } catch (cancellation: CancellationException) {
        throw cancellation
    } catch (error: Exception) {
        AppLog.warn("ReminderReceiver", "Could not read note $noteId for its reminder; showing it anyway", error)
        return true
    } ?: return false
    if (note.isTrashed || note.isArchived) return false
    val reminder = note.reminderTimestamp ?: return false
    return reminder <= now
}

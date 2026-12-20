package com.aus.notelikeus.data

import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking

/**
 * Rebuilds this device's reminder alarms from the notes that are stored on it.
 *
 * A reminder is a field on the note and syncs with it as one of its flags, but an Android alarm is
 * not synced: a reminder set on another device reaches this one only as data, and AlarmManager
 * forgets every alarm when the app is force-stopped. The note is therefore the source of truth, and
 * this asks for the alarms that future, active notes imply. It mirrors the active-reminder half of
 * [com.aus.notelikeus.data.remote.ReminderBootReceiver] (which additionally catches up reminders
 * that came due while the device was off).
 *
 * Only future reminders are armed. A past reminder that never fired (for example because the app
 * was force-stopped or the device was offline) is deliberately not replayed here; whether a
 * delivered reminder should remain a past timestamp is still an open product decision (AND-R2/AND-R3).
 * Calling this repeatedly is harmless — scheduling the same note again replaces its PendingIntent
 * in place. Stale alarms for notes deleted, archived or cleared on another device are not cancelled
 * here; [com.aus.notelikeus.data.remote.ReminderReceiver] checks the note when the alarm fires,
 * because an alarm cannot be addressed without its note id.
 */
class ReminderAlarmReconciler(
    private val repository: NoteRepository,
    private val reminderManager: ReminderManager,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    suspend fun scheduleActiveReminders() {
        if (GuestAdoptionBlocking.isBlocking()) return
        repository.getNotesWithActiveReminders(now()).forEach { note ->
            val noteId = note.id ?: return@forEach
            val timestamp = note.reminderTimestamp ?: return@forEach
            reminderManager.scheduleReminder(noteId, timestamp)
        }
    }
}

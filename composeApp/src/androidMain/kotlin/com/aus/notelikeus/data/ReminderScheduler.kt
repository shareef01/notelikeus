package com.aus.notelikeus.data

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.domain.platform.ReminderDelivery
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.data.remote.ReminderReceiver
import com.aus.notelikeus.data.remote.ReminderScheduleResult
import com.aus.notelikeus.util.AppLog

class ReminderScheduler(
    private val context: Context
) : ReminderManager {
    private val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    /**
     * Owner key bound into alarms and notifications: the account uid or `"guest"` once the adoption
     * coordinator has settled a live owner, null when owner binding is not installed (desktop/test
     * wiring) or ownership is not established yet. The owner key is part of the PendingIntent
     * identity (data + request code), so each owner's alarm for a given note id is distinct: a
     * departing owner's alarm can be cancelled without touching a current/returning owner's alarm
     * that reuses the same note id, and delivery can reject a stale alarm before reading the note.
     */
    private fun boundOwnerKey(): String? =
        if (GuestAdoptionBlocking.ownerBindingActive()) GuestAdoptionBlocking.currentOwnerKey() else null

    private fun requestCode(noteId: Long, ownerKey: String?): Int =
        if (ownerKey == null) noteId.hashCode() else "$ownerKey:$noteId".hashCode()

    private fun reminderIntent(noteId: Long, ownerKey: String?): Intent =
        Intent(context, ReminderReceiver::class.java).apply {
            data = if (ownerKey == null) {
                // Pre-owner-binding identity, kept for unbound test/legacy wiring.
                Uri.parse("notelikeus://reminder/$noteId")
            } else {
                Uri.parse("notelikeus://reminder/${Uri.encode(ownerKey)}/$noteId")
            }
            putExtra("noteId", noteId)
            if (ownerKey != null) putExtra(ReminderReceiver.EXTRA_OWNER_KEY, ownerKey)
        }

    override fun scheduleReminder(noteId: Long, timestamp: Long) {
        if (timestamp <= System.currentTimeMillis()) return
        val ownerKey = boundOwnerKey()
        if (GuestAdoptionBlocking.ownerBindingActive() && ownerKey == null) {
            // The live owner is not established (transition in flight or fail-closed recovery).
            // Arming here could bind the alarm to the wrong library; the next reconcile arms it.
            AppLog.warn("ReminderScheduler", "Not arming reminder for note $noteId: no settled live owner")
            return
        }

        val pendingIntent = PendingIntent.getBroadcast(
            context,
            requestCode(noteId, ownerKey),
            reminderIntent(noteId, ownerKey),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, timestamp, pendingIntent)
        } else {
            alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, timestamp, pendingIntent)
        }
    }

    fun canScheduleExactAlarms(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
    }

    /**
     * Read at confirmation time rather than cached: both answers can change while the app is
     * running, because both are toggled from Settings and neither restarts the process.
     *
     * Notifications first. An app whose notifications are off delivers nothing at all, so how
     * precisely the alarm would have fired is not the thing worth telling the user about.
     */
    override fun reminderDelivery(): ReminderDelivery = when {
        !NotificationManagerCompat.from(context).areNotificationsEnabled() -> ReminderDelivery.Blocked
        !canScheduleExactAlarms() -> ReminderDelivery.Approximate
        else -> ReminderDelivery.Exact
    }

    override fun cancelReminder(noteId: Long) {
        val ownerKey = boundOwnerKey()
        if (GuestAdoptionBlocking.ownerBindingActive() && ownerKey == null) {
            AppLog.warn("ReminderScheduler", "Not cancelling reminder for note $noteId: no settled live owner")
            return
        }
        cancelAlarm(noteId, ownerKey)
    }

    /** Cancels the alarm armed by [ownerKey] for [noteId]; other owners' alarms are distinct. */
    override fun cancelReminder(ownerKey: String?, noteId: Long) {
        cancelAlarm(noteId, ownerKey)
    }

    private fun cancelAlarm(noteId: Long, ownerKey: String?) {
        val pendingIntent = PendingIntent.getBroadcast(
            context,
            requestCode(noteId, ownerKey),
            reminderIntent(noteId, ownerKey),
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        pendingIntent?.let {
            alarmManager.cancel(it)
            it.cancel()
        }
    }

    override fun cancelReminderNotification(noteId: Long) {
        val ownerKey = boundOwnerKey()
        if (GuestAdoptionBlocking.ownerBindingActive() && ownerKey == null) {
            AppLog.warn("ReminderScheduler", "Not cancelling notification for note $noteId: no settled live owner")
            return
        }
        val notificationManager = NotificationManagerCompat.from(context)
        notificationManager.cancel(
            ReminderReceiver.notificationTag(ownerKey, noteId),
            ReminderReceiver.NOTE_REMINDER_NOTIFICATION_ID,
        )
        if (ownerKey != null) {
            // Notifications posted before owner-scoped tags used the bare note id as tag; clearing
            // the current owner's reminder removes that legacy entry too.
            notificationManager.cancel(
                noteId.toString(),
                ReminderReceiver.NOTE_REMINDER_NOTIFICATION_ID,
            )
        }
    }

    /** Cancels the notification posted by [ownerKey] for [noteId]; other owners' are distinct. */
    override fun cancelReminderNotification(ownerKey: String?, noteId: Long) {
        NotificationManagerCompat.from(context).cancel(
            ReminderReceiver.notificationTag(ownerKey, noteId),
            ReminderReceiver.NOTE_REMINDER_NOTIFICATION_ID,
        )
    }
}

package com.aus.notelikeus.data.remote

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.shared.R
import com.aus.notelikeus.util.formatFailureDiagnostic
import com.aus.notelikeus.ui.navigation.widgetMainActivityIntent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.koin.core.component.KoinComponent
import org.koin.core.component.inject

class ReminderReceiver : BroadcastReceiver(), KoinComponent {

    private val repository: NoteRepository by inject()

    override fun onReceive(context: Context, intent: Intent) {
        val noteId = intent.getLongExtra(EXTRA_NOTE_ID, -1L)
        if (noteId == -1L) return
        val alarmOwnerKey = intent.getStringExtra(EXTRA_OWNER_KEY)
        // The alarm may outlive the reminder it was set for (deleted, archived, cleared or moved on
        // another device), because those arrive as synced note data and never reach AlarmManager.
        // Ask the note before notifying. goAsync keeps the broadcast alive across the database read.
        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                if (
                    reminderStillApplies(
                        repository = repository,
                        noteId = noteId,
                        now = System.currentTimeMillis(),
                        alarmOwnerKey = alarmOwnerKey,
                    )
                ) {
                    showReminderNotification(context, noteId, alarmOwnerKey)
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // Koin was not ready, or the gate failed before it could decide. On legacy/unbound
                // wiring showing the notification is the previous behaviour; once owner binding is
                // active, fail closed on a gate failure unless the alarm provably belongs to the
                // live owner, so a stale departing-owner alarm cannot surface either.
                Log.w(
                    TAG,
                    "Could not check reminder for note $noteId; showing it anyway (${formatFailureDiagnostic(error)})",
                )
                val ownerAllowed = alarmOwnerAllowed(
                    alarmOwnerKey = alarmOwnerKey,
                    currentOwnerKey = GuestAdoptionBlocking.currentOwnerKey(),
                )
                if (ownerAllowed && !GuestAdoptionBlocking.isBlocking()) {
                    runCatching { showReminderNotification(context, noteId, alarmOwnerKey) }
                }
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val EXTRA_NOTE_ID = "noteId"

        /**
         * The owner key that armed the alarm. Absent on alarms written before owner-bound reminders
         * existed; those are rejected once owner binding is active (see ReminderDeliveryGate).
         */
        const val EXTRA_OWNER_KEY = "reminderOwnerKey"

        /** Notifications are disambiguated by a per-note string tag, so the id can be constant. */
        internal const val NOTE_REMINDER_NOTIFICATION_ID = 1
        private const val TAG = "ReminderReceiver"

        /**
         * Notification tag for one owner's reminder. Owner-scoped so sweeping a departing owner's
         * notification can never remove the current owner's notification for a colliding note id.
         */
        internal fun notificationTag(ownerKey: String?, noteId: Long): String =
            if (ownerKey == null) noteId.toString() else "$ownerKey:$noteId"

        /** Shared with [ReminderBootReceiver]. Never includes note title/body. */
        fun showReminderNotification(context: Context, noteId: Long, ownerKey: String? = null) {
            NotificationChannels.createReminderChannel(context)
            val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channelId = NotificationChannels.REMINDERS_ID
            val boundOwner = ownerKey ?: if (GuestAdoptionBlocking.ownerBindingActive()) {
                GuestAdoptionBlocking.currentOwnerKey()
            } else {
                null
            }

            val activityIntent = widgetMainActivityIntent(
                context,
                noteId = noteId.takeIf { it != -1L },
                ownerBinding = boundOwner,
            )
            val pendingIntent = PendingIntent.getActivity(
                context,
                noteId.hashCode(),
                activityIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val notification = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(context.getString(R.string.reminder_default_title))
                .setContentText(context.getString(R.string.reminder_default_body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .build()

            // Tag by note id: notify(int) alone would collide for ids whose hashCode collides,
            // showing two reminders as one. A string tag keys each note's notification uniquely.
            notificationManager.notify(
                notificationTag(boundOwner, noteId),
                NOTE_REMINDER_NOTIFICATION_ID,
                notification,
            )
        }
    }
}

package com.aus.notelikeus.domain.platform

/**
 * What the platform will actually do with a reminder that is scheduled right now.
 *
 * The editor confirms a reminder to the user the moment the note carrying it is saved, and that
 * confirmation is a promise about delivery. Scheduling succeeds regardless — [ReminderManager]
 * hands the alarm to the OS either way — so nothing in the return value of
 * [ReminderManager.scheduleReminder] can tell the two apart. This is what the UI reads instead.
 */
enum class ReminderDelivery {
    /** Fires at the requested moment, and the user will see it. */
    Exact,

    /**
     * Will be seen, but within a window rather than to the second.
     *
     * Android 12+ without `SCHEDULE_EXACT_ALARM`, which this app deliberately does not request
     * (see the note in `androidApp/src/main/AndroidManifest.xml`).
     */
    Approximate,

    /**
     * Will not reach the user at all: notifications are turned off for the app.
     *
     * The alarm still fires and the reminder is still stored, so this is not a scheduling
     * failure — it is a delivery one, and the only place it can be noticed is here.
     */
    Blocked,

    /**
     * Fires on time, but only while the app is running.
     *
     * Windows desktop: reminders live in an in-process timer with no OS scheduler behind them, so
     * closing the main window keeps the app in the system tray, and only choosing Exit stops them
     * (NL-01). The confirmation has to say so, because "Reminder set" alone promised more.
     */
    WhileRunning,
}

interface ReminderManager {
    fun scheduleReminder(noteId: Long, timestamp: Long)
    fun cancelReminder(noteId: Long)

    /**
     * Cancels the alarm for [noteId] that was armed for [ownerKey] specifically.
     *
     * Reminder alarms are owner-bound on Android, so a departing owner's alarm has a different
     * identity from the current/returning owner's alarm for the same note id. Platforms without
     * owner-bound alarms inherit the unbound default and need not override this.
     */
    fun cancelReminder(ownerKey: String?, noteId: Long) = cancelReminder(noteId)

    /**
     * Cancels a reminder notification already posted for [noteId], when the platform posts them.
     *
     * Defaulted to a no-op: a reminder alarm scheduled for a note that has just moved out of the
     * live owner (parked guest, departing account) must not leave a tappable stale notification
     * pointing at whatever note reuses that id next.
     */
    fun cancelReminderNotification(noteId: Long) {}

    /**
     * Cancels the reminder notification posted for [noteId] under [ownerKey] specifically, so
     * sweeping a departing owner's notification cannot remove the current owner's notification for
     * the same note id.
     */
    fun cancelReminderNotification(ownerKey: String?, noteId: Long) = cancelReminderNotification(noteId)

    /**
     * How a reminder scheduled now would be delivered.
     *
     * Defaults to [ReminderDelivery.Exact] so a platform with no such distinction — and the test
     * doubles — need say nothing. Android overrides it, because Android is where a reminder can
     * be silently swallowed.
     */
    fun reminderDelivery(): ReminderDelivery = ReminderDelivery.Exact
}

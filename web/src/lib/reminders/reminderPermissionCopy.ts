import type { NotificationPermissionState } from '@/lib/reminders/reminderScheduler';

/**
 * Said wherever a reminder is set, before a time is chosen. Setting a reminder the browser cannot
 * ring used to close the dialog and only then report, in a toast, that nothing was set.
 * `null` means reminders can be set (possibly after the browser asks for permission).
 */
export function reminderBlockedMessage(state: NotificationPermissionState): string | null {
  switch (state) {
    case 'denied':
      return 'Notifications are blocked for this site. Allow them in your browser’s site settings, then set the reminder.';
    case 'unsupported':
      return 'This browser can’t show notifications. On iPhone or iPad, add Notelikeus to your Home Screen first, or set the reminder in the Android or Windows app.';
    default:
      return null;
  }
}

export const REMINDER_PERMISSION_PROMPT_HINT =
  'Your browser will ask whether Notelikeus may show notifications.';

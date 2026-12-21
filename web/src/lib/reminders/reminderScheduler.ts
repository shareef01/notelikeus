import type { SwReminder } from '@/lib/reminders/swReminderPayload';
import { useAuthStore } from '@/store/authStore';
import type { Note } from '@/types/note';

function currentReminderOwnerKey(): string | null {
  const { user, guestMode } = useAuthStore.getState();
  if (user?.uid) return user.uid;
  return guestMode ? 'guest' : null;
}

async function postRemindersToServiceWorker(reminders: SwReminder[], ownerKey: string | null) {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: 'SYNC_REMINDERS', ownerKey, reminders });
  } catch (error) {
    // Service worker may be unavailable in some contexts (private windows, unsupported
    // browsers), and reminders are best-effort by design — but a failure here means none of
    // this user's reminders are scheduled, so it must not vanish entirely.
    console.warn('[Notelikeus] Could not hand reminders to the service worker:', error);
  }
}

function buildSwReminders(notes: Note[], ownerKey: string | null): SwReminder[] {
  if (!ownerKey) return [];
  const now = Date.now();
  return notes
    .filter(
      (note) =>
        note.reminderTimestamp != null &&
        !note.isTrashed &&
        note.reminderTimestamp > now,
    )
    .map((note) => ({
      noteId: note.id,
      // Never put note body/title into notification payloads (lock screen leakage).
      title: 'Reminder',
      body: 'You have a note reminder',
      fireAt: note.reminderTimestamp!,
      ownerKey,
    }));
}

/**
 * What this browser will do with a reminder's notification. `unsupported` covers browsers
 * without the Notification API (for example iOS Safari outside an installed web app), where no
 * setting the user can change will make a reminder ring.
 */
export type NotificationPermissionState = 'granted' | 'default' | 'denied' | 'unsupported';

export function notificationPermissionState(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  const result = await Notification.requestPermission();
  return result === 'granted';
}

/**
 * The service worker is the single owner of reminder delivery (`sw.ts`'s `showNotification`
 * call). This just keeps it in sync with current note state; it does not itself schedule or
 * show any notification.
 *
 * Delivery is best-effort and may be late. The worker is terminated when idle, so its timers
 * do not survive; `sw.ts` persists the schedule and fires anything overdue the next time the
 * worker runs for any reason. A reminder for a browser that is never reopened will not fire at
 * its appointed time — guaranteeing that needs the Push API and a server. Android's
 * AlarmManager path does not share this limitation.
 */
export function rescheduleAllReminders(notes: Note[], ownerKey: string | null = currentReminderOwnerKey()) {
  void postRemindersToServiceWorker(buildSwReminders(notes, ownerKey), ownerKey);
}

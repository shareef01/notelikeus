import { hadSessionLastLoad } from '@/lib/auth/sessionHint';
import {
  commitAuthoritativeOwnerTransition,
  readAuthoritativeOwnerState,
  type AuthoritativeOwnerState,
} from '@/lib/reminders/reminderCoordDb';
import type { SwReminder } from '@/lib/reminders/swReminderPayload';
import { isSupabaseBackendEnabled } from '@/lib/supabase/env';
import { useAuthStore } from '@/store/authStore';
import type { Note } from '@/types/note';

export type LiveReminderOwnerVerifier = (candidateOwnerKey: string | null) => Promise<boolean>;

async function verifyLiveBrowserOwner(candidateOwnerKey: string | null): Promise<boolean> {
  const { user, guestMode } = useAuthStore.getState();
  if (candidateOwnerKey === 'guest') {
    // A signed-in session in another tab always takes precedence over guest mode.
    return guestMode && !user && !hadSessionLastLoad();
  }
  if (candidateOwnerKey === null) {
    if (user !== null || guestMode) return false;
    if (isSupabaseBackendEnabled()) {
      try {
        const { getSupabaseClient } = await import('@/lib/supabase/client');
        const { data, error } = await getSupabaseClient().auth.getSession();
        // If another tab already established a live signed-in session, do not clobber it with null.
        if (!error && data.session?.user?.id) return false;
      } catch {
        // Proceed with fail-closed sign-out clear if live session check is unreachable.
      }
    }
    return true;
  }
  if (user?.uid !== candidateOwnerKey) return false;
  if (isSupabaseBackendEnabled()) {
    try {
      const { getSupabaseClient } = await import('@/lib/supabase/client');
      const { data, error } = await getSupabaseClient().auth.getSession();
      if (error || (data.session?.user?.id ?? null) !== candidateOwnerKey) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function currentReminderOwnerKey(): string | null {
  const { user, guestMode } = useAuthStore.getState();
  if (user?.uid) return user.uid;
  return guestMode ? 'guest' : null;
}

async function postMessageToServiceWorker(message: Record<string, unknown>): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage(message);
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
 * Authoritative cross-tab owner transition (P4-SEC-001-A).
 *
 * Atomically commits the new owner and strictly monotonic generation in IndexedDB before notifying
 * the service worker via `SET_REMINDER_OWNER`. Must be called only from authoritative auth /
 * guest-mode lifecycle transitions, never from ordinary note synchronization.
 */
export async function setAuthoritativeReminderOwner(
  nextOwnerKey: string | null,
  options?: { verifyLiveOwner?: LiveReminderOwnerVerifier; indexedDB?: IDBFactory },
): Promise<AuthoritativeOwnerState | null> {
  const verifier = options?.verifyLiveOwner ?? verifyLiveBrowserOwner;
  const stillAuthorized = await verifier(nextOwnerKey);
  if (!stillAuthorized) return null;
  const committed = await commitAuthoritativeOwnerTransition(nextOwnerKey, {
    indexedDB: options?.indexedDB,
  });
  if (!committed) return null;
  // Re-verify after async commit before broadcasting SET_REMINDER_OWNER.
  if (!(await verifier(nextOwnerKey))) return null;
  await postMessageToServiceWorker({
    type: 'SET_REMINDER_OWNER',
    ownerKey: committed.ownerKey,
    generation: committed.generation,
  });
  return committed;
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
 * Ordinary reminder synchronization. Never establishes or changes the authoritative owner: it reads
 * the committed `{ ownerKey, generation }` from IndexedDB and fails closed if this tab's local
 * owner does not match the authoritative owner (preventing a stale tab from resurrecting a
 * departed account's reminders).
 */
export function rescheduleAllReminders(notes: Note[]): void {
  const localOwner = currentReminderOwnerKey();
  if (!localOwner) return;
  void readAuthoritativeOwnerState().then((authoritative) => {
    if (!authoritative || authoritative.ownerKey !== localOwner) return;
    return postMessageToServiceWorker({
      type: 'SYNC_REMINDERS',
      ownerKey: authoritative.ownerKey,
      generation: authoritative.generation,
      reminders: buildSwReminders(notes, localOwner),
    });
  });
}

import { hadSessionLastLoad } from '@/lib/auth/sessionHint';
import {
  clearAuthoritativeOwnerIfGenerationMatches,
  commitAuthoritativeOwnerTransition,
  readAuthoritativeOwnerState,
  readAuthoritativeOwnerStateStrict,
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
 * The newest sync that found no matching authoritative owner yet. After a sign-in the notes can load
 * before the owner is committed, and nothing else repeats the sync until a note changes. It keeps the
 * owner it was made for, so it can never be delivered for another account.
 */
let undeliveredSync: { ownerKey: string; notes: Note[] } | null = null;

function deliverSyncWaitingFor(ownerKey: string | null): void {
  if (!undeliveredSync || undeliveredSync.ownerKey !== ownerKey) return;
  if (currentReminderOwnerKey() !== ownerKey) return;
  rescheduleAllReminders(undeliveredSync.notes);
}

const OWNER_TRANSITION_LOCK_NAME = 'notelikeus-reminder-owner-transition';

async function withCrossTabOwnerLock<T>(task: () => Promise<T>, useWebLocks = true): Promise<T> {
  if (
    useWebLocks &&
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request(OWNER_TRANSITION_LOCK_NAME, { mode: 'exclusive' }, task);
  }
  return task();
}

/**
 * Authoritative cross-tab owner transition (P4-SEC-001-A).
 *
 * Uses three layered cross-context guards so a stale tab can never leave an invalid owner persisted
 * in IndexedDB:
 * 1. Cross-tab exclusive Web Lock (`navigator.locks`) when available, serializing the entire
 *    verify -> commit -> post-verify critical section across same-origin tabs.
 * 2. IndexedDB compare-and-swap (`expectedGeneration`): if another tab advanced the authoritative
 *    generation while pre-commit session verification was in flight, the commit aborts without
 *    writing.
 * 3. Conditional CAS neutralization: if post-commit verification fails (e.g., another tab signed
 *    out in shared storage before committing to IndexedDB), the just-committed record is atomically
 *    neutralized to `{ ownerKey: null, generation + 1 }` ONLY IF its generation still matches,
 *    never overwriting a newer legitimate transition.
 */
export async function setAuthoritativeReminderOwner(
  nextOwnerKey: string | null,
  options?: {
    verifyLiveOwner?: LiveReminderOwnerVerifier;
    indexedDB?: IDBFactory;
    useWebLocks?: boolean;
    onBeforeCommit?: () => Promise<void>;
    onBeforePostVerify?: () => Promise<void>;
  },
): Promise<AuthoritativeOwnerState | null> {
  if (nextOwnerKey === null) undeliveredSync = null;
  return withCrossTabOwnerLock(async () => {
    const verifier = options?.verifyLiveOwner ?? verifyLiveBrowserOwner;
    let expectedGeneration = 0;
    try {
      const preState = await readAuthoritativeOwnerStateStrict({ indexedDB: options?.indexedDB });
      expectedGeneration = preState?.generation ?? 0;
    } catch {
      return null;
    }

    const stillAuthorized = await verifier(nextOwnerKey);
    if (!stillAuthorized) return null;

    if (options?.onBeforeCommit) {
      await options.onBeforeCommit();
    }

    const committed = await commitAuthoritativeOwnerTransition(nextOwnerKey, {
      indexedDB: options?.indexedDB,
      expectedGeneration,
    });
    if (!committed) return null;

    if (options?.onBeforePostVerify) {
      await options.onBeforePostVerify();
    }

    // Re-verify after async commit; if no longer authorized, conditionally neutralize ONLY our
    // exact committed generation so we never leave an invalid owner in IndexedDB AND never
    // overwrite a newer legitimate transition.
    if (!(await verifier(nextOwnerKey))) {
      if (committed.ownerKey !== null && committed.generation > expectedGeneration) {
        const neutralized = await clearAuthoritativeOwnerIfGenerationMatches(
          committed.generation,
          committed.ownerKey,
          { indexedDB: options?.indexedDB },
        );
        if (neutralized) {
          await postMessageToServiceWorker({
            type: 'SET_REMINDER_OWNER',
            ownerKey: neutralized.ownerKey,
            generation: neutralized.generation,
          });
        }
      }
      return null;
    }

    await postMessageToServiceWorker({
      type: 'SET_REMINDER_OWNER',
      ownerKey: committed.ownerKey,
      generation: committed.generation,
    });
    deliverSyncWaitingFor(committed.ownerKey);
    return committed;
  }, options?.useWebLocks ?? true);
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
 * departed account's reminders). A sync that comes before its own owner is committed is kept, and
 * `setAuthoritativeReminderOwner` repeats it after the commit.
 */
export function rescheduleAllReminders(notes: Note[]): void {
  const localOwner = currentReminderOwnerKey();
  if (!localOwner) {
    undeliveredSync = null;
    return;
  }
  const sync = { ownerKey: localOwner, notes };
  undeliveredSync = sync;
  void readAuthoritativeOwnerState().then((authoritative) => {
    if (!authoritative || authoritative.ownerKey !== localOwner) return;
    if (undeliveredSync === sync) undeliveredSync = null;
    return postMessageToServiceWorker({
      type: 'SYNC_REMINDERS',
      ownerKey: authoritative.ownerKey,
      generation: authoritative.generation,
      reminders: buildSwReminders(notes, localOwner),
    });
  });
}

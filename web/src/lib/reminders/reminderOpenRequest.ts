import { REMINDER_HANDOFF_TTL_MS } from '@/lib/reminders/reminderHandoff';
import { isValidReminderOwnerKey } from '@/lib/reminders/swReminderPayload';

/**
 * Holds a clicked reminder until the app can open it.
 *
 * The service worker posts `OPEN_NOTE` to a tab that is already open. That tab may still be starting
 * (App is not mounted) or restoring its session (the owner is not known yet), and a message that
 * arrives then is not sent again. Listening starts with the page's script, and App takes the request
 * once it knows whose notes it shows. The owner is checked at that point, never before (P4-SEC-001).
 */
interface ReminderOpenRequest {
  noteId: string;
  ownerKey: string;
  expiresAt: number;
}

let pending: ReminderOpenRequest | null = null;
const listeners = new Set<() => void>();

function onServiceWorkerMessage(event: MessageEvent): void {
  if (event.origin !== window.location.origin) return;
  const data = event.data as { type?: unknown; noteId?: unknown; ownerKey?: unknown } | null;
  // Same id shape the ?note= deep link requires.
  if (
    data?.type !== 'OPEN_NOTE' ||
    typeof data.noteId !== 'string' ||
    !/^\d+$/.test(data.noteId) ||
    !isValidReminderOwnerKey(data.ownerKey)
  ) {
    return;
  }
  // The last reminder clicked wins.
  pending = {
    noteId: data.noteId,
    ownerKey: data.ownerKey,
    expiresAt: Date.now() + REMINDER_HANDOFF_TTL_MS,
  };
  for (const listener of listeners) listener();
}

/** Call while the page's script runs: the browser holds worker messages only until the page is parsed. */
export function startReminderOpenListener(): void {
  navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage);
}

/** Calls `listener` for each request that arrives; `takeReminderOpenRequest` reads it. */
export function subscribeToReminderOpenRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Removes the waiting request and returns its note id, or null when there is none, it waited too
 * long, or it belongs to another owner. Call it only once the active owner is settled.
 */
export function takeReminderOpenRequest(activeOwnerKey: string | null): string | null {
  const request = pending;
  pending = null;
  if (!request || request.expiresAt <= Date.now()) return null;
  return request.ownerKey === activeOwnerKey ? request.noteId : null;
}

import { HANDOFFS_STORE, openReminderCoordDb } from '@/lib/reminders/reminderCoordDb';
import { isValidReminderOwnerKey } from '@/lib/reminders/swReminderPayload';

/**
 * Atomic, cross-context, single-use, opaque cold-start handoff for reminder notification clicks
 * (P4-SEC-001-B).
 *
 * Existing windows receive `{ type: 'OPEN_NOTE', noteId, ownerKey }` directly via ServiceWorker
 * `postMessage` without touching the URL. Cold starts (no open window) open `/?reminder=<token>`,
 * keeping both the raw Supabase user UUID and the note ID out of URLs, browser history, and edge
 * logs.
 *
 * Consumption executes `get(token)` and `delete(token)` inside a single IndexedDB `readwrite`
 * transaction and returns `noteId` only after `tx.oncomplete`, guaranteeing at most one consumer
 * across all browser tabs and the service worker. Handoff tokens are never authorization
 * credentials; the active authenticated owner is verified independently before opening any note.
 */
export const REMINDER_HANDOFF_TTL_MS = 2 * 60 * 1_000;
const MAX_PRUNE_PER_PASS = 64;

const HANDOFF_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
const NOTE_ID_PATTERN = /^\d+$/;

export interface ReminderHandoffRecord {
  token: string;
  noteId: string;
  ownerKey: string;
  expiresAt: number;
}

export function isValidReminderHandoffToken(value: unknown): value is string {
  return typeof value === 'string' && HANDOFF_TOKEN_PATTERN.test(value);
}

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function pruneExpiredInStore(store: IDBObjectStore, currentTime: number, maxDeletes: number): void {
  let deleted = 0;
  const cursorReq = store.openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor || deleted >= maxDeletes) return;
    const candidate = cursor.value as Partial<ReminderHandoffRecord> | null;
    if (
      !candidate ||
      typeof candidate.expiresAt !== 'number' ||
      !Number.isFinite(candidate.expiresAt) ||
      candidate.expiresAt <= currentTime
    ) {
      cursor.delete();
      deleted += 1;
    }
    cursor.continue();
  };
}

export async function createReminderHandoff(
  noteId: string,
  ownerKey: string,
  options?: {
    indexedDB?: IDBFactory;
    now?: () => number;
    ttlMs?: number;
    token?: string;
  },
): Promise<string | null> {
  if (!NOTE_ID_PATTERN.test(noteId) || !isValidReminderOwnerKey(ownerKey)) return null;
  const token = options?.token ?? generateOpaqueToken();
  if (!isValidReminderHandoffToken(token)) return null;
  const now = options?.now ?? (() => Date.now());
  const ttlMs = options?.ttlMs ?? REMINDER_HANDOFF_TTL_MS;
  const currentTime = now();
  const record: ReminderHandoffRecord = {
    token,
    noteId,
    ownerKey,
    expiresAt: currentTime + ttlMs,
  };
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<string | null>((resolve) => {
      const tx = db!.transaction(HANDOFFS_STORE, 'readwrite');
      const store = tx.objectStore(HANDOFFS_STORE);
      pruneExpiredInStore(store, currentTime, MAX_PRUNE_PER_PASS);
      store.put(record);
      tx.oncomplete = () => resolve(token);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Atomically reads and deletes a single-use handoff token in one IndexedDB `readwrite`
 * transaction. Resolves to `noteId` only after `tx.oncomplete` (durable deletion committed) and
 * only when the record is well-formed, unexpired, and bound to `activeOwnerKey`.
 */
export async function consumeReminderHandoff(
  token: string,
  activeOwnerKey: string | null,
  options?: {
    indexedDB?: IDBFactory;
    now?: () => number;
  },
): Promise<string | null> {
  if (!isValidReminderHandoffToken(token)) return null;
  const now = options?.now ?? (() => Date.now());
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<string | null>((resolve) => {
      const tx = db!.transaction(HANDOFFS_STORE, 'readwrite');
      const store = tx.objectStore(HANDOFFS_STORE);
      let resolvedNoteId: string | null = null;

      const getReq = store.get(token);
      getReq.onsuccess = () => {
        const raw = getReq.result as Partial<ReminderHandoffRecord> | undefined;
        if (!raw || typeof raw !== 'object') return;
        // Delete unconditionally inside the same readwrite transaction before tx.oncomplete.
        store.delete(token);
        if (
          typeof raw.expiresAt !== 'number' ||
          !Number.isFinite(raw.expiresAt) ||
          raw.expiresAt <= now()
        ) {
          return;
        }
        if (typeof raw.noteId !== 'string' || !NOTE_ID_PATTERN.test(raw.noteId)) return;
        if (!isValidReminderOwnerKey(raw.ownerKey)) return;
        if (!isValidReminderOwnerKey(activeOwnerKey) || raw.ownerKey !== activeOwnerKey) return;
        resolvedNoteId = raw.noteId;
      };
      getReq.onerror = () => {
        tx.abort();
      };

      // Never return resolvedNoteId before durable deletion commits.
      tx.oncomplete = () => resolve(resolvedNoteId);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Bounded sweep of abandoned expired handoffs (called on service-worker activate). */
export async function pruneExpiredReminderHandoffs(options?: {
  indexedDB?: IDBFactory;
  now?: () => number;
  maxDeletes?: number;
}): Promise<number> {
  const now = options?.now ?? (() => Date.now());
  const maxDeletes = options?.maxDeletes ?? MAX_PRUNE_PER_PASS;
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<number>((resolve) => {
      const tx = db!.transaction(HANDOFFS_STORE, 'readwrite');
      const store = tx.objectStore(HANDOFFS_STORE);
      let deleted = 0;
      const currentTime = now();
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || deleted >= maxDeletes) return;
        const candidate = cursor.value as Partial<ReminderHandoffRecord> | null;
        if (
          !candidate ||
          typeof candidate.expiresAt !== 'number' ||
          !Number.isFinite(candidate.expiresAt) ||
          candidate.expiresAt <= currentTime
        ) {
          cursor.delete();
          deleted += 1;
        }
        cursor.continue();
      };
      cursorReq.onerror = () => {
        tx.abort();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => resolve(0);
      tx.onabort = () => resolve(0);
    });
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

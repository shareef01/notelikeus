import { isValidReminderOwnerKey } from '@/lib/reminders/swReminderPayload';

/**
 * Short-lived, single-use, opaque cold-start handoff for reminder notification clicks (P4-SEC-001-B).
 *
 * Existing windows receive `{ type: 'OPEN_NOTE', noteId, ownerKey }` directly via ServiceWorker
 * `postMessage` without touching the URL. Cold starts (no open window) open `/?reminder=<token>`,
 * keeping both the raw Supabase user UUID and the note ID out of URLs, browser history, and edge
 * logs. The token is single-use, expires after 2 minutes, and fails closed on owner mismatch.
 */
export const REMINDER_HANDOFF_CACHE = 'notelikeus-reminder-handoffs';
export const REMINDER_HANDOFF_TTL_MS = 2 * 60 * 1_000;

const HANDOFF_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
const NOTE_ID_PATTERN = /^\d+$/;

export interface ReminderHandoffRecord {
  noteId: string;
  ownerKey: string;
  expiresAt: number;
}

export function isValidReminderHandoffToken(value: unknown): value is string {
  return typeof value === 'string' && HANDOFF_TOKEN_PATTERN.test(value);
}

function handoffCacheKey(token: string): string {
  return `/__reminder-handoff/${token}`;
}

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createReminderHandoff(
  noteId: string,
  ownerKey: string,
  options?: {
    cacheStorage?: CacheStorage;
    now?: () => number;
    ttlMs?: number;
    token?: string;
  },
): Promise<string | null> {
  if (!NOTE_ID_PATTERN.test(noteId) || !isValidReminderOwnerKey(ownerKey)) return null;
  const storage = options?.cacheStorage ?? (typeof caches !== 'undefined' ? caches : undefined);
  if (!storage) return null;
  const token = options?.token ?? generateOpaqueToken();
  if (!isValidReminderHandoffToken(token)) return null;
  const now = options?.now ?? (() => Date.now());
  const ttlMs = options?.ttlMs ?? REMINDER_HANDOFF_TTL_MS;
  const record: ReminderHandoffRecord = {
    noteId,
    ownerKey,
    expiresAt: now() + ttlMs,
  };
  try {
    const cache = await storage.open(REMINDER_HANDOFF_CACHE);
    await cache.put(
      handoffCacheKey(token),
      new Response(JSON.stringify(record), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    return token;
  } catch {
    return null;
  }
}

/**
 * Consumes a single-use handoff token, deleting it immediately to prevent replay, and returns
 * `noteId` only when the record is well-formed, unexpired, and bound to `activeOwnerKey`.
 */
export async function consumeReminderHandoff(
  token: string,
  activeOwnerKey: string | null,
  options?: {
    cacheStorage?: CacheStorage;
    now?: () => number;
  },
): Promise<string | null> {
  if (!isValidReminderHandoffToken(token)) return null;
  const storage = options?.cacheStorage ?? (typeof caches !== 'undefined' ? caches : undefined);
  if (!storage) return null;
  const key = handoffCacheKey(token);
  try {
    const cache = await storage.open(REMINDER_HANDOFF_CACHE);
    const response = await cache.match(key);
    // Delete unconditionally on read so expired, mismatched, or replayed tokens cannot be reused.
    await cache.delete(key);
    if (!response) return null;
    const raw = (await response.json()) as Partial<ReminderHandoffRecord> | null;
    if (!raw || typeof raw !== 'object') return null;
    const now = options?.now ?? (() => Date.now());
    if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt) || raw.expiresAt <= now()) {
      return null;
    }
    if (typeof raw.noteId !== 'string' || !NOTE_ID_PATTERN.test(raw.noteId)) return null;
    if (!isValidReminderOwnerKey(raw.ownerKey)) return null;
    if (!isValidReminderOwnerKey(activeOwnerKey) || raw.ownerKey !== activeOwnerKey) return null;
    return raw.noteId;
  } catch {
    return null;
  }
}

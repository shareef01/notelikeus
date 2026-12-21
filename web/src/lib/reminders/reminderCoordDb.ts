import { isValidReminderOwnerKey } from '@/lib/reminders/swReminderPayload';

/**
 * Dedicated IndexedDB coordination database shared across all same-origin browser tabs and the
 * service worker (P4-SEC-001-A / P4-SEC-001-B).
 *
 * Kept strictly separate from note databases (`notelikeus-notes-*`) and CacheStorage caches so
 * reminder coordination and handoff cleanup never touch user notes or offline data.
 *
 * IndexedDB serializes all `readwrite` transactions on the same object store across every tab and
 * the service worker, providing atomic cross-context owner generation increments and single-use
 * handoff token consumption without new dependencies.
 */
export const REMINDER_COORD_DB_NAME = 'notelikeus-reminder-coord';
export const REMINDER_COORD_DB_VERSION = 1;
export const OWNER_STATE_STORE = 'owner_state';
export const HANDOFFS_STORE = 'handoffs';
export const AUTHORITATIVE_OWNER_RECORD_KEY = 'authoritative';

export interface AuthoritativeOwnerState {
  ownerKey: string | null;
  generation: number;
}

export function openReminderCoordDb(idbFactory?: IDBFactory): Promise<IDBDatabase> {
  const factory = idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined);
  if (!factory) {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(REMINDER_COORD_DB_NAME, REMINDER_COORD_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OWNER_STATE_STORE)) {
        db.createObjectStore(OWNER_STATE_STORE);
      }
      if (!db.objectStoreNames.contains(HANDOFFS_STORE)) {
        db.createObjectStore(HANDOFFS_STORE, { keyPath: 'token' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open reminder coord DB'));
  });
}

function parseOwnerState(raw: unknown): AuthoritativeOwnerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as { ownerKey?: unknown; generation?: unknown };
  if (
    typeof candidate.generation !== 'number' ||
    !Number.isSafeInteger(candidate.generation) ||
    candidate.generation <= 0
  ) {
    return null;
  }
  if (candidate.ownerKey !== null && !isValidReminderOwnerKey(candidate.ownerKey)) {
    return null;
  }
  return {
    ownerKey: candidate.ownerKey === null ? null : candidate.ownerKey,
    generation: candidate.generation,
  };
}

/**
 * Atomically establishes a new authoritative reminder owner and strictly monotonic generation in
 * IndexedDB. Concurrent calls across tabs serialize via the `readwrite` transaction and each
 * receives a unique increasing generation only after `tx.oncomplete`.
 *
 * When `expectedGeneration` is supplied, acts as an atomic compare-and-swap (CAS): if another
 * context already advanced the stored generation, the transaction aborts without writing and
 * returns `null`.
 */
export async function commitAuthoritativeOwnerTransition(
  nextOwnerKey: string | null,
  options?: { indexedDB?: IDBFactory; expectedGeneration?: number },
): Promise<AuthoritativeOwnerState | null> {
  const normalizedOwner = isValidReminderOwnerKey(nextOwnerKey) ? nextOwnerKey : null;
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<AuthoritativeOwnerState | null>((resolve) => {
      const tx = db!.transaction(OWNER_STATE_STORE, 'readwrite');
      const store = tx.objectStore(OWNER_STATE_STORE);
      let committed: AuthoritativeOwnerState | null = null;

      const getReq = store.get(AUTHORITATIVE_OWNER_RECORD_KEY);
      getReq.onsuccess = () => {
        const current = parseOwnerState(getReq.result);
        const currentGen = current?.generation ?? 0;
        if (current && current.ownerKey === normalizedOwner) {
          committed = current;
          return;
        }
        if (options?.expectedGeneration !== undefined && currentGen !== options.expectedGeneration) {
          // CAS mismatch: another tab already committed a different owner; refuse to overwrite.
          committed = null;
          return;
        }
        const nextGeneration = currentGen + 1;
        committed = { ownerKey: normalizedOwner, generation: nextGeneration };
        store.put(committed, AUTHORITATIVE_OWNER_RECORD_KEY);
      };
      getReq.onerror = () => {
        tx.abort();
      };

      tx.oncomplete = () => resolve(committed);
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
 * Conditionally neutralizes a just-committed authoritative owner to `null` (with `generation + 1`)
 * ONLY IF the stored record still matches `(expectedGeneration, expectedOwnerKey)`.
 *
 * If another tab has already committed a newer legitimate transition (`current.generation !==
 * expectedGeneration`), this is a strict no-op and never overwrites the newer state.
 */
export async function clearAuthoritativeOwnerIfGenerationMatches(
  expectedGeneration: number,
  expectedOwnerKey: string | null,
  options?: { indexedDB?: IDBFactory },
): Promise<AuthoritativeOwnerState | null> {
  if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration <= 0) return null;
  const normalizedExpected = isValidReminderOwnerKey(expectedOwnerKey) ? expectedOwnerKey : null;
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<AuthoritativeOwnerState | null>((resolve) => {
      const tx = db!.transaction(OWNER_STATE_STORE, 'readwrite');
      const store = tx.objectStore(OWNER_STATE_STORE);
      let neutralized: AuthoritativeOwnerState | null = null;

      const getReq = store.get(AUTHORITATIVE_OWNER_RECORD_KEY);
      getReq.onsuccess = () => {
        const current = parseOwnerState(getReq.result);
        if (
          !current ||
          current.generation !== expectedGeneration ||
          current.ownerKey !== normalizedExpected
        ) {
          // A newer transition already superseded this record; never overwrite it.
          return;
        }
        neutralized = { ownerKey: null, generation: current.generation + 1 };
        store.put(neutralized, AUTHORITATIVE_OWNER_RECORD_KEY);
      };
      getReq.onerror = () => {
        tx.abort();
      };

      tx.oncomplete = () => resolve(neutralized);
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
 * Persists an authoritative owner state only if its generation is strictly newer than the stored
 * generation (monotonic guard for service-worker persistence).
 */
export async function saveAuthoritativeOwnerState(
  state: AuthoritativeOwnerState,
  options?: { indexedDB?: IDBFactory },
): Promise<boolean> {
  const parsed = parseOwnerState(state);
  if (!parsed) return false;
  let db: IDBDatabase | null = null;
  try {
    db = await openReminderCoordDb(options?.indexedDB);
    return await new Promise<boolean>((resolve) => {
      const tx = db!.transaction(OWNER_STATE_STORE, 'readwrite');
      const store = tx.objectStore(OWNER_STATE_STORE);
      let saved = false;

      const getReq = store.get(AUTHORITATIVE_OWNER_RECORD_KEY);
      getReq.onsuccess = () => {
        const current = parseOwnerState(getReq.result);
        if (!current || parsed.generation > current.generation) {
          store.put(parsed, AUTHORITATIVE_OWNER_RECORD_KEY);
          saved = true;
        } else if (
          parsed.generation === current.generation &&
          parsed.ownerKey === current.ownerKey
        ) {
          saved = true;
        }
      };
      getReq.onerror = () => {
        tx.abort();
      };

      tx.oncomplete = () => resolve(saved);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Strict authoritative owner read used by the service worker so IndexedDB failures reject rather
 * than masquerading as an absent record, guaranteeing fail-closed behavior on storage errors.
 */
export async function readAuthoritativeOwnerStateStrict(options?: {
  indexedDB?: IDBFactory;
}): Promise<AuthoritativeOwnerState | null> {
  const db = await openReminderCoordDb(options?.indexedDB);
  try {
    return await new Promise<AuthoritativeOwnerState | null>((resolve, reject) => {
      const tx = db.transaction(OWNER_STATE_STORE, 'readonly');
      const store = tx.objectStore(OWNER_STATE_STORE);
      const req = store.get(AUTHORITATIVE_OWNER_RECORD_KEY);
      req.onsuccess = () => resolve(parseOwnerState(req.result));
      req.onerror = () => reject(req.error ?? new Error('Failed to read authoritative owner'));
      tx.onerror = () => reject(tx.error ?? new Error('Authoritative owner read transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Authoritative owner read transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export async function readAuthoritativeOwnerState(options?: {
  indexedDB?: IDBFactory;
}): Promise<AuthoritativeOwnerState | null> {
  try {
    return await readAuthoritativeOwnerStateStrict(options);
  } catch {
    return null;
  }
}

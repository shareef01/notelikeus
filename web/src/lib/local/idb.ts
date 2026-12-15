import {
  META_STORE,
  NOTES_DB_NAME,
  NOTES_DB_VERSION,
  NOTES_STORE,
  PENDING_ATTACHMENTS_STORE,
} from '@/lib/local/constants';

let dbPromise: Promise<IDBDatabase> | null = null;

/** A newer build has upgraded the database. Only a reload gets this tab the code that can open it. */
export class NotesDatabaseOutdatedError extends Error {
  constructor() {
    super('Notelikeus was updated in another tab. Copy any unsaved text, then reload this page.');
    this.name = 'NotesDatabaseOutdatedError';
  }
}

/**
 * Fetches the newer build now rather than at the browser's next daily check, so that a reload is
 * not answered with this one again. It does not reload: main.tsx does, once no editor holds an
 * unsaved edit, and a save this database refused stays unsaved.
 */
function fetchNewerBuild(): void {
  void Promise.resolve(globalThis.navigator?.serviceWorker?.getRegistration())
    .then((registration) => registration?.update())
    .catch(() => undefined);
}

function openNotesDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTES_DB_NAME, NOTES_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(NOTES_STORE)) {
        const notes = db.createObjectStore(NOTES_STORE, { keyPath: ['ownerId', 'id'] });
        notes.createIndex('ownerId', 'ownerId', { unique: false });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'ownerId' });
      }
      if (!db.objectStoreNames.contains(PENDING_ATTACHMENTS_STORE)) {
        const pending = db.createObjectStore(PENDING_ATTACHMENTS_STORE, {
          keyPath: ['ownerId', 'noteId', 'attachmentId'],
        });
        pending.createIndex('ownerId', 'ownerId', { unique: false });
        pending.createIndex('attachmentId', 'attachmentId', { unique: false });
      }
    };
    let abandoned = false;
    request.onsuccess = () => {
      // A blocked request still succeeds once the other tab lets go. Nobody is waiting for that
      // connection any more, and left open it would block the next upgrade.
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => {
      // Only a newer build leaves a version this one cannot open. Reloading is the way out, but it
      // is left to the user: an editor may be holding words that were not saved.
      if (request.error?.name !== 'VersionError') {
        reject(request.error ?? new Error('IndexedDB open failed'));
        return;
      }
      fetchNewerBuild();
      reject(new NotesDatabaseOutdatedError());
    };
    request.onblocked = () => {
      abandoned = true;
      reject(new Error('Another Notelikeus tab blocked the update. Close the other tabs, then retry.'));
    };
  });
}

/**
 * The open connection, opening it once for concurrent callers.
 *
 * A failed open is deliberately *not* remembered. Caching the rejected promise meant one
 * transient failure — a blocked upgrade from another tab, storage briefly unavailable — left
 * every later call rejecting with it until the page was reloaded. For a local-first app that is
 * indefinite data loss: every save fails, and the editor is the only copy.
 *
 * A connection that closes underneath us is dropped for the same reason, so the next call opens
 * a fresh one rather than handing out a dead handle.
 */
export function getNotesDatabase(): Promise<IDBDatabase> {
  if (!dbPromise) {
    const pending = openNotesDatabase()
      .then((db) => {
        const forget = () => {
          if (dbPromise === pending) dbPromise = null;
        };
        // versionchange: another tab is upgrading and needs this connection out of the way.
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        return db;
      })
      .catch((error: unknown) => {
        if (dbPromise === pending) dbPromise = null;
        throw error;
      });
    dbPromise = pending;
  }
  return dbPromise;
}

/** Test-only: close connection without deleting the database to simulate app restart. */
export async function closeNotesDatabaseForTests(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // ignore
    }
    dbPromise = null;
  }
}

/** Test-only: close and reset the singleton so each test gets a fresh DB. */
export async function resetNotesDatabaseForTests(): Promise<void> {
  await closeNotesDatabaseForTests();
  if (typeof indexedDB !== 'undefined') {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(NOTES_DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
}

export async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | void> {
  const db = await getNotesDatabase();
  return new Promise<T | void>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const request = run(store);
    tx.oncomplete = () => {
      if (request) {
        resolve(request.result as T);
      } else {
        resolve();
      }
    };
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { META_STORE, NOTES_DB_NAME, NOTES_STORE, PENDING_ATTACHMENTS_STORE } from '@/lib/local/constants';
import { getNotesDatabase, resetNotesDatabaseForTests } from '@/lib/local/idb';

/** The version every released build asks for. They write whole notes without comparing first. */
const RELEASED_VERSION = 2;

function openAsReleased(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTES_DB_NAME, RELEASED_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(NOTES_STORE, { keyPath: ['ownerId', 'id'] }).createIndex('ownerId', 'ownerId');
      db.createObjectStore(META_STORE, { keyPath: 'ownerId' });
      db.createObjectStore(PENDING_ATTACHMENTS_STORE, { keyPath: ['ownerId', 'noteId', 'attachmentId'] });
    };
    request.onsuccess = () => {
      // As released: give way to an upgrade.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function write(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function read(db: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

describe('a tab still running a released build', () => {
  afterEach(resetNotesDatabaseForTests);

  it('cannot write once this build has opened the database, and nothing stored is lost', async () => {
    const released = await openAsReleased();
    const note = { ownerId: 'o', id: '1', title: 'offline draft' };
    const meta = { ownerId: 'o', pendingPushes: ['1'] };
    const image = { ownerId: 'o', noteId: '1', attachmentId: 'a', bytes: 'staged' };
    await write(released, NOTES_STORE, note);
    await write(released, META_STORE, meta);
    await write(released, PENDING_ATTACHMENTS_STORE, image);

    const current = await getNotesDatabase();

    expect(() => released.transaction(NOTES_STORE, 'readwrite')).toThrow();
    await expect(openAsReleased()).rejects.toMatchObject({ name: 'VersionError' });
    expect(await read(current, NOTES_STORE)).toEqual([note]);
    expect(await read(current, META_STORE)).toEqual([meta]);
    expect(await read(current, PENDING_ATTACHMENTS_STORE)).toEqual([image]);
  });
});

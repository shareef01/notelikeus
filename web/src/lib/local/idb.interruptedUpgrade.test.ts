/** An upgrade that dies part-way must leave the old database, with its unsent edits, to retry. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { META_STORE, NOTES_DB_NAME, NOTES_DB_VERSION, NOTES_STORE } from '@/lib/local/constants';
import { getNotesDatabase, resetNotesDatabaseForTests } from '@/lib/local/idb';

beforeEach(resetNotesDatabaseForTests);

function seedVersionOne(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTES_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const notes = request.result.createObjectStore(NOTES_STORE, { keyPath: ['ownerId', 'id'] });
      notes.createIndex('ownerId', 'ownerId', { unique: false });
    };
    request.onsuccess = () => {
      const tx = request.result.transaction(NOTES_STORE, 'readwrite');
      tx.objectStore(NOTES_STORE).put({ ownerId: 'a', id: '1', note: { title: 'unsent' } });
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
    request.onerror = () => reject(request.error);
  });
}

it('rolls an interrupted upgrade back whole and completes it on the next open', async () => {
  expect(NOTES_DB_VERSION).toBeGreaterThan(1);
  await seedVersionOne();
  const create = IDBDatabase.prototype.createObjectStore;
  const spy = vi.spyOn(IDBDatabase.prototype, 'createObjectStore').mockImplementation(
    function (this: IDBDatabase, name, options) {
      // The meta store is created, then the upgrade dies.
      const store = create.call(this, name, options);
      if (name === META_STORE) throw new Error('killed mid-upgrade');
      return store;
    });

  await expect(getNotesDatabase()).rejects.toThrow();
  spy.mockRestore();

  const db = await getNotesDatabase();
  expect(db.version).toBe(NOTES_DB_VERSION);
  expect(db.objectStoreNames.contains(META_STORE)).toBe(true);
  const row = await new Promise((resolve) => {
    const request = db.transaction(NOTES_STORE).objectStore(NOTES_STORE).get(['a', '1']);
    request.onsuccess = () => resolve(request.result);
  });
  expect(row).toMatchObject({ note: { title: 'unsent' } });
});

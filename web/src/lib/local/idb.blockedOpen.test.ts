import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { NOTES_DB_NAME, NOTES_DB_VERSION } from '@/lib/local/constants';
import { getNotesDatabase } from '@/lib/local/idb';

describe('an upgrade blocked by a tab that will not let go', () => {
  it('leaves no connection behind to block the next one', async () => {
    // An older tab that ignores versionchange.
    const older = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(NOTES_DB_NAME, NOTES_DB_VERSION - 1);
      request.onsuccess = () => resolve(request.result);
    });
    await expect(getNotesDatabase()).rejects.toThrow('blocked');
    older.close();

    const blocked = vi.fn();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(NOTES_DB_NAME, NOTES_DB_VERSION + 1);
      request.onblocked = () => {
        blocked();
        reject(new Error('the abandoned connection is still open'));
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    expect(blocked).not.toHaveBeenCalled();
  });
});

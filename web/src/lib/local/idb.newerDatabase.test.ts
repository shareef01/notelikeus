import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTES_DB_NAME, NOTES_DB_VERSION } from '@/lib/local/constants';
import { getNotesDatabase, NotesDatabaseOutdatedError, resetNotesDatabaseForTests } from '@/lib/local/idb';
import { runNoteAction } from '@/lib/notes/runNoteAction';
import { useToastStore } from '@/store/toastStore';

function upgradeAsANewerBuild(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTES_DB_NAME, NOTES_DB_VERSION + 1);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
    request.onerror = () => reject(request.error);
  });
}

describe('a tab older than the stored database', () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await resetNotesDatabaseForTests();
  });

  it('says to reload, fetches the newer build, and does not reload by itself', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ update }) } });
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
    await upgradeAsANewerBuild();

    await expect(getNotesDatabase()).rejects.toBeInstanceOf(NotesDatabaseOutdatedError);
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    expect(reload).not.toHaveBeenCalled();
  });

  it('tells a list action why it failed instead of blaming the connection', async () => {
    const show = vi.spyOn(useToastStore.getState(), 'show');
    await upgradeAsANewerBuild();

    await runNoteAction('Pin', async () => {
      await getNotesDatabase();
    });

    expect(show).toHaveBeenCalledWith(
      expect.stringContaining('reload this page'),
      'error',
      'Reload',
      expect.any(Function),
    );
  });
});

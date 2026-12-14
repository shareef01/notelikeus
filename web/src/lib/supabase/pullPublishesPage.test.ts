import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyNote } from '@/types/note';

const rpc = vi.fn();

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({
    rpc,
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 't', user: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } } },
        error: null,
      }),
    },
  }),
  isSupabaseBackendEnabled: () => true,
}));

import { NOTES_DB_NAME } from '@/lib/local/constants';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { putNote } from '@/lib/local/notesLocalRepository';
import { pullIncrementalChanges } from '@/lib/supabase/supabaseSyncEngine';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';

const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('a pull that fails after applying a page', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useTombstoneStore.getState().reset();
    await resetNotesDatabaseForTests();
    indexedDB.deleteDatabase(NOTES_DB_NAME);
    await resetNotesDatabaseForTests();
    useAuthStore.getState().setUser({ uid: USER, email: null, displayName: null });
  });

  it('still shows what it applied, so the next edit starts from the new text', async () => {
    const attachment = { id: 'a1', storagePath: 'r2:owners/x/notes/7/a1' };
    const old = {
      ...createEmptyNote({ id: '7', localId: 7, title: 'old words' }),
      attachments: [attachment as never],
    };
    await putNote(USER, old);
    useNotesStore.getState().setNotes([old]);
    rpc
      .mockResolvedValueOnce({
        data: {
          changes: [{ type: 'note', note_id: '7', title: 'words from another device', revision: 6 }],
          has_more: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: new Error('connection lost') });

    await expect(pullIncrementalChanges(USER, new Map([['7', old]]))).rejects.toThrow('connection lost');

    const [shown] = useNotesStore.getState().notes;
    expect(shown?.title).toBe('words from another device');
    expect(shown?.attachments.map((a) => a.id)).toEqual(['a1']);
  });
});

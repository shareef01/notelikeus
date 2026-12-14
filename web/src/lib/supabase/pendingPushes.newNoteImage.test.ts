import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ upload: vi.fn(), release: vi.fn(), apply: vi.fn() }));
vi.mock('@/lib/attachments/attachmentConfig', () => ({ isR2AttachmentsEnabled: () => true }));
vi.mock('@/lib/attachments/attachmentSyncService', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/attachments/attachmentSyncService')>(),
  syncNoteAttachments: mocks.upload,
  releaseUploadedPendingAttachments: mocks.release,
}));
vi.mock('@/lib/supabase/supabaseSyncEngine', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/supabase/supabaseSyncEngine')>(),
  applyNoteChange: mocks.apply,
}));

import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { listNotes, listPendingPushes, putLocalEdit } from '@/lib/local/notesLocalRepository';
import { flushPendingPushes } from '@/lib/supabase/pendingPushes';
import { rememberNoteRevision } from '@/lib/supabase/revisionStore';
import { NoteConflictError } from '@/lib/supabase/supabaseSyncEngine';
import { useNotesStore } from '@/store/notesStore';
import { useAuthStore } from '@/store/authStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote } from '@/types/note';

// NEW-30: the server refuses an upload for a note it does not have, so such a note could never sync.
const owner = 'new-note-image-owner';
const original = createEmptyNote({ id: 'fresh', localId: 1, title: 'words', attachments: [
  { id: 'image', noteId: 1, storagePath: 'pending:image', type: 'image' },
] });
const uploaded = { ...original, attachments: [{ ...original.attachments[0], storagePath: 'r2:uploaded' }] };

/** The server as far as ordering goes: what it has, and an upload refused until it has the note. */
let cloud: { revision: number; images: string[] } | null;

beforeEach(async () => {
  vi.resetAllMocks();
  await resetNotesDatabaseForTests();
  useNotesStore.getState().reset();
  useAuthStore.getState().setUser({ uid: owner, email: null, displayName: null });
  useTombstoneStore.getState().reset();
  await putLocalEdit(owner, original);
  cloud = null;
  mocks.upload.mockImplementation(async () => {
    if (!cloud) throw new Error('attachment upload failed (403)');
    return uploaded;
  });
  mocks.apply.mockImplementation(async (ownerId, note, baseRevision) => {
    if (cloud && baseRevision !== cloud.revision) {
      await rememberNoteRevision(ownerId, note.id, cloud.revision);
      throw new NoteConflictError(note.id, { ...note, attachments: [] }, 'exists');
    }
    cloud = {
      revision: (cloud?.revision ?? 0) + 1,
      images: note.attachments.filter((a: { storagePath: string }) => a.storagePath.startsWith('r2:')).map((a: { id: string }) => a.id),
    };
    await rememberNoteRevision(ownerId, note.id, cloud.revision);
    return note;
  });
});

it('creates the note before uploading, then commits the image on that revision', async () => {
  await flushPendingPushes(owner);

  expect(cloud).toEqual({ revision: 2, images: ['image'] });
  expect(mocks.apply.mock.calls.map((call) => call[2])).toEqual([null, 1]);
  expect(await listPendingPushes(owner)).toEqual({});
  expect((await listNotes(owner))[0].attachments).toEqual(uploaded.attachments);
  expect(mocks.release).toHaveBeenCalledWith(original, uploaded, owner);
});

it('keeps the words in the cloud and the image queued when the upload fails, then finishes', async () => {
  mocks.upload.mockRejectedValueOnce(new Error('connection dropped'));
  await flushPendingPushes(owner);
  expect(cloud).toEqual({ revision: 1, images: [] });
  expect(mocks.release).not.toHaveBeenCalled();
  expect((await listNotes(owner))[0].attachments).toEqual(original.attachments);
  expect((await listPendingPushes(owner))[original.id].baseRevision).toBe(1);

  await flushPendingPushes(owner);
  expect(cloud).toEqual({ revision: 2, images: ['image'] });
  expect(mocks.apply.mock.calls.map((call) => call[2])).toEqual([null, 1]);
  expect(await listPendingPushes(owner)).toEqual({});
  expect(await listNotes(owner)).toHaveLength(1);
});

it('finishes without a copy when the reply to the create was lost', async () => {
  cloud = { revision: 1, images: [] };
  await flushPendingPushes(owner);

  expect(cloud).toEqual({ revision: 2, images: ['image'] });
  expect(await listPendingPushes(owner)).toEqual({});
  expect(await listNotes(owner)).toHaveLength(1);
});

it('uploads nothing when the account switches while the note is being created', async () => {
  mocks.apply.mockImplementation(async (_owner, note) => {
    useAuthStore.getState().setUser({ uid: 'other-owner', email: null, displayName: null });
    return note;
  });
  await flushPendingPushes(owner);

  expect(mocks.upload).not.toHaveBeenCalled();
  expect(Object.keys(await listPendingPushes(owner))).toEqual([original.id]);
  expect(mocks.release).not.toHaveBeenCalled();
});

/**
 * A removed image must stay removed when another tab, still showing it, changes something else.
 * The row on disk cannot say so by itself: a cloud pull writes rows without their uploaded images.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@/types/attachment';
import type { Note } from '@/types/note';

const sent = vi.hoisted(() => [] as { attachments: { id: string }[] }[]);
type Listed = { noteId: string; attachmentId: string };
const listing = vi.hoisted(() => ({
  rows: [] as { noteId: string; attachmentId: string }[],
  /** Answers held back by a test, taken in the order the requests are made. */
  held: [] as Promise<{ noteId: string; attachmentId: string }[]>[],
}));
/** Runs between a save's read and its write: sealing is what separates them. */
const whileSealing = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }));

vi.mock('@/lib/local/notesSealing', async (original) => {
  const actual = await original<typeof import('@/lib/local/notesSealing')>();
  return {
    ...actual,
    sealNoteForStorage: async (ownerId: string, value: Note) => {
      const sealed = await actual.sealNoteForStorage(ownerId, value);
      const run = whileSealing.run;
      whileSealing.run = null;
      await run?.();
      return sealed;
    },
  };
});

vi.mock('@/lib/attachments/attachmentConfig', async (original) => ({
  ...(await original<typeof import('@/lib/attachments/attachmentConfig')>()),
  isR2AttachmentsEnabled: () => true,
}));
vi.mock('@/lib/attachments/supabaseAttachmentMetadata', async (original) => ({
  ...(await original<typeof import('@/lib/attachments/supabaseAttachmentMetadata')>()),
  listUserAttachments: () => listing.held.shift() ?? Promise.resolve(listing.rows),
}));
// The server has accepted every edit, so the removal ledger empties and the object is deleted.
vi.mock('@/lib/attachments/attachmentBlobStoreRegistry', () => ({
  getAttachmentBlobStore: () => ({ delete: async () => {} }),
}));
vi.mock('@/lib/remote/remoteNotesDataSourceRegistry', () => {
  const offline = () => Promise.reject(new TypeError('offline'));
  const upsertNote = (_uid: string, value: { attachments: { id: string }[] }) => {
    sent.push(value);
    return offline();
  };
  return { getRemoteNotesDataSource: () => ({ upsertNote, deleteNote: offline }) };
});

function image(id: string, storagePath = `r2:users/u1/notes/1/attachments/${id}`): Attachment {
  return { id, noteId: 1, storagePath, mimeType: 'image/png', type: 'image' };
}

function note(patch: Partial<Note> = {}): Note {
  return {
    id: '1', localId: 1, title: 't', content: 'words', color: 0, position: 1,
    isPinned: false, isArchived: false, isTrashed: false, timestamp: 1,
    reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [image('x')], checklist: [],
    ...patch,
  };
}

async function openTab() {
  vi.resetModules();
  const actions = await import('@/lib/notes/noteActions');
  const { useNotesStore } = await import('@/store/notesStore');
  const { useAuthStore } = await import('@/store/authStore');
  const repo = await import('@/lib/local/notesLocalRepository');
  useAuthStore.setState({ user: { uid: 'u1' } as never, guestMode: false });
  return { actions, repo, store: useNotesStore };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

/** Two tabs showing the same note with its image, as saved. */
async function twoTabs(initial = note()): Promise<[Tab, Tab]> {
  const a = await openTab();
  await a.actions.saveNote(initial);
  const b = await openTab();
  b.store.getState().upsertLocalNote(initial);
  return [a, b];
}

/** The cloud accepts what is queued, and the removed objects are cleaned up. */
async function accepted(tab: Tab) {
  await tab.repo.updateOwnerMeta('u1', (meta) => ({ ...meta, pendingPushes: {} }));
  const { retryRemovedAttachmentCleanup } = await import('@/lib/attachments/removedAttachmentCleanup');
  await retryRemovedAttachmentCleanup('u1');
}

async function reopened() {
  const tab = await openTab();
  const [stored] = await tab.repo.listNotes('u1');
  const meta = await tab.repo.getOwnerMeta('u1');
  return { ids: stored.attachments.map((a) => a.id).sort(), stored, meta };
}

const staleChanges: [string, Partial<Note>][] = [
  ['pin', { isPinned: true }],
  ['colour', { color: 7 }],
  ['label', { labels: [{ id: 'l1', name: 'work' }] }],
];

describe('an image removed in one tab', () => {
  beforeEach(async () => {
    await new Promise((resolve) => {
      indexedDB.deleteDatabase('notelikeus-notes').onsuccess = resolve;
    });
    localStorage.clear();
    listing.rows = [];
    listing.held = [];
    whileSealing.run = null;
  });

  it.each(staleChanges)('stays removed after a stale %s change and a reopen', async (_, change) => {
    const [a, b] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [], timestamp: 2 }));
    await accepted(a);

    sent.length = 0;
    await b.actions.saveNote(note({ ...change, timestamp: 3 }));
    // What a later sync sends no longer names the image, so nothing uploads or restores it.
    expect(sent.map((value) => value.attachments)).toEqual([[]]);

    const { ids, stored, meta } = await reopened();
    expect(ids).toEqual([]);
    expect(stored).toMatchObject(change);
    expect(meta?.pendingAttachmentRemovals?.['1']).toBeUndefined();
    expect(b.store.getState().notes[0].attachments).toEqual([]);
  });

  it('keeps the replacement, not the replaced', async () => {
    const [a, b] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [image('y')], timestamp: 2 }));
    await accepted(a);

    await b.actions.saveNote(note({ color: 7, timestamp: 3 }));

    expect((await reopened()).ids).toEqual(['y']);
  });

  it('keeps images both tabs added, without the removed one', async () => {
    const [a, b] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [image('y')], timestamp: 2 }));
    await accepted(a);

    await b.actions.saveNote(note({ attachments: [image('x'), image('z')], timestamp: 3 }));

    expect((await reopened()).ids).toEqual(['y', 'z']);
  });

  it('does not come back while still waiting to upload', async () => {
    const staged = image('p', 'pending:p');
    const [a, b] = await twoTabs(note({ attachments: [staged] }));
    await a.actions.saveNote(note({ attachments: [], timestamp: 2 }));
    await accepted(a);

    await b.actions.saveNote(note({ attachments: [staged], isPinned: true, timestamp: 3 }));

    expect((await reopened()).ids).toEqual([]);
  });

  it('can be put back deliberately', async () => {
    const [a] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [], timestamp: 2 }));
    await a.actions.saveNote(note({ attachments: [image('x')], timestamp: 3 }));
    await a.actions.saveNote(note({ attachments: [image('x')], color: 7, timestamp: 4 }));

    expect((await reopened()).ids).toEqual(['x']);
  });

  it('is not forgotten as used when the cloud refuses the edit that removed it', async () => {
    const [a, b] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [], timestamp: 2 }));
    const seq = (await a.repo.getOwnerMeta('u1'))!.pendingPushes!['1'].seq;
    // The cloud's version, which still has the image, takes the note back.
    await a.repo.resolveConflictedPush('u1', '1', seq, note({ id: '2', localId: 2 }), note({ attachments: [] }));

    await b.actions.saveNote(note({ color: 7, timestamp: 3 }));

    const tab = await openTab();
    const stored = (await tab.repo.listNotes('u1')).find((n) => n.id === '1')!;
    expect(stored.attachments.map((x) => x.id)).toEqual(['x']);
  });

  it('is forgotten with the rest of the account’s local data', async () => {
    const [a] = await twoTabs();
    await a.actions.saveNote(note({ attachments: [], timestamp: 2 }));
    await a.repo.clearOwner('u1');

    expect(await a.repo.getOwnerMeta('u1')).toBeFalsy();
  });

  it.each([
    ['removed on another device', false, []],
    ['only not committed yet', true, ['x']],
  ])('learned from the server listing: %s', async (_, awaitingCommit, expected) => {
    const [a, b] = await twoTabs();
    if (!awaitingCommit) await accepted(a);
    const lister = await openTab();
    lister.store.getState().upsertLocalNote(note());
    const service = await import('@/lib/attachments/attachmentSyncService');
    await service.hydrateNotesWithAttachments([note({ attachments: [] })]);
    // A pull rewrites the row without any uploaded image.
    await lister.repo.putNote('u1', note({ attachments: [], serverUpdatedAt: 5 }));

    await b.actions.saveNote(note({ color: 7, timestamp: 3 }));

    expect((await reopened()).ids).toEqual(expected);
  });

  it.each(staleChanges)('is filtered when the removal is recorded during a stale %s save', async (_, change) => {
    const [a, b] = await twoTabs();
    // The row does not change: only the record of the removal, between the read and the write.
    whileSealing.run = () => a.repo.recordRemovedImages('u1', { '1': ['x'] });

    await b.actions.saveNote(note({ ...change, timestamp: 3 }));

    const { ids, stored, meta } = await reopened();
    expect(ids).toEqual([]);
    expect(stored).toMatchObject(change);
    expect(meta?.removedImages?.['1']).toEqual(['x']);
  });
});

describe('a server listing that arrives late', () => {
  beforeEach(async () => {
    await new Promise((resolve) => {
      indexedDB.deleteDatabase('notelikeus-notes').onsuccess = resolve;
    });
    localStorage.clear();
    listing.rows = [];
    listing.held = [];
  });

  function held() {
    let answer!: (rows: Listed[]) => void;
    listing.held.push(new Promise<Listed[]>((resolve) => { answer = resolve; }));
    return (...ids: string[]) => answer(ids.map((attachmentId) => ({ noteId: '1', attachmentId })));
  }

  async function lister(shown: Note) {
    const tab = await openTab();
    tab.store.getState().upsertLocalNote(shown);
    const service = await import('@/lib/attachments/attachmentSyncService');
    return { ...tab, list: () => service.hydrateNotesWithAttachments([note({ attachments: [] })]) };
  }

  const recorded = async (tab: Tab) => (await tab.repo.getOwnerMeta('u1'))?.removedImages?.['1'];

  it('does not take an image committed after it was asked for as removed', async () => {
    const tab = await lister(note());
    await tab.actions.saveNote(note({ timestamp: 2 }));
    await tab.repo.putLocalEdit('u1', note({ timestamp: 3 }));
    const answer = held();
    const listed = tab.list();
    // The commit lands and the marker clears while the older answer is still on its way.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await tab.repo.updateOwnerMeta('u1', (meta) => ({ ...meta, pendingPushes: {} }));
    answer();
    await listed;

    expect(await recorded(tab)).toBeUndefined();
  });

  it('judges only what was shown when it was asked for, whatever order answers arrive in', async () => {
    const tab = await lister(note());
    const older = held();
    const newer = held();
    const first = tab.list();
    tab.store.getState().upsertLocalNote(note({ attachments: [image('x'), image('y')] }));
    const second = tab.list();
    newer('x', 'y');
    await second;
    older('x');
    await first;

    expect(await recorded(tab)).toBeUndefined();
  });

  it('does not undo an image added again after it was asked for', async () => {
    const tab = await lister(note({ attachments: [] }));
    const answer = held();
    const listed = tab.list();
    await tab.actions.saveNote(note({ timestamp: 2 }));
    answer();
    await listed;

    expect(await recorded(tab)).toBeUndefined();
    expect((await reopened()).ids).toEqual(['x']);
  });

  it('records nothing once the account has changed', async () => {
    const tab = await lister(note());
    const answer = held();
    const listed = tab.list();
    const { useAuthStore } = await import('@/store/authStore');
    useAuthStore.setState({ user: { uid: 'u2' } as never, guestMode: false });
    answer();
    await listed;

    expect(await recorded(tab)).toBeUndefined();
    expect((await tab.repo.getOwnerMeta('u2'))?.removedImages).toBeUndefined();
  });
});

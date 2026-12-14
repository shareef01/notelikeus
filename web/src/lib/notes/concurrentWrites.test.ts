/**
 * Writers in independent tabs (own modules, store and IndexedDB connection; no BroadcastChannel
 * listener, so every announcement is missed) that all read before any of them writes.
 *
 * The interleaving is forced, not timed: sealing a note sits between a writer's read and its write,
 * so holding every writer there until all have arrived is the worst case every time.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '@/types/note';

const gate = vi.hoisted(() => {
  let waiting = 0;
  let needed = 0;
  let open: () => void = () => {};
  let opened: Promise<void> = Promise.resolve();
  return {
    holdFor(writers: number) {
      needed = writers;
      waiting = 0;
      opened = new Promise<void>((resolve) => { open = resolve; });
    },
    async arrive() {
      if (!needed) return;
      waiting += 1;
      if (waiting >= needed) { needed = 0; open(); }
      await opened;
    },
  };
});

vi.mock('@/lib/local/notesSealing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/local/notesSealing')>();
  return {
    ...actual,
    sealNoteForStorage: async (ownerId: string, note: Note) => {
      const sealed = await actual.sealNoteForStorage(ownerId, note);
      await gate.arrive();
      return sealed;
    },
  };
});

// Signed in, but offline: every cloud call fails.
vi.mock('@/lib/remote/remoteNotesDataSourceRegistry', () => {
  const offline = () => Promise.reject(new TypeError('offline'));
  return { getRemoteNotesDataSource: () => ({ upsertNote: offline, deleteNote: offline }) };
});

function note(patch: Partial<Note> = {}): Note {
  return {
    id: '1', localId: 1, title: 't', content: 'original', color: 0, position: 1,
    isPinned: false, isArchived: false, isTrashed: false, timestamp: 1,
    reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [],
    ...patch,
  };
}

async function openTab(signedIn: boolean) {
  vi.resetModules();
  const actions = await import('@/lib/notes/noteActions');
  const { useNotesStore } = await import('@/store/notesStore');
  const { useAuthStore } = await import('@/store/authStore');
  const repo = await import('@/lib/local/notesLocalRepository');
  const { resolveOwnerId } = await import('@/lib/local/ownerNamespace');
  useAuthStore.setState(
    signedIn ? { user: { uid: 'u1' } as never, guestMode: false } : { user: null, guestMode: true },
  );
  return { actions, repo, store: useNotesStore, ownerId: resolveOwnerId()! };
}

/** What a tab opened now reads back, by id. */
async function reopened(signedIn: boolean): Promise<Note[]> {
  const tab = await openTab(signedIn);
  return (await tab.repo.listNotes(tab.ownerId)).sort((a, b) => a.localId - b.localId);
}

const work = { id: 'l1', name: 'work' };

describe.each([
  ['guest', false],
  ['signed in, offline', true],
])('simultaneous writers, %s', (_, signedIn) => {
  beforeEach(async () => {
    await new Promise((resolve) => {
      indexedDB.deleteDatabase('notelikeus-notes').onsuccess = resolve;
    });
    localStorage.clear();
  });

  /** [count] tabs that all show the same saved note. */
  async function tabsShowing(count: number, initial = note()) {
    const first = await openTab(signedIn);
    await first.actions.saveNote(initial);
    const tabs = [first];
    for (let i = 1; i < count; i++) {
      const tab = await openTab(signedIn);
      tab.store.getState().upsertLocalNote(initial);
      tabs.push(tab);
    }
    return tabs;
  }

  it('keeps both versions when two tabs rewrite the words', async () => {
    const [a, b] = await tabsShowing(2);
    gate.holdFor(2);
    await Promise.all([
      a.actions.saveNote(note({ content: 'from A', timestamp: 2 })),
      b.actions.saveNote(note({ content: 'from B', timestamp: 3 })),
    ]);
    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content).sort()).toEqual(['from A', 'from B']);
  });

  it('does not record one conflict twice when the save is retried, or retried after a reload', async () => {
    const [a, b] = await tabsShowing(2);
    await a.actions.saveNote(note({ content: 'from A', timestamp: 2 }));
    const draft = note({ content: 'from B', timestamp: 3 });
    // The copy commits, then the caller never hears of it and tries again from the same base.
    await b.actions.saveNote(draft, { base: note() });
    await b.actions.saveNote(draft, { base: note() });
    const later = await openTab(signedIn);
    later.store.getState().upsertLocalNote(note({ content: 'from A', timestamp: 2 }));
    await later.actions.saveNote(draft, { base: note() });

    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content).sort()).toEqual(['from A', 'from B']);
  });

  it('keeps all three writers’ changes: words, pin and colour', async () => {
    const [a, b, c] = await tabsShowing(3);
    gate.holdFor(3);
    await Promise.all([
      a.actions.saveNote(note({ content: 'new words', timestamp: 2 })),
      b.actions.saveNote(note({ isPinned: true, timestamp: 3 })),
      c.actions.saveNote(note({ color: 7, timestamp: 4 })),
    ]);
    const stored = await reopened(signedIn);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ content: 'new words', isPinned: true, color: 7 });
  });

  it('merges labels added by different tabs', async () => {
    const [a, b] = await tabsShowing(2);
    gate.holdFor(2);
    await Promise.all([
      a.actions.saveNote(note({ labels: [work], timestamp: 2 })),
      b.actions.saveNote(note({ labels: [{ id: 'l2', name: 'home' }], timestamp: 3 })),
    ]);
    const stored = await reopened(signedIn);
    expect(stored[0].labels.map((label) => label.name).sort()).toEqual(['home', 'work']);
  });

  it('archives from a stale list without putting old words back', async () => {
    const [a, b] = await tabsShowing(2);
    gate.holdFor(2);
    await Promise.all([
      a.actions.saveNote(note({ content: 'new words', timestamp: 2 })),
      b.actions.archiveNoteById('1'),
    ]);
    const stored = await reopened(signedIn);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ content: 'new words', isArchived: true });
  });

  it('keeps words typed while another tab deletes the note', async () => {
    const [a, b] = await tabsShowing(2);
    gate.holdFor(1);
    await Promise.allSettled([
      a.actions.saveNote(note({ content: 'typed meanwhile', timestamp: 2 })),
      b.actions.removeNotes(['1']),
    ]);
    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content)).toContain('typed meanwhile');
  });

  it('keeps words typed into a note another tab already deleted, as a copy', async () => {
    const [a, b] = await tabsShowing(2);
    await b.actions.removeNotes(['1']);
    await a.actions.saveNote(note({ content: 'typed after', timestamp: 2 }));
    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content)).toEqual(['typed after']);
    expect(stored[0].id).not.toBe('1');
  });

  it('does not bring a deleted note back by pinning a stale copy', async () => {
    const [a, b] = await tabsShowing(2);
    await b.actions.removeNotes(['1']);
    await a.actions.saveNote(note({ isPinned: true, timestamp: 2 }));
    expect(await reopened(signedIn)).toEqual([]);
    expect(a.store.getState().notes).toEqual([]);
  });

  it('refuses to delete words this tab never showed', async () => {
    const [a, b] = await tabsShowing(2);
    await a.actions.saveNote(note({ content: 'newer words', timestamp: 2 }));
    expect((await b.actions.removeNotes(['1'])).failedIds).toEqual(['1']);
    expect((await reopened(signedIn))[0].content).toBe('newer words');
    // Now that it shows them, deleting them is the user’s decision.
    expect(b.store.getState().notes[0].content).toBe('newer words');
    await b.actions.removeNotes(['1']);
    expect(await reopened(signedIn)).toEqual([]);
  });

  it('undoes only what the action changed', async () => {
    const [a, b] = await tabsShowing(2);
    const previous = note();
    const trashed = (await b.actions.trashNoteById('1'))!;
    await a.actions.saveNote(note({ content: 'newer words', timestamp: Date.now() + 1 }));
    // B's screen picks the words up before the user presses Undo.
    b.store.getState().upsertLocalNote(note({ content: 'newer words', isTrashed: true }));
    await b.actions.saveNote(previous, { base: trashed });
    const stored = await reopened(signedIn);
    expect(stored[0]).toMatchObject({ content: 'newer words', isTrashed: false });
  });

  it('copies an editor draft typed against words the screen has since replaced', async () => {
    const [a, b] = await tabsShowing(2);
    await b.actions.saveNote(note({ content: 'theirs', timestamp: 2 }));
    a.store.getState().upsertLocalNote(note({ content: 'theirs', timestamp: 2 }));
    await a.actions.saveNote(note({ content: 'typed draft', timestamp: 3 }), { base: note() });
    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content).sort()).toEqual(['theirs', 'typed draft']);
  });

  it('notices a change that only the sealed body shows', async () => {
    const [a, b] = await tabsShowing(2);
    gate.holdFor(2);
    await Promise.all([
      a.actions.saveNote(note({ content: 'from A' })),
      b.actions.saveNote(note({ content: 'from B' })),
    ]);
    const stored = await reopened(signedIn);
    expect(stored.map((n) => n.content).sort()).toEqual(['from A', 'from B']);
  });
});

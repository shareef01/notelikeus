/**
 * The writers that are not a user action: cloud mirrors, pushes, imports and screen refreshes.
 * None may replace words it has not seen.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshNotesFromDisk } from '@/lib/local/crossTabNotes';
import {
  putLocalEdit,
  putLocalEdits,
  putNote,
  putNotes,
  readStoredNote,
} from '@/lib/local/notesLocalRepository';
import * as repository from '@/lib/local/notesLocalRepository';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { removeNotes, saveNote } from '@/lib/notes/noteActions';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import type { Note } from '@/types/note';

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

describe('background writers', () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetNotesDatabaseForTests();
    localStorage.clear();
    useAuthStore.setState({ user: { uid: 'u1' } as never, guestMode: false });
    useNotesStore.getState().reset();
    ownerId = resolveOwnerId()!;
  });

  /** Another tab's unsent words on disk; this tab shows a newer cloud version it never saw. */
  async function unsentElsewhere() {
    await putLocalEdit(ownerId, note({ content: 'unsent words', serverUpdatedAt: 1, timestamp: 2 }));
    useNotesStore.getState().upsertLocalNote(note({ content: 'cloud words', serverUpdatedAt: 5 }));
  }

  it('keeps another tab’s unsent words when this one pins a newer cloud copy', async () => {
    await unsentElsewhere();
    await saveNote(note({ content: 'cloud words', serverUpdatedAt: 5, isPinned: true, timestamp: 3 }));
    expect(await readStoredNote(ownerId, '1')).toMatchObject({ content: 'unsent words', isPinned: true });
  });

  it('does not delete another tab’s unsent words from a newer cloud copy', async () => {
    await unsentElsewhere();
    expect((await removeNotes(['1'])).failedIds).toEqual(['1']);
    expect((await readStoredNote(ownerId, '1'))?.content).toBe('unsent words');
  });

  it('does not let an older snapshot mirror replace a newer row', async () => {
    await putNote(ownerId, note({ content: 'acknowledged', serverUpdatedAt: 9 }));
    await putNotes(ownerId, [note({ content: 'fetched earlier', serverUpdatedAt: 4 })]);
    expect((await readStoredNote(ownerId, '1'))?.content).toBe('acknowledged');
  });

  it.each([
    ['guest import', (notes: Note[]) => putNotes(ownerId, notes, { onlyNew: true })],
    ['signed-in import', (notes: Note[]) => putLocalEdits(ownerId, notes, { onlyNew: true })],
  ])('writes nothing when a %s meets an id that is taken', async (_, write) => {
    await putNote(ownerId, note({ id: '2', localId: 2, content: 'another tab’s new note' }));
    await expect(write([note({ content: 'imported' }), note({ id: '2', localId: 2, content: 'imported' })]))
      .rejects.toThrow();
    expect((await readStoredNote(ownerId, '2'))?.content).toBe('another tab’s new note');
    expect(await readStoredNote(ownerId, '1')).toBeNull();
  });

  it('does not show a row over a write made while it was being read', async () => {
    useNotesStore.getState().upsertLocalNote(note());
    await putNote(ownerId, note({ content: 'from elsewhere', timestamp: 2 }));
    const read = repository.readStoredNote;
    const spy = vi.spyOn(repository, 'readStoredNote').mockImplementationOnce(async (owner, id) => {
      const row = await read(owner, id);
      await putNote(owner, note({ content: 'saved meanwhile', timestamp: 3 }));
      useNotesStore.getState().upsertLocalNote(note({ content: 'saved meanwhile', timestamp: 3 }));
      return row;
    });
    await refreshNotesFromDisk(ownerId, ['1']);
    spy.mockRestore();
    expect(useNotesStore.getState().notes[0].content).toBe('saved meanwhile');
  });

});

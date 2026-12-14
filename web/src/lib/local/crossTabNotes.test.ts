import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCrossTabNotesSync } from '@/lib/local/crossTabNotes';
import { deleteNote, putNote, readStoredNote } from '@/lib/local/notesLocalRepository';
import { decideEditorSave } from '@/lib/notes/editorConflict';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { saveNote } from '@/lib/notes/noteActions';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import type { Note } from '@/types/note';

function note(content: string): Note {
  return {
    id: '1',
    title: 't',
    content,
    color: 0,
    isPinned: false,
    isArchived: false,
    isTrashed: false,
    timestamp: 1,
    reminderTimestamp: null,
    labels: [],
    attachments: [],
    checklist: [],
  } as unknown as Note;
}

describe('notes changed in another tab', () => {
  let stop: () => void;
  let otherTab: BroadcastChannel;

  beforeEach(() => {
    useAuthStore.setState({ user: null, guestMode: true });
    useNotesStore.getState().reset();
    stop = startCrossTabNotesSync();
    otherTab = new BroadcastChannel('notelikeus-notes');
  });
  afterEach(() => {
    stop();
    otherTab.close();
  });

  it('replaces the stale copy, so the next local action keeps the other tab’s words', async () => {
    const ownerId = resolveOwnerId()!;
    useNotesStore.getState().upsertLocalNote(note('old'));
    await putNote(ownerId, note('written in another tab'));
    otherTab.postMessage({ ownerId, ids: ['1'] });

    await vi.waitFor(() =>
      expect(useNotesStore.getState().notes[0]?.content).toBe('written in another tab'),
    );
  });

  it('drops a note another tab deleted', async () => {
    const ownerId = resolveOwnerId()!;
    useNotesStore.getState().upsertLocalNote(note('old'));
    await putNote(ownerId, note('old'));
    await deleteNote(ownerId, '1');
    otherTab.postMessage({ ownerId, ids: ['1'] });

    await vi.waitFor(() => expect(useNotesStore.getState().notes).toHaveLength(0));
  });

  it('refreshes a large batch from one read of the library', async () => {
    const ownerId = resolveOwnerId()!;
    const ids = Array.from({ length: 60 }, (_, i) => String(i + 1));
    useNotesStore.getState().upsertLocalNote({ ...note('gone'), id: '999' });
    for (const id of ids) await putNote(ownerId, { ...note(`stored ${id}`), id });
    otherTab.postMessage({ ownerId, ids: [...ids, '999'] });

    await vi.waitFor(() => expect(useNotesStore.getState().notes).toHaveLength(60));
  });

  it('announces its own saves, by id only', async () => {
    const received = vi.fn();
    otherTab.onmessage = (event) => received(event.data);
    await deleteNote(resolveOwnerId()!, '1');
    await saveNote(note('mine'));

    await vi.waitFor(() =>
      expect(received).toHaveBeenCalledWith({ ownerId: resolveOwnerId(), ids: ['1'] }),
    );
  });

  it('keeps the other tab’s words when its announcement never arrived', async () => {
    const ownerId = resolveOwnerId()!;
    useNotesStore.getState().upsertLocalNote(note('old'));
    await putNote(ownerId, { ...note('written in another tab'), timestamp: 2 });

    // This tab still shows the old copy and pins it.
    await saveNote({ ...note('old'), isPinned: true, timestamp: 3 });

    const stored = await readStoredNote(ownerId, '1');
    expect(stored).toMatchObject({ content: 'written in another tab', isPinned: true });
    expect(useNotesStore.getState().notes[0]?.content).toBe('written in another tab');
  });

  it('forks an editor draft whose note another tab rewrote, with or without a server stamp', () => {
    const lastSaved = note('old');
    const stored = { ...note('theirs'), timestamp: 2 };
    expect(decideEditorSave({ draft: note('mine'), stored, lastSaved })).toBe('fork');
    // Their change left the words alone, or ours matches theirs: no copy.
    expect(decideEditorSave({ draft: note('mine'), stored: { ...lastSaved, timestamp: 2, isPinned: true }, lastSaved })).toBe('save');
    expect(decideEditorSave({ draft: note('theirs'), stored, lastSaved })).toBe('save');
  });
});

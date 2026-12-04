import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@/lib/notes/noteActions', () => ({ saveNote: vi.fn(), removeNote: vi.fn() }));
import { useNoteEditor } from '@/hooks/useNoteEditor';
import { useNotesStore } from '@/store/notesStore';
import { createEmptyNote } from '@/types/note';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * UX27-35: a route to a note that isn't in the store (a stale ?note= link, a reminder opened before
 * the notes load) showed a blank editor whose typing was never saved. The hook now says whether the
 * note is loading or missing, and the screen shows that instead of an editor.
 */
function probe(noteId: string | 'new') {
  let editor!: ReturnType<typeof useNoteEditor>;
  function Probe() { editor = useNoteEditor(noteId); return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { get: () => editor, root };
}

afterEach(() => {
  useNotesStore.getState().setNotes([]);
  useNotesStore.getState().setStatus('idle');
});

it('says "loading" until the notes load, then "ready" when the note arrives', () => {
  useNotesStore.getState().setNotes([]);
  useNotesStore.getState().setStatus('loading');
  const { get, root } = probe('42');
  try {
    expect(get().routeStatus).toBe('loading');
    act(() => {
      useNotesStore.getState().setNotes([createEmptyNote({ id: '42', localId: 42, title: 'Late' })]);
      useNotesStore.getState().setStatus('ready');
    });
    expect(get().routeStatus).toBe('ready');
    expect(get().state.title).toBe('Late');
  } finally { act(() => root.unmount()); }
});

it('says "missing" once the notes have loaded without it', () => {
  useNotesStore.getState().setNotes([createEmptyNote({ id: '1', localId: 1 })]);
  useNotesStore.getState().setStatus('ready');
  const { get, root } = probe('gone');
  try {
    expect(get().routeStatus).toBe('missing');
  } finally { act(() => root.unmount()); }
});

it('a new note and a loaded note are ready, and stay so if the open note is deleted elsewhere', () => {
  useNotesStore.getState().setNotes([createEmptyNote({ id: '7', localId: 7, title: 'Open' })]);
  useNotesStore.getState().setStatus('ready');
  const blank = probe('new');
  const open = probe('7');
  try {
    expect(blank.get().routeStatus).toBe('ready');
    expect(open.get().routeStatus).toBe('ready');
    act(() => useNotesStore.getState().setNotes([]));
    expect(open.get().routeStatus).toBe('ready');
  } finally {
    act(() => blank.root.unmount());
    act(() => open.root.unmount());
  }
});

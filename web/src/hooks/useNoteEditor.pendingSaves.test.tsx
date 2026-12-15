import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Note } from '@/types/note';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let finishSave: (() => void) | null = null;
let failSave: ((error: Error) => void) | null = null;
vi.mock('@/lib/notes/noteActions', () => ({
  saveNote: vi.fn(
    (_note: Note) =>
      new Promise<void>((resolve, reject) => {
        finishSave = resolve;
        failSave = reject;
      }),
  ),
  removeNote: vi.fn(),
}));

import { useNoteEditor } from '@/hooks/useNoteEditor';
import { hasPendingEditorSaves, whenEditorSavesSettled } from '@/lib/notes/pendingEditorSaves';
import { NotesDatabaseOutdatedError } from '@/lib/local/idb';
import { useNotesStore } from '@/store/notesStore';
import { createEmptyNote } from '@/types/note';

type Editor = ReturnType<typeof useNoteEditor>;

function mount(noteId: string): { current: () => Editor; unmount: () => void } {
  let latest: Editor | null = null;
  function Probe() {
    latest = useNoteEditor(noteId);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { current: () => latest as unknown as Editor, unmount: () => act(() => root.unmount()) };
}

// The service-worker update reloads the page once these settle (main.tsx). A reload while an edit
// is still waiting on its debounce or its write would drop it (N-08).
describe('pending editor saves', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    finishSave = null;
    useNotesStore.getState().reset();
    useNotesStore.getState().setNotes([
      createEmptyNote({ id: '1', localId: 1, title: 'Groceries', content: 'milk', timestamp: 900 }),
    ]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds from the first keystroke until the save has finished writing', async () => {
    const editor = mount('1');
    expect(hasPendingEditorSaves()).toBe(false);

    act(() => editor.current().setContent('milk, eggs'));
    expect(hasPendingEditorSaves()).toBe(true);
    let settled = false;
    void whenEditorSavesSettled().then(() => {
      settled = true;
    });

    // The debounce fires and the save starts, but has not finished writing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(finishSave).not.toBeNull();
    expect(hasPendingEditorSaves()).toBe(true);
    expect(settled).toBe(false);

    await act(async () => {
      finishSave?.();
      await vi.runAllTimersAsync();
    });
    expect(hasPendingEditorSaves()).toBe(false);
    expect(settled).toBe(true);
    editor.unmount();
  });

  it('stays pending after a failed save, so an update never reloads away the only copy', async () => {
    const editor = mount('1');
    act(() => editor.current().setContent('milk, eggs'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await act(async () => {
      failSave?.(new Error('quota exceeded'));
      await vi.runAllTimersAsync();
    });
    expect(hasPendingEditorSaves()).toBe(true);

    // A later save that works releases it.
    act(() => editor.current().setContent('milk, eggs, bread'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await act(async () => {
      finishSave?.();
      await vi.runAllTimersAsync();
    });
    expect(hasPendingEditorSaves()).toBe(false);
    editor.unmount();
  });

  it('settles when the editor closes with nothing left to save', () => {
    const editor = mount('1');
    editor.unmount();
    expect(hasPendingEditorSaves()).toBe(false);
  });

  it('keeps the edit and says why when a newer build has taken the database', async () => {
    const editor = mount('1');
    act(() => editor.current().setContent('milk, eggs'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    await act(async () => {
      failSave?.(new NotesDatabaseOutdatedError());
      await vi.runAllTimersAsync();
    });

    expect(editor.current().state.saveFailed).toBe(true);
    expect(editor.current().state.saveFailureReason).toContain('reload this page');
    expect(editor.current().state.content).toBe('milk, eggs');
    expect(hasPendingEditorSaves()).toBe(true);
    editor.unmount();
  });
});

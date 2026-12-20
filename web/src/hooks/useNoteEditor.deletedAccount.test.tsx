import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saveNote = vi.fn(async () => undefined);
vi.mock('@/lib/notes/noteActions', () => ({
  saveNote: (...args: unknown[]) => saveNote(...(args as [])),
  removeNote: vi.fn(),
}));

import { useNoteEditor } from '@/hooks/useNoteEditor';
import {
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { useAuthStore } from '@/store/authStore';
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

/**
 * F11: while a deleted account's local copy is being removed, closing the editor must not let its
 * unmount/pagehide flush write the draft back into the namespace being cleared.
 */
describe('editor saves while the deleted account cleanup is pending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDeletedAccountCleanupStateForTests();
    useNotesStore.getState().reset();
    useAuthStore.getState().reset();
    useAuthStore.getState().setUser({ uid: 'user-a', email: null, displayName: null });
    useNotesStore.getState().setNotes([
      createEmptyNote({ id: '1', localId: 1, title: 'Groceries', content: 'milk', timestamp: 900 }),
    ]);
  });

  afterEach(() => {
    resetDeletedAccountCleanupStateForTests();
  });

  it('refuses the flush and leaves the draft unwritten for a pending deleted account', async () => {
    const editor = mount('1');
    act(() => editor.current().setContent('milk, eggs'));
    markDeletedAccountCleanupPending('user-a');

    const result = await act(async () => editor.current().flushSave());

    expect(result).toMatchObject({ status: 'failed' });
    expect(saveNote).not.toHaveBeenCalled();
    editor.unmount();
    expect(saveNote).not.toHaveBeenCalled();
  });
});

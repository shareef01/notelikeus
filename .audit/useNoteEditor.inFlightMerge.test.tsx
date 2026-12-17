import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Note } from '@/types/note';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Holds one write between its read and its write, so typing can land while it is in flight. */
const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null, held: false }));
vi.mock('@/lib/local/notesSealing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/local/notesSealing')>();
  return {
    ...actual,
    sealNoteForStorage: async (ownerId: string, note: Note) => {
      const sealed = await actual.sealNoteForStorage(ownerId, note);
      if (gate.hold) {
        gate.held = true;
        await gate.hold;
      }
      return sealed;
    },
  };
});

import { useNoteEditor } from '@/hooks/useNoteEditor';
import { listNotes, writeNotesAtomically } from '@/lib/local/notesLocalRepository';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { whenEditorSavesSettled } from '@/lib/notes/pendingEditorSaves';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { createEmptyNote } from '@/types/note';

it("typing during a pin-only save keeps both the typing and another tab's words", async () => {
  useAuthStore.setState({ user: null, guestMode: true });
  const ownerId = resolveOwnerId()!;
  const opened = createEmptyNote({ id: '1', localId: 1, title: 'first words', timestamp: 900 });
  await writeNotesAtomically(ownerId, ['1'], () => opened);
  useNotesStore.getState().setNotes([opened]);

  let editor!: ReturnType<typeof useNoteEditor>;
  function Probe() {
    editor = useNoteEditor('1');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));

  // Another tab saves; this one never hears of it.
  await writeNotesAtomically(ownerId, ['1'], () => ({ ...opened, title: 'newer words', timestamp: 1000 }));

  let release!: () => void;
  gate.hold = new Promise<void>((resolve) => { release = resolve; });
  act(() => editor.togglePin());
  await act(() => vi.waitFor(() => expect(gate.held).toBe(true), { timeout: 5_000 }));
  act(() => editor.setTitle('typed meanwhile'));
  gate.hold = null;
  await act(async () => {
    release();
    await whenEditorSavesSettled();
  });

  const titles = (await listNotes(ownerId)).map((n) => n.title).join(' | ');
  expect(titles).toContain('newer words');
  expect(titles).toContain('typed meanwhile');
  act(() => root.unmount());
});

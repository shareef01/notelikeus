import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';

const { counts } = vi.hoisted(() => ({ counts: { parse: 0, serialize: 0 } }));

vi.mock('@/lib/text/richNoteDocument', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/text/richNoteDocument')>();
  return {
    ...actual,
    parseNoteDocument: (...args: Parameters<typeof actual.parseNoteDocument>) => {
      counts.parse += 1;
      return actual.parseNoteDocument(...args);
    },
    serializeNoteDocument: (...args: Parameters<typeof actual.serializeNoteDocument>) => {
      counts.serialize += 1;
      return actual.serializeNoteDocument(...args);
    },
  };
});

import { useRichNoteEditor } from '@/hooks/useRichNoteEditor';

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  counts.parse = 0;
  counts.serialize = 0;
});

const LONG_NOTE = Array.from({ length: 2_000 }, (_, i) => `Line ${i} of a long note.`).join('\n');

function mount(content: string) {
  const state: { editor: Editor | null; changes: string[]; rerender: () => void } = {
    editor: null,
    changes: [],
    rerender: () => {},
  };
  function Host({ tick }: { tick: number }) {
    // A new onChange every render, as EditorScreen passes.
    const { editor } = useRichNoteEditor(content, (text) => state.changes.push(`${tick}:${text.length}`));
    state.editor = editor;
    return null;
  }
  const container = document.createElement('div');
  let tick = 0;
  act(() => {
    root = createRoot(container);
    root.render(<Host tick={tick} />);
  });
  state.rerender = () => act(() => root!.render(<Host tick={++tick} />));
  return state;
}

describe('useRichNoteEditor per-keystroke work (docs/audits/PERFORMANCE.md)', () => {
  it('parses the note once, not on every render', () => {
    const host = mount(LONG_NOTE);
    const afterMount = counts.parse;
    expect(afterMount).toBeGreaterThan(0);
    for (let i = 0; i < 5; i += 1) host.rerender();
    expect(counts.parse).toBe(afterMount);
  });

  it('serializes the whole note once per edit, shared by the length limit and onUpdate', () => {
    const host = mount(LONG_NOTE);
    expect(host.editor).not.toBeNull();
    counts.serialize = 0;
    for (const ch of 'abc') {
      act(() => {
        host.editor!.chain().focus('end').insertContent(ch).run();
      });
    }
    expect(host.changes).toHaveLength(3);
    expect(counts.serialize).toBe(3);
  });
});

describe('useRichNoteEditor when a newer version arrives', () => {
  function mountWith(initial: string) {
    const state: { editor: Editor | null; show: (content: string) => void } = { editor: null, show: () => {} };
    function Host({ content }: { content: string }) {
      state.editor = useRichNoteEditor(content, () => {}).editor;
      return null;
    }
    act(() => {
      root = createRoot(document.createElement('div'));
      root.render(<Host content={initial} />);
    });
    state.show = (content) => act(() => root!.render(<Host content={content} />));
    return state;
  }

  it('keeps the caret where the user put it instead of throwing it to the top', () => {
    const host = mountWith('Packing list for the trip');
    const editor = host.editor!;
    document.body.appendChild(editor.view.dom);
    act(() => { editor.view.dom.focus(); editor.commands.setTextSelection(8); });
    expect(editor.isFocused).toBe(true);

    host.show('Packing list for the trip, with tickets');
    expect(editor.state.selection.head).toBe(8);

    // Clamped when the newer version is shorter.
    act(() => { editor.commands.setTextSelection(30); });
    host.show('Packing');
    expect(editor.state.selection.head).toBe(editor.state.doc.content.size - 1);
    editor.view.dom.remove();
  });
});

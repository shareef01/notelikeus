import { describe, expect, it } from 'vitest';
import { decideEditorSave } from '@/lib/notes/editorConflict';
import { createEmptyNote } from '@/types/note';

const loaded = createEmptyNote({ id: '1', localId: 1, title: 'first words', timestamp: 1 });
const elsewhere = { ...loaded, title: 'newer words', timestamp: 2 };

describe('a save from an editor another tab has overtaken', () => {
  it('copies words typed here', () => {
    const draft = { ...loaded, title: 'words typed here', timestamp: 3 };
    expect(decideEditorSave({ draft, stored: elsewhere, lastSaved: loaded })).toBe('fork');
  });

  it('does not copy old words when only the pin changed', () => {
    const draft = { ...loaded, isPinned: true, timestamp: 3 };
    expect(decideEditorSave({ draft, stored: elsewhere, lastSaved: loaded })).toBe('save');
  });
});

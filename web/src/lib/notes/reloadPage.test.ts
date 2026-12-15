import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markEditorSavePending, markEditorSaveSettled } from '@/lib/notes/pendingEditorSaves';
import { reloadPage } from '@/lib/notes/reloadPage';
import { useToastStore } from '@/store/toastStore';

describe('reloadPage', () => {
  beforeEach(() => useToastStore.setState({ toasts: [] } as never));

  it('reloads when no editor holds unsaved text', () => {
    const reload = vi.fn();
    reloadPage(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload over an unsaved editor draft, and says why', () => {
    const editor = {};
    markEditorSavePending(editor);
    const reload = vi.fn();
    try {
      reloadPage(reload);
    } finally {
      markEditorSaveSettled(editor);
    }
    expect(reload).not.toHaveBeenCalled();
    expect(JSON.stringify(useToastStore.getState())).toContain('not saved');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorScreen } from '@/screens/EditorScreen';
import { useUiStore } from '@/store/uiStore';
import * as noteEditorHook from '@/hooks/useNoteEditor';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/hooks/useCloudSync', () => ({
  useCloudSync: () => ({ userId: 'test-user', isGuest: false, online: true }),
}));
vi.mock('@/lib/attachments/pendingAttachmentStore', () => ({ isPendingAttachment: () => false }));

const OUTDATED = 'Notelikeus was updated in another tab. Copy any unsaved text, then reload this page.';

function editorWith(state: Record<string, unknown>) {
  const flushSave = vi.fn().mockResolvedValue({ status: 'saved' });
  const discardChanges = vi.fn();
  vi.spyOn(noteEditorHook, 'useNoteEditor').mockReturnValue({
    routeStatus: 'ready',
    state: {
      id: 'note-1', title: 'Shop', content: 'milk', checklist: [], attachments: [], labels: [], color: 0,
      isPinned: false, isArchived: false, isTrashed: false, reminderTimestamp: null,
      timestamp: 1700000000000, lastSavedAt: null, isSaving: false, saveFailed: true, ...state,
    },
    setTitle: vi.fn(), setContent: vi.fn(), applyContentFormatting: vi.fn(), setChecklist: vi.fn(),
    addChecklistItem: vi.fn(), updateChecklistItem: vi.fn(), removeChecklistItem: vi.fn(),
    convertChecklistToContent: vi.fn(), addAttachment: vi.fn(), removeAttachment: vi.fn(), setColor: vi.fn(),
    togglePinned: vi.fn(), setArchived: vi.fn(), trashNote: vi.fn(), setReminder: vi.fn(), addLabel: vi.fn(),
    removeLabel: vi.fn(), flushSave, discardChanges,
  } as never);
  return { flushSave, discardChanges };
}

describe('EditorScreen when a newer build has taken the database', () => {
  let root: Root;
  let container: HTMLDivElement;
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement | undefined;
  const render = () => act(() => root.render(createElement(EditorScreen, { route: { mode: 'edit', noteId: 'note-1' } })));

  beforeEach(() => {
    useUiStore.setState({ editorRoute: { mode: 'edit', noteId: 'note-1' } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('replaces Retry with Copy draft, Reload and Discard, keeps the text, and reloads nothing by itself', () => {
    const { flushSave } = editorWith({ saveFailureReason: OUTDATED });
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render();

    expect(button('Retry save')).toBeUndefined();
    expect(button('Copy draft')).toBeDefined();
    expect(button('Reload page')!.disabled).toBe(true);
    expect(button('Discard changes')).toBeDefined();
    expect(container.textContent).toContain('Your text is still here');
    expect(flushSave).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('Discard changes still discards', async () => {
    const { discardChanges } = editorWith({ saveFailureReason: OUTDATED });
    render();
    await act(async () => button('Discard changes')!.click());
    expect(discardChanges).toHaveBeenCalled();
  });

  it('typing after Copy draft makes the screen ask for a new copy', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
    editorWith({ saveFailureReason: OUTDATED });
    render();
    await act(async () => button('Copy draft')!.click());
    expect(button('Reload page')!.disabled).toBe(false);

    editorWith({ saveFailureReason: OUTDATED, content: 'milk, eggs' });
    render();
    expect(button('Reload page')!.disabled).toBe(true);
    expect(container.textContent).toContain('changed after it was copied');
  });

  it('an ordinary save failure keeps the old banner with Retry save', async () => {
    const { flushSave } = editorWith({});
    render();
    expect(container.textContent).toContain('Could not save this note. Your changes are still here.');
    expect(button('Copy draft')).toBeUndefined();
    expect(button('Reload page')).toBeUndefined();
    await act(async () => button('Retry save')!.click());
    expect(flushSave).toHaveBeenCalledTimes(1);
  });
});

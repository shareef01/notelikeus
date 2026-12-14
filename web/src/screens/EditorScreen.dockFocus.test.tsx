import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorScreen } from '@/screens/EditorScreen';
import { useUiStore } from '@/store/uiStore';
import * as noteEditorHook from '@/hooks/useNoteEditor';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/hooks/useCloudSync', () => ({
  useCloudSync: () => ({ userId: 'test-user', isGuest: false, online: true }),
}));
// A tablet-width screen, where the docked layout exists.
vi.mock('@/hooks/useMediaQuery', async (original) => ({
  ...(await original<typeof import('@/hooks/useMediaQuery')>()),
  useIsTabletUp: () => true,
}));

/**
 * UX27-36: the docked editor is not a dialog, so closing it dropped the focus to <body>. It now goes
 * to the card of the note that was open, or to the search field when the card isn't there.
 */
let frames: FrameRequestCallback[];

beforeEach(() => {
  vi.restoreAllMocks();
  frames = [];
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
  useUiStore.setState({ editorRoute: { mode: 'edit', noteId: 'n1' }, editorLayout: 'dock' });
    vi.spyOn(noteEditorHook, 'useNoteEditor').mockReturnValue({
      routeStatus: 'ready',
      state: {
        id: 'n1',
        title: '',
        content: '',
        checklist: [],
        attachments: [],
        labels: [],
        color: 0,
        isPinned: false,
        isArchived: false,
        isTrashed: false,
        reminderTimestamp: null,
        timestamp: 1700000000000,
        lastSavedAt: null,
        isSaving: false,
        saveFailed: false,
      },
      setTitle: vi.fn(),
      setContent: vi.fn(),
      setContentSmart: vi.fn(),
      applyContentFormatting: vi.fn(),
      setChecklist: vi.fn(),
      addChecklistItem: vi.fn(),
      updateChecklistItem: vi.fn(),
      removeChecklistItem: vi.fn(),
      convertContentToChecklist: vi.fn(),
      convertChecklistToContent: vi.fn(),
      addAttachment: vi.fn(),
      removeAttachment: vi.fn(),
      setColor: vi.fn(),
      togglePinned: vi.fn(),
      togglePin: vi.fn(),
      setArchived: vi.fn(),
      toggleArchive: vi.fn(),
      trashNote: vi.fn(),
      setReminder: vi.fn(),
      setReminderTimestamp: vi.fn(),
      clearReminder: vi.fn(),
      createLabel: vi.fn(),
      toggleLabel: vi.fn(),
      allLabels: [],
      flushSave: vi.fn().mockResolvedValue({ status: 'saved' }),
      discardChanges: vi.fn(),
    } as never);
});

afterEach(() => {
  document.body.innerHTML = '';
});

function page(withCard: boolean) {
  document.body.innerHTML = `<input type="search" aria-label="Search">${
    withCard ? '<button data-note-open="n1">Card</button><button data-note-open="n2">Other</button>' : ''
  }`;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(createElement(EditorScreen, { route: { mode: 'edit', noteId: 'n1' } })));
  container.querySelector<HTMLElement>('[aria-label="Back"]')!.focus();
  return () => {
    act(() => root.unmount());
    act(() => { for (const frame of frames.splice(0)) frame(0); });
  };
}

it('closing the docked editor focuses the card of the note that was open', () => {
  const close = page(true);
  close();
  expect(document.activeElement?.getAttribute('data-note-open')).toBe('n1');
});

it('falls back to the search field when the card is not on screen', () => {
  const close = page(false);
  close();
  expect(document.activeElement?.getAttribute('type')).toBe('search');
});

it('leaves the focus alone when the user already moved it elsewhere', () => {
  const close = page(true);
  document.querySelector<HTMLElement>('[data-note-open="n2"]')!.focus();
  close();
  expect(document.activeElement?.getAttribute('data-note-open')).toBe('n2');
});

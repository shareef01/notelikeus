import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorBottomBar } from '@/components/editor/EditorBottomBar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface RenderOptions {
  timestamp?: number;
  isSaving?: boolean;
  saveFailed?: boolean;
  isSavedLocally?: boolean;
  isSignedIn?: boolean;
  isOnline?: boolean;
  isPending?: boolean;
  isFlushing?: boolean;
  flushFailed?: boolean;
  reminderTimestamp?: number | null;
  onRetrySave?: () => void;
  onMoreClick?: () => void;
}

function render(options: RenderOptions = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onMoreClick = options.onMoreClick ?? vi.fn();
  act(() => {
    root.render(
      createElement(EditorBottomBar, {
        timestamp: options.timestamp ?? 1_700_000_000_000,
        isSaving: options.isSaving ?? false,
        saveFailed: options.saveFailed ?? false,
        isSavedLocally: options.isSavedLocally ?? true,
        isSignedIn: options.isSignedIn ?? false,
        isOnline: options.isOnline ?? true,
        isPending: options.isPending ?? false,
        isFlushing: options.isFlushing ?? false,
        flushFailed: options.flushFailed ?? false,
        reminderTimestamp: options.reminderTimestamp ?? null,
        onRetrySave: options.onRetrySave,
        onMoreClick,
        contentColor: '#ffffff',
      }),
    );
  });
  return {
    container,
    onMoreClick,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('EditorBottomBar', () => {
  it('shows saving when a write is in flight', () => {
    const { container, cleanup } = render({ isSaving: true });
    expect(container.textContent).toContain('Saving…');
    cleanup();
  });

  it('shows couldn’t save with a retry action when save fails', () => {
    const onRetry = vi.fn();
    const { container, cleanup } = render({ saveFailed: true, onRetrySave: onRetry });
    expect(container.textContent).toContain('Couldn’t save');
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry'),
    );
    expect(retryBtn).toBeDefined();
    act(() => {
      retryBtn?.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('shows saved on this device with the edited time for a guest', () => {
    const { container, cleanup } = render({ isSignedIn: false });
    expect(container.textContent).toContain('Saved on this device •');
    cleanup();
  });

  it('shows synced once the cloud has confirmed the note', () => {
    const { container, cleanup } = render({ isSignedIn: true, isOnline: true });
    expect(container.textContent).toContain('Synced •');
    cleanup();
  });

  it('does not claim synced for an edit the cloud has not confirmed, however online', () => {
    const { container, cleanup } = render({ isSignedIn: true, isOnline: true, isPending: true });
    expect(container.textContent).toContain('Waiting to sync');
    expect(container.textContent).not.toContain('Synced');
    cleanup();
  });

  it('shows syncing while the queue is being pushed', () => {
    const { container, cleanup } = render({ isSignedIn: true, isPending: true, isFlushing: true });
    expect(container.textContent).toContain('Syncing…');
    cleanup();
  });

  it('says the edit is kept here when the last push failed', () => {
    const { container, cleanup } = render({ isSignedIn: true, isPending: true, flushFailed: true });
    expect(container.textContent).toContain('Couldn’t sync — saved on this device');
    cleanup();
  });

  it('says offline only when there is something waiting to go up', () => {
    const waiting = render({ isSignedIn: true, isOnline: false, isPending: true });
    expect(waiting.container.textContent).toContain('Offline — changes saved here');
    waiting.cleanup();
    const settled = render({ isSignedIn: true, isOnline: false });
    expect(settled.container.textContent).toContain('Synced •');
    settled.cleanup();
  });

  // UX27-42: the live region spoke "Saving…" then "Synced" after every pause in typing. It now
  // speaks only what needs the user, while the label on screen shows every state.
  it('announces failures and offline politely, and stays quiet for routine saves', () => {
    const announced = (options: RenderOptions) => {
      const { container, cleanup } = render(options);
      const region = container.querySelector('[role="status"][aria-live="polite"]');
      const text = region?.textContent ?? null;
      const shown = container.querySelector('[data-testid="editor-save-status"]')?.textContent ?? '';
      cleanup();
      return { text, shown };
    };
    expect(announced({ isSaving: true })).toEqual({ text: '', shown: expect.stringContaining('Saving…') });
    expect(announced({ isSignedIn: true }).text).toBe('');
    expect(announced({ saveFailed: true }).text).toBe('Couldn’t save');
    expect(announced({ isSignedIn: true, isOnline: false, isPending: true }).text).toBe('Offline — changes saved here');
    expect(announced({ isSignedIn: true, isPending: true, flushFailed: true }).text).toBe(
      'Couldn’t sync — saved on this device',
    );
  });

  it('formats reminder date and time when reminder is set', () => {
    const { container, cleanup } = render({
      reminderTimestamp: 1_700_000_000_000 + 86_400_000,
    });
    expect(container.textContent).toContain('Reminder');
    cleanup();
  });

  it('triggers onMoreClick when clicking more options button', () => {
    const { container, onMoreClick, cleanup } = render();
    const moreBtn = container.querySelector('button[aria-label="More options"]');
    expect(moreBtn).toBeDefined();
    act(() => {
      (moreBtn as HTMLButtonElement)?.click();
    });
    expect(onMoreClick).toHaveBeenCalledTimes(1);
    cleanup();
  });

  // F3: Truthful local save indicator tests
  it('shows "Not saved yet" for unauthenticated guest when isSavedLocally is false', () => {
    const { container, cleanup } = render({
      isSavedLocally: false,
      isSignedIn: false,
      isSaving: false,
      saveFailed: false,
    });
    expect(container.textContent).toContain('Not saved yet');
    expect(container.textContent).not.toContain('Saved on this device');
    cleanup();
  });

  it('shows "Not saved yet" for authenticated online user when isSavedLocally is false', () => {
    const { container, cleanup } = render({
      isSavedLocally: false,
      isSignedIn: true,
      isOnline: true,
      isSaving: false,
      saveFailed: false,
    });
    expect(container.textContent).toContain('Not saved yet');
    expect(container.textContent).not.toContain('Saved on this device');
    expect(container.textContent).not.toContain('Synced');
    cleanup();
  });

  it('prioritizes saveFailed over isSavedLocally false', () => {
    const { container, cleanup } = render({
      saveFailed: true,
      isSavedLocally: false,
      isSaving: false,
    });
    expect(container.textContent).toContain('Couldn’t save');
    cleanup();
  });

  it('prioritizes isSaving over isSavedLocally false', () => {
    const { container, cleanup } = render({
      isSaving: true,
      isSavedLocally: false,
      saveFailed: false,
    });
    expect(container.textContent).toContain('Saving…');
    cleanup();
  });

  it('says which day an older edit was, and only the time for today', () => {
    const today = render({ timestamp: Date.now() });
    const timeOnly = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date());
    expect(today.container.textContent).toContain(`• ${timeOnly}`);
    today.cleanup();

    const old = render({ timestamp: new Date(2023, 10, 14, 15, 4).getTime() });
    expect(old.container.textContent).toContain('2023');
    expect(old.container.textContent).toMatch(/Nov/);
    old.cleanup();
  });
});

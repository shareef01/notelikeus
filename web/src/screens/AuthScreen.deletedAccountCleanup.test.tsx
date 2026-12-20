import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/hooks/useAuth', () => ({
  ensureSupabaseAuthStarted: vi.fn(async () => {}),
  useAuthListener: () => ({ user: null, userId: null, isReady: true, isGuest: false }),
}));

import { AuthScreen } from '@/screens/AuthScreen';
import { DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE } from '@/lib/notes/deletedAccountCleanup';

interface CleanupProps {
  pending: boolean;
  busy: boolean;
  failed: boolean;
  onRetry: () => void;
}

const NOTICE = '[data-testid="deleted-account-cleanup-notice"]';

describe('AuthScreen deleted-account cleanup notice (QA3-03 / G-P3-03)', () => {
  let container: HTMLDivElement;
  let root: Root;

  function render(cleanup?: CleanupProps) {
    act(() => {
      root.render(
        createElement(AuthScreen, {
          mode: 'signin',
          mandatory: true,
          deletedAccountCleanup: cleanup,
        }),
      );
    });
  }

  function retryButton(): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll('button')).find((candidate) =>
      (candidate.textContent?.trim() ?? '').startsWith('Retry'),
    );
    if (!(button instanceof HTMLButtonElement)) throw new Error('No Retry button');
    return button;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('adds no notice when no cleanup is pending', () => {
    render();

    expect(container.querySelector(NOTICE)).toBeNull();
  });

  it('shows the pending status and Retry while the cleanup is running, inside the gate dialog', () => {
    const onRetry = vi.fn();
    render({ pending: true, busy: true, failed: false, onRetry });

    const notice = container.querySelector(`[role="dialog"] ${NOTICE}`);
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain(
      'Removing a deleted account’s saved copy from this browser…',
    );
    const retry = retryButton();
    expect(retry.disabled).toBe(true);
    expect(retry.textContent?.trim()).toBe('Retrying…');
  });

  it('offers an enabled Retry as soon as a durable pending cleanup is shown', async () => {
    const onRetry = vi.fn();
    render({ pending: true, busy: false, failed: false, onRetry });

    const notice = container.querySelector(NOTICE);
    expect(notice?.getAttribute('role')).toBe('status');
    const retry = retryButton();
    expect(retry.disabled).toBe(false);
    expect(retry.textContent?.trim()).toBe('Retry');

    await act(async () => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders a failed cleanup inline as a persistent alert with a working Retry', async () => {
    const onRetry = vi.fn();
    render({ pending: true, busy: false, failed: true, onRetry });

    const notice = container.querySelector(`[role="dialog"] ${NOTICE}`);
    expect(notice?.getAttribute('role')).toBe('alert');
    expect(notice?.textContent).toContain(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    // The copy promises a Retry action; the control that makes it true is right there.
    expect(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE).toContain('Retry to finish removing it.');
    const retry = retryButton();
    expect(retry.disabled).toBe(false);

    await act(async () => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows no notice once the pending marker is gone', () => {
    const onRetry = vi.fn();
    render({ pending: false, busy: false, failed: true, onRetry });

    expect(container.querySelector(NOTICE)).toBeNull();
  });
});

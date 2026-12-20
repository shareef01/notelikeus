import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useAuth', () => ({
  useAuthSync: () => {},
  ensureSupabaseAuthStarted: vi.fn(async () => {}),
  useAuthListener: () => {
    const currentUser = useAuthStore((state) => state.user);
    const isReady = useAuthStore((state) => state.isReady);
    const isGuest = useAuthStore((state) => state.guestMode);
    return { user: currentUser, userId: currentUser?.uid ?? null, isReady, isGuest };
  },
}));
vi.mock('@/hooks/useNotesSync', () => ({ useNotesSync: () => {} }));
vi.mock('@/hooks/useGuestLocalNotesBootstrap', () => ({ useGuestLocalNotesBootstrap: () => {} }));
vi.mock('@/lib/local/crossTabNotes', () => ({ startCrossTabNotesSync: () => () => {} }));
vi.mock('@/screens/MainScreen', () => ({ MainScreen: () => null }));

import App from '@/App';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  isDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import {
  delayNextOwnerClearForTests,
  failNextOwnerClearForTests,
  listNotes,
  putNote,
} from '@/lib/local/notesLocalRepository';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useToastStore } from '@/store/toastStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote, type Note } from '@/types/note';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUCCESS_NOTICE = 'This account was deleted. Its notes were removed from this browser.';
const NOTICE = '[data-testid="deleted-account-cleanup-notice"]';

function note(id: string, title = `Note ${id}`): Note {
  return createEmptyNote({ id, localId: Number(id), title, timestamp: 1 });
}
function user(uid: string): AuthUser {
  return { uid, email: null, displayName: null };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function renderApp(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(React.createElement(App));
  });
}

async function waitFor(assertion: () => void | Promise<void>, timeout = 5_000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (Date.now() - startedAt > timeout) throw error;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
}

function gateDialog(): Element | null {
  return document.querySelector('[role="dialog"][aria-label="Welcome to Notelikeus"]');
}

function buttonNamed(name: string): HTMLButtonElement | null {
  return (
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === name,
    ) ?? null
  );
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

function recordToasts(): { texts: string[]; stop: () => void } {
  const texts: string[] = [];
  const stop = useToastStore.subscribe((state, previous) => {
    if (state.message && state.message.id !== previous.message?.id) texts.push(state.message.text);
  });
  return { texts, stop };
}

/**
 * QA3-03 / G-P3-03: the sign-in gate is where a reload after an interrupted deleted-account
 * cleanup lands. The outcome must be visible there (ToastHost was only mounted in MainScreen) and
 * the "Retry to finish removing it" copy must have a working Retry control; an active deleted
 * account must not get a duplicate success toast.
 */
describe('App sign-in gate with a deleted-account cleanup', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    stopNotesRealtimeSync();
    resetDeletedAccountCleanupStateForTests();
    await resetNotesDatabaseForTests();
    localStorage.clear();
    useAuthStore.getState().reset();
    useNotesStore.getState().reset();
    useTombstoneStore.getState().reset();
    useToastStore.getState().dismiss();
  });

  afterEach(async () => {
    const currentRoot = root;
    root = null;
    if (currentRoot) await act(async () => currentRoot.unmount());
    container?.remove();
    container = null;
    stopNotesRealtimeSync();
    resetDeletedAccountCleanupStateForTests();
    await resetNotesDatabaseForTests();
    useToastStore.getState().dismiss();
  });

  it('shows the pending cleanup status on the gate while the startup resume is running', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    delayNextOwnerClearForTests(120);
    useAuthStore.getState().setReady(true);

    await renderApp();

    await waitFor(() => {
      expect(gateDialog()).not.toBeNull();
      const notice = document.querySelector(NOTICE);
      expect(notice?.getAttribute('role')).toBe('status');
      expect(notice?.textContent).toContain(
        'Removing a deleted account’s saved copy from this browser…',
      );
      // A durable pending cleanup always has a Retry control on the gate; it is disabled only
      // while a pass is already running.
      expect(buttonNamed('Retry') ?? buttonNamed('Retrying…')).not.toBeNull();
    });

    await waitFor(async () => {
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(await listNotes(A)).toEqual([]);
    });
    await waitFor(() => {
      expect(document.querySelector(NOTICE)).toBeNull();
      expect(document.body.textContent).toContain(SUCCESS_NOTICE);
    });
  });

  it('shows the resumed cleanup success notice on the gate exactly once, via ToastHost', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setReady(true);
    const toasts = recordToasts();

    await renderApp();

    await waitFor(async () => {
      expect(gateDialog()).not.toBeNull();
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(await listNotes(A)).toEqual([]);
    });
    await waitFor(() => expect(document.body.textContent).toContain(SUCCESS_NOTICE));

    // The success notice is visible on the gate (ToastHost mounted there), not only in the store.
    const politeRegion = document.querySelector('[role="status"][aria-live="polite"]');
    expect(politeRegion?.textContent).toContain(SUCCESS_NOTICE);
    expect(toasts.texts.filter((text) => text === SUCCESS_NOTICE)).toHaveLength(1);
    expect(document.querySelector(NOTICE)).toBeNull();
    expect(buttonNamed('Retry')).toBeNull();
    expect(document.body.textContent).not.toContain(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    toasts.stop();
  });

  it('keeps a failed gate cleanup recoverable inline, then Retry completes it and clears the marker', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));
    useAuthStore.getState().setReady(true);
    const toasts = recordToasts();

    await renderApp();

    await waitFor(() => {
      const element = document.querySelector(NOTICE);
      expect(element?.getAttribute('role')).toBe('alert');
    });
    const notice = document.querySelector(NOTICE);
    expect(gateDialog()).not.toBeNull();
    expect(notice?.textContent).toContain(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    const retry = buttonNamed('Retry');
    expect(retry).not.toBeNull();
    expect(retry?.disabled).toBe(false);

    // Failure is shown once inline; there is no duplicate failure toast and nothing was lost.
    expect(toasts.texts).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);
    expect(useAuthStore.getState().user).toBeNull();

    await click(retry!);

    await waitFor(async () => {
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(await listNotes(A)).toEqual([]);
      expect(document.querySelector(NOTICE)).toBeNull();
      expect(document.body.textContent).toContain(SUCCESS_NOTICE);
    });
    expect(toasts.texts).toEqual([SUCCESS_NOTICE]);
    expect(gateDialog()).not.toBeNull();
    toasts.stop();
  });

  it('leaves account B’s rows, session and screen untouched when a pending A cleanup runs', async () => {
    const noteB = note('2', 'B own note');
    await putNote(A, note('1', 'A secret'));
    await putNote(B, noteB);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);
    useNotesStore.getState().setNotes([noteB]);
    const toasts = recordToasts();

    await renderApp();

    await waitFor(async () => {
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(await listNotes(A)).toEqual([]);
    });
    // B is still signed in on the main screen: no gate, no notice, no A notice/banner.
    await waitFor(() => expect(useAuthStore.getState().user?.uid).toBe(B));
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(gateDialog()).toBeNull();
    expect(document.querySelector(NOTICE)).toBeNull();
    expect(document.body.textContent).not.toContain('This account was deleted');
    expect(toasts.texts).toEqual([]);
    toasts.stop();
  });
});

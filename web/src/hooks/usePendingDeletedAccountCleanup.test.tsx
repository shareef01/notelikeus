import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  usePendingDeletedAccountCleanup,
  type PendingDeletedAccountCleanupState,
} from '@/hooks/usePendingDeletedAccountCleanup';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  isDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import {
  failNextOwnerClearForTests,
  listNotes,
  putNote,
} from '@/lib/local/notesLocalRepository';
import { setSupabaseClientForTests } from '@/lib/supabase/client';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useToastStore } from '@/store/toastStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote, type Note } from '@/types/note';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUCCESS_NOTICE = 'This account was deleted. Its notes were removed from this browser.';

function note(id: string, title = `Note ${id}`): Note {
  return createEmptyNote({ id, localId: Number(id), title, timestamp: 1 });
}
function user(uid: string): AuthUser {
  return { uid, email: null, displayName: null };
}

const signOut = vi.fn(async () => {
  useAuthStore.getState().setUser(null);
  return { error: null };
});
const getSession = vi.fn(async () => ({
  data: {
    session: useAuthStore.getState().user ? { user: { id: useAuthStore.getState().user!.uid } } : null,
  },
  error: null,
}));

let root: Root | null = null;
let latest: PendingDeletedAccountCleanupState | null = null;
async function render(): Promise<void> {
  function TestComponent() {
    latest = usePendingDeletedAccountCleanup();
    return null;
  }
  await act(async () => {
    root = createRoot(document.createElement('div'));
    root.render(React.createElement(TestComponent));
  });
}

/** Polls with `act` between attempts so the hook's own state updates flush inside a React batch. */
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

/** Records every distinct toast shown, so a duplicate success notice is countable. */
function recordToasts(): { texts: string[]; stop: () => void } {
  const texts: string[] = [];
  const stop = useToastStore.subscribe((state, previous) => {
    if (state.message && state.message.id !== previous.message?.id) texts.push(state.message.text);
  });
  return { texts, stop };
}

/**
 * F11 startup sweep (QA lane C): a reload after a failed cleanup can land on the sign-in gate
 * because the deleted account's session is revoked, or in another account B. The pending marker
 * must still be consumed, owner-scoped, with no effect on B's rows, session or notice.
 */
describe('usePendingDeletedAccountCleanup', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    latest = null;
    stopNotesRealtimeSync();
    resetDeletedAccountCleanupStateForTests();
    await resetNotesDatabaseForTests();
    localStorage.clear();
    useAuthStore.getState().reset();
    useNotesStore.getState().reset();
    useTombstoneStore.getState().reset();
    useToastStore.getState().dismiss();
    setSupabaseClientForTests({ auth: { signOut, getSession } } as never);
    signOut.mockImplementation(async () => {
      useAuthStore.getState().setUser(null);
      return { error: null };
    });
    getSession.mockImplementation(async () => ({
      data: {
        session: useAuthStore.getState().user ? { user: { id: useAuthStore.getState().user!.uid } } : null,
      },
      error: null,
    }));
  });

  afterEach(async () => {
    const current = root;
    root = null;
    if (current) await act(async () => current.unmount());
    stopNotesRealtimeSync();
    resetDeletedAccountCleanupStateForTests();
    setSupabaseClientForTests(null);
    await resetNotesDatabaseForTests();
  });

  it('finishes a pending cleanup on the sign-in gate (signed out) and says so', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setReady(true);
    const toasts = recordToasts();

    await render();

    await waitFor(async () => {
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(latest).toMatchObject({ pending: false, busy: false, failed: false });
    });
    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(toasts.texts).toEqual([SUCCESS_NOTICE]);
    toasts.stop();
  });

  it('cleans a pending deleted account while B is active without touching B', async () => {
    const noteB = note('2', 'B own note');
    await putNote(A, note('1', 'A secret'));
    await putNote(B, noteB);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);
    useNotesStore.getState().setNotes([noteB]);
    const toasts = recordToasts();

    await render();

    await waitFor(async () => {
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
      expect(latest).toMatchObject({ pending: false, busy: false, failed: false });
    });
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
    expect(toasts.texts).toEqual([]);
    toasts.stop();
  });

  it('finishes the cleanup for an active deleted account and ends its session, with one success notice', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(A));
    useAuthStore.getState().setReady(true);
    useNotesStore.getState().setNotes([note('1', 'A secret')]);
    const toasts = recordToasts();

    await render();

    await waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().error).toBeNull();
    // G-P3-03: the active cleanup used to toast from both runEndSessionOfDeletedAccount and
    // retryPendingDeletedAccountCleanups.
    expect(toasts.texts).toEqual([SUCCESS_NOTICE]);
    toasts.stop();
  });

  it('stays recoverable on a failed gate sweep and completes when Retry runs again', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setReady(true);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));
    const toasts = recordToasts();

    await render();

    await waitFor(() => {
      expect(latest).toMatchObject({ pending: true, busy: false, failed: true });
      expect(useToastStore.getState().message).toBeNull();
    });
    // The gate renders the failure inline (and its Retry), so the hook does not also toast it.
    expect(toasts.texts).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);
    expect(useAuthStore.getState().user).toBeNull();
    expect(signOut).not.toHaveBeenCalled();

    await act(async () => {
      await latest?.retry();
    });

    await waitFor(async () => {
      expect(latest).toMatchObject({ pending: false, busy: false, failed: false });
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
    });
    expect(toasts.texts).toEqual([SUCCESS_NOTICE]);
    expect(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE).toContain('Retry to finish removing it.');
    toasts.stop();
  });

  it('does nothing when no deleted-account cleanup is pending', async () => {
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);
    await render();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
    expect(latest).toMatchObject({ pending: false, busy: false, failed: false });
  });
});

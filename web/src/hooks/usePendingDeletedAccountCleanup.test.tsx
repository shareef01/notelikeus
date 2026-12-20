import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePendingDeletedAccountCleanup } from '@/hooks/usePendingDeletedAccountCleanup';
import {
  isDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { listNotes, putNote } from '@/lib/local/notesLocalRepository';
import { setSupabaseClientForTests } from '@/lib/supabase/client';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useToastStore } from '@/store/toastStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote, type Note } from '@/types/note';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
async function render(): Promise<void> {
  function TestComponent() {
    usePendingDeletedAccountCleanup();
    return null;
  }
  await act(async () => {
    root = createRoot(document.createElement('div'));
    root.render(React.createElement(TestComponent));
  });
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

    await render();

    await vi.waitFor(async () => {
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
    });
    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useToastStore.getState().message?.text).toBe(
      'This account was deleted. Its notes were removed from this browser.',
    );
  });

  it('cleans a pending deleted account while B is active without touching B', async () => {
    const noteB = note('2', 'B own note');
    await putNote(A, note('1', 'A secret'));
    await putNote(B, noteB);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);
    useNotesStore.getState().setNotes([noteB]);

    await render();

    await vi.waitFor(async () => {
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
    });
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
  });

  it('finishes the cleanup for an active deleted account and ends its session', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(A));
    useAuthStore.getState().setReady(true);
    useNotesStore.getState().setNotes([note('1', 'A secret')]);

    await render();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().error).toBeNull();
  });

  it('does nothing when no deleted-account cleanup is pending', async () => {
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);
    await render();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
  });
});

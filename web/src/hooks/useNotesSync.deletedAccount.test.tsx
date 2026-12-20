import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { localMocks, remoteMocks } = vi.hoisted(() => ({
  localMocks: {
    hydrateIndexedDbFromRemote: vi.fn(),
    loadLocalNotesIntoStore: vi.fn(),
  },
  remoteMocks: {
    subscribeToNotes: vi.fn(),
    fetchAllNotes: vi.fn(),
    syncNotesWithCloud: vi.fn(),
    upsertNote: vi.fn(),
    deleteNote: vi.fn(),
    pushPendingEdits: vi.fn(),
    uploadAllNotes: vi.fn(),
  },
}));

vi.mock('@/lib/local/hydrateFromRemote', () => localMocks);
vi.mock('@/lib/notes/legacyLocalMigration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/notes/legacyLocalMigration')>();
  return { ...actual, migrateLegacyLocalNotes: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('@/lib/local/guestAdoptionOffer', () => ({
  getGuestAdoptionOffer: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/remote/remoteNotesDataSourceRegistry', () => ({
  getRemoteNotesDataSource: () => remoteMocks,
}));

import { useNotesSync } from '@/hooks/useNotesSync';
import { retryNotesLoad } from '@/lib/notes/retryNotesLoad';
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
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote, type Note } from '@/types/note';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NL003 = {
  code: 'NL003',
  message: 'account_deleted: this Notelikeus account was deleted.',
};

function note(id: string, title = `Note ${id}`): Note {
  return createEmptyNote({ id, localId: Number(id), title, timestamp: 1 });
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

function user(uid: string): AuthUser {
  return { uid, email: null, displayName: null };
}

let root: Root | null = null;

async function render(): Promise<void> {
  function TestComponent() {
    useNotesSync(true);
    return null;
  }
  await act(async () => {
    root = createRoot(document.createElement('div'));
    root.render(React.createElement(TestComponent));
  });
}

/**
 * F11 first hydration: the reload path where `hydrateIndexedDbFromRemote` itself answers NL003.
 * Unlike the realtime-baseline lane, the session is already the active one, and a failed local
 * clear previously returned out of the bootstrap catch without ever leaving `loading`.
 */
describe('useNotesSync first hydration with a deleted account', () => {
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
    localMocks.hydrateIndexedDbFromRemote.mockResolvedValue(undefined);
    localMocks.loadLocalNotesIntoStore.mockResolvedValue([]);
    remoteMocks.subscribeToNotes.mockImplementation(() => () => {});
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

  it('ends the deleted account’s session on first-hydration NL003 and leaves no raw error', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    localMocks.hydrateIndexedDbFromRemote.mockRejectedValue(NL003);
    useAuthStore.getState().setUser(user(A));
    useAuthStore.getState().setReady(true);

    await render();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await listNotes(A)).toEqual([]);
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().status).not.toBe('loading');
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(localMocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
    expect(JSON.stringify(useNotesStore.getState())).not.toContain('account_deleted');
  });

  it('shows a recoverable blocking error when the first-hydration cleanup fails; Retry completes it', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    localMocks.hydrateIndexedDbFromRemote.mockRejectedValue(NL003);
    useAuthStore.getState().setUser(user(A));
    useAuthStore.getState().setReady(true);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));

    await render();

    await vi.waitFor(() => expect(useNotesStore.getState().status).toBe('error'));
    expect(useNotesStore.getState().error).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(useNotesStore.getState().error).not.toContain('account_deleted');
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useAuthStore.getState().user?.uid).toBe(A);
    expect(signOut).not.toHaveBeenCalled();
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);
    expect(localMocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();

    // The Retry button calls retryNotesLoad: it finishes the pending removal.
    await retryNotesLoad();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().status).not.toBe('loading');
    expect(useNotesStore.getState().notes).toEqual([]);
  });

  it('fails closed on reload when a previous cleanup is still pending', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(A));
    useAuthStore.getState().setReady(true);

    await render();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    // The deleted account's notes were never hydrated or loaded back onto the screen.
    expect(localMocks.hydrateIndexedDbFromRemote).not.toHaveBeenCalled();
    expect(localMocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await listNotes(A)).toEqual([]);
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
  });
});

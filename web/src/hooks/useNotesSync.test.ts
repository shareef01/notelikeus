import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mocks } = vi.hoisted(() => ({
  mocks: {
    hydrateIndexedDbFromRemote: vi.fn(),
    loadLocalNotesIntoStore: vi.fn(),
    clearLocalUserDataForAccountSwitch: vi.fn(),
    endSessionOfDeletedAccount: vi.fn(),
  },
}));

vi.mock('@/lib/local/hydrateFromRemote', () => ({
  hydrateIndexedDbFromRemote: mocks.hydrateIndexedDbFromRemote,
  loadLocalNotesIntoStore: mocks.loadLocalNotesIntoStore,
}));
vi.mock('@/lib/bootstrap', () => ({
  clearLocalUserDataForAccountSwitch: mocks.clearLocalUserDataForAccountSwitch,
  clearLocalUserData: vi.fn(),
  clearPendingDeletions: vi.fn(),
}));
vi.mock('@/lib/local/adoptGuestNotes', () => ({ adoptGuestNotesIntoAccount: vi.fn() }));
vi.mock('@/lib/local/guestAdoptionOffer', () => ({ getGuestAdoptionOffer: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/notes/legacyLocalMigration', () => ({ migrateLegacyLocalNotes: vi.fn() }));
vi.mock('@/lib/notes/notesSyncService', () => ({
  startNotesRealtimeSync: vi.fn(),
  stopNotesRealtimeSync: vi.fn(),
  endSessionOfDeletedAccount: mocks.endSessionOfDeletedAccount,
}));

import { useNotesSync } from '@/hooks/useNotesSync';
import { saveLastMergedUserId } from '@/lib/notes/lastMergedUser';
import { stashPendingDeletions } from '@/lib/notes/pendingDeletionStash';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { AuthUser } from '@/lib/auth/authUser';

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
 * AUDIT-004: deletions set aside when another account took over have to be back in force before
 * the first cloud snapshot, or the snapshot pulls the deleted notes straight back.
 */
describe('useNotesSync pending deletions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    resetDeletedAccountCleanupStateForTests();
    useTombstoneStore.getState().reset();
    useNotesStore.getState().reset();
    useAuthStore.getState().reset();
  });

  afterEach(async () => {
    const current = root;
    root = null;
    if (current) await act(async () => current.unmount());
    resetDeletedAccountCleanupStateForTests();
  });

  it('restores the signing-in account’s deletions before the first snapshot', async () => {
    useTombstoneStore.getState().markDeleted('note-a');
    stashPendingDeletions('user-a');
    saveLastMergedUserId('user-a');
    let deletedDuringSnapshot: boolean | null = null;
    mocks.hydrateIndexedDbFromRemote.mockImplementation(async () => {
      deletedDuringSnapshot = useTombstoneStore.getState().isDeleted('note-a');
    });

    useAuthStore.getState().setUser({ uid: 'user-a' } as AuthUser);
    useAuthStore.getState().setReady(true);
    await render();

    expect(mocks.hydrateIndexedDbFromRemote).toHaveBeenCalledWith('user-a');
    expect(deletedDuringSnapshot).toBe(true);
  });

  it('does not give another account’s deletions to the one signing in', async () => {
    useTombstoneStore.getState().markDeleted('note-a');
    stashPendingDeletions('user-a');
    saveLastMergedUserId('user-a');

    useAuthStore.getState().setUser({ uid: 'user-b' } as AuthUser);
    useAuthStore.getState().setReady(true);
    await render();

    expect(mocks.clearLocalUserDataForAccountSwitch).toHaveBeenCalledWith('user-a');
    expect(useTombstoneStore.getState().isDeleted('note-a')).toBe(false);
  });

  it('ends the session and loads no local notes when the account was deleted elsewhere', async () => {
    mocks.hydrateIndexedDbFromRemote.mockRejectedValue({
      code: 'NL003',
      message: 'account_deleted: this Notelikeus account was deleted.',
    });
    useAuthStore.getState().setUser({ uid: 'user-a' } as AuthUser);
    useAuthStore.getState().setReady(true);
    await render();

    await vi.waitFor(() => expect(mocks.endSessionOfDeletedAccount).toHaveBeenCalledWith('user-a'));
    expect(mocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
    expect(useNotesStore.getState().syncError).toBeNull();
  });

  // F11: reloading after a cleanup that did not finish must retry the removal, not hydrate the
  // deleted account's notes back from this device or the cloud.
  it('finishes a pending deleted-account cleanup on reload instead of hydrating its notes', async () => {
    markDeletedAccountCleanupPending('user-a');
    useAuthStore.getState().setUser({ uid: 'user-a' } as AuthUser);
    useAuthStore.getState().setReady(true);
    await render();

    await vi.waitFor(() => expect(mocks.endSessionOfDeletedAccount).toHaveBeenCalledWith('user-a'));
    expect(mocks.hydrateIndexedDbFromRemote).not.toHaveBeenCalled();
    expect(mocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
    expect(mocks.clearLocalUserDataForAccountSwitch).not.toHaveBeenCalled();
    expect(useNotesStore.getState().status).not.toBe('loading');
  });

  // F11: a cleanup failure during first hydration must surface a recoverable blocking state,
  // not a spinner that never ends and not a raw `account_deleted` sync banner.
  it('shows the deleted-account cleanup failure instead of leaving loading', async () => {
    mocks.hydrateIndexedDbFromRemote.mockRejectedValue({
      code: 'NL003',
      message: 'account_deleted: this Notelikeus account was deleted.',
    });
    mocks.endSessionOfDeletedAccount.mockImplementation(async () => {
      useNotesStore.getState().setError(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
      return 'failed';
    });
    useAuthStore.getState().setUser({ uid: 'user-a' } as AuthUser);
    useAuthStore.getState().setReady(true);
    await render();

    await vi.waitFor(() => expect(useNotesStore.getState().status).toBe('error'));
    expect(mocks.endSessionOfDeletedAccount).toHaveBeenCalledWith('user-a');
    expect(useNotesStore.getState().error).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(useNotesStore.getState().error).not.toContain('account_deleted');
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(mocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
  });
});

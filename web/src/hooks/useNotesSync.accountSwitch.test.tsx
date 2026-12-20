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
vi.mock('@/lib/local/guestAdoptionOffer', () => ({ getGuestAdoptionOffer: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/remote/remoteNotesDataSourceRegistry', () => ({
  getRemoteNotesDataSource: () => remoteMocks,
}));

import { useNotesSync } from '@/hooks/useNotesSync';
import { hadSessionLastLoad } from '@/lib/auth/sessionHint';
import { loadLastMergedUserId, saveLastMergedUserId } from '@/lib/notes/lastMergedUser';
import { resetDeletedAccountCleanupStateForTests } from '@/lib/notes/deletedAccountCleanup';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
 * QA3-01: after an A→B account switch the session hint must still say "signed in". The switch
 * wipe clears it as user data, so it has to be restored for the account that just signed in —
 * otherwise the next reload skips Supabase auth startup and shows the sign-in gate over a valid
 * stored B session.
 */
describe('useNotesSync account switch restores the session hint', () => {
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
    await resetNotesDatabaseForTests();
  });

  it('leaves the signed-in hint set after wiping the previous account’s namespace', async () => {
    saveLastMergedUserId(A);
    // The A→B wipe in the real app clears the session hint; reproduce that starting state.
    localStorage.removeItem('notelikeus-had-session');
    useAuthStore.getState().setUser(user(B));
    useAuthStore.getState().setReady(true);

    await render();

    await vi.waitFor(() => expect(localMocks.hydrateIndexedDbFromRemote).toHaveBeenCalledWith(B));
    expect(hadSessionLastLoad()).toBe(true);
    expect(loadLastMergedUserId()).toBe(B);
  });
});

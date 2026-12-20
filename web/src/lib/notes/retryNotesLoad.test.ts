import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { localMocks, syncMocks } = vi.hoisted(() => ({
  localMocks: {
    loadLocalNotesIntoStore: vi.fn(),
    hydrateIndexedDbFromRemote: vi.fn(),
  },
  syncMocks: {
    startNotesRealtimeSync: vi.fn(),
    stopNotesRealtimeSync: vi.fn(),
    endSessionOfDeletedAccount: vi.fn(),
  },
}));

vi.mock('@/lib/local/hydrateFromRemote', () => localMocks);
vi.mock('@/lib/notes/notesSyncService', () => syncMocks);

import { retryNotesLoad } from '@/lib/notes/retryNotesLoad';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { createEmptyNote, type Note } from '@/types/note';

function note(id: string): Note {
  return createEmptyNote({ id, localId: Number(id), title: `Note ${id}`, timestamp: 1 });
}

/**
 * The Retry button used to reload the page. Reloading throws away in-memory state to re-run work
 * the app can re-run in place, and it cannot distinguish the two failures that reach it: a local
 * read that failed, and a cloud round trip that failed over notes that are already loaded.
 */
describe('retryNotesLoad', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDeletedAccountCleanupStateForTests();
    useNotesStore.getState().reset();
    useAuthStore.getState().reset();
    useAuthStore.getState().enterGuestMode();
    localMocks.loadLocalNotesIntoStore.mockResolvedValue([]);
    localMocks.hydrateIndexedDbFromRemote.mockResolvedValue(undefined);
    syncMocks.endSessionOfDeletedAccount.mockResolvedValue('cleared');
  });

  afterEach(() => {
    resetDeletedAccountCleanupStateForTests();
  });

  it('reloads the local mirror without reloading the page', async () => {
    localMocks.loadLocalNotesIntoStore.mockImplementation(async () => {
      useNotesStore.getState().setNotes([note('1')]);
      return [];
    });
    useNotesStore.getState().setError('Could not load notes stored on this device.');

    await retryNotesLoad();

    expect(localMocks.loadLocalNotesIntoStore).toHaveBeenCalledTimes(1);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
    expect(useNotesStore.getState().notes).toHaveLength(1);
  });

  it('reports a failed local read as the blocking error', async () => {
    localMocks.loadLocalNotesIntoStore.mockRejectedValue(
      new DOMException('The operation failed', 'InvalidStateError'),
    );

    await retryNotesLoad();

    expect(useNotesStore.getState().status).toBe('error');
    expect(useNotesStore.getState().error).toBe('The operation failed');
    expect(useNotesStore.getState().syncError).toBeNull();
  });

  /** PostgREST and Supabase Auth throw plain objects. `String(error)` on one reads `[object Object]`. */
  it('never renders an object-shaped failure as [object Object]', async () => {
    localMocks.loadLocalNotesIntoStore.mockRejectedValue({
      message: 'JWT expired',
      code: 'PGRST301',
    });

    await retryNotesLoad();

    expect(useNotesStore.getState().error).toBe('JWT expired');
    expect(useNotesStore.getState().error).not.toContain('[object Object]');
  });

  it('falls back to a generic message for an unreadable failure shape', async () => {
    localMocks.loadLocalNotesIntoStore.mockRejectedValue({ nothing: 'useful' });

    await retryNotesLoad();

    expect(useNotesStore.getState().error).toBe('Could not load notes. Please try again.');
    expect(useNotesStore.getState().error).not.toContain('[object Object]');
  });

  it('keeps local notes visible when only the cloud step fails', async () => {
    useAuthStore.getState().setUser({ uid: 'u1' } as never);
    localMocks.loadLocalNotesIntoStore.mockImplementation(async () => {
      useNotesStore.getState().setNotes([note('1'), note('2')]);
      return [];
    });
    localMocks.hydrateIndexedDbFromRemote.mockRejectedValue({ message: 'Failed to fetch' });

    await retryNotesLoad();

    const state = useNotesStore.getState();
    expect(state.error).toBeNull();
    expect(state.status).toBe('ready');
    expect(state.syncError).toBe('Failed to fetch');
    expect(state.notes).toHaveLength(2);
    // Realtime is still attached: it is what recovers on its own when the connection returns.
    expect(syncMocks.startNotesRealtimeSync).toHaveBeenCalledWith('u1');
  });

  it('clears a stale sync banner once the cloud step succeeds', async () => {
    useAuthStore.getState().setUser({ uid: 'u1' } as never);
    useNotesStore.getState().setSyncError('Could not sync notes');

    await retryNotesLoad();

    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
  });

  it('does not attempt a cloud round trip for a guest', async () => {
    await retryNotesLoad();

    expect(localMocks.hydrateIndexedDbFromRemote).not.toHaveBeenCalled();
    expect(useNotesStore.getState().status).toBe('ready');
  });

  // F11: the deleted-account answer may also surface from the cloud retry's hydration step.
  it('ends the deleted account’s session on NL003 without a raw sync error', async () => {
    useAuthStore.getState().setUser({ uid: 'u1' } as never);
    localMocks.loadLocalNotesIntoStore.mockImplementation(async () => {
      useNotesStore.getState().setNotes([note('1')]);
      return [];
    });
    localMocks.hydrateIndexedDbFromRemote.mockRejectedValue({
      code: 'NL003',
      message: 'account_deleted: this Notelikeus account was deleted.',
    });
    syncMocks.endSessionOfDeletedAccount.mockImplementation(async () => {
      useNotesStore.getState().setNotes([]);
      useAuthStore.getState().setUser(null);
      return 'cleared';
    });

    await retryNotesLoad();

    expect(syncMocks.endSessionOfDeletedAccount).toHaveBeenCalledWith('u1');
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().status).not.toBe('loading');
    expect(syncMocks.startNotesRealtimeSync).not.toHaveBeenCalled();
  });

  // F11: Retry on a failed deleted-account cleanup must finish that removal, not reload the notes.
  it('retries a pending deleted-account cleanup instead of reloading its notes', async () => {
    markDeletedAccountCleanupPending('u1');
    useAuthStore.getState().setUser({ uid: 'u1' } as never);
    useNotesStore.getState().setNotes([note('1')]);
    syncMocks.endSessionOfDeletedAccount.mockImplementation(async () => {
      useNotesStore.getState().setNotes([]);
      useAuthStore.getState().setUser(null);
      return 'cleared';
    });

    await retryNotesLoad();

    expect(localMocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
    expect(localMocks.hydrateIndexedDbFromRemote).not.toHaveBeenCalled();
    expect(syncMocks.startNotesRealtimeSync).not.toHaveBeenCalled();
    expect(syncMocks.endSessionOfDeletedAccount).toHaveBeenCalledWith('u1');
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().status).not.toBe('loading');
  });

  it('keeps a failed deleted-account cleanup as a visible blocking error, not loading', async () => {
    markDeletedAccountCleanupPending('u1');
    useAuthStore.getState().setUser({ uid: 'u1' } as never);
    syncMocks.endSessionOfDeletedAccount.mockImplementation(async () => {
      useNotesStore.getState().setError(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
      return 'failed';
    });

    await retryNotesLoad();

    const state = useNotesStore.getState();
    expect(state.status).toBe('error');
    expect(state.error).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(state.error).not.toContain('account_deleted');
    expect(state.syncError).toBeNull();
    expect(localMocks.loadLocalNotesIntoStore).not.toHaveBeenCalled();
  });
});

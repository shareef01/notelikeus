import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const deleteAllSupabaseCloudData = vi.fn(async () => {
  calls.push('wipe-cloud');
  return 3;
});
const signOutSupabase = vi.fn(async () => {
  calls.push('sign-out');
});
const clearOwner = vi.fn(async (ownerId: string) => {
  calls.push(`clear-notes:${ownerId}`);
});
const clearPendingAttachmentsForOwner = vi.fn(async (ownerId: string) => {
  calls.push(`clear-attachments:${ownerId}`);
});

const requestAccountDeletion = vi.fn(async () => {
  calls.push('delete-account');
});
const endDeletedAccountSessionSupabase = vi.fn(async () => {
  calls.push('end-session');
});

vi.mock('@/lib/supabase/deleteAccount', () => ({
  requestAccountDeletion: () => requestAccountDeletion(),
}));
vi.mock('@/lib/supabase/deleteAllUserCloudData', () => ({
  deleteAllSupabaseCloudData: () => deleteAllSupabaseCloudData(),
}));
vi.mock('@/lib/auth/supabaseAuth', () => ({
  sendEmailSignInCodeSupabase: vi.fn(),
  verifyEmailSignInCodeSupabase: vi.fn(),
  signOutSupabase: () => signOutSupabase(),
  endDeletedAccountSessionSupabase: () => endDeletedAccountSessionSupabase(),
}));
vi.mock('@/lib/local/notesLocalRepository', () => ({
  clearOwner: (ownerId: string) => clearOwner(ownerId),
}));
vi.mock('@/lib/local/pendingAttachmentRepository', () => ({
  clearPendingAttachmentsForOwner: (ownerId: string) => clearPendingAttachmentsForOwner(ownerId),
}));

import { clearDeletedAccount, deleteAccount, signOutAccount } from '@/lib/auth/accountAuth';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  isDeletedAccountCleanupError,
  isDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { createEmptyNote } from '@/types/note';

/**
 * "Delete cloud data and sign out" must remove this browser's copy of the account too. Leaving it
 * meant the next sign-in uploaded those notes — pending edits included — straight back into the
 * cloud the user had just emptied. Android and Windows already wipe local account data on sign-out.
 */
describe('signOutAccount', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    useAuthStore.getState().setUser({ uid: 'user-a', email: null, displayName: null });
  });

  it('wipes the cloud, then this browser’s copy of the account, then signs out', async () => {
    await signOutAccount({ deleteCloudData: true });

    expect(calls).toEqual([
      'wipe-cloud',
      'clear-notes:user-a',
      'clear-attachments:user-a',
      'sign-out',
    ]);
  });

  it('keeps everything local, and stays signed in, when the cloud wipe fails', async () => {
    deleteAllSupabaseCloudData.mockRejectedValueOnce(new Error('wipe incomplete'));

    await expect(signOutAccount({ deleteCloudData: true })).rejects.toThrow('wipe incomplete');

    expect(calls).toEqual([]);
  });

  it('keeps this browser’s copy on an ordinary sign-out, so unsynced edits survive', async () => {
    await signOutAccount();

    expect(calls).toEqual(['sign-out']);
  });
});

describe('deleteAccount', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    useAuthStore.getState().setUser({ uid: 'user-a', email: null, displayName: null });
  });

  it('asks the server first, then clears this browser, then ends the session', async () => {
    await deleteAccount();

    expect(calls).toEqual([
      'delete-account',
      'clear-notes:user-a',
      'clear-attachments:user-a',
      'end-session',
    ]);
  });

  it('keeps everything local, and stays signed in, when the server refuses', async () => {
    requestAccountDeletion.mockRejectedValueOnce(new Error('Could not delete'));

    await expect(deleteAccount()).rejects.toThrow('Could not delete');

    expect(calls).toEqual([]);
  });

  it('clears a copy for an account deleted from another device', async () => {
    await clearDeletedAccount('user-a');

    expect(calls).toEqual(['clear-notes:user-a', 'clear-attachments:user-a', 'end-session']);
  });
});

describe('clearDeletedAccount failure handling and owner scope (F11)', () => {
  const noteA = createEmptyNote({ id: 'a-note', localId: 1, title: 'A only' });
  const noteB = createEmptyNote({ id: 'b-note', localId: 2, title: 'B only' });

  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    resetDeletedAccountCleanupStateForTests();
    useNotesStore.getState().reset();
    useAuthStore.getState().setUser({ uid: 'user-a', email: null, displayName: null });
  });

  afterEach(() => {
    resetDeletedAccountCleanupStateForTests();
  });

  it('fails closed and keeps a failed local clear retryable, without signing the account in or out', async () => {
    useNotesStore.getState().setNotes([noteA]);
    clearOwner.mockRejectedValueOnce(new Error('IndexedDB transaction aborted'));

    const failure = await clearDeletedAccount('user-a').catch((error: unknown) => error);

    expect(isDeletedAccountCleanupError(failure)).toBe(true);
    expect((failure as Error).message).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect((failure as Error).message).not.toContain('IndexedDB');
    // The notes clear failed, but the staged attachments clear was still attempted.
    expect(calls).toEqual(['clear-attachments:user-a']);
    expect(calls).not.toContain('end-session');
    // Deleted data is hidden immediately, the failure is visible and the screen is not loading.
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().status).toBe('error');
    expect(useNotesStore.getState().error).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(isDeletedAccountCleanupPending('user-a')).toBe(true);
    expect(useAuthStore.getState().user?.uid).toBe('user-a');

    // Retry succeeds and finishes the removal exactly once.
    await clearDeletedAccount('user-a');

    expect(calls).toEqual(['clear-attachments:user-a', 'clear-notes:user-a', 'clear-attachments:user-a', 'end-session']);
    expect(isDeletedAccountCleanupPending('user-a')).toBe(false);
    expect(useNotesStore.getState().error).toBeNull();
  });

  it('retries only the pending-attachment clear after the notes were already removed', async () => {
    useNotesStore.getState().setNotes([noteA]);
    clearPendingAttachmentsForOwner.mockRejectedValueOnce(new Error('staged image store busy'));

    await expect(clearDeletedAccount('user-a')).rejects.toBeInstanceOf(Error);

    expect(calls).toEqual(['clear-notes:user-a']);
    expect(calls).not.toContain('end-session');
    expect(isDeletedAccountCleanupPending('user-a')).toBe(true);
    expect(useNotesStore.getState().status).toBe('error');

    await clearDeletedAccount('user-a');

    expect(calls).toEqual(['clear-notes:user-a', 'clear-notes:user-a', 'clear-attachments:user-a', 'end-session']);
    expect(isDeletedAccountCleanupPending('user-a')).toBe(false);
  });

  it('does not hide B, sign B out or end B’s session when B takes over during cleanup', async () => {
    useNotesStore.getState().setNotes([noteA]);
    let release!: () => void;
    clearOwner.mockImplementationOnce((ownerId: string) => {
      calls.push(`clear-notes:${ownerId}`);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });

    const clearing = clearDeletedAccount('user-a');
    // The user switches to B while A's local clear is awaiting IndexedDB.
    useAuthStore.getState().setUser({ uid: 'user-b', email: null, displayName: null });
    useNotesStore.getState().setNotes([noteB]);
    release();
    await clearing;

    expect(calls).toEqual(['clear-notes:user-a', 'clear-attachments:user-a']);
    expect(calls).not.toContain('end-session');
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
    expect(isDeletedAccountCleanupPending('user-a')).toBe(false);
  });

  it('removes only the deleted owner’s rows when invoked while another account is active', async () => {
    useAuthStore.getState().setUser({ uid: 'user-b', email: null, displayName: null });
    useNotesStore.getState().setNotes([noteB]);

    await clearDeletedAccount('user-a');

    expect(calls).toEqual(['clear-notes:user-a', 'clear-attachments:user-a']);
    expect(calls).not.toContain('end-session');
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(isDeletedAccountCleanupPending('user-a')).toBe(false);
  });
});

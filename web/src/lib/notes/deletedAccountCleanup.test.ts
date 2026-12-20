import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  DELETED_ACCOUNT_CLEANUP_STORAGE_KEY,
  DeletedAccountCleanupError,
  clearDeletedAccountCleanupPending,
  isDeletedAccountCleanupError,
  isDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
  pendingDeletedAccountCleanups,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';

describe('deleted account cleanup marker', () => {
  beforeEach(() => {
    resetDeletedAccountCleanupStateForTests();
    localStorage.clear();
  });

  it('records pending cleanup per owner and clears only that owner', () => {
    markDeletedAccountCleanupPending('owner-a');
    markDeletedAccountCleanupPending('owner-b');

    expect(isDeletedAccountCleanupPending('owner-a')).toBe(true);
    expect(isDeletedAccountCleanupPending('owner-b')).toBe(true);
    expect(pendingDeletedAccountCleanups()).toEqual(['owner-a', 'owner-b']);

    clearDeletedAccountCleanupPending('owner-a');

    expect(isDeletedAccountCleanupPending('owner-a')).toBe(false);
    expect(isDeletedAccountCleanupPending('owner-b')).toBe(true);
    expect(pendingDeletedAccountCleanups()).toEqual(['owner-b']);
  });

  it('survives a reload (persisted outside user data cleared on sign-out)', async () => {
    markDeletedAccountCleanupPending('owner-a');
    expect(localStorage.getItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY)).toContain('owner-a');

    vi.resetModules();
    const reloaded = await import('@/lib/notes/deletedAccountCleanup');

    expect(reloaded.isDeletedAccountCleanupPending('owner-a')).toBe(true);
    reloaded.clearDeletedAccountCleanupPending('owner-a');
    expect(localStorage.getItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY)).toBeNull();
  });

  it('stores only owner ids and timestamps, never note data', () => {
    markDeletedAccountCleanupPending('owner-a');
    const stored = JSON.parse(localStorage.getItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY) ?? '{}');
    expect(Object.keys(stored)).toEqual(['owner-a']);
    expect(typeof stored['owner-a']).toBe('number');
  });

  it('carries a friendly, retryable error message with no raw server text', () => {
    const error = new DeletedAccountCleanupError(new Error('account_deleted: raw server text'));
    expect(isDeletedAccountCleanupError(error)).toBe(true);
    expect(isDeletedAccountCleanupError(new Error('other'))).toBe(false);
    expect(error.message).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(error.message).not.toContain('account_deleted');
    expect(error.message).toContain('Retry');
  });
});

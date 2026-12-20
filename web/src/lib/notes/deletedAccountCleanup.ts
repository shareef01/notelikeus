/**
 * Durable "this browser still has to remove a deleted account's local copy" state.
 *
 * A deleted account's local namespace must fail closed: as soon as the server says the account
 * is gone (NL003), or the user's own deletion request is accepted, this browser stops showing and
 * writing that account's notes. Removing the IndexedDB rows can fail (storage busy, transaction
 * aborted, the tab losing its database), and when it does the deletion must not be reported as
 * finished or silently forgotten. The owner id is kept in localStorage so a reload — or the Retry
 * button — retries the same cleanup rather than loading the deleted notes back. It deliberately
 * lives outside `USER_DATA_STORAGE_KEYS`: signing out must not forget that the copy is still here.
 *
 * Only owner ids and timestamps are stored. No note content, title or attachment ever is.
 */

export const DELETED_ACCOUNT_CLEANUP_STORAGE_KEY = 'notelikeus-deleted-account-cleanup';

/**
 * Shown when the account is gone but this browser could not remove its saved copy. It is a
 * recoverable state, not a raw sync error: the Retry action runs the same owner-scoped cleanup
 * again, and the deleted account's notes stay hidden in the meantime.
 */
export const DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE =
  'This account was deleted, but its saved copy could not be removed from this browser. Retry to finish removing it.';

/** Thrown by the cleanup when the account is gone but local removal did not finish. */
export class DeletedAccountCleanupError extends Error {
  override readonly cause?: unknown;

  constructor(cause?: unknown) {
    super(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    this.name = 'DeletedAccountCleanupError';
    this.cause = cause;
  }
}

export function isDeletedAccountCleanupError(error: unknown): error is DeletedAccountCleanupError {
  return error instanceof DeletedAccountCleanupError;
}

/** In-memory mirror so the check still works when localStorage is unavailable. */
const pendingOwners = new Set<string>();

function readStored(): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [ownerId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) result[ownerId] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeStored(entries: Record<string, number>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(entries).length === 0) {
      localStorage.removeItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY);
      return;
    }
    localStorage.setItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage unavailable: the in-memory set still fences writes for this page's lifetime.
  }
}

/** Records that [ownerId]'s local copy has to be removed before its data is trusted again. */
export function markDeletedAccountCleanupPending(ownerId: string): void {
  if (!ownerId) return;
  pendingOwners.add(ownerId);
  const stored = readStored();
  stored[ownerId] = Date.now();
  writeStored(stored);
}

/** Forgets the pending cleanup for [ownerId] once its local copy has actually been removed. */
export function clearDeletedAccountCleanupPending(ownerId: string): void {
  pendingOwners.delete(ownerId);
  const stored = readStored();
  if (!(ownerId in stored)) return;
  delete stored[ownerId];
  writeStored(stored);
}

/** Whether this browser still owes [ownerId] a deleted-account local cleanup. */
export function isDeletedAccountCleanupPending(ownerId: string): boolean {
  if (!ownerId) return false;
  if (pendingOwners.has(ownerId)) return true;
  return ownerId in readStored();
}

/** Pending deleted owners, oldest marker first. Diagnostic and test helper. */
export function pendingDeletedAccountCleanups(): string[] {
  const stored = readStored();
  for (const ownerId of pendingOwners) stored[ownerId] ??= 0;
  return Object.keys(stored).sort((a, b) => stored[a] - stored[b]);
}

/** Test-only: forget every in-memory and persisted pending marker. */
export function resetDeletedAccountCleanupStateForTests(): void {
  pendingOwners.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(DELETED_ACCOUNT_CLEANUP_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

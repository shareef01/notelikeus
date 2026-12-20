import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { remoteMocks } = vi.hoisted(() => ({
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

vi.mock('@/lib/remote/remoteNotesDataSourceRegistry', () => ({
  getRemoteNotesDataSource: () => remoteMocks,
}));

import { retryNotesLoad } from '@/lib/notes/retryNotesLoad';
import {
  endSessionOfDeletedAccount,
  retryPendingDeletedAccountCleanups,
  startNotesRealtimeSync,
  stopNotesRealtimeSync,
} from '@/lib/notes/notesSyncService';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  isDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
  resetDeletedAccountCleanupStateForTests,
} from '@/lib/notes/deletedAccountCleanup';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import {
  delayNextOwnerClearForTests,
  failNextOwnerClearForTests,
  listNotes,
  putNote,
} from '@/lib/local/notesLocalRepository';
import {
  countPendingAttachmentsForOwner,
  failNextPendingAttachmentsClearForTests,
  putPendingAttachment,
} from '@/lib/local/pendingAttachmentRepository';
import { setSupabaseClientForTests } from '@/lib/supabase/client';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useToastStore } from '@/store/toastStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { createEmptyNote, type Note } from '@/types/note';
import type { AuthUser } from '@/lib/auth/authUser';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NL003 = {
  code: 'NL003',
  message: 'account_deleted: this Notelikeus account was deleted.',
};

function note(id: string, title = `Note ${id}`): Note {
  return createEmptyNote({ id, localId: Number(id), title, timestamp: 1 });
}

const signOut = vi.fn(async () => {
  // Mirrors the auth listener's SIGNED_OUT answer for a local sign-out.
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

const SUCCESS_NOTICE = 'This account was deleted. Its notes were removed from this browser.';

/** Records every distinct toast shown, so a duplicate success notice is countable. */
function recordToasts(): { texts: string[]; stop: () => void } {
  const texts: string[] = [];
  const stop = useToastStore.subscribe((state, previous) => {
    if (state.message && state.message.id !== previous.message?.id) texts.push(state.message.text);
  });
  return { texts, stop };
}

type Handlers = {
  onData: (notes: Note[]) => void;
  onError: (error: unknown) => void;
};

function captureSubscription(): { handlers: Handlers; unsubscribe: ReturnType<typeof vi.fn> } {
  const handlers = {} as Handlers;
  const unsubscribe = vi.fn();
  remoteMocks.subscribeToNotes.mockImplementation(
    (_userId: string, onData: Handlers['onData'], onError: Handlers['onError']) => {
      handlers.onData = onData;
      handlers.onError = onError;
      return unsubscribe;
    },
  );
  return { handlers, unsubscribe };
}

beforeEach(async () => {
  vi.clearAllMocks();
  stopNotesRealtimeSync();
  resetDeletedAccountCleanupStateForTests();
  await resetNotesDatabaseForTests();
  useAuthStore.getState().reset();
  useNotesStore.getState().reset();
  useTombstoneStore.getState().reset();
  useToastStore.getState().dismiss();
  localStorage.clear();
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
  remoteMocks.subscribeToNotes.mockImplementation(() => () => {});
  remoteMocks.fetchAllNotes.mockResolvedValue([]);
  remoteMocks.syncNotesWithCloud.mockResolvedValue({
    merged: [],
    remoteIds: [],
  });
});

afterEach(() => {
  stopNotesRealtimeSync();
  resetDeletedAccountCleanupStateForTests();
  setSupabaseClientForTests(null);
  vi.restoreAllMocks();
});

/**
 * F11: a deleted account's cleanup during a reload/realtime session.
 *
 * The realtime baseline is how a reloading device learns the account is gone: hydration
 * short-circuits when this browser already hydrated, and `subscribeToNotes`'s baseline answers
 * NL003. QA only pinned that end-to-end; these lanes pin the fail-closed behaviour directly.
 */
describe('deleted account cleanup from the realtime baseline', () => {
  it('ends the session, clears the deleted account and reports no raw sync error', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    await putPendingAttachment({
      ownerId: A,
      noteId: noteA.id,
      attachmentId: 'att-a',
      blob: new Blob(['secret image bytes'], { type: 'image/png' }),
      mimeType: 'image/png',
      sizeBytes: 18,
      createdAt: 1,
    });
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    const { handlers } = captureSubscription();
    startNotesRealtimeSync(A);

    handlers.onError(NL003);

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await listNotes(A)).toEqual([]);
    expect(await countPendingAttachmentsForOwner(A)).toBe(0);
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(JSON.stringify(useNotesStore.getState())).not.toContain('account_deleted');
  });

  it('fails closed on a clearing failure and lets Retry finish the removal idempotently', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    const { handlers } = captureSubscription();
    startNotesRealtimeSync(A);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));

    handlers.onError(NL003);

    await vi.waitFor(() => expect(useNotesStore.getState().status).toBe('error'));
    // Hidden immediately: the deleted account's notes are not on screen, and this is not a sync banner.
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(useNotesStore.getState().error).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(useNotesStore.getState().error).not.toContain('account_deleted');
    expect(useNotesStore.getState().syncError).toBeNull();
    // The session is not ended over a browser that still holds the deleted account's rows.
    expect(useAuthStore.getState().user?.uid).toBe(A);
    expect(signOut).not.toHaveBeenCalled();
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);

    // Retry: runs the pending removal again rather than loading the deleted notes back.
    await retryNotesLoad();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().status).not.toBe('loading');
    expect(useNotesStore.getState().notes).toEqual([]);

    // A repeated retry or stale callback after success is a harmless no-op.
    await retryNotesLoad();
    expect(await endSessionOfDeletedAccount(A)).toBe('stale');
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(useNotesStore.getState().error).toBeNull();
  });

  it('resumes after a pending-attachment failure without losing the notes cleanup', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    await putPendingAttachment({
      ownerId: A,
      noteId: noteA.id,
      attachmentId: 'att-a',
      blob: new Blob(['secret image bytes'], { type: 'image/png' }),
      mimeType: 'image/png',
      sizeBytes: 18,
      createdAt: 1,
    });
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    const { handlers } = captureSubscription();
    startNotesRealtimeSync(A);
    failNextPendingAttachmentsClearForTests(new Error('staged image store busy'));

    handlers.onError(NL003);

    await vi.waitFor(() => expect(useNotesStore.getState().status).toBe('error'));
    expect(useNotesStore.getState().notes).toEqual([]);
    expect(await listNotes(A)).toEqual([]);
    expect(await countPendingAttachmentsForOwner(A)).toBe(1);
    expect(useAuthStore.getState().user?.uid).toBe(A);
    expect(signOut).not.toHaveBeenCalled();
    expect(isDeletedAccountCleanupPending(A)).toBe(true);

    await retryNotesLoad();

    await vi.waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await countPendingAttachmentsForOwner(A)).toBe(0);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
  });

  it('does not hide B, sign B out or show A’s notice when B takes over during cleanup', async () => {
    const noteA = note('1', 'A secret');
    const noteB = note('2', 'B own note');
    await putNote(A, noteA);
    await putNote(B, noteB);
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    const { handlers } = captureSubscription();
    startNotesRealtimeSync(A);
    delayNextOwnerClearForTests(30);

    handlers.onError(NL003);
    // The user signs out of A and into B while A's IndexedDB clear is in flight.
    useAuthStore.getState().setUser(user(B));
    useNotesStore.getState().setNotes([noteB]);
    const bSubscription = captureSubscription();
    startNotesRealtimeSync(B);

    await vi.waitFor(async () => {
      expect(await listNotes(A)).toEqual([]);
      expect(isDeletedAccountCleanupPending(A)).toBe(false);
    });

    // B's rows, screen, realtime and session are untouched.
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().syncError).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
    expect(bSubscription.unsubscribe).not.toHaveBeenCalled();
    expect(bSubscription.handlers.onError).toBeTypeOf('function');
  });

  it('keeps B untouched and A queued for retry when a cleanup fails after B took over', async () => {
    const noteA = note('1', 'A secret');
    const noteB = note('2', 'B own note');
    await putNote(A, noteA);
    await putNote(B, noteB);
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    const { handlers } = captureSubscription();
    startNotesRealtimeSync(A);
    delayNextOwnerClearForTests(30);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));

    handlers.onError(NL003);
    useAuthStore.getState().setUser(user(B));
    useNotesStore.getState().setNotes([noteB]);

    // Let the delayed clear attempt run and fail.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);

    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useNotesStore.getState().status).toBe('ready');
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
  });

  it('only removes A’s rows when a stale cleanup is invoked while B is active', async () => {
    const noteA = note('1', 'A secret');
    const noteB = note('2', 'B own note');
    await putNote(A, noteA);
    await putNote(B, noteB);
    useAuthStore.getState().setUser(user(B));
    useNotesStore.getState().setNotes([noteB]);
    const bSubscription = captureSubscription();
    startNotesRealtimeSync(B);

    const outcome = await endSessionOfDeletedAccount(A);

    expect(outcome).toBe('stale');
    expect(await listNotes(A)).toEqual([]);
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
    expect(bSubscription.unsubscribe).not.toHaveBeenCalled();
  });

  // QA lane C: a reload after a failed cleanup may land on the sign-in gate (the deleted
  // account's session is already revoked). The pending marker must still be consumed there.
  it('cleans a pending deleted account on startup even when signed out', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(null);
    useToastStore.getState().dismiss();

    await retryPendingDeletedAccountCleanups();

    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useToastStore.getState().message?.text).toBe(
      'This account was deleted. Its notes were removed from this browser.',
    );
  });

  it('cleans a pending deleted account on startup while B is active without touching B', async () => {
    const noteA = note('1', 'A secret');
    const noteB = note('2', 'B own note');
    await putNote(A, noteA);
    await putNote(B, noteB);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(B));
    useNotesStore.getState().setNotes([noteB]);
    useToastStore.getState().dismiss();

    await retryPendingDeletedAccountCleanups();

    expect(await listNotes(A)).toEqual([]);
    expect(await listNotes(B)).toEqual([noteB]);
    expect(useNotesStore.getState().notes).toEqual([noteB]);
    expect(useAuthStore.getState().user?.uid).toBe(B);
    expect(signOut).not.toHaveBeenCalled();
    expect(useToastStore.getState().message).toBeNull();
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
  });

  it('keeps a signed-out sweep failure queued and visible, then completes on the next sweep', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(null);
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));

    await retryPendingDeletedAccountCleanups();

    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);
    expect(useToastStore.getState().message?.text).toBe(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    expect(useToastStore.getState().message?.tone).toBe('error');
    expect(signOut).not.toHaveBeenCalled();

    await retryPendingDeletedAccountCleanups();

    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(await listNotes(A)).toEqual([]);
    expect(useToastStore.getState().message?.text).toBe(
      'This account was deleted. Its notes were removed from this browser.',
    );
  });

  // G-P3-03: an active deleted account cleaned up by the startup sweep used to show the success
  // notice twice (once from runEndSessionOfDeletedAccount, once from the sweep loop).
  it('shows the success notice once when the sweep cleans an active deleted account', async () => {
    const noteA = note('1', 'A secret');
    await putNote(A, noteA);
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    useToastStore.getState().dismiss();
    const toasts = recordToasts();

    await retryPendingDeletedAccountCleanups();

    toasts.stop();
    expect(useAuthStore.getState().user).toBeNull();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listNotes(A)).toEqual([]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(toasts.texts).toEqual([SUCCESS_NOTICE]);
  });

  it('lets the gate suppress the failure toast when it shows the failure inline', async () => {
    await putNote(A, note('1', 'A secret'));
    markDeletedAccountCleanupPending(A);
    useAuthStore.getState().setUser(null);
    useToastStore.getState().dismiss();
    failNextOwnerClearForTests(new Error('IndexedDB transaction aborted'));
    const toasts = recordToasts();

    const result = await retryPendingDeletedAccountCleanups({ notifyFailure: false });

    expect(result).toEqual({ attempted: 1, failed: 1 });
    expect(toasts.texts).toEqual([]);
    expect(useToastStore.getState().message).toBeNull();
    expect(isDeletedAccountCleanupPending(A)).toBe(true);
    expect(await listNotes(A)).toHaveLength(1);
    toasts.stop();

    // A later sweep (for example the gate's Retry or a reload) still completes and announces once.
    await retryPendingDeletedAccountCleanups();
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(await listNotes(A)).toEqual([]);
    expect(useToastStore.getState().message?.text).toBe(SUCCESS_NOTICE);
  });

  // QA lane D unit form: this tab still thinks A is active, while the shared Supabase session
  // already belongs to B (another tab signed in). Cleanup must not call signOut.
  it('does not sign out the shared session when it already belongs to B', async () => {
    const noteA = note('1', 'A secret');
    const noteB = note('2', 'B own note');
    await putNote(A, noteA);
    await putNote(B, noteB);
    useAuthStore.getState().setUser(user(A));
    useNotesStore.getState().setNotes([noteA]);
    getSession.mockResolvedValue({ data: { session: { user: { id: B } } }, error: null });
    useToastStore.getState().dismiss();

    const outcome = await endSessionOfDeletedAccount(A);

    expect(outcome).toBe('cleared');
    expect(signOut).not.toHaveBeenCalled();
    expect(await listNotes(A)).toEqual([]);
    expect(await listNotes(B)).toEqual([noteB]);
    expect(isDeletedAccountCleanupPending(A)).toBe(false);
    expect(useNotesStore.getState().error).toBeNull();
    expect(useToastStore.getState().message).toBeNull();
  });
});

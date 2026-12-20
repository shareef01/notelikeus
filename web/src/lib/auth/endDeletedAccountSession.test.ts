import { beforeEach, describe, expect, it, vi } from 'vitest';

const { signOut, getSession, clearLocalUserData, stopNotesRealtimeSync } = vi.hoisted(() => ({
  signOut: vi.fn(),
  getSession: vi.fn(),
  clearLocalUserData: vi.fn(),
  stopNotesRealtimeSync: vi.fn(),
}));

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({ auth: { signOut, getSession } }),
}));
vi.mock('@/lib/bootstrap', () => ({
  clearLocalUserData: () => clearLocalUserData(),
  clearPendingDeletions: vi.fn(),
}));
vi.mock('@/lib/notes/notesSyncService', () => ({
  stopNotesRealtimeSync: () => stopNotesRealtimeSync(),
}));

import { endDeletedAccountSessionSupabase } from '@/lib/auth/supabaseAuth';
import { useAuthStore } from '@/store/authStore';

function user(uid: string) {
  return { uid, email: null, displayName: null };
}

function sharedSession(uid: string | null) {
  return {
    data: { session: uid ? { user: { id: uid } } : null },
    error: null,
  };
}

/**
 * F11: a deleted-account session end must be owner/epoch scoped and must check the SHARED
 * Supabase session. A stale tab that still thinks A is signed in may never sign out a different
 * account B that another tab signed into the shared browser session.
 */
describe('endDeletedAccountSessionSupabase owner and shared-session scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().reset();
    signOut.mockResolvedValue({ error: null });
    getSession.mockResolvedValue(sharedSession(null));
  });

  it('does nothing when the deleted owner is not the active account', async () => {
    useAuthStore.getState().setUser(user('user-b'));
    getSession.mockResolvedValue(sharedSession('user-b'));

    await endDeletedAccountSessionSupabase('user-a');

    expect(signOut).not.toHaveBeenCalled();
    expect(stopNotesRealtimeSync).not.toHaveBeenCalled();
    expect(clearLocalUserData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
  });

  it('does nothing after B replaced A before the call', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    useAuthStore.getState().setUser(user('user-b'));

    await endDeletedAccountSessionSupabase('user-a');

    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
  });

  it('ends A’s session and clears A when A is still active in this tab and in the shared session', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    getSession.mockResolvedValue(sharedSession('user-a'));
    signOut.mockImplementationOnce(async () => {
      useAuthStore.getState().setUser(null);
      return { error: null };
    });

    await endDeletedAccountSessionSupabase('user-a');

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(stopNotesRealtimeSync).toHaveBeenCalledTimes(1);
    expect(clearLocalUserData).toHaveBeenCalledTimes(1);
  });

  it('does not stop or clear B if B signs in while A’s sign-out is in flight', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    getSession.mockResolvedValue(sharedSession('user-a'));
    signOut.mockImplementationOnce(async () => {
      useAuthStore.getState().setUser(user('user-b'));
      return { error: null };
    });

    await endDeletedAccountSessionSupabase('user-a');

    expect(stopNotesRealtimeSync).not.toHaveBeenCalled();
    expect(clearLocalUserData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
  });

  // QA lane D: tab 1 locally still holds A while tab 2 signed out A and signed in B in the shared
  // browser session. The stale cleanup must not call signOut, which would remove B's shared
  // session and send B to the sign-in gate on its next reload.
  it('never signs out when the shared session already belongs to B, even if this tab still thinks A is active', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    getSession.mockResolvedValue(sharedSession('user-b'));

    await endDeletedAccountSessionSupabase('user-a');

    expect(signOut).not.toHaveBeenCalled();
    expect(stopNotesRealtimeSync).not.toHaveBeenCalled();
    expect(clearLocalUserData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-a');
  });

  // QA lane C: the deleted account's reused session was already revoked, so the shared session is
  // empty. Signing out again is unnecessary and must not happen as a blind local removal.
  it('does not sign out when the shared session is already empty', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    getSession.mockResolvedValue(sharedSession(null));

    await endDeletedAccountSessionSupabase('user-a');

    expect(signOut).not.toHaveBeenCalled();
    expect(stopNotesRealtimeSync).not.toHaveBeenCalled();
    expect(clearLocalUserData).not.toHaveBeenCalled();
  });

  it('fails retryably instead of signing out blindly when the shared session cannot be read', async () => {
    useAuthStore.getState().setUser(user('user-a'));
    getSession.mockResolvedValue({ data: { session: null }, error: new Error('storage unavailable') });

    await expect(endDeletedAccountSessionSupabase('user-a')).rejects.toThrow('storage unavailable');
    expect(signOut).not.toHaveBeenCalled();
  });
});

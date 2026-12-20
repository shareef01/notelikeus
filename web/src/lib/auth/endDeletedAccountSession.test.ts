import { beforeEach, describe, expect, it, vi } from 'vitest';

const { signOut, clearLocalUserData, stopNotesRealtimeSync } = vi.hoisted(() => ({
  signOut: vi.fn(),
  clearLocalUserData: vi.fn(),
  stopNotesRealtimeSync: vi.fn(),
}));

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({ auth: { signOut } }),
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

/**
 * F11: a deleted-account session end must be owner/epoch scoped. A stale cleanup for A may never
 * sign out a different account B that took over the browser while the cleanup was in flight.
 */
describe('endDeletedAccountSessionSupabase owner scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().reset();
    signOut.mockResolvedValue({ error: null });
  });

  it('does nothing when the deleted owner is not the active account', async () => {
    useAuthStore.getState().setUser(user('user-b'));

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

  it('ends A’s session and clears A when A is still active', async () => {
    useAuthStore.getState().setUser(user('user-a'));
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
    signOut.mockImplementationOnce(async () => {
      useAuthStore.getState().setUser(user('user-b'));
      return { error: null };
    });

    await endDeletedAccountSessionSupabase('user-a');

    expect(stopNotesRealtimeSync).not.toHaveBeenCalled();
    expect(clearLocalUserData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-b');
  });
});

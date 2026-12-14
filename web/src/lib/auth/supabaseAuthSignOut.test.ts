import { beforeEach, describe, expect, it, vi } from 'vitest';

const signOut = vi.fn(async (_options?: { scope?: string }) => ({ error: null as Error | null }));
const clearLocalUserData = vi.fn();
const stopNotesRealtimeSync = vi.fn();

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({ auth: { signOut } }),
}));
vi.mock('@/lib/bootstrap', () => ({ clearLocalUserData: () => clearLocalUserData() }));
vi.mock('@/lib/notes/notesSyncService', () => ({ stopNotesRealtimeSync: () => stopNotesRealtimeSync() }));
vi.mock('@/lib/local/ownerScope', () => ({ captureOwnerScope: () => ({ isActive: () => true }) }));

import { signOutSupabase } from '@/lib/auth/supabaseAuth';

describe('signOutSupabase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * SEC-07: supabase-js signs out with `scope: 'global'` unless told otherwise, so signing out on
   * the web ended the account's sessions on every device. Windows and Android revoke only their own.
   */
  it('revokes only this browser’s session, not the account’s other devices', async () => {
    await signOutSupabase();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(stopNotesRealtimeSync).toHaveBeenCalledTimes(1);
    expect(clearLocalUserData).toHaveBeenCalledTimes(1);
  });

  it('keeps this browser’s data when the server refuses the sign-out', async () => {
    signOut.mockResolvedValueOnce({ error: new Error('network') });

    await expect(signOutSupabase()).rejects.toThrow('network');

    expect(clearLocalUserData).not.toHaveBeenCalled();
  });
});

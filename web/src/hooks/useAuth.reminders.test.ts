import { beforeEach, describe, expect, it, vi } from 'vitest';

type OnUser = (user: null, ended?: boolean) => void;
let answer: { ended: boolean };
vi.mock('@/lib/auth/supabaseAuth', () => ({
  completeSupabaseOAuthRedirect: vi.fn().mockResolvedValue(undefined),
  initSupabaseAuthListener: (onUser: OnUser) => {
    onUser(null, answer.ended);
    return () => undefined;
  },
}));
const setAuthoritativeOwner = vi.fn();
vi.mock('@/lib/reminders/reminderScheduler', () => ({
  setAuthoritativeReminderOwner: setAuthoritativeOwner,
}));

/** A fresh start of the app: module state and the session hint as a reload finds them. */
async function boot(signedInLastLoad: boolean) {
  vi.resetModules();
  const { rememberSignedIn, forgetSignedIn } = await import('@/lib/auth/sessionHint');
  if (signedInLastLoad) rememberSignedIn();
  else forgetSignedIn();
  const { ensureSupabaseAuthStarted } = await import('@/hooks/useAuth');
  await ensureSupabaseAuthStarted();
}

describe('reminders of a session that ended while the app was closed', () => {
  beforeEach(() => setAuthoritativeOwner.mockClear());

  it('are cancelled once the server says the session is gone', async () => {
    answer = { ended: true };
    await boot(true);
    expect(setAuthoritativeOwner).toHaveBeenCalledWith(null);
  });

  it('are kept when the session could only not be reached', async () => {
    answer = { ended: false };
    await boot(true);
    expect(setAuthoritativeOwner).not.toHaveBeenCalled();
  });

  it('are left alone when nobody was signed in', async () => {
    answer = { ended: true };
    await boot(false);
    expect(setAuthoritativeOwner).not.toHaveBeenCalled();
  });
});

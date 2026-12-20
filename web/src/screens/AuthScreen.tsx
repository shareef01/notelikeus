import { BrandMark } from '@/components/brand/BrandMark';
import { CloseIcon } from '@/components/icons/Icons';
import { CloudIcon, NotesIcon, SyncIcon } from '@/components/icons/Icons';
import { EmailCodeSignIn } from '@/components/auth/EmailCodeSignIn';
import { ensureSupabaseAuthStarted, useAuthListener } from '@/hooks/useAuth';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { formatAuthError } from '@/lib/auth/authErrors';
import { testLoginBuildEnabled } from '@/lib/auth/testLoginFlag';
import { DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE } from '@/lib/notes/deletedAccountCleanup';
import { CHROME_FOCUS, FIELD_BORDER, INPUT_FOCUS } from '@/lib/ui/focusStyles';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import { useUiStore, type AuthMode } from '@/store/uiStore';
import { useEffect, useState } from 'react';
import { ERROR_ALERT } from '@/lib/ui/alertStyles';

/**
 * One email-code flow both signs in and creates an account (Supabase creates the user on first
 * verification), so the screen no longer asks people to choose between "Sign in" and "Sign up".
 * `mode` is still accepted, because callers open the screen from different entry points.
 */
const SIGN_IN_COPY = {
  title: 'Sign in or create an account',
  subtitle:
    'Use your email to sync notes across Android, Windows and the web. New addresses get an account automatically.',
};

/** First-launch gate: writing comes first, an account is optional. */
const GATE_COPY = {
  title: 'Welcome to Notelikeus',
  subtitle: 'Start writing right away. Notes are saved on this device, and no account is needed.',
};

const FEATURES = [
  { icon: SyncIcon, text: 'Sync notes across Android, Windows and the web' },
  { icon: CloudIcon, text: 'A copy in your Notelikeus cloud account' },
  { icon: NotesIcon, text: 'Edits made offline sync when you reconnect' },
] as const;

interface AuthScreenProps {
  mode: AuthMode;
  /** When true, this is the mandatory startup gate: no close button, no skipping. */
  mandatory?: boolean;
  /**
   * Durable deleted-account cleanup state for the gate (QA3-03 / G-P3-03). The gate is where a
   * reload after an interrupted cleanup lands, so its outcome has to be visible and the "Retry to
   * finish removing it" copy actionable there, not only inside the signed-in shell.
   */
  deletedAccountCleanup?: {
    pending: boolean;
    busy: boolean;
    failed: boolean;
    onRetry: () => void;
  };
}

export function AuthScreen({ mode: _mode, mandatory = false, deletedAccountCleanup }: AuthScreenProps) {
  const closeAuthScreen = useUiStore((s) => s.closeAuthScreen);
  const { user, isReady } = useAuthListener();
  const [loading, setLoading] = useState(false);
  const [codeBusy, setCodeBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testEmail, setTestEmail] = useState(
    () => (testLoginBuildEnabled ? (import.meta.env.VITE_TEST_LOGIN_EMAIL?.trim() ?? '') : ''),
  );
  const [testPassword, setTestPassword] = useState(
    () => (testLoginBuildEnabled ? (import.meta.env.VITE_TEST_LOGIN_PASSWORD ?? '') : ''),
  );

  const copy = mandatory ? GATE_COPY : SIGN_IN_COPY;
  const panelRef = useFocusTrap<HTMLDivElement>(true, closeAuthScreen, {
    closeOnEscape: !mandatory,
  });
  useBodyScrollLock(true);

  useEffect(() => {
    if (isReady && user) {
      closeAuthScreen();
      useToastStore.getState().show(
        'Signed in successfully',
      );
    }
  }, [isReady, user, closeAuthScreen]);

  const handleTestSignIn = async (create: boolean, email: string, password: string) => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Enter an email address.');
      return;
    }
    if (!password) {
      setError('Enter a password.');
      return;
    }
    if (create && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setError(null);
    setLoading(true);
    setTestEmail(trimmedEmail);
    setTestPassword(password);
    try {
      await ensureSupabaseAuthStarted();
      const { createEmailPasswordAccount, signInWithEmailPassword } = await import(
        '@/lib/auth/emailAuth'
      );
      if (create) {
        await createEmailPasswordAccount(trimmedEmail, password);
      } else {
        await signInWithEmailPassword(trimmedEmail, password);
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
      className="fixed inset-0 z-[60] flex min-h-0 flex-col bg-true-surface"
    >
      <header className="flex shrink-0 items-center justify-end px-4 pt-safe">
        {mandatory ? null : (
          <button
            type="button"
            onClick={closeAuthScreen}
            className={`rounded-full p-2 text-brand-muted transition-colors hover:bg-brand-primary/5 hover:text-brand-primary ${CHROME_FOCUS}`}
            aria-label="Close"
          >
            <CloseIcon size={20} />
          </button>
        )}
      </header>

      {/* Scrollable so Test login is reachable on short screens (was clipped by justify-center). */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-safe">
        <div className="mx-auto flex w-full max-w-md flex-col py-6 sm:py-10">
          <div className="flex flex-col items-center text-center">
            <BrandMark size={56} />
            <h1 className="mt-5 text-2xl font-semibold text-brand-primary">{copy.title}</h1>
            <p className="mt-2 text-sm text-brand-muted">{copy.subtitle}</p>
          </div>

          {deletedAccountCleanup?.pending ? (
            deletedAccountCleanup.failed ? (
              <div
                role="alert"
                data-testid="deleted-account-cleanup-notice"
                className={`mt-5 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-left text-sm ${ERROR_ALERT}`}
              >
                <p className="min-w-0 flex-1">{DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE}</p>
                <button
                  type="button"
                  onClick={deletedAccountCleanup.onRetry}
                  disabled={deletedAccountCleanup.busy}
                  className={`shrink-0 rounded-full border border-brand-outline/50 bg-brand-primary/10 px-4 py-2 text-sm font-semibold text-brand-primary transition-colors hover:bg-brand-primary/15 disabled:cursor-not-allowed disabled:opacity-50 ${CHROME_FOCUS}`}
                >
                  Retry
                </button>
              </div>
            ) : (
              <div
                role="status"
                data-testid="deleted-account-cleanup-notice"
                className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-note border border-brand-outline/50 bg-brand-primary/5 px-4 py-3 text-left text-sm text-brand-secondary"
              >
                <p className="min-w-0 flex-1">
                  Removing a deleted account’s saved copy from this browser…
                </p>
                <button
                  type="button"
                  onClick={deletedAccountCleanup.onRetry}
                  disabled={deletedAccountCleanup.busy}
                  className={`shrink-0 rounded-full border border-brand-outline/50 bg-brand-primary/10 px-4 py-2 text-sm font-semibold text-brand-primary transition-colors hover:bg-brand-primary/15 disabled:cursor-not-allowed disabled:opacity-50 ${CHROME_FOCUS}`}
                >
                  {deletedAccountCleanup.busy ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            )
          ) : null}

          {mandatory ? null : (
            <>
              <ul className="mt-6 space-y-3">
                {FEATURES.map(({ icon: Icon, text }) => (
                  <li key={text} className="flex items-start gap-3 text-sm text-brand-secondary">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-brand-primary">
                      <Icon size={16} />
                    </span>
                    <span className="pt-1">{text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="mt-6 space-y-4">
            {mandatory ? (
              <>
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => useAuthStore.getState().enterGuestMode()}
                    disabled={loading || codeBusy}
                    className={`w-full rounded-note bg-brand-primary px-4 py-3 text-sm font-semibold text-true-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${CHROME_FOCUS}`}
                  >
                    Continue without an account
                  </button>
                  <p className="text-center text-xs leading-relaxed text-brand-muted">
                    Notes stay on this device only and aren&apos;t backed up. If you sign in later,
                    you choose whether to add them to your account.
                  </p>
                </div>
                <div className="relative flex items-center gap-3 py-1">
                  <div className="h-px flex-1 bg-brand-outline/40" />
                  <span className="text-chrome-label">or sync across devices</span>
                  <div className="h-px flex-1 bg-brand-outline/40" />
                </div>
              </>
            ) : null}

            <EmailCodeSignIn
              submitLabel="Sign in"
              onBusyChange={setCodeBusy}
              sendVariant={mandatory ? 'secondary' : 'primary'}
            />

            {testLoginBuildEnabled ? (
              <>
                <div className="relative flex items-center gap-3 py-1">
                  <div className="h-px flex-1 bg-brand-outline/40" />
                  <span className="text-chrome-label">or</span>
                  <div className="h-px flex-1 bg-brand-outline/40" />
                </div>

                <form
                  className="space-y-3 rounded-note border border-brand-outline/70 bg-true-surface-variant/40 p-4"
                  data-testid="test-login"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    const email = String(data.get('email') ?? '');
                    const password = String(data.get('password') ?? '');
                    void handleTestSignIn(false, email, password);
                  }}
                >
                  <p className="text-center text-sm font-semibold text-brand-primary">Test login</p>
                  <p className="text-center text-xs text-brand-muted">
                    Use any email + password (min 6 characters). Create once, then Sign in.
                  </p>
                  <label className="block text-left text-xs font-medium text-brand-muted" htmlFor="test-login-email">
                    Email
                  </label>
                  <input
                    id="test-login-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    placeholder="test@example.com"
                    defaultValue={testEmail}
                    required
                    className={`w-full rounded-note ${FIELD_BORDER} bg-true-surface px-3 py-2.5 text-sm text-brand-primary ${INPUT_FOCUS}`}
                  />
                  <label className="block text-left text-xs font-medium text-brand-muted" htmlFor="test-login-password">
                    Password
                  </label>
                  <input
                    id="test-login-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 6 characters"
                    defaultValue={testPassword}
                    minLength={6}
                    required
                    className={`w-full rounded-note ${FIELD_BORDER} bg-true-surface px-3 py-2.5 text-sm text-brand-primary ${INPUT_FOCUS}`}
                  />
                  <div className="flex gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 rounded-note bg-brand-primary px-3 py-2.5 text-sm font-semibold text-true-surface disabled:opacity-50"
                    >
                      {loading ? 'Working…' : 'Sign in'}
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={(e) => {
                        const form = e.currentTarget.form;
                        if (!form) return;
                        const data = new FormData(form);
                        void handleTestSignIn(
                          true,
                          String(data.get('email') ?? ''),
                          String(data.get('password') ?? ''),
                        );
                      }}
                      className="flex-1 rounded-note border border-brand-outline/50 px-3 py-2.5 text-sm font-semibold text-brand-primary disabled:opacity-50"
                    >
                      {loading ? 'Working…' : 'Create account'}
                    </button>
                  </div>
                  {error ? (
                    <p className={`${ERROR_ALERT} px-3 py-2 text-center text-sm`}>
                      {error}
                    </p>
                  ) : null}
                </form>
              </>
            ) : null}

            {mandatory ? null : (
              <button
                type="button"
                onClick={closeAuthScreen}
                className="w-full rounded-note border border-brand-outline/50 px-4 py-3 text-sm font-semibold text-brand-primary transition-colors hover:bg-brand-primary/5"
              >
                Continue without an account
              </button>
            )}
          </div>

          <p className="mt-6 pb-8 text-center text-xs leading-relaxed text-brand-muted">
            By continuing, you agree that notes you choose to sync are stored in your{' '}
            Notelikeus cloud account under your
            signed-in identity.
          </p>
        </div>
      </div>
    </div>
  );
}

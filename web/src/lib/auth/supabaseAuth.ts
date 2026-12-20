import { isAuthRetryableFetchError, type AuthChangeEvent, type Session } from '@supabase/supabase-js';
import { clearLocalUserData } from '@/lib/bootstrap';
import type { AuthUser } from '@/lib/auth/authUser';
import { authUserFromSupabase } from '@/lib/auth/authUser';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { getSupabaseClient } from '@/lib/supabase/client';
import { captureOwnerScope } from '@/lib/local/ownerScope';

export function initSupabaseAuthListener(
  /** `ended` is set with a null user when the session is gone, not merely unreachable. */
  onUser: (user: AuthUser | null, ended?: boolean) => void,
): () => void {
  const client = getSupabaseClient();

  const applySession = (session: Session | null, ended = false) => {
    onUser(session?.user ? authUserFromSupabase(session.user) : null, ended && !session?.user);
  };

  void client.auth
    .getSession()
    .then(({ data, error }) => {
      if (error) {
        console.warn('[Notelikeus] Supabase session restore failed:', error.message);
        // Offline, the stored session stays and is refreshed later; any other refusal ends it.
        applySession(null, !isAuthRetryableFetchError(error));
        return;
      }
      applySession(data.session, true);
    })
    .catch((error: unknown) => {
      console.warn('[Notelikeus] Supabase session restore failed:', error);
      applySession(null);
    });

  const {
    data: { subscription },
  } = client.auth.onAuthStateChange((event: AuthChangeEvent, session) => {
    applySession(session, event === 'SIGNED_OUT');
  });

  return () => subscription.unsubscribe();
}

import { markGuestAdoptionIntent, clearGuestAdoptionIntent } from '@/lib/local/guestAdoptionIntent';
import { useAuthStore } from '@/store/authStore';

/**
 * Completes a PKCE `?code=` redirect when the page loads from a Supabase auth email link.
 *
 * Sign-in itself is by typed one-time code, but this stays: with `flowType: 'pkce'` any auth email
 * that still carries a link (a template left at `{{ .ConfirmationURL }}`, a signup confirmation,
 * an email change or recovery) lands back here with `?code=` and must be exchanged.
 */
export async function completeSupabaseOAuthRedirect(): Promise<void> {
  const client = getSupabaseClient();
  const url = new URL(window.location.href);

  const errorParam = url.searchParams.get('error') || url.searchParams.get('error_description');
  if (errorParam) {
    clearGuestAdoptionIntent();
    url.searchParams.delete('error');
    url.searchParams.delete('error_code');
    url.searchParams.delete('error_description');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    throw new Error(errorParam);
  }

  const code = url.searchParams.get('code');
  if (!code) return;

  try {
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (error) {
      clearGuestAdoptionIntent();
      throw error;
    }
  } catch (err) {
    clearGuestAdoptionIntent();
    throw err;
  } finally {
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
  }
}

/**
 * Emails a one-time sign-in code. Creates the account on first use.
 *
 * No `emailRedirectTo`: the user types the code back into the app, so the email does not need to
 * carry a link. The Supabase "Magic Link" and "Confirm signup" email templates must include
 * `{{ .Token }}` for the code to reach the user.
 */
export async function sendEmailSignInCodeSupabase(
  email: string,
  captchaToken?: string,
): Promise<void> {
  const { error } = await getSupabaseClient().auth.signInWithOtp({
    email: email.trim(),
    options: captchaToken ? { shouldCreateUser: true, captchaToken } : { shouldCreateUser: true },
  });
  if (error) throw error;
}

/** Verifies the code sent by [sendEmailSignInCodeSupabase] and starts the session. */
export async function verifyEmailSignInCodeSupabase(email: string, code: string): Promise<void> {
  const wasGuest = useAuthStore.getState().guestMode;
  if (wasGuest) {
    markGuestAdoptionIntent('email-code');
  }
  try {
    const { error } = await getSupabaseClient().auth.verifyOtp({
      email: email.trim(),
      token: code.trim(),
      type: 'email',
    });
    if (error) {
      if (wasGuest) clearGuestAdoptionIntent();
      throw error;
    }
  } catch (error) {
    if (wasGuest) clearGuestAdoptionIntent();
    throw error;
  }
}

export async function signInWithEmailPasswordSupabase(
  email: string,
  password: string,
): Promise<void> {
  const wasGuest = useAuthStore.getState().guestMode;
  if (wasGuest) {
    markGuestAdoptionIntent('password');
  }
  try {
    const { error } = await getSupabaseClient().auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) {
      if (wasGuest) clearGuestAdoptionIntent();
      throw error;
    }
  } catch (error) {
    if (wasGuest) clearGuestAdoptionIntent();
    throw error;
  }
}

export async function createEmailPasswordAccountSupabase(
  email: string,
  password: string,
): Promise<void> {
  const wasGuest = useAuthStore.getState().guestMode;
  if (wasGuest) {
    markGuestAdoptionIntent('signup');
  }
  try {
    const client = getSupabaseClient();
    const trimmed = email.trim();
    const { error } = await client.auth.signUp({ email: trimmed, password });
    if (error?.message?.includes('already registered')) {
      await signInWithEmailPasswordSupabase(trimmed, password);
      return;
    }
    if (error) {
      if (wasGuest) clearGuestAdoptionIntent();
      throw error;
    }
  } catch (error) {
    if (wasGuest) clearGuestAdoptionIntent();
    throw error;
  }
}

/**
 * Ends the session of an account that no longer exists. Local scope, because there is no server
 * session left worth revoking and this must not fail for want of a network: the account is gone
 * whether or not the server can be reached.
 */
export async function endDeletedAccountSessionSupabase(ownerId = useAuthStore.getState().user?.uid): Promise<void> {
  if (!ownerId || useAuthStore.getState().user?.uid !== ownerId) return;
  // Owner/epoch capture: a stale cleanup for A must never sign out a different account that took
  // over the browser while the deleted-account flow was in flight.
  const scope = captureOwnerScope();
  if (scope.ownerId !== ownerId || !scope.isActive()) return;
  // The Supabase session is shared by every tab, while this tab's store can lag behind another
  // tab signing out and signing in as B. Verify what the shared session actually belongs to
  // before `signOut({ scope: 'local' })`, which would otherwise clear B's session from storage
  // and land B on the sign-in gate at the next reload. Another account's session, or an already
  // empty one, is left exactly as it is.
  const { data, error } = await getSupabaseClient().auth.getSession();
  if (error) throw error;
  if ((data.session?.user?.id ?? null) !== ownerId) return;
  // The account can change while the session is read; re-check before acting on the shared state.
  if (!scope.isActive()) return;
  clearGuestAdoptionIntent();
  await getSupabaseClient().auth.signOut({ scope: 'local' });
  if (useAuthStore.getState().user && useAuthStore.getState().user?.uid !== ownerId) return;
  stopNotesRealtimeSync();
  clearLocalUserData();
}

/**
 * Signs this browser out. Local scope (SEC-07): the server still revokes this session's refresh
 * token, but the account's sessions on the user's other devices stay signed in, as they do when
 * Windows and Android sign out (SEC-01). supabase-js's default, `global`, signed every device out.
 */
export async function signOutSupabase(): Promise<void> {
  const scope = captureOwnerScope();
  clearGuestAdoptionIntent();
  const { error } = await getSupabaseClient().auth.signOut({ scope: 'local' });
  if (error) throw error;
  if (!scope.isActive() && (useAuthStore.getState().user || useAuthStore.getState().guestMode)) return;
  stopNotesRealtimeSync();
  clearLocalUserData();
}

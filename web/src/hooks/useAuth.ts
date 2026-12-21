import { useEffect } from 'react';
import type { AuthUser } from '@/lib/auth/authUser';
import { formatAuthError } from '@/lib/auth/authErrors';
import { clearLocalUserData } from '@/lib/bootstrap';
import { markGuestAdoptionIntent, clearGuestAdoptionIntent } from '@/lib/local/guestAdoptionIntent';
import { hadSessionLastLoad, forgetSignedIn, rememberSignedIn } from '@/lib/auth/sessionHint';
import { shouldStartSupabaseAuthOnBoot } from '@/lib/auth/supabaseAuthBoot';
import { setAuthoritativeReminderOwner } from '@/lib/reminders/reminderScheduler';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';

function handleAuthUser(nextUser: AuthUser | null, ended: boolean, signedInLastLoad: boolean): void {
  const previousUser = useAuthStore.getState().user;
  const wasGuest = useAuthStore.getState().guestMode;
  let ownerTransition: { shouldCommit: boolean; ownerKey: string | null } = {
    shouldCommit: false,
    ownerKey: null,
  };
  if (nextUser) {
    if (wasGuest) {
      markGuestAdoptionIntent('auth-transition');
      clearLocalUserData();
      useAuthStore.getState().exitGuestMode();
      ownerTransition = { shouldCommit: true, ownerKey: nextUser.uid };
    } else if (!previousUser || previousUser.uid !== nextUser.uid) {
      // Signed-in boot or account switch A -> B: establish authoritative owner & sweep prior owner.
      ownerTransition = { shouldCommit: true, ownerKey: nextUser.uid };
    }
    rememberSignedIn();
  } else {
    forgetSignedIn();
    clearGuestAdoptionIntent();
    if (previousUser) {
      clearLocalUserData();
      ownerTransition = { shouldCommit: true, ownerKey: null };
    } else if (ended && signedInLastLoad && !wasGuest) {
      // A session revoked while the app was closed leaves that account's reminders armed in the
      // service worker, and no note list is ever loaded to replace them (NEW-09).
      ownerTransition = { shouldCommit: true, ownerKey: null };
    }
  }
  // Update store before committing authoritative reminder owner so live-owner verification sees
  // the new auth state immediately.
  useAuthStore.setState((state) => {
    if (state.user?.uid === nextUser?.uid && state.isReady) {
      return state;
    }
    return { user: nextUser, isReady: true };
  });
  if (ownerTransition.shouldCommit) {
    void setAuthoritativeReminderOwner(ownerTransition.ownerKey);
  }
}

let authStart: Promise<void> | null = null;
let stopAuthListener: (() => void) | undefined;

/** Loads supabase-js and starts the session listener. Safe to call more than once. */
export function ensureSupabaseAuthStarted(): Promise<void> {
  authStart ??= (async () => {
    // Read before the listener's first answer forgets it.
    const signedInLastLoad = hadSessionLastLoad();
    const { completeSupabaseOAuthRedirect, initSupabaseAuthListener } = await import(
      '@/lib/auth/supabaseAuth'
    );
    try {
      await completeSupabaseOAuthRedirect();
    } catch (error) {
      clearGuestAdoptionIntent();
      useToastStore.getState().show(formatAuthError(error), 'error');
    }
    stopAuthListener = initSupabaseAuthListener((user, ended = false) =>
      handleAuthUser(user, ended, signedInLastLoad),
    );
  })();
  return authStart;
}

/** Mount once in App — registers the only auth listener (Supabase) when a session is likely. */
export function useAuthSync() {
  useEffect(() => {
    if (!shouldStartSupabaseAuthOnBoot(hadSessionLastLoad(), window.location.search)) {
      if (useAuthStore.getState().guestMode) {
        void setAuthoritativeReminderOwner('guest');
      }
      useAuthStore.setState((state) => (state.isReady ? state : { ...state, isReady: true }));
      return;
    }
    let cancelled = false;
    void ensureSupabaseAuthStarted().then(() => {
      if (cancelled) {
        stopAuthListener?.();
        stopAuthListener = undefined;
        authStart = null;
      }
    });
    return () => {
      cancelled = true;
      stopAuthListener?.();
      stopAuthListener = undefined;
      authStart = null;
    };
  }, []);
}

/** Read auth state. Does not register listeners. */
export function useAuthListener(): {
  user: AuthUser | null;
  userId: string | null;
  isReady: boolean;
  isGuest: boolean;
} {
  const user = useAuthStore((state) => state.user);
  const isReady = useAuthStore((state) => state.isReady);
  const isGuest = useAuthStore((state) => state.guestMode);

  return {
    user,
    userId: user?.uid ?? null,
    isReady,
    isGuest,
  };
}

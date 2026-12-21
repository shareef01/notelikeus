import { create } from 'zustand';
import type { AuthUser } from '@/lib/auth/authUser';
import { clearLocalUserData, clearPendingDeletions } from '@/lib/bootstrap';
import { clearGuestAdoptionIntent } from '@/lib/local/guestAdoptionIntent';
import { forgetGuestMode, rememberGuestMode, wasGuestLastLoad } from '@/lib/auth/sessionHint';
import { loadLastMergedUserId } from '@/lib/notes/lastMergedUser';
import { setAuthoritativeReminderOwner } from '@/lib/reminders/reminderScheduler';

interface AuthState {
  user: AuthUser | null;
  isReady: boolean;
  /**
   * Try-out mode: the app runs without an account. Guest notes are not throwaway — they persist
   * in IndexedDB under their own owner namespace, so they survive a reload like any other note,
   * and the mode itself is remembered (`rememberGuestMode`) so a reload opens them directly.
   */
  guestMode: boolean;
  setUser: (user: AuthUser | null) => void;
  setReady: (ready: boolean) => void;
  enterGuestMode: () => void;
  exitGuestMode: () => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isReady: false,
  // Restored without enterGuestMode's clean-up: that ran when the guest first chose this mode, and
  // re-running it on every reload would wipe the guest's own labels and tombstones.
  guestMode: wasGuestLastLoad(),
  setUser: (user) =>
    set((state) => {
      if (state.user?.uid === user?.uid) return state;
      return { user };
    }),
  setReady: (isReady) =>
    set((state) => {
      if (state.isReady === isReady) return state;
      return { isReady };
    }),
  enterGuestMode: () => {
    clearGuestAdoptionIntent();
    // Guest IndexedDB is a separate owner namespace, but labels and tombstones
    // lived in un-namespaced localStorage — a prior account's labels would otherwise
    // appear in guest filters, and in-memory notes would flash until guest bootstrap.
    clearLocalUserData();
    // Guest is a different namespace, so a signed-in account's pending deletions must not follow
    // the user into it — and guest deletes never record tombstones to begin with. They are put
    // aside under the account they belong to, not dropped (AUDIT-004).
    clearPendingDeletions(loadLastMergedUserId());
    rememberGuestMode();
    set({ guestMode: true });
    // Authoritatively transition reminder ownership to guest and sweep departing account (P4-SEC-001-A).
    void setAuthoritativeReminderOwner('guest');
  },
  exitGuestMode: () => {
    forgetGuestMode();
    set((state) => (state.guestMode ? { guestMode: false } : state));
  },
  reset: () => {
    clearGuestAdoptionIntent();
    forgetGuestMode();
    set({ user: null, isReady: false, guestMode: false });
  },
}));

export function selectUserId(state: AuthState): string | null {
  return state.user?.uid ?? null;
}

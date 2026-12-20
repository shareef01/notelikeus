import { useEffect, useRef } from 'react';
import { clearLocalUserDataForAccountSwitch } from '@/lib/bootstrap';
import { NotesDatabaseOutdatedError } from '@/lib/local/idb';
import { hydrateIndexedDbFromRemote, loadLocalNotesIntoStore } from '@/lib/local/hydrateFromRemote';
import { getGuestAdoptionOffer } from '@/lib/local/guestAdoptionOffer';
import { isAccountDeletedError } from '@/lib/supabase/deleteAccount';
import { useGuestAdoptionStore } from '@/store/guestAdoptionStore';
import { migrateLegacyLocalNotes } from '@/lib/notes/legacyLocalMigration';
import { isDeletedAccountCleanupPending } from '@/lib/notes/deletedAccountCleanup';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import {
  loadLastMergedUserId,
  saveLastMergedUserId,
} from '@/lib/notes/lastMergedUser';
import { restorePendingDeletions } from '@/lib/notes/pendingDeletionStash';
import { formatUnknownError } from '@/lib/errors/formatUnknownError';
import {
  endSessionOfDeletedAccount,
  startNotesRealtimeSync,
  stopNotesRealtimeSync,
} from '@/lib/notes/notesSyncService';
import { useAuthStore, selectUserId } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { rememberSignedIn } from '@/lib/auth/sessionHint';

/**
 * Signed-in notes sync: IndexedDB is the durable local store; remote is Supabase.
 * On first sign-in for an owner namespace, hydrate IndexedDB from a full remote snapshot, then
 * attach Realtime which triggers revision-aware pulls into IndexedDB.
 */
export function useNotesSync(enabled: boolean) {
  const userId = useAuthStore(selectUserId);
  const isAuthReady = useAuthStore((state) => state.isReady);
  const bootstrappedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !isAuthReady) return;

    if (!userId) {
      bootstrappedRef.current = null;
      useGuestAdoptionStore.getState().close();
      stopNotesRealtimeSync();
      return;
    }

    let cancelled = false;

    const bootstrap = async () => {
      // A reload after an unfinished deleted-account cleanup must fail closed: finish removing the
      // deleted account's copy instead of hydrating or loading its notes back into the library.
      if (isDeletedAccountCleanupPending(userId)) {
        useNotesStore.getState().setStatus('loading');
        await endSessionOfDeletedAccount(userId);
        if (cancelled) return;
        const state = useNotesStore.getState();
        const currentOwner = resolveOwnerId();
        if (
          state.status === 'loading' &&
          state.error == null &&
          (currentOwner === null || currentOwner === userId)
        ) {
          state.setStatus('ready');
        }
        return;
      }
      if (bootstrappedRef.current !== userId) {
        const lastMerged = loadLastMergedUserId();
        if (lastMerged != null && lastMerged !== userId) {
          await clearLocalUserDataForAccountSwitch(lastMerged);
          // The account-switch wipe clears the session hint as part of clearLocalUserData, but
          // this account is signed in right now. Without restoring it the next reload skips
          // Supabase auth startup and shows the sign-in gate over a valid stored session (QA3-01).
          if (useAuthStore.getState().user?.uid === userId) rememberSignedIn();
        } else {
          useNotesStore.getState().setNotes([]);
        }
        // Deletions this account made before another account or guest mode took over (AUDIT-004).
        // Before the first snapshot, so the notes they delete are not pulled back from the cloud.
        restorePendingDeletions(userId);
        useNotesStore.getState().setStatus('loading');

        await migrateLegacyLocalNotes(userId);
        if (cancelled) return;


        // The remote snapshot is the only step here that can fail for a reason the device could
        // ride out. IndexedDB already holds this account's notes on every run after the first, so
        // an unreachable cloud must degrade to "showing your local copy" rather than to an error
        // screen over data that is sitting right there — and realtime still attaches below, so a
        // recovered connection fixes it without the user doing anything.
        try {
          await hydrateIndexedDbFromRemote(userId);
          if (cancelled) return;
          useNotesStore.getState().clearSyncError();
          saveLastMergedUserId(userId);
          bootstrappedRef.current = userId;
        } catch (error: unknown) {
          if (cancelled) return;
          // The account was deleted on another device. A reload is a sync too: end this device's
          // session and drop its copy now, rather than showing the deleted account's notes until
          // a later focus/online trigger happens to reconcile (the deletion contract promises the
          // other devices clear "the next time they sync").
          if (isAccountDeletedError(error)) {
            await endSessionOfDeletedAccount(userId);
            if (cancelled) return;
            const state = useNotesStore.getState();
            const currentOwner = resolveOwnerId();
            if (
              state.status === 'loading' &&
              state.error == null &&
              (currentOwner === null || currentOwner === userId)
            ) {
              state.setStatus('ready');
            }
            return;
          }
          console.warn('[Notelikeus] Remote notes hydration failed:', error);
          useNotesStore
            .getState()
            .setSyncError(formatUnknownError(error, 'Could not sync notes. Please try again.'));
          // Not marked bootstrapped and lastMergedUserId not saved: the snapshot never landed, so
          // the next start must try it again rather than treat this session as hydrated.
          await loadLocalNotesIntoStore(userId);
          if (cancelled) return;
        }
      } else {
        await loadLocalNotesIntoStore(userId);
      }
      if (useNotesStore.getState().status === 'loading') {
        useNotesStore.getState().setStatus('ready');
      }
      startNotesRealtimeSync(userId);
      // Wait until the account's initial local/cloud snapshot is loaded before allowing import.
      void getGuestAdoptionOffer(userId).then((offer) => {
        if (!cancelled && offer) useGuestAdoptionStore.getState().ask(userId, offer);
      }).catch((error: unknown) => {
        console.warn('[Notelikeus] Could not check for guest notes:', error);
      });
    };

    // Everything that reaches here failed a *local* step — the account-switch wipe, the legacy
    // migration, or reading IndexedDB. There is nothing on the device to fall back to, so this is
    // the blocking error; cloud trouble is handled above and never lands here.
    void bootstrap().catch((error: unknown) => {
      if (cancelled) return;
      console.error('[Notelikeus] Notes sync startup failed:', error);
      useNotesStore
        .getState()
        .setError(formatUnknownError(error, 'Could not load your notes on this device.'), {
            needsReload: error instanceof NotesDatabaseOutdatedError,
          });
    });

    return () => {
      cancelled = true;
      const adoption = useGuestAdoptionStore.getState();
      if (adoption.pending?.userId === userId) adoption.close();
      stopNotesRealtimeSync();
    };
  }, [enabled, isAuthReady, userId]);
}

import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { hydrateIndexedDbFromRemote, loadLocalNotesIntoStore } from '@/lib/local/hydrateFromRemote';
import { formatUnknownError } from '@/lib/errors/formatUnknownError';
import { isDeletedAccountCleanupPending } from '@/lib/notes/deletedAccountCleanup';
import {
  endSessionOfDeletedAccount,
  startNotesRealtimeSync,
  stopNotesRealtimeSync,
} from '@/lib/notes/notesSyncService';
import { isAccountDeletedError } from '@/lib/supabase/deleteAccount';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';

/**
 * Re-attempts notes load without wiping local IndexedDB data.
 *
 * Reloads the durable local mirror first so the user keeps what is already on device,
 * then restarts remote sync when signed in.
 *
 * The two halves fail differently and are reported differently. A local read that throws is
 * blocking — there is nothing to show. A cloud step that throws is not: the local notes loaded a
 * moment ago are still on screen and still editable, so it becomes the non-blocking banner and the
 * next successful sync clears it.
 */
export async function retryNotesLoad(): Promise<void> {
  const store = useNotesStore.getState();
  store.clearError();
  store.clearSyncError();
  store.setStatus('loading');

  const ownerId = resolveOwnerId();
  const signedIn = Boolean(useAuthStore.getState().user);

  // Another device deleted this account and a previous cleanup did not finish. Fail closed:
  // never load its notes back from this device or the cloud. Retry finishes removing them, and
  // the cleanup itself either signs out or leaves the blocking error visible and recoverable.
  if (ownerId && signedIn && isDeletedAccountCleanupPending(ownerId)) {
    await endSessionOfDeletedAccount(ownerId);
    const state = useNotesStore.getState();
    const currentOwner = resolveOwnerId();
    if (
      state.status === 'loading' &&
      state.error == null &&
      (currentOwner === null || currentOwner === ownerId)
    ) {
      state.setStatus('ready');
    }
    return;
  }

  try {
    if (!ownerId) {
      store.setStatus('ready');
      return;
    }

    await loadLocalNotesIntoStore(ownerId);
  } catch (error: unknown) {
    console.error('[Notelikeus] Notes load retry failed:', error);
    useNotesStore
      .getState()
      .setError(formatUnknownError(error, 'Could not load notes. Please try again.'));
    return;
  }

  if (signedIn && ownerId) {
    try {
      stopNotesRealtimeSync();
      await hydrateIndexedDbFromRemote(ownerId);
      startNotesRealtimeSync(ownerId);
    } catch (error: unknown) {
      if (isAccountDeletedError(error)) {
        await endSessionOfDeletedAccount(ownerId);
        const state = useNotesStore.getState();
        const currentOwner = resolveOwnerId();
        if (
          state.status === 'loading' &&
          state.error == null &&
          (currentOwner === null || currentOwner === ownerId)
        ) {
          state.setStatus('ready');
        }
        return;
      }
      console.warn('[Notelikeus] Notes cloud sync retry failed:', error);
      useNotesStore
        .getState()
        .setSyncError(formatUnknownError(error, 'Could not sync notes. Please try again.'));
      // Realtime is still worth attaching: it is the path that recovers on its own once the
      // connection comes back, and it cannot make the already-loaded local notes any worse.
      startNotesRealtimeSync(ownerId);
    }
  }

  if (useNotesStore.getState().status === 'loading' && resolveOwnerId() === ownerId) {
    useNotesStore.getState().setStatus('ready');
  }
}

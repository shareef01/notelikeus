import { clearLocalUserData } from '@/lib/bootstrap';
import { discardPendingDeletionsForOwner } from '@/lib/notes/pendingDeletionStash';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { useUiStore } from '@/store/uiStore';

/**
 * Fails closed for a deleted account: stops its live sync, closes an editor showing its words and
 * wipes the in-memory copy before any IndexedDB cleanup starts.
 *
 * Callers only invoke this while the deleted account is still the active owner, so another
 * account's screen, notes and session are never touched. The caller has already recorded the
 * pending cleanup marker, which also stops an editor's unmount flush from writing the draft back.
 */
export function hideDeletedAccountLocally(ownerId: string, stopRealtime: () => void): void {
  stopRealtime();
  // Closing the editor before clearing the stores keeps its words off screen.
  useUiStore.getState().closeEditor();
  clearLocalUserData();
  useTombstoneStore.getState().reset();
  discardPendingDeletionsForOwner(ownerId);
  // Hold the loading state (not the empty-library state) until cleanup either signs out or fails
  // with a visible, recoverable error.
  useNotesStore.getState().setStatus('loading');
}

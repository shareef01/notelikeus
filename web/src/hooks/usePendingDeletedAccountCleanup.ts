import { useEffect } from 'react';
import { retryPendingDeletedAccountCleanups } from '@/lib/notes/notesSyncService';
import { useAuthStore, selectUserId } from '@/store/authStore';

/**
 * Finishes deleted-account cleanups that were interrupted (F11).
 *
 * Runs once auth is ready — including on the sign-in gate, where the deleted account's session
 * was revoked or already gone, and for another account or guest mode. The cleanup itself is
 * owner/id and epoch scoped: it removes only the pending owners' rows and markers, and never
 * touches the active account's data, session or screen.
 */
export function usePendingDeletedAccountCleanup(): void {
  const isAuthReady = useAuthStore((state) => state.isReady);
  const userId = useAuthStore(selectUserId);
  useEffect(() => {
    if (!isAuthReady) return;
    void retryPendingDeletedAccountCleanups();
  }, [isAuthReady, userId]);
}

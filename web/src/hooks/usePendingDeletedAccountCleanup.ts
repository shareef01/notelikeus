import { useCallback, useEffect, useRef, useState } from 'react';
import { pendingDeletedAccountCleanups } from '@/lib/notes/deletedAccountCleanup';
import { retryPendingDeletedAccountCleanups } from '@/lib/notes/notesSyncService';
import { useAuthStore, selectUserId } from '@/store/authStore';

export interface PendingDeletedAccountCleanupState {
  /** True while this browser still owes a deleted account's local copy a removal. */
  pending: boolean;
  /** True while a cleanup pass is running (the gate's Retry is disabled meanwhile). */
  busy: boolean;
  /** True when the latest pass failed and left its marker queued for retry. */
  failed: boolean;
  /** Runs the owner-scoped cleanup pass again (the sign-in gate's Retry action). */
  retry: () => Promise<void>;
}

/**
 * Finishes deleted-account cleanups that were interrupted (F11).
 *
 * Runs once auth is ready — including on the sign-in gate, where the deleted account's session
 * was revoked or already gone, and for another account or guest mode. The cleanup itself is
 * owner/id and epoch scoped: it removes only the pending owners' rows and markers, and never
 * touches the active account's data, session or screen.
 *
 * The returned state lets the sign-in gate show a durable pending cleanup (the ToastHost that
 * normally displays its outcome lives in the signed-in shell, not on the gate) with a working
 * Retry. Failure details are rendered inline on the gate, so its sweep does not also raise the
 * duplicate failure toast (QA3-03 / G-P3-03).
 */
export function usePendingDeletedAccountCleanup(): PendingDeletedAccountCleanupState {
  const isAuthReady = useAuthStore((state) => state.isReady);
  const userId = useAuthStore(selectUserId);
  const [pending, setPending] = useState(() => pendingDeletedAccountCleanups().length > 0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const retry = useCallback(async (): Promise<void> => {
    const running = inFlightRef.current;
    if (running) return running;
    const work = (async () => {
      if (pendingDeletedAccountCleanups().length === 0) {
        if (mountedRef.current) {
          setPending(false);
          setFailed(false);
        }
        return;
      }
      if (mountedRef.current) {
        setPending(true);
        setBusy(true);
        setFailed(false);
      }
      try {
        const result = await retryPendingDeletedAccountCleanups({ notifyFailure: false });
        if (mountedRef.current) setFailed(result.failed > 0);
      } catch {
        // The pass itself should not reject (per-owner failures are outcomes), but if it does the
        // marker is still queued: keep the failure visible and recoverable through Retry.
        if (mountedRef.current) setFailed(true);
      } finally {
        if (mountedRef.current) {
          setBusy(false);
          setPending(pendingDeletedAccountCleanups().length > 0);
        }
      }
    })();
    inFlightRef.current = work;
    try {
      await work;
    } finally {
      if (inFlightRef.current === work) inFlightRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isAuthReady) return;
    // Pick up any marker written before this mount (or while a previous account was active).
    setPending(pendingDeletedAccountCleanups().length > 0);
    void retry();
  }, [isAuthReady, userId, retry]);

  return { pending, busy, failed, retry };
}

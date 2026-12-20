import { recordSyncFailure, recordSyncSuccess } from '@/lib/diagnostics/collectDiagnostics';
import { authoredContentDigest } from '@/lib/notes/conflictResolution';
import { useToastStore } from '@/store/toastStore';
import { categorizeSyncError } from '@/lib/diagnostics/diagnosticsReport';
import { formatUnknownError } from '@/lib/errors/formatUnknownError';
import { isAccountDeletedError } from '@/lib/supabase/deleteAccount';
import { isNoteLimitError, noteLimitMessage } from '@/lib/supabase/noteLimits';
import { deleteNote, hasPendingPush, putNotes } from '@/lib/local/notesLocalRepository';
import { notesContentEqual } from '@/lib/notes/noteEquality';
import { shouldUploadOverRemote } from '@/lib/notes/remoteMerge';
import { getRemoteNotesDataSource } from '@/lib/remote/remoteNotesDataSourceRegistry';
import { loadRevisionState, saveRevisionState } from '@/lib/supabase/revisionStore';
import { captureOwnerScope } from '@/lib/local/ownerScope';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { hideDeletedAccountLocally } from '@/lib/notes/deletedAccountVisibility';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  markDeletedAccountCleanupPending,
  pendingDeletedAccountCleanups,
} from '@/lib/notes/deletedAccountCleanup';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { Note } from '@/types/note';
import type { OwnerRevisionState } from '@/lib/supabase/revisionStore';

/** Notes deleted on this device must never come back from a stale/racy cloud copy.
 * Splits remote notes into what's safe to show and what to purge from the cloud. */
export function partitionTombstoned(remoteNotes: Note[], state: OwnerRevisionState): { live: Note[]; staleIds: string[] } {
  const isDeleted = useTombstoneStore.getState().isDeleted;
  const baselineRevisionById = useTombstoneStore.getState().baselineRevisionById;
  const live: Note[] = [];
  const staleIds: string[] = [];
  const restoredIds: string[] = [];
  const cloudWonIds: string[] = [];
  const digests = useTombstoneStore.getState().deletedDigestById;
  const cameBack: Note[] = [];
  for (const note of remoteNotes) {
    if (isDeleted(note.id)) {
      const baseline = baselineRevisionById[note.id];
      const remoteRevision = state.noteRevisions[note.id];
      const digest = digests[note.id];
      // Deleted here before this device knew the note's revision. The cloud copy may be deleted
      // at the revision now observed only because it still says exactly what the user deleted:
      // that is the decision they made. Anything else changed since, and the cloud wins.
      if (
        baseline == null &&
        digest != null &&
        remoteRevision != null &&
        digest === authoredContentDigest(note)
      ) {
        useTombstoneStore.getState().setVerifiedBaseline(note.id, remoteRevision);
        staleIds.push(note.id);
        continue;
      }
      // Missing baseline, or the cloud moved past the one the delete was made against: cloud wins.
      if (baseline == null || (remoteRevision != null && remoteRevision !== baseline)) {
        live.push(note);
        restoredIds.push(note.id);
        cloudWonIds.push(note.id);
        if (baseline != null || digest != null) cameBack.push(note);
      } else {
        staleIds.push(note.id);
      }
    } else {
      live.push(note);
    }
  }
  if (restoredIds.length > 0) {
    useTombstoneStore.getState().acknowledgeRestoredLiveNotes(restoredIds);
  }
  if (cloudWonIds.length > 0) {
    useTombstoneStore.getState().clearIds(cloudWonIds);
  }
  if (cameBack.length > 0) announceDeletedNotesCameBack(cameBack);
  return { live, staleIds };
}

/**
 * A delete this device made was overruled by a newer cloud version. That is the safe answer —
 * the other device's words are not destroyed — but it must not look like the delete failed.
 */
function announceDeletedNotesCameBack(notes: Note[]): void {
  const first = notes[0]?.title?.trim();
  const text =
    notes.length === 1
      ? `${first ? `"${first}"` : 'A note you deleted'} changed on another device, so it's back. Delete it again if you still don't need it.`
      : `${notes.length} notes you deleted changed on another device, so they're back.`;
  useToastStore.getState().show(text);
}

function purgeStaleCloudDocs(userId: string, staleIds: string[]): void {
  if (staleIds.length === 0) return;
  const baselines = useTombstoneStore.getState().baselineRevisionById;
  void Promise.all(staleIds.map((id) => getRemoteNotesDataSource().deleteNote(userId, id, baselines[id]))).catch((error: unknown) => {
    console.warn('[Notelikeus] Purging tombstoned cloud notes failed:', error);
  });
}

let unsubscribeRealtime: (() => void) | null = null;
let realtimeUserId: string | null = null;
/** Import holds snapshots so a stale listener cannot wipe notes that have not been uploaded yet. */
let realtimeApplyPaused = false;

/**
 * Drop incoming snapshots until {@link resumeRealtimeSnapshots}. The handler is synchronous,
 * so a callback cannot be paused mid-apply.
 */
export function pauseRealtimeSnapshots(): void {
  realtimeApplyPaused = true;
}

export function resumeRealtimeSnapshots(): void {
  realtimeApplyPaused = false;
}

/**
 * Subscribe emits whatever its in-memory map last held. Local saves update IndexedDB and the
 * UI store, not that map, so a later incremental emit can carry stale copies. Keep the live
 * local winner (and local-only notes the map never saw) unless a tombstone already removed them.
 */
function mergeIncomingWithLocal(userId: string, incoming: Note[]): Note[] {
  const isDeleted = useTombstoneStore.getState().isDeleted;
  const byId = new Map<string, Note>();
  for (const local of useNotesStore.getState().notes) {
    if (!isDeleted(local.id)) byId.set(local.id, local);
  }
  for (const remote of incoming) {
    if (isDeleted(remote.id)) continue;
    const local = byId.get(remote.id);
    // A local edit the cloud has not confirmed always stays; its push settles the conflict (F-06).
    if (local && hasPendingPush(userId, local.id)) continue;
    if (!local || !shouldUploadOverRemote(local, remote)) {
      byId.set(remote.id, remote);
    }
  }
  return Array.from(byId.values());
}

let lastMirrorWrite: Promise<void> | null = null;

export function waitForRealtimeMirrorWriteForTests(): Promise<void> {
  return lastMirrorWrite ?? Promise.resolve();
}

/**
 * Applies incoming remote notes with optimistic UI update and deterministic rollback if
 * IndexedDB persistence fails.
 */
function applyNotes(userId: string, incoming: Note[]): void {
  const merged = mergeIncomingWithLocal(userId, incoming);
  const isDeleted = useTombstoneStore.getState().isDeleted;
  const live = merged.filter((note) => !isDeleted(note.id));

  const prevNotes = useNotesStore.getState().notes;
  if (notesContentEqual(prevNotes, live)) {
    if (useNotesStore.getState().status !== 'ready') {
      useNotesStore.getState().setStatus('ready');
    }
    lastMirrorWrite = putNotes(userId, live).catch((error: unknown) => {
      console.warn('[Notelikeus] IndexedDB mirror write failed:', error);
    });
    return;
  }

  // Optimistic UI update
  useNotesStore.getState().setNotes(live);

  // Durable local mirror with deterministic rollback if persistence fails
  lastMirrorWrite = putNotes(userId, live).catch((error: unknown) => {
    console.warn('[Notelikeus] IndexedDB mirror write failed, rolling back:', error);
    if (useNotesStore.getState().notes === live) {
      useNotesStore.getState().setNotes(prevNotes);
    }
  });
}

/** Whether the in-memory store still holds notes that have not been deleted on this device. */
function storeHoldsLiveNotes(): boolean {
  const isDeleted = useTombstoneStore.getState().isDeleted;
  return useNotesStore.getState().notes.some((note) => !isDeleted(note.id));
}

let reconcileInFlight: Promise<void> | null = null;
let lastReconcileStartedAt = 0;
let lastSnapshotAppliedAt = 0;

const RECONCILE_MIN_INTERVAL_MS = 30_000;
const SNAPSHOT_FRESHNESS_WINDOW_MS = 15_000;

/** Cloud note IDs known from the last successful sync — drives delete-on-absence detection. */
let knownRemoteIds = new Set<string>();

/** Replaces the known-remote-id set with the complete cloud ID set from the latest sync result. */
function trackRemoteIds(userId: string, ids: string[]) {
  knownRemoteIds = new Set(ids);
  void saveRevisionState(userId, { knownCloudIds: ids }).catch((error: unknown) => {
    console.warn('[Notelikeus] Failed to persist known cloud ids:', error);
  });
}

/**
 * Safety net for the always-on write path in noteActions.ts. A save made while offline is
 * stored in IndexedDB and pushed on reconnect. Re-running the revision-aware merge on
 * reconnect/tab-refocus catches a newer remote edit instead of leaving a stale local flush
 * as the last writer.
 */
/**
 * Another device deleted this account: the server said so, so this browser's copy goes too.
 *
 * Owner/epoch scoped and fail-closed:
 * - When the deleted owner is the active one, its notes are hidden immediately (sync stopped, open
 *   editor closed, in-memory stores wiped) before any storage work, and a durable pending marker is
 *   recorded so a reload retries the cleanup instead of showing the deleted notes.
 * - Local removals are always scoped to [userId]'s own rows. A stale callback or in-flight retry
 *   for A that finishes after B took over only removes A's rows: it never clears B's screen, never
 *   ends B's session and never raises B's error.
 * - If the local removal fails, the failure is not swallowed and the screen is not left loading:
 *   the account stays visible as a blocking, retryable error (Retry re-runs this same cleanup) and
 *   the pending marker stays until cleanup completes. No raw `account_deleted` sync banner is set.
 *
 * Imported on demand because the auth module imports this one.
 */
export type DeletedAccountCleanupOutcome = 'cleared' | 'failed' | 'stale';

/** Concurrent triggers (realtime error + startup sweep + Retry) share one owner-scoped cleanup. */
const deletedCleanupInFlight = new Map<string, Promise<DeletedAccountCleanupOutcome>>();

export function endSessionOfDeletedAccount(userId: string): Promise<DeletedAccountCleanupOutcome> {
  if (!userId) return Promise.resolve('stale');
  const running = deletedCleanupInFlight.get(userId);
  if (running) return running;
  let run: Promise<DeletedAccountCleanupOutcome>;
  run = runEndSessionOfDeletedAccount(userId).finally(() => {
    if (deletedCleanupInFlight.get(userId) === run) deletedCleanupInFlight.delete(userId);
  });
  deletedCleanupInFlight.set(userId, run);
  return run;
}

async function runEndSessionOfDeletedAccount(userId: string): Promise<DeletedAccountCleanupOutcome> {
  if (!userId) return 'stale';
  const scope = captureOwnerScope();
  const wasActive = scope.ownerId === userId && scope.isActive();
  const ownerStillActive = () => scope.ownerId === userId && scope.isActive();

  markDeletedAccountCleanupPending(userId);
  if (wasActive) hideDeletedAccountLocally(userId, stopNotesRealtimeSync);

  try {
    const { clearDeletedAccount } = await import('@/lib/auth/accountAuth');
    await clearDeletedAccount(userId);
  } catch (error) {
    console.warn('[Notelikeus] Clearing a deleted account failed:', error);
    // Only the deleted account's own session may show its failure. A stale cleanup that failed
    // after another account took over must leave that account's screen alone; the pending marker
    // keeps the deleted account's copy queued for retry.
    if (ownerStillActive()) {
      useNotesStore.getState().setError(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    }
    return 'failed';
  }

  const currentOwner = resolveOwnerId();
  // The notice belongs to the signed-out gate this deletion landed on. A tab that still holds
  // stale local state while another account is active (or has taken over the shared session) must
  // not show A's notice on B's screen.
  // This is the single place the success notice is shown: the startup sweep calls this function
  // too, so announcing it again there would toast twice for the same cleanup (G-P3-03).
  if (currentOwner === null) {
    useToastStore.getState().show('This account was deleted. Its notes were removed from this browser.');
  }
  // A session that did not end (for instance a stubbed auth layer) must not leave the screen on a
  // spinner; the notes are gone either way. Another account's state is never touched.
  if (
    (currentOwner === null || currentOwner === userId) &&
    useNotesStore.getState().status === 'loading' &&
    useNotesStore.getState().error == null
  ) {
    useNotesStore.getState().setStatus('ready');
  }
  return wasActive ? 'cleared' : 'stale';
}

/**
 * Finishes any deleted-account cleanup a previous session could not complete.
 *
 * A reload after a failed cleanup may land on the sign-in gate (the deleted account's session was
 * revoked) or in another account B. Waiting for `useNotesSync` to run for the deleted owner would
 * never happen in either case, leaving the pending marker and the deleted rows on disk. Each
 * pending owner is cleaned under its own owner id only; another account's rows, session, screen
 * and notices are untouched, and its Supabase session is never signed out (see
 * endDeletedAccountSessionSupabase's shared-session check).
 */
export interface PendingDeletedAccountCleanupResult {
  /** Pending owners a cleanup pass was attempted for. */
  attempted: number;
  /** Owners whose cleanup failed and whose markers therefore stay queued. */
  failed: number;
}

export interface RetryPendingDeletedAccountCleanupsOptions {
  /**
   * Show the failure toast when the cleanup lands on the signed-out gate. The gate renders that
   * failure inline with a Retry action, so its own sweep passes false and the message is not
   * announced twice. Direct callers keep the toast (default true).
   */
  notifyFailure?: boolean;
}

export async function retryPendingDeletedAccountCleanups(
  options: RetryPendingDeletedAccountCleanupsOptions = {},
): Promise<PendingDeletedAccountCleanupResult> {
  const notifyFailure = options.notifyFailure !== false;
  let attempted = 0;
  let failed = 0;
  for (const ownerId of pendingDeletedAccountCleanups()) {
    attempted += 1;
    const outcome = await endSessionOfDeletedAccount(ownerId);
    if (outcome === 'failed') {
      failed += 1;
      // Only the signed-out gate may show the failure; another account's or guest's screen stays
      // untouched and the marker keeps the retry queued for the next mount/sweep.
      if (notifyFailure && resolveOwnerId() === null) {
        useToastStore.getState().show(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE, 'error');
      }
    }
    // Success is announced once, by runEndSessionOfDeletedAccount, when the cleanup lands on the
    // signed-out gate. Announcing it here as well was the duplicate G-P3-03 toast.
  }
  return { attempted, failed };
}

async function reconcileNow(userId: string): Promise<void> {
  const now = Date.now();
  if (reconcileInFlight) return reconcileInFlight;
  if (
    now - lastReconcileStartedAt < RECONCILE_MIN_INTERVAL_MS ||
    now - lastSnapshotAppliedAt < SNAPSHOT_FRESHNESS_WINDOW_MS
  ) {
    // The throttle spares a snapshot that is still fresh, not the edits queued against it: an edit
    // made during a short drop would otherwise wait for the next refocus or edit.
    return pushQueuedEdits(userId);
  }

  lastReconcileStartedAt = now;
  reconcileInFlight = (async () => {
    try {
      const localNotes = useNotesStore.getState().notes;
      const result = await getRemoteNotesDataSource().syncNotesWithCloud(
        userId,
        localNotes,
        knownRemoteIds,
      );
      // Signed out, or switched to a different account, while this was in flight — applying a
      // stale result now would repopulate a store that clearLocalUserData() already cleared.
      if (reconcileUserId !== userId) return;
      trackRemoteIds(userId, result.remoteIds);
      const isDeleted = useTombstoneStore.getState().isDeleted;
      applyNotes(userId, result.merged.filter((note) => !isDeleted(note.id)));
      recordSyncSuccess();
      // Recovery has to clear the banner explicitly: applyNotes may find nothing changed and
      // return without touching the store, so a stale "could not sync" would otherwise outlive
      // the failure that raised it.
      useNotesStore.getState().clearSyncError();
    } catch (error) {
      if (reconcileUserId !== userId) return;
      if (isAccountDeletedError(error)) {
        await endSessionOfDeletedAccount(userId);
        return;
      }
      lastReconcileStartedAt = 0; // allow immediate retry on the next trigger
      // The category, not the error: a revision conflict's message embeds the remote note's
      // title, and diagnostics must never carry note content.
      recordSyncFailure(categorizeSyncError(error));
      // Non-blocking. The notes are in IndexedDB and the store already holds them; a failed
      // reconcile means the cloud is behind, not that the library is unreadable, and taking the
      // screen away would also take away the offline edits waiting to be pushed.
      useNotesStore.getState().setSyncError(
        // AUD-004: the account is at its note limit; say what to do rather than show the raw refusal.
        isNoteLimitError(error)
          ? noteLimitMessage(error)
          : formatUnknownError(error, 'Could not sync notes. Please try again.'),
      );
    } finally {
      reconcileInFlight = null;
    }
  })();
  return reconcileInFlight;
}

async function pushQueuedEdits(userId: string): Promise<void> {
  try {
    await getRemoteNotesDataSource().pushPendingEdits?.(userId);
  } catch (error) {
    if (isAccountDeletedError(error)) {
      await endSessionOfDeletedAccount(userId);
      return;
    }
    // Still queued; the flush already marked it as not synced, and the next trigger retries it.
    console.warn('[Notelikeus] Pushing queued edits after reconnect failed:', error);
  }
}

let reconcileUserId: string | null = null;
let onVisibilityChange: (() => void) | null = null;
let onOnline: (() => void) | null = null;

function attachReconciliationTriggers(userId: string) {
  reconcileUserId = userId;
  if (onVisibilityChange) return;
  onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && reconcileUserId) {
      void reconcileNow(reconcileUserId);
    }
  };
  onOnline = () => {
    if (reconcileUserId) void reconcileNow(reconcileUserId);
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', onOnline);
}

function detachReconciliationTriggers() {
  if (onVisibilityChange) document.removeEventListener('visibilitychange', onVisibilityChange);
  if (onOnline) window.removeEventListener('online', onOnline);
  onVisibilityChange = null;
  onOnline = null;
  reconcileUserId = null;
}

/**
 * Remote snapshots update IndexedDB first, then the in-memory UI store.
 * IndexedDB is the web client's durable local database; Supabase is the remote backend.
 */
export function startNotesRealtimeSync(userId: string): void {
  if (realtimeUserId === userId && unsubscribeRealtime) {
    attachReconciliationTriggers(userId);
    return;
  }

  stopNotesRealtimeSync();
  realtimeUserId = userId;
  attachReconciliationTriggers(userId);
  void loadRevisionState(userId).then((state) => {
    if (realtimeUserId !== userId) return;
    if (knownRemoteIds.size === 0 && state.knownCloudIds.length > 0) {
      knownRemoteIds = new Set(state.knownCloudIds);
    }
  });
  const remote = getRemoteNotesDataSource();
  unsubscribeRealtime = remote.subscribeToNotes(
    userId,
    (remoteNotes) => {
      if (realtimeApplyPaused) return;
      const applyPromise = loadRevisionState(userId).then((state) => {
        if (realtimeUserId !== userId) return;
        const { live, staleIds } = partitionTombstoned(remoteNotes, state);
        purgeStaleCloudDocs(userId, staleIds);

        for (const staleId of staleIds) {
          void deleteNote(userId, staleId).catch(() => {});
        }
      // Detect notes deleted on another device: any ID we previously knew about that is absent
      // from the current snapshot (and not already tombstoned) was deleted elsewhere.
      // Guard against an empty snapshot from a transient condition — a legitimate empty set
      // after a known-populated set would mass-delete everything. The id set is only updated
      // inside the guard: an unexplained empty snapshot is not evidence of anything, and
      // clearing the set here would leave the *next* snapshot with nothing to compare against,
      // so notes deleted elsewhere would go undetected for the rest of the session.
      if (remoteNotes.length > 0 || knownRemoteIds.size === 0) {
        const currentIds = new Set(remoteNotes.map((note) => note.id));
        const isDeleted = useTombstoneStore.getState().isDeleted;
        for (const id of knownRemoteIds) {
          if (!currentIds.has(id) && !isDeleted(id)) {
            useTombstoneStore.getState().markDeleted(id);
            void deleteNote(userId, id).catch(() => {});
          }
        }
        // Persist only actual cloud IDs (snapshot/reconcile/incremental apply). Emitting
        // local-only notes kept across an empty first snapshot must not mark them remote.
        void loadRevisionState(userId).then((state) => {
          if (realtimeUserId !== userId) return;
          knownRemoteIds = new Set(state.knownCloudIds);
        });
      }

      lastSnapshotAppliedAt = Date.now();
      // A snapshot arrived, so whatever the last subscription or reconcile error was is stale.
      useNotesStore.getState().clearSyncError();

      // Same rule as the delete-on-absence guard above, for the notes themselves: an empty
      // snapshot must not replace a library this device is still holding. That happens for real
      // during a Firebase→Supabase migration, where local notes exist under the Supabase owner id
      // before the first upload. Blanking the store would also empty what reconcileNow() reads as
      // "local notes", so the pending notes would never be uploaded. Notes already tombstoned do
      // not count as held — deleting the last note must still leave an empty library.
      if (live.length === 0 && storeHoldsLiveNotes()) return;

      applyNotes(userId, live);
      });
      lastMirrorWrite = applyPromise;
      return applyPromise;
    },
    (error) => {
      if (realtimeUserId !== userId) return;
      // The realtime baseline is the other place a reload learns the account was deleted on
      // another device: `hydrateIndexedDbFromRemote` short-circuits when this browser already
      // hydrated, and the subscription's baseline fetch answers NL003. End the session and clear
      // this browser's copy now, exactly as reconcileNow/pushQueuedEdits do.
      if (isAccountDeletedError(error)) {
        void endSessionOfDeletedAccount(userId);
        return;
      }
      recordSyncFailure(categorizeSyncError(error));
      useNotesStore.getState().setSyncError(
        formatUnknownError(error, 'Lost connection to notes server. Retrying...'),
      );
    },
  );
}

/**
 * Skips the reconcile throttle for one pass.
 *
 * Both windows exist to keep a burst of tab-focus events from becoming a burst of network calls.
 * An explicit user action is not a burst: after "upload my notes again" the user expects the
 * upload to start now, and waiting out a 30-second window would read as the button doing nothing.
 */
export async function reconcileNowAfterUserAction(userId: string): Promise<void> {
  lastReconcileStartedAt = 0;
  lastSnapshotAppliedAt = 0;
  return reconcileNow(userId);
}

export function stopNotesRealtimeSync(): void {
  unsubscribeRealtime?.();
  unsubscribeRealtime = null;
  realtimeUserId = null;
  lastReconcileStartedAt = 0;
  lastSnapshotAppliedAt = 0;
  knownRemoteIds = new Set();
  realtimeApplyPaused = false;
  detachReconciliationTriggers();
}

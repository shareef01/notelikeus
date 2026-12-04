import { restoreCloudNote, RestoreRefusedError } from '@/lib/notes/tombstones';
import { authoredContentDigest } from '@/lib/notes/conflictResolution';
import { isR2AttachmentsEnabled } from '@/lib/attachments/attachmentConfig';
import { isPendingAttachment } from '@/lib/attachments/attachmentPaths';
import {
  deleteNote as deleteLocalIndexedDbNote,
  putLocalEdit,
  putNote,
} from '@/lib/local/notesLocalRepository';
import { captureOwnerScope } from '@/lib/local/ownerScope';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { notesEqual } from '@/lib/notes/noteEquality';
import { CloudDeleteUnconfirmedError } from '@/lib/remote/remoteNotesDataSource';
import { getRemoteNotesDataSource } from '@/lib/remote/remoteNotesDataSourceRegistry';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import { loadRevisionState } from '@/lib/supabase/revisionStore';
import { getNoteBaseRevision } from '@/lib/supabase/revisionStore';
import type { Note } from '@/types/note';
import { rememberInactiveDeletion } from '@/lib/notes/pendingDeletionStash';

async function persistLocalNote(
  note: Note,
  targetOwnerId?: string,
  { asEdit = true, removed = [] }: { asEdit?: boolean; removed?: Note["attachments"] } = {},
): Promise<void> {
  const ownerId = targetOwnerId ?? resolveOwnerId();
  if (!ownerId) return;
  // A signed-in edit is recorded as waiting for the cloud in the same transaction, so no snapshot
  // or pull can overwrite it before it has been pushed (F-06). Guest notes never sync.
  if (asEdit && useAuthStore.getState().user?.uid === ownerId) {
    if (removed.length) await putLocalEdit(ownerId, note, removed);
    else await putLocalEdit(ownerId, note);
  } else {
    await putNote(ownerId, note);
  }
}

/** Commits the note to this device: IndexedDB first, then memory. False once the account changed. */
async function commitLocally(note: Note, scope: ReturnType<typeof captureOwnerScope>, removed: Note["attachments"] = []): Promise<boolean> {
  scope.assertActive();
  const ownerId = scope.ownerId;
  if (ownerId) {
    // Persist-first: commit to IndexedDB before mutating memory
    await persistLocalNote(note, ownerId, { removed });
  }
  if (!scope.isActive()) return false;
  useNotesStore.getState().upsertLocalNote(note);
  return true;
}

async function pushRemote(note: Note, ownerId: string | null): Promise<void> {
  const currentUid = useAuthStore.getState().user?.uid;
  if (!currentUid || currentUid !== ownerId) return;
  try {
    await getRemoteNotesDataSource().upsertNote(currentUid, note);
  } catch (error) {
    // If Supabase fails, DO NOT rollback local note.
    // Local edit remains committed. Reconciliation retries remote later.
    console.warn('Remote note upsert failed, note remains saved locally:', error);
  }
}

async function pushNote(note: Note, scope = captureOwnerScope(), removed: Note["attachments"] = []): Promise<void> {
  if (await commitLocally(note, scope, removed)) await pushRemote(note, scope.ownerId);
}

function getNote(noteId: string): Note | undefined {
  return useNotesStore.getState().notes.find((note) => note.id === noteId);
}

function withTimestamp(note: Note, patch: Partial<Note>): Note {
  return { ...note, ...patch, timestamp: Date.now() };
}

/**
 * Orders the cloud half of saves made with `saveNote(note, { cloud })`. Each save's upload starts
 * after the previous one has finished, so an older version never reaches the cloud after a newer one.
 */
export interface CloudSaveQueue {
  tail: Promise<void>;
}

/**
 * Save locally and push to the cloud when signed in — no React hooks.
 *
 * With `cloud`, the promise settles once the note is committed on this device, and the upload and
 * picture uploads continue on that queue. The editor uses it so Back and Escape never wait on the
 * network: the local write is what keeps the words, and the pending queue retries a failed upload.
 */
export async function saveNote(note: Note, options: { cloud?: CloudSaveQueue } = {}): Promise<void> {
  const scope = captureOwnerScope();
  const existing = getNote(note.id);
  const nextIds = new Set(note.attachments.map(a => a.id));
  const removed = (existing?.attachments ?? []).filter(a => !nextIds.has(a.id));
  if (existing && notesEqual(existing, note)) return;
  if (!(await commitLocally(note, scope, removed))) return;
  const finish = () => finishCloudSave(note, scope, removed);
  const queue = options.cloud;
  if (!queue) return finish();
  queue.tail = queue.tail.then(finish).catch((error) => {
    console.warn('[Notelikeus] Upload after a save failed; the note is saved on this device:', error);
  });
}

async function finishCloudSave(
  note: Note,
  scope: ReturnType<typeof captureOwnerScope>,
  removed: Note["attachments"],
): Promise<void> {
  const sessionOwnerId = scope.ownerId;
  const toSave = note;
  // A queued upload can start after the account changed.
  if (!scope.isActive()) return;
  await pushRemote(toSave, sessionOwnerId);
  if (!scope.isActive()) return;
  if (removed.length && !useAuthStore.getState().user && sessionOwnerId) {
    const { releasePendingAttachment } = await import('@/lib/attachments/pendingAttachmentStore');
    for (const a of removed) {
      if (a.storagePath.startsWith('pending:')) await releasePendingAttachment(a.storagePath.slice(8), note.id, sessionOwnerId);
    }
  }
  if (sessionOwnerId && useAuthStore.getState().user) {
    const { retryRemovedAttachmentCleanup } = await import('@/lib/attachments/removedAttachmentCleanup');
    await retryRemovedAttachmentCleanup(sessionOwnerId).catch(() => {});
  }

  // If there are pending attachments and R2 is enabled, attempt upload
  const hasPending = toSave.attachments.some((a) => isPendingAttachment(a.storagePath));
  if (isR2AttachmentsEnabled() && hasPending) {
    const {
      AttachmentSyncIncompleteError,
      releaseUploadedPendingAttachments,
      syncNoteAttachments,
    } = await import('@/lib/attachments/attachmentSyncService');
    try {
      let synced: Note;
      let uploadFailure: unknown = null;
      try {
        synced = await syncNoteAttachments(toSave);
      } catch (error) {
        // Some uploads failed. The ones that landed are still written down below, so their staged
        // copies can go and a later save retries only the rest.
        if (!(error instanceof AttachmentSyncIncompleteError)) throw error;
        synced = error.note;
        uploadFailure = error;
      }
      // Verify session ownership has not changed during the attachment upload
      if (!scope.isActive()) {
        console.warn('[Notelikeus] Session changed during attachment upload; dropping stale note write');
        return;
      }
      if (!notesEqual(toSave, synced) && notesEqual(getNote(note.id) ?? toSave, toSave)) {
        await persistLocalNote(synced, sessionOwnerId ?? undefined);
        if (!scope.isActive()) return;
        useNotesStore.getState().upsertLocalNote(synced);
        // Only now, with a persisted note pointing at the uploaded copies, may the staged ones go
        // (AUD-011). A failed persist above throws past this and keeps them.
        await releaseUploadedPendingAttachments(toSave, synced, sessionOwnerId ?? undefined);
        const currentUid = useAuthStore.getState().user?.uid;
        if (currentUid && currentUid === sessionOwnerId) {
          try {
            await getRemoteNotesDataSource().upsertNote(currentUid, synced);
          } catch {
            // Transient network failure; retry on reconciliation
          }
        }
      }
      if (uploadFailure) throw uploadFailure;
    } catch (error) {
      // Offline/Worker failure: note text and local pending blobs survive safely
      console.warn('Attachment upload failed or offline; note text remains durably saved locally:', error);
    }
  }
}

/**
 * How far a permanent delete reached.
 *
 * `cloudDeleteUnconfirmed` (F-05): the note is gone from this browser, but its cloud copy is still
 * live on other devices because this browser never learned its revision. A later snapshot finishes
 * the delete if that copy is unchanged; if it was edited elsewhere, the note comes back. The delete
 * itself did not fail, so callers report it as done and say where the note still is.
 */
export type RemoveNoteOutcome = 'deleted' | 'cloudDeleteUnconfirmed';

/** Remove locally and from the cloud when signed in. Tombstoned so a later cloud
 * merge can never resurrect it, even if the remote delete below fails or a stale
 * copy exists from before this device last synced. Guest-mode deletes skip the
 * tombstone: guest notes live in IndexedDB only, so a persisted tombstone could
 * later suppress an unrelated real cloud note that happens to reuse the same id. */
export interface RemoveNoteOptions {
  /**
   * The caller offers Undo: hold the image cleanup until the Undo closes (AUDIT-003). The caller
   * must then end the hold with runDeferredAttachmentGc or cancelDeferredAttachmentGc.
   */
  deferAttachmentGc?: boolean;
}

export async function removeNote(
  noteId: string,
  options: RemoveNoteOptions = {},
): Promise<RemoveNoteOutcome> {
  const scope = captureOwnerScope();
  const existing = getNote(noteId);
  const isGuest = useAuthStore.getState().guestMode;
  const attachments = existing?.attachments ?? [];
  const ownerId = resolveOwnerId();

  let baselineRevision: number | null = null;
  // Whether a cloud copy may exist. Assumed until the revision state says otherwise, so a delete
  // this browser cannot vouch for is never reported as complete.
  let mayBeInCloud = true;
  const userId = useAuthStore.getState().user?.uid;
  if (userId && ownerId) {
    // A note already carrying a baseline has been deleted once: that first observation is the
    // authority the user's decision was made against. Re-capturing here would let a repeated
    // invocation (double submit, retry, or a delayed call) read a newer revision and widen what the
    // delete is allowed to destroy, so the recorded baseline always wins.
    const recorded = useTombstoneStore.getState().baselineRevisionById[noteId];
    if (recorded != null) {
      baselineRevision = recorded;
    } else {
      const state = await loadRevisionState(ownerId);
      baselineRevision = getNoteBaseRevision(state, noteId);
      mayBeInCloud = state.knownCloudIds.includes(noteId);
    }
  }

  if (!scope.isActive()) return "deleted";
  // Persist-first: commit deletion to IndexedDB before mutating in-memory store
  if (ownerId) {
    await deleteLocalIndexedDbNote(ownerId, noteId);
  }

  if (!scope.isActive()) {
    if (userId && ownerId) rememberInactiveDeletion(ownerId, noteId, baselineRevision,
      baselineRevision == null && existing ? authoredContentDigest(existing) : null);
    return 'deleted';
  }
  if (!isGuest) {
    // Without a known revision the delete cannot be sent yet. The fingerprint of what the user
    // deleted lets a later snapshot finish it, but only against a cloud copy that still says
    // exactly that (notesSyncService.partitionTombstoned).
    const digest = baselineRevision == null && existing ? authoredContentDigest(existing) : null;
    useTombstoneStore.getState().markDeleted(noteId, baselineRevision, undefined, digest);
  }
  useNotesStore.getState().removeLocalNote(noteId);

  if (userId) {
    // Remote delete: locally committed delete stays deleted/tombstoned even if remote fails
    try {
      await getRemoteNotesDataSource().deleteNote(userId, noteId, baselineRevision ?? undefined);
    } catch (error) {
      if (!(error instanceof CloudDeleteUnconfirmedError)) throw error;
      // The tombstone's fingerprint lets a later snapshot finish this delete. Attachments are left
      // alone: a cloud copy that is still live may still reference them. A note no snapshot has
      // ever shown never reached the cloud, so there is nothing left on other devices to report.
      return mayBeInCloud ? 'cloudDeleteUnconfirmed' : 'deleted';
    }
  }

  if (!scope.isActive() || !isR2AttachmentsEnabled() || attachments.length === 0) return 'deleted';
  const { deferAttachmentGc, gcAttachmentsAfterNoteDelete } = await import(
    '@/lib/attachments/attachmentSyncService'
  );
  if (!scope.isActive()) return 'deleted';
  useTombstoneStore.getState().markPendingAttachmentGc(
    noteId,
    attachments.map((attachment) => attachment.id),
  );
  if (options.deferAttachmentGc) {
    deferAttachmentGc(noteId, attachments);
    return 'deleted';
  }
  try {
    await gcAttachmentsAfterNoteDelete(noteId, attachments);
    if (scope.isActive()) useTombstoneStore.getState().clearPendingAttachmentGc(noteId);
  } catch {
    // Note stays deleted; GC retries on the next snapshot or pull.
  }
  return 'deleted';
}

/** What a batch of permanent deletes achieved, note by note. */
export interface RemoveNotesResult {
  /** Gone from this browser, so an Undo can put them back. */
  removedIds: string[];
  /**
   * Of [removedIds], how many may still be on other devices: the cloud delete was unconfirmed
   * (F-05) or failed. Both are finished from the tombstone by a later sync.
   */
  pendingInCloud: number;
  /** Still in this browser: the local delete itself failed. */
  failedIds: string[];
}

/**
 * {@link removeNote} for several notes, settling every one.
 *
 * `Promise.all` rejected on the first failure, so the caller reported the whole batch as failed and
 * offered no Undo, while every other note in it had been deleted. A rejected remove whose note is
 * no longer here failed only in the cloud: the local delete and its tombstone are committed, and
 * the tombstone retries the cloud delete, so that note counts as removed.
 */
export async function removeNotes(
  noteIds: string[],
  options: RemoveNoteOptions = {},
): Promise<RemoveNotesResult> {
  const settled = await Promise.allSettled(noteIds.map((noteId) => removeNote(noteId, options)));
  const result: RemoveNotesResult = { removedIds: [], pendingInCloud: 0, failedIds: [] };
  settled.forEach((outcome, index) => {
    const noteId = noteIds[index]!;
    if (outcome.status === 'fulfilled') {
      result.removedIds.push(noteId);
      if (outcome.value === 'cloudDeleteUnconfirmed') result.pendingInCloud += 1;
      return;
    }
    console.warn(`[Notelikeus] Delete of note ${noteId} failed:`, outcome.reason);
    if (getNote(noteId)) {
      result.failedIds.push(noteId);
    } else {
      result.removedIds.push(noteId);
      result.pendingInCloud += 1;
    }
  });
  return result;
}

export async function trashNoteById(noteId: string): Promise<Note | null> {
  const note = getNote(noteId);
  if (!note) return null;
  const updated = withTimestamp(note, { isTrashed: true, isArchived: false, isPinned: false });
  await pushNote(updated);
  return updated;
}

export async function restoreNoteById(noteId: string): Promise<Note | null> {
  const note = getNote(noteId);
  if (!note) return null;
  const updated = withTimestamp(note, { isTrashed: false, isArchived: false });
  await pushNote(updated);
  return updated;
}

export async function archiveNoteById(noteId: string): Promise<Note | null> {
  const note = getNote(noteId);
  if (!note) return null;
  const updated = withTimestamp(note, { isArchived: true, isTrashed: false, isPinned: false });
  await pushNote(updated);
  return updated;
}

export async function emptyTrash(options: RemoveNoteOptions = {}): Promise<RemoveNotesResult> {
  const trashed = useNotesStore.getState().notes.filter((note) => note.isTrashed);
  return removeNotes(trashed.map((note) => note.id), options);
}

/** Reverse a permanent delete within the undo window. Clears both tombstones so the
 * realtime listener and future merges (which suppress tombstoned ids) keep the note live. */
export async function restorePermanentlyDeletedNote(note: Note): Promise<void> {
  const scope = captureOwnerScope();
  const userId = useAuthStore.getState().user?.uid;
  useTombstoneStore.getState().markRestored(note.id);

  // Persist-first: commit to IndexedDB before clearing tombstone protection. Not recorded as a
  // pending edit: restore_note publishes it, and its restore marker already survives a failure.
  try {
    await persistLocalNote(note, undefined, { asEdit: false });
  } catch (error) {
    if (scope.isActive()) useTombstoneStore.getState().clearRestored([note.id]);
    throw error;
  }

  if (!scope.isActive()) return;
  useTombstoneStore.getState().clearIds([note.id]);
  useNotesStore.getState().upsertLocalNote(note);
  if (userId) {
    try {
      await restoreCloudNote(userId, note);
    } catch (error) {
      // A refusal is terminal (F-14): the cloud row is live and this baseline cannot overwrite it,
      // so the marker must not stay set — every later reconcile would retry a call that can only be
      // refused again. The local undo stands and the next snapshot reconciles the live row. Rethrown
      // either way, because the user asked for this and needs to hear that it did not happen.
      if (scope.isActive() && error instanceof RestoreRefusedError) {
        useTombstoneStore.getState().clearRestored([note.id]);
      }
      throw error;
    }
  }
  if (scope.isActive()) useTombstoneStore.getState().clearRestored([note.id]);
}

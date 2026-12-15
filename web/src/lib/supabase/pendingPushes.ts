import { retryRemovedAttachmentCleanup } from '@/lib/attachments/removedAttachmentCleanup';
import { ATTACHMENT_R2_PREFIX, isPendingAttachment } from '@/lib/attachments/attachmentPaths';
import { isR2AttachmentsEnabled } from '@/lib/attachments/attachmentConfig';
import { releaseUploadedPendingAttachments, syncNoteAttachments } from '@/lib/attachments/attachmentSyncService';
import {
  reclaimUncommittedUploads,
  releaseCopiedPendingAttachments,
  releaseCopyAttachments,
  withPendingAttachments,
} from '@/lib/attachments/conflictCopyAttachments';
import {
  dropPendingPush,
  rebasePendingPush,
  type PendingPush,
  listPendingPushes,
  readPendingEdit,
  resolveConflictedPush,
  settlePendingPush,
  reserveLocalNoteId,
} from '@/lib/local/notesLocalRepository';
import { conflictedCopyOf, mergeWithCloud, syncedBaseOf } from '@/lib/notes/conflictResolution';
import { notesUserContentEqual } from '@/lib/notes/noteEquality';
import { loadRevisionState } from '@/lib/supabase/revisionStore';
import { applyNoteChange, NoteConflictError } from '@/lib/supabase/supabaseSyncEngine';
import { wipeGenerationForPush } from '@/lib/supabase/wipeGeneration';
import { useNotesStore } from '@/store/notesStore';
import { useAuthStore } from '@/store/authStore';
import { useSyncStatusStore } from '@/store/syncStatusStore';
import { useToastStore } from '@/store/toastStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { Note } from '@/types/note';

/** What a flush changed locally, for callers holding their own copy of the library. */
export interface PendingFlushResult {
  /** Notes whose local row a flush rewrote or created: confirmed pushes, cloud winners, copies. */
  upserted: Note[];
  /** Notes a flush removed locally because the cloud had deleted them. */
  removedIds: string[];
}

const flushChains = new Map<string, Promise<PendingFlushResult>>();

/**
 * Pushes every local edit the cloud has not confirmed, each against the revision it was made on.
 *
 * * Accepted: the marker is settled and the row takes the server's stamp.
 * * Refused as a conflict — another device changed or deleted the note: the cloud version stays on
 *   the note and the local one is kept as a new "(conflicted copy)" note, so neither is lost. If the
 *   cloud already holds exactly this content (an earlier push landed and only its reply was lost),
 *   the marker is simply settled.
 * * Anything else (offline, server error): the edit stays pending for the next flush.
 *
 * Flushes for one account run one after another, so two never push the same marker.
 */
export function flushPendingPushes(
  userId: string,
  options?: { isActive?: () => boolean },
): Promise<PendingFlushResult> {
  const previous = flushChains.get(userId) ?? Promise.resolve(emptyResult());
  const next = previous.catch(() => emptyResult()).then(() => runFlush(userId, options));
  flushChains.set(userId, next);
  return next;
}

function emptyResult(): PendingFlushResult {
  return { upserted: [], removedIds: [] };
}

async function runFlush(
  userId: string,
  options?: { isActive?: () => boolean },
): Promise<PendingFlushResult> {
  const isActive = () => options?.isActive?.() !== false && useAuthStore.getState().user?.uid === userId;
  const result = emptyResult();
  const attempted = new Set<string>();
  const status = useSyncStatusStore.getState();
  let failed = false;
  status.setFlushing(userId, true);
  try {
    // A conflict adds a copy that is itself pending, so a second pass pushes it straight away.
    for (let pass = 0; pass < 2; pass++) {
      const ids = Object.keys(await listPendingPushes(userId)).filter((id) => !attempted.has(id));
      for (const noteId of ids) {
        // Cut short, so this flush says nothing about whether the rest would have gone through.
        if (!isActive()) return result;
        attempted.add(noteId);
        try {
          await flushOne(userId, noteId, result, isActive);
          reportedRejections.delete(rejectionKey(userId, noteId));
        } catch (error) {
          if (!isActive()) return result;
          failed = true;
          console.warn(`[Notelikeus] Note ${noteId} is saved locally; its upload will be retried:`, error);
          if (isPermanentRejection(error)) reportRejection(userId, noteId, error);
        }
      }
    }
    if (isActive()) await retryRemovedAttachmentCleanup(userId).catch(() => {});
    status.setFailed(userId, failed);
    return result;
  } catch (error) {
    // The queue itself could not be read: nothing was pushed, so nothing can be called synced.
    status.setFailed(userId, true);
    throw error;
  } finally {
    status.setFlushing(userId, false);
  }
}

/** Notes already reported as refused, so a flush that fails the same way again stays quiet. */
const reportedRejections = new Set<string>();

function rejectionKey(userId: string, noteId: string): string {
  return `${userId}:${noteId}`;
}

/**
 * Whether the server refused the write itself, so every retry will fail the same way.
 *
 * Postgres answers with the SQLSTATE the function raised: data exceptions (22xxx, which is what
 * `validate_note_payload` raises for a title or note that is too long) and integrity violations
 * (23xxx). A network failure, a timeout or a 5xx carries no such code and is expected to pass.
 */
function isPermanentRejection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^2[23][0-9A-Z]{3}$/.test(code);
}

/**
 * Tells the user, once per note, that an edit is not reaching the cloud and why. The edit itself
 * stays saved and queued: it is the only copy, and the user can fix it (shorten the note) and save
 * again, which the next flush pushes. Without this the note silently stopped syncing.
 */
function reportRejection(userId: string, noteId: string, error: unknown): void {
  const key = rejectionKey(userId, noteId);
  if (reportedRejections.has(key)) return;
  reportedRejections.add(key);
  const title = useNotesStore.getState().notes.find((note) => note.id === noteId)?.title.trim();
  const reason = error instanceof Error ? error.message : String(error);
  useToastStore
    .getState()
    .show(
      `${title ? `"${title}"` : 'A note'} can't sync: ${reason}. Your edit is kept on this device.`,
      'error',
    );
}

async function flushOne(userId: string, noteId: string, result: PendingFlushResult, isActive: () => boolean): Promise<void> {
  const pending = await readPendingEdit(userId, noteId);
  if (!isActive()) return;
  if (!pending) {
    // No row: deleted on this device (the delete removes the row before tombstoning it), so the
    // delete path owns what happens in the cloud now.
    await dropPendingPush(userId, noteId);
    return;
  }
  let { marker } = pending;
  if (useTombstoneStore.getState().isDeleted(noteId)) {
    // Tombstoned, yet the row with the unconfirmed edit is still here. A pull or snapshot learned
    // of another device's delete and skipped the row because it is the only copy of this edit
    // (applyRemotePageAtomically). The edit was never in the cloud, so it is kept as its own note,
    // as it would be had the push itself met the delete.
    await keepBothVersions(userId, pending.note, marker.seq, null, result, isActive);
    return;
  }
  // A blocked account must not upload its old image bytes before the note mutation refuses.
  await wipeGenerationForPush(userId);
  if (!isActive()) return;
  const hasStagedImages = isR2AttachmentsEnabled()
    && pending.note.attachments.some((attachment) => isPendingAttachment(attachment.storagePath));
  if (hasStagedImages && marker.baseRevision == null) {
    marker = await createBeforeUpload(userId, pending.note, marker);
    if (!isActive()) return;
  }
  // Imports and reconnects use this queue without going through the editor's upload path.
  // Keep the staged bytes until the accepted paths have been persisted by settleAccepted.
  const note = hasStagedImages ? await syncNoteAttachments(pending.note, userId) : pending.note;
  if (!isActive()) return;
  if (isR2AttachmentsEnabled() && note.attachments.some((attachment) => isPendingAttachment(attachment.storagePath))) {
    throw new Error('Images are saved on this device but attachment uploads are unavailable');
  }

  let accepted: Note;
  try {
    accepted = await applyNoteChange(userId, note, marker.baseRevision);
  } catch (error) {
    if (!isActive()) return;
    if (!(error instanceof NoteConflictError)) throw error;
    if (error.missing) {
      // Nothing in the cloud to conflict with — no note, no tombstone — so this is a create.
      accepted = await applyNoteChange(userId, note, null);
      if (isActive()) await settleAccepted(userId, pending.note, marker.seq, accepted, result, isActive);
      return;
    }
    // With the version both last agreed on, the two sides merge: words from whichever changed
    // them, each flag from the side that changed it (SDI-03). A fork is left for words changed
    // differently on both sides. Markers from older builds have no base and keep the older rule.
    const merge = error.current && marker.base ? mergeWithCloud(note, error.current, marker.base) : null;
    // The cloud's version carries no attachments (the payload has none), so the comparison leaves
    // them out; comparing them made every note with an image look changed elsewhere.
    const sameAsCloud = error.current != null && notesUserContentEqual({ ...note, attachments: [] }, error.current);
    if (merge?.kind === 'merged') {
      // Both changes in one version, written over the cloud's revision (the conflict recorded it).
      const revision = (await loadRevisionState(userId)).noteRevisions[note.id] ?? null;
      if (!isActive()) return;
      accepted = await applyNoteChange(
        userId,
        { ...merge.note, attachments: note.attachments, timestamp: note.timestamp },
        revision,
      );
    } else if (error.current && merge?.kind === 'accept' && !sameAsCloud) {
      // The cloud already says everything this edit did (its words changed only there). The
      // attachments stay this device's: the payload cannot speak for them.
      accepted = { ...error.current, attachments: note.attachments };
    } else if (error.current && (merge ? merge.kind === 'accept' : sameAsCloud)) {
      accepted = await adoptSameVersion(userId, note, error.current);
    } else {
      await keepBothVersions(userId, note, marker.seq, error.current, result, isActive);
      return;
    }
  }

  if (isActive()) await settleAccepted(userId, pending.note, marker.seq, accepted, result, isActive);
}

/**
 * The server refuses an upload for a note it does not have, so a new note with staged images is
 * created first, without them (the RPC arguments name uploaded images only). The push then carries
 * on against that revision, and its commit is what makes the images visible to other devices.
 */
async function createBeforeUpload(userId: string, note: Note, marker: PendingPush): Promise<PendingPush> {
  let accepted: Note;
  try {
    accepted = await applyNoteChange(userId, note, null);
  } catch (error) {
    // Already there, usually because an earlier reply was lost, or deleted: the push that follows
    // settles either.
    if (error instanceof NoteConflictError) return marker;
    throw error;
  }
  const revision = (await loadRevisionState(userId)).noteRevisions[note.id] ?? null;
  if (revision == null) return marker;
  await rebasePendingPush(userId, accepted, revision);
  return { ...marker, baseRevision: revision, base: syncedBaseOf(accepted) };
}

/**
 * The cloud already holds [note]'s words — usually this device's own push whose reply was lost. The
 * attachments stay this device's: the payload cannot speak for them. Uploads only become visible
 * when a commit names them, so a version with any is committed once more against the cloud's
 * revision, naming them, rather than assumed to have done so.
 */
async function adoptSameVersion(userId: string, note: Note, current: Note): Promise<Note> {
  if (!note.attachments.some((attachment) => attachment.storagePath.startsWith(ATTACHMENT_R2_PREFIX))) {
    return { ...current, attachments: note.attachments };
  }
  const revision = (await loadRevisionState(userId)).noteRevisions[note.id] ?? null;
  return applyNoteChange(userId, note, revision);
}

async function settleAccepted(
  userId: string,
  pushed: Note,
  seq: number,
  accepted: Note,
  result: PendingFlushResult,
  isActive: () => boolean,
): Promise<void> {
  const revision = (await loadRevisionState(userId)).noteRevisions[accepted.id] ?? null;
  if ((await settlePendingPush(userId, seq, accepted, revision)) === 'settled') {
    if (isActive()) publish(pushed, accepted);
    result.upserted.push(accepted);
    await releaseUploadedPendingAttachments(pushed, accepted, userId);
  }
}

async function keepBothVersions(
  userId: string,
  local: Note,
  seq: number,
  current: Note | null,
  result: PendingFlushResult,
  isActive: () => boolean,
): Promise<void> {
  // Images not uploaded yet exist only here, under the local note's id, and an upload this push was
  // to name is visible nowhere until a commit does: both go with the copy.
  const source = await reclaimUncommittedUploads(local, userId, { noteGone: current === null });
  const copy = await withPendingAttachments(source, await conflictedCopy(userId, local), userId);
  if (!isActive()) {
    await releaseCopyAttachments(copy, userId);
    return;
  }
  if (!(await resolveConflictedPush(userId, local.id, seq, copy, current))) {
    await releaseCopyAttachments(copy, userId);
    return;
  }
  await releaseCopiedPendingAttachments(source, current, userId);
  if (!isActive()) return;

  const store = useNotesStore.getState();
  if (current) {
    store.upsertLocalNote(current);
    result.upserted.push(current);
  } else {
    store.removeLocalNote(local.id);
    result.removedIds.push(local.id);
  }
  store.upsertLocalNote(copy);
  result.upserted.push(copy);
}

/** The local version as a new note; see conflictResolution.ts for what the copy keeps. */
async function conflictedCopy(userId: string, local: Note): Promise<Note> {
  const maxLocalId = useNotesStore
    .getState()
    .notes.reduce((max, note) => Math.max(max, note.localId), local.localId);
  // Reserved on disk: another tab may hold an id this one's screen has never shown.
  return conflictedCopyOf(local, await reserveLocalNoteId(userId, maxLocalId));
}

/** Shows the confirmed version, unless the UI already moved on to a newer local edit. */
function publish(pushed: Note, accepted: Note): void {
  const store = useNotesStore.getState();
  const shown = store.notes.find((note) => note.id === accepted.id);
  if (!shown || shown.timestamp === pushed.timestamp) store.upsertLocalNote(accepted);
}

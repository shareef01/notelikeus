import { useNotesStore } from '@/store/notesStore';
import { captureOwnerScope } from '@/lib/local/ownerScope';
import {
  attachmentFromMetadata,
  ATTACHMENT_PENDING_PREFIX,
  ATTACHMENT_R2_PREFIX,
  isPendingAttachment,
} from '@/lib/attachments/attachmentPaths';
import { buildAttachmentObjectKey } from '@/lib/attachments/attachmentObjectKey';
import { isR2AttachmentsEnabled } from '@/lib/attachments/attachmentConfig';
import { getAttachmentBlobStore } from '@/lib/attachments/attachmentBlobStoreRegistry';
import {
  listPendingDeletedAttachments,
  listUserAttachments,
  purgeDeletedNoteAttachment,
  type NoteAttachmentMetadata,
} from '@/lib/attachments/supabaseAttachmentMetadata';
import {
  getPendingAttachmentBlob,
  peekPendingAttachment,
  releasePendingAttachment,
} from '@/lib/attachments/pendingAttachmentStore';
import { getOwnerMeta, recordRemovedImages, listPendingPushes } from '@/lib/local/notesLocalRepository';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { Attachment } from '@/types/attachment';
import type { Note } from '@/types/note';

/**
 * Rebuilds each note's attachments from the account's committed attachment rows, keeping the
 * `pending:` ones (not uploaded yet).
 *
 * [awaitingCommit] are notes with a local edit the cloud has not confirmed. Their uploads stay
 * provisional, and so unlisted, until that edit's commit names them — dropping them here would
 * erase the reference the commit is about to make — so their `r2:` attachments are kept too.
 */
export function mergeAttachmentsIntoNotes(
  notes: Note[],
  metadata: NoteAttachmentMetadata[],
  awaitingCommit: ReadonlySet<string> = new Set(),
): Note[] {
  const byNoteId = new Map<string, NoteAttachmentMetadata[]>();
  for (const row of metadata) {
    const list = byNoteId.get(row.noteId) ?? [];
    list.push(row);
    byNoteId.set(row.noteId, list);
  }

  return notes.map((note) => {
    const keepLocalPlacement = awaitingCommit.has(note.id);
    const localById = keepLocalPlacement
      ? new Map(note.attachments.map((attachment) => [attachment.id, attachment]))
      : null;
    const remote = (byNoteId.get(note.id) ?? []).map((row) => {
      const hydrated = attachmentFromMetadata(note, row);
      if (!localById) return hydrated;
      const local = localById.get(row.attachmentId);
      if (!local) return hydrated;
      const { placement: _remotePlacement, ...rest } = hydrated;
      return local.placement ? { ...rest, placement: local.placement } : rest;
    });
    const pending = note.attachments.filter(
      (attachment) =>
        isPendingAttachment(attachment.storagePath) ||
        (keepLocalPlacement && attachment.storagePath.startsWith(ATTACHMENT_R2_PREFIX)),
    );
    const remoteIds = new Set(remote.map((attachment) => attachment.id));
    const keptPending = pending.filter((attachment) => !remoteIds.has(attachment.id));
    return { ...note, attachments: [...remote, ...keptPending] };
  });
}

export async function hydrateNotesWithAttachments(notes: Note[]): Promise<Note[]> {
  if (!isR2AttachmentsEnabled() || notes.length === 0) return notes;
  const scope = captureOwnerScope();
  // Taken before the request: only what was already shown can be judged by its answer.
  const shown = uploadedImagesShown();
  const uncommitted = await notesAwaitingCommit();
  const metadata = await listUserAttachments();
  await recordUnlisted(shown, uncommitted, metadata, scope);
  const meta = scope.ownerId ? await getOwnerMeta(scope.ownerId) : null;
  const removed = meta?.pendingAttachmentRemovals ?? {};
  const filtered = metadata.filter(row => !(removed[row.noteId] ?? []).some(a => a.id === row.attachmentId));
  if (!scope.isActive()) return notes;
  return mergeAttachmentsIntoNotes(notes, filtered, await notesAwaitingCommit());
}

function uploadedImagesShown(): { noteId: string; attachmentId: string }[] {
  return useNotesStore.getState().notes.flatMap((note) => note.attachments
    .filter((a) => a.storagePath.startsWith(ATTACHMENT_R2_PREFIX))
    .map((a) => ({ noteId: note.id, attachmentId: a.id })));
}

/** An image that was on screen and that the server no longer lists was removed elsewhere. */
async function recordUnlisted(
  shown: { noteId: string; attachmentId: string }[],
  uncommitted: ReadonlySet<string>,
  listed: NoteAttachmentMetadata[],
  scope: ReturnType<typeof captureOwnerScope>,
): Promise<void> {
  const ownerId = scope.ownerId;
  if (!ownerId || shown.length === 0 || !scope.isActive()) return;
  const present = new Set(listed.map((row) => row.attachmentId));
  // Both sides of the request: the server lists only committed images, so a commit that lands while
  // the answer is on its way is missing from it, and the marker is gone by now.
  const awaiting = await notesAwaitingCommit();
  const gone: Record<string, string[]> = {};
  for (const { noteId, attachmentId } of shown) {
    if (present.has(attachmentId) || awaiting.has(noteId) || uncommitted.has(noteId)) continue;
    (gone[noteId] ??= []).push(attachmentId);
  }
  if (Object.keys(gone).length === 0 || !scope.isActive()) return;
  await recordRemovedImages(ownerId, gone).catch((error: unknown) => {
    console.warn('[Notelikeus] Could not record removed images:', error);
  });
}

async function notesAwaitingCommit(): Promise<Set<string>> {
  const ownerId = resolveOwnerId();
  if (!ownerId) return new Set();
  try {
    return new Set(Object.keys(await listPendingPushes(ownerId)));
  } catch {
    return new Set();
  }
}

/**
 * Some of a note's uploads failed. [note] carries every attachment that did reach R2 rewritten to its
 * `r2:` path, and every other one unchanged, so the caller can still persist what succeeded.
 */
export class AttachmentSyncIncompleteError extends Error {
  readonly note: Note;
  readonly failures: unknown[];

  constructor(note: Note, failures: unknown[]) {
    super(
      `${failures.length} attachment upload${failures.length === 1 ? '' : 's'} failed: ${
        failures[0] instanceof Error ? failures[0].message : 'unknown failure'
      }`,
    );
    this.name = 'AttachmentSyncIncompleteError';
    this.note = note;
    this.failures = failures;
  }
}

/**
 * Uploads a note's staged attachments and returns the note rewritten to the paths R2 accepted.
 *
 * Releases **nothing**: the staged copy is the only one this device has until a persisted note points
 * at the uploaded one, so the caller releases with {@link releaseUploadedPendingAttachments} after it
 * has persisted the result. Releasing here, as this used to, lost an image whenever a later upload in
 * the same note failed: the persisted note still said `pending:` for bytes that were gone, the next
 * attempt stopped at "missing local blob", and the provisional upload was never committed, so the
 * 90-day sweep removed it (AUD-011).
 *
 * Every attachment is attempted even after one fails, and a failure throws
 * {@link AttachmentSyncIncompleteError} carrying the partly rewritten note.
 */
export async function syncNoteAttachments(note: Note, ownerId = resolveOwnerId()): Promise<Note> {
  if (!isR2AttachmentsEnabled() || note.attachments.length === 0) return note;

  const store = getAttachmentBlobStore();
  const synced: Attachment[] = [];
  const failures: unknown[] = [];

  for (const attachment of note.attachments) {
    if (!isPendingAttachment(attachment.storagePath)) {
      synced.push(attachment);
      continue;
    }
    const pendingId = attachment.storagePath.slice(ATTACHMENT_PENDING_PREFIX.length);
    try {
      if (!ownerId) throw new Error('Missing account for attachment upload');
      // eslint-disable-next-line no-await-in-loop -- one attachment at a time, in note order
      const pending = peekPendingAttachment(pendingId, ownerId) ?? (await getPendingAttachmentBlob(pendingId, note.id, ownerId));
      if (!pending) {
        // eslint-disable-next-line no-await-in-loop -- one attachment at a time, in note order
        synced.push(await recoverUploadedAttachment(note, attachment, pendingId, ownerId));
        continue;
      }
      // eslint-disable-next-line no-await-in-loop -- one attachment at a time, in note order
      const result = await store.upload(note.id, attachment.id, pending.blob, pending.mimeType, ownerId);
      synced.push({
        ...attachment,
        storagePath: `${ATTACHMENT_R2_PREFIX}${result.objectKey}`,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
      });
    } catch (error) {
      // The reference stays exactly as it was, so a later save retries it.
      failures.push(error);
      synced.push(attachment);
    }
  }

  const result = { ...note, attachments: synced };
  if (failures.length > 0) throw new AttachmentSyncIncompleteError(result, failures);
  return result;
}

/**
 * A staged reference whose bytes are no longer on this device.
 *
 * The one way that happens is the release-before-persist defect above, which uploaded the bytes and
 * then dropped them, so they may well be in R2 as a provisional upload. If the Worker can serve them
 * (it authorizes a provisional row like a committed one), the reference is rewritten to that upload,
 * and the note's next commit names it and makes it permanent. If not, the reference is left alone:
 * dropping it would decide for the user that the image is gone.
 */
async function recoverUploadedAttachment(
  note: Note,
  attachment: Attachment,
  pendingId: string,
  ownerId: string,
): Promise<Attachment> {
  let blob: Blob | undefined;
  try {
    blob = await getAttachmentBlobStore().download(note.id, attachment.id, ownerId);
  } catch {
    blob = undefined;
  }
  // Only a real, non-empty body proves the upload landed.
  if (!(blob instanceof Blob) || blob.size === 0) {
    throw new Error(`Missing local blob for pending attachment ${pendingId}`);
  }
  return {
    ...attachment,
    storagePath: `${ATTACHMENT_R2_PREFIX}${buildAttachmentObjectKey(ownerId, note.id, attachment.id)}`,
    mimeType: attachment.mimeType ?? (blob.type || undefined),
    sizeBytes: blob.size,
  };
}

/**
 * Releases the staged copies the upload made redundant, once [uploaded] is persisted.
 *
 * Only an attachment that was staged in [snapshot] **and** carries an `r2:` path in [uploaded] is
 * released: that is what proves another copy exists. Deciding from [uploaded] alone would release one
 * that the upload deliberately kept staged because it failed. The same rule as Kotlin's
 * `AttachmentSyncService.confirmCommittedAttachments`.
 */
export async function releaseUploadedPendingAttachments(
  snapshot: Note,
  uploaded: Note,
  ownerId?: string,
): Promise<void> {
  const nowInR2 = new Set(
    uploaded.attachments
      .filter((attachment) => attachment.storagePath.startsWith(ATTACHMENT_R2_PREFIX))
      .map((attachment) => attachment.id),
  );
  for (const attachment of snapshot.attachments) {
    if (!isPendingAttachment(attachment.storagePath) || !nowInR2.has(attachment.id)) continue;
    // eslint-disable-next-line no-await-in-loop -- best-effort deletes, one at a time
    await releasePendingAttachment(
      attachment.storagePath.slice(ATTACHMENT_PENDING_PREFIX.length),
      uploaded.id,
      ownerId,
    );
  }
}

export async function deleteAttachmentsForNote(
  noteId: string,
  attachments: Attachment[],
): Promise<void> {
  if (!isR2AttachmentsEnabled() || attachments.length === 0) return;
  const store = getAttachmentBlobStore();
  await Promise.all(
    attachments.map(async (attachment) => {
      if (isPendingAttachment(attachment.storagePath)) {
        await releasePendingAttachment(
          attachment.storagePath.slice(ATTACHMENT_PENDING_PREFIX.length),
          noteId,
        );
        return;
      }
      try {
        await store.delete(noteId, attachment.id);
      } catch {
        // Live-note edits prefer an orphan blob over failing the save.
      }
    }),
  );
}

/**
 * R2 GC after the server note delete has committed. Throws if any remote delete
 * fails so the pending-GC marker stays and a later pull can retry.
 */
export async function gcAttachmentsAfterNoteDelete(
  noteId: string,
  attachments: Attachment[],
): Promise<void> {
  if (!isR2AttachmentsEnabled() || attachments.length === 0) return;
  const scope = captureOwnerScope();
  const store = getAttachmentBlobStore();
  const failures: unknown[] = [];
  for (const attachment of attachments) {
    if (!scope.isActive()) return;
    if (isPendingAttachment(attachment.storagePath)) {
      await releasePendingAttachment(
        attachment.storagePath.slice(ATTACHMENT_PENDING_PREFIX.length),
        noteId,
        scope.ownerId ?? undefined,
      );
      continue;
    }
    try {
      if (scope.ownerId) await store.delete(noteId, attachment.id, scope.ownerId);
      else await store.delete(noteId, attachment.id);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw failures[0] instanceof Error
      ? failures[0]
      : new Error(`Attachment GC failed for note ${noteId}`);
  }
}

/**
 * Image cleanup for notes whose permanent delete still offers Undo (AUDIT-003).
 *
 * Deleting an image's bytes claims it, and restore_note deliberately keeps a claimed image
 * deleted, so cleanup run while Undo is still on offer brought the note back without its images.
 * Held here, in memory, until the Undo closes: after a reload there is no Undo left to protect, and
 * the persisted pending-GC marker lets the next sync finish the cleanup.
 */
const deferredAttachmentGc = new Map<string, { attachments: Attachment[]; scope: ReturnType<typeof captureOwnerScope> }>();
const deferredKey = (noteId: string) => `${resolveOwnerId()}:${noteId}`;

export function deferAttachmentGc(noteId: string, attachments: Attachment[]): void {
  deferredAttachmentGc.set(deferredKey(noteId), { attachments, scope: captureOwnerScope() });
}

export function isAttachmentGcDeferred(noteId: string): boolean {
  return deferredAttachmentGc.has(deferredKey(noteId));
}

/** Undo was taken: the images stay. The pending-GC marker is cleared by markRestored. */
export function cancelDeferredAttachmentGc(noteIds: string[]): void {
  for (const id of noteIds) deferredAttachmentGc.delete(deferredKey(id));
}

/** Undo closed without being taken: clean up now, as an immediate delete would have. */
export async function runDeferredAttachmentGc(noteIds: string[]): Promise<void> {
  const tomb = useTombstoneStore.getState();
  for (const noteId of noteIds) {
    const held = deferredAttachmentGc.get(deferredKey(noteId));
    deferredAttachmentGc.delete(deferredKey(noteId));
    if (!held || !held.scope.isActive() || tomb.isRestored(noteId)) continue;
    const { attachments, scope } = held;
    try {
      await gcAttachmentsAfterNoteDelete(noteId, attachments);
      if (scope.isActive()) useTombstoneStore.getState().clearPendingAttachmentGc(noteId);
    } catch {
      // Marker stays; the next snapshot or pull retries.
    }
  }
}

/** Test-only reset of the in-memory deferrals. */
export function resetDeferredAttachmentGcForTests(): void {
  deferredAttachmentGc.clear();
}

export async function retryPendingAttachmentGc(): Promise<void> {
  const scope = captureOwnerScope();
  const tomb = useTombstoneStore.getState();
  for (const [noteId, attachmentIds] of tomb.pendingAttachmentGcEntries()) {
    if (!scope.isActive()) return;
    if (isAttachmentGcDeferred(noteId)) continue;
    if (tomb.isRestored(noteId)) {
      tomb.clearPendingAttachmentGc(noteId);
      continue;
    }
    const attachments = attachmentIds.map((id) => ({
      id,
      noteId: Number.parseInt(noteId, 10) || 0,
      storagePath: `${ATTACHMENT_R2_PREFIX}gc/${noteId}/${id}`,
      type: 'image',
    }));
    try {
      await gcAttachmentsAfterNoteDelete(noteId, attachments);
      useTombstoneStore.getState().clearPendingAttachmentGc(noteId);
    } catch {
      // Marker stays; the next snapshot or pull retries.
    }
  }
  if (scope.isActive()) await sweepServerPendingDeletedAttachments();
}

async function sweepServerPendingDeletedAttachments(): Promise<void> {
  if (!isR2AttachmentsEnabled()) return;
  const scope = captureOwnerScope();
  let pending;
  try {
    pending = await listPendingDeletedAttachments();
  } catch {
    return;
  }
  const tomb = useTombstoneStore.getState();
  const store = getAttachmentBlobStore();
  for (const row of pending) {
    if (!scope.isActive()) return;
    if (tomb.isRestored(row.noteId) || isAttachmentGcDeferred(row.noteId)) continue;
    try {
      await store.delete(row.noteId, row.attachmentId, scope.ownerId ?? undefined);
      if (!scope.isActive()) return;
      await purgeDeletedNoteAttachment(row.attachmentId, row.noteId, scope.ownerId ?? undefined);
    } catch {
      // Prefer orphan storage; the next pull retries.
    }
  }
}

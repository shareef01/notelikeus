import { readStoredNote, type StoredNoteState } from '@/lib/local/notesLocalRepository';
import { authoredContentEqual } from '@/lib/notes/conflictResolution';
import type { Attachment } from '@/types/attachment';
import type { Label } from '@/types/label';
import type { Note } from '@/types/note';

/** Fields one action can change without meaning to say anything about the others. */
const FLAGS = ['color', 'isPinned', 'isArchived', 'isTrashed', 'position', 'reminderTimestamp'] as const;

/** Title, body and checklist. */
export function sameWords(a: Note, b: Note): boolean {
  return authoredContentEqual({ ...a, labels: [] }, { ...b, labels: [] });
}

/**
 * Whether the disk has not caught up with [base] yet: a cloud snapshot is shown before it is
 * mirrored. Told by the server stamp only; client clocks differ between devices.
 */
function diskIsBehind(base: Note, stored: Note, pending: boolean): boolean {
  return !pending && (base.serverUpdatedAt ?? 0) > (stored.serverUpdatedAt ?? 0);
}

/** Whether [stored] holds words, or a place in or out of Trash, that [base] never showed. */
export function changedSince(base: Note, stored: Note, pending: boolean): boolean {
  return !diskIsBehind(base, stored, pending) && (!sameWords(base, stored) || base.isTrashed !== stored.isTrashed);
}

function take<K extends keyof Note>(target: Note, source: Note, key: K): void {
  target[key] = source[key];
}

function mergeLabels(base: Label[], ours: Label[], stored: Label[]): Label[] {
  const before = new Map(base.map((label) => [label.id, label]));
  const kept = new Set(ours.map((label) => label.id));
  const touched = ours.filter((label) => before.get(label.id)?.name !== label.name);
  const replaced = new Set(touched.map((label) => label.id));
  return [
    ...stored.filter((label) => !replaced.has(label.id) && (kept.has(label.id) || !before.has(label.id))),
    ...touched,
  ];
}

/**
 * Per image. One this writer left alone follows the disk, but is only dropped when the disk's
 * missing it can mean a removal: a row pulled from the cloud does not list the uploaded ones.
 */
function mergeAttachments(
  base: Attachment[], ours: Attachment[], stored: Attachment[], removed: Set<string>,
): Attachment[] {
  const before = new Map(base.map((a) => [a.id, a]));
  const onDisk = new Map(stored.map((a) => [a.id, a]));
  const mine = new Set(ours.map((a) => a.id));
  const merged = ours.flatMap((attachment) => {
    const was = before.get(attachment.id);
    if (!was || JSON.stringify(was) !== JSON.stringify(attachment)) return [attachment];
    const now = onDisk.get(attachment.id);
    if (now) return [now];
    return removed.has(attachment.id) || attachment.storagePath.startsWith('pending:') ? [] : [attachment];
  });
  return [...merged, ...stored.filter((a) => !mine.has(a.id) && !before.has(a.id))];
}

export type Resolution =
  | { kind: 'write'; note: Note }
  /** The note was deleted and this write carried no words of its own. */
  | { kind: 'drop' }
  /** Both sides changed the words: ours has to become a note of its own. */
  | { kind: 'conflict' };

/** An image the writer merely still holds does not come back once removed; adding it again does. */
function withoutRemovedImages(base: Note | null, ours: Note, removed: Set<string>): Note {
  const held = new Set(base?.attachments.map((a) => a.id));
  const attachments = ours.attachments.filter((a) => !(removed.has(a.id) && held.has(a.id)));
  return attachments.length === ours.attachments.length ? ours : { ...ours, attachments };
}

/**
 * A three-way merge of [ours], which a writer derived from [base], with what is on disk now. Every
 * write carries the whole note, so without this a writer holding an older copy would put it back
 * over another tab's work. [base] is null for a note the writer is creating.
 */
export function resolveWrite(base: Note | null, draft: Note, stored: StoredNoteState): Resolution {
  const ours = withoutRemovedImages(base, draft, stored.removedAttachmentIds);
  const disk = stored.note;
  if (!disk) {
    if (!stored.deleted || !base) return { kind: 'write', note: ours };
    return sameWords(ours, base) ? { kind: 'drop' } : { kind: 'conflict' };
  }
  if (!base) return sameWords(ours, disk) ? { kind: 'write', note: ours } : { kind: 'conflict' };
  if (diskIsBehind(base, disk, stored.pending)) return { kind: 'write', note: ours };

  const weChangedWords = !sameWords(ours, base);
  if (weChangedWords && !sameWords(disk, base) && !sameWords(ours, disk)) return { kind: 'conflict' };

  const merged: Note = { ...ours };
  if (!weChangedWords) {
    take(merged, disk, 'title');
    take(merged, disk, 'content');
    take(merged, disk, 'checklist');
  }
  for (const key of FLAGS) {
    if (ours[key] === base[key]) take(merged, disk, key);
  }
  if (merged.isTrashed) merged.isArchived = false;
  if (merged.isTrashed || merged.isArchived) merged.isPinned = false;
  merged.labels = mergeLabels(base.labels, ours.labels, disk.labels);
  merged.attachments = mergeAttachments(
    base.attachments, ours.attachments, disk.attachments, stored.removedAttachmentIds);
  merged.timestamp = Math.max(ours.timestamp, disk.timestamp);
  // An unsent row keeps its own stamp; a newer one from another tab's screen says nothing about it.
  if (stored.pending || (disk.serverUpdatedAt ?? 0) > (merged.serverUpdatedAt ?? 0)) {
    merged.serverUpdatedAt = disk.serverUpdatedAt;
  }
  return { kind: 'write', note: merged };
}

/** What IndexedDB holds for the note; null when there is no row or it cannot be read. */
export async function storedCopy(ownerId: string, noteId: string): Promise<Note | null> {
  try {
    return await readStoredNote(ownerId, noteId);
  } catch {
    return null;
  }
}

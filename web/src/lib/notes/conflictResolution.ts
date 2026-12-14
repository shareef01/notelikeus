import { ATTACHMENT_PENDING_PREFIX } from '@/lib/attachments/attachmentPaths';
import type { Note } from '@/types/note';

/**
 * What a sync conflict leaves behind: the cloud version keeps the note's id and the other version
 * becomes a new note whose title says so. Shared by the push queue (pendingPushes.ts), the editor
 * (editorConflict.ts) and the card marker, so every path writes — and recognises — the same title,
 * which is also the one the Kotlin client writes (ConflictResolution.kt).
 */

export const CONFLICTED_COPY_SUFFIX = ' (conflicted copy)';
const CONFLICTED_COPY_BLANK_TITLE = 'Conflicted copy';
/** `validate_note_payload` rejects longer titles; a copy that can never upload is not preserved. */
const MAX_TITLE_LENGTH = 2000;

function checklistKey(note: Note): string {
  return JSON.stringify([...note.checklist]
    .sort((a, b) => a.position - b.position)
    .map((item) => [item.isChecked, item.text]));
}

function labelsKey(note: Note): string {
  return JSON.stringify(note.labels
    .map((label) => label.name)
    .sort());
}

/**
 * Whether two versions carry the same words: title, body, labels, checklist.
 *
 * Narrower than `notesUserContentEqual` on purpose. Pin, colour and order are not worth a duplicate
 * note, and attachment paths change on their own (a pending upload becomes `r2:` when it lands), so
 * comparing them would read this device's own upload echoing back as another device's edit.
 */
export function authoredContentEqual(a: Note, b: Note): boolean {
  return (
    a.title === b.title &&
    a.content === b.content &&
    checklistKey(a) === checklistKey(b) &&
    labelsKey(a) === labelsKey(b)
  );
}

/**
 * [local] as a new, never-synced note under [localId], without attachments: their cloud rows and
 * pending bytes are keyed to the original's id, and pointing a second note at them would break
 * both. Callers re-stage the pending ones under the copy (withPendingAttachments), since those
 * exist nowhere else.
 */
export function conflictedCopyOf(local: Note, localId: number): Note {
  const title =
    local.title.trim().length === 0
      ? CONFLICTED_COPY_BLANK_TITLE
      : local.title.slice(0, MAX_TITLE_LENGTH - CONFLICTED_COPY_SUFFIX.length) + CONFLICTED_COPY_SUFFIX;
  return {
    ...local,
    id: String(localId),
    localId,
    title,
    serverUpdatedAt: null,
    attachments: [],
    checklist: local.checklist.map((item, index) => ({ ...item, id: `chk-${localId}-${index}` })),
  };
}

/**
 * The conflicted copy of [local] already among [notes], so that a retry after a lost acknowledgement
 * does not record one conflict twice.
 */
export function findConflictedCopy(local: Note, notes: Note[]): Note | undefined {
  const wanted = conflictedCopyOf(local, 0);
  const images = local.attachments.filter((a) => a.storagePath.startsWith(ATTACHMENT_PENDING_PREFIX)).length;
  return notes.find((note) => note.id !== local.id && !note.isTrashed
    && note.color === wanted.color && note.attachments.length >= images
    && authoredContentEqual(note, wanted));
}

/**
 * A short fingerprint of [note]'s words (the fields {@link authoredContentEqual} compares), for
 * recognising later that a cloud copy still says exactly what the user deleted.
 *
 * Not a secret and not cryptographic: it is kept in unsealed localStorage beside the tombstone, so
 * it is a 53-bit hash (cyrb53) rather than anything reversible. A wrong match would need two
 * different texts for the same note id to hash alike — about one in 2^53.
 */
export function authoredContentDigest(note: Note): string {
  // UTF-16 length framing is shared with Kotlin. User text cannot impersonate boundaries.
  const field = (value: string) => `${value.length}:${value}`;
  const checklist = [...note.checklist].sort((a, b) => a.position - b.position);
  const labels = note.labels.map((label) => label.name).sort();
  const key = 'v2|' + field(note.title) + field(note.content) +
    `${checklist.length}:` + checklist.map((item) => `${item.isChecked ? 1 : 0}${field(item.text)}`).join('') +
    `${labels.length}:` + labels.map(field).join('');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < key.length; i++) {
    const ch = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  // Old tombstones conservatively mismatch and preserve the cloud copy; never acknowledge
  // a delimiter-colliding edit using a legacy digest.
  return 'v2:' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Whether [title] is one a conflict resolution wrote (every client writes the same suffix). */
export function isConflictedCopyTitle(title: string): boolean {
  return title === CONFLICTED_COPY_BLANK_TITLE || title.endsWith(CONFLICTED_COPY_SUFFIX);
}

/** A note's flags: everything a user changes that is not its words (SDI-03). */
export interface NoteFlags {
  isPinned: boolean;
  color: number;
  isArchived: boolean;
  isTrashed: boolean;
  reminderTimestamp: number | null;
}

/**
 * What this device and the cloud last agreed a note was: its words' digest and its flags. Kept on
 * the pending-push marker, so a refused push can tell which side changed what. Not a secret: the
 * digest is the same 53-bit fingerprint the tombstones keep, and flags are not words.
 */
export interface SyncedBase {
  digest: string;
  flags: NoteFlags;
}

export function noteFlagsOf(note: Note): NoteFlags {
  return {
    isPinned: note.isPinned,
    color: note.color,
    isArchived: note.isArchived,
    isTrashed: note.isTrashed,
    reminderTimestamp: note.reminderTimestamp ?? null,
  };
}

export function syncedBaseOf(note: Note): SyncedBase {
  return { digest: authoredContentDigest(note), flags: noteFlagsOf(note) };
}

/** Each flag from [local] when it changed here since [base], otherwise from [cloud]. */
export function mergeNoteFlags(local: NoteFlags, base: NoteFlags, cloud: NoteFlags): NoteFlags {
  const pick = <K extends keyof NoteFlags>(key: K): NoteFlags[K] => (local[key] !== base[key] ? local[key] : cloud[key]);
  return {
    isPinned: pick('isPinned'),
    color: pick('color'),
    isArchived: pick('isArchived'),
    isTrashed: pick('isTrashed'),
    reminderTimestamp: pick('reminderTimestamp'),
  };
}

const sameFlags = (a: NoteFlags, b: NoteFlags) =>
  a.isPinned === b.isPinned && a.color === b.color && a.isArchived === b.isArchived &&
  a.isTrashed === b.isTrashed && a.reminderTimestamp === b.reminderTimestamp;

export type CloudMerge = { kind: 'accept' } | { kind: 'fork' } | { kind: 'merged'; note: Note };

/**
 * Combines [local] (unconfirmed) with [cloud] (the cloud's newer version) against [base], the version
 * both last agreed on — the same rule as Rust `conflict::merge_with_cloud` and Kotlin
 * `ConflictResolution.mergeWithCloud`, pinned by `contracts/sync/scenarios.json`. Words: whichever
 * side changed them, and a fork only when both changed them differently. Flags: each from the side
 * that changed it, this device's value when both did. The merged note is the cloud's otherwise.
 */
export function mergeWithCloud(local: Note, cloud: Note, base: SyncedBase): CloudMerge {
  const wordsEqual = authoredContentEqual(local, cloud);
  const localWordsChanged = authoredContentDigest(local) !== base.digest;
  const cloudWordsChanged = authoredContentDigest(cloud) !== base.digest;
  if (!wordsEqual && localWordsChanged && cloudWordsChanged) return { kind: 'fork' };
  const flags = mergeNoteFlags(noteFlagsOf(local), base.flags, noteFlagsOf(cloud));
  const words = localWordsChanged && !cloudWordsChanged
    ? { title: local.title, content: local.content, labels: local.labels, checklist: local.checklist }
    : {};
  const merged: Note = { ...cloud, ...words, ...flags };
  if (authoredContentEqual(merged, cloud) && sameFlags(flags, noteFlagsOf(cloud))) return { kind: 'accept' };
  return { kind: 'merged', note: merged };
}

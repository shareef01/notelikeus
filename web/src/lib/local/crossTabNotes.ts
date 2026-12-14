import { getOwnerMeta, listStoredNotes, readStoredNote } from '@/lib/local/notesLocalRepository';
import { resolveOwnerId } from '@/lib/local/ownerNamespace';
import { notesEqual } from '@/lib/notes/noteEquality';
import { useNotesStore } from '@/store/notesStore';
import { useTombstoneStore } from '@/store/tombstoneStore';
import type { Note } from '@/types/note';

/**
 * Keeps this tab's notes current with edits made in other tabs.
 *
 * Every action writes the whole note from memory, so a tab holding an older copy would put it back
 * over newer words the next time it pinned, recoloured or relabelled that note. A tab that commits
 * an edit announces the ids, and the others re-read those rows from IndexedDB. Only ids travel on
 * the channel, never note content.
 */
const CHANNEL_NAME = 'notelikeus-notes';
const TOMBSTONE_KEY = 'notelikeus-deleted-notes';

interface NotesChanged {
  ownerId: string;
  ids: string[];
}

let channel: BroadcastChannel | null = null;
// Applied one message at a time, so a slower, older read never lands after a newer one.
let applying: Promise<void> = Promise.resolve();

function notesChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  channel ??= new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

export function announceNotesChanged(ownerId: string, ids: string[]): void {
  if (ids.length) notesChannel()?.postMessage({ ownerId, ids } satisfies NotesChanged);
}

/** Above this many ids, one read of the whole library is cheaper than a read per row. */
const BULK_READ_ABOVE = 50;

/** The stored version of each id, null for a deleted row. A row that cannot be opened is left out. */
async function readRows(ownerId: string, ids: string[]): Promise<Map<string, Note | null>> {
  const rows = new Map<string, Note | null>();
  if (ids.length > BULK_READ_ABOVE) {
    const { notes, unreadable } = await listStoredNotes(ownerId);
    const stored = new Map(notes.map((note) => [note.id, note]));
    const closed = new Set(unreadable.map((ref) => ref.id));
    for (const id of ids) {
      if (!closed.has(id)) rows.set(id, stored.get(id) ?? null);
    }
    return rows;
  }
  for (const id of ids) rows.set(id, await readStoredNote(ownerId, id));
  return rows;
}

/**
 * Puts what IndexedDB now holds for [ids] into the store, after something other than the store
 * wrote those rows: another tab, or a page pulled from the cloud. One store update for all of them.
 */
export async function refreshNotesFromDisk(
  ownerId: string,
  ids: string[],
  // A pulled row does not list the note's uploaded pictures; hydration adds them back later.
  { keepShownAttachments = false } = {},
  rereads = 2,
): Promise<void> {
  if (ids.length === 0 || ownerId !== resolveOwnerId()) return;
  const before = new Map(useNotesStore.getState().notes.map((note) => [note.id, note]));
  const rows = await readRows(ownerId, ids);
  const meta = keepShownAttachments ? await getOwnerMeta(ownerId) : null;
  if (ownerId !== resolveOwnerId()) return;

  const shown = new Map(useNotesStore.getState().notes.map((note) => [note.id, note]));
  let changed = false;
  // Written to the screen while the rows were being read: that read is older than what is shown.
  const stale: string[] = [];
  for (const [id, row] of rows) {
    const current = shown.get(id);
    if (current !== before.get(id)) {
      stale.push(id);
      continue;
    }
    if (!row) {
      changed = shown.delete(id) || changed;
      continue;
    }
    const listed = new Set(row.attachments.map((attachment) => attachment.id));
    // Shown is not the same as still attached: a removed image is not kept.
    for (const gone of meta?.removedImages?.[id] ?? []) listed.add(gone);
    const kept = keepShownAttachments
      ? (current?.attachments.filter((attachment) => !listed.has(attachment.id)) ?? [])
      : [];
    const note = kept.length ? { ...row, attachments: [...row.attachments, ...kept] } : row;
    if (current && notesEqual(current, note)) continue;
    shown.set(id, note);
    changed = true;
  }
  if (changed) {
    useNotesStore.setState({ notes: [...shown.values()], status: 'ready', error: null });
  }
  if (stale.length && rereads > 0) {
    await refreshNotesFromDisk(ownerId, stale, { keepShownAttachments }, rereads - 1);
  }
}

export function startCrossTabNotesSync(): () => void {
  const target = notesChannel();
  const onMessage = (event: MessageEvent<NotesChanged>) => {
    applying = applying
      .then(() => refreshNotesFromDisk(event.data.ownerId, event.data.ids))
      // An unreadable row keeps what this tab already shows.
      .catch((error: unknown) => {
        console.warn('[Notelikeus] Could not apply a note changed in another tab:', error);
      });
  };
  // Another tab's permanent delete must not be erased by this tab's next write of the same key.
  const onStorage = (event: StorageEvent) => {
    if (event.key === TOMBSTONE_KEY) void useTombstoneStore.persist.rehydrate();
  };
  target?.addEventListener('message', onMessage);
  window.addEventListener('storage', onStorage);
  return () => {
    target?.removeEventListener('message', onMessage);
    window.removeEventListener('storage', onStorage);
  };
}

import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetNotesCryptoKeyForTests } from '@/lib/crypto/notesCryptoKey';
import { NOTES_DB_NAME } from '@/lib/local/constants';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { listPendingPushes, putLocalEdit, putNote } from '@/lib/local/notesLocalRepository';
import { mergeWithCloud, syncedBaseOf } from '@/lib/notes/conflictResolution';
import { rememberNoteRevision } from '@/lib/supabase/revisionStore';
import { createEmptyNote, type Note } from '@/types/note';

/** SDI-03: flags merge instead of being dropped, or splitting a note into a conflicted copy. */
const note = (content: string, extra: Partial<Note> = {}): Note => ({
  ...createEmptyNote({ id: '1', localId: 1, title: 'Groceries', content }),
  ...extra,
});

describe('mergeWithCloud', () => {
  const base = syncedBaseOf(note('milk'));

  it('keeps flags changed on different sides', () => {
    const merge = mergeWithCloud(note('milk', { isTrashed: true }), note('milk', { reminderTimestamp: 9_000, color: 4 }), base);
    expect(merge.kind).toBe('merged');
    if (merge.kind !== 'merged') return;
    expect(merge.note).toMatchObject({ isTrashed: true, reminderTimestamp: 9_000, color: 4, content: 'milk' });
  });

  it('keeps words changed on one side only, without a copy', () => {
    const merge = mergeWithCloud(note('milk, bread'), note('milk', { isArchived: true }), base);
    expect(merge.kind).toBe('merged');
    if (merge.kind !== 'merged') return;
    expect(merge.note).toMatchObject({ content: 'milk, bread', isArchived: true });
    // A cloud that already holds everything is accepted as it is.
    expect(mergeWithCloud(note('milk'), note('milk', { isArchived: true }), base)).toEqual({ kind: 'accept' });
  });

  it('still forks when both sides changed the words differently', () => {
    expect(mergeWithCloud(note('milk, bread', { isPinned: true }), note('milk, eggs'), base)).toEqual({ kind: 'fork' });
  });

  it("takes this device's value for a flag both changed", () => {
    const merge = mergeWithCloud(note('milk', { color: 3 }), note('milk', { color: 5 }), base);
    expect(merge.kind === 'merged' && merge.note.color).toBe(3);
  });
});

describe('the pending-push marker records the confirmed version', () => {
  const USER = 'user-a';
  beforeEach(async () => {
    await resetNotesDatabaseForTests();
    await resetNotesCryptoKeyForTests();
    indexedDB.deleteDatabase(NOTES_DB_NAME);
    await resetNotesDatabaseForTests();
  });

  it('takes the base from the stored row on the first edit, and keeps it on later ones', async () => {
    const confirmed = note('milk', { serverUpdatedAt: 1_000 });
    await putNote(USER, confirmed);
    await rememberNoteRevision(USER, '1', 4);
    await putLocalEdit(USER, { ...confirmed, isPinned: true, timestamp: 2 });
    await putLocalEdit(USER, { ...confirmed, isPinned: true, content: 'milk, eggs', timestamp: 3 });
    const marker = (await listPendingPushes(USER))['1'];
    expect(marker).toMatchObject({ baseRevision: 4, seq: 2, base: syncedBaseOf(confirmed) });
  });

  it('records none for a note the cloud has never seen', async () => {
    await putLocalEdit(USER, note('written offline'));
    expect((await listPendingPushes(USER))['1'].base).toBeUndefined();
  });
});

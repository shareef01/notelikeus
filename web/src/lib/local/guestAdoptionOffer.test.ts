import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_OWNER_ID, NOTES_DB_NAME } from '@/lib/local/constants';
import { resetNotesDatabaseForTests } from '@/lib/local/idb';
import { abortNextPutNotesForTests, listNotes, putNote } from '@/lib/local/notesLocalRepository';
import {
  getPendingAttachment,
  putPendingAttachment,
} from '@/lib/local/pendingAttachmentRepository';
import { createEmptyNote, type Note } from '@/types/note';
import {
  getGuestAdoptionOffer,
  importGuestNotes,
  keepGuestNotesSeparate,
} from '@/lib/local/guestAdoptionOffer';
import { hasGuestAdoptionIntent } from '@/lib/local/guestAdoptionIntent';

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({ auth: {} }),
  isSupabaseBackendEnabled: () => true,
}));

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function guestNote(localId: number, extra: Partial<Note> = {}): Note {
  return createEmptyNote({
    localId,
    id: `00000000-0000-4000-8000-${String(localId).padStart(12, '0')}`,
    title: `Guest ${localId}`,
    content: `Body ${localId}`,
    ...extra,
  });
}

const titles = async (owner: string) => (await listNotes(owner)).map((n) => n.title).sort();

/** docs/GUEST_ADOPTION.md, web client. */
describe('guest notes at sign-in', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await resetNotesDatabaseForTests();
    indexedDB.deleteDatabase(NOTES_DB_NAME);
    await resetNotesDatabaseForTests();
  });

  it('offers nothing when there are no guest notes', async () => {
    expect(await getGuestAdoptionOffer(USER_A)).toBeNull();
  });

  it('offers the guest notes with their picture count, without any intent signal', async () => {
    expect(hasGuestAdoptionIntent()).toBe(false);
    await putNote(GUEST_OWNER_ID, guestNote(1));
    await putNote(
      GUEST_OWNER_ID,
      guestNote(2, {
        attachments: [{ id: 'att-1', type: 'image', mimeType: 'image/png', sizeBytes: 3 } as Note['attachments'][number]],
      }),
    );
    const offer = await getGuestAdoptionOffer(USER_A);
    expect(offer).toMatchObject({ notes: 2, pictures: 1 });
    // Asking moved nothing.
    expect(await titles(USER_A)).toEqual([]);
    expect(await titles(GUEST_OWNER_ID)).toEqual(['Guest 1', 'Guest 2']);
  });

  it('Not now decides nothing: the same notes are offered again', async () => {
    await putNote(GUEST_OWNER_ID, guestNote(1));
    expect(await getGuestAdoptionOffer(USER_A)).not.toBeNull();
    expect(await getGuestAdoptionOffer(USER_A)).not.toBeNull();
  });

  it('Keep separate is remembered per account and per set of notes', async () => {
    await putNote(GUEST_OWNER_ID, guestNote(1));
    keepGuestNotesSeparate(USER_A, (await getGuestAdoptionOffer(USER_A))!);
    expect(await getGuestAdoptionOffer(USER_A)).toBeNull();
    expect(await titles(GUEST_OWNER_ID)).toEqual(['Guest 1']);
    expect(await titles(USER_A)).toEqual([]);
    // Another account decides for itself.
    expect(await getGuestAdoptionOffer(USER_B)).not.toBeNull();
    // Notes written later are offered again.
    await putNote(GUEST_OWNER_ID, guestNote(2));
    expect(await getGuestAdoptionOffer(USER_A)).toMatchObject({ notes: 2 });
  });

  it('Import copies notes with labels and pictures into a non-empty account, then clears the guest copies', async () => {
    await putNote(USER_A, createEmptyNote({ localId: 50, id: 'existing-note', title: 'Already mine' }));
    await putNote(GUEST_OWNER_ID, guestNote(1, { labels: [{ id: 'l1', name: 'Travel' }, { id: 'l2', name: 'Ideas' }] }));
    await putNote(GUEST_OWNER_ID, guestNote(2));
    await putPendingAttachment({
      ownerId: GUEST_OWNER_ID,
      noteId: guestNote(2).id,
      attachmentId: 'att-2',
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      mimeType: 'image/png',
      sizeBytes: 3,
      createdAt: 1,
    });

    await importGuestNotes(USER_A, (await getGuestAdoptionOffer(USER_A))!);

    expect(await titles(USER_A)).toEqual(['Already mine', 'Guest 1', 'Guest 2']);
    expect((await listNotes(USER_A)).find((n) => n.title === 'Guest 1')!.labels.map((l) => l.name)).toEqual(['Travel', 'Ideas']);
    expect(await getPendingAttachment(USER_A, guestNote(2).id, 'att-2')).not.toBeNull();
    expect(await titles(GUEST_OWNER_ID)).toEqual([]);
    expect(await getGuestAdoptionOffer(USER_A)).toBeNull();
  });

  it('does not import guest notes added after consent was requested', async () => {
    await putNote(GUEST_OWNER_ID, guestNote(1));
    const offer = (await getGuestAdoptionOffer(USER_A))!;
    await putNote(GUEST_OWNER_ID, guestNote(2));

    await expect(importGuestNotes(USER_A, offer)).rejects.toThrow('Guest notes changed');
    expect(await titles(USER_A)).toEqual([]);
    expect(await titles(GUEST_OWNER_ID)).toEqual(['Guest 1', 'Guest 2']);
  });

  it('a retry after a crash between copying and cleanup does not duplicate', async () => {
    const note = guestNote(1);
    await putNote(GUEST_OWNER_ID, note);
    const offer = (await getGuestAdoptionOffer(USER_A))!;
    // The copy landed, then the tab died before the guest copy was removed.
    await putNote(USER_A, note);

    await importGuestNotes(USER_A, offer);
    await importGuestNotes(USER_A, offer);

    expect(await titles(USER_A)).toEqual(['Guest 1']);
    expect(await titles(GUEST_OWNER_ID)).toEqual([]);
  });

  it('a failed import keeps every guest note and records no decision', async () => {
    await putNote(GUEST_OWNER_ID, guestNote(1));
    await putNote(GUEST_OWNER_ID, guestNote(2));
    const offer = (await getGuestAdoptionOffer(USER_A))!;
    abortNextPutNotesForTests();

    await expect(importGuestNotes(USER_A, offer)).rejects.toThrow();

    expect(await titles(GUEST_OWNER_ID)).toEqual(['Guest 1', 'Guest 2']);
    expect(await titles(USER_A)).toEqual([]);
    expect(await getGuestAdoptionOffer(USER_A)).not.toBeNull();

    await importGuestNotes(USER_A, offer);
    expect(await titles(USER_A)).toEqual(['Guest 1', 'Guest 2']);
  });

  it('never offers guest notes to the guest namespace itself', async () => {
    await putNote(GUEST_OWNER_ID, guestNote(1));
    expect(await getGuestAdoptionOffer(GUEST_OWNER_ID)).toBeNull();
  });
});

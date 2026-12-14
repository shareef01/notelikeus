/**
 * Guest notes at sign-in, as `docs/GUEST_ADOPTION.md` requires on every client.
 *
 * Signing in never copies or uploads guest notes. When the browser holds guest notes this account
 * has not decided about, the app asks: Import guest notes, Keep separate, or Not now (the default,
 * which decides nothing). A decision is remembered per account against a fingerprint of the guest
 * notes, so the same notes are asked about once and notes written later are offered again.
 *
 * Import reuses {@link adoptGuestNotesIntoAccount}: copy, verify, then remove the guest copies. A
 * retry after a crash finds the identical copies already in the account and only finishes the
 * cleanup, so it never duplicates. The decision is recorded only after that succeeds.
 */
import { GUEST_OWNER_ID } from '@/lib/local/constants';
import { listNotes } from '@/lib/local/notesLocalRepository';
import { adoptGuestNotesIntoAccount } from '@/lib/local/adoptGuestNotes';
import type { Note } from '@/types/note';

export interface GuestAdoptionOffer {
  notes: number;
  pictures: number;
  fingerprint: string;
}

export class GuestAdoptionOfferChanged extends Error {
  constructor() {
    super('Guest notes changed after the import prompt was opened');
  }
}

const DECISION_KEY_PREFIX = 'notelikeus-guest-notes-decided:';

async function fingerprintOf(notes: Note[]): Promise<string> {
  const parts = notes
    .map((note) => `${note.id}:${note.timestamp}:${(note.attachments ?? []).map((a) => a.id).sort().join(',')}`)
    .sort()
    .join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function decidedFingerprint(userId: string): string | null {
  try {
    return localStorage.getItem(DECISION_KEY_PREFIX + userId);
  } catch {
    return null;
  }
}

function recordDecision(userId: string, fingerprint: string): void {
  try {
    localStorage.setItem(DECISION_KEY_PREFIX + userId, fingerprint);
  } catch {
    // Storage refused: the question simply comes back next time, which is the safe direction.
  }
}

/** The guest notes `userId` could import, or null when there are none or it already decided. */
export async function getGuestAdoptionOffer(userId: string): Promise<GuestAdoptionOffer | null> {
  if (!userId || userId === GUEST_OWNER_ID) return null;
  const guestNotes = await listNotes(GUEST_OWNER_ID);
  if (guestNotes.length === 0) return null;
  const fingerprint = await fingerprintOf(guestNotes);
  if (decidedFingerprint(userId) === fingerprint) return null;
  const pictures = guestNotes.reduce((sum, note) => sum + (note.attachments?.length ?? 0), 0);
  return { notes: guestNotes.length, pictures, fingerprint };
}

/** "Keep separate": the guest notes stay in this browser's guest space, never uploaded. */
export function keepGuestNotesSeparate(userId: string, offer: GuestAdoptionOffer): void {
  recordDecision(userId, offer.fingerprint);
}

/**
 * "Import guest notes": copies them into the account (they upload with the next sync, because the
 * user chose that). Throws, leaving the guest notes in place, if the copy cannot be verified.
 */
export async function importGuestNotes(userId: string, offer: GuestAdoptionOffer): Promise<void> {
  await adoptGuestNotesIntoAccount(userId, {
    requireIntent: false,
    async validateSnapshot(notes) {
      if (await fingerprintOf(notes) !== offer.fingerprint) throw new GuestAdoptionOfferChanged();
    },
  });
  recordDecision(userId, offer.fingerprint);
}

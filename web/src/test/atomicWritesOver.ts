/**
 * The repository's compare-and-write calls, expressed with a test's own single-row fakes, for tests
 * that mock the repository. One writer only: nothing is on disk to merge with.
 */
import type { writeNotesAtomically } from '@/lib/local/notesLocalRepository';
import type { Note } from '@/types/note';

type Put = (ownerId: string, note: Note, removed?: Note['attachments']) => Promise<unknown>;
type Delete = (ownerId: string, noteId: string) => Promise<unknown>;

export function atomicWritesOver(fakes: { put: Put; putEdit: Put; del: Delete }) {
  const write: typeof writeNotesAtomically = async (ownerId, ids, decide, options = {}) => {
    const written: Note[] = [];
    for (const id of ids) {
      const note = decide(id, { note: null, pending: false, deleted: false, removedAttachmentIds: new Set() });
      if (!note) continue;
      if (!options.asEdit) await fakes.put(ownerId, note);
      else if (options.removed?.length) await fakes.putEdit(ownerId, note, options.removed);
      else await fakes.putEdit(ownerId, note);
      written.push(note);
    }
    return written;
  };
  return {
    writeNotesAtomically: write,
    deleteNoteIf: async (ownerId: string, noteId: string) => {
      await fakes.del(ownerId, noteId);
      return true;
    },
  };
}

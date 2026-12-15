import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Note, NoteQueryFilters } from '@/types/note';
import { notesContentEqual, notesEqual } from '@/lib/notes/noteEquality';
import { DEFAULT_NARROWING, narrowingEqual } from '@/lib/query/noteQuery';

export type NotesLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface NotesState {
  notes: Note[];
  status: NotesLoadStatus;
  /**
   * A failure of the *local* store — IndexedDB unavailable, the bootstrap read throwing.
   *
   * Blocking, because when it fires there is nothing to show and no edit that could be kept:
   * the durable local database is the app. Kept separate from {@link syncError} so a network
   * problem can never take the screen away from notes that are sitting on the device.
   */
  error: string | null;
  /**
   * True when {@link error} is a newer build holding the database: retrying the read cannot help, only
   * reloading to the newer code can, so the screen offers Reload instead of Retry. Only meaningful
   * while `error` is set.
   */
  errorNeedsReload: boolean;
  /**
   * A failure to reach or reconcile with the cloud — offline, realtime dropped, a refused
   * reconcile.
   *
   * Never blocking. Local IndexedDB data stays readable and editable throughout; the cloud
   * catching up later is what fixes it, and the next successful sync clears this.
   */
  syncError: string | null;
  /**
   * Ids of rows that are on disk for this owner but could not be opened — almost always the
   * sealing key going missing while the note rows survived.
   *
   * Never blocking, for the same reason {@link syncError} is not: the readable notes are on
   * screen and editable, and the unreadable ciphertext is still on disk and still recoverable if
   * the key comes back. Blocking here would hide working notes over rows nothing can fix right
   * now. Matches what Android does with a quarantined database rather than what it does with a
   * broken one.
   */
  unreadableNoteIds: string[];
  /**
   * The account's cloud notes were deleted from another device, and this browser is holding local
   * notes it has not been allowed to upload.
   *
   * Distinct from {@link syncError}: this is not a failure to fix by retrying, it is a decision the
   * user has to make, and while it is set nothing is pushed. See
   * `lib/supabase/wipeGeneration.ts`.
   */
  cloudWipeNotice: { generation: number; localNoteCount: number } | null;
  filters: NoteQueryFilters;
  setNotes: (notes: Note[]) => void;
  setUnreadableNoteIds: (ids: string[]) => void;
  upsertLocalNote: (note: Note) => void;
  removeLocalNote: (noteId: string) => void;
  setStatus: (status: NotesLoadStatus) => void;
  setError: (error: string, options?: { needsReload?: boolean }) => void;
  clearError: () => void;
  setSyncError: (error: string) => void;
  clearSyncError: () => void;
  setCloudWipeNotice: (notice: { generation: number; localNoteCount: number }) => void;
  clearCloudWipeNotice: () => void;
  setFilters: (patch: Partial<NoteQueryFilters>) => void;
  reset: () => void;
}

const defaultFilters: NoteQueryFilters = {
  ...DEFAULT_NARROWING,
  // Native's default (Kotlin `NoteQuery.sort`, NL-05). Only a first run sees it: the persisted
  // filters replace these wholesale on rehydrate, so a sort someone already has is kept.
  sortOrder: 'manual',
};

function sameOrder<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((value, index) => value === y[index]);
}

const NOTE_FILTERS_PERSIST_VERSION = 1;

/**
 * The parts of the filters that survive a reload: which view is open and how it is sorted.
 *
 * The search text, label and colour are left out (NL-08). They are words and choices about the
 * user's own notes, and localStorage is outside the sealing that covers note content; native does
 * not keep the active query either. A reload starts on an unfiltered list.
 */
function persistableFilters(
  filters: Partial<NoteQueryFilters>,
): Pick<NoteQueryFilters, 'filter' | 'sortOrder'> {
  return {
    filter: filters.filter ?? defaultFilters.filter,
    sortOrder: filters.sortOrder ?? defaultFilters.sortOrder,
  };
}

/**
 * In-memory UI mirror of notes. Durable storage lives in IndexedDB (see notesLocalRepository.ts)
 * for guest and signed-in sessions; only the view and sort are persisted via localStorage.
 */
export const useNotesStore = create<NotesState>()(
  persist(
    (set, get) => ({
      notes: [],
      status: 'ready',
      error: null,
      errorNeedsReload: false,
      syncError: null,
      unreadableNoteIds: [],
      cloudWipeNotice: null,
      filters: defaultFilters,
      setUnreadableNoteIds: (ids) =>
        set((state) => {
          if (
            state.unreadableNoteIds.length === ids.length &&
            state.unreadableNoteIds.every((id, index) => id === ids[index])
          ) {
            return state;
          }
          return { unreadableNoteIds: ids };
        }),
      setNotes: (incoming) => {
        const current = get().notes;
        if (notesContentEqual(current, incoming)) {
          if (get().status !== 'ready' || get().error != null) {
            set({ status: 'ready', error: null });
          }
          return;
        }
        set({ notes: incoming, status: 'ready', error: null });
      },
      upsertLocalNote: (note) => {
        const current = get().notes;
        const index = current.findIndex((entry) => entry.id === note.id);
        if (index >= 0 && notesEqual(current[index], note)) {
          return;
        }
        const notes = [...current];
        if (index >= 0) notes[index] = note;
        else notes.push(note);
        // Local durability succeeded — drop a stale sync banner so edits are not blocked by it.
        set({ notes, status: 'ready', error: null });
      },
      removeLocalNote: (noteId) => {
        const next = get().notes.filter((note) => note.id !== noteId);
        if (next.length === get().notes.length) return;
        set({ notes: next, status: 'ready', error: null });
      },
      setStatus: (status) =>
        set((state) => {
          if (status === 'loading') {
            if (state.status === 'loading' && state.error == null) return state;
            return { status, error: null };
          }
          return state.status === status ? state : { status };
        }),
      setError: (error, options) =>
        set((state) => {
          const errorNeedsReload = options?.needsReload ?? false;
          return state.error === error && state.status === 'error' && state.errorNeedsReload === errorNeedsReload
            ? state
            : { error, errorNeedsReload, status: 'error' };
        }),
      clearError: () =>
        set((state) => {
          if (state.error == null && state.status !== 'error') return state;
          return {
            error: null,
            status: state.status === 'error' ? 'ready' : state.status,
          };
        }),
      // Deliberately leaves `status` alone. Sync trouble is a banner over a working screen, not a
      // load state, so it must not turn a 'ready' store into an 'error' one and hide the notes.
      setSyncError: (syncError) =>
        set((state) => (state.syncError === syncError ? state : { syncError })),
      clearSyncError: () =>
        set((state) => (state.syncError == null ? state : { syncError: null })),
      setCloudWipeNotice: (notice) =>
        set((state) => {
          const current = state.cloudWipeNotice;
          if (
            current?.generation === notice.generation &&
            current.localNoteCount === notice.localNoteCount
          ) {
            return state;
          }
          return { cloudWipeNotice: notice };
        }),
      clearCloudWipeNotice: () =>
        set((state) => (state.cloudWipeNotice == null ? state : { cloudWipeNotice: null })),
      setFilters: (patch) => {
        const next = { ...get().filters, ...patch };
        const current = get().filters;
        // Exact, not set-wise: a re-ordered set is a different value to the sheet that shows it.
        const unchanged =
          narrowingEqual(current, next) &&
          (current.searchQuery ?? '') === (next.searchQuery ?? '') &&
          current.sortOrder === next.sortOrder &&
          sameOrder(current.colors, next.colors) &&
          sameOrder(current.labelNames, next.labelNames) &&
          sameOrder(current.flags, next.flags);
        if (unchanged) return;
        set({ filters: next });
      },
      reset: () =>
        set({
          notes: [],
          status: 'ready',
          error: null,
          errorNeedsReload: false,
          syncError: null,
          unreadableNoteIds: [],
          cloudWipeNotice: null,
          // The sort is how this device shows notes, not something an account owns: an account
          // boundary clears what narrows the list and keeps the order the user chose.
          filters: { ...defaultFilters, sortOrder: get().filters.sortOrder ?? defaultFilters.sortOrder },
        }),
    }),
    {
      name: 'notelikeus-note-filters',
      skipHydration: true,
      version: NOTE_FILTERS_PERSIST_VERSION,
      partialize: (state) => ({ filters: persistableFilters(state.filters) }),
      // Version 0 stored the whole filter set, so a reload reopened a searched, labelled or
      // coloured list and the query text sat in plain localStorage (NL-08). Drop those parts.
      migrate: (persisted) => {
        const filters = (persisted as { filters?: Partial<NoteQueryFilters> } | null)?.filters;
        return { filters: persistableFilters(filters ?? {}) };
      },
      // The persisted half is only the view and sort; lay it over the defaults so the search,
      // label and colour fields exist and start empty rather than going missing.
      merge: (persisted, current) => {
        const filters = (persisted as { filters?: Partial<NoteQueryFilters> } | null)?.filters;
        return {
          ...current,
          filters: { ...defaultFilters, ...persistableFilters(filters ?? {}) },
        };
      },
    },
  ),
);

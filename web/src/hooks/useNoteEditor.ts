import { NotesDatabaseOutdatedError } from '@/lib/local/idb';
import { sameWords, storedCopy } from '@/lib/notes/rebaseOnStored';
import {
  buildNoteFromEditor,
  createBlankEditorState,
  DEFAULT_EDITOR_COLOR,
  editorStateFromNote,
  type EditorState,
} from '@/store/editorTypes';
import { useNoteLabels } from '@/hooks/useNoteLabels';
import { MAX_NOTE_CONTENT_CHARS, MAX_NOTE_TITLE_CHARS } from '@/lib/backup/constants';
import { saveNote, removeNote, type CloudSaveQueue } from '@/lib/notes/noteActions';
import { reserveLocalNoteId } from '@/lib/local/notesLocalRepository';
import { captureOwnerScope } from '@/lib/local/ownerScope';
import { markEditorSavePending, markEditorSaveSettled } from '@/lib/notes/pendingEditorSaves';
import { isDeletedAccountCleanupPending } from '@/lib/notes/deletedAccountCleanup';
import {
  releaseCopiedPendingAttachments,
  withPendingAttachments,
} from '@/lib/attachments/conflictCopyAttachments';
import { conflictedCopyOf } from '@/lib/notes/conflictResolution';
import { decideEditorSave } from '@/lib/notes/editorConflict';
import { notesUserContentEqual } from '@/lib/notes/noteEquality';
import type { LocalSaveResult } from '@/lib/notes/localSaveResult';
import {
  notificationPermissionState,
  requestNotificationPermission,
} from '@/lib/reminders/reminderScheduler';
import { useNotesStore } from '@/store/notesStore';
import { useToastStore } from '@/store/toastStore';
import { createChecklistItem, sortChecklistItems } from '@/types/checklist';
import type { Label } from '@/types/label';
import { allocateLocalNoteId, type Note } from '@/types/note';
import { labelFromName, labelNameKey } from '@/types/label';
import { processSmartText, type TextEdit } from '@/lib/text/smartTextProcessor';
import {
  createAttachmentId,
  MAX_ATTACHMENT_BYTES,
  pendingStoragePath,
} from '@/lib/attachments/attachmentPaths';
import { isR2AttachmentsEnabled } from '@/lib/attachments/attachmentConfig';
import { rebaseAttachmentPlacements } from '@/lib/attachments/attachmentPlacement';
import type { RichNoteEdit } from '@/hooks/useRichNoteEditor';
import type { AttachmentPlacement } from '@/types/attachment';
import { releasePendingAttachment, stagePendingAttachment } from '@/lib/attachments/pendingAttachmentStore';
import { revokeAttachmentPreviewUrl } from '@/lib/attachments/attachmentPreviewCache';
import { isPendingAttachment } from '@/lib/attachments/attachmentPaths';
import { useCallback, useEffect, useRef, useState } from 'react';
import { singleFilterColor } from '@/lib/query/noteQuery';

const AUTOSAVE_MS = 1000;
type ContentMode = Pick<EditorState, 'content' | 'checklist'>;
const copyMode = (state: ContentMode): ContentMode => ({content: state.content, checklist: state.checklist.map(item => ({...item}))});
const sameMode = (a: ContentMode, b: ContentMode) => a.content === b.content && JSON.stringify(a.checklist) === JSON.stringify(b.checklist);

function nextNotePosition(): number {
  const notes = useNotesStore.getState().notes.filter((n) => !n.isArchived && !n.isTrashed);
  return notes.reduce((max, note) => Math.max(max, note.position), -1) + 1;
}

function reserveEditorNoteId(ownerId: string | null): number | Promise<number> {
  const notes = useNotesStore.getState().notes;
  if (!ownerId) return allocateLocalNoteId(notes);
  const maxVisibleId = notes.reduce((max, note) => Math.max(max, note.localId), 0);
  return reserveLocalNoteId(ownerId, maxVisibleId);
}

function isNoteEmpty(state: EditorState): boolean {
  return (
    !state.title.trim() &&
    !state.content.trim() &&
    state.checklist.length === 0 &&
    state.attachments.length === 0
  );
}

export type EditorRouteStatus = 'ready' | 'loading' | 'missing';

export function useNoteEditor(noteId: string | 'new' | null) {
  const sourceTimestamp = useNotesStore((state) => {
    if (!noteId || noteId === 'new') return null;
    return state.notes.find((note) => note.id === noteId)?.timestamp ?? null;
  });
  const sourceServerUpdatedAt = useNotesStore((state) => {
    if (!noteId || noteId === 'new') return null;
    return state.notes.find((note) => note.id === noteId)?.serverUpdatedAt ?? null;
  });
  const allLabels = useNoteLabels();
  // Whether the route's note is in the store, and whether the store has finished loading: an edit
  // route that isn't loaded yet shows "Loading note…" or "Note not found", never a blank editor
  // whose typing would go nowhere (UX27-35).
  const routeNoteInStore = useNotesStore((s) =>
    !noteId || noteId === 'new' || s.notes.some((note) => note.id === noteId),
  );
  const notesLoadStatus = useNotesStore((s) => s.status);

  const [state, setState] = useState<EditorState>(() => {
    if (noteId && noteId !== 'new') {
      const existing = useNotesStore.getState().notes.find((note) => note.id === noteId);
      if (existing) {
        return editorStateFromNote(existing);
      }
    }
    const filterColor = singleFilterColor(useNotesStore.getState().filters.colors);
    return createBlankEditorState(
      filterColor ?? DEFAULT_EDITOR_COLOR,
      nextNotePosition(),
    );
  });
  const ownerScope = useRef(captureOwnerScope());
  const draftRevision = useRef(0);
  const conversion = useRef<{before: ContentMode; after: ContentMode; undone: boolean} | null>(null);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  // The uploads behind this editor's saves, in order. Saves resolve on the local write (see saveNote).
  const cloudQueue = useRef<CloudSaveQueue>({ tail: Promise.resolve() });
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(state);
  /** The version this editor last loaded or wrote — tells its own echo from another device's edit. */
  const lastSavedRef = useRef<Note | null>(buildNoteFromEditor(state));
  // A route whose note isn't in the store yet hasn't loaded: the noteId effect loads it when it
  // arrives, and persistNow won't save the blank draft in the meantime.
  const loadedRouteRef = useRef<string | null>(noteId === 'new' || state.id === noteId ? noteId : null);
  const routeRef = useRef(noteId);
  const lastContentEditRef = useRef<TextEdit>({
    text: state.content,
    selectionStart: state.content.length,
    selectionEnd: state.content.length,
  });
  stateRef.current = state;

  // This editor's identity in pendingEditorSaves, and how many of its saves are running.
  const saveTracker = useRef({});
  const savesInFlight = useRef(0);
  // After a failed save the editor holds the only copy of the edit, so it stays pending.
  const lastSaveFailed = useRef(false);
  const settleIfIdle = useCallback(() => {
    if (!autosaveTimer.current && savesInFlight.current === 0 && !lastSaveFailed.current) {
      markEditorSaveSettled(saveTracker.current);
    }
  }, []);

  const persistDraft = useCallback(async (): Promise<LocalSaveResult> => {
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }

    // Identifies the editor session this save belongs to, so a flush triggered
    // by navigating away can't land its result on whatever note loads next.
    const savingForRoute = loadedRouteRef.current;
    const isCurrentRoute = () => loadedRouteRef.current === savingForRoute;

    if (!ownerScope.current.isActive()) return { status: 'failed', error: new Error('Account changed') };
    // The account was deleted and this browser is removing its copy: an unmount/pagehide flush
    // must not write the draft back into the namespace being cleared.
    if (
      ownerScope.current.ownerId &&
      isDeletedAccountCleanupPending(ownerScope.current.ownerId)
    ) {
      return {
        status: 'failed',
        error: new Error('This account was deleted, so this note was not saved.'),
      };
    }
    const savingRevision = draftRevision.current;
    const current = stateRef.current;
    if (!current.id && isNoteEmpty(current)) return { status: 'unchanged' };

    // An edit route whose note never loaded (see the noteId effect) must never be saved: it has
    // no id, so the allocate-new-id path below would mint a phantom note. Only a 'new' route or
    // a route that actually loaded may persist.
    if (
      routeRef.current &&
      routeRef.current !== 'new' &&
      loadedRouteRef.current !== routeRef.current
    ) {
      return { status: 'unchanged' };
    }

    // Closing an editor flushes it even without typing. Viewing a note is not an edit:
    // compare persisted fields before assigning a new timestamp or issuing a write.
    const draft = buildNoteFromEditor(current);
    if (draft && lastSavedRef.current && !current.saveFailed &&
        notesUserContentEqual(draft, lastSavedRef.current)) {
      return { status: 'unchanged' };
    }

    setState((prev) => (isCurrentRoute() ? { ...prev, isSaving: true } : prev));

    const ownerId = ownerScope.current.ownerId;

    try {
      let working = { ...current };
      const updatedTimestamp = Date.now();

      if (!working.id || working.localId == null) {
        const localId = await reserveEditorNoteId(ownerId);
        ownerScope.current.assertActive();
        const id = String(localId);
        working = {
          ...working,
          id,
          localId,
          position: working.position || nextNotePosition(),
          attachments: working.attachments.map((attachment) => ({
            ...attachment,
            noteId: localId,
          })),
        };
      }

      // Keep the reserved ID for retries while leaving newer typing in place.
      if (!current.id && isCurrentRoute() && savingRevision === draftRevision.current) {
        stateRef.current = working;
        setState(working);
      }

      // Clamp to the same caps the RPCs enforce, so an oversized paste can never wedge
      // the editor in a permanently-failing autosave. The input maxLength attributes are the
      // primary guard; this is defense-in-depth for programmatic state changes (smart text,
      // link wrapping, backup import) that bypass the inputs.
      working = {
        ...working,
        title: working.title.slice(0, MAX_NOTE_TITLE_CHARS),
        content: working.content.slice(0, MAX_NOTE_CONTENT_CHARS),
        timestamp: updatedTimestamp,
      };

      // Whichever is newer of what this tab shows and what IndexedDB holds: another tab's save
      // counts even when its announcement never arrived.
      const shown = working.id
        ? useNotesStore.getState().notes.find((n) => n.id === working.id)
        : undefined;
      const onDisk = working.id && ownerId
        ? await storedCopy(ownerId, working.id)
        : null;
      ownerScope.current.assertActive();
      const stored = onDisk && (!shown || onDisk.timestamp > shown.timestamp) ? onDisk : shown;

      let note = buildNoteFromEditor(working);
      if (!note) {
        setState((prev) => (isCurrentRoute() ? { ...prev, isSaving: false } : prev));
        return { status: 'unchanged' };
      }

      let forked = false;
      let forkedFrom: Note | null = null;
      switch (decideEditorSave({ draft: note, stored, lastSaved: lastSavedRef.current })) {
        case 'adopt-stamp': {
          // A remote snapshot can load the editor before the server has assigned a revision, and
          // this device's own upload echoes back with a newer stamp. Either way the words are still
          // ours to edit; take the stamp so shouldUploadOverRemote sees a straight edit.
          const serverUpdatedAt = stored?.serverUpdatedAt ?? null;
          working = { ...working, serverUpdatedAt };
          note = { ...note, serverUpdatedAt };
          break;
        }
        case 'fork': {
          // Another device changed this note while it was open here. Writing the draft over it would
          // erase that change, so the draft becomes its own note and the editor follows it.
          const localId = await reserveEditorNoteId(ownerId);
          ownerScope.current.assertActive();
          // The draft's images that are not uploaded yet go with it; see withPendingAttachments.
          const copy = await withPendingAttachments(note, conflictedCopyOf(note, localId));
          forkedFrom = note;
          working = {
            ...working,
            id: copy.id,
            localId,
            title: copy.title,
            serverUpdatedAt: null,
            attachments: copy.attachments,
            checklist: copy.checklist,
          };
          note = copy;
          forked = true;
          break;
        }
        case 'save':
          break;
      }

      ownerScope.current.assertActive();
      // The editor's own last version is the base: what another tab saved since is merged with it,
      // or the draft becomes a copy, decided in the same transaction that writes.
      const saved = await saveNote(note, {
        cloud: cloudQueue.current, base: forked ? null : lastSavedRef.current,
      });
      if (saved?.note && saved.forkedFrom) {
        working = {
          ...working,
          id: saved.note.id,
          localId: saved.note.localId,
          title: saved.note.title,
          serverUpdatedAt: null,
          attachments: saved.note.attachments,
          checklist: saved.note.checklist,
        };
        note = saved.note;
        forked = true;
      } else if (saved?.note && !sameWords(saved.note, note) && draftRevision.current === savingRevision) {
        // Only a pin, colour or label changed here, and the write kept another tab's newer words.
        // Show them, or the next keystroke would be typed onto the old ones.
        const merged = editorStateFromNote(saved.note);
        working = { ...working, title: merged.title, content: merged.content, checklist: merged.checklist };
        note = saved.note;
        conversion.current = null;
        lastContentEditRef.current = {
          text: merged.content,
          selectionStart: merged.content.length,
          selectionEnd: merged.content.length,
        };
      }
      lastSavedRef.current = note;
      // Only once the copy is saved: until then the draft's own staged images are the ones to keep.
      if (forkedFrom) await releaseCopiedPendingAttachments(forkedFrom, stored ?? null);
      if (isCurrentRoute()) {
        const latest = stateRef.current;
        const savedLocalId = note.localId;
        const next = draftRevision.current === savingRevision ? working : {
          ...latest, id: working.id, localId: working.localId,
          attachments: current.id ? latest.attachments : latest.attachments.map(
            (attachment) => ({ ...attachment, noteId: savedLocalId }),
          ),
          serverUpdatedAt: working.serverUpdatedAt,
        };
        stateRef.current = { ...next, isSaving: false, lastSavedAt: updatedTimestamp,
          saveFailed: false, conflictCopy: forked || latest.conflictCopy === true };
        setState(stateRef.current);
      }
      return { status: 'saved', noteId: note.id };
    } catch (error) {
      // The editor is now holding the only copy of this edit. Record that in state and hand the
      // failure back: whoever asked for the save decides what to do, and navigation away from
      // unsaved work is not something this function may decide on its own.
      console.warn('[Notelikeus] Note save failed:', error);
      if (isCurrentRoute()) {
        const saveFailureReason = error instanceof NotesDatabaseOutdatedError ? error.message : undefined;
        setState((prev) => ({ ...prev, isSaving: false, saveFailed: true, saveFailureReason }));
      }
      return { status: 'failed', error };
    }
  }, []);

  const persistNow = useCallback(async (): Promise<LocalSaveResult> => {
    savesInFlight.current += 1;
    markEditorSavePending(saveTracker.current);
    try {
      const next = saveChain.current.catch(() => undefined).then(() => persistDraft());
      saveChain.current = next;
      const result = await next;
      lastSaveFailed.current = result.status === 'failed';
      return result;
    } finally {
      savesInFlight.current -= 1;
      settleIfIdle();
    }
  }, [persistDraft, settleIfIdle]);

  const scheduleAutosave = useCallback(() => {
    markEditorSavePending(saveTracker.current);
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      void persistNow();
    }, AUTOSAVE_MS);
  }, [persistNow]);

  routeRef.current = noteId;

  useEffect(() => {
    if (!noteId) {
      loadedRouteRef.current = null;
      return;
    }

    if (loadedRouteRef.current === noteId) return;

    // Flush any pending autosave for the note being navigated away from —
    // stateRef still holds its content until setState below replaces it.
    if (autosaveTimer.current) void persistNow();

    conversion.current = null;
    if (noteId === 'new') {
      const filterColor = singleFilterColor(useNotesStore.getState().filters.colors);
      const blank = createBlankEditorState(
        filterColor ?? DEFAULT_EDITOR_COLOR,
        nextNotePosition(),
      );
      setState(blank);
      lastSavedRef.current = null;
      lastContentEditRef.current = { text: '', selectionStart: 0, selectionEnd: 0 };
      loadedRouteRef.current = noteId;
      return;
    }

    const existing = useNotesStore.getState().notes.find((note) => note.id === noteId);
    if (existing) {
      setState(editorStateFromNote(existing));
      lastSavedRef.current = existing;
      loadedRouteRef.current = noteId;
      lastContentEditRef.current = {
        text: existing.content,
        selectionStart: existing.content.length,
        selectionEnd: existing.content.length,
      };
    }
    // else: the route points at a note that isn't in the store (e.g. a stale ?note= link or a
    // note deleted on another device). loadedRouteRef stays null, so persistNow sees an edit
    // route that never loaded and refuses to allocate a fresh id — no phantom note is minted,
    // and the editor stays inert until the effect re-runs once the note (if ever) arrives.
  }, [noteId, sourceTimestamp, persistNow]);

  useEffect(() => {
    if (!noteId || noteId === 'new') return;
    if (loadedRouteRef.current !== noteId) return;
    if (sourceServerUpdatedAt == null) return;
    const current = stateRef.current;
    // The editor has moved onto a conflicted copy; the original is no longer what it edits.
    if (current.id !== noteId) return;
    if (current.serverUpdatedAt == null) {
      const next = { ...current, serverUpdatedAt: sourceServerUpdatedAt };
      stateRef.current = next;
      setState(next);
      return;
    }
    if (sourceServerUpdatedAt <= current.serverUpdatedAt) return;
    // A newer version arrived. With typing still waiting to be saved, the save decides (see
    // decideEditorSave); with nothing pending, show the newer version rather than let the next
    // keystroke build on a stale one.
    if (autosaveTimer.current || current.isSaving) return;
    const stored = useNotesStore.getState().notes.find((note) => note.id === noteId);
    if (!stored) return;
    const next = editorStateFromNote(stored);
    conversion.current = null;
    stateRef.current = next;
    lastSavedRef.current = stored;
    lastContentEditRef.current = {
      text: stored.content,
      selectionStart: stored.content.length,
      selectionEnd: stored.content.length,
    };
    setState(next);
  }, [noteId, sourceServerUpdatedAt]);

  // Warn on unload only when a local write has actually failed and the editor is still holding
  // the edit. A pending debounce is normal and must not prompt: the flush below covers it, and
  // prompting on every close would train the warning to be ignored when it matters.
  useEffect(() => {
    if (!state.saveFailed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.saveFailed]);

  // Flush on tab close/refresh and on backgrounding (mobile browsers don't
  // reliably fire beforeunload) so a pending debounce never silently drops.
  useEffect(() => {
    const flushIfPending = () => {
      if (autosaveTimer.current) void persistNow();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushIfPending();
    };
    window.addEventListener('pagehide', flushIfPending);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushIfPending);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (autosaveTimer.current) void persistNow();
      else settleIfIdle();
    };
  }, [persistNow, settleIfIdle]);

  const patch = useCallback(
    (updater: (prev: EditorState) => EditorState) => {
      draftRevision.current += 1;
      const next = updater(stateRef.current);
      stateRef.current = next;
      setState(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const changeMode = (after: ContentMode) => {
    const before = copyMode(stateRef.current);
    if (sameMode(before, after)) return;
    conversion.current = {before, after: copyMode(after), undone: false};
    patch(s => ({...s, ...after}));
  };
  const restoreConversion = (undo: boolean) => {
    const entry = conversion.current;
    if (!entry || !ownerScope.current.isActive() || entry.undone === undo ||
        !sameMode(stateRef.current, undo ? entry.after : entry.before)) return false;
    entry.undone = undo;
    patch(s => ({...s, ...copyMode(undo ? entry.before : entry.after)}));
    return true;
  };
  const draft = buildNoteFromEditor(state);
  const isDirty = draft ? !lastSavedRef.current || !notesUserContentEqual(draft, lastSavedRef.current) : !isNoteEmpty(state);
  const routeStatus: EditorRouteStatus =
    !noteId || noteId === 'new' || state.id === noteId || routeNoteInStore
      ? 'ready'
      : notesLoadStatus === 'ready' || notesLoadStatus === 'error'
        ? 'missing'
        : 'loading';
  return {
    state,
    routeStatus,
    isDirty,
    canUndoConversion: !!conversion.current && !conversion.current.undone && sameMode(state, conversion.current.after),
    canRedoConversion: !!conversion.current?.undone && sameMode(state, conversion.current.before),
    undoConversion: () => restoreConversion(true),
    redoConversion: () => restoreConversion(false),
    allLabels,
    setTitle: (title: string) => patch((s) => ({ ...s, title })),
    setContent: (content: string, edit?: RichNoteEdit) => {
      lastContentEditRef.current = {
        text: content,
        selectionStart: content.length,
        selectionEnd: content.length,
      };
      patch((s) => ({
        ...s,
        content,
        attachments: edit
          ? rebaseAttachmentPlacements(s.attachments, { doc: edit.before, body: s.content }, { doc: edit.after, body: content }, edit.mapping)
          : s.attachments,
      }));
    },
    setContentSmart: (
      content: string,
      selectionStart: number,
      selectionEnd: number,
    ): { selectionStart: number; selectionEnd: number; structureChanged?: boolean } => {
      const previous = lastContentEditRef.current;
      const current: TextEdit = { text: content, selectionStart, selectionEnd };
      const result = processSmartText(current, previous);

      if (result.structureChanged) {
        lastContentEditRef.current = current;
        return { selectionStart, selectionEnd, structureChanged: true };
      }

      lastContentEditRef.current = result.edit;
      patch((s) => ({ ...s, content: result.edit.text }));
      return {
        selectionStart: result.edit.selectionStart,
        selectionEnd: result.edit.selectionEnd,
      };
    },
    setColor: (color: number) => patch((s) => ({ ...s, color })),
    togglePin: () => patch((s) => ({ ...s, isPinned: !s.isPinned })),
    toggleArchive: () => patch((s) => ({ ...s, isArchived: !s.isArchived })),
    toggleLabel: (label: Label) =>
      patch((s) => {
        const exists = s.labels.some((entry) => entry.id === label.id);
        return {
          ...s,
          labels: exists
            ? s.labels.filter((entry) => entry.id !== label.id)
            : [...s.labels, label],
        };
      }),
    createLabel: (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const existing = allLabels.find((l) => labelNameKey(l.name) === labelNameKey(trimmed));
      const label = existing ?? labelFromName(trimmed);
      patch((s) => {
        if (s.labels.some((entry) => entry.id === label.id)) return s;
        return { ...s, labels: [...s.labels, label] };
      });
    },
    updateChecklistItem: (id: string, text: string, isChecked: boolean) =>
      patch((s) => {
        const checklist = s.checklist.map((item) =>
          item.id === id ? { ...item, text, isChecked } : item,
        );
        return { ...s, checklist: sortChecklistItems(checklist) };
      }),
    addChecklistItem: (afterId?: string) => {
      const item = createChecklistItem({text: '', position: 0, isChecked: false});
      patch(s => {
        const items = [...s.checklist].sort((a,b) => a.position - b.position);
        const index = afterId ? items.findIndex(row => row.id === afterId) : -1;
        items.splice(index < 0 ? items.length : index + 1, 0, item);
        return {...s, checklist: items.map((row, position) => ({...row, position}))};
      });
      return item.id;
    },
    removeChecklistItem: (id: string) =>
      patch((s) => ({
        ...s,
        checklist: s.checklist.filter((item) => item.id !== id),
      })),
    convertContentToChecklist: (plainText?: string) => {
      if (stateRef.current.checklist.length) return;
      const lines = (plainText ?? stateRef.current.content).split('\n').map(line => line.trim()).filter(Boolean);
      changeMode({content: '', checklist: (lines.length ? lines : ['']).map((text, position) => createChecklistItem({text, position, isChecked: false}))});
    },
    convertChecklistToContent: () => {
      if (!stateRef.current.checklist.length) return;
      changeMode({content: stateRef.current.checklist.map(item => item.text.trim()).join('\n'), checklist: []});
    },
    // Async and validating so every entry point (the bell-icon dialog, the options sheet's
    // quick-pick chips, and its date field) gets the same checks instead of each needing its
    // own copy — a reminder saved without notification permission would silently never fire.
    setReminderTimestamp: async (reminderTimestamp: number | null) => {
      if (reminderTimestamp == null) {
        patch((s) => ({ ...s, reminderTimestamp: null }));
        return;
      }
      if (reminderTimestamp <= Date.now()) {
        useToastStore.getState().show('Choose a future date and time', 'error');
        return;
      }
      // Safari in an ordinary iPhone or iPad tab has no notifications at all, so there is no site
      // setting to point to; the app gets them once it is added to the Home Screen.
      if (!('Notification' in window)) {
        useToastStore
          .getState()
          .show('This browser can’t show reminders. On iPhone or iPad, add Notelikeus to your Home Screen first.', 'error');
        return;
      }
      const granted = await requestNotificationPermission();
      if (!granted) {
        // Says where the switch is: once denied, the browser never asks again, so a bare
        // "enable notifications" left people with nothing to press. A browser without the
        // Notification API has no such switch, so it is not told to look for one.
        useToastStore
          .getState()
          .show(
            notificationPermissionState() === 'unsupported'
              ? 'This browser can’t show notifications, so the reminder wasn’t set.'
              : 'Notifications are blocked for this site. Allow them in your browser’s site settings, then set the reminder again.',
            'error',
          );
        return;
      }
      patch((s) => ({ ...s, reminderTimestamp }));
    },
    clearReminder: () => patch((s) => ({ ...s, reminderTimestamp: null })),
    addAttachment: async (file: File) => {
      if (!isR2AttachmentsEnabled()) {
        useToastStore.getState().show('Attachments are not enabled', 'error');
        return;
      }
      if (!file.type.startsWith('image/')) {
        useToastStore.getState().show('Only images are supported', 'error');
        return;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        useToastStore.getState().show('Image must be under 10 MB', 'error');
        return;
      }
      const attachmentId = createAttachmentId();
      // Stage the blob durably *before* the note references it. The note autosaves with a
      // `pending:` path, so if staging silently failed that reference would outlive the blob and
      // the attachment would come back after a reload as metadata pointing at nothing.
      const staged = await stagePendingAttachment(
        attachmentId,
        file,
        file.type,
        stateRef.current.id ?? undefined,
      );
      if (staged === 'encryption-unavailable') {
        // Never stored unencrypted (AUDIT-008), so the image is not added at all.
        useToastStore
          .getState()
          .show(
            'Could not add that image: this browser could not load the key that encrypts it on this device. Try again, or reload the page.',
            'error',
          );
        return;
      }
      if (staged !== 'staged') {
        useToastStore.getState().show('Could not add that image', 'error');
        return;
      }
      patch((s) => ({
        ...s,
        attachments: [
          ...s.attachments,
          {
            id: attachmentId,
            noteId: s.localId ?? 0,
            storagePath: pendingStoragePath(attachmentId),
            type: 'image',
            mimeType: file.type,
            sizeBytes: file.size,
          },
        ],
      }));
    },
    setAttachmentPlacement: (attachmentId: string, placement?: AttachmentPlacement) => {
      if (!ownerScope.current.isActive()) return;
      patch((s) => ({
        ...s,
        attachments: s.attachments.map((attachment) => attachment.id === attachmentId
          ? { ...attachment, placement }
          : attachment),
      }));
    },
    removeAttachment: (attachmentId: string) => {
      const current = stateRef.current;
      // Cleanup follows persistence and cloud acknowledgement in noteActions.
      if (current.id) {
        revokeAttachmentPreviewUrl(current.id, attachmentId);
      }
      patch((s) => ({
        ...s,
        attachments: s.attachments.filter((attachment) => attachment.id !== attachmentId),
      }));
    },
    applyContentFormatting: (
      updater: (
        text: string,
        selectionStart: number,
        selectionEnd: number,
      ) => { text: string; selectionStart: number; selectionEnd: number } | null,
      selectionStart: number,
      selectionEnd: number,
    ) => {
      const current = stateRef.current;
      const result = updater(current.content, selectionStart, selectionEnd);
      if (!result) return null;
      lastContentEditRef.current = {
        text: result.text,
        selectionStart: result.selectionStart,
        selectionEnd: result.selectionEnd,
      };
      patch((s) => ({ ...s, content: result.text }));
      return result;
    },
    flushSave: persistNow,
    /** Clears the failure banner and drops blobs staged for an edit the user chose not to keep. */
    discardChanges: async () => {
      if (autosaveTimer.current) {
        clearTimeout(autosaveTimer.current);
        autosaveTimer.current = null;
      }
      settleIfIdle();
      const current = stateRef.current;
      const savedIds = new Set(
        (current.id
          ? (useNotesStore.getState().notes.find((n) => n.id === current.id)?.attachments ?? [])
          : []
        ).map((attachment) => attachment.id),
      );
      await Promise.all(
        current.attachments
          .filter(
            (attachment) =>
              isPendingAttachment(attachment.storagePath) && !savedIds.has(attachment.id),
          )
          .map((attachment) =>
            releasePendingAttachment(attachment.id, current.id ?? undefined).catch(() => {}),
          ),
      );
      setState((prev) => ({ ...prev, saveFailed: false }));
    },
    trashNote: async (): Promise<LocalSaveResult> => {
      // A change like any other: without the new revision, a save already in flight takes its own
      // older snapshot for the latest state when it finishes and writes it back over this flag, and
      // the save queued below then finds nothing to do (AUD-G02).
      draftRevision.current += 1;
      const updated = { ...stateRef.current, isTrashed: true };
      stateRef.current = updated;
      setState(updated);
      return persistNow();
    },
    deleteNote: async () => {
      // Cancel the debounce first. Otherwise the unmount flush below runs persistNow after the
      // delete, and pushNote's upsertLocalNote puts the note straight back into the store — the
      // cloud copy stays deleted via the tombstone, so the user sees it reappear until the next
      // merge quietly removes it again.
      if (autosaveTimer.current) {
        clearTimeout(autosaveTimer.current);
        autosaveTimer.current = null;
      }
      settleIfIdle();
      const current = stateRef.current;
      if (current.id) {
        await removeNote(current.id);
      }
    },
  };
}

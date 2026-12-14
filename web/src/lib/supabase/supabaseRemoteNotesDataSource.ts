import { refreshNotesFromDisk } from '@/lib/local/crossTabNotes';
import { keepingLocalOnlyAttachments } from '@/lib/attachments/attachmentPaths';
import { captureOwnerScope } from '@/lib/local/ownerScope';
import { ownerAccessToken } from '@/lib/supabase/ownerSession';
import {
  mergeRemoteNotes,
  shouldUploadOverRemote,
} from "@/lib/notes/remoteMerge";
import { subscribeSupabaseNoteRealtime } from "@/lib/supabase/supabaseRealtimeSync";
import {
  loadRevisionState,
  forgetNoteRevision,
  saveRevisionState,
  getNoteBaseRevision,
} from "@/lib/supabase/revisionStore";
import {
  applyNoteChange,
  ensureSupabaseAuthenticated,
  fetchSnapshotNotes,
  NoteConflictError,
  pullIncrementalChanges,
} from "@/lib/supabase/supabaseSyncEngine";
import { conflictedCopyOf, findConflictedCopy } from "@/lib/notes/conflictResolution";
import {
  asWipeRefusal,
  observeRemoteWipeGeneration,
  wipeGenerationForPush,
} from "@/lib/supabase/wipeGeneration";
import {
  beginNotesSyncSession,
  getActiveNotesSyncSession,
} from "@/lib/supabase/syncSession";
import { toError } from "@/lib/errors/formatUnknownError";
import {
  reserveLocalNoteId,
  applyRemoteSnapshotAtomically,
  hasPendingPush,
  listNotes,
  listPendingPushes,
} from "@/lib/local/notesLocalRepository";
import { flushPendingPushes, type PendingFlushResult } from "@/lib/supabase/pendingPushes";
import {
  collectPreservedRestoredNotes,
  retryPendingCloudRestores,
  withoutRestoredDeletes,
} from "@/lib/notes/restoreRetry";
import {
  CloudDeleteUnconfirmedError,
  type RemoteNotesDataSource,
} from "@/lib/remote/remoteNotesDataSource";
import { useNotesStore } from "@/store/notesStore";
import { unexplainedMissingCloudIds } from "@/lib/notes/unexplainedMissingCloudIds";
import { useTombstoneStore } from "@/store/tombstoneStore";
import type { Note } from "@/types/note";
import { isCloudSyncEligible } from "@/types/note";
import {
  hydrateNotesWithAttachments,
  retryPendingAttachmentGc,
} from "@/lib/attachments/attachmentSyncService";

interface ApplyNoteResult {
  status?: string;
  revision?: number;
  idempotent?: boolean;
  error?: string;
  current?: {
    note_id?: string;
    revision?: number;
  };
}

export { CloudDeleteUnconfirmedError };

/** [notes] with a flush's local rewrites applied, so a caller's copy matches what is on disk. */
function withFlushApplied(notes: Note[], flushed: PendingFlushResult): Note[] {
  const removed = new Set(flushed.removedIds);
  const byId = new Map(notes.filter((note) => !removed.has(note.id)).map((note) => [note.id, note]));
  for (const note of flushed.upserted) byId.set(note.id, note);
  return Array.from(byId.values());
}

function accountStillOwnsDelete(userId: string): boolean {
  const session = getActiveNotesSyncSession();
  return !session || (session.isActive() && session.ownerId === userId);
}

export const supabaseRemoteNotesDataSource: RemoteNotesDataSource = {
  subscribeToNotes(userId, onData, onError) {
    const session = beginNotesSyncSession(userId);
    let notesById = new Map<string, Note>();
    /**
     * Whether [notesById] holds a full snapshot rather than a handful of pulled deltas.
     *
     * `onData` is contractually the caller's *complete* note set: notesSyncService diffs it
     * against the previously known cloud ids and tombstones everything missing. `pull_changes`
     * only returns notes above the persisted revision cursor, so layering it on a map that the
     * snapshot never filled emits "the library is now just these two notes" — and the diff then
     * deletes the rest on this device and, via the tombstone purge, in the cloud and on every
     * other device. Nothing may be emitted until a snapshot has actually landed.
     */
    let hasBaseline = false;
    let unsubscribeRealtime = () => {};

    const emit = () => {
      if (!session.isActive()) return;
      for (const note of useNotesStore.getState().notes) {
        if (useTombstoneStore.getState().isDeleted(note.id)) continue;
        const existing = notesById.get(note.id);
        // An unconfirmed local edit is newer than anything the cloud has for this device to show.
        if (!existing || hasPendingPush(userId, note.id) || shouldUploadOverRemote(note, existing)) {
          notesById.set(note.id, note);
        }
      }
      onData(Array.from(notesById.values()));
    };

    const loadBaseline = async () => {
      await ensureSupabaseAuthenticated();
      if (!session.isActive()) return;
      // Edits made while offline go up first, against the revisions they were made on, so the
      // snapshot below already contains them — or, on a conflict, both versions.
      await flushPendingPushes(userId, { isActive: () => session.isActive() });
      if (!session.isActive()) return;
      const fetched = await fetchSnapshotNotes({ hydrateAttachments: false });
      if (!session.isActive()) return;
      if (await observeRemoteWipeGeneration(userId, fetched.wipeGeneration)) {
        if (session.isActive()) useNotesStore.getState().setCloudWipeNotice({
          generation: fetched.wipeGeneration,
          localNoteCount: useNotesStore.getState().notes.length,
        });
        return;
      }
      if (!session.isActive()) return;
      const prior = await loadRevisionState(userId);
      const local = await listNotes(userId);
      const localById = new Map(local.map((note) => [note.id, note]));
      const snapshot = {
        ...fetched,
        notes: fetched.notes.map((note) => keepingLocalOnlyAttachments(note, localById.get(note.id))),
      };
      const snapshotIds = new Set(snapshot.notes.map((note) => note.id));
      const tombstoneIds = new Set(Object.keys(snapshot.tombstones));
      const knownIds = [
        ...new Set([
          ...Object.keys(prior.noteRevisions),
          ...prior.knownCloudIds,
        ]),
      ];
      const unexplained = unexplainedMissingCloudIds(
        knownIds,
        snapshotIds,
        (id) => tombstoneIds.has(id),
      );
      if (snapshot.notes.length === 0 && unexplained.length > 0) {
        throw new Error(
          `Cloud returned no notes but ${unexplained.length} were expected — ` +
            `refusing to overwrite local copies. Check the connection or sign in again.`,
        );
      }
      const preserved = collectPreservedRestoredNotes(snapshotIds, [
        ...local,
        ...useNotesStore.getState().notes,
      ]);
      const knownIdSet = new Set(knownIds);
      const keepUnsynced = local.filter(
        (note) =>
          !snapshotIds.has(note.id) &&
          !tombstoneIds.has(note.id) &&
          !knownIdSet.has(note.id),
      );
      const remoteDeletes = withoutRestoredDeletes([
        ...Object.keys(snapshot.tombstones),
        ...(snapshot.notes.length > 0 ? unexplained : []),
      ]);
      if (snapshot.notes.length > 0) {
        for (const id of unexplained) {
          if (!useTombstoneStore.getState().isRestored(id)) {
            useTombstoneStore.getState().markDeleted(id);
          }
        }
      }
      await applyRemoteSnapshotAtomically({
        ownerId: userId,
        notes: [...snapshot.notes, ...preserved, ...keepUnsynced],
        deletedNoteIds: remoteDeletes,
        noteRevisions:
          snapshot.notes.length === 0
            ? Object.fromEntries(
                Object.entries(prior.noteRevisions).filter(
                  ([id]) => !tombstoneIds.has(id),
                ),
              )
            : snapshot.noteRevisions,
        lastRemoteRevision: Math.max(
          prior.lastRemoteRevision,
          snapshot.maxRevision,
        ),
        knownCloudIds: snapshot.notes.map((note) => note.id),
      });
      if (!session.isActive()) return;
      // As after an incremental pull: a note whose base revision just moved must be on screen
      // before anything below can fail or wait, or an edit of the old copy would overwrite it.
      await refreshNotesFromDisk(
        userId,
        [
          ...snapshot.notes
            .map((note) => note.id)
            .filter((id) => prior.noteRevisions[id] !== snapshot.noteRevisions[id]),
          ...remoteDeletes,
        ],
        { keepShownAttachments: true },
      ).catch((error: unknown) => {
        console.warn('[Notelikeus] Could not show pulled notes yet:', error);
      });
      if (!session.isActive()) return;
      useTombstoneStore.getState().mergeFromCloud(snapshot.tombstones);
      useTombstoneStore
        .getState()
        .acknowledgeRestoredLiveNotes(snapshot.notes.map((note) => note.id));
      await retryPendingCloudRestores(userId, [
        ...snapshot.notes,
        ...preserved,
        ...keepUnsynced,
        ...useNotesStore.getState().notes,
      ]);
      if (!session.isActive()) return;
      await retryPendingAttachmentGc();
      if (!session.isActive()) return;
      notesById = new Map(
        [...snapshot.notes, ...preserved, ...keepUnsynced].map((note) => [
          note.id,
          note,
        ]),
      );
      hasBaseline = true;
      try {
        const hydrated = await hydrateNotesWithAttachments(
          Array.from(notesById.values()),
        );
        if (session.isActive()) {
          notesById = new Map(hydrated.map((note) => [note.id, note]));
        }
      } catch {
        // Textual snapshot is already durable; attachment hydration retries on the next pull.
      }
      emit();
    };

    const pull = async () => {
      if (!hasBaseline) {
        await loadBaseline();
        return;
      }
      const changed = await pullIncrementalChanges(userId, notesById, {
        isActive: () => session.isActive(),
      });
      if (!session.isActive()) return;
      if (changed) emit();
    };

    void session.enqueue(async () => {
      try {
        await loadBaseline();
      } catch (error: unknown) {
        onError?.(toError(error, "Notes sync failed"));
      }
      if (!session.isActive()) return;
      unsubscribeRealtime = subscribeSupabaseNoteRealtime(
        userId,
        () => session.requestPull(pull, onError),
        () => session.requestPull(pull, onError),
      );
      if (hasBaseline) await pull();
    }, onError);

    return () => {
      session.invalidate();
      unsubscribeRealtime();
    };
  },

  async fetchAllNotes(userId) {
    await ensureSupabaseAuthenticated();
    const snapshot = await fetchSnapshotNotes();
    useTombstoneStore.getState().mergeFromCloud(snapshot.tombstones);
    useTombstoneStore
      .getState()
      .acknowledgeRestoredLiveNotes(snapshot.notes.map((note) => note.id));
    await retryPendingCloudRestores(userId, [
      ...snapshot.notes,
      ...useNotesStore.getState().notes,
    ]);
    await retryPendingAttachmentGc();
    await saveRevisionState(userId, {
      noteRevisions: snapshot.noteRevisions,
      lastRemoteRevision: snapshot.maxRevision,
      knownCloudIds: snapshot.notes.map((note) => note.id),
    });
    return snapshot.notes;
  },

  async pushPendingEdits(userId) {
    await ensureSupabaseAuthenticated();
    await flushPendingPushes(userId);
  },

  async upsertNote(userId, note) {
    await ensureSupabaseAuthenticated();
    if (useTombstoneStore.getState().isDeleted(note.id)) {
      // The tombstone's recorded baseline is the revision the user deleted against. Without it
      // every such upsert raised CloudDeleteUnconfirmedError, even for a delete this browser
      // could have completed.
      const baseline = useTombstoneStore.getState().baselineRevisionById[note.id];
      await this.deleteNote(userId, note.id, baseline ?? undefined);
      return;
    }
    if (note.id in (await listPendingPushes(userId))) {
      // A local edit: push it against the revision it was made on, not whatever is known now.
      await flushPendingPushes(userId);
      return;
    }
    const state = await loadRevisionState(userId);
    const baseRevision = getNoteBaseRevision(state, note.id);
    const updated = await applyNoteChange(userId, note, baseRevision);
    void updated;
  },

  async deleteNote(userId, noteId, baseRevision) {
    const scope = captureOwnerScope();
    await ensureSupabaseAuthenticated();
    scope.assertActive();

    if (baseRevision == null) {
      // F-05, Option B: DEL-6 stands — a delete never adopts a revision from the server, so there
      // is nothing to delete the cloud row *with*, and inventing one here is how a stale device
      // silently overwrites another device's edit. But reporting success was a lie: the row is
      // still live in the cloud and comes back at the next snapshot. Suppress locally, then say so,
      // so the caller can tell the user and offer a retry that learns the revision deliberately.
      useTombstoneStore.getState().markDeleted(noteId);
      throw new CloudDeleteUnconfirmedError(noteId);
    }

    if (!accountStillOwnsDelete(userId)) {
      throw new Error("Account changed during delete");
    }
    const { getSupabaseClient } = await import("@/lib/supabase/client");

    try {
      const wipeGeneration = await wipeGenerationForPush(userId);
      const token = await ownerAccessToken(userId);
      scope.assertActive();
      const { data, error } = await getSupabaseClient().rpc(
        "apply_note_delete",
        {
          p_note_id: noteId,
          p_base_revision: baseRevision,
          p_wipe_generation: wipeGeneration,
        },
      ).setHeader('Authorization', `Bearer ${token}`);
      scope.assertActive();
      if (error) {
        // A wipe refusal is definite and must not be retried with the same arguments.
        await asWipeRefusal(userId, error);
      }
      if (!scope.isActive() || !accountStillOwnsDelete(userId)) {
        throw new Error("Account changed during delete");
      }
      const result = (data ?? {}) as ApplyNoteResult;

      if (result.idempotent) {
        await forgetNoteRevision(userId, noteId);
        if (scope.isActive()) useTombstoneStore.getState().markDeleted(noteId, baseRevision);
        return;
      }

      if (result.status === "conflict") {
        if (result.error === "note_not_found") {
          await forgetNoteRevision(userId, noteId);
          if (scope.isActive()) useTombstoneStore.getState().markDeleted(noteId, baseRevision);
          return;
        }
        throw new Error(`Delete conflict for note ${noteId}`);
      }

      // The note is gone, so its revision goes too. The pull cursor is left alone: the delete's
      // revision says nothing about changes other devices committed below it (F-04).
      await forgetNoteRevision(userId, noteId);
      if (scope.isActive()) useTombstoneStore.getState().markDeleted(noteId, baseRevision);
      return;
    } catch (error) {
      if (scope.isActive()) useTombstoneStore.getState().markDeleted(noteId, baseRevision);
      throw error;
    }
  },

  async uploadAllNotes(userId, notes) {
    await ensureSupabaseAuthenticated();
    const prior = await loadRevisionState(userId);
    const snapshot = await fetchSnapshotNotes();
    const snapshotIds = new Set(snapshot.notes.map((note) => note.id));
    const tombstoneIds = new Set(Object.keys(snapshot.tombstones));
    const knownIds = [
      ...new Set([...Object.keys(prior.noteRevisions), ...prior.knownCloudIds]),
    ];
    const unexplained = unexplainedMissingCloudIds(
      knownIds,
      snapshotIds,
      (id) => tombstoneIds.has(id),
    );
    // Same fail-open hazard Kotlin already closed: an empty snapshot must not look like
    // "local wins every id". upsertNote would then push the whole library over whatever the
    // cloud actually holds — including a newer copy the fetch just failed to return.
    if (snapshot.notes.length === 0 && unexplained.length > 0) {
      throw new Error(
        `Cloud returned no notes but ${unexplained.length} were expected — ` +
          `refusing to overwrite the cloud. Check the connection or sign in again.`,
      );
    }
    useTombstoneStore.getState().mergeFromCloud(snapshot.tombstones);
    useTombstoneStore
      .getState()
      .acknowledgeRestoredLiveNotes(snapshot.notes.map((note) => note.id));
    await retryPendingCloudRestores(userId, [...snapshot.notes, ...notes]);
    await saveRevisionState(userId, {
      noteRevisions: snapshot.noteRevisions,
      lastRemoteRevision: snapshot.maxRevision,
      knownCloudIds: snapshot.notes.map((note) => note.id),
    });

    const remoteById = new Map(snapshot.notes.map((note) => [note.id, note]));
    let uploaded = 0;
    for (const note of notes) {
      if (!isCloudSyncEligible(note)) continue;
      if (useTombstoneStore.getState().isDeleted(note.id)) continue;
      const remote = remoteById.get(note.id);
      if (
        remote &&
        remote.serverUpdatedAt != null &&
        note.serverUpdatedAt == null
      )
        continue;
      if (!shouldUploadOverRemote(note, remote)) continue;
      await this.upsertNote(userId, note);
      uploaded += 1;
    }
    return uploaded;
  },

  async syncNotesWithCloud(userId, callerNotes, previouslyKnownCloudIds) {
    await ensureSupabaseAuthenticated();
    // Unconfirmed local edits first, so the snapshot reflects them and the merge below never
    // decides between a local edit and the cloud by timestamps alone.
    const localNotes = withFlushApplied(callerNotes, await flushPendingPushes(userId));
    const isPending = (id: string) => hasPendingPush(userId, id);
    const {
      notes: remoteNotes,
      tombstones,
      noteRevisions,
      maxRevision,
      wipeGeneration,
    } = await fetchSnapshotNotes();
    useTombstoneStore.getState().mergeFromCloud(tombstones);
    useTombstoneStore
      .getState()
      .acknowledgeRestoredLiveNotes(remoteNotes.map((note) => note.id));
    await retryPendingCloudRestores(userId, [...remoteNotes, ...localNotes]);

    const remoteById = new Map(remoteNotes.map((note) => [note.id, note]));
    const cloudIds = new Set(remoteById.keys());
    const isDeleted = (id: string) =>
      useTombstoneStore.getState().isDeleted(id);

    // A generation this browser has not seen is the server saying, durably, that the missing rows
    // are the result of an intentional wipe rather than a truncated read. Learning it is not the
    // same as being allowed to upload: re-creating the notes is the user's call, which is why the
    // block stays set and the local copies are neither uploaded nor deleted here.
    if (await observeRemoteWipeGeneration(userId, wipeGeneration)) {
      useNotesStore.getState().setCloudWipeNotice({
        generation: wipeGeneration,
        localNoteCount: localNotes.filter((note) => !isDeleted(note.id)).length,
      });
      return { merged: localNotes, remoteIds: remoteNotes.map((note) => note.id) };
    }
    useNotesStore.getState().clearCloudWipeNotice();

    // A wiped account that is not blocked is one the user has already answered for: they chose to
    // upload these notes again (that is what lifts the block — `reuploadLocalNotesAfterWipe`). The
    // ids the cloud used to have are therefore not "known cloud ids" any more. Without this an
    // empty cloud plus a local note would read as "deleted elsewhere" and delete the very notes the
    // user just asked to upload, and the known-id guard below would refuse the sync forever.
    const pushesAuthorizedAfterWipe = wipeGeneration > 0;
    const cloudKnownIds = pushesAuthorizedAfterWipe ? new Set<string>() : previouslyKnownCloudIds;

    // The same rule loadBaseline() applies, and for the same reason: refusing on the raw size of
    // the known-id set turned a user who deleted their last note on another device into a
    // permanently failing sync, because every one of those ids has a tombstone explaining it.
    // Ids with no tombstone at all still trip the guard, which is the case it exists for.
    const tombstonedRemotely = new Set(Object.keys(tombstones));
    const unexplainedMissing = unexplainedMissingCloudIds(
      cloudKnownIds,
      cloudIds,
      (id) => tombstonedRemotely.has(id) || isDeleted(id),
    );
    if (remoteNotes.length === 0 && unexplainedMissing.length > 0) {
      throw new Error(
        `Cloud returned no notes but ${unexplainedMissing.length} were expected — refusing to ` +
          `delete local copies. Check the connection or sign in again.`,
      );
    }

    let merged = await mergeRemoteNotes(localNotes, remoteNotes);
    // An edit still pending (the push failed again) stays as the user left it.
    const localById = new Map(localNotes.map((note) => [note.id, note]));
    merged = merged.map((note) => (isPending(note.id) ? (localById.get(note.id) ?? note) : note));
    merged = merged.filter((note) => !isDeleted(note.id));

    let changes = 0;
    const droppedLocalIds = new Set<string>();

    for (const localNote of localNotes) {
      if (isDeleted(localNote.id)) continue;
      // Pushed by the flush above, against its own base revision; never re-pushed here.
      if (isPending(localNote.id)) continue;

      if (cloudIds.has(localNote.id)) {
        if (!isCloudSyncEligible(localNote)) continue;
        const remote = remoteById.get(localNote.id);
        if (shouldUploadOverRemote(localNote, remote)) {
          // A note the server never stamped was not made on any revision this browser knows, so it
          // must not borrow one: a refused push records the cloud's revision, and the next sync
          // would present it and overwrite a confirmed edit on the strength of a client clock.
          const unconfirmed = localNote.serverUpdatedAt == null && remote?.serverUpdatedAt != null;
          const baseRevision = unconfirmed
            ? null
            : getNoteBaseRevision(await loadRevisionState(userId), localNote.id);
          try {
            const updated = await applyNoteChange(
              userId,
              localNote,
              baseRevision,
            );
            merged = merged.map((note) =>
              note.id === localNote.id ? updated : note,
            );
            changes++;
          } catch (error) {
            // Offline or a server error: the local note stays as it is and the next sync retries.
            if (!(error instanceof NoteConflictError) || !error.current) continue;
            // Refused: the cloud's version stays on the note and the local words become their own
            // note, as a refused queued edit does (pendingPushes.keepBothVersions).
            const current = keepingLocalOnlyAttachments(error.current, localNote);
            merged = merged.map((note) => (note.id === localNote.id ? current : note));
            changes++;
            // An earlier sync may have created the copy and stopped before recording that.
            if (findConflictedCopy({ ...localNote, attachments: [] }, [...remoteNotes, ...localNotes])) continue;
            const maxLocalId = merged.reduce((max, note) => Math.max(max, note.localId), 0);
            let copy = conflictedCopyOf(localNote, await reserveLocalNoteId(userId, maxLocalId));
            try {
              copy = await applyNoteChange(userId, copy, null);
            } catch {
              // Kept locally; a never-synced note is uploaded by the next sync.
            }
            merged.push(copy);
          }
        }
        continue;
      }

      if (cloudKnownIds.has(localNote.id)) {
        droppedLocalIds.add(localNote.id);
        useTombstoneStore.getState().markDeleted(localNote.id);
        changes++;
        continue;
      }

      if (isCloudSyncEligible(localNote)) {
        const updated = await applyNoteChange(userId, localNote, null);
        merged = merged.map((note) =>
          note.id === localNote.id ? updated : note,
        );
        if (!merged.some((note) => note.id === localNote.id)) {
          merged.push(updated);
        }
        changes++;
      }
    }

    if (droppedLocalIds.size > 0) {
      merged = merged.filter((note) => !droppedLocalIds.has(note.id));
    }

    for (const remoteNote of remoteNotes) {
      if (isDeleted(remoteNote.id)) continue;
      if (!merged.some((note) => note.id === remoteNote.id)) {
        merged.push(remoteNote);
        changes++;
      }
    }

    await saveRevisionState(userId, {
      noteRevisions,
      lastRemoteRevision: maxRevision,
      knownCloudIds: remoteNotes.map((note) => note.id),
    });

    return {
      merged,
      remoteIds: remoteNotes.map((note) => note.id),
    };
  },
};

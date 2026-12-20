package com.aus.notelikeus.ui.editor

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.aus.notelikeus.data.backup.NoteBackupImporter
import com.aus.notelikeus.data.attachments.AttachmentSyncService
import com.aus.notelikeus.data.attachments.GUEST_STAGING_OWNER
import com.aus.notelikeus.data.attachments.MAX_ATTACHMENT_BYTES
import com.aus.notelikeus.data.attachments.MAX_PLACEMENT_INTEGER
import com.aus.notelikeus.data.attachments.PlacementBody
import com.aus.notelikeus.data.attachments.createAttachmentId
import com.aus.notelikeus.data.attachments.isPendingAttachment
import com.aus.notelikeus.data.attachments.isR2AttachmentsEnabled
import com.aus.notelikeus.data.attachments.pendingStoragePath
import com.aus.notelikeus.data.attachments.rebaseAttachmentPlacements
import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.domain.model.ChecklistItem
import com.aus.notelikeus.domain.model.Label
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.data.sync.ConflictResolution
import com.aus.notelikeus.data.sync.NoteSyncStateStore
import com.aus.notelikeus.domain.platform.NetworkMonitor
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.domain.repository.LocalCommitTokenProvider
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.domain.platform.ReminderDelivery
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.ui.main.CloudSyncStatus
import com.aus.notelikeus.ui.theme.NO_NOTE_COLOR
import com.aus.notelikeus.util.AppLog
import com.aus.notelikeus.util.DateUtils
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class EditorState(
    val id: Long? = null,
    val title: String = "",
    val content: String = "",
    val contentValue: TextFieldValue = TextFieldValue(""),
    val color: Int = 0,
    val isPinned: Boolean = false,
    val isArchived: Boolean = false,
    val isTrashed: Boolean = false,
    val reminderTimestamp: Long? = null,
    val labels: List<Label> = emptyList(),
    val allLabels: List<Label> = emptyList(),
    val checklist: List<ChecklistItem> = emptyList(),
    val attachments: List<Attachment> = emptyList(),
    val timestamp: Long = DateUtils.currentTimeMillis(),
    val position: Int = 0,
    val isNoteLoaded: Boolean = false,
    val noteNotFound: Boolean = false,
    val isSaving: Boolean = false,
    val isSavedLocally: Boolean = false,
    /** The body has typing to undo or redo (UX27-20). */
    val canUndoText: Boolean = false,
    val canRedoText: Boolean = false,
    /** A save (autosave included) failed: the editor still holds the only copy of the edit. */
    val saveFailed: Boolean = false,
    /**
     * Monotonic id of the latest recorded save failure.
     *
     * The editor's Retry/Discard prompt is keyed on this, not on [saveFailed]: dismissing the
     * prompt advances it to Discard and discarding clears the flag, and a keyed effect on the flag
     * cancelled the prompt at its next snackbar suspension — the Discard step and the navigation
     * out never ran (AND-S2). Incremented for every failed write, so a retry that fails again
     * reopens the prompt even when StateFlow conflates the intermediate `false`.
     */
    val saveFailureEvent: Long = 0L,
    /**
     * The note is saved on this device, but an attachment has not reached the cloud yet. This is
     * a sync state, never a save failure — the bytes are staged locally and upload is retried.
     */
    val attachmentSyncPending: Boolean = false,
    /** Adding an attachment failed before it was referenced, so nothing was added to the note. */
    val attachmentStagingFailed: Boolean = false,
    /** Title or body was shortened to the Postgres / sync caps. */
    val truncatedToSyncLimit: Boolean = false,
    val cloudSyncStatus: CloudSyncStatus = CloudSyncStatus.Unknown,
    val isGuest: Boolean = true,
    /**
     * The stored note holds an edit the cloud has not confirmed ([ConflictResolution.awaitsUpload]).
     * [cloudSyncStatus] is the last full sync's result, so on its own it read "Synced" for an edit
     * still queued behind an offline upload.
     */
    val noteUploadPending: Boolean = false,
    /** From [NetworkMonitor]; true where the platform has none. */
    val isOnline: Boolean = true,
    /**
     * Another device changed the note while it was open here, so this editor's version was saved
     * as a separate "conflicted copy" and the editor now edits that copy.
     */
    val conflictCopy: Boolean = false,
)

/** Whether the body holds nothing but the `[] ` checklist shortcut just typed. */
private fun String.isBlankExceptChecklistShortcut(): Boolean = trim() == "[]" || trim() == "[ ]"

class EditorViewModel(
    private val repository: NoteRepository,
    private val reminderManager: ReminderManager,
    private val savedStateHandle: SavedStateHandle,
    private val attachmentSync: AttachmentSyncService? = null,
    /**
     * Whether attachments are configured. Injectable so the attachment paths can be exercised
     * without a Worker URL baked into the build under test.
     */
    private val attachmentsEnabled: () -> Boolean = ::isR2AttachmentsEnabled,
    private val syncManager: SyncManager? = null,
    /**
     * Supplies the account/dataset identity an edit belongs to.
     *
     * REQUIRED, with no default: a security-sensitive dependency must not carry a production
     * fallback that silently bypasses the account gate. The editor does not capture or use a token
     * yet -- threading it through autosave is the next phase.
     */
    private val localCommitTokenProvider: LocalCommitTokenProvider,
    /** Read for [EditorState.noteUploadPending]; without it the check falls back to the server stamp. */
    private val syncStateStore: NoteSyncStateStore? = null,
    private val networkMonitor: NetworkMonitor? = null,
) : ViewModel() {

    private val _state = MutableStateFlow(EditorState())
    val state: StateFlow<EditorState> = _state.asStateFlow()

    /**
     * An edit is waiting for the autosave. [EditorState.isSavedLocally] still describes the last save,
     * so without this the footer said "Saved" over words that weren't yet (UX27-18). Kept out of
     * [state] so an edit still changes the state once.
     */
    private val _autosavePending = MutableStateFlow(false)
    val autosavePending: StateFlow<Boolean> = _autosavePending.asStateFlow()

    private var autosaveJob: Job? = null
    private val saveMutex = Mutex()

    /**
     * Set once the user explicitly discards unsaved changes. A write that was already running is
     * left to finish (cancelling it risks the duplicate insert NAT-03 fixed); discard waits for it
     * under [saveMutex], then releases only staged bytes the stored note still does not reference.
     * Any write queued after the discard is refused so it cannot persist the discarded edit.
     */
    private var discardInProgress = false

    /**
     * What the stored row holds, in the editor's own terms, ignoring the two fields a save always
     * rewrites (`timestamp`, `position`). Set when a note loads and after every save, so
     * [persistNote] can tell "the user changed something" from "the user only looked".
     *
     * Null until a note has loaded or been saved, which makes the comparison fail and the save
     * proceed: unknown is treated as changed, never as unchanged.
     */
    private var persistedSnapshot: Note? = null

    /**
     * The row's server stamp when this editor loaded it (or last confirmed it as its own). A newer
     * stamp on the row at save time means a download replaced it while the note was open; see
     * [persistNote]. Null means "unknown", which any stamp is newer than.
     */
    private var loadedServerUpdatedAt: Long? = null

    /** Whether the row's stamp is newer than the one this editor loaded; unknown counts as older. */
    private fun isNewerThanLoaded(storedStamp: Long): Boolean =
        loadedServerUpdatedAt.let { loaded -> loaded == null || storedStamp > loaded }

    /** Follows the open note's row; see [refreshFromStoredRow]. Replaced when the route changes. */
    private var openNoteObserver: Job? = null

    /**
     * Watches the open note's row while the editor shows it (AU-12).
     *
     * A download can replace the row underneath an open editor. Without this the editor kept the
     * text it loaded, so the next keystroke built on a stale version and the save had to fork it
     * into a conflicted copy. The three library flows already carry full rows (labels, checklist,
     * attachments), so following them needs no new repository API.
     */
    private fun observeOpenNote(id: Long) {
        openNoteObserver?.cancel()
        openNoteObserver = storedRow(id)
            .filterNotNull()
            .distinctUntilChanged()
            .onEach { stored -> refreshFromStoredRow(id, stored) }
            .launchIn(viewModelScope)
    }

    private fun storedRow(id: Long): Flow<Note?> = combine(
        repository.getActiveNotes(),
        repository.getArchivedNotes(),
        repository.getTrashedNotes(),
    ) { active, archived, trashed ->
        active.firstOrNull { it.id == id }
            ?: archived.firstOrNull { it.id == id }
            ?: trashed.firstOrNull { it.id == id }
    }

    /**
     * Shows a newer version of the open note when nothing is waiting to be saved — the web editor's
     * rule. With typing pending the save decides instead ([persistNote]'s stale-row check), and an
     * editor that has moved onto a conflicted copy no longer follows the original.
     */
    private fun refreshFromStoredRow(id: Long, stored: Note) {
        val current = _state.value
        if (current.id != id) return
        val storedStamp = stored.serverUpdatedAt ?: return
        if (!isNewerThanLoaded(storedStamp)) return
        val pending = autosaveJob?.isActive == true || current.isSaving || !isUnchangedSinceLastPersist(current)
        if (pending) return
        loadedServerUpdatedAt = storedStamp
        // This device's own upload echoing back: the words are already on screen.
        if (ConflictResolution.authoredContentEqual(stored, buildNoteFromState(current))) return
        _state.update {
            it.copy(
                title = stored.title,
                content = stored.content,
                // The caret stays where the user put it, clamped to the new words (UX27-22).
                contentValue = TextFieldValue(
                    stored.content,
                    selection = TextRange(
                        it.contentValue.selection.start.coerceAtMost(stored.content.length),
                        it.contentValue.selection.end.coerceAtMost(stored.content.length),
                    ),
                ),
                color = stored.color,
                isPinned = stored.isPinned,
                isArchived = stored.isArchived,
                isTrashed = stored.isTrashed,
                reminderTimestamp = stored.reminderTimestamp,
                labels = stored.labels,
                checklist = stored.checklist.sortedWith(
                    compareBy({ item -> item.isChecked }, { item -> item.position }),
                ),
                attachments = stored.attachments,
                timestamp = stored.timestamp,
                position = stored.position,
            )
        }
        persistedSnapshot = _state.value.asPersistedContent()
        clearTextHistory()
    }
    /** The note the route asked for; null for a new note. */
    private var routeNoteId: Long? = savedStateHandle.get<Long>("noteId")?.takeIf { it != -1L }

    /**
     * The note this editor is on: the route's, or the row its first save created (or a conflicted
     * copy moved it to). Kept in [savedStateHandle] under [ADOPTED_NOTE_ID_KEY], so a restored
     * process reopens that note instead of a blank one (UX27-16).
     */
    private var noteId: Long? = savedStateHandle.get<Long>(ADOPTED_NOTE_ID_KEY) ?: routeNoteId
    private var routedInitialColor: Int? =
        savedStateHandle.get<Int>("initialColor")?.takeIf { it != Int.MIN_VALUE }

    /**
     * Which fields the user has authored, tracked per field.
     *
     * [loadSettingsAndNote] completes asynchronously — it waits on a settings read first — and
     * used to finish by *replacing* the whole state, so anything typed while that was in flight
     * was silently discarded, and the autosave behind it then persisted the blank over what was
     * already saved. The editor auto-focuses the body of a new note, so typing straight away is
     * the normal way to use it, not an edge case.
     *
     * Per field rather than one flag: the load still has to supply everything the user has *not*
     * touched, or typing a body into an existing note before it finished loading would blank its
     * title instead.
     */
    private var titleEdited = false
    private var contentEdited = false
    private var checklistEdited = false
    private var colorEdited = false
    private var attachmentsEdited = false
    private val removedAttachments = mutableListOf<Attachment>()
    // The body before each burst of typing, for Undo and Redo (UX27-20). A pause longer than
    // [TEXT_UNDO_BURST_MS] starts a new step, so Undo takes back a phrase rather than a letter.
    private val textUndo = ArrayDeque<TextFieldValue>()
    private val textRedo = ArrayDeque<TextFieldValue>()
    private var lastTextEditAt: Long? = null
    private val userHasEdited: Boolean
        get() = titleEdited || contentEdited || checklistEdited || colorEdited || attachmentsEdited

    init {
        loadNote()
        observeSync()
    }

    private fun observeSync() {
        val sync = syncManager ?: return
        sync.syncStatus.onEach { status ->
            _state.update { it.copy(cloudSyncStatus = status) }
        }.launchIn(viewModelScope)
        sync.cloudAccount.onEach { account ->
            _state.update { it.copy(isGuest = account.email.isNullOrBlank()) }
        }.launchIn(viewModelScope)
        networkMonitor?.isOnline?.onEach { online ->
            _state.update { it.copy(isOnline = online) }
        }?.launchIn(viewModelScope)
        observeUploadPending()
    }

    /**
     * Follows whichever row the editor is on (a new note gets its id on first save, a conflict moves
     * to the copy). The row re-emits on every save and when an upload stamps it, which is exactly
     * when the answer can change. Guests have nothing to upload, so they do not pay for the query.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun observeUploadPending() {
        _state.map { if (it.isGuest) null else it.id }
            .distinctUntilChanged()
            .flatMapLatest { id -> if (id == null) flowOf(null) else storedRow(id) }
            .onEach { stored ->
                val pending = stored?.id?.let { id ->
                    // The desktop store is a plain map an upload may be writing; a failed read
                    // degrades to the stamp-only check rather than to an error.
                    val synced = runCatching { syncStateStore?.syncedTimestampById()?.get(id) }.getOrNull()
                    ConflictResolution.awaitsUpload(stored, synced)
                } ?: false
                _state.update { it.copy(noteUploadPending = pending) }
            }
            .launchIn(viewModelScope)
    }

    fun setNoteId(id: Long?) = setRouteArgs(id, routedInitialColor)

    /**
     * Applies the route's arguments.
     *
     * Compose Navigation does not populate [SavedStateHandle] on desktop, so NavGraph parses the
     * arguments itself and pushes them in here. Colour was previously read from the handle only,
     * which meant the colour picked before creating a note was silently dropped on desktop.
     */
    fun setRouteArgs(id: Long?, initialColor: Int?) {
        // Compared with the route, not the note: the same route applied again (a rotation, a
        // restored process) must keep a note this editor has since saved or forked.
        if (routeNoteId == id && routedInitialColor == initialColor) return
        routeNoteId = id
        routedInitialColor = initialColor
        savedStateHandle.remove<Long>(ADOPTED_NOTE_ID_KEY)
        noteId = id
        // What was typed into the previous note is not an edit of this one: without the reset the
        // load merged it over the note it opened (UX27-44).
        titleEdited = false
        contentEdited = false
        checklistEdited = false
        colorEdited = false
        attachmentsEdited = false
        removedAttachments.clear()
        clearTextHistory()
        loadNote()
    }

    /** The editor now edits row [id], which its route doesn't name. */
    private fun adoptNoteId(id: Long) {
        noteId = id
        savedStateHandle[ADOPTED_NOTE_ID_KEY] = id
    }

    fun setInitialContent(title: String?, content: String?) {
        if (noteId != null) return
        val t = title?.trim() ?: ""
        val c = content?.trim() ?: ""
        if (t.isEmpty() && c.isEmpty()) return
        if (t.isNotEmpty()) titleEdited = true
        if (c.isNotEmpty()) contentEdited = true
        _state.update { current ->
            current.copy(
                title = if (current.title.isEmpty()) t else current.title,
                content = if (current.content.isEmpty()) c else current.content,
                contentValue = if (current.content.isEmpty()) TextFieldValue(c) else current.contentValue
            )
        }
        triggerAutosave()
    }

    /**
     * Seeds a new note with a shared image and optional title/caption.
     *
     * Aborts if [originatingOwnerId] does not match the active session, guarding against an
     * account switch completing during asynchronous stream ingestion.
     */
    fun setInitialSharedImage(
        bytes: ByteArray,
        mimeType: String,
        title: String? = null,
        content: String? = null,
        originatingOwnerId: String? = null,
    ) {
        if (noteId != null) return
        val t = title?.trim() ?: ""
        val c = content?.trim() ?: ""
        if (t.isNotEmpty()) titleEdited = true
        if (c.isNotEmpty()) contentEdited = true
        _state.update { current ->
            current.copy(
                title = if (current.title.isEmpty()) t else current.title,
                content = if (current.content.isEmpty()) c else current.content,
                contentValue = if (current.content.isEmpty()) TextFieldValue(c) else current.contentValue
            )
        }
        addAttachment(bytes, mimeType, originatingOwnerId)
    }

    fun formatForSharing(): String {
        val s = _state.value
        val sb = StringBuilder()
        if (s.title.isNotBlank()) {
            sb.append(s.title.trim()).append("\n\n")
        }
        if (s.checklist.isNotEmpty()) {
            s.checklist.forEach { item ->
                val mark = if (item.isChecked) "[x]" else "[ ]"
                sb.append("- ").append(mark).append(" ").append(item.text).append("\n")
            }
        } else if (s.content.isNotBlank()) {
            sb.append(s.content.trim())
        }
        return sb.toString().trim()
    }

    private fun loadNote() {
        loadSettingsAndNote()
        loadLabels()
    }

    private fun loadSettingsAndNote() {
        viewModelScope.launch {
            // A new note carries no colour of its own. NO_NOTE_COLOR means "use the theme
            // surface", which follows the active theme for the life of the note.
            //
            // This used to store the *current theme's background* on the note instead — black on
            // OLED, #F0F0F0 everywhere else. That value is persisted and synced, so a note created
            // on Dark, Midnight or Forest was permanently near-white: noteColorForTheme only swaps
            // light/dark variants for palette entries and passes anything else through untouched,
            // so those notes rendered as white cards on a near-black background on every device,
            // and could not follow a later theme change.
            val initialColor = if (noteId == null) routedInitialColor ?: NO_NOTE_COLOR else NO_NOTE_COLOR

            if (noteId == null) {
                // Merge, never replace: this runs after the user may already have typed.
                _state.update { current ->
                    current.copy(
                        isNoteLoaded = true,
                        color = if (colorEdited) current.color else initialColor
                    )
                }
            } else {
                val id = noteId!!
                repository.getNoteById(id)?.let { note ->
                    loadedServerUpdatedAt = note.serverUpdatedAt
                    observeOpenNote(id)
                    _state.update { current ->
                        val loaded = EditorState(
                            id = note.id,
                            title = note.title,
                            content = note.content,
                            contentValue = TextFieldValue(note.content),
                            color = note.color,
                            isPinned = note.isPinned,
                            isArchived = note.isArchived,
                            isTrashed = note.isTrashed,
                            reminderTimestamp = note.reminderTimestamp,
                            labels = note.labels,
                            allLabels = current.allLabels, // Preserve loaded labels
                            checklist = note.checklist.sortedWith(compareBy({ it.isChecked }, { it.position })),
                            attachments = note.attachments,
                            timestamp = note.timestamp,
                            position = note.position,
                            isNoteLoaded = true,
                            isSavedLocally = true,
                            cloudSyncStatus = current.cloudSyncStatus,
                            isGuest = current.isGuest,
                            noteUploadPending = current.noteUploadPending,
                            isOnline = current.isOnline,
                            // Monotonic for this editor instance, so a failure on the note just
                            // left cannot collide with the failure event of the note now open.
                            saveFailureEvent = current.saveFailureEvent,
                        )
                        // The snapshot is the stored note, before any merge with what the user has
                        // already typed, so an edit made while loading still counts as a change.
                        persistedSnapshot = loaded.asPersistedContent()
                        // The stored note still supplies every field the user has not touched, so
                        // the editor is fully populated either way; it simply cannot overwrite
                        // what they have already authored.
                        if (!userHasEdited) loaded else loaded.copy(
                            title = if (titleEdited) current.title else loaded.title,
                            content = if (contentEdited) current.content else loaded.content,
                            contentValue =
                                if (contentEdited) current.contentValue else loaded.contentValue,
                            checklist = if (checklistEdited) current.checklist else loaded.checklist,
                            attachments = if (attachmentsEdited) current.attachments else loaded.attachments,
                            color = if (colorEdited) current.color else loaded.color
                        )
                    }
                } ?: run {
                    _state.update { it.copy(isNoteLoaded = true, noteNotFound = true) }
                }
            }
        }
    }

    private fun loadLabels() {
        repository.getLabels()
            .onEach { labels ->
                _state.update { it.copy(allLabels = labels) }
            }
            .launchIn(viewModelScope)
    }

    fun onTitleChange(title: String) {
        titleEdited = true
        val clamped = title.take(NoteBackupImporter.MAX_FIELD_CHARS)
        _state.update {
            it.copy(
                title = clamped,
                truncatedToSyncLimit = it.truncatedToSyncLimit || clamped.length < title.length,
            )
        }
        triggerAutosave()
    }

    fun onContentValueChange(value: TextFieldValue) {
        if (_state.value.checklist.isNotEmpty()) return
        val oldValue = _state.value.contentValue
        val result = SmartTextProcessor.process(value, oldValue)
        
        if (!result.structureChanged) {
            applyEditedText(result.value)
        } else if (value.text.isBlankExceptChecklistShortcut()) {
            // The `[] ` shortcut starts a checklist in an empty note. Cleared first, so the trigger
            // itself doesn't become a "[]" item.
            _state.update { it.copy(content = "", contentValue = TextFieldValue("")) }
            convertContentToChecklist()
        } else {
            // In a note with words it would convert every line, lossily and with no undo
            // (UX27-17). The menu's explicit conversion is still there for that.
            applyEditedText(result.value)
        }
    }

    fun onColorChange(color: Int) {
        colorEdited = true
        _state.update { it.copy(color = color) }
        triggerAutosave()
    }

    fun togglePin() {
        _state.update { it.copy(isPinned = !it.isPinned) }
        triggerAutosave()
    }

    fun toggleArchive(onArchived: ((Note) -> Unit)? = null) {
        val wasArchived = _state.value.isArchived
        _state.update { it.copy(isArchived = !it.isArchived) }
        // Fenced: the token is captured on the user's own action, before the coroutine is launched,
        // so a dataset switch during the save cannot archive into the new account's dataset.
        val commitToken = localCommitTokenProvider.capture()
        viewModelScope.launch {
            cancelAutosaveCountdown()
            if (!wasArchived) {
                val snapshot = buildNoteFromState(_state.value).copy(isArchived = false)
                when (persistNoteReturningOutcome(commitToken)) {
                    // Only offer the undo if the archive actually reached the database.
                    is PersistNoteOutcome.Saved, PersistNoteOutcome.NothingToSave ->
                        onArchived?.invoke(snapshot)
                    PersistNoteOutcome.StaleGeneration -> rollBackArchiveFlip(wasArchived)
                    // A real write failure: reported into the state, and deliberately no callback.
                    null -> Unit
                }
            } else {
                when (persistNoteReturningOutcome(commitToken)) {
                    PersistNoteOutcome.StaleGeneration -> rollBackArchiveFlip(wasArchived)
                    else -> Unit
                }
            }
        }
    }

    /**
     * Undoes the optimistic archive flip after an account-boundary refusal.
     *
     * Only [EditorState.isArchived] is restored: the editor deliberately did not persist an archive
     * state, so it must stop claiming one — but the user's title/content/checklist edits are not
     * this method's business and are left exactly as they are.
     */
    private fun rollBackArchiveFlip(wasArchived: Boolean) {
        _state.update { it.copy(isArchived = wasArchived) }
    }

    suspend fun trashNoteForDelete(): TrashNoteResult {
        cancelAutosaveCountdown()
        val state = _state.value
        val snapshot = buildNoteFromState(state).copy(isTrashed = false)
        if (snapshot.title.isEmpty() && snapshot.content.isEmpty() && snapshot.checklist.isEmpty()) {
            return TrashNoteResult.NothingToTrash
        }
        val wasTrashed = state.isTrashed
        _state.update { it.copy(isTrashed = true) }
        // Fenced. Exceptions deliberately propagate to the caller's runCatching, exactly as before.
        val commitToken = localCommitTokenProvider.capture()
        return when (persistNote(commitToken)) {
            is PersistNoteOutcome.Saved, PersistNoteOutcome.NothingToSave ->
                TrashNoteResult.Trashed(snapshot)
            PersistNoteOutcome.StaleGeneration -> {
                // Not a trash: the caller must not stage an undo for a note that was never removed.
                _state.update { it.copy(isTrashed = wasTrashed) }
                TrashNoteResult.AccountChanged
            }
        }
    }

    /**
     * True when saving [state] would write back exactly what is already stored.
     *
     * Two things still count as work even when the content matches: an attachment waiting to
     * upload, because a save is how a failed upload is retried, and a removal not yet cleaned up.
     * Both are checked explicitly rather than inferred from the snapshot.
     */
    private fun isUnchangedSinceLastPersist(state: EditorState): Boolean {
        if (state.id == null || state.asPersistedContent() != persistedSnapshot) return false
        return removedAttachments.isEmpty() &&
            state.attachments.none { isPendingAttachment(it.storagePath) }
    }

    /** The fields a save leaves alone when nothing was edited; see [persistedSnapshot]. */
    private fun Note.persistedContent(): Note = copy(timestamp = 0L, position = 0)

    /**
     * [buildNoteFromState] as a snapshot, with attachments bound to the note's id the same way a
     * save binds them, so a loaded note and a saved one compare equal when nothing changed.
     */
    private fun EditorState.asPersistedContent(): Note {
        val built = buildNoteFromState(this)
        return built.copy(
            attachments = built.attachments.map { it.copy(noteId = built.id ?: it.noteId) },
        ).persistedContent()
    }

    private fun buildNoteFromState(state: EditorState): Note {
        return Note(
            id = state.id,
            title = state.title,
            content = if (state.checklist.isEmpty()) state.content else "",
            timestamp = state.timestamp,
            color = state.color,
            isPinned = state.isPinned,
            isArchived = state.isArchived,
            isTrashed = state.isTrashed,
            position = state.position,
            reminderTimestamp = state.reminderTimestamp,
            labels = state.labels,
            attachments = state.attachments,
            checklist = state.checklist
        )
    }

    fun isAttachmentsEnabled(): Boolean = attachmentsEnabled()

    /**
     * Stages the bytes durably, then references them from the note.
     *
     * The order matters: the note is autosaved with a `pending:` reference, and if the bytes only
     * ever lived in process memory that reference outlives them — the attachment survives a
     * restart as metadata pointing at nothing. Nothing is added to the note unless the bytes are
     * on disk.
     */
    fun addAttachment(bytes: ByteArray, mimeType: String, originatingOwnerId: String? = null) {
        if (!attachmentsEnabled()) return
        if (bytes.size > MAX_ATTACHMENT_BYTES) return
        if (!mimeType.startsWith("image/")) return
        val attachmentId = createAttachmentId()
        viewModelScope.launch {
            // No sync service means no durable staging, so there is nowhere for the bytes to live
            // — referencing them anyway is exactly the metadata-without-bytes case this avoids.
            val staged = attachmentSync?.let { sync ->
                runCatching {
                    sync.stageAttachment(
                        attachmentId = attachmentId,
                        noteId = _state.value.id,
                        bytes = bytes,
                        mimeType = mimeType,
                        expectedOwnerId = originatingOwnerId,
                    )
                }.getOrDefault(false)
            } ?: false
            if (!staged) {
                _state.update { it.copy(attachmentStagingFailed = true) }
                return@launch
            }
            attachmentsEdited = true
            val attachment = Attachment(
                id = attachmentId,
                noteId = _state.value.id ?: 0L,
                storagePath = pendingStoragePath(attachmentId),
                type = "image",
                mimeType = mimeType,
                sizeBytes = bytes.size.toLong(),
            )
            _state.update { it.copy(attachments = it.attachments + attachment) }
            triggerAutosave()
        }
    }

    fun removeAttachment(attachment: Attachment) {
        attachmentsEdited = true
        removedAttachments.add(attachment)
        _state.update { it.copy(attachments = it.attachments.filterNot { item -> item.id == attachment.id }) }
        // The user removed it deliberately, so the staged bytes are no longer the only copy of
        // anything they can still see.
        viewModelScope.launch {
            runCatching { attachmentSync?.releaseStagedAttachments(listOf(attachment)) }
        }
        triggerAutosave()
    }

    fun setAttachmentPlacement(attachmentId: String, place: Boolean): Boolean {
        val current = _state.value
        if (current.isTrashed || current.checklist.isNotEmpty()) return false
        val image = current.attachments.firstOrNull { it.id == attachmentId } ?: return false
        val placement = if (place) {
            if (current.content.isBlank()) return false
            val body = PlacementBody(current.content)
            val anchor = body.placementAfter(current.contentValue.selection.max) ?: return false
            val last = current.attachments.asSequence().mapNotNull { it.placement }
                .filter { it.offset == anchor.offset && body.matches(it) }.maxOfOrNull { it.ordinal } ?: -1L
            anchor.copy(ordinal = (last + 1).coerceAtMost(MAX_PLACEMENT_INTEGER))
        } else null
        if (image.placement == placement) return true

        attachmentsEdited = true
        _state.update { state ->
            state.copy(attachments = state.attachments.map {
                if (it.id == attachmentId) it.copy(placement = placement) else it
            })
        }
        triggerAutosave()
        return true
    }

    fun clearAttachmentStagingFailure() {
        if (_state.value.attachmentStagingFailed) {
            _state.update { it.copy(attachmentStagingFailed = false) }
        }
    }

    suspend fun loadAttachmentPreview(attachment: Attachment): ByteArray? {
        attachmentSync?.readAttachmentBytes(attachment)?.let { return it }
        return null
    }

    /**
     * Persists the current state locally, one save at a time.
     *
     * The mutex is what stops a new note being inserted twice. [triggerAutosave] only cancels its
     * own delay wrapper, not a [persistNote] already running inside the coroutine it launched, so
     * a direct save (pin, reminder, trash) firing alongside a due autosave could put two calls in
     * flight — both reading `state.id == null` and both inserting.
     *
     * Ordering is local-first and deliberate. The note reaches Room, the editor adopts the id Room
     * issued, and only then is anything attempted over the network. Uploading before the insert
     * had been adopted meant a failed upload threw past the state update: the editor still thought
     * the note was new, so the next save inserted it a second time, and on the update path the
     * user's text never reached Room at all because the write came after the upload.
     */
    /**
     * How an existing-note persistence attempt ended.
     *
     * [StaleGeneration] is an account-boundary refusal, not a write failure: it must never be
     * reported to the new account as "save failed", and it is deliberately not `null` or an
     * exception so the distinction cannot be lost. Private to the editor's persistence.
     */
    private sealed interface PersistNoteOutcome {
        data class Saved(val noteId: Long) : PersistNoteOutcome
        data object NothingToSave : PersistNoteOutcome
        data object StaleGeneration : PersistNoteOutcome
    }

    private fun EditorState.isNewEmptyDraft(): Boolean {
        if (id != null) return false
        return title.isEmpty() && content.isEmpty() && checklist.isEmpty() && attachments.isEmpty()
    }

    private suspend fun persistNote(
        commitToken: LocalCommitToken,
    ): PersistNoteOutcome = saveMutex.withLock {
        if (discardInProgress) {
            // The person chose to drop this edit while a previous write was still queued. Do not
            // write it after the discard (or release bytes it references); the editor is closing.
            _state.update { it.copy(isSaving = false) }
            return@withLock PersistNoteOutcome.NothingToSave
        }
        // This save takes every edit made so far; a later one sets the flag again.
        _autosavePending.value = false
        val currentState = clampStateToSyncLimits(_state.value)
        if (currentState.isNewEmptyDraft()
        ) {
            _state.update { it.copy(isSaving = false) }
            return@withLock PersistNoteOutcome.NothingToSave
        }

        // Opening a note and leaving it is not an edit. Saving anyway stamped the note with the
        // current time and queued an upload, so merely looking at a note moved it to the top of a
        // date-sorted list, showed a "last edited" time that was never an edit, and re-uploaded it.
        if (isUnchangedSinceLastPersist(currentState)) {
            _state.update { it.copy(isSaving = false) }
            return@withLock PersistNoteOutcome.NothingToSave
        }

        _state.update { it.copy(isSaving = true, saveFailed = false) }

        val position = if (currentState.id == null) {
            repository.getNextNotePosition()
        } else {
            currentState.position
        }
        val updatedTimestamp = DateUtils.currentTimeMillis()
        var note = buildNoteFromState(currentState).copy(
            position = position,
            timestamp = updatedTimestamp,
        )
        val savedId = if (note.id == null) {
            // A new note has no durable id yet, so the draft cannot name its owning note in its
            // attachment metadata. Binding the generated id back in is owned by the fenced insert
            // itself, inside the same transaction as the row it belongs to.
            val draftForInsert = note.copy(
                attachments = note.attachments.map { it.copy(noteId = 0L) },
            )
            val newId =
                // The fenced insert owns the whole local creation — row, labels, checklist, the
                // generated-id binding, and its reminder/upload/widget effects — under the account
                // generation this save was initiated in.
                when (val inserted = repository.insertNoteWithResult(draftForInsert, commitToken)) {
                    is LocalCommitResult.Applied -> inserted.value
                    LocalCommitResult.StaleGeneration -> {
                        // The dataset this note belonged to is gone. The insert created nothing,
                        // bound nothing and scheduled nothing, so there is no id to adopt either:
                        // refuse quietly and stop the chain before any attachment continuation,
                        // cleanup or save flag runs.
                        _state.update { it.copy(isSaving = false, saveFailed = false) }
                        return@withLock PersistNoteOutcome.StaleGeneration
                    }
                }
            note = note.copy(
                id = newId,
                attachments = note.attachments.map { it.copy(noteId = newId) },
            )
            // The note exists locally from here on. Adopt the id before anything can fail, so a
            // retry updates this row instead of inserting another one.
            adoptNoteId(newId)
            _state.update {
                it.copy(
                    id = newId,
                    position = position,
                    timestamp = updatedTimestamp,
                    attachments = note.attachments,
                )
            }
            newId
        } else {
            // The upload takes its base revision from the sync state, which a download advances
            // underneath an open editor. Writing a draft typed against an older version over the
            // row would pass the server's revision check and erase the other device's edit, so a
            // draft that collides with words this editor never saw becomes its own note instead.
            val stored = runCatching { repository.getNoteById(note.id!!) }.getOrNull()
            val storedStamp = stored?.serverUpdatedAt
            if (stored != null && storedStamp != null && isNewerThanLoaded(storedStamp)) {
                val ownOrSameWords = ConflictResolution.authoredContentEqual(stored, note) ||
                    persistedSnapshot?.let { ConflictResolution.authoredContentEqual(stored, it) } == true
                if (ownOrSameWords) {
                    loadedServerUpdatedAt = storedStamp
                } else {
                    // The draft's images that exist only here go with it, staged again for the copy.
                    val carried = runCatching { attachmentSync?.stageForCopy(note.attachments) }
                        .getOrNull().orEmpty()
                    val copy = ConflictResolution.conflictedCopyOf(note, carried.values.toList())
                    val copyId = when (val inserted = repository.insertNoteWithResult(copy, commitToken)) {
                        is LocalCommitResult.Applied -> inserted.value
                        LocalCommitResult.StaleGeneration -> {
                            _state.update { it.copy(isSaving = false, saveFailed = false) }
                            return@withLock PersistNoteOutcome.StaleGeneration
                        }
                    }
                    val saved = copy.copy(id = copyId, attachments = copy.attachments.map { it.copy(noteId = copyId) })
                    adoptNoteId(copyId)
                    loadedServerUpdatedAt = null
                    persistedSnapshot = saved.persistedContent()
                    _state.update {
                        it.copy(
                            id = copyId,
                            title = copy.title,
                            attachments = saved.attachments,
                            timestamp = updatedTimestamp,
                            isSaving = false,
                            isSavedLocally = true,
                            saveFailed = false,
                            conflictCopy = true,
                        )
                    }
                    // Same continuation as any save: the carried images upload under the copy.
                    if (bindStagedAttachmentsToNote(copyId, saved.attachments, commitToken)) {
                        syncRemoteAttachments(saved, commitToken)
                    }
                    return@withLock PersistNoteOutcome.Saved(copyId)
                }
            }
            note = note.copy(attachments = note.attachments.map { it.copy(noteId = note.id!!) })
            when (repository.updateNote(note, commitToken)) {
                is LocalCommitResult.Applied -> Unit
                LocalCommitResult.StaleGeneration -> {
                    // The dataset this edit belonged to is gone. Refuse quietly and stop the
                    // chain: no timestamp adoption, no saved flag, no attachment upload, no
                    // reference binding, no cleanup, no reminder write.
                    _state.update { it.copy(isSaving = false, saveFailed = false) }
                    return@withLock PersistNoteOutcome.StaleGeneration
                }
            }
            _state.update { it.copy(timestamp = updatedTimestamp, attachments = note.attachments) }
            note.id
        }

        // Local save has succeeded. Everything below is remote or best-effort cleanup, and must
        // not be able to turn this into a failed save.
        persistedSnapshot = note.persistedContent()
        _state.update { it.copy(isSaving = false, isSavedLocally = true, saveFailed = false) }
        if (savedId != null) {
            // The attachment continuation carries `commitToken` — the token captured when THIS save
            // was initiated — and never a fresh one. Every step below mutates account-owned local
            // state (staged metadata, the note row) after the primary save has already returned, so
            // a dataset change in between has to refuse it rather than let it be absorbed into
            // whatever account is current by then.
            val bound = bindStagedAttachmentsToNote(savedId, note.attachments, commitToken)
            // A refused binding means this dataset is gone: uploading those bytes and rewriting the
            // note would either be wasted work or land on the new account's record, so stop here.
            if (bound) syncRemoteAttachments(note, commitToken)
        }

        val noteIdForCleanup = savedId ?: note.id
        if (noteIdForCleanup != null && removedAttachments.isNotEmpty()) {
            deleteRemovedAttachments(noteIdForCleanup, removedAttachments.toList(), commitToken)
            removedAttachments.clear()
        }
        // No reminder write here: the repository performs reminder synchronisation inside its own
        // gate-owned logical update, and a write out here could land after isolation released the
        // gate and mutate OS reminder state for the new account's colliding note id.
        if (savedId == null) return@withLock PersistNoteOutcome.NothingToSave
        return@withLock PersistNoteOutcome.Saved(savedId)
    }

    /**
     * Records the id this save produced on the bytes staged for it.
     *
     * Returns false only when the account boundary refused the binding. A real failure here keeps
     * the pre-existing behaviour of never failing the save — the bytes stay staged and restart
     * reconciliation rebinds them — so it reports "continue" instead.
     */
    private suspend fun bindStagedAttachmentsToNote(
        noteId: Long,
        attachments: List<Attachment>,
        commitToken: LocalCommitToken,
    ): Boolean = runCatching {
        val sync = attachmentSync ?: return@runCatching true
        when (sync.bindStagedAttachmentsToNote(noteId, attachments, commitToken)) {
            is LocalCommitResult.Applied -> true
            LocalCommitResult.StaleGeneration -> false
        }
    }.getOrDefault(true)

    /**
     * Drops the attachments the user removed, together with the local and remote state behind them.
     *
     * Best effort by contract, exactly as before: an unreachable server must not fail the save. The
     * staged bytes of a removal are released when the user removes the attachment, not here.
     */
    private suspend fun deleteRemovedAttachments(
        noteId: Long,
        removed: List<Attachment>,
        commitToken: LocalCommitToken,
    ) {
        runCatching {
            val sync = attachmentSync ?: return@runCatching
            sync.deleteAttachmentsForNote(noteId, removed, commitToken)
        }
    }

    /**
     * Uploads pending attachment bytes and records the resulting R2 paths.
     *
     * Runs only after the note is durably local. A failure here means the image has not reached
     * the cloud yet — the note, and the staged bytes behind the attachment, are both still on the
     * device — so it sets the pending-sync flag rather than reporting a failed save.
     *
     * The upload is remote work and stays outside any account gate: isolation must never wait on a
     * round trip. Only the local record write that follows it is fenced, and it uses the token the
     * originating save was initiated under — never a freshly captured one.
     *
     * That token reaches the upload too, so each blob the upload issues takes its own one-shot
     * authorization from the generation this save belongs to. A refused upload means the dataset is
     * gone, leaving nothing to record and no row of the replacement dataset to rewrite, so the
     * continuation stops rather than adopting anything.
     */
    private suspend fun syncRemoteAttachments(note: Note, commitToken: LocalCommitToken) {
        val sync = attachmentSync ?: return
        if (note.attachments.none { isPendingAttachment(it.storagePath) }) return
        try {
            val synced = when (val uploaded = sync.syncNoteAttachments(note, commitToken)) {
                is LocalCommitResult.Applied -> uploaded.value
                LocalCommitResult.StaleGeneration -> return
            }
            if (synced.attachments == note.attachments) {
                _state.update { it.copy(attachmentSyncPending = false) }
                return
            }
            if (!storeUploadedAttachmentPaths(synced, commitToken)) return
            persistedSnapshot = synced.persistedContent()
            _state.update { current ->
                // Only adopt the uploaded paths if the editor is still on this note and the user
                // has not since changed the attachment set.
                if (current.id != synced.id) current
                else current.copy(attachments = synced.attachments, attachmentSyncPending = false)
            }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            AppLog.warn(TAG, "Attachment upload deferred; note is saved on this device", error)
            _state.update { it.copy(attachmentSyncPending = true) }
        }
    }

    /**
     * Writes the uploaded attachment paths onto the note row.
     *
     * Returns false when the dataset this upload belonged to is gone. That is not a save failure:
     * the note itself was saved successfully in that dataset and the upload result belongs to it,
     * so the editor neither rewrites a local row nor reports an error for it.
     */
    private suspend fun storeUploadedAttachmentPaths(
        synced: Note,
        commitToken: LocalCommitToken,
    ): Boolean {
        return when (repository.updateNote(synced, commitToken)) {
            is LocalCommitResult.Applied -> true
            LocalCommitResult.StaleGeneration -> false
        }
    }

    /**
     * [persistNote] for the fire-and-forget call sites, which have no caller to propagate to: the
     * exception used to escape into [viewModelScope] with the editor still showing the unsaved
     * text as if it were stored. Reports the failure into the state instead, and returns whether
     * the save landed.
     */
    private suspend fun persistNoteReportingFailure(
        commitToken: LocalCommitToken,
    ): Boolean {
        val outcome = persistNoteReturningOutcome(commitToken) ?: return false
        // An account-boundary refusal is not a write failure, so it is not reported as one.
        return outcome != PersistNoteOutcome.StaleGeneration
    }

    /**
     * [persistNote] for the call sites that must tell an account-boundary refusal apart from a real
     * write without losing the fire-and-forget failure reporting.
     *
     * Returns the outcome, or `null` when the write genuinely failed — in which case the failure has
     * already been reported into the state, exactly as [persistNoteReportingFailure] does.
     * Cancellation is still rethrown rather than reported.
     */
    private suspend fun persistNoteReturningOutcome(
        commitToken: LocalCommitToken,
    ): PersistNoteOutcome? {
        return try {
            persistNote(commitToken)
        } catch (cancellation: CancellationException) {
            _state.update { it.copy(isSaving = false) }
            throw cancellation
        } catch (error: Exception) {
            recordSaveFailure(error)
            null
        }
    }

    /**
     * Records a failed write, advancing [EditorState.saveFailureEvent] so the editor's failure
     * prompt opens (or reopens) for this failure.
     *
     * A failure of a write that was already running when the user chose to discard is superseded
     * by that discard: it is logged, but it must not reopen a prompt the user is closing or leave
     * the editor looking stuck after the discard.
     */
    private fun recordSaveFailure(error: Exception) {
        AppLog.warn(TAG, "Saving the note failed", error)
        if (discardInProgress) {
            _state.update { it.copy(isSaving = false) }
            return
        }
        _state.update {
            it.copy(
                isSaving = false,
                saveFailed = true,
                saveFailureEvent = it.saveFailureEvent + 1,
            )
        }
    }

    fun clearTruncationNotice() {
        if (_state.value.truncatedToSyncLimit) _state.update { it.copy(truncatedToSyncLimit = false) }
    }

    private fun clampTextField(value: TextFieldValue, maxChars: Int): TextFieldValue {
        if (value.text.length <= maxChars) return value
        val text = value.text.take(maxChars)
        val start = value.selection.start.coerceIn(0, text.length)
        val end = value.selection.end.coerceIn(0, text.length)
        return value.copy(text = text, selection = TextRange(start, end))
    }

    private fun clampStateToSyncLimits(state: EditorState): EditorState {
        val title = state.title.take(NoteBackupImporter.MAX_FIELD_CHARS)
        val contentValue = clampTextField(state.contentValue, NoteBackupImporter.MAX_CONTENT_CHARS)
        val truncated =
            title.length < state.title.length || contentValue.text.length < state.content.length
        if (!truncated) return state
        val next = state.copy(
            title = title,
            content = contentValue.text,
            contentValue = contentValue,
            truncatedToSyncLimit = true,
        )
        _state.value = next
        return next
    }

    fun setReminder(timestamp: Long?) {
        _state.update { it.copy(reminderTimestamp = timestamp) }
        saveNote()
    }

    fun clearReminder() {
        _state.update { it.copy(reminderTimestamp = null) }
        saveNote()
    }

    fun toggleLabel(label: Label) {
        _state.update { currentState ->
            val newLabels = if (currentState.labels.any { it.id == label.id }) {
                currentState.labels.filter { it.id != label.id }
            } else {
                currentState.labels + label
            }
            currentState.copy(labels = newLabels)
        }
        triggerAutosave()
    }

    fun createLabel(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val existing = _state.value.allLabels.find { it.name.equals(trimmed, ignoreCase = true) }
        if (existing != null) {
            if (_state.value.labels.none { it.id == existing.id }) {
                toggleLabel(existing)
            }
            return
        }

        viewModelScope.launch {
            val id = repository.insertLabel(Label(name = trimmed))
            val newLabel = Label(id = id, name = trimmed)
            _state.update { currentState ->
                if (currentState.labels.any { it.id == id }) currentState
                else currentState.copy(labels = currentState.labels + newLabel)
            }
            triggerAutosave()
        }
    }

    fun applyBoldToSelection() {
        applyFormatting { TextFormatting.wrapSelection(it, "**") }
    }

    fun applyItalicToSelection() {
        applyFormatting { TextFormatting.wrapSelection(it, "_") }
    }

    fun applyBulletListToSelection() {
        applyFormatting { TextFormatting.prefixLinesWithBullet(it) }
    }

    fun applyLinkToSelection(url: String) {
        applyFormatting { TextFormatting.wrapAsLink(it, url) }
    }

    private fun applyFormatting(transform: (TextFieldValue) -> TextFieldValue) {
        applyEditedText(transform(_state.value.contentValue))
    }

    private fun applyEditedText(value: TextFieldValue, record: Boolean = true) {
        contentEdited = true
        val updated = clampTextField(value, NoteBackupImporter.MAX_CONTENT_CHARS)
        val current = _state.value
        if (current.content != updated.text && current.attachments.any { it.placement != null }) {
            attachmentsEdited = true
        }
        if (record && current.content != updated.text) recordTextEdit(current.contentValue)
        _state.update { currentState ->
            currentState.copy(
                contentValue = updated,
                content = updated.text,
                canUndoText = textUndo.isNotEmpty(),
                canRedoText = textRedo.isNotEmpty(),
                attachments = rebaseAttachmentPlacements(currentState.attachments, currentState.content, updated.text),
                truncatedToSyncLimit = currentState.truncatedToSyncLimit ||
                    updated.text.length < value.text.length,
            )
        }
        triggerAutosave()
    }

    private fun recordTextEdit(before: TextFieldValue) {
        val now = DateUtils.currentTimeMillis()
        val newStep = lastTextEditAt?.let { now - it > TEXT_UNDO_BURST_MS } ?: true
        if (newStep || textUndo.isEmpty()) {
            textUndo.addLast(before)
            if (textUndo.size > TEXT_UNDO_LIMIT) textUndo.removeFirst()
        }
        lastTextEditAt = now
        textRedo.clear()
    }

    /** History refers to words that are gone: a note loaded or replaced, or the body converted. */
    private fun clearTextHistory() {
        textUndo.clear()
        textRedo.clear()
        lastTextEditAt = null
        _state.update { it.copy(canUndoText = false, canRedoText = false) }
    }

    fun undoText() {
        val previous = textUndo.removeLastOrNull() ?: return
        textRedo.addLast(_state.value.contentValue)
        lastTextEditAt = null
        applyEditedText(previous, record = false)
    }

    fun redoText() {
        val next = textRedo.removeLastOrNull() ?: return
        textUndo.addLast(_state.value.contentValue)
        lastTextEditAt = null
        applyEditedText(next, record = false)
    }

    /** Puts back a checklist item the user removed, where it was (UX27-20). */
    fun restoreChecklistItem(item: ChecklistItem, index: Int) {
        checklistEdited = true
        _state.update { currentState ->
            if (currentState.checklist.any { it.id == item.id }) return@update currentState
            val list = currentState.checklist.toMutableList()
            list.add(index.coerceIn(0, list.size), item)
            currentState.copy(checklist = list)
        }
        triggerAutosave()
    }

    private var nextTempChecklistId = -1L

    fun updateChecklistItem(itemId: Long, text: String, isChecked: Boolean) {
        _state.update { currentState ->
            val newList = currentState.checklist.toMutableList()
            val index = newList.indexOfFirst { it.id == itemId }
            if (index in newList.indices) {
                newList[index] = newList[index].copy(text = text, isChecked = isChecked)
            }
            val sortedList = newList.sortedWith(compareBy({ it.isChecked }, { it.position }))
            currentState.copy(checklist = sortedList)
        }
        triggerAutosave()
    }

    fun addChecklistItem() {
        _state.update { currentState ->
            val newList = currentState.checklist.toMutableList()
            val tempId = nextTempChecklistId--
            newList.add(
                ChecklistItem(
                    id = tempId,
                    text = "",
                    isChecked = false,
                    position = newList.size
                )
            )
            currentState.copy(checklist = newList)
        }
        triggerAutosave()
    }

    fun convertContentToChecklist() {
        checklistEdited = true
        _state.update { currentState ->
            if (currentState.checklist.isNotEmpty()) return@update currentState
            val lines = currentState.content.lines().map { it.trim() }.filter { it.isNotEmpty() }
            val items = if (lines.isEmpty()) {
                listOf(
                    ChecklistItem(
                        id = nextTempChecklistId--,
                        text = "",
                        isChecked = false,
                        position = 0
                    )
                )
            } else {
                lines.mapIndexed { index, line ->
                    ChecklistItem(
                        id = nextTempChecklistId--,
                        text = line,
                        isChecked = false,
                        position = index
                    )
                }
            }
            currentState.copy(
                content = "",
                contentValue = TextFieldValue(""),
                checklist = items
            )
        }
        clearTextHistory()
        triggerAutosave()
    }

    fun convertChecklistToContent() {
        _state.update { currentState ->
            if (currentState.checklist.isEmpty()) return@update currentState
            val body = currentState.checklist.joinToString("\n") { it.text.trim() }
            currentState.copy(
                content = body,
                contentValue = TextFieldValue(body),
                checklist = emptyList()
            )
        }
        clearTextHistory()
        triggerAutosave()
    }

    fun removeChecklistItem(itemId: Long) {
        _state.update { currentState ->
            val newList = currentState.checklist.filterNot { it.id == itemId }
            currentState.copy(checklist = newList)
        }
        triggerAutosave()
    }

    private fun triggerAutosave() {
        cancelAutosaveCountdown()
        _autosavePending.value = _state.value.let { !it.isNewEmptyDraft() && !isUnchangedSinceLastPersist(it) }
        // Captured HERE, synchronously, before the coroutine is even launched: the token has to
        // describe the dataset the edit originated in, which is unknowable once the debounce has
        // elapsed and the account may have moved on. Reading it inside the coroutine (or worse,
        // when it wakes) would stamp a stale edit with the new account's generation.
        val commitToken = localCommitTokenProvider.capture()
        pendingAutosaveToken = commitToken
        autosaveCounting = true
        autosaveJob = viewModelScope.launch {
            delay(1000)
            autosaveCounting = false
            // persistNote, not saveNote: saveNote launches its own write, and calling it from in
            // here would start a second one for the same edit.
            persistNoteReportingFailure(commitToken)
        }
    }

    /** The token captured with the edit the countdown in [autosaveJob] will save. */
    private var pendingAutosaveToken: LocalCommitToken? = null

    /** True only while the autosave countdown runs; false once its write has started. */
    private var autosaveCounting = false

    /**
     * Cancels an autosave that is still waiting out its 1 s delay, and only that.
     *
     * A write that has already started is left to finish. `autosaveJob` is the coroutine running
     * [persistNote] once the countdown elapses, so cancelling it there can interrupt Room after the
     * row was inserted but before the editor adopted the id Room issued; the next save then sees
     * `id == null` and inserts the note again. A caller that wants to save now launches its own
     * write, which waits behind the running one on `saveMutex` and persists the latest state.
     */
    private fun cancelAutosaveCountdown() {
        if (!autosaveCounting || autosaveJob?.isActive != true) return
        autosaveJob?.cancel()
        autosaveCounting = false
    }

    /**
     * Saves an edit that is still waiting out the 1 s autosave delay, now. Called when the editor
     * stops being visible: the process can be killed in the background at any time after that, and
     * the countdown would not have finished (NAT-03). Does nothing when no edit is waiting, and
     * starting the write is all it promises: whether it reaches disk before a kill is up to the
     * platform. The
     * token is the one captured when the edit was made, so a flush after an account switch is
     * still refused rather than written into the new account.
     */
    fun flushPendingAutosave() {
        val token = pendingAutosaveToken ?: return
        // Only a countdown is cut short. A write that has started (the countdown's own, or an
        // earlier flush) is left to finish: cancelling Room mid-insert could leave a committed row
        // whose id was never adopted, and the retry would insert the note a second time.
        if (!autosaveCounting || autosaveJob?.isActive != true) return
        cancelAutosaveCountdown()
        autosaveJob = viewModelScope.launch { persistNoteReportingFailure(token) }
    }

    fun saveNote() {
        val currentState = _state.value
        if (currentState.isNewEmptyDraft()
        ) return

        // Supersede any autosave still counting down; a write that has started is left to finish
        // and this save waits behind it on `saveMutex`.
        cancelAutosaveCountdown()
        // Captured synchronously on the user's own action, before the coroutine is launched: the
        // token has to describe the dataset this save originated in, and a queued write can start
        // after an account boundary has already moved on.
        val commitToken = localCommitTokenProvider.capture()
        viewModelScope.launch {
            persistNoteReportingFailure(commitToken)
        }
    }

    /**
     * Suspending variant that completes only after the note has been persisted.
     * Use in navigation callbacks where the caller must not proceed until the save finishes.
     */
    suspend fun saveNoteAndAwait() {
        val currentState = _state.value
        if (currentState.isNewEmptyDraft()
        ) return
        cancelAutosaveCountdown()
        // Captured before the suspending persistence call, on the caller's own action.
        val commitToken = localCommitTokenProvider.capture()
        persistNote(commitToken)
    }

    /**
     * Local save with an unambiguous outcome, for callers that must decide whether it is safe to
     * leave the editor. Cancellation is rethrown rather than reported as a failed write: a
     * cancelled coroutine has not established that Room rejected anything.
     */
    suspend fun saveLocallyAndAwait(): LocalSaveResult {
        val currentState = _state.value
        if (currentState.isNewEmptyDraft()
        ) {
            return LocalSaveResult.Unchanged
        }
        cancelAutosaveCountdown()
        // Captured synchronously, before the first suspension. This is a fenced save now, so the
        // stale outcome below is reachable rather than theoretical.
        val commitToken = localCommitTokenProvider.capture()
        return try {
            when (val outcome = persistNote(commitToken)) {
                is PersistNoteOutcome.Saved -> {
                    _state.update { it.copy(isSaving = false, saveFailed = false, isSavedLocally = true) }
                    LocalSaveResult.Saved(outcome.noteId)
                }
                PersistNoteOutcome.NothingToSave -> {
                    _state.update { it.copy(isSaving = false) }
                    LocalSaveResult.Unchanged
                }
                PersistNoteOutcome.StaleGeneration -> {
                    // The account-owned dataset changed after this save began. The edit is refused
                    // rather than written into the new dataset's row, which is not a write failure:
                    // nothing was rejected, so saveFailed stays false.
                    _state.update { it.copy(isSaving = false) }
                    LocalSaveResult.AccountChanged
                }
            }
        } catch (cancellation: CancellationException) {
            _state.update { it.copy(isSaving = false) }
            throw cancellation
        } catch (error: Exception) {
            recordSaveFailure(error)
            LocalSaveResult.Failed(error)
        }
    }

    /**
     * Drops the edit the user chose not to keep, including any bytes staged for it that no saved
     * note references. Only reachable from an explicit discard.
     */
    suspend fun discardUnsavedChanges() {
        discardInProgress = true
        cancelAutosaveCountdown()
        // Wait for any write that had already started. Releasing staged bytes while a save could
        // still bind or reference them, or letting a queued save commit the discarded edit after
        // this returns, was the last unsafe gap in the NAT-03 cancellation fix. A write that
        // finishes during the wait is visible below, so bytes it referenced are not released.
        saveMutex.withLock {
            val staged = _state.value.attachments.filter { isPendingAttachment(it.storagePath) }
            if (staged.isNotEmpty()) {
                val savedNote = _state.value.id?.let { id -> runCatching { repository.getNoteById(id) }.getOrNull() }
                val stillReferenced = savedNote?.attachments.orEmpty().map { it.id }.toSet()
                val orphaned = staged.filterNot { it.id in stillReferenced }
                runCatching { attachmentSync?.releaseStagedAttachments(orphaned) }
            }
        }
        _state.update { it.copy(saveFailed = false) }
        _autosavePending.value = false
    }

    /**
     * How a reminder set right now would actually be delivered, for the confirmation the editor
     * shows. Queried at the moment of confirming rather than held in [EditorState]: the answer
     * depends on OS settings the user can change while this screen is open, and a stale copy
     * would confirm the wrong thing.
     */
    fun reminderDelivery(): ReminderDelivery = reminderManager.reminderDelivery()

    private companion object {
        const val TAG = "EditorViewModel"
        const val ADOPTED_NOTE_ID_KEY = "adoptedNoteId"
        const val TEXT_UNDO_BURST_MS = 1_000L
        const val TEXT_UNDO_LIMIT = 100
    }
}

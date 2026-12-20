package com.aus.notelikeus.ui.main

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.aus.notelikeus.data.backup.BackupBundleOperations
import com.aus.notelikeus.data.backup.NoopBackupBundleOperations
import com.aus.notelikeus.data.backup.NoteBackupExporter
import com.aus.notelikeus.data.backup.BackupExportResult
import com.aus.notelikeus.data.backup.BackupImportResult
import com.aus.notelikeus.data.backup.NoteBackupImporter
import com.aus.notelikeus.data.attachments.isR2AttachmentsEnabled
import com.aus.notelikeus.data.backup.BundleExportMode
import com.aus.notelikeus.data.backup.BundleExportOutcome
import com.aus.notelikeus.data.guest.GuestAdoptionManager
import com.aus.notelikeus.domain.diagnostics.DiagnosticsCollector
import com.aus.notelikeus.domain.diagnostics.formatDiagnosticsReport
import com.aus.notelikeus.domain.model.AppTheme
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.model.NoteSortOrder
import com.aus.notelikeus.domain.model.NoteViewMode
import com.aus.notelikeus.domain.platform.NetworkMonitor
import com.aus.notelikeus.domain.repository.LocalCommitTokenProvider
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.domain.repository.SettingsRepository
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.util.AppConfig
import com.aus.notelikeus.util.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.time.Duration.Companion.milliseconds
import com.aus.notelikeus.domain.model.AccentColor
import com.aus.notelikeus.domain.model.ThemeBase
import com.aus.notelikeus.domain.model.NoteQuery
import com.aus.notelikeus.domain.model.NoteScope
import com.aus.notelikeus.domain.query.NoteQueryMatcher
import com.aus.notelikeus.ui.theme.noteColorCounterpart
import com.aus.notelikeus.util.DateUtils
import kotlinx.coroutines.delay
import com.aus.notelikeus.domain.model.DateRange
import com.aus.notelikeus.domain.query.NoteQueryParser
import com.aus.notelikeus.ui.theme.noteColorForKeyword
import com.aus.notelikeus.domain.model.SmartView
import com.aus.notelikeus.domain.model.SavedFilter

private const val TAG = "MainViewModel"

/** Long enough that typing a word recomputes once, short enough to feel immediate. */
private const val SEARCH_DEBOUNCE_MS = 250L

/**
 * Coordinates the main screen's state. The three concerns that used to bloat this class each
 * live in their own file now: cloud account/sync in [CloudSyncController], selection actions and
 * undo in [NoteActionsController], and list filtering in [NoteQueryMatcher]. The public API is
 * unchanged — the UI keeps calling the ViewModel.
 */
@Suppress("LongParameterList") // DI composition seam; guest adoption manager is one optional collaborator
class MainViewModel(
    private val repository: NoteRepository,
    /**
     * The dataset generation a user action belongs to, captured at the tap, so a note action cannot
     * commit into the dataset that replaced the one the user was looking at — see R15 in
     * docs/AUDIT_DEEPSEEK_2026-09-20.md.
     */
    private val localCommitTokenProvider: LocalCommitTokenProvider,
    private val settingsRepository: SettingsRepository,
    backupExporter: NoteBackupExporter,
    backupImporter: NoteBackupImporter,
    syncManager: SyncManager,
    private val defaultDispatcher: CoroutineDispatcher,
    private val diagnostics: DiagnosticsCollector? = null,
    private val bundleOperations: BackupBundleOperations = NoopBackupBundleOperations,
    /** Drives the reconnect pull; null where the platform has none (see [CloudSyncController]). */
    networkMonitor: NetworkMonitor? = null,
    /** The Android guest-adoption question; null where the platform has no explicit adoption. */
    guestAdoption: GuestAdoptionManager? = null,
) : ViewModel() {

    private val _state = MutableStateFlow(MainState())
    val state: StateFlow<MainState> = _state.asStateFlow()

    private val backupExporter = backupExporter
    private val backupImporter = backupImporter

    private val cloudSync = CloudSyncController(
        _state,
        viewModelScope,
        syncManager,
        networkMonitor?.isOnline,
        guestAdoption,
    )
    private val noteActions = NoteActionsController(
        repository = repository,
        state = _state,
        scope = viewModelScope,
        localCommitTokenProvider = localCommitTokenProvider,
        hideNotes = { ids -> hideNotesTemporarily(ids) },
        revealNotes = { ids -> revealNotes(ids) },
        onListStructureChanged = {
            _state.update { it.copy(listRevision = it.listRevision + 1) }
        }
    )

    private var currentNotesJob: Job? = null
    private var searchDebounceJob: Job? = null

    /** Whether the current scope's notes have arrived at least once. See [observeScope]. */
    private var notesLoaded = false
    private val pendingHiddenIds = mutableSetOf<Long>()
    private var filterGeneration = 0

    /**
     * App lock state, here rather than in the composition so a rotation doesn't ask again
     * (UX27-15). Deliberately not saved state: a ViewModel does not outlive its process, so a
     * restored process starts locked and asks, as it must.
     */
    var appUnlocked by mutableStateOf(false)
    var appLockInitialized by mutableStateOf(false)

    init {
        observeScope(_state.value.query.scope)
        loadSettings()
        loadLabels()
        loadTotalNoteCount()
        loadSmartViewCounts()
        settingsRepository.savedFilters
            .onEach { filters -> _state.update { it.copy(savedFilters = filters) } }
            .launchIn(viewModelScope)
        loadDrawerCounts()
        loadRecentSearches()

        cloudSync.observe()
    }

    // ---- cloud account & sync (CloudSyncController) ----

    fun enterOfflineMode() = cloudSync.enterOfflineMode()

    fun requestSignIn() = cloudSync.requestSignIn()

    fun cancelSignInRequest() = cloudSync.cancelSignInRequest()

    fun requestEmailCode(email: String) = cloudSync.requestEmailCode(email)

    fun signInWithEmailCode(email: String, code: String) = cloudSync.signInWithEmailCode(email, code)

    fun resetEmailCode() = cloudSync.resetEmailCode()

    fun signInWithEmailPassword(email: String, password: String, createAccount: Boolean) =
        cloudSync.signInWithEmailPassword(email, password, createAccount)

    fun signOutFromCloud(deleteCloudData: Boolean = false, unsyncedConfirmed: Boolean = false) =
        cloudSync.signOutFromCloud(deleteCloudData, unsyncedConfirmed)

    fun keepUnsyncedAndStaySignedIn() = cloudSync.keepUnsyncedAndStaySignedIn()

    fun deleteAccount() = cloudSync.deleteAccount()
    fun requestIdentityCode() = cloudSync.requestIdentityCode()
    fun confirmIdentity(code: String) = cloudSync.confirmIdentity(code)
    fun cancelIdentityCheck() = cloudSync.cancelIdentityCheck()

    fun syncNotesToCloud() = cloudSync.syncNotesToCloud()

    fun downloadNotesFromCloud() = cloudSync.downloadNotesFromCloud()

    fun allowUploadAfterCloudWipe() = cloudSync.allowUploadAfterCloudWipe()

    fun autoSyncOnForeground() = cloudSync.autoSyncOnForeground()

    fun refreshFromCloud() = cloudSync.refreshFromCloud()

    fun clearPendingCloudSyncEvent() = cloudSync.clearPendingCloudSyncEvent()

    // ---- guest notes at sign-in ----

    fun importGuestNotes() = cloudSync.importGuestNotes()

    fun keepGuestNotesSeparate() = cloudSync.keepGuestNotesSeparate()

    fun dismissGuestAdoptionOffer() = cloudSync.dismissGuestAdoptionOffer()

    // ---- settings ----

    /** Dismisses the sign-in gate for good; the app runs on local storage only. */
    fun continueOffline() {
        viewModelScope.launch {
            settingsRepository.setChosenOffline(true)
        }
    }

    private fun loadSettings() {
        settingsRepository.hasChosenOffline
            .onEach { chosen ->
                _state.update { it.copy(hasChosenOffline = chosen) }
            }
            .launchIn(viewModelScope)

        settingsRepository.themePreference
            .onEach { preference ->
                _state.update { it.copy(themePreference = preference) }
            }
            .launchIn(viewModelScope)

        settingsRepository.isAppLockEnabled
            .catch { error ->
                // Fail closed: an unreadable setting must not be treated as "lock disabled".
                AppLog.warn(TAG, "App-lock setting unreadable; assuming enabled", error)
                emit(true)
            }
            .onEach { enabled ->
                // Gated on platform support so a persisted `true` (or the fail-closed `true`
                // above) can't put the UI behind a lock screen the platform cannot verify.
                val locked = enabled && AppConfig.supportsAppLock
                _state.update { it.copy(isAppLockEnabled = locked, areSettingsLoaded = true) }
            }
            .launchIn(viewModelScope)

        // A stored default lands on the query like any other change, so restoring a
        // preference and choosing one take the same path.
        settingsRepository.noteViewMode
            .onEach { mode -> updateQuery { it.copy(view = mode) } }
            .launchIn(viewModelScope)

        settingsRepository.noteSortOrder
            .onEach { order -> updateQuery { it.copy(sort = order) } }
            .launchIn(viewModelScope)

        settingsRepository.isCloudAutoSyncEnabled
            .onEach { enabled ->
                _state.update { it.copy(isCloudAutoSyncEnabled = enabled) }
            }
            .launchIn(viewModelScope)
    }

    fun setViewMode(mode: NoteViewMode) = updateQuery { it.copy(view = mode) }

    fun setSortOrder(order: NoteSortOrder) = updateQuery { it.copy(sort = order) }

    /** AMOLED is a black level for the dark schemes, independent of base theme and accent. */
    fun setAmoled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setTrueDarkMode(enabled)
        }
    }

    fun setThemeBase(base: ThemeBase) {
        viewModelScope.launch {
            settingsRepository.setThemeBase(base)
        }
    }

    fun setAccentColor(accent: AccentColor) {
        viewModelScope.launch {
            settingsRepository.setAccentColor(accent)
        }
    }

    fun setCloudAutoSyncEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setCloudAutoSyncEnabled(enabled)
        }
    }

    fun setAppLockEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setAppLockEnabled(enabled)
        }
    }

    // ---- search & recent searches ----

    private fun loadRecentSearches() {
        settingsRepository.recentSearches
            .onEach { searches ->
                _state.update { it.copy(recentSearches = searches) }
            }
            .launchIn(viewModelScope)
    }

    fun addRecentSearch(query: String) {
        viewModelScope.launch {
            settingsRepository.addRecentSearch(query)
        }
    }

    fun clearRecentSearches() {
        viewModelScope.launch {
            settingsRepository.clearRecentSearches()
        }
    }

    fun onSearchQueryChange(query: String) = onSearchInputChange(query)

    // ---- labels & counts ----

    private fun loadLabels() {
        repository.getLabels()
            .onEach { labels ->
                _state.update { it.copy(allLabels = labels) }
            }
            .launchIn(viewModelScope)
    }

    private fun loadDrawerCounts() {
        repository.getArchivedNotes()
            .map { it.size }
            .onEach { count ->
                _state.update { it.copy(archivedNoteCount = count) }
            }
            .launchIn(viewModelScope)

        repository.getTrashedNotes()
            .map { it.size }
            .onEach { count ->
                _state.update { it.copy(trashedNoteCount = count) }
            }
            .launchIn(viewModelScope)
    }

    /**
     * Keeps the drawer's smart-view counts current.
     *
     * A separate subscription rather than a fold into [recompute], because the counts describe
     * active notes and the recompute describes whatever scope is on screen. Sharing one pass would
     * mean the counts silently became counts of the trash the moment someone opened the trash.
     *
     * Follows the shape [loadDrawerCounts] already uses: collect the list, reduce it to numbers.
     * The reduction runs off the main thread because it is three matcher passes over every active
     * note, on every write.
     */
    private fun loadSmartViewCounts() {
        repository.getActiveNotes()
            .onEach { notes ->
                val now = DateUtils.currentTimeMillis()
                val counts = withContext(defaultDispatcher) {
                    SmartView.entries.associateWith { view ->
                        val query = view.applyTo(NoteQuery())
                        notes.count { NoteQueryMatcher.matches(it, query, now, emptyList()) }
                    }
                }
                _state.update { it.copy(smartViewCounts = counts) }
            }
            .launchIn(viewModelScope)
    }

    /**
     * Navigates to a smart view, replacing whatever was filtering rather than adding to it.
     *
     * Goes through [updateQuery] like every other filter change, so it debounces, persists and
     * recomputes on exactly the same path -- there is no second way to change the query.
     */
    fun applySmartView(view: SmartView) = updateQuery { view.applyTo(it) }

    /**
     * Restores a saved query, search box included.
     *
     * Goes through [applyInputs] rather than [updateQuery] because a query has two inputs and this
     * has to set both. [updateQuery] only writes the chip half, and the text half is re-derived
     * from the search box on every rebuild -- so restoring a filter that was saved with text in it
     * through that path would put the chips back and silently drop the words.
     */
    fun applySavedFilter(filter: SavedFilter) {
        val current = _state.value.query
        applyInputs(
            // Sort and view are how the user likes to look at lists, not part of which list this
            // is, so a shortcut restores the notes and leaves the preferences alone.
            base = filter.query.copy(sort = current.sort, view = current.view),
            searchInput = filter.query.text,
            textChanged = false
        )
    }

    /**
     * Saves what is on screen under [name].
     *
     * Stores the combined query, not the chip half: what the user is looking at is what they are
     * naming, and they have no reason to know that half of it came from the text box.
     */
    fun saveCurrentFilter(name: String) {
        val query = _state.value.query.narrowingOnly()
        viewModelScope.launch { settingsRepository.saveFilter(name, query) }
    }

    fun deleteSavedFilter(name: String) {
        viewModelScope.launch { settingsRepository.deleteSavedFilter(name) }
    }

    private fun loadTotalNoteCount() {
        repository.getActiveNoteCount()
            .onEach { count ->
                _state.update { it.copy(totalNoteCount = count) }
            }
            .launchIn(viewModelScope)
    }

    // ---- list filtering ----

    /**
     * The one way the query changes, and therefore the one thing that triggers a recompute.
     *
     * There used to be six: three `_state.map { }.distinctUntilChanged()` subscriptions plus three
     * direct calls, each able to fire the recompute independently. Adding a filter dimension meant
     * adding a seventh, and two of them firing for one user action meant recomputing twice.
     *
     * Text is debounced; everything else is immediate. A colour tap should land on the frame it
     * happens, and a keystroke should not recompute five times while a word is being typed.
     */
    fun updateQuery(transform: (NoteQuery) -> NoteQuery) {
        val previous = _state.value.baseQuery
        val next = transform(previous)
        if (next == previous) return
        persistQuerySettings(previous, next)
        applyInputs(base = next, searchInput = _state.value.searchInput, textChanged = false)
    }

    /**
     * Records what the user typed, then re-derives the query from it.
     *
     * The box holds operators as well as free text, so this is where `label:work` stops being
     * characters and becomes a filter.
     */
    fun onSearchInputChange(raw: String) {
        if (raw == _state.value.searchInput) return
        applyInputs(base = _state.value.baseQuery, searchInput = raw, textChanged = true)
    }

    /**
     * Recombines the two inputs into the query that runs, in a single state emission.
     *
     * One emission per user action on purpose: writing the raw text and then the derived query
     * separately would publish an intermediate state where the box and the results disagree, and
     * would recompose the list twice for one keystroke.
     *
     * Both inputs are re-read every time rather than accumulated, so deleting `label:work` from
     * the text removes exactly that filter and leaves the chips alone. A merge-in-place could not
     * do that: it would have no way to tell which of the current filters came from text that is
     * no longer there.
     */
    private fun applyInputs(base: NoteQuery, searchInput: String, textChanged: Boolean) {
        val state = _state.value
        val parsed = NoteQueryParser.parse(
            searchInput,
            ::startOfDayOffset,
            { year, month, day -> DateUtils.startOfDay(year, month, day) }
        )

        val operatorLabels = parsed.labelNames.mapNotNull { name ->
            state.allLabels.firstOrNull { it.name.equals(name, ignoreCase = true) }?.id
        }
        // Colours resolve on the active palette and expand to their counterpart, so `color:green`
        // finds a note coloured green under either theme.
        val operatorColors = parsed.colorNames
            .mapNotNull { noteColorForKeyword(it, isDarkPalette()) }
            .flatMap { argb -> listOfNotNull(argb, noteColorCounterpart(argb)?.takeIf { it != argb }) }

        val next = base.copy(
            text = parsed.text,
            labels = base.labels + operatorLabels,
            colors = base.colors + operatorColors,
            flags = base.flags + parsed.flags,
            scope = parsed.scope ?: base.scope,
            dateField = parsed.dateField ?: base.dateField,
            dateRange = dateRangeOf(parsed.after, parsed.before) ?: base.dateRange
        )

        val scopeChanged = next.scope != state.query.scope
        _state.update {
            it.copy(
                searchInput = searchInput,
                baseQuery = base,
                query = next,
                unknownOperators = parsed.unknown
            )
        }
        when {
            scopeChanged -> observeScope(next.scope)
            textChanged -> scheduleTextRecompute()
            else -> recompute()
        }
    }

    private fun dateRangeOf(after: Long?, before: Long?): DateRange? = when {
        after == null && before == null -> null
        // An open end is a bound far enough out to be unreachable rather than a nullable field on
        // DateRange, which would double every comparison in the matcher.
        else -> DateRange(after ?: Long.MIN_VALUE, before ?: Long.MAX_VALUE)
    }

    /** Epoch millis at the start of the local day [offset] days from today. */
    private fun startOfDayOffset(offset: Int): Long =
        DateUtils.startOfDay(DateUtils.shiftLocalDays(DateUtils.currentTimeMillis(), offset))

    /**
     * Which half of the palette is on screen, for resolving `color:` keywords.
     *
     * Read from the resolved theme rather than from a composable, because the ViewModel has to
     * answer this without one.
     */
    private fun isDarkPalette(): Boolean =
        _state.value.themePreference.base != ThemeBase.LIGHT

    /** `sort` and `view` are durable preferences; nothing else in the query is. */
    private fun persistQuerySettings(previous: NoteQuery, next: NoteQuery) {
        if (next.sort != previous.sort) {
            viewModelScope.launch { settingsRepository.setNoteSortOrder(next.sort) }
        }
        if (next.view != previous.view) {
            viewModelScope.launch { settingsRepository.setNoteViewMode(next.view) }
        }
    }

    private fun scheduleTextRecompute() {
        searchDebounceJob?.cancel()
        searchDebounceJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            recompute()
        }
    }

    /**
     * Re-runs the query over the notes currently loaded for the scope.
     *
     * [filterGeneration] discards a result whose query has already been superseded, so a slow pass
     * cannot overwrite a newer one -- the recompute runs off the main thread, and typing produces
     * overlapping passes by design.
     */
    private fun recompute() {
        val generation = ++filterGeneration
        val snapshot = _state.value
        val hiddenIds = pendingHiddenIds.toSet()
        val now = DateUtils.currentTimeMillis()
        viewModelScope.launch {
            val result = withContext(defaultDispatcher) {
                val candidates = snapshot.notes.filter { it.id == null || it.id !in hiddenIds }
                NoteQueryMatcher.search(candidates, snapshot.query, now)
            }
            if (generation != filterGeneration) return@launch
            _state.update {
                it.copy(
                    filteredNotes = result.notes,
                    isFuzzyResult = result.isFuzzy,
                    // Loading ends when a query has run *over notes that arrived*, not when the
                    // DAO emits and not merely when some query finishes. Both weaker rules put
                    // "Notes you add appear here" on screen over a populated library: clearing on
                    // the emission left a window while the off-thread pass ran, and clearing on
                    // any completed pass was worse still, because restoring the stored sort and
                    // view at startup triggers passes of their own, which finish instantly against
                    // the empty list the DAO has not filled yet.
                    isLoading = it.isLoading && !notesLoaded
                )
            }
        }
    }

    /**
     * Subscribes to the notes for a scope.
     *
     * Scope decides which DAO Flow is collected, so it is the one query dimension that cannot be
     * applied in memory over an already-loaded list -- changing it means resubscribing.
     */
    private fun observeScope(scope: NoteScope) {
        currentNotesJob?.cancel()
        // A new scope is a new list nobody has seen yet, so it starts out unknown rather than
        // inheriting the previous scope's emptiness.
        notesLoaded = false
        _state.update { it.copy(selectedNotes = emptySet(), isLoading = true) }

        val notesFlow = when (scope) {
            NoteScope.ACTIVE, NoteScope.ALL -> repository.getActiveNotes()
            NoteScope.ARCHIVE -> repository.getArchivedNotes()
            NoteScope.TRASH -> repository.getTrashedNotes()
        }

        currentNotesJob = notesFlow
            .onEach { notes ->
                val emittedIds = notes.mapNotNull { it.id }.toSet()
                pendingHiddenIds.removeIf { it !in emittedIds }
                notesLoaded = true
                _state.update { it.copy(notes = notes) }
                recompute()
            }
            .launchIn(viewModelScope)
    }

    fun setFilter(filter: NoteFilter) = updateQuery { it.copy(scope = filter.toScope()) }

    private fun hideNotesTemporarily(noteIds: Collection<Long>) {
        pendingHiddenIds.addAll(noteIds)
        recompute()
    }

    private fun revealNotes(noteIds: Collection<Long>) {
        if (noteIds.isEmpty()) return
        pendingHiddenIds.removeAll(noteIds.toSet())
        _state.update { it.copy(listRevision = it.listRevision + 1) }
        recompute()
    }

    /**
     * Selects a colour, expanded to its counterpart in the other theme.
     *
     * A note stores whichever palette variant was on screen when it was coloured, so filtering on
     * one variant alone would hide the same colour saved under the other theme. The chosen value
     * is inserted first, so `MainState.selectedColor` reports what the user actually picked.
     */
    fun selectColorFilter(color: Int?) = updateQuery { query ->
        val colors = when (color) {
            null -> emptySet()
            else -> setOfNotNull(color, noteColorCounterpart(color)?.takeIf { it != color })
        }
        query.copy(colors = colors)
    }

    fun selectLabelFilter(labelId: Long?) = updateQuery { query ->
        query.copy(labels = setOfNotNull(labelId))
    }

    /**
     * Clears the chips *and* the search box.
     *
     * Leaving the text would re-apply its operators on the next rebuild, so "Clear filters" would
     * visibly do nothing for anyone filtering by typing.
     */
    fun clearFilters() =
        applyInputs(base = _state.value.baseQuery.cleared(), searchInput = "", textChanged = false)

    // ---- selection & note actions (NoteActionsController) ----

    fun stageEditorUndo(note: Note, type: UndoAction, message: String) =
        noteActions.stageEditorUndo(note, type, message)

    fun clearPendingUndoMessage() = noteActions.clearPendingUndoMessage()

    fun clearPendingActionFailure() = noteActions.clearPendingActionFailure()

    fun toggleNoteSelection(noteId: Long) = noteActions.toggleNoteSelection(noteId)

    fun archiveNote(note: Note) = noteActions.archiveNote(note)

    fun trashNote(note: Note) = noteActions.trashNote(note)

    /**
     * Opens the review for a conflicted copy (AU-08). The pairing is looked up across the whole
     * library, not the filtered list on screen, so a colour or label filter cannot hide the original.
     */
    fun openConflictReview(noteId: Long) {
        viewModelScope.launch {
            val library = repository.getActiveNotes().first() + repository.getArchivedNotes().first()
            val copy = library.firstOrNull { it.id == noteId } ?: return@launch
            _state.update {
                it.copy(conflictReview = ConflictReviewState(copy, ConflictReview.findOriginal(copy, library)))
            }
        }
    }

    fun closeConflictReview() = _state.update { it.copy(conflictReview = null) }

    fun resolveConflict(choice: ConflictChoice) {
        val review = _state.value.conflictReview ?: return
        closeConflictReview()
        noteActions.resolveConflict(review.copy, review.original, choice)
    }

    fun toggleSelectAll() = noteActions.toggleSelectAll()

    fun emptyTrash() = noteActions.emptyTrash()

    fun clearSelection() = noteActions.clearSelection()

    fun deleteSelectedNotes() = noteActions.deleteSelectedNotes()

    fun archiveSelectedNotes() = noteActions.archiveSelectedNotes()

    fun restoreSelectedNotes() = noteActions.restoreSelectedNotes()

    fun setSelectedNotesPinned(pin: Boolean) = noteActions.setSelectedNotesPinned(pin)

    fun undoLastAction() = noteActions.undoLastAction()

    // ---- manual reorder ----

    /** Returns whether the note moved: pinned and unpinned notes do not trade places. */
    fun previewMoveNote(fromIndex: Int, toIndex: Int): Boolean {
        val filtered = _state.value.filteredNotes
        if (fromIndex !in filtered.indices || toIndex !in filtered.indices) return false
        if (filtered[fromIndex].isPinned != filtered[toIndex].isPinned) return false

        val fromId = filtered[fromIndex].id ?: return false
        val toId = filtered[toIndex].id ?: return false

        val fullNotes = _state.value.notes.toMutableList()
        val fromFull = fullNotes.indexOfFirst { it.id == fromId }
        val toFull = fullNotes.indexOfFirst { it.id == toId }
        if (fromFull < 0 || toFull < 0) return false

        val item = fullNotes.removeAt(fromFull)
        fullNotes.add(toFull, item)
        // The drag's next step reads its indices from filteredNotes, so the same move is applied to
        // it here. No query pass is run: manual order sorts by the stored position, which the drag
        // only writes on the drop, so a pass would put the card back and the next step would move
        // another note. Reordering is allowed only in manual order with no filters, so this list is
        // the pass's answer anyway; bumping the generation discards any pass still in flight.
        val visible = filtered.toMutableList()
        visible.add(toIndex, visible.removeAt(fromIndex))
        filterGeneration++
        _state.update { it.copy(notes = fullNotes, filteredNotes = visible) }
        return true
    }

    fun commitNoteOrder() {
        // Captured on the drop that commits the order, before the coroutine is launched: the drag
        // was made in the dataset on screen, and the re-upload of every moved note belongs to it.
        val commitToken = localCommitTokenProvider.capture()
        viewModelScope.launch {
            val notes = _state.value.notes
            try {
                repository.updateNotePositions(notes, commitToken)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // The drag has already been applied to the in-memory list, so without this the
                // order looks saved until the next time the notes flow re-emits.
                AppLog.warn(TAG, "Saving the new note order failed", error)
                _state.update { it.copy(pendingActionFailure = NoteActionFailure.REORDER) }
            }
        }
    }

    // ---- backup & restore ----

    suspend fun exportBackup(): BackupExportResult {
        return try {
            val json = backupExporter.createJson()
            BackupExportResult.Success(json)
        } catch (e: Exception) {
            BackupExportResult.Error(e)
        }
    }

    /**
     * Whether the next bundle export is the offline one. Set by every entry point right before it opens
     * the platform file picker, and read by [exportBackupBundle] once a file is picked, so the pickers in
     * between need not know. Every entry point sets it, so a cancelled picker cannot leave an offline
     * request behind for the delete-account dialog's export to inherit.
     */
    private var nextExportDeviceOnly = false

    /** Asks for the next bundle export to be the complete one (the default) or the offline one. */
    fun requestBundleExport(deviceOnly: Boolean = false) {
        nextExportDeviceOnly = deviceOnly
    }

    /**
     * Streams the bundle into [sink] (the destination the user picked), and closes it.
     *
     * A complete backup unless the offline one was asked for: signed in, images that live only in
     * the cloud are downloaded into it; signed out every image is already on this device.
     */
    suspend fun exportBackupBundle(sink: okio.Sink): Result<BundleExportOutcome> {
        val deviceOnly = nextExportDeviceOnly.also { nextExportDeviceOnly = false }
        val mode = if (!deviceOnly && _state.value.cloudAccount.isSignedIn && isR2AttachmentsEnabled()) {
            BundleExportMode.Complete
        } else {
            BundleExportMode.Device
        }
        return runCatching { bundleOperations.exportBundle(sink, mode) }
    }

    fun bundleFileName(): String = bundleOperations.bundleFileName()

    fun looksLikeBackupBundle(fileName: String?, head: ByteArray): Boolean =
        bundleOperations.looksLikeBundle(fileName, head)

    /**
     * Opens the diagnostics dialog and collects the report in the background.
     *
     * The dialog opens first so the surface is never blocked on a store that may itself be the
     * problem, and the collection is wrapped: a diagnostics screen that throws is the least
     * useful possible outcome.
     */
    fun openDiagnostics() {
        _state.update { it.copy(isDiagnosticsOpen = true, diagnosticsReport = null) }
        viewModelScope.launch {
            val rendered = runCatching {
                val collector = diagnostics ?: return@runCatching null
                withContext(defaultDispatcher) { formatDiagnosticsReport(collector.collect()) }
            }.onFailure { error ->
                AppLog.warn(TAG, "Collecting diagnostics failed", error)
            }.getOrNull()
            _state.update { it.copy(diagnosticsReport = rendered ?: "") }
        }
    }

    fun closeDiagnostics() {
        _state.update { it.copy(isDiagnosticsOpen = false, diagnosticsReport = null) }
    }

    suspend fun importBackup(json: String): BackupImportResult {
        // The import's own origin: the file the user chose to bring into *this* library. Captured
        // once and threaded through every insert's upload, so an isolation that lands mid-import
        // supersedes the import instead of letting its remaining notes be queued as the replacement
        // dataset's work.
        val commitToken = localCommitTokenProvider.capture()
        val result = try {
            backupImporter.importFromJson(json, commitToken)
        } catch (e: Exception) {
            BackupImportResult.Error(e)
        }
        publishImportResult(result)
        return result
    }

    suspend fun importBackupBundle(archive: okio.Path): BackupImportResult {
        // Captured at the same origin as importBackup above, for the same reason.
        val commitToken = localCommitTokenProvider.capture()
        val result = try {
            bundleOperations.importBundle(archive, commitToken)
        } catch (e: Exception) {
            BackupImportResult.Error(e)
        }
        publishImportResult(result)
        return result
    }

    private fun publishImportResult(result: BackupImportResult) {
        _state.update {
            it.copy(
                pendingBackupTransferEvent = when (result) {
                    is BackupImportResult.Success ->
                        BackupTransferEvent.Imported(
                            notesImported = result.notesImported,
                            attachmentsImported = result.attachmentsImported,
                            attachmentsSkipped = result.attachmentsSkipped,
                        )
                    is BackupImportResult.InvalidFormat ->
                        BackupTransferEvent.ImportRejected(result.message)
                    // The session changed under the import. Nothing was kept and nothing was
                    // queued, so this is a rejection the user can act on — sign in again and import
                    // the same file — rather than the storage failure `ImportFailed` implies.
                    is BackupImportResult.Superseded ->
                        BackupTransferEvent.ImportRejected(
                            "Your account changed while the import was running, so nothing was " +
                                "imported. Sign in again and import the file once more."
                        )
                    else -> BackupTransferEvent.ImportFailed
                },
            )
        }
    }

    /**
     * Records how a backup transfer ended, for the UI to report.
     *
     * The platform layer owns the file itself — a Storage Access Framework document on Android, a
     * file chooser on desktop — so only it knows whether the bytes actually landed. Exporting is
     * reported from there for that reason; importing is reported by [importBackup], which is
     * where the outcome is known.
     */
    fun reportBackupTransfer(event: BackupTransferEvent) {
        _state.update {
            it.copy(
                pendingBackupTransferEvent = event,
                lastBundleExport = event as? BackupTransferEvent.BundleExported ?: it.lastBundleExport,
            )
        }
    }

    /** Forgets the last bundle export, so a reopened delete-account dialog never shows a stale one. */
    fun clearLastBundleExport() {
        if (_state.value.lastBundleExport != null) _state.update { it.copy(lastBundleExport = null) }
    }

    fun clearPendingBackupTransferEvent() {
        if (_state.value.pendingBackupTransferEvent != null) {
            _state.update { it.copy(pendingBackupTransferEvent = null) }
        }
    }
}

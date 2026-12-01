package com.aus.notelikeus.ui.main
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.util.PlatformBackHandler
import com.aus.notelikeus.ui.main.components.ConflictReviewDialog
import com.aus.notelikeus.ui.main.components.DiagnosticsDialog
import com.aus.notelikeus.ui.theme.Spacing
import com.aus.notelikeus.ui.theme.Size
import com.aus.notelikeus.ui.theme.Elevation
import com.aus.notelikeus.ui.main.components.FiltersSheet
import com.aus.notelikeus.domain.model.SmartView
import com.aus.notelikeus.domain.model.SavedFilter

    import androidx.compose.animation.core.animateDpAsState
    import androidx.compose.foundation.background
    import androidx.compose.foundation.focusable
    import androidx.compose.foundation.layout.*
    import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
    import androidx.compose.ui.focus.focusRequester
    import androidx.compose.material3.*
    import androidx.compose.material3.adaptive.layout.AnimatedPane
    import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
    import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole
    import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
    import androidx.compose.material3.windowsizeclass.WindowSizeClass
    import androidx.compose.material3.windowsizeclass.WindowWidthSizeClass
    import androidx.compose.runtime.*
    import androidx.compose.runtime.saveable.rememberSaveable
    import androidx.compose.ui.Alignment
    import androidx.compose.ui.Modifier
    import androidx.compose.ui.draw.alpha
    import androidx.compose.ui.graphics.Brush
    import androidx.compose.ui.graphics.Color
    import androidx.compose.ui.hapticfeedback.HapticFeedbackType
    import androidx.compose.ui.input.key.*
    import androidx.compose.ui.platform.LocalHapticFeedback
    import androidx.compose.ui.text.font.FontWeight
    import androidx.compose.ui.text.style.TextAlign
    import androidx.compose.ui.unit.dp
    import androidx.compose.ui.unit.sp
    import androidx.lifecycle.compose.collectAsStateWithLifecycle
    import com.aus.notelikeus.ui.editor.EditorScreen
    import com.aus.notelikeus.ui.editor.EditorViewModel
    import com.aus.notelikeus.ui.main.components.ProfileSheet
    import com.aus.notelikeus.ui.theme.BrandMarkIcon
    import com.aus.notelikeus.util.AppConfig
    import kotlinx.coroutines.launch
    import notelikeus.composeapp.generated.resources.Res
    import notelikeus.composeapp.generated.resources.*
    import org.jetbrains.compose.resources.getPluralString
    import org.jetbrains.compose.resources.getString
    import org.jetbrains.compose.resources.pluralStringResource
    import org.jetbrains.compose.resources.stringResource
    import com.aus.notelikeus.ui.components.ConfirmDialog
    import org.koin.compose.viewmodel.koinViewModel
    import org.koin.core.annotation.KoinExperimentalAPI

/**
 * Detail-pane key standing in for "compose a new note".
 *
 * The two-pane scaffold treats a null content key as "nothing selected", so a new note — which the
 * editor represents as a null id — cannot be passed through directly. Matches the -1L the Editor
 * nav route already uses for the same purpose.
 */
private const val NewNoteContentKey = -1L

/** The editor for the note the two-pane scaffold has selected, in the pane or the whole screen. */
@OptIn(KoinExperimentalAPI::class)
@Composable
private fun DetailPaneEditor(
    contentKey: Long?,
    onBack: () -> Unit,
    onStageUndo: (Note, UndoAction, String) -> Unit,
    isExpanded: Boolean,
) {
    // Unwrap the sentinel: the editor takes null to mean "compose a new note".
    val noteId = contentKey?.takeIf { it != NewNoteContentKey }
    key(contentKey) {
        val editorViewModel: EditorViewModel = koinViewModel()
        LaunchedEffect(noteId) {
            editorViewModel.setNoteId(noteId)
        }
        EditorScreen(
            viewModel = editorViewModel,
            onBack = onBack,
            onStageUndo = onStageUndo,
            isExpanded = isExpanded
        )
    }
}

@OptIn(androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi::class, KoinExperimentalAPI::class)
@Composable
fun MainScreen(
    viewModel: MainViewModel,
    onNoteClick: (Long?) -> Unit,
    onEditLabels: () -> Unit,
    windowSizeClass: WindowSizeClass,
    initialSidebarCollapsed: Boolean = false,
    onSidebarCollapsedChange: (Boolean) -> Unit = {},
    isAppLockEnabled: Boolean = false,
    onRequestAppUnlock: (onSuccess: () -> Unit) -> Unit = {},
    onAppLockEnabled: () -> Unit = {},
    onExportBackup: () -> Unit = {},
    onExportNotesOnly: () -> Unit = {},
    onImportBackup: () -> Unit = {},
    onSignIn: () -> Unit = {},
    pendingFocusSearch: Boolean = false,
    pendingOpenSettings: Boolean = false
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val gridState = rememberLazyStaggeredGridState()
    val listScrolled by remember {
        derivedStateOf {
            gridState.firstVisibleItemIndex > 0 || gridState.firstVisibleItemScrollOffset > 0
        }
    }
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    var showProfileSheet by rememberSaveable { mutableStateOf(false) }
    var showFiltersSheet by remember { mutableStateOf(false) }
    var showPermanentDeleteConfirm by remember { mutableStateOf(false) }
    // A card swiped while viewing Trash, waiting on the same confirmation as the selection.
    var swipedNoteToDelete by remember { mutableStateOf<Note?>(null) }
    var showEmptyTrashConfirm by remember { mutableStateOf(false) }
    var showCloudSignOutConfirm by remember { mutableStateOf(false) }
    var showDeleteAccountConfirm by remember { mutableStateOf(false) }
    var showCloudRestoreConfirm by remember { mutableStateOf(false) }
    var profileSignInError by remember { mutableStateOf<String?>(null) }
    val snackbarHostState = remember { SnackbarHostState() }
    val haptic = LocalHapticFeedback.current
    val undoLabel = stringResource(Res.string.action_undo)
    val searchFocusRequester = remember { androidx.compose.ui.focus.FocusRequester() }

    suspend fun showUndoSnackbar(message: String) {
        val result = snackbarHostState.showSnackbar(
            message = message,
            actionLabel = undoLabel,
            // Long, not Short: Undo is the only way back from a permanent delete or an emptied
            // trash, and four seconds is not enough to reach it by keyboard (WCAG 2.2.1).
            duration = SnackbarDuration.Long
        )
        if (result == SnackbarResult.ActionPerformed) {
            viewModel.undoLastAction()
        }
    }

    // Selection bar and Delete key alike: a move to Trash is undoable, so it happens at once with
    // Undo; only a permanent delete from Trash asks first (NL-11).
    fun deleteSelection() {
        when (selectionDeleteFor(state.currentFilter)) {
            SelectionDelete.CONFIRM_PERMANENT_DELETE -> showPermanentDeleteConfirm = true
            SelectionDelete.MOVE_TO_TRASH -> {
                val count = state.selectedNotes.size
                viewModel.deleteSelectedNotes()
                scope.launch {
                    showUndoSnackbar(
                        if (count == 1) {
                            getString(Res.string.note_trashed)
                        } else {
                            getString(Res.string.notes_trashed_count, count)
                        }
                    )
                }
            }
        }
    }

    LaunchedEffect(state.pendingUndoMessage) {
        state.pendingUndoMessage?.let { message ->
            showUndoSnackbar(message)
            viewModel.clearPendingUndoMessage()
        }
    }

    LaunchedEffect(state.pendingActionFailure) {
        val failure = state.pendingActionFailure ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(
            getString(
                when (failure) {
                    NoteActionFailure.UPDATE -> Res.string.note_update_failed
                    NoteActionFailure.DELETE -> Res.string.note_delete_failed
                    NoteActionFailure.UNDO -> Res.string.note_undo_failed
                    NoteActionFailure.REORDER -> Res.string.note_order_save_failed
                }
            )
        )
        viewModel.clearPendingActionFailure()
    }

    LaunchedEffect(state.pendingBackupTransferEvent) {
        val event = state.pendingBackupTransferEvent ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(
            when (event) {
                BackupTransferEvent.Exported -> getString(Res.string.export_success)
                // "Complete" only when every image is in the file (AUD-001).
                is BackupTransferEvent.BundleExported -> when {
                    !event.complete ->
                        getString(
                            Res.string.export_bundle_incomplete,
                            event.attachmentsIncluded,
                            event.attachmentsTotal,
                            event.attachmentsTotal - event.attachmentsIncluded,
                        )
                    else ->
                        getString(Res.string.export_bundle_complete, event.attachmentsTotal)
                }
                BackupTransferEvent.ExportFailed -> getString(Res.string.export_failed)
                is BackupTransferEvent.Imported ->
                    if (event.attachmentsImported > 0) {
                        getString(
                            Res.string.import_bundle_success,
                            event.notesImported,
                            event.attachmentsImported,
                        )
                    } else {
                        getString(Res.string.import_success, event.notesImported)
                    }
                BackupTransferEvent.ImportFailed -> getString(Res.string.import_failed)
                // The parser's own reason is more use than a generic failure: it says whether the
                // file was too large, too deeply nested, or from a newer build.
                is BackupTransferEvent.ImportRejected ->
                    event.message.ifBlank { getString(Res.string.import_failed) }
            }
        )
        viewModel.clearPendingBackupTransferEvent()
    }

    LaunchedEffect(state.pendingCloudSyncEvent) {
        when (val event = state.pendingCloudSyncEvent) {
            is CloudSyncEvent.Uploaded -> {
                snackbarHostState.showSnackbar(
                    getString(Res.string.cloud_sync_success, event.noteCount)
                )
            }
            is CloudSyncEvent.Downloaded -> {
                snackbarHostState.showSnackbar(
                    if (event.deletedNotesBack > 0) {
                        getPluralString(
                            Res.plurals.deleted_notes_came_back,
                            event.deletedNotesBack,
                            event.deletedNotesBack,
                        )
                    } else if (event.editsKeptFromDeleted > 0) {
                        getPluralString(
                            Res.plurals.edits_kept_from_deleted_notes,
                            event.editsKeptFromDeleted,
                            event.editsKeptFromDeleted,
                        )
                    } else {
                        getString(Res.string.cloud_download_success, event.noteCount)
                    }
                )
            }
            is CloudSyncEvent.Failure -> {
                val text = event.text()
                snackbarHostState.showSnackbar(
                    text.ifBlank { getString(Res.string.cloud_sync_failed) }
                )
                profileSignInError = text
            }
            CloudSyncEvent.SignedIn -> {
                snackbarHostState.showSnackbar(getString(Res.string.cloud_sign_in_success))
            }
            is CloudSyncEvent.SignedOut -> {
                snackbarHostState.showSnackbar(
                    getString(
                        if (event.cloudDataDeleted) {
                            Res.string.cloud_sign_out_deleted_success
                        } else {
                            Res.string.cloud_sign_out_success
                        }
                    )
                )
            }
            is CloudSyncEvent.AccountDeleted -> {
                showDeleteAccountConfirm = false
                showProfileSheet = false
                snackbarHostState.showSnackbar(
                    getString(
                        if (event.elsewhere) {
                            Res.string.account_deleted_elsewhere
                        } else {
                            Res.string.account_deleted_success
                        }
                    )
                )
            }
            CloudSyncEvent.SignInRequired -> {
                snackbarHostState.showSnackbar(getString(Res.string.cloud_sign_in_required))
            }
            null -> Unit
        }
        if (state.pendingCloudSyncEvent != null) {
            viewModel.clearPendingCloudSyncEvent()
        }
    }

    // A Medium-width desktop window is a resized app window, not a phone, so it still gets the
    // two-pane layout. On Android, Medium is a large phone or a folded foldable and must not.
    val isExpanded = windowSizeClass.widthSizeClass == WindowWidthSizeClass.Expanded ||
            (windowSizeClass.widthSizeClass == WindowWidthSizeClass.Medium && AppConfig.isDesktop)
    var sidebarManuallyCollapsed by remember(initialSidebarCollapsed) {
        mutableStateOf(initialSidebarCollapsed)
    }
    val effectiveSidebarCollapsed = sidebarManuallyCollapsed && isExpanded
    val navigator = rememberListDetailPaneScaffoldNavigator<Long?>()

    // Drawer navigation: every entry point performs its haptic and closes the modal drawer
    // (compact layouts only) before acting.
    val selectFilter: (NoteFilter) -> Unit = { filter ->
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        viewModel.setFilter(filter)
        scope.launch { if (!isExpanded) drawerState.close() }
    }
    val selectSmartView: (SmartView) -> Unit = { view ->
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        viewModel.applySmartView(view)
        scope.launch { if (!isExpanded) drawerState.close() }
    }
    val selectSavedFilter: (SavedFilter) -> Unit = { filter ->
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        viewModel.applySavedFilter(filter)
        scope.launch { if (!isExpanded) drawerState.close() }
    }
    val editLabels: () -> Unit = {
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        onEditLabels()
        scope.launch { if (!isExpanded) drawerState.close() }
    }
    val openSettings: () -> Unit = {
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        showProfileSheet = true
        scope.launch { if (!isExpanded) drawerState.close() }
    }
    val requestCloudSignOut: () -> Unit = {
        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
        showCloudSignOutConfirm = true
        scope.launch { if (!isExpanded) drawerState.close() }
    }

    val drawerContent = @Composable {
        ModalDrawerSheet(
            drawerContainerColor = MaterialTheme.colorScheme.surface,
            drawerTonalElevation = Elevation.none,
            modifier = if (isExpanded) Modifier.width(260.dp) else Modifier.widthIn(max = Size.gridMinCardWidth)
        ) {
            MainDrawerContent(
                state = state,
                collapsed = false,
                isExpanded = isExpanded,
                settingsSelected = showProfileSheet,
                onFilterSelect = selectFilter,
                onSmartViewSelect = selectSmartView,
                onSavedFilterSelect = selectSavedFilter,
                onEditLabels = editLabels,
                onOpenSettings = openSettings,
                onCloudSignOut = requestCloudSignOut,
                onSidebarCollapsedChange = { next ->
                    sidebarManuallyCollapsed = next
                    onSidebarCollapsedChange(next)
                }
            )
        }
    }

    // Shared notes-list scaffold. Desktop shows it full-width (notes open in their own
    // OS windows, so a detail pane would just sit there empty), while Android tablets
    // pair it with the editor detail pane.
    val mainScaffold: @Composable ((Long?) -> Unit) -> Unit = { handleNoteClick ->
        MainScaffold(
            state = state,
            viewModel = viewModel,
            onNoteClick = handleNoteClick,
            gridState = gridState,
            snackbarHostState = snackbarHostState,
                        onShowProfileSheet = { showProfileSheet = it },
            onShowFiltersSheet = { showFiltersSheet = it },
            onDeleteSelected = ::deleteSelection,
            onRequestPermanentDelete = { note -> swipedNoteToDelete = note },
            onShowEmptyTrashConfirm = { showEmptyTrashConfirm = it },
            onShowDrawer = { scope.launch { drawerState.open() } },
            listScrolled = listScrolled,
            haptic = haptic,
            scope = scope,
            showUndoSnackbar = { scope.launch { showUndoSnackbar(it) } },
            searchFocusRequester = searchFocusRequester,
            isExpanded = isExpanded
        )
    }

    val screenFocusRequester = remember { androidx.compose.ui.focus.FocusRequester() }
    val notesVisible = !showProfileSheet || AppConfig.isDesktop
    LaunchedEffect(notesVisible) {
        if (notesVisible) screenFocusRequester.requestFocus()
    }

    LaunchedEffect(notesVisible, pendingFocusSearch) {
        if (notesVisible && pendingFocusSearch) {
            searchFocusRequester.requestFocus()
        }
    }

    fun undoForBack(back: LibraryBack) = when (back) {
        LibraryBack.CLEAR_SELECTION -> viewModel.clearSelection()
        LibraryBack.CLEAR_SEARCH -> viewModel.onSearchQueryChange("")
    }

    LaunchedEffect(pendingOpenSettings) {
        if (pendingOpenSettings) {
            openSettings()
        }
    }

    // The system Back gesture does what Esc does: clear the selection, then the search, and only
    // then leave. Without it, Back with notes selected closed the app.
    val libraryBack = libraryBackFor(state.selectedNotes.size, state.searchQuery)
    PlatformBackHandler(enabled = notesVisible && libraryBack != null) {
        libraryBack?.let(::undoForBack)
    }

    if (notesVisible) Box(
        modifier = Modifier
            .fillMaxSize()
            .focusRequester(screenFocusRequester)
            .focusable()
            .onKeyEvent {
                if (it.isCtrlPressed && (it.key == Key.F || it.key == Key.K)) {
                    searchFocusRequester.requestFocus()
                    true
                } else if (it.isCtrlPressed && it.key == Key.N) {
                    onNoteClick(null)
                    true
                } else if (it.isCtrlPressed && it.key == Key.Comma) {
                    showProfileSheet = true
                    true
                } else if (it.key == Key.Delete && state.selectedNotes.isNotEmpty()) {
                    deleteSelection()
                    true
                } else if (it.key == Key.Escape) {
                    val back = libraryBackFor(state.selectedNotes.size, state.searchQuery)
                    if (back != null) undoForBack(back)
                    back != null
                } else false
            }
    ) {
        if (isExpanded) {
            val drawerWidth by animateDpAsState(
                targetValue = if (effectiveSidebarCollapsed) 64.dp else 260.dp,
                label = "drawerWidth"
            )
            PermanentNavigationDrawer(
                drawerContent = { 
                    PermanentDrawerSheet(
                        drawerContainerColor = MaterialTheme.colorScheme.surface,
                        drawerTonalElevation = Elevation.none,
                        modifier = Modifier.width(drawerWidth)
                    ) {
                        MainDrawerContent(
                            state = state,
                            collapsed = effectiveSidebarCollapsed,
                            isExpanded = isExpanded,
                            settingsSelected = showProfileSheet,
                            onFilterSelect = selectFilter,
                            onSmartViewSelect = selectSmartView,
                            onSavedFilterSelect = selectSavedFilter,
                            onEditLabels = editLabels,
                            onOpenSettings = openSettings,
                            onCloudSignOut = requestCloudSignOut,
                            onSidebarCollapsedChange = { next ->
                                sidebarManuallyCollapsed = next
                                onSidebarCollapsedChange(next)
                            }
                        )
                    }
                }
            ) {
                Surface(color = MaterialTheme.colorScheme.background) {
                    if (AppConfig.isDesktop) {
                        // Desktop opens each note in its own OS window, so a detail pane
                        // would just sit there empty. Give the notes list the full window,
                        // capped at the same content width the web app uses.
                        Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.TopCenter
                        ) {
                            Box(modifier = Modifier.fillMaxHeight().widthIn(max = 1408.dp)) {
                                mainScaffold { noteId -> onNoteClick(noteId) }
                            }
                        }
                    } else {
                        ListDetailPaneScaffold(
                            directive = navigator.scaffoldDirective,
                            value = navigator.scaffoldValue,
                            listPane = {
                                AnimatedPane {
                                    mainScaffold { noteId ->
                                        scope.launch {
                                            // A new note arrives as null, which is also the
                                            // scaffold's "nothing selected" key — passing it
                                            // straight through sent the detail pane to its empty
                                            // placeholder, so the + button appeared to do nothing.
                                            navigator.navigateTo(
                                                ListDetailPaneScaffoldRole.Detail,
                                                noteId ?: NewNoteContentKey
                                            )
                                        }
                                    }
                                }
                            },
                            detailPane = {
                            AnimatedPane {
                                val destination = navigator.currentDestination
                                if (destination != null && destination.contentKey != null) {
                                    Box(modifier = Modifier.fillMaxSize()) {
                                        DetailPaneEditor(
                                            contentKey = destination.contentKey,
                                            onBack = { scope.launch { navigator.navigateBack() } },
                                            onStageUndo = viewModel::stageEditorUndo,
                                            isExpanded = true
                                        )

                                        // Natural separation: subtle left-side inner shadow and gradient
                                        Box(
                                            modifier = Modifier
                                                .fillMaxHeight()
                                                .width(Size.iconLarge) // Wider for a smoother fade
                                                .align(Alignment.CenterStart)
                                                .background(
                                                    Brush.horizontalGradient(
                                                        colors = listOf(
                                                            Color.Black.copy(alpha = 0.05f),
                                                            Color.Transparent
                                                        )
                                                    )
                                                )
                                        )
                                    }
                                } else {
                                    Box(
                                        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            modifier = Modifier.padding(horizontal = 40.dp)
                                        ) {
                                            BrandMarkIcon(
                                                size = 80.dp,
                                                backgroundColor = MaterialTheme.colorScheme.onSurface,
                                                stripeColor = MaterialTheme.colorScheme.surface,
                                                ringColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                                                modifier = Modifier.alpha(0.08f)
                                            )
                                            Spacer(modifier = Modifier.height(Size.iconLarge))
                                            Text(
                                                text = stringResource(Res.string.select_note_to_view),
                                                style = MaterialTheme.typography.titleLarge.copy(
                                                    fontWeight = FontWeight.SemiBold,
                                                    letterSpacing = (-0.5).sp
                                                ),
                                                // Full-strength muted text: at 50% and 35% these read at 1.7-2.4:1.
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                textAlign = TextAlign.Center
                                            )
                                            Spacer(modifier = Modifier.height(Spacing.sm))
                                            Text(
                                                text = stringResource(Res.string.select_note_to_view_subtitle),
                                                style = MaterialTheme.typography.bodyLarge,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                textAlign = TextAlign.Center
                                            )
                                        }
                                    }
                                }
                            }
                            }
                        )
                    }
                }
            }
        } else if (navigator.currentDestination?.contentKey != null) {
            // A note left open in the two-pane layout when the window narrowed, as when a phone
            // rotates to portrait. Same ViewModel, so nothing has to be saved and reloaded to move
            // it, and an edit still waiting on autosave stays in the editor (U-24).
            DetailPaneEditor(
                contentKey = navigator.currentDestination?.contentKey,
                onBack = { scope.launch { navigator.navigateBack() } },
                onStageUndo = viewModel::stageEditorUndo,
                isExpanded = false
            )
        } else {
            ModalNavigationDrawer(
                drawerState = drawerState,
                drawerContent = drawerContent
            ) {
                MainScaffold(
                    state = state,
                    viewModel = viewModel,
                    onNoteClick = { noteId -> onNoteClick(noteId) },
                    gridState = gridState,
                    snackbarHostState = snackbarHostState,
                                        onShowProfileSheet = { showProfileSheet = it },
                    onShowFiltersSheet = { showFiltersSheet = it },
                    onDeleteSelected = ::deleteSelection,
                    onRequestPermanentDelete = { note -> swipedNoteToDelete = note },
                    onShowEmptyTrashConfirm = { showEmptyTrashConfirm = it },
                    onShowDrawer = { scope.launch { drawerState.open() } },
                    listScrolled = listScrolled,
                    haptic = haptic,
                    scope = scope,
                    showUndoSnackbar = { scope.launch { showUndoSnackbar(it) } },
                    searchFocusRequester = searchFocusRequester,
                    isExpanded = isExpanded
                )
            }
        }
    }

    if (showFiltersSheet) {
        FiltersSheet(
            query = state.query,
            // The notes loaded for the current scope: the sheet counts what tapping an option
            // would leave visible, and it can only count what this screen has actually loaded.
            notes = state.notes,
            allLabels = state.allLabels,
            onQueryChange = viewModel::updateQuery,
            onClearFilters = viewModel::clearFilters,
            savedFilters = state.savedFilters,
            onApplySavedFilter = { filter ->
                showFiltersSheet = false
                selectSavedFilter(filter)
            },
            onSaveFilter = viewModel::saveCurrentFilter,
            onDeleteSavedFilter = viewModel::deleteSavedFilter,
            onDismiss = { showFiltersSheet = false }
        )
    }

    if (showProfileSheet) {
        ProfileSheet(
            onDismiss = { showProfileSheet = false },
            noteCount = state.totalNoteCount,
            viewMode = state.viewMode,
            sortOrder = state.sortOrder,
            themePreference = state.themePreference,
            isAppLockEnabled = isAppLockEnabled,
            cloudSyncStatus = state.cloudSyncStatus,
            cloudSyncedNoteCount = state.cloudSyncedNoteCount,
            cloudAccount = state.cloudAccount,
            isCloudAutoSyncEnabled = state.isCloudAutoSyncEnabled,
            signInError = profileSignInError,
            onViewModeChange = { viewModel.setViewMode(it) },
            onSortOrderChange = { viewModel.setSortOrder(it) },
            onThemeBaseChange = { viewModel.setThemeBase(it) },
            onAccentChange = { viewModel.setAccentColor(it) },
            onAmoledChange = { viewModel.setAmoled(it) },
            onAppLockChange = { enabled ->
                if (enabled) {
                    onRequestAppUnlock {
                        viewModel.setAppLockEnabled(true)
                        onAppLockEnabled()
                    }
                } else {
                    viewModel.setAppLockEnabled(false)
                }
            },
            onExportClick = {
                showProfileSheet = false
                viewModel.requestBundleExport()
                onExportBackup()
            },
            onExportNotesOnlyClick = {
                showProfileSheet = false
                onExportNotesOnly()
            },
            onExportDeviceBackupClick = {
                showProfileSheet = false
                viewModel.requestBundleExport(deviceOnly = true)
                onExportBackup()
            },
            onImportClick = {
                showProfileSheet = false
                onImportBackup()
            },
            onCloudSyncClick = {
                viewModel.syncNotesToCloud()
            },
            onCloudRestoreClick = {
                showCloudRestoreConfirm = true
            },
            onSignInClick = {
                profileSignInError = null
                showProfileSheet = false
                onSignIn()
            },
            onSignOutClick = {
                showCloudSignOutConfirm = true
            },
            onDeleteAccountClick = {
                viewModel.clearLastBundleExport()
                showDeleteAccountConfirm = true
            },
            onCloudAutoSyncChange = { viewModel.setCloudAutoSyncEnabled(it) },
            onDiagnosticsClick = {
                showProfileSheet = false
                viewModel.openDiagnostics()
            }
        )
    }

    state.conflictReview?.let { review ->
        ConflictReviewDialog(
            review = review,
            onChoice = viewModel::resolveConflict,
            onDismiss = viewModel::closeConflictReview,
        )
    }

    if (state.isDiagnosticsOpen) {
        val diagnosticsCopiedMsg = stringResource(Res.string.diagnostics_copied)
        DiagnosticsDialog(
            // Blank means collection finished and produced nothing; null means still collecting.
            report = state.diagnosticsReport?.takeIf { it.isNotEmpty() },
            collectionFailed = state.diagnosticsReport?.isEmpty() == true,
            onCopied = {
                viewModel.closeDiagnostics()
                scope.launch { snackbarHostState.showSnackbar(diagnosticsCopiedMsg) }
            },
            onDismiss = { viewModel.closeDiagnostics() }
        )
    }

    if (showDeleteAccountConfirm) {
        DeleteAccountDialog(
            isDeleting = state.isDeletingAccount,
            lastExport = state.lastBundleExport,
            onExportBackup = {
                viewModel.requestBundleExport()
                onExportBackup()
            },
            onConfirm = { viewModel.deleteAccount() },
            onDismiss = { showDeleteAccountConfirm = false },
        )
    }

    // AUD-005: the server wants a recent sign-in before it deletes anything. The delete dialog's
    // confirmation already stands, so it steps aside for the code.
    val identityCheck = state.pendingIdentityCheck
    LaunchedEffect(identityCheck) {
        if (identityCheck == IdentityCheck.DeleteAccount) showDeleteAccountConfirm = false
    }
    val accountEmail = state.cloudAccount.email
    if (identityCheck != null && accountEmail != null) {
        ConfirmIdentityDialog(
            check = identityCheck,
            email = accountEmail,
            codeSent = state.identityCodeSent,
            isBusy = state.isConfirmingIdentity,
            onSendCode = { viewModel.requestIdentityCode() },
            onConfirm = { code -> viewModel.confirmIdentity(code) },
            onDismiss = { viewModel.cancelIdentityCheck() },
        )
    }

    // AUDIT-001 / NL-03: work the cloud does not have yet is kept on the device, sealed for this
    // account, if the user signs out anyway. Said before signing out, since it only syncs on their return.
    state.unsyncedBeforeSignOut?.let { unsynced ->
        val parts = buildList {
            if (unsynced.edits > 0) {
                add(pluralStringResource(Res.plurals.unsynced_edits, unsynced.edits, unsynced.edits))
            }
            if (unsynced.deletions > 0) {
                add(pluralStringResource(Res.plurals.unsynced_deletions, unsynced.deletions, unsynced.deletions))
            }
            if (unsynced.images > 0) {
                add(pluralStringResource(Res.plurals.unsynced_images, unsynced.images, unsynced.images))
            }
        }
        ConfirmDialog(
            title = stringResource(Res.string.cloud_sign_out_unsynced_title),
            message = stringResource(Res.string.cloud_sign_out_unsynced_message, parts.joinToString(", ")),
            confirmLabel = stringResource(Res.string.cloud_sign_out_unsynced_confirm),
            dismissLabel = stringResource(Res.string.cloud_sign_out_unsynced_stay),
            destructive = false,
            onConfirm = { viewModel.signOutFromCloud(unsyncedConfirmed = true) },
            onDismiss = { viewModel.keepUnsyncedAndStaySignedIn() },
        )
    }

    MainDialogs(
        showCloudSignOutConfirm = showCloudSignOutConfirm,
        showCloudRestoreConfirm = showCloudRestoreConfirm,
        showEmptyTrashConfirm = showEmptyTrashConfirm,
        showPermanentDeleteConfirm = showPermanentDeleteConfirm || swipedNoteToDelete != null,
        selectedCount = if (swipedNoteToDelete != null) 1 else state.selectedNotes.size,
        // What Empty trash deletes: the notes on screen (NoteActionsController.emptyTrash), which a
        // search in the trash narrows.
        trashCount = state.notes.size,
        onCloudSignOutConfirmDismiss = { showCloudSignOutConfirm = false },
        onCloudSignOut = { deleteCloudData ->
            showCloudSignOutConfirm = false
            showProfileSheet = false
            viewModel.signOutFromCloud(deleteCloudData = deleteCloudData)
        },
        onCloudRestoreConfirmDismiss = { showCloudRestoreConfirm = false },
        onConfirmCloudRestore = {
            showCloudRestoreConfirm = false
            showProfileSheet = false
            viewModel.downloadNotesFromCloud()
        },
        onUploadLocalNotesAfterWipe = {
            showCloudRestoreConfirm = false
            showProfileSheet = false
            viewModel.allowUploadAfterCloudWipe()
        },
        onEmptyTrashConfirmDismiss = { showEmptyTrashConfirm = false },
        onConfirmEmptyTrash = {
            val trashedCount = state.notes.size
            showEmptyTrashConfirm = false
            viewModel.emptyTrash()
            scope.launch {
                val message = if (trashedCount == 1) {
                    getString(Res.string.note_deleted)
                } else {
                    getString(Res.string.notes_deleted_count, trashedCount)
                }
                showUndoSnackbar(message)
            }
        },
        onPermanentDeleteConfirmDismiss = {
            showPermanentDeleteConfirm = false
            swipedNoteToDelete = null
        },
        onConfirmPermanentDelete = {
            val swiped = swipedNoteToDelete
            val count = if (swiped != null) 1 else state.selectedNotes.size
            showPermanentDeleteConfirm = false
            swipedNoteToDelete = null
            // In Trash, trashNote deletes for good and stages the same Undo.
            if (swiped != null) viewModel.trashNote(swiped) else viewModel.deleteSelectedNotes()
            scope.launch {
                showUndoSnackbar(
                    if (count == 1) {
                        getString(Res.string.note_deleted)
                    } else {
                        getString(Res.string.notes_deleted_count, count)
                    }
                )
            }
        }
    )
}

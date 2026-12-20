package com.aus.notelikeus.ui.editor

import androidx.compose.animation.*
import com.aus.notelikeus.util.PlatformPredictiveBackHandler
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.toArgb
import com.aus.notelikeus.domain.model.ChecklistItem
import com.aus.notelikeus.domain.model.Label
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.data.attachments.positionedAttachments
import com.aus.notelikeus.ui.main.UndoAction
import com.aus.notelikeus.util.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import com.aus.notelikeus.ui.editor.components.AttachmentImageStrip
import com.aus.notelikeus.ui.editor.components.ChecklistUI
import com.aus.notelikeus.ui.editor.components.EditorBottomBar
import com.aus.notelikeus.ui.editor.components.EditorBottomSheet
import com.aus.notelikeus.ui.editor.components.PositionedNoteBody
import com.aus.notelikeus.ui.editor.components.RichTextToolbar
import com.aus.notelikeus.ui.editor.rememberAttachmentImagePicker
import com.aus.notelikeus.ui.theme.getContentColorOver
import com.aus.notelikeus.ui.theme.isNoteColorDarkTheme
import com.aus.notelikeus.ui.theme.noteColorForTheme
import com.aus.notelikeus.ui.theme.noteColorsForTheme
import com.aus.notelikeus.domain.platform.ReminderDelivery
import com.aus.notelikeus.util.DateUtils
import com.aus.notelikeus.ui.theme.AppType
import com.aus.notelikeus.ui.theme.NoteEmphasis
import com.aus.notelikeus.ui.components.AppSnackbar
import com.aus.notelikeus.ui.theme.Spacing
import com.aus.notelikeus.ui.theme.Size
import com.aus.notelikeus.ui.components.ConfirmDialog
import com.aus.notelikeus.util.rememberPlatformShare
import com.aus.notelikeus.util.AppConfig
import androidx.compose.material3.ListItemDefaults
import com.aus.notelikeus.domain.reminder.ReminderTime
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import com.aus.notelikeus.ui.theme.appOutlinedTextFieldColors

private val EditorHorizontalPadding = Spacing.xl
private val EditorVerticalPadding = Spacing.xl
private val EditorBodyMinHeight = 280.dp

/** Readable measure for large screens; content centers inside the note-colored surface. */
private val EditorContentMaxWidth = Size.readingMeasure

/**
 * Below this much window height above the keyboard, the top bar and the status line give way to the
 * text. The editor's fixed parts (top bar, status line, tool row, padding and system bars) take
 * about 230dp before any line of the note; this leaves room for a few lines on top of that.
 */
internal val EditorChromeMinRoomAboveKeyboard = 340.dp

/**
 * Whether the editor drops its top bar and status line to keep the note visible (EDIT-A1).
 *
 * A phone in landscape is about 410dp tall and the keyboard takes about 260dp of it, which left the
 * body no height at all: the caret and the typed text were off screen. Back stays on the system
 * gesture and More stays on the tool row, and hiding the keyboard brings both bars back.
 */
internal fun collapseEditorChrome(keyboardUp: Boolean, roomAboveKeyboard: Dp): Boolean =
    keyboardUp && roomAboveKeyboard < EditorChromeMinRoomAboveKeyboard

@OptIn(
    ExperimentalMaterial3Api::class,
    ExperimentalSharedTransitionApi::class,
    ExperimentalLayoutApi::class
)
@Composable
fun EditorScreen(
    viewModel: EditorViewModel,
    onBack: () -> Unit,
    onStageUndo: (Note, UndoAction, String) -> Unit,
    isExpanded: Boolean = false,
    focusNewNoteBody: Boolean = true,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val autosavePending by viewModel.autosavePending.collectAsStateWithLifecycle()
    // Leaving the foreground with an edit still inside the autosave delay: save it before the OS can
    // kill us. ON_PAUSE, not ON_STOP: after Home the stop callback waits for the window transition
    // (about a second on the emulator), which is as long as the delay itself.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { viewModel.flushPendingAutosave() }
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val attachmentsEnabled = viewModel.isAttachmentsEnabled()
    val pickAttachment = rememberAttachmentImagePicker(attachmentsEnabled) { bytes, mimeType ->
        viewModel.addAttachment(bytes, mimeType)
    }
    val isDarkPalette = isNoteColorDarkTheme()
    val displayColorArgb = noteColorForTheme(state.color, isDarkPalette)
    val noteAccent = Color(displayColorArgb.toLong() and 0xffffffffL)
    val tintWholeEditor = AppConfig.isDesktop && displayColorArgb != 0
    val noteColor = if (tintWholeEditor) {
        noteAccent
    } else {
        MaterialTheme.colorScheme.surface
    }
    val contentColor = if (tintWholeEditor) {
        noteColor.getContentColorOver(
            surface = MaterialTheme.colorScheme.surface,
            fallback = MaterialTheme.colorScheme.onSurface,
        )
    } else {
        MaterialTheme.colorScheme.onSurface
    }
    val bodyTransformation = remember(contentColor) {
        if (AppConfig.isDesktop) VisualTransformation.None else MarkdownVisualTransformation(contentColor)
    }
    val positioned = remember(state.content, state.attachments, state.checklist.isEmpty()) {
        if (AppConfig.isDesktop || state.checklist.isNotEmpty()) emptyList()
        else positionedAttachments(state.content, state.attachments)
    }
    var readingMode by rememberSaveable { mutableStateOf<Boolean?>(null) }
    var revealImageId by remember { mutableStateOf<String?>(null) }
    val readingBody = !AppConfig.isDesktop && state.checklist.isEmpty() && (readingMode ?: positioned.isNotEmpty())
    val canPlaceAttachments = !AppConfig.isDesktop && !state.isTrashed && state.checklist.isEmpty()
    val visibleStrip = remember(state.attachments, positioned, readingBody) {
        if (!readingBody || positioned.isEmpty()) state.attachments else {
            val inlineIds = positioned.mapTo(mutableSetOf()) { it.second.id }
            state.attachments.filterNot { it.id in inlineIds }
        }
    }
    val density = LocalDensity.current
    val imeBottom = WindowInsets.ime.getBottom(density)
    val keyboardUp = !AppConfig.isDesktop && imeBottom > 0
    val compactBody = !AppConfig.isDesktop && (state.attachments.isNotEmpty() || keyboardUp)
    val windowHeightPx = LocalWindowInfo.current.containerSize.height
    val collapseChrome = collapseEditorChrome(
        keyboardUp = keyboardUp,
        roomAboveKeyboard = with(density) { (windowHeightPx - imeBottom).coerceAtLeast(0).toDp() },
    )
    // Saveable, so rotating the phone does not close a dialog the user is half way through:
    // the activity is recreated on a configuration change and plain remember starts over (U-23).
    var showBottomSheet by rememberSaveable { mutableStateOf(false) }
    var showReminderDialog by rememberSaveable { mutableStateOf(false) }
    var showLinkDialog by rememberSaveable { mutableStateOf(false) }
    val bodyFocusRequester = remember { FocusRequester() }
    val titleLabel = stringResource(Res.string.title_hint)
    val bodyLabel = stringResource(Res.string.note_hint)
    val selectionKeeper = remember { BlurSelectionKeeper() }
    val keyboardController = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val editorScroll = rememberScrollState()

    fun readNote(imageId: String? = null) {
        keyboardController?.hide()
        focusManager.clearFocus()
        revealImageId = imageId
        readingMode = true
        if (imageId == null) scope.launch { editorScroll.scrollTo(0) }
    }

    // Leaving the editor pops this destination, which clears the ViewModel and cancels the scope
    // saveNote() would have launched the write into. Await the local write first so navigating
    // away cannot discard the edit — and when that write fails, stay: the editor is holding the
    // only copy of what the user typed, and a log line is not somewhere they can get it back from.
    // Leaving is then their explicit choice, through the discard action on the failure snackbar.
    // One leave at a time: a second Back while the save runs, or while a discard is finishing, is
    // swallowed here, not passed on, or it popped the editor and then the library behind it
    // (UX27-21). `left` is the final gate: a save started before a discard can still land after the
    // discard was chosen, and the two must not both pop the editor.
    var leaving by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }
    var left by remember { mutableStateOf(false) }
    var backProgress by remember { mutableFloatStateOf(0f) }
    fun leaveOnce() {
        if (left) return
        left = true
        onBack()
    }
    fun saveThenLeave() {
        if (leaving || discarding) return
        leaving = true
        scope.launch {
            when (viewModel.saveLocallyAndAwait()) {
                is LocalSaveResult.Saved, LocalSaveResult.Unchanged -> leaveOnce()
                // The dataset this edit belonged to is no longer current, so there is nothing here
                // to keep: staying would hold the editor open on a note that belongs to an account
                // that is gone. The refusal is deliberate, not a write failure, so it is not
                // reported as one — and it is not a claim that the edit was persisted.
                LocalSaveResult.AccountChanged -> leaveOnce()
                is LocalSaveResult.Failed -> {
                    // The snackbar below offers retry or discard.
                    if (!discarding) leaving = false
                    backProgress = 0f
                }
            }
        }
    }
    // The predictive-back gesture shrinks the note as it is dragged, then saves and leaves only when
    // committed (UX27-24); letting go restores it.
    PlatformPredictiveBackHandler(onProgress = { backProgress = it }) { saveThenLeave() }

    val isNewTextNote = state.isNoteLoaded && state.id == null && state.checklist.isEmpty()
    LaunchedEffect(state.id, isNewTextNote, focusNewNoteBody, readingBody) {
        if (focusNewNoteBody && isNewTextNote && !readingBody) {
            // Wait a frame so the body FocusRequester is attached.
            kotlinx.coroutines.delay(48)
            bodyFocusRequester.requestFocus()
            keyboardController?.show()
        }
    }

    val requestNotificationPermission = rememberNotificationPermissionRequest()
    val openNotificationSettings = rememberNotificationSettingsOpener()
    val notificationSettingsLabel = stringResource(Res.string.action_notification_settings)

    val reminderSetMsg = stringResource(Res.string.reminder_set_confirmation)
    val reminderSetApproxMsg = stringResource(Res.string.reminder_set_confirmation_approximate)
    val reminderSetWhileRunningMsg = stringResource(Res.string.reminder_set_confirmation_while_running)
    val reminderPermissionDeniedMsg = stringResource(Res.string.reminder_permission_denied)
    val reminderMustBeFutureMsg = stringResource(Res.string.reminder_must_be_future)
    val checklistItemRemovedMsg = stringResource(Res.string.checklist_item_removed)
    val undoLabel = stringResource(Res.string.action_undo)
    val noteArchivedMsg = stringResource(Res.string.note_archived)
    val noteTrashedMsg = stringResource(Res.string.note_trashed)
    val noteSaveFailedMsg = stringResource(Res.string.note_save_failed_kept)
    val conflictCopySavedMsg = stringResource(Res.string.note_conflict_copy_saved)
    val noteTruncatedMsg = stringResource(Res.string.note_truncated_to_sync_limit)
    val noteDeleteFailedMsg = stringResource(Res.string.note_delete_failed)
    val reminderRemovedMsg = stringResource(Res.string.reminder_removed_confirmation)
    val noteCopiedMsg = stringResource(Res.string.note_copied_to_clipboard)
    val retryLabel = stringResource(Res.string.action_retry)
    val discardLabel = stringResource(Res.string.action_discard)
    val changesDiscardedMsg = stringResource(Res.string.note_changes_discarded)
    val attachmentStagingFailedMsg = stringResource(Res.string.attachment_staging_failed)
    val attachmentSyncPendingMsg = stringResource(Res.string.attachment_sync_pending)
    val platformShare = rememberPlatformShare()

    // Discarding runs in the screen's own scope, not the failure-prompt effect: a failure of the
    // write that was already in flight when the user chose to discard must not be able to cancel
    // the cleanup or the one navigation out of the editor.
    fun discardAndLeave() {
        if (discarding || left) return
        discarding = true
        leaving = true
        scope.launch {
            try {
                viewModel.discardUnsavedChanges()
                snackbarHostState.showSnackbar(changesDiscardedMsg)
            } catch (cancellation: CancellationException) {
                // The screen itself is going away; nothing left to navigate.
                throw cancellation
            } catch (error: Exception) {
                // The user chose to discard: cleanup is best-effort by contract, and the editor
                // must still close rather than hold a discard latch over unsaved changes.
                AppLog.warn("EditorScreen", "Discarding unsaved changes failed", error)
            }
            leaveOnce()
        }
    }

    // The reminder is only confirmed once the note carrying it is in the database. Confirming off
    // the state change alone announced reminders that a failed write meant did not exist.
    //
    // What the confirmation *says* is then a second question. Scheduling succeeds even when the
    // OS will never show the notification, so "Reminder set" was a promise the app had not
    // checked: on Android 13+ notifications are off until the user turns them on, and on
    // Android 12+ this app deliberately ships without SCHEDULE_EXACT_ALARM, so the alarm fires
    // within a window rather than on the minute. Both strings for saying so already existed.
    fun scheduleReminderIfAllowed(millis: Long) {
        showReminderDialog = false
        // Ask before saving, not after. The permission dialog decides what the confirmation is
        // allowed to claim, and a confirmation that appears while the system dialog is still on
        // screen has announced a delivery nobody has agreed to. On every platform without a
        // runtime permission this calls back immediately and the flow is unchanged.
        requestNotificationPermission { _ ->
            scope.launch {
                viewModel.setReminder(millis)
                when (viewModel.saveLocallyAndAwait()) {
                    // Re-read rather than trusting the grant result: the permission is only one of
                    // the two things that decide delivery, and being granted still leaves the
                    // reminder approximate on Android 12+.
                    is LocalSaveResult.Saved -> when (viewModel.reminderDelivery()) {
                        // Saved, but it will not ring. After a permanent denial Android never asks
                        // again, so the notice carries the way to the switch rather than only
                        // naming it (BL-05).
                        ReminderDelivery.Blocked -> {
                            val result = snackbarHostState.showSnackbar(
                                message = reminderPermissionDeniedMsg,
                                actionLabel = notificationSettingsLabel.takeIf { openNotificationSettings != null },
                                withDismissAction = true,
                                duration = SnackbarDuration.Long,
                            )
                            if (result == SnackbarResult.ActionPerformed) openNotificationSettings?.invoke()
                        }
                        ReminderDelivery.Approximate -> snackbarHostState.showSnackbar(reminderSetApproxMsg)
                        ReminderDelivery.Exact -> snackbarHostState.showSnackbar(reminderSetMsg)
                        ReminderDelivery.WhileRunning -> snackbarHostState.showSnackbar(reminderSetWhileRunningMsg)
                    }
                    LocalSaveResult.Unchanged -> Unit
                    // Refused at the account boundary: nothing was written into any dataset, so
                    // confirming the reminder here would announce one that is not set.
                    LocalSaveResult.AccountChanged -> Unit
                    is LocalSaveResult.Failed -> Unit // Reported by the save-failure snackbar below.
                }
            }
        }
    }

    fun confirmReminder(millis: Long) {
        if (millis <= DateUtils.currentTimeMillis()) {
            scope.launch {
                snackbarHostState.showSnackbar(reminderMustBeFutureMsg)
            }
            return
        }
        scheduleReminderIfAllowed(millis)
    }

    // Both versions are safe, so this is information rather than an alarm: said once, plainly.
    LaunchedEffect(state.conflictCopy) {
        if (state.conflictCopy) {
            snackbarHostState.showSnackbar(
                conflictCopySavedMsg,
                withDismissAction = true,
                duration = SnackbarDuration.Long,
            )
        }
    }

    // A failed local save leaves the editor holding the only copy, so the notice is indefinite and
    // carries the two ways out: try the write again, or deliberately throw the edit away.
    //
    // Keyed on the failure event, never on `saveFailed`: one prompt covers two steps (Retry, then
    // Discard) and clears `saveFailed` when the edit is thrown away. Keying on the flag cancelled
    // this effect at the next snackbar suspension, so the Discard prompt vanished before it could
    // be answered and the editor never closed (AND-S2). `saveFailed` stays true until the failure
    // is resolved (a write lands) or the edit is discarded, which also keeps the bottom bar's
    // retry in reach while the prompt is up.
    val saveFailureEvent = state.saveFailureEvent
    LaunchedEffect(saveFailureEvent) {
        if (saveFailureEvent == 0L || discarding || !state.saveFailed) return@LaunchedEffect
        coroutineScope {
            // The prompt's own actions never clear `saveFailed`, so seeing it go false while the
            // prompt is up means a write landed (for example the bottom bar's retry): close the
            // prompt rather than leave an indefinite snackbar over a saved note. Collect the
            // ViewModel's StateFlow directly rather than the composition's snapshot of it, so this
            // does not depend on the lifecycle-aware collector having caught up yet.
            val resolved = launch {
                viewModel.state.map { it.saveFailed }.distinctUntilChanged().first { !it }
                this@coroutineScope.cancel()
            }
            try {
                val action = snackbarHostState.showSnackbar(
                    message = noteSaveFailedMsg,
                    actionLabel = retryLabel,
                    withDismissAction = true,
                    duration = SnackbarDuration.Indefinite,
                )
                if (action == SnackbarResult.ActionPerformed) {
                    resolved.cancel()
                    saveThenLeave()
                    return@coroutineScope
                }
                val discard = snackbarHostState.showSnackbar(
                    message = noteSaveFailedMsg,
                    actionLabel = discardLabel,
                    withDismissAction = true,
                    duration = SnackbarDuration.Long,
                )
                if (discard == SnackbarResult.ActionPerformed) {
                    resolved.cancel()
                    discardAndLeave()
                }
            } finally {
                resolved.cancel()
            }
        }
    }

    LaunchedEffect(state.attachmentStagingFailed) {
        if (!state.attachmentStagingFailed) return@LaunchedEffect
        snackbarHostState.showSnackbar(attachmentStagingFailedMsg)
        viewModel.clearAttachmentStagingFailure()
    }

    // Distinct from a failed save: the note is stored, only the upload is outstanding.
    val attachmentWillSync = state.attachmentSyncPending && (AppConfig.isDesktop || !state.isGuest)
    LaunchedEffect(attachmentWillSync) {
        if (!attachmentWillSync) return@LaunchedEffect
        snackbarHostState.showSnackbar(attachmentSyncPendingMsg)
    }

    LaunchedEffect(state.truncatedToSyncLimit) {
        if (!state.truncatedToSyncLimit) return@LaunchedEffect
        snackbarHostState.showSnackbar(noteTruncatedMsg)
        viewModel.clearTruncationNotice()
    }

    val notePinnedMsg = stringResource(Res.string.note_pinned)
    val noteUnpinnedMsg = stringResource(Res.string.note_unpinned)

    Surface(
        modifier = Modifier.fillMaxSize().graphicsLayer {
            val scale = 1f - PREDICTIVE_BACK_SHRINK * backProgress
            scaleX = scale
            scaleY = scale
        },
        color = noteColor,
        contentColor = contentColor
    ) {
        Scaffold(
            // The activity draws edge to edge, so `adjustResize` no longer shrinks the window for the
            // keyboard: without `imePadding` the keyboard covered the save status, the More button and
            // the caret once a note grew past it, and the text never scrolled up. Insets padding
            // consumes what it applies, so the keyboard adds only the part above the navigation bar.
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .then(if (AppConfig.isDesktop) Modifier else Modifier.imePadding()),
            containerColor = Color.Transparent,
            contentColor = contentColor,
            snackbarHost = { AppSnackbar(hostState = snackbarHostState) },
            topBar = {
                if (!collapseChrome) CenterAlignedTopAppBar(
                    colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                        containerColor = Color.Transparent,
                        titleContentColor = contentColor,
                        navigationIconContentColor = contentColor,
                        actionIconContentColor = contentColor
                    ),
                    title = {},
                    navigationIcon = {
                        if (!isExpanded) {
                            IconButton(onClick = { saveThenLeave() }) {
                                Icon(
                                    Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = stringResource(Res.string.cd_back),
                                    modifier = Modifier.size(Size.iconLarge)
                                )
                            }
                        }
                    },
                    actions = {
                        val reminderState = stringResource(
                            if (state.reminderTimestamp != null) {
                                Res.string.cd_reminder_set
                            } else {
                                Res.string.state_no_reminder
                            }
                        )
                        IconButton(
                            onClick = { showReminderDialog = true },
                            modifier = Modifier.semantics { stateDescription = reminderState }
                        ) {
                            Icon(
                                if (state.reminderTimestamp != null) Icons.Filled.Notifications else Icons.Outlined.Notifications,
                                contentDescription = stringResource(Res.string.set_reminder),
                                modifier = Modifier.size(Size.iconLarge)
                            )
                        }
                        val pinState = stringResource(
                            if (state.isPinned) Res.string.pinned_short else Res.string.state_not_pinned
                        )
                        IconButton(modifier = Modifier.semantics { stateDescription = pinState }, onClick = {
                            val willPin = !state.isPinned
                            viewModel.togglePin()
                            // Confirm the pin only once it is in the database. Announcing it off
                            // the state flip alone reported a pin that a failed write undid.
                            scope.launch {
                                if (viewModel.saveLocallyAndAwait() is LocalSaveResult.Saved) {
                                    snackbarHostState.showSnackbar(
                                        if (willPin) notePinnedMsg else noteUnpinnedMsg
                                    )
                                }
                            }
                        }) {
                            Icon(
                                if (state.isPinned) Icons.Filled.PushPin else Icons.Outlined.PushPin,
                                contentDescription = stringResource(Res.string.cd_pin_note),
                                modifier = Modifier.size(Size.iconLarge)
                            )
                        }
                        IconButton(onClick = {
                            val snapshot = state.let {
                                Note(
                                    id = it.id,
                                    title = it.title,
                                    content = it.content,
                                    timestamp = it.timestamp,
                                    color = it.color,
                                    isPinned = it.isPinned,
                                    isArchived = it.isArchived,
                                    isTrashed = it.isTrashed,
                                    labels = it.labels,
                                    checklist = it.checklist
                                )
                            }
                            viewModel.toggleArchive(onArchived = { archivedNote ->
                                onStageUndo(archivedNote, UndoAction.ARCHIVE, noteArchivedMsg)
                                onBack()
                            })
                        }) {
                            // On an archived note the same button unarchives: say so.
                            Icon(
                                if (state.isArchived) Icons.Default.Unarchive else Icons.Default.Archive,
                                contentDescription = stringResource(
                                    if (state.isArchived) Res.string.cd_unarchive_note else Res.string.cd_archive_note
                                ),
                                modifier = Modifier.size(Size.iconLarge)
                            )
                        }
                    }
                )
            },
            bottomBar = {
                EditorBottomBar(
                    timestamp = state.timestamp,
                    reminderTimestamp = state.reminderTimestamp,
                    isSaving = state.isSaving || autosavePending,
                    saveFailed = state.saveFailed,
                    isSavedLocally = state.isSavedLocally,
                    cloudSyncStatus = state.cloudSyncStatus,
                    isGuest = state.isGuest,
                    attachmentSyncPending = state.attachmentSyncPending,
                    noteUploadPending = state.noteUploadPending,
                    isOnline = state.isOnline,
                    onRetrySave = { viewModel.saveNote() },
                    onMoreClick = { showBottomSheet = true },
                    contentColor = contentColor,
                    showStatus = !collapseChrome,
                    // Pinned in the bar (above the keyboard) rather than in the scrolling text, so
                    // formatting is in reach at the end of a long note, not only at its top.
                    // Hidden while reading, as the in-text toolbar was.
                    toolbar = if (state.checklist.isEmpty() && !readingBody) {
                        {
                            RichTextToolbar(
                                onBoldClick = { viewModel.applyBoldToSelection() },
                                onItalicClick = { viewModel.applyItalicToSelection() },
                                onListClick = { viewModel.applyBulletListToSelection() },
                                onChecklistClick = { viewModel.convertContentToChecklist() },
                                onLinkClick = { showLinkDialog = true },
                                onAddImageClick = if (attachmentsEnabled) pickAttachment else null,
                                contentColor = contentColor,
                                // A wash of the note's own content colour, so the toolbar reads as
                                // part of the note rather than a panel floating over it.
                                surfaceColor = contentColor.copy(alpha = NoteEmphasis.Wash),
                                returnFocusTo = bodyFocusRequester,
                                onUndoClick = { viewModel.undoText() },
                                onRedoClick = { viewModel.redoText() },
                                canUndo = state.canUndoText,
                                canRedo = state.canRedoText,
                            )
                        }
                    } else {
                        null
                    }
                )
            }
        ) { padding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    // A tap detector rather than clickable: the background tap only forwards focus to
                    // the body, so it should not be a semantic click target or a tab stop.
                    .then(if (!readingBody && state.checklist.isEmpty()) {
                        Modifier.pointerInput(Unit) {
                            detectTapGestures {
                                bodyFocusRequester.requestFocus()
                                keyboardController?.show()
                            }
                        }
                    } else Modifier)
            ) {
                Column(
                    // Order matters here, and it used to be wrong: `fillMaxSize()` ran before
                    // `widthIn`, so the width was already pinned to the parent by the time the cap
                    // applied and EditorContentMaxWidth never did anything. On a desktop note
                    // window the body ran the full width of the window instead of the intended
                    // reading column. Height still fills; only the width is capped and centred.
                    modifier = Modifier
                        .fillMaxHeight()
                        .widthIn(max = EditorContentMaxWidth)
                        .align(Alignment.TopCenter)
                        .verticalScroll(editorScroll)
                        .padding(
                            horizontal = EditorHorizontalPadding,
                            vertical = if (collapseChrome) Spacing.sm else EditorVerticalPadding
                        )
                ) {
                    BasicTextField(
                        value = state.title,
                        onValueChange = { viewModel.onTitleChange(it) },
                        modifier = Modifier.fillMaxWidth().semantics { contentDescription = titleLabel },
                        textStyle = AppType.editorTitle.copy(color = contentColor),
                        cursorBrush = SolidColor(contentColor),
                        decorationBox = { innerTextField ->
                            if (state.title.isEmpty()) {
                                Text(
                                    text = titleLabel,
                                    modifier = Modifier.semantics { hideFromAccessibility() },
                                    style = AppType.editorTitle,
                                    color = contentColor.copy(alpha = NoteEmphasis.Secondary)
                                )
                            }
                            innerTextField()
                        },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next)
                    )
                    Spacer(modifier = Modifier.height(Size.iconSmall))

                    // Divider between title and body, matching the web editor's hairline.
                    HorizontalDivider(
                        thickness = if (!AppConfig.isDesktop && displayColorArgb != 0) Spacing.xs else Spacing.hairline,
                        color = if (!AppConfig.isDesktop && displayColorArgb != 0) {
                            noteAccent
                        } else {
                            contentColor.copy(alpha = NoteEmphasis.Decorative)
                        }
                    )

                    if (state.labels.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(Spacing.md))
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
                            verticalArrangement = Arrangement.spacedBy(Spacing.sm)
                        ) {
                            state.labels.forEach { label ->
                                Text(
                                    text = label.name,
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        fontWeight = FontWeight.Medium,
                                        letterSpacing = 0.3.sp
                                    ),
                                    color = contentColor,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(contentColor.copy(alpha = NoteEmphasis.Decorative))
                                        .padding(horizontal = 10.dp, vertical = Spacing.xs)
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(Size.iconSmall))
                    if (AppConfig.isDesktop) AttachmentImageStrip(
                        attachments = state.attachments,
                        contentColor = contentColor,
                        loadPreviewBytes = { attachment -> viewModel.loadAttachmentPreview(attachment) },
                        onRemove = { viewModel.removeAttachment(it) },
                    )
                    val canToggleRead = !AppConfig.isDesktop && state.checklist.isEmpty() && state.content.isNotBlank()
                    if (canToggleRead && (state.attachments.isNotEmpty() || readingBody)) {
                        OutlinedButton(onClick = {
                            if (readingBody) {
                                readingMode = false
                                revealImageId = null
                                scope.launch { editorScroll.scrollTo(0) }
                            } else readNote()
                        }) {
                            val toggleRes = if (readingBody) {
                                Res.string.editor_edit_note
                            } else {
                                Res.string.editor_read_note
                            }
                            Text(stringResource(toggleRes))
                        }
                        Spacer(Modifier.height(Spacing.sm))
                    }
                    if (state.checklist.isNotEmpty()) {
                        ChecklistUI(
                            items = state.checklist,
                            onUpdate = { id, text, checked ->
                                viewModel.updateChecklistItem(id, text, checked)
                            },
                            onAdd = { viewModel.addChecklistItem() },
                            onRemove = { id ->
                                // Removing an item can be taken back (UX27-20).
                                val index = state.checklist.indexOfFirst { it.id == id }
                                val removed = state.checklist.getOrNull(index)
                                viewModel.removeChecklistItem(id)
                                if (removed != null && (removed.text.isNotBlank() || removed.isChecked)) {
                                    scope.launch {
                                        val result = snackbarHostState.showSnackbar(
                                            message = checklistItemRemovedMsg,
                                            actionLabel = undoLabel,
                                            duration = SnackbarDuration.Short,
                                        )
                                        if (result == SnackbarResult.ActionPerformed) {
                                            viewModel.restoreChecklistItem(removed, index)
                                        }
                                    }
                                }
                            },
                            contentColor = contentColor
                        )
                    } else if (readingBody) {
                        PositionedNoteBody(
                            body = state.content,
                            positioned = positioned,
                            contentColor = contentColor,
                            loadPreviewBytes = viewModel::loadAttachmentPreview,
                            onRemove = viewModel::removeAttachment,
                            onUnplace = if (canPlaceAttachments) {
                                { viewModel.setAttachmentPlacement(it.id, place = false) }
                            } else {
                                null
                            },
                            revealImageId = revealImageId,
                        )
                    } else {
                        BasicTextField(
                            value = state.contentValue,
                            onValueChange = {
                                if (selectionKeeper.accept(state.contentValue, it)) {
                                    viewModel.onContentValueChange(it)
                                }
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = if (compactBody) Spacing.xxl else EditorBodyMinHeight)
                                .semantics { contentDescription = bodyLabel }
                                .focusRequester(bodyFocusRequester)
                                .onFocusChanged { focus ->
                                    selectionKeeper.onFocusChanged(focus.isFocused, state.contentValue)
                                        ?.let(viewModel::onContentValueChange)
                                }
                                .formattingShortcuts(
                                    onBold = { viewModel.applyBoldToSelection() },
                                    onItalic = { viewModel.applyItalicToSelection() },
                                ),
                            textStyle = AppType.editorBody.copy(color = contentColor),
                            visualTransformation = bodyTransformation,
                            cursorBrush = SolidColor(contentColor),
                            decorationBox = { innerTextField ->
                                if (state.content.isEmpty()) {
                                    Text(
                                        text = bodyLabel,
                                        modifier = Modifier.semantics { hideFromAccessibility() },
                                        style = AppType.editorBody,
                                        color = contentColor.copy(alpha = NoteEmphasis.Secondary)
                                    )
                                }
                                innerTextField()
                            }
                        )
                    }
                    if (!AppConfig.isDesktop && visibleStrip.isNotEmpty()) {
                        val canPlace = canPlaceAttachments && !readingBody && state.content.isNotBlank()
                        AttachmentImageStrip(
                            attachments = visibleStrip,
                            contentColor = contentColor,
                            loadPreviewBytes = viewModel::loadAttachmentPreview,
                            onRemove = viewModel::removeAttachment,
                            modifier = Modifier.padding(top = Spacing.lg),
                            actionText = if (canPlace) {
                                stringResource(Res.string.attachment_place_after_cursor)
                            } else {
                                null
                            },
                            onAction = if (canPlace) {
                                { attachment ->
                                    if (viewModel.setAttachmentPlacement(attachment.id, place = true)) {
                                        readNote(attachment.id)
                                    }
                                }
                            } else {
                                null
                            },
                        )
                    }
                    // Breathing room under the last line; the Scaffold already keeps the bars clear of it.
                    Spacer(modifier = Modifier.height(Spacing.xxxl))
                }
            }
        }

        if (showBottomSheet) {
            EditorBottomSheet(
                selectedColor = state.color,
                onColorSelect = { viewModel.onColorChange(it) },
                allLabels = state.allLabels,
                selectedLabels = state.labels,
                onLabelToggle = { viewModel.toggleLabel(it) },
                onCreateLabel = { viewModel.createLabel(it) },
                onDeleteNote = {
                    scope.launch {
                        // Staging the undo and leaving on a failed write would report a delete
                        // that never happened, and offer to undo it.
                        val result = runCatching { viewModel.trashNoteForDelete() }
                            .getOrElse { error ->
                                if (error is CancellationException) throw error
                                AppLog.warn("EditorScreen", "Trashing the note failed", error)
                                snackbarHostState.showSnackbar(noteDeleteFailedMsg)
                                return@launch
                            }
                        when (result) {
                            is TrashNoteResult.Trashed -> {
                                onStageUndo(result.snapshot, UndoAction.TRASH, noteTrashedMsg)
                                onBack()
                            }
                            TrashNoteResult.NothingToTrash -> onBack()
                            // Refused at the account boundary: nothing was trashed, so staging an
                            // undo would offer to restore a note that was never removed. Stay put
                            // and let the account transition settle navigation.
                            TrashNoteResult.AccountChanged -> Unit
                        }
                    }
                },
                onShareNote = {
                    val sharedText = viewModel.formatForSharing()
                    if (sharedText.isNotBlank()) {
                        platformShare.shareText(state.title.takeIf { it.isNotBlank() }, sharedText)
                        if (AppConfig.isDesktop) {
                            scope.launch { snackbarHostState.showSnackbar(noteCopiedMsg) }
                        }
                    }
                },
                onDismiss = { showBottomSheet = false },
                isChecklist = state.checklist.isNotEmpty(),
                onConvertToChecklist = {
                    viewModel.convertContentToChecklist()
                    showBottomSheet = false
                },
                onConvertToText = {
                    viewModel.convertChecklistToContent()
                    showBottomSheet = false
                }
            )
        }

        if (showReminderDialog) {
            // Read when the dialog opens, so a permission changed in system settings since the
            // editor was composed is reflected the next time the picker is shown.
            val delivery = remember { viewModel.reminderDelivery() }
            ReminderDialog(
                initialTimestamp = state.reminderTimestamp ?: (DateUtils.currentTimeMillis() + 3600000),
                delivery = delivery,
                onConfirm = { confirmReminder(it) },
                onRemove = if (state.reminderTimestamp != null) {
                    {
                        showReminderDialog = false
                        // Confirmed once the removal is saved, as setting one is (UX27-23).
                        scope.launch {
                            viewModel.clearReminder()
                            // Unchanged: the save clearReminder started already wrote it.
                            when (viewModel.saveLocallyAndAwait()) {
                                is LocalSaveResult.Saved, LocalSaveResult.Unchanged ->
                                    snackbarHostState.showSnackbar(reminderRemovedMsg)
                                LocalSaveResult.AccountChanged -> Unit
                                is LocalSaveResult.Failed -> Unit // Reported by the save-failure snackbar.
                            }
                        }
                    }
                } else null,
                onDismiss = { showReminderDialog = false }
            )
        }

        if (showLinkDialog) {
            LinkDialog(
                onConfirm = { url ->
                    viewModel.applyLinkToSelection(url)
                    showLinkDialog = false
                },
                onDismiss = { showLinkDialog = false }
            )
        }
    }
}

/**
 * The time picker's colours from the app's own palette. Material styles the AM/PM selector with
 * the `tertiary` roles, which these themes do not define, so it fell back to Material's stock pink
 * (light) and maroon (dark), the only such colour in the app. It now matches the hour and minute
 * boxes beside it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun reminderTimePickerColors() = TimePickerDefaults.colors(
    periodSelectorSelectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
    periodSelectorSelectedContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReminderDialog(
    initialTimestamp: Long,
    onConfirm: (Long) -> Unit,
    onRemove: (() -> Unit)?,
    onDismiss: () -> Unit,
    delivery: ReminderDelivery = ReminderDelivery.Exact,
) {
    // The exact picker is a second step rather than a fourth row, so the quick choices stay one
    // tap and the calendar does not push them off a phone screen.
    var step by rememberSaveable { mutableStateOf(ReminderDialogStep.CHOICES) }
    val existingReminder = initialTimestamp.takeIf { onRemove != null }
    val start = remember(existingReminder) { ReminderTime.initialPickerState(existingReminder) }
    val datePickerState = rememberDatePickerState(initialSelectedDateMillis = start.dateUtcMillis)
    val timePickerState = rememberTimePickerState(
        initialHour = start.hour,
        initialMinute = start.minute,
        is24Hour = false,
    )

    if (step != ReminderDialogStep.CHOICES) {
        ExactReminderDialog(
            step = step,
            existingReminder = existingReminder,
            datePickerState = datePickerState,
            timePickerState = timePickerState,
            onStep = { step = it },
            onConfirm = { selectedDateUtcMillis ->
                // A date that does not exist cannot be produced by the picker, but resolving to
                // null must not silently do nothing either -- fall back to the step the user is
                // still on rather than closing on a value nobody chose.
                val resolved = ReminderTime.exactReminder(
                    selectedDateUtcMillis,
                    timePickerState.hour,
                    timePickerState.minute,
                    existingReminder,
                )
                if (resolved != null) onConfirm(resolved) else step = ReminderDialogStep.DATE
            },
            onDismiss = { step = ReminderDialogStep.CHOICES },
        )
        return
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(Res.string.set_reminder)) },
        text = {
            // Scrollable: a landscape phone leaves the dialog too little height for four rows, and
            // the last one, the only way to an exact time, was squeezed to nothing (U-22).
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                // initialTimestamp used to be computed by the caller and then ignored entirely,
                // so the dialog took the one fact it needed and threw it away. It is the real
                // reminder exactly when there is one to remove, which is when it is worth saying.
                if (onRemove != null) {
                    Text(
                        text = stringResource(
                            Res.string.reminder_currently_set,
                            DateUtils.formatDateTime(initialTimestamp) + ", " +
                                DateUtils.formatTime(initialTimestamp)
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(
                            alpha = NoteEmphasis.Secondary
                        ),
                        modifier = Modifier.padding(bottom = Spacing.sm)
                    )
                }
                // Said before a time is chosen. The snackbar after saving already reports delivery,
                // but by then the choice is made; a person deciding between "in 1 hour" and a
                // to-the-minute time needs to know first that it may be late or may not ring.
                reminderDeliveryNote(delivery)?.let { note ->
                    Text(
                        text = stringResource(note),
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (delivery == ReminderDelivery.Blocked) {
                            MaterialTheme.colorScheme.error
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        modifier = Modifier.padding(bottom = Spacing.sm),
                    )
                }
                ListItem(
                    headlineContent = { Text(stringResource(Res.string.reminder_in_one_hour)) },
                    // Transparent, or the rows render on colorScheme.surface inside a
                    // dialog painted surfaceContainerHigh -- a white slab dropped into a
                    // grey card.
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(role = Role.Button) { onConfirm(DateUtils.currentTimeMillis() + 3600000) }
                )
                ListItem(
                    headlineContent = { Text(stringResource(Res.string.reminder_tomorrow_morning)) },
                    // Transparent, or the rows render on colorScheme.surface inside a
                    // dialog painted surfaceContainerHigh -- a white slab dropped into a
                    // grey card.
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(role = Role.Button) { onConfirm(DateUtils.getTomorrowMorning()) }
                )
                ListItem(
                    headlineContent = { Text(stringResource(Res.string.reminder_next_week)) },
                    // Transparent, or the rows render on colorScheme.surface inside a
                    // dialog painted surfaceContainerHigh -- a white slab dropped into a
                    // grey card.
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(role = Role.Button) { onConfirm(DateUtils.getNextWeek()) }
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Spacing.xs))
                ListItem(
                    headlineContent = { Text(stringResource(Res.string.reminder_pick_exact)) },
                    leadingContent = { Icon(Icons.Filled.Event, contentDescription = null) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(role = Role.Button) {
                        step = ReminderDialogStep.DATE
                    }
                )
            }
        },
        // No confirm button. Choosing a preset *is* the confirmation -- the "OK" that used to sit
        // here called onDismiss, so it was a second Cancel wearing the label of the opposite
        // action, and tapping it after picking nothing looked like it had done something.
        confirmButton = {
            if (onRemove != null) {
                TextButton(onClick = onRemove) {
                    Text(
                        text = stringResource(Res.string.action_remove),
                        color = MaterialTheme.colorScheme.error
                    )
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(Res.string.action_cancel)) }
        }
    )
}

/**
 * What the reminder picker says about delivery before a time is chosen, or null when a reminder
 * rings on time and there is nothing to add.
 */
internal fun reminderDeliveryNote(delivery: ReminderDelivery): StringResource? = when (delivery) {
    ReminderDelivery.Exact -> null
    ReminderDelivery.Approximate -> Res.string.reminder_delivery_note_approximate
    ReminderDelivery.Blocked -> Res.string.reminder_delivery_note_blocked
    ReminderDelivery.WhileRunning -> Res.string.reminder_delivery_note_while_running
}

/** Which half of the exact picker is on screen. */
enum class ReminderDialogStep { CHOICES, DATE, TIME }

/** Below this window height neither the calendar nor the clock dial fits in its dialog. */
private val PICKER_MIN_WINDOW_HEIGHT = 560.dp

/**
 * The exact date and time step, as two dialogs rather than one scrolling sheet.
 *
 * Material's date and time pickers are both tall; stacking them in one dialog leaves neither
 * fully reachable on a phone in landscape, and a `TimePicker` inside a scrolling column fights
 * the dial's own drag gesture. Two steps keep each picker at its natural size, and keep every
 * control reachable by keyboard on the desktop build.
 *
 * The selection lives in the caller's `DatePickerState` / `TimePickerState`, so stepping back and
 * forward does not discard what has been chosen.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ExactReminderDialog(
    step: ReminderDialogStep,
    existingReminder: Long?,
    datePickerState: DatePickerState,
    timePickerState: TimePickerState,
    onStep: (ReminderDialogStep) -> Unit,
    onConfirm: (Long) -> Unit,
    onDismiss: () -> Unit,
) {
    val selectedDate = datePickerState.selectedDateMillis
    // The calendar and the clock dial each need about 560dp of height. A landscape phone has about
    // 400: the date dialog's buttons were drawn over the last week, and the dial switched to its
    // side-by-side layout inside a dialog too narrow for it (U-22). A short window gets Material's
    // text entry for both instead.
    val windowHeight = with(LocalDensity.current) {
        LocalWindowInfo.current.containerSize.height.toDp()
    }
    val shortWindow = windowHeight < PICKER_MIN_WINDOW_HEIGHT
    if (step == ReminderDialogStep.DATE) {
        // When the step opens and when the window changes, so the mode toggle still decides in
        // between, and rotating back to portrait brings the calendar back.
        LaunchedEffect(shortWindow) {
            datePickerState.displayMode = if (shortWindow) DisplayMode.Input else DisplayMode.Picker
        }
        // DatePickerDialog, not AlertDialog: the calendar needs about 360dp, and AlertDialog's
        // platform width less its 24dp padding is narrower than that on a 411dp phone, which
        // squeezed Friday and Saturday into slivers and cut off the 30th and 31st (U-21).
        DatePickerDialog(
            onDismissRequest = onDismiss,
            confirmButton = {
                TextButton(
                    // Material lets a date picker hold no selection at all; advancing from one
                    // would leave the time step with no day to attach itself to.
                    enabled = selectedDate != null,
                    onClick = { onStep(ReminderDialogStep.TIME) },
                ) { Text(stringResource(Res.string.reminder_pick_next)) }
            },
            dismissButton = {
                TextButton(onClick = onDismiss) { Text(stringResource(Res.string.action_cancel)) }
            },
        ) {
            DatePicker(
                state = datePickerState,
                title = {
                    Text(
                        stringResource(Res.string.reminder_pick_date),
                        modifier = Modifier.padding(start = 24.dp, end = 12.dp, top = 16.dp),
                    )
                },
                headline = null,
                showModeToggle = true,
            )
        }
        return
    }

    // Said inside the dialog, with OK disabled, as on the web (U-16). The editor's snackbar used to
    // carry this message, but it sits under the dialog's scrim, so OK looked like it did nothing
    // (U-20). The editor still refuses a past time on confirm, for a minute that passes while the
    // picker is open.
    val picked = selectedDate?.let {
        ReminderTime.exactReminder(it, timePickerState.hour, timePickerState.minute, existingReminder)
    }
    val isPast = picked != null && picked <= DateUtils.currentTimeMillis()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(Res.string.reminder_pick_time)) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (shortWindow) {
                    TimeInput(state = timePickerState, colors = reminderTimePickerColors())
                } else {
                    TimePicker(state = timePickerState, colors = reminderTimePickerColors())
                }
                if (isPast) {
                    Text(
                        text = stringResource(Res.string.reminder_must_be_future),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier
                            .padding(top = Spacing.sm)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = selectedDate != null && !isPast,
                onClick = { selectedDate?.let(onConfirm) },
            ) { Text(stringResource(Res.string.action_ok)) }
        },
        dismissButton = {
            TextButton(onClick = { onStep(ReminderDialogStep.DATE) }) {
                Text(stringResource(Res.string.reminder_pick_back))
            }
        },
    )
}

@Composable
fun LinkDialog(
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var url by rememberSaveable { mutableStateOf("") }
    ConfirmDialog(
        title = stringResource(Res.string.link_dialog_title),
        message = "",
        confirmLabel = stringResource(Res.string.action_ok),
        // A blank URL is not a link. OK used to be tappable anyway, so it closed the dialog and
        // threw the interaction away without saying anything -- and before wrapAsLink learned to
        // handle a collapsed selection, it did that with a real URL typed in too.
        confirmEnabled = url.isNotBlank(),
        onConfirm = { onConfirm(url) },
        onDismiss = onDismiss,
        extraContent = {
            OutlinedTextField(
                colors = appOutlinedTextFieldColors(),
                value = url,
                onValueChange = { url = it },
                placeholder = { Text(stringResource(Res.string.link_url_hint)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
        }
    )
}

/** How much the note shrinks at the end of a predictive-back drag, as Material's guidance shows. */
private const val PREDICTIVE_BACK_SHRINK = 0.1f

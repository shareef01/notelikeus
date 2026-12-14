package com.aus.notelikeus.ui.editor.components

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.*
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.aus.notelikeus.util.DateUtils
import com.aus.notelikeus.ui.theme.NoteEmphasis
import com.aus.notelikeus.ui.theme.Spacing

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import com.aus.notelikeus.ui.main.CloudSyncStatus
import com.aus.notelikeus.ui.main.components.scrollEdgeFades

/** The footer's status line. */
internal enum class EditorSaveStatus {
    SaveFailed, Saving, NotSaved, SavedLocally, SyncPending, Syncing, Offline, SyncFailed, Synced,
}

/**
 * The cloud half of the footer, for a note already saved on this device. Pure so the precedence
 * can be tested without composing.
 *
 * [noteUploadPending] is about this note and outranks [cloudSyncStatus], which is the last full
 * sync's result: an edit queued behind an offline upload used to read "Synced" because the sync
 * before it had succeeded.
 */
internal fun savedNoteSyncStatus(
    cloudSyncStatus: CloudSyncStatus,
    isGuest: Boolean,
    attachmentSyncPending: Boolean,
    noteUploadPending: Boolean,
    isOnline: Boolean,
): EditorSaveStatus = when {
    isGuest -> EditorSaveStatus.SavedLocally
    noteUploadPending -> when {
        !isOnline -> EditorSaveStatus.Offline
        cloudSyncStatus == CloudSyncStatus.Error -> EditorSaveStatus.SyncFailed
        else -> EditorSaveStatus.SyncPending
    }
    cloudSyncStatus == CloudSyncStatus.Unknown -> EditorSaveStatus.SavedLocally
    attachmentSyncPending -> EditorSaveStatus.SyncPending
    cloudSyncStatus == CloudSyncStatus.Syncing -> EditorSaveStatus.Syncing
    cloudSyncStatus == CloudSyncStatus.Offline -> EditorSaveStatus.Offline
    cloudSyncStatus == CloudSyncStatus.Error -> EditorSaveStatus.SyncFailed
    else -> EditorSaveStatus.Synced
}

/** Labels from DESIGN_SYSTEM §5.1, the vocabulary the web client's footer uses too. */
@Composable
private fun EditorSaveStatus.label(editedTime: String): String = when (this) {
    EditorSaveStatus.SaveFailed -> stringResource(Res.string.local_save_failed)
    EditorSaveStatus.Saving -> stringResource(Res.string.saving_locally)
    EditorSaveStatus.NotSaved -> stringResource(Res.string.not_saved_yet)
    EditorSaveStatus.SavedLocally -> stringResource(Res.string.saved_locally_edited, editedTime)
    EditorSaveStatus.SyncPending -> stringResource(Res.string.saved_locally_sync_pending)
    EditorSaveStatus.Syncing -> stringResource(Res.string.saved_locally_syncing)
    EditorSaveStatus.Offline -> stringResource(Res.string.saved_locally_offline)
    EditorSaveStatus.SyncFailed -> stringResource(Res.string.saved_locally_sync_failed)
    EditorSaveStatus.Synced -> stringResource(Res.string.saved_locally_synced, editedTime)
}

@Composable
fun EditorBottomBar(
    timestamp: Long,
    reminderTimestamp: Long? = null,
    isSaving: Boolean = false,
    saveFailed: Boolean = false,
    isSavedLocally: Boolean = false,
    cloudSyncStatus: CloudSyncStatus = CloudSyncStatus.Unknown,
    isGuest: Boolean = true,
    attachmentSyncPending: Boolean = false,
    noteUploadPending: Boolean = false,
    isOnline: Boolean = true,
    onRetrySave: (() -> Unit)? = null,
    onMoreClick: () -> Unit,
    contentColor: Color,
    modifier: Modifier = Modifier,
    /**
     * The formatting tools, when the note has them. They then share the bar's row with More, under a
     * slim status line, so they stay on screen (above the keyboard) however long the note grows,
     * instead of scrolling away with the text. On a narrow phone the row scrolls sideways rather than
     * clipping a tool.
     */
    toolbar: (@Composable () -> Unit)? = null,
    /**
     * False hides the status line above the pinned tools, for a window too short to give it a line
     * (a landscape phone with the keyboard up, EDIT-A1). A failed save still shows, with its retry:
     * the editor then holds the only copy of the note.
     */
    showStatus: Boolean = true,
) {
    val haptic = LocalHapticFeedback.current
    val editedTime = DateUtils.formatTime(timestamp)
    val statusText = when {
        saveFailed -> EditorSaveStatus.SaveFailed
        isSaving -> EditorSaveStatus.Saving
        // Every branch below claims the note is on disk, so the flag that says whether it
        // actually is has to be read before any of them. A new note sits here with nothing
        // saving and nothing failed, and reporting it as "Saved locally" was the editor
        // promising durability it did not have yet.
        !isSavedLocally -> EditorSaveStatus.NotSaved
        else -> savedNoteSyncStatus(
            cloudSyncStatus = cloudSyncStatus,
            isGuest = isGuest,
            attachmentSyncPending = attachmentSyncPending,
            noteUploadPending = noteUploadPending,
            isOnline = isOnline,
        )
    }.label(editedTime)
    val reminderLabel = reminderTimestamp?.let {
        stringResource(
            Res.string.reminder_at,
            DateUtils.formatDateTime(it),
            DateUtils.formatTime(it)
        )
    }
    val moreButton: @Composable () -> Unit = {
        IconButton(onClick = {
            haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
            onMoreClick()
        }) {
            Icon(
                Icons.Default.MoreVert,
                contentDescription = stringResource(Res.string.cd_more_options),
                tint = contentColor
            )
        }
    }

    if (toolbar != null) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .padding(top = Spacing.xs)
        ) {
            if (showStatus || saveFailed) SaveStatusLines(
                statusText = statusText,
                reminderLabel = reminderLabel,
                saveFailed = saveFailed,
                onRetrySave = onRetrySave,
                contentColor = contentColor,
                modifier = Modifier.fillMaxWidth().padding(horizontal = Spacing.lg),
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = Spacing.md, end = Spacing.xs, top = Spacing.xs, bottom = Spacing.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val toolsScroll = rememberScrollState()
                Box(
                    modifier = Modifier
                        .weight(1f)
                        // As the library's filter row: a cut-off tool fades at the edge with more
                        // behind it, so a narrow phone shows that the row scrolls.
                        .scrollEdgeFades(toolsScroll, Spacing.xl)
                        .horizontalScroll(toolsScroll)
                ) {
                    toolbar()
                }
                Spacer(Modifier.width(Spacing.xs))
                moreButton()
            }
        }
        return
    }

    BottomAppBar(
        modifier = modifier,
        containerColor = Color.Transparent,
        contentPadding = PaddingValues(start = Spacing.md, end = Spacing.xs, top = Spacing.xs, bottom = Spacing.xs),
        windowInsets = WindowInsets.navigationBars
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = Spacing.lg)
        ) {
            SaveStatusLines(
                statusText = statusText,
                reminderLabel = reminderLabel,
                saveFailed = saveFailed,
                onRetrySave = onRetrySave,
                contentColor = contentColor,
                modifier = Modifier.align(Alignment.Center),
            )
        }
        moreButton()
    }
}

/** Whether the note is safe (with Retry after a failed save) and its reminder, centred. */
@Composable
private fun SaveStatusLines(
    statusText: String,
    reminderLabel: String?,
    saveFailed: Boolean,
    onRetrySave: (() -> Unit)?,
    contentColor: Color,
    modifier: Modifier = Modifier,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
    ) {
        if (saveFailed && onRetrySave != null) {
            val retryLabel = stringResource(Res.string.action_retry)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
                modifier = Modifier.clickable(role = Role.Button, onClickLabel = retryLabel) { onRetrySave() }
            ) {
                Text(
                    text = "$statusText • ",
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.error,
                    textAlign = TextAlign.Center
                )
                Text(
                    text = stringResource(Res.string.tap_to_retry),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.error,
                    textAlign = TextAlign.Center
                )
            }
        } else {
            Text(
                text = statusText,
                modifier = if (saveFailed) {
                    Modifier.semantics { liveRegion = LiveRegionMode.Assertive }
                } else {
                    Modifier
                },
                style = MaterialTheme.typography.labelMedium,
                color = if (saveFailed) MaterialTheme.colorScheme.error else contentColor.copy(alpha = NoteEmphasis.Secondary),
                textAlign = TextAlign.Center
            )
        }
        if (reminderLabel != null) {
            Text(
                text = reminderLabel,
                style = MaterialTheme.typography.labelSmall,
                color = contentColor.copy(alpha = NoteEmphasis.Secondary),
                textAlign = TextAlign.Center
            )
        }
    }
}

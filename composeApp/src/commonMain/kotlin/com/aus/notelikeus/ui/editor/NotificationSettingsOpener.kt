package com.aus.notelikeus.ui.editor

import androidx.compose.runtime.Composable

/**
 * Opens the system page where this app's notifications are switched on, or returns null on a
 * platform that has no such page.
 *
 * After a permanent denial Android never shows the permission dialog again, so "turn on
 * notifications" is only actionable if the app takes the user to the switch.
 */
@Composable
expect fun rememberNotificationSettingsOpener(): (() -> Unit)?

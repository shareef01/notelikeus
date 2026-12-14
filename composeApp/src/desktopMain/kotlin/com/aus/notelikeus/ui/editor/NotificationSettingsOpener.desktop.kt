package com.aus.notelikeus.ui.editor

import androidx.compose.runtime.Composable

/** Desktop reminders have no permission or settings page in front of them (see the permission request). */
@Composable
actual fun rememberNotificationSettingsOpener(): (() -> Unit)? = null

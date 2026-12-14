package com.aus.notelikeus.ui.editor

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/** This app's notification settings page (API 26+, the app's minimum). */
internal fun appNotificationSettingsIntent(packageName: String): Intent =
    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)

/** The app's details page: the fallback where a vendor build lacks the notification page. */
internal fun appDetailsSettingsIntent(packageName: String): Intent =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))

internal fun openNotificationSettings(context: Context) {
    val packageName = context.packageName
    for (intent in listOf(appNotificationSettingsIntent(packageName), appDetailsSettingsIntent(packageName))) {
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
            return
        } catch (_: ActivityNotFoundException) {
            // Try the next, more general page.
        }
    }
}

@Composable
actual fun rememberNotificationSettingsOpener(): (() -> Unit)? {
    val context = LocalContext.current
    return remember(context) { { openNotificationSettings(context) } }
}

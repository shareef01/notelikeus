package com.aus.notelikeus.ui.editor

import android.content.Intent
import android.provider.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The snackbar's Settings action must land on this app's notification switch (BL-05). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class NotificationSettingsOpenerTest {

    @Test
    fun `the notification settings intent names this app`() {
        val intent = appNotificationSettingsIntent("com.aus.notelikeus")
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, intent.action)
        assertEquals("com.aus.notelikeus", intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
    }

    @Test
    fun `the fallback is the app details page for the same package`() {
        val intent = appDetailsSettingsIntent("com.aus.notelikeus")
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, intent.action)
        assertEquals("package:com.aus.notelikeus", intent.dataString)
    }

    @Test
    fun `opening from a non-activity context starts the notification page in a new task`() {
        val app = RuntimeEnvironment.getApplication()
        openNotificationSettings(app)
        val started = shadowOf(app).nextStartedActivity
        assertNotNull(started)
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, started.action)
        assertEquals(app.packageName, started.getStringExtra(Settings.EXTRA_APP_PACKAGE))
        assertTrue(started.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    }
}

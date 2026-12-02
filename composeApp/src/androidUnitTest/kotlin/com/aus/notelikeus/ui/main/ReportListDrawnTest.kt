package com.aus.notelikeus.ui.main

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.FullyDrawnReporter
import androidx.activity.FullyDrawnReporterOwner
import androidx.activity.compose.LocalFullyDrawnReporterOwner
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.time.Duration

/**
 * PERF-06: the activity is told the list is fully drawn when loading ends, and not before. A report
 * sent while the spinner is up would make time to full display meaningless.
 */
@RunWith(RobolectricTestRunner::class)
class ReportListDrawnTest {

    private fun frames() = repeat(5) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16)) }

    @Test
    fun reportsFullyDrawnOnlyOnceLoadingHasEnded() {
        // The activity's own reporter reports from a draw pass, which Robolectric never runs, so the
        // test supplies one that reports straight away.
        var reports = 0
        val owner = object : FullyDrawnReporterOwner {
            override val fullyDrawnReporter = FullyDrawnReporter({ it.run() }) { reports++ }
        }
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var loading by mutableStateOf(true)
        activity.setContent {
            CompositionLocalProvider(LocalFullyDrawnReporterOwner provides owner) {
                ReportListDrawnWhen { !loading }
            }
        }
        frames()

        assertFalse("reported while the spinner was showing", owner.fullyDrawnReporter.isFullyDrawnReported)

        loading = false
        Snapshot.sendApplyNotifications()
        frames()

        assertTrue("never reported after the list appeared", owner.fullyDrawnReporter.isFullyDrawnReported)
        assertEquals(1, reports)
    }
}

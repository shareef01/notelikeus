package com.aus.notelikeus.data.remote

import android.app.AlarmManager
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import com.aus.notelikeus.data.ReminderScheduler
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.data.guest.GuestAdoptionHarness
import com.aus.notelikeus.data.guest.GuestLiveOwner
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.repository.NoteRepository
import com.aus.notelikeus.ui.navigation.InternalNavigationToken
import com.aus.notelikeus.ui.navigation.extractEditorNoteId
import com.aus.notelikeus.ui.navigation.markInternalNavigation
import com.aus.notelikeus.ui.navigation.widgetMainActivityIntent
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import kotlin.time.Duration.Companion.seconds

/**
 * F8: a reminder alarm/notification belongs to the owner that armed it. After an A→B switch (or a
 * sign-out to guest), a stale departing-owner alert must neither notify nor open another owner's
 * note that reused the same id, while the current owner's own alarm/notification keeps working.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ReminderOwnershipF8Test {

    private lateinit var app: Application

    @Before
    fun setUp() {
        app = RuntimeEnvironment.getApplication()
        GuestAdoptionBlocking.install(null)
        LocalCommitGate.installDatasetAuthorityQuarantine(null)
        InternalNavigationToken.forgetInMemoryForTests()
        app.getSharedPreferences(InternalNavigationToken.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        InternalNavigationToken.init(app)
    }

    @After
    fun tearDown() {
        GuestAdoptionBlocking.install(null)
        LocalCommitGate.installDatasetAuthorityQuarantine(null)
    }

    private fun harness(uid: String? = null) = GuestAdoptionHarness(app, uid)

    @Test
    fun `current owner's reminder notification opens its note, stale one does not open another owner's same-id note`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 5L, title = "Alice note", timestamp = 2_000L)
                assertEquals("alice", GuestAdoptionBlocking.currentOwnerKey())

                val notificationManager = app.getSystemService(NotificationManager::class.java)
                shadowOf(notificationManager).setNotificationsEnabled(true)
                ReminderReceiver.showReminderNotification(app, 5L)
                val posted = shadowOf(notificationManager).allNotifications.last()
                val tapIntent = shadowOf(posted.contentIntent).savedIntent
                assertEquals("the current owner's reminder opens note 5", 5L, extractEditorNoteId(tapIntent))

                // B signs in on the same device; B's library can reuse note id 5.
                h.uid = "bob"
                h.coordinator.ensureReadyForSession("bob")
                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertEquals("bob", GuestAdoptionBlocking.currentOwnerKey())
                h.seedLiveNote(id = 5L, title = "Bob note", timestamp = 2_100L)

                assertNull(
                    "a notification posted while alice owned the library must not open bob's same-id note",
                    extractEditorNoteId(tapIntent),
                )
            }
        }

    @Test
    fun `alarm PendingIntent is owner-bound and cancelling a departing owner leaves the current owner's alarm`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val alarmManager = app.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                val scheduler = ReminderScheduler(app)
                val future = System.currentTimeMillis() + 60_000L

                scheduler.scheduleReminder(5L, future)
                val aliceAlarm = shadowOf(alarmManager).scheduledAlarms.single()
                val aliceIntent = shadowOf(aliceAlarm.operation).savedIntent
                assertEquals("alice", aliceIntent.getStringExtra(ReminderReceiver.EXTRA_OWNER_KEY))

                // Switch to bob and arm bob's same-id reminder: distinct identity, both alarms present.
                h.uid = "bob"
                h.coordinator.ensureReadyForSession("bob")
                assertEquals("bob", GuestAdoptionBlocking.currentOwnerKey())
                scheduler.scheduleReminder(5L, future + 1_000L)
                val both = shadowOf(alarmManager).scheduledAlarms
                assertEquals(2, both.size)
                val owners = both.map { shadowOf(it.operation).savedIntent.getStringExtra(ReminderReceiver.EXTRA_OWNER_KEY) }
                assertEquals(setOf("alice", "bob"), owners.toSet())
                assertNotEquals(
                    "owners must not share a PendingIntent identity",
                    both[0].operation,
                    both[1].operation,
                )

                // Departing-owner cleanup cancels alice's alarm only; bob's current alarm remains.
                scheduler.cancelReminder("alice", 5L)
                val afterAlice = shadowOf(alarmManager).scheduledAlarms
                assertEquals(1, afterAlice.size)
                assertEquals(
                    "bob",
                    shadowOf(afterAlice.single().operation).savedIntent
                        .getStringExtra(ReminderReceiver.EXTRA_OWNER_KEY),
                )

                // The current owner's own cancel still removes its alarm.
                scheduler.cancelReminder(5L)
                assertTrue(shadowOf(alarmManager).scheduledAlarms.isEmpty())
            }
        }

    @Test
    fun `owner binding refuses to arm an alarm while the live owner is unsettled`() = runTest {
        GuestAdoptionBlocking.install({ false }, { null })
        val alarmManager = app.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        ReminderScheduler(app).scheduleReminder(5L, System.currentTimeMillis() + 60_000L)
        assertNull(shadowOf(alarmManager).nextScheduledAlarm)
    }

    @Test
    fun `owner-bound delivery rejects mismatched and unbound alarms and accepts the live owner`() =
        runTest {
            val repository = mockk<NoteRepository>()
            coEvery { repository.getNoteById(5L) } returns Note(
                id = 5L,
                title = "Note",
                content = "",
                timestamp = 1L,
                color = 0,
                reminderTimestamp = 9_000L,
            )
            GuestAdoptionBlocking.install({ false }, { "bob" })
            try {
                assertFalse(
                    "departing alice's stale alarm must not speak for bob's note 5",
                    reminderStillApplies(repository, 5L, 10_000L, alarmOwnerKey = "alice"),
                )
                assertFalse(
                    "an unbound pre-upgrade alarm must not match the live owner's same-id note",
                    reminderStillApplies(repository, 5L, 10_000L, alarmOwnerKey = null),
                )
                assertTrue(
                    "the live owner's bound alarm still fires",
                    reminderStillApplies(repository, 5L, 10_000L, alarmOwnerKey = "bob"),
                )
            } finally {
                GuestAdoptionBlocking.install(null)
            }
        }

    @Test
    fun `owner-bound navigation opens a current-owner widget intent and rejects a stale or unbound one`() {
        GuestAdoptionBlocking.install({ false }, { "alice" })
        try {
            val widgetIntent = widgetMainActivityIntent(app, noteId = 5L)
            assertEquals("alice", widgetIntent.getStringExtra(com.aus.notelikeus.ui.navigation.EXTRA_OWNER_BINDING))
            assertNotNull(extractEditorNoteId(widgetIntent))

            GuestAdoptionBlocking.install({ false }, { "bob" })
            assertNull("stale widget from alice must not open bob's note 5", extractEditorNoteId(widgetIntent))
            assertNull(
                "an unbound pre-upgrade note intent must be rejected once owner binding is active",
                extractEditorNoteId(
                    android.content.Intent()
                        .markInternalNavigation()
                        .putExtra("noteId", 5L),
                ),
            )
            GuestAdoptionBlocking.install({ false }, { "alice" })
            assertNotNull(extractEditorNoteId(widgetIntent))
        } finally {
            GuestAdoptionBlocking.install(null)
        }
    }
}

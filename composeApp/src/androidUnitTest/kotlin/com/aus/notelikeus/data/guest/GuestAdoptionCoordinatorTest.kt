package com.aus.notelikeus.data.guest

import android.app.Application
import androidx.room.useWriterConnection
import com.aus.notelikeus.data.attachments.AttachmentSyncService
import com.aus.notelikeus.data.attachments.GUEST_STAGING_OWNER
import com.aus.notelikeus.data.mapper.toNote
import com.aus.notelikeus.data.remote.NoopAttachmentBlobTransport
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.domain.model.AttachmentPlacement
import com.aus.notelikeus.domain.repository.UnsyncedWork
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
@Suppress("LargeClass", "LongMethod") // contract matrix kept together against the real Room/production coordinator
class GuestAdoptionCoordinatorTest {
    private lateinit var app: Application

    @Before
    fun setUp() {
        app = RuntimeEnvironment.getApplication()
    }

    @After
    fun tearDown() {
        GuestAdoptionBlocking.install(null)
        LocalCommitGate.installDatasetAuthorityQuarantine(null)
    }

    private fun harness(
        uid: String? = null,
        unsynced: () -> UnsyncedWork = { UnsyncedWork(edits = 1) },
    ) = GuestAdoptionHarness(app, uid, unsynced)

    @Test
    fun `signing in parks guest rows and uploads nothing until the user chooses`() = runTest(timeout = 30.seconds) {
        harness().use { h ->
            h.coordinator.recoverOnStartup(null)
            h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L, reminderTimestamp = 9_000L)

            h.uid = "alice"
            assertTrue(h.coordinator.onSignedIn("alice").isSuccess)

            // Guest rows left the live tables before any account can sync or display them.
            assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
            val parked = h.db.guestLibraryDao.getParkedNotes()
            assertEquals(listOf("Guest note"), parked.map { it.row.title })
            assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
            assertEquals(GuestAdoptionState.KIND_ACCOUNT, h.store.state.liveOwnerKind)
            assertNull(h.store.state.intent)

            val offer = assertNotNull(h.coordinator.offer.value)
            assertEquals(1, offer.notes)
            assertEquals(0, offer.pictures)
            assertEquals("alice", offer.accountUid)
            assertFalse(h.coordinator.syncAllowed("alice"), "account sync must wait for the choice")
            assertTrue(h.syncCoordinator.uploads.isEmpty())
            assertTrue(h.syncCoordinator.currentDatasetSyncs.isEmpty())
            assertTrue(h.syncCoordinator.rotateCount >= 1)
            assertNull(h.syncState.lastMergedUserId())
            // The guest note's alarm was cancelled while it is parked.
            assertTrue(h.reminder.cancelled.contains(1L))
            assertTrue(h.reminder.cancelledNotifications.contains(1L))
        }
    }

    @Test
    fun `signing in with no guest notes opens the account with no offer and sync allowed`() = runTest(timeout = 30.seconds) {
        harness().use { h ->
            h.coordinator.recoverOnStartup(null)
            h.uid = "alice"
            assertTrue(h.coordinator.onSignedIn("alice").isSuccess)

            assertNull(h.coordinator.offer.value)
            assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
            assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
            assertTrue(h.coordinator.syncAllowed("alice"))
        }
    }

    @Test
    fun `import copies every field as new ids, clears parked rows, and queues uploads after commit`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                val bytes = byteArrayOf(1, 2, 3, 4, 5)
                val placement = AttachmentPlacement(bodySha256 = "sha-1", offset = 7, ordinal = 2)
                val guestAttachment = Attachment(
                    id = "att-1",
                    noteId = 1L,
                    storagePath = "pending:att-1",
                    mimeType = "image/png",
                    sizeBytes = bytes.size.toLong(),
                    placement = placement,
                )
                h.staging.putRaw("att-1", GUEST_STAGING_OWNER, 1L, bytes)
                h.seedLiveNote(
                    id = 1L,
                    title = "Pinned guest",
                    content = "It's **bold**",
                    timestamp = 2_001L,
                    color = 5,
                    isPinned = true,
                    position = 1,
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                    attachments = listOf(guestAttachment),
                    labelNames = listOf("Work", "Home"),
                    checklist = listOf(Triple("milk", true, 0), Triple("bread", false, 1)),
                )
                h.seedLiveNote(
                    id = 2L,
                    title = "Trashed guest",
                    timestamp = 2_002L,
                    color = 7,
                    isTrashed = true,
                    position = 2,
                    reminderTimestamp = GuestAdoptionHarness.NOW + 6_000L,
                    labelNames = listOf("Work"),
                )

                // Seed before startup recovery: this is a legacy populated guest library.
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertEquals(
                    setOf("Pinned guest", "Trashed guest"),
                    h.db.noteDao.getAllNotesForBackup().map { it.note.title }.toSet(),
                )

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(2, offer.notes)
                assertEquals(1, offer.pictures)
                assertFalse(h.coordinator.syncAllowed("alice"))

                // An existing account note with the same label in different case must not be overwritten.
                h.seedLiveNote(
                    id = 500L,
                    title = "Existing account",
                    timestamp = 500L,
                    position = 0,
                    labelNames = listOf("work"),
                )

                val result = h.coordinator.importGuestNotes().getOrThrow()
                assertEquals(2, result.notesImported)
                assertEquals(1, result.picturesImported)
                assertEquals(0, result.picturesSkipped)

                val all = h.db.noteDao.getAllNotesForBackup()
                assertEquals(3, all.size)
                val existing = all.single { it.note.title == "Existing account" }
                assertEquals(500L, existing.note.id)
                assertEquals(listOf("work"), existing.labels.map { it.name })

                val pinned = all.single { it.note.title == "Pinned guest" }
                val pinnedNote = pinned.toNote()
                val newPinnedId = assertNotNull(pinned.note.id)
                assertTrue(newPinnedId != 1L && newPinnedId != 2L && newPinnedId != 500L)
                assertTrue(pinnedNote.isPinned)
                assertFalse(pinnedNote.isArchived)
                assertFalse(pinnedNote.isTrashed)
                assertEquals(5, pinnedNote.color)
                assertEquals(1, pinnedNote.position)
                assertEquals(2_001L, pinnedNote.timestamp)
                assertEquals(GuestAdoptionHarness.NOW + 5_000L, pinnedNote.reminderTimestamp)
                assertEquals("It's **bold**", pinnedNote.content)
                assertEquals(setOf("work", "Home"), pinned.labels.map { it.name }.toSet())
                assertEquals(listOf("milk", "bread"), pinned.checklist.map { it.text })
                assertEquals(listOf(true, false), pinned.checklist.map { it.isChecked })
                val copiedAttachment = pinnedNote.attachments.single()
                assertEquals("att-1", copiedAttachment.id)
                assertEquals(newPinnedId, copiedAttachment.noteId)
                assertEquals("pending:att-1", copiedAttachment.storagePath)
                assertEquals("image/png", copiedAttachment.mimeType)
                assertEquals(bytes.size.toLong(), copiedAttachment.sizeBytes)
                assertEquals(placement, copiedAttachment.placement)

                val trashed = all.single { it.note.title == "Trashed guest" }
                val newTrashedId = assertNotNull(trashed.note.id)
                assertTrue(newTrashedId != 1L && newTrashedId != 2L)
                assertTrue(trashed.note.isTrashed)
                assertEquals(7, trashed.note.color)
                assertEquals(2, trashed.note.position)
                assertEquals(listOf("work"), trashed.labels.map { it.name })

                // Labels are mapped by trimmed/lowercase name, not duplicated.
                assertEquals(setOf("work", "Home"), h.db.labelDao.getAllLabelsOnce().map { it.name }.toSet())

                // Parked guest copies are gone; live ids are new.
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertTrue(h.db.guestLibraryDao.getParkedNotes().isEmpty())

                // Staged guest bytes moved to the account namespace, bound to the new note, guest copy released.
                assertTrue(h.staging.contains("att-1", "alice"))
                assertFalse(h.staging.contains("att-1", GUEST_STAGING_OWNER))
                assertEquals(newPinnedId, h.staging.metadataOf("att-1", "alice")?.noteId)
                assertTrue(h.staging.released.contains(GUEST_STAGING_OWNER to "att-1"))

                // Uploads were queued only after the durable copy, under a token of the current dataset.
                val (queuedIds, token) = h.scheduledImports.single()
                assertEquals(setOf(newPinnedId, newTrashedId), queuedIds.toSet())
                assertEquals("alice", token.initiatingUid)
                assertEquals(LocalCommitGate.currentGeneration(), token.generation)

                // Reminders: imported active reminder armed, guest alarms/notifications cancelled, trashed not armed.
                assertTrue(h.reminder.scheduled.contains(newPinnedId to GuestAdoptionHarness.NOW + 5_000L))
                assertFalse(h.reminder.scheduled.any { it.first == newTrashedId })
                assertTrue(h.reminder.cancelled.containsAll(listOf(1L, 2L)))
                assertTrue(h.reminder.cancelledNotifications.containsAll(listOf(1L, 2L)))

                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertEquals(offer.fingerprint, h.store.decisions["alice"])
                assertTrue(h.widget.refreshes > 0)

                // A repeated import is refused and creates no duplicates.
                val again = h.coordinator.importGuestNotes()
                assertTrue(again.isFailure)
                assertEquals(3, h.db.noteDao.getAllNotesForBackup().size)
            }
        }

    @Test
    fun `keep separate remembers the set per account, never uploads, and new guest notes ask again`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest one", timestamp = 2_001L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val offer = assertNotNull(h.coordinator.offer.value)

                assertTrue(h.coordinator.keepGuestNotesSeparate().isSuccess)
                assertEquals(offer.fingerprint, h.store.decisions["alice"])
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertTrue(h.syncCoordinator.uploads.isEmpty())
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)

                // Sign out restores the guest rows; signing in again does not ask about the same set.
                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")
                assertEquals(listOf("Guest one"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertNull(h.coordinator.offer.value, "the same guest set is not offered again")
                assertTrue(h.coordinator.syncAllowed("alice"))

                // A guest note written later changes the fingerprint and is offered again.
                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")
                h.seedLiveNote(id = 2L, title = "Guest two", timestamp = 2_002L)

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val secondOffer = assertNotNull(h.coordinator.offer.value)
                assertEquals(2, secondOffer.notes)
                assertTrue(secondOffer.fingerprint != offer.fingerprint)

                // Another account decides for itself.
                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")
                h.uid = "bob"
                assertTrue(h.coordinator.onSignedIn("bob").isSuccess)
                val bobOffer = assertNotNull(h.coordinator.offer.value)
                assertEquals("bob", bobOffer.accountUid)
                assertEquals(2, bobOffer.notes)
            }
        }

    @Test
    fun `not now decides nothing, opens the gate for this session, and asks again after restart`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertNotNull(h.coordinator.offer.value)
                assertFalse(h.coordinator.syncAllowed("alice"))

                h.coordinator.dismissGuestAdoptionOffer()
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertTrue(h.store.decisions.isEmpty())
                assertTrue(h.coordinator.ensureReadyForSession("alice"))
                assertNull(h.coordinator.offer.value, "Not now does not re-prompt during this session")
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)

                // A new process asks again: the decision was never recorded.
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                assertFalse(h.coordinator.syncAllowed("alice"))
            }
        }

    @Test
    fun `sign-out restores parked guest rows and seals departing account work for its return`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L, reminderTimestamp = GuestAdoptionHarness.NOW + 9_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")

                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                val seal = h.sealedStore.all().single()
                assertEquals("alice", seal.ownerUid)
                assertTrue(seal.armed)
                assertTrue(seal.payload.contains("Alice offline"))
                assertNull(h.syncState.lastMergedUserId())
                assertTrue(h.reminder.scheduled.any { it.first == 1L })
                assertTrue(h.reminder.cancelled.contains(500L))

                // Alice signs back in: guest parks out of the way, her own unsynced note returns.
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(listOf("Guest note"), h.db.guestLibraryDao.getParkedNotes().map { it.row.title })
                assertTrue(h.sealedStore.all().isEmpty())
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                assertEquals("alice", h.syncState.lastMergedUserId())
            }
        }

    @Test
    fun `account switch seals A, never shows parked guest rows to B, and restores A to A only`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                // Session switches directly to bob (no sign-out).
                h.uid = "bob"
                assertFalse(h.coordinator.ensureReadyForSession("bob"))
                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty(), "A's rows must not be exposed as B's")
                assertEquals(listOf("Guest note"), h.db.guestLibraryDao.getParkedNotes().map { it.row.title })
                val aliceSeal = h.sealedStore.all().single { it.ownerUid == "alice" }
                assertTrue(aliceSeal.armed)
                assertTrue(aliceSeal.payload.contains("Alice offline"))
                val bobOffer = assertNotNull(h.coordinator.offer.value)
                assertEquals("bob", bobOffer.accountUid)
                assertEquals(1, bobOffer.notes)

                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 600L, title = "Bob note", timestamp = 600L)
                h.coordinator.prepareSignOut("bob", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("bob")
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.sealedStore.all().any { it.ownerUid == "bob" && it.payload.contains("Bob note") })
                assertTrue(h.sealedStore.all().any { it.ownerUid == "alice" && it.payload.contains("Alice offline") })

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(listOf("Guest note"), h.db.guestLibraryDao.getParkedNotes().map { it.row.title })
            }
        }

    @Test
    fun `park crash after rows switch but before epoch completion recovers without re-upload`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                h.syncCoordinator.failComplete = true

                assertTrue(h.coordinator.onSignedIn("alice").isFailure)
                assertTrue(h.syncCoordinator.isolationIncomplete)
                assertEquals(GuestTransitionIntent.PARK, h.store.state.intent?.kind)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
                assertTrue(h.syncCoordinator.uploads.isEmpty())

                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertNull(h.store.state.intent)
                assertFalse(h.syncCoordinator.isolationIncomplete)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, assertNotNull(h.coordinator.offer.value).notes)
                assertTrue(h.syncCoordinator.uploads.isEmpty())
                assertTrue(h.syncCoordinator.currentDatasetSyncs.isEmpty())
            }
        }

    @Test
    fun `park crash after epoch complete before owner persist recovers to the same parked library`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                h.store.failStateSave = { state -> state.intent == null }

                assertTrue(h.coordinator.onSignedIn("alice").isFailure)
                assertEquals(GuestTransitionIntent.PARK, h.store.state.intent?.kind)
                assertFalse(h.syncCoordinator.isolationIncomplete)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)

                h.store.failStateSave = null
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertNull(h.store.state.intent)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                assertTrue(h.syncCoordinator.uploads.isEmpty())
            }
        }

    @Test
    fun `park crash before the marker write leaves guest rows live and recovery parks them`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                h.syncCoordinator.failBegin = true

                assertTrue(h.coordinator.onSignedIn("alice").isFailure)
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(GuestTransitionIntent.PARK, h.store.state.intent?.kind)
                assertTrue(h.db.guestLibraryDao.getParkedNotes().isEmpty())
                assertTrue(h.syncCoordinator.uploads.isEmpty())

                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, assertNotNull(h.coordinator.offer.value).notes)
            }
        }

    @Test
    fun `sign-out crash after epoch complete before intent clear keeps guest rows once and seals account work`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.store.failStateSave = { state -> state.intent == null }
                assertFailsWith<IllegalStateException> { h.coordinator.completeSignOut("alice") }

                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertEquals(GuestTransitionIntent.RESTORE, h.store.state.intent?.kind)

                h.store.failStateSave = null
                h.buildCoordinator()
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertNull(h.store.state.intent)
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                val seal = h.sealedStore.all().single()
                assertEquals("alice", seal.ownerUid)
                assertTrue(seal.armed)
                assertTrue(seal.payload.contains("Alice offline"))
            }
        }

    @Test
    fun `sign-out crash after intent before isolation still restores guest and seals account work`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                assertFalse(h.syncCoordinator.isolationIncomplete)

                h.buildCoordinator()
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertTrue(h.sealedStore.all().single().payload.contains("Alice offline"))
                assertFalse(h.syncState.isSignOutPending())
            }
        }

    @Test
    fun `switch crash after rows and epoch complete preserves A's sealed library and gives B its own data`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.uid = "bob"
                h.store.failStateSave = { state -> state.intent == null }
                assertTrue(h.coordinator.onSignedIn("bob").isFailure)
                assertEquals(GuestTransitionIntent.SWITCH, h.store.state.intent?.kind)
                assertFalse(h.syncCoordinator.isolationIncomplete)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                val sealedAlice = h.sealedStore.all().single { it.ownerUid == "alice" }
                assertTrue(sealedAlice.payload.contains("Alice offline"))

                h.store.failStateSave = null
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("bob")
                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertNull(h.store.state.intent)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertTrue(
                    h.sealedStore.all().any { it.ownerUid == "alice" && it.payload.contains("Alice offline") },
                    "recovering a completed switch must not delete A's sealed work",
                )
                assertEquals("bob", assertNotNull(h.coordinator.offer.value).accountUid)

                // Bob signs out and Alice signs in: only Alice's own unsynced note comes back.
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 600L, title = "Bob note", timestamp = 600L)
                h.coordinator.prepareSignOut("bob", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("bob")
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.sealedStore.all().single { it.ownerUid == "bob" }.payload.contains("Bob note"))
            }
        }

    @Test
    fun `legacy guest, legacy account, A-to-B switch and quarantine classification rules`() =
        runTest(timeout = 60.seconds) {
            // 1) Signed-out legacy guest rows: no account evidence -> Guest, live and untouched.
            harness().use { h ->
                h.seedLiveNote(id = 1L, title = "Legacy guest", timestamp = 2_000L)
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertEquals(listOf("Legacy guest"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertNull(h.coordinator.offer.value)
                assertTrue(h.syncCoordinator.uploads.isEmpty())
            }

            // 2) Signed-in legacy account library (lastMergedUserId == uid) -> Account, no offer.
            harness(uid = "alice").use { h ->
                h.seedLiveNote(id = 1L, title = "Alice legacy", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.syncState.setLastMergedUserId("alice")
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertEquals(listOf("Alice legacy"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
            }

            // 3) A -> B with lastMergedUserId=A and account evidence: switch first, never expose A to B.
            harness(uid = "bob").use { h ->
                h.seedLiveNote(id = 1L, title = "Alice's account", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.syncState.setLastMergedUserId("alice")
                h.coordinator.recoverOnStartup("bob")
                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                val seal = h.sealedStore.all().single()
                assertEquals("alice", seal.ownerUid)
                assertTrue(seal.payload.contains("Alice's account"))
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("bob"))
                assertTrue(h.syncCoordinator.uploads.isEmpty())
            }

            // 4) last == null + account evidence + signed in + every live id is cloud-known -> Account(U).
            harness(uid = "alice").use { h ->
                h.seedLiveNote(id = 1L, title = "Interrupted download", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.syncState.setKnownCloudIds(setOf(1L))
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertEquals(listOf("Interrupted download"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertTrue(h.sealedStore.all().isEmpty())
            }

            // 5) Weak evidence while signed in: fail closed by archiving, never showing as guest/U.
            harness(uid = "alice").use { h ->
                h.seedLiveNote(id = 1L, title = "Unknown account rows", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, h.store.state.unattributedArchive?.noteCount)
                val archived = h.sealedStore.all().single()
                assertEquals(UnattributedGuestArchive.RESERVED_ARCHIVE_KEY, archived.ownerUid)
                assertTrue(archived.payload.contains("Unknown account rows"))
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))
                assertTrue(h.syncCoordinator.uploads.isEmpty())
            }

            // 6) Signed-out account evidence with no uid: archive, wipe, owner Guest.
            harness().use { h ->
                h.seedLiveNote(id = 1L, title = "Unattributed account", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, h.store.state.unattributedArchive?.noteCount)
                assertTrue(h.sealedStore.all().single().ownerUid == UnattributedGuestArchive.RESERVED_ARCHIVE_KEY)
                assertTrue(h.coordinator.offer.value == null)
            }

            // 7) Signed-out legacy account library with lastMergedUserId: seal, wipe, restore guest.
            harness().use { h ->
                h.seedLiveNote(id = 1L, title = "Alice's away note", timestamp = 2_000L, serverUpdatedAt = 50L)
                h.syncState.setLastMergedUserId("alice")
                h.coordinator.recoverOnStartup(null)
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                val seal = h.sealedStore.all().single()
                assertEquals("alice", seal.ownerUid)
                assertTrue(seal.armed)
                assertTrue(seal.payload.contains("Alice's away note"))
            }
        }

    @Test
    fun `import fails before commit on unreadable staging or committed-write failure and stays retryable`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                val bytes = byteArrayOf(9, 8, 7)
                val attachment = Attachment(
                    id = "att-1",
                    noteId = 1L,
                    storagePath = "pending:att-1",
                    mimeType = "image/jpeg",
                    sizeBytes = bytes.size.toLong(),
                )
                h.staging.putRaw("att-1", GUEST_STAGING_OWNER, 1L, bytes)
                h.seedLiveNote(
                    id = 1L,
                    title = "Guest with picture",
                    timestamp = 2_000L,
                    attachments = listOf(attachment),
                )
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val offerBefore = assertNotNull(h.coordinator.offer.value)

                // Unreadable guest staging (bytes read fails) -> fail closed, guest intact.
                h.staging.failRead = true
                val unreadable = h.coordinator.importGuestNotes()
                assertTrue(unreadable.isFailure)
                assertIs<GuestAdoptionException>(unreadable.exceptionOrNull())
                h.staging.failRead = false
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertFalse(h.staging.contains("att-1", "alice"))
                assertEquals(offerBefore, h.coordinator.offer.value)

                // A rejected Room insert after staging rolls back the copy and releases the account copy.
                h.db.useWriterConnection { connection ->
                    connection.usePrepared(
                        "CREATE TRIGGER refuse_import BEFORE INSERT ON notes " +
                            "BEGIN SELECT RAISE(ABORT, 'injected import failure'); END",
                    ) { stmt -> stmt.step() }
                }
                val rejected = h.coordinator.importGuestNotes()
                assertTrue(rejected.isFailure)
                assertIs<GuestAdoptionException>(rejected.exceptionOrNull())
                assertEquals(1, h.db.guestLibraryDao.getParkedNotes().size)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertTrue(h.staging.contains("att-1", GUEST_STAGING_OWNER))
                assertFalse(h.staging.contains("att-1", "alice"))
                assertTrue(h.scheduledImports.isEmpty())
                assertEquals(offerBefore, h.coordinator.offer.value)
            }
        }

    @Test
    fun `import after commit survives bind and queue failures and its fresh staged bytes are not swept`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                val bytes = byteArrayOf(4, 4, 4, 4)
                val attachment = Attachment(
                    id = "att-1",
                    noteId = 1L,
                    storagePath = "pending:att-1",
                    mimeType = "image/png",
                    sizeBytes = bytes.size.toLong(),
                )
                h.staging.putRaw("att-1", GUEST_STAGING_OWNER, 1L, bytes)
                h.seedLiveNote(id = 1L, title = "Guest picture note", timestamp = 2_000L, attachments = listOf(attachment))
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)

                // Simulate process death right after the Room commit, before bind/release/queue:
                // bind and release both fail, the scheduler never runs, and the process stops.
                h.staging.failBind = true
                h.staging.failRelease = true
                h.importScheduler = { _, _ -> error("process died before queue") }
                val result = h.coordinator.importGuestNotes().getOrThrow()
                assertEquals(1, result.notesImported)

                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.syncAllowed("alice"))

                // Restart: the committed account copy and both staged namespaces survive; nothing
                // is offered or re-imported, and the staged metadata may still have noteId == null.
                h.staging.failBind = false
                h.staging.failRelease = false
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertNull(h.coordinator.offer.value)
                val live = h.db.noteDao.getAllNotesForBackup().single().toNote()
                val newId = assertNotNull(live.id)
                assertTrue(live.attachments.any { it.id == "att-1" && it.storagePath == "pending:att-1" })
                assertTrue(h.staging.contains("att-1", "alice"))
                assertNull(h.staging.metadataOf("att-1", "alice")?.noteId)
                assertTrue(h.staging.contains("att-1", GUEST_STAGING_OWNER))

                // Reconciliation must keep the referenced account bytes even though bind never ran;
                // the note id in the attachment is what upload/resume uses.
                val service = AttachmentSyncService(
                    blobTransport = NoopAttachmentBlobTransport(),
                    metadata = null,
                    localStorage = h.localStorage,
                    noteDao = h.db.noteDao,
                    staging = h.staging,
                    ownerIdProvider = { "alice" },
                    attachmentsEnabled = { false },
                )
                val token = LocalCommitGate.captureCoherent { "alice" }
                service.reconcileStagedAttachments(token)
                assertTrue(h.staging.contains("att-1", "alice"))
                assertEquals(newId, h.db.noteDao.getAllNotesForBackup().single().note.id)
            }
        }

    @Test
    fun `keep separate and not now never move staged guest pictures into the account namespace`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.seedGuestNoteWithPicture(id = 1L, title = "Guest picture", attachmentId = "att-guest")
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                assertEquals(1, assertNotNull(h.coordinator.offer.value).pictures)

                // Not now: guest bytes stay under the guest owner, no account copies or uploads.
                h.coordinator.dismissGuestAdoptionOffer()
                assertTrue(h.staging.contains("att-guest", GUEST_STAGING_OWNER))
                assertFalse(h.staging.contains("att-guest", "alice"))
                assertTrue(h.syncCoordinator.uploads.isEmpty())
                assertTrue(h.syncCoordinator.currentDatasetSyncs.isEmpty())

                // Keep separate on the next sign-in: still guest-owned, decision recorded, no upload.
                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val offer = assertNotNull(h.coordinator.offer.value)
                assertTrue(h.coordinator.keepGuestNotesSeparate().isSuccess)
                assertTrue(h.staging.contains("att-guest", GUEST_STAGING_OWNER))
                assertFalse(h.staging.contains("att-guest", "alice"))
                assertTrue(h.syncCoordinator.uploads.isEmpty())
                assertEquals(offer.fingerprint, h.store.decisions["alice"])
            }
        }

    @Test
    fun `a failed adoption state write keeps the transition blocked and recoverable`() =
        runTest(timeout = 30.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                h.store.failStateLoad = true
                assertTrue(h.coordinator.onSignedIn("alice").isFailure)
                assertFalse(h.coordinator.syncAllowed("alice"))
                assertTrue(GuestAdoptionBlocking.isBlocking())
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.coordinator.ensureReadyForSession("alice") == false)

                h.store.failStateLoad = false
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty())
                assertEquals(1, assertNotNull(h.coordinator.offer.value).notes)
            }
        }

    @Test
    fun `same-uid restore crash after guest rows are live re-parks them and restores A's sealed work`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.store.failStateSave = { state -> state.intent == null }
                assertFailsWith<IllegalStateException> { h.coordinator.completeSignOut("alice") }

                // Crash state: restore rows and epoch complete, owner marker not persisted. Guest
                // rows are live, nothing is parked, and A's sealed note is armed.
                assertEquals(GuestTransitionIntent.RESTORE, h.store.state.intent?.kind)
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertFalse(h.syncCoordinator.isolationIncomplete)
                val armedSeal = h.sealedStore.all().single()
                assertEquals("alice", armedSeal.ownerUid)
                assertTrue(armedSeal.armed)
                assertTrue(armedSeal.payload.contains("Alice offline"))

                // Relaunch while the same account session is still present.
                h.store.failStateSave = null
                h.uid = "alice"
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")

                // Guest rows are re-parked, not adopted; A's seal was restored (consumed), never
                // discarded; owner is Account(A) with the undecided guest set offered.
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertNull(h.store.state.intent)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(listOf("Guest note"), h.db.guestLibraryDao.getParkedNotes().map { it.row.title })
                assertTrue(h.sealedStore.all().isEmpty(), "A's seal was consumed by the restore, not discarded")
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                assertEquals("alice", offer.accountUid)
                assertFalse(h.coordinator.syncAllowed("alice"), "account sync waits for the offer choice")
            }
        }

    @Test
    fun `same-uid restore crash with incomplete isolation and live guest rows keeps A's seal`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.syncCoordinator.failComplete = true
                assertFailsWith<IllegalStateException> { h.coordinator.completeSignOut("alice") }

                // Crash state: guest rows are live and A's seal is armed, but the epoch completion
                // never landed.
                assertTrue(h.syncCoordinator.isolationIncomplete)
                assertEquals(GuestTransitionIntent.RESTORE, h.store.state.intent?.kind)
                assertEquals(listOf("Guest note"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.db.guestLibraryDao.isParkedLibraryEmpty())
                assertTrue(h.sealedStore.all().single().armed)

                h.uid = "alice"
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")

                assertFalse(h.syncCoordinator.isolationIncomplete)
                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertNull(h.store.state.intent)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertEquals(listOf("Guest note"), h.db.guestLibraryDao.getParkedNotes().map { it.row.title })
                assertTrue(h.sealedStore.all().isEmpty(), "A's seal was restored, not discarded")
                assertEquals(1, assertNotNull(h.coordinator.offer.value).notes)
            }
        }

    @Test
    fun `a stale worker cannot switch accounts with a uid that disagrees with the session`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                // Actual session is alice; a stale SyncWorker carries bob's uid.
                assertFalse(h.coordinator.ensureReadyForSession("bob"))

                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.sealedStore.all().isEmpty(), "no account boundary may be crossed by a stale worker")
                assertNull(h.coordinator.offer.value, "bob must not be offered alice's parked guest notes")
                assertTrue(h.coordinator.ensureReadyForSession("alice"))
            }
        }

    @Test
    fun `restored sealed work is queued for upload once resolve settles`() = runTest(timeout = 60.seconds) {
        harness().use { h ->
            h.coordinator.recoverOnStartup(null)
            h.uid = "alice"
            assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
            h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

            h.coordinator.prepareSignOut("alice", keepLocalWork = true)
            h.uid = null
            h.coordinator.completeSignOut("alice")
            assertTrue(h.sealedStore.all().single().payload.contains("Alice offline"))
            assertTrue(h.syncCoordinator.uploads.isEmpty())

            h.uid = "alice"
            assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
            assertNull(h.coordinator.offer.value)
            assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
            assertTrue(h.coordinator.syncAllowed("alice"))
            assertEquals(
                listOf(500L),
                h.syncCoordinator.uploads,
                "the restored unsynced note must be queued now the transition gate is open",
            )
            val (queuedIds, token) = h.scheduledImports.single()
            assertEquals(listOf(500L), queuedIds)
            assertEquals("alice", token.initiatingUid)
            assertEquals(LocalCommitGate.currentGeneration(), token.generation)
        }
    }

    @Test
    fun `restored sealed work waits for the guest offer choice and uploads afterwards`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(id = 1L, title = "Guest note", timestamp = 2_000L)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 500L, title = "Alice offline", timestamp = 500L)

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                val offer = assertNotNull(h.coordinator.offer.value)
                assertEquals(1, offer.notes)
                assertEquals(listOf("Alice offline"), h.db.noteDao.getAllNotesForBackup().map { it.note.title })
                assertTrue(h.syncCoordinator.uploads.isEmpty(), "uploads wait while the guest offer is pending")

                // "Not now" opens the gate; the follow-up sync readiness check flushes the deferred
                // upload with the token captured at restore time.
                h.coordinator.dismissGuestAdoptionOffer()
                assertTrue(h.coordinator.ensureReadyForSession("alice"))
                assertEquals(listOf(500L), h.syncCoordinator.uploads)
                assertEquals("alice", h.scheduledImports.single().second.initiatingUid)
            }
        }

    // ---- F8: durable departing-owner alarm cancellation and owner binding -----------------------

    @Test
    fun `a switch crash before owner settlement still cancels the departing account's alarms on restart`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(
                    id = 5L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                )
                assertEquals("alice", GuestAdoptionBlocking.currentOwnerKey())

                // Crash after the rows are wiped but before the settled B owner marker lands.
                h.store.failStateSave = { state -> state.intent == null }
                h.uid = "bob"
                assertTrue(h.coordinator.onSignedIn("bob").isFailure)
                assertEquals(GuestTransitionIntent.SWITCH, h.store.state.intent?.kind)
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty(), "A's rows were already wiped")

                h.store.failStateSave = null
                h.buildCoordinator()
                h.uid = "bob"
                h.coordinator.recoverOnStartup("bob")

                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertEquals("bob", GuestAdoptionBlocking.currentOwnerKey())
                assertTrue(
                    h.reminder.cancelledByOwner.contains("alice" to 5L),
                    "the departing note ids persisted with the intent must be cancelled on restart",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
            }
        }

    @Test
    fun `a failed departing alarm cancellation is retained and retried on restart`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(
                    id = 5L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                )

                h.reminder.failCancels = true
                h.uid = "bob"
                h.coordinator.ensureReadyForSession("bob")
                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertTrue(h.reminder.cancelled.isEmpty(), "the failed cancel must stay durable")
                assertTrue(
                    h.reminder.cancelAttempts.contains(5L),
                    "the switch must attempt Alice's cancellation immediately; only the failure is retried",
                )
                assertTrue(
                    h.store.state.pendingAlarmCleanups.any {
                        it.departingOwner == "alice" && it.noteIds.contains(5L)
                    },
                )

                h.reminder.failCancels = false
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("bob")
                assertTrue(h.reminder.cancelledByOwner.contains("alice" to 5L))
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
            }
        }

    @Test
    fun `a returning owner's pending alarm record is dropped without cancelling current alarms`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(id = 5L, title = "Alice current", timestamp = 500L)

                // Crash state: settled alice + an unswept record naming alice as departing, then
                // alice is live again before the sweep ran.
                h.store.state = h.store.state.copy(
                    intent = null,
                    pendingAlarmCleanups = listOf(PendingAlarmCleanup("alice", listOf(5L))),
                )
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")

                assertFalse(
                    h.reminder.cancelledByOwner.any { it.first == "alice" && it.second == 5L },
                    "alice's own alarms must not be cancelled when she is the live owner",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())

                // A different owner's record is still cancelled.
                h.store.state = h.store.state.copy(
                    pendingAlarmCleanups = listOf(PendingAlarmCleanup("bob", listOf(5L))),
                )
                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")
                assertTrue(h.reminder.cancelledByOwner.contains("bob" to 5L))
            }
        }

    @Test
    fun `sign-out binds guest reminders to guest and cancels alice's departing reminders`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.seedLiveNote(
                    id = 1L,
                    title = "Guest reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 9_000L,
                )
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                assertEquals("alice", GuestAdoptionBlocking.currentOwnerKey())
                h.seedLiveNote(
                    id = 500L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 8_000L,
                )

                h.coordinator.prepareSignOut("alice", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("alice")

                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertEquals("guest", GuestAdoptionBlocking.currentOwnerKey())
                assertTrue(h.reminder.cancelledByOwner.contains("alice" to 500L))
                assertTrue(
                    h.reminder.scheduled.any { it.first == 1L },
                    "the restored guest reminder is armed for the guest owner",
                )
                assertTrue(
                    h.reminder.scheduledOwnerKeys.contains("guest" to 1L),
                    "the restored guest reminder must be armed under the guest owner key, not the departing account",
                )
                assertFalse(
                    h.reminder.scheduledOwnerKeys.any { it.first == "alice" && it.second == 1L },
                    "arming under the departing account key would make the delivery gate reject it",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
            }
        }

    @Test
    fun `account recovery with a cleared intent binds reminders to the account owner`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.coordinator.dismissGuestAdoptionOffer()
                h.seedLiveNote(
                    id = 5L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                )

                h.buildCoordinator()
                h.coordinator.recoverOnStartup("alice")

                assertEquals(GuestLiveOwner.Account("alice"), h.store.state.owner)
                assertEquals("alice", GuestAdoptionBlocking.currentOwnerKey())
                assertFalse(GuestAdoptionBlocking.isBlocking())
                assertTrue(
                    h.reminder.scheduled.any { it.first == 5L },
                    "the account's own reminder is armed after recovery cleared the intent",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
            }
        }

    // ---- G-P3-02: departing alarms swept before the transition returns -------------------------

    /**
     * Bob has a sealed reminder for note id 5; Alice is live with a reminder for the same note id.
     * An in-place A->B switch must cancel Alice's alarm AND notification immediately (before
     * ensureReadyForSession returns), leave Bob's own same-id alarm/notification untouched, and
     * arm Bob's restored reminder. Previously the pending cleanup was recorded after resolve()'s
     * sweep point and only cleared on the next resolve/startup.
     */
    @Test
    fun `in-place A to B switch cancels A alarm and notification immediately and keeps B same-id reminder`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                // Build Bob's sealed account library first: note id 5 with an active reminder.
                h.uid = "bob"
                assertTrue(h.coordinator.onSignedIn("bob").isSuccess)
                h.seedLiveNote(
                    id = 5L,
                    title = "Bob reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 6_000L,
                )
                h.coordinator.prepareSignOut("bob", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("bob")
                assertEquals(GuestLiveOwner.Guest, h.store.state.owner)
                assertTrue(h.sealedStore.all().any { it.ownerUid == "bob" && it.payload.contains("Bob reminder") })

                // Alice is live with the same note id and an active reminder.
                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.seedLiveNote(
                    id = 5L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                )
                assertEquals("alice", GuestAdoptionBlocking.currentOwnerKey())
                h.reminder.cancelled.clear()
                h.reminder.cancelledNotifications.clear()
                h.reminder.cancelledByOwner.clear()
                h.reminder.cancelledNotificationsByOwner.clear()
                h.reminder.scheduled.clear()

                // Session switches directly to Bob (no sign-out): the in-place A->B path.
                h.uid = "bob"
                assertTrue(h.coordinator.ensureReadyForSession("bob"))

                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertEquals("bob", GuestAdoptionBlocking.currentOwnerKey())
                assertTrue(
                    h.reminder.cancelledByOwner.contains("alice" to 5L),
                    "Alice's departing alarm must be cancelled before the switch returns",
                )
                assertTrue(
                    h.reminder.cancelledNotificationsByOwner.contains("alice" to 5L),
                    "Alice's departing notification must be cancelled before the switch returns",
                )
                assertFalse(
                    h.reminder.cancelledByOwner.any { it.first == "bob" && it.second == 5L },
                    "Bob's same-id alarm belongs to the current owner and must survive",
                )
                assertFalse(
                    h.reminder.cancelledNotificationsByOwner.any { it.first == "bob" && it.second == 5L },
                    "Bob's same-id notification belongs to the current owner and must survive",
                )
                assertTrue(
                    h.reminder.scheduled.any { it.first == 5L },
                    "Bob's restored same-id reminder must be re-armed",
                )
                assertTrue(
                    h.reminder.scheduledOwnerKeys.contains("bob" to 5L),
                    "Bob's same-id reminder must be armed under Bob's owner key",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
                assertEquals(
                    listOf("Bob reminder"),
                    h.db.noteDao.getAllNotesForBackup().map { it.note.title },
                )
            }
        }

    /**
     * Recovery counterpart: the switch committed its rows/epoch and crashed before the settled
     * owner marker landed. Restarting as Bob must sweep Alice's persisted departing ids and keep/
     * re-arm Bob's own same-id reminder.
     */
    @Test
    fun `switch recovery cancels departing A alarm and notification and keeps B same-id reminder`() =
        runTest(timeout = 60.seconds) {
            harness().use { h ->
                h.coordinator.recoverOnStartup(null)
                h.uid = "bob"
                assertTrue(h.coordinator.onSignedIn("bob").isSuccess)
                h.seedLiveNote(
                    id = 5L,
                    title = "Bob reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 6_000L,
                )
                h.coordinator.prepareSignOut("bob", keepLocalWork = true)
                h.uid = null
                h.coordinator.completeSignOut("bob")

                h.uid = "alice"
                assertTrue(h.coordinator.onSignedIn("alice").isSuccess)
                h.seedLiveNote(
                    id = 5L,
                    title = "Alice reminder",
                    reminderTimestamp = GuestAdoptionHarness.NOW + 5_000L,
                )
                h.reminder.cancelled.clear()
                h.reminder.cancelledNotifications.clear()
                h.reminder.cancelledByOwner.clear()
                h.reminder.cancelledNotificationsByOwner.clear()
                h.reminder.scheduled.clear()

                // Crash after the switch's rows/epoch commit, before the settled B owner marker.
                h.store.failStateSave = { state -> state.intent == null }
                h.uid = "bob"
                assertTrue(h.coordinator.onSignedIn("bob").isFailure)
                assertEquals(GuestTransitionIntent.SWITCH, h.store.state.intent?.kind)
                assertTrue(
                    h.store.state.pendingAlarmCleanups.any {
                        it.departingOwner == "alice" && it.noteIds.contains(5L)
                    },
                    "the switch intent must have persisted Alice's departing ids before the crash",
                )
                assertTrue(h.db.noteDao.getAllNotesForBackup().isEmpty(), "Alice's rows were already wiped")

                h.store.failStateSave = null
                h.buildCoordinator()
                h.uid = "bob"
                h.coordinator.recoverOnStartup("bob")

                assertEquals(GuestLiveOwner.Account("bob"), h.store.state.owner)
                assertEquals("bob", GuestAdoptionBlocking.currentOwnerKey())
                assertTrue(h.reminder.cancelledByOwner.contains("alice" to 5L))
                assertTrue(h.reminder.cancelledNotificationsByOwner.contains("alice" to 5L))
                assertFalse(
                    h.reminder.cancelledByOwner.any { it.first == "bob" && it.second == 5L },
                    "Bob's same-id alarm must survive the recovery sweep",
                )
                assertTrue(h.reminder.scheduled.any { it.first == 5L })
                assertTrue(
                    h.reminder.scheduledOwnerKeys.contains("bob" to 5L),
                    "Bob's restored same-id reminder must be armed under Bob's owner key after recovery",
                )
                assertTrue(h.store.state.pendingAlarmCleanups.isEmpty())
                assertEquals(
                    listOf("Bob reminder"),
                    h.db.noteDao.getAllNotesForBackup().map { it.note.title },
                )
            }
        }
}

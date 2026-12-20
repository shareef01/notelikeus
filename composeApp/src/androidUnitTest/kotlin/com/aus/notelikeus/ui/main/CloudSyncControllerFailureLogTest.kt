package com.aus.notelikeus.ui.main

import com.aus.notelikeus.data.guest.GuestAdoptionException
import com.aus.notelikeus.data.guest.GuestAdoptionFailure
import com.aus.notelikeus.data.guest.GuestAdoptionManager
import com.aus.notelikeus.data.guest.GuestAdoptionOffer
import com.aus.notelikeus.data.guest.GuestImportResult
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.domain.repository.UnsyncedWork
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import java.io.FileNotFoundException
import java.io.IOException
import java.util.logging.Handler
import java.util.logging.Level
import java.util.logging.LogRecord
import java.util.logging.Logger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * G-P3-05: F12 paths must keep raw failure details (messages, paths, tokens, causes) out of both
 * the UI and logcat. These tests capture what `AppLog` hands to `java.util.logging` — the same call
 * that reaches logcat on Android — and assert the raw [Throwable] is never attached and its text
 * never appears. Diagnostics keep the failure class/category chain.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CloudSyncControllerFailureLogTest {

    private class FakeSyncManager : SyncManager {
        override val syncStatus = MutableStateFlow(CloudSyncStatus.Unknown)
        override val cloudAccount = MutableStateFlow(CloudAccount(email = "me@example.com", isSignedIn = true))
        override val pendingEvent = MutableStateFlow<CloudSyncEvent?>(null)

        var requestResult: Result<Unit> = Result.success(Unit)
        var verifyResult: Result<Unit> = Result.success(Unit)
        var passwordResult: Result<Unit> = Result.success(Unit)
        var signOutResult: Result<Unit> = Result.success(Unit)
        var allowUploadResult: Result<Unit> = Result.success(Unit)
        var unsynced: Result<UnsyncedWork> = Result.success(UnsyncedWork.NONE)

        override suspend fun requestEmailCode(email: String) = requestResult
        override suspend fun signInWithEmailCode(email: String, code: String) = verifyResult
        override suspend fun signInWithEmail(email: String, password: String, create: Boolean) = passwordResult
        override suspend fun signOut(deleteCloudData: Boolean) = signOutResult
        override suspend fun deleteAccount() = Result.success(Unit)
        override suspend fun syncNotes() = Unit
        override suspend fun allowUploadAfterCloudWipe() = allowUploadResult
        override suspend fun downloadNotes() = Unit
        override suspend fun unsyncedWorkBeforeSignOut() = unsynced.getOrThrow()
        override fun clearPendingEvent() = Unit
    }

    private class FakeGuestAdoption : GuestAdoptionManager {
        private val _offer = MutableStateFlow<GuestAdoptionOffer?>(null)
        override val offer: StateFlow<GuestAdoptionOffer?> = _offer
        var importResult: Result<GuestImportResult> = Result.success(GuestImportResult(1, 0))
        var keepResult: Result<Unit> = Result.success(Unit)

        override suspend fun importGuestNotes() = importResult
        override suspend fun keepGuestNotesSeparate() = keepResult
        override fun dismissGuestAdoptionOffer() {
            _offer.value = null
        }
    }

    /** Captures the java.util.logging records that `AppLog.warn` would send to logcat. */
    private class LogCapture : AutoCloseable {
        private val logger = Logger.getLogger("CloudSyncController")
        private val previousUseParentHandlers = logger.useParentHandlers
        private val previousLevel = logger.level
        val records = mutableListOf<LogRecord>()
        private val handler = object : Handler() {
            override fun publish(record: LogRecord) {
                records += record
            }

            override fun flush() = Unit

            override fun close() = Unit
        }

        init {
            logger.addHandler(handler)
            logger.useParentHandlers = false
            logger.level = Level.ALL
        }

        override fun close() {
            logger.removeHandler(handler)
            logger.useParentHandlers = previousUseParentHandlers
            logger.level = previousLevel
        }
    }

    private val sync = FakeSyncManager()
    private val state = MutableStateFlow(MainState())

    private fun TestScope.controller(guest: GuestAdoptionManager? = null) =
        CloudSyncController(state, backgroundScope, sync, guestAdoption = guest).also {
            it.observe()
            runCurrent()
        }

    private val rawMessage =
        "persist failed at /data/user/0/com.aus.notelikeus/files/secret.db token=sk-live-secret me@example.com"
    private val rawCauseMessage = "open /data/secret.db failed for token=sk-live-secret"

    private fun rawFailure(): Throwable =
        IllegalStateException(rawMessage, FileNotFoundException(rawCauseMessage))

    private fun assertSanitized(records: List<LogRecord>, expectedDiagnostic: String) {
        assertTrue(records.isNotEmpty(), "a diagnostic log record is expected")
        for (record in records) {
            assertNull(record.thrown, "the raw Throwable must not be attached to the log record")
            val text = record.message.orEmpty()
            assertTrue(
                text.contains(expectedDiagnostic),
                "diagnostics should keep the failure class/category: $text",
            )
            for (secret in listOf("secret.db", "token=", "sk-live-secret", "me@example.com", "persist failed")) {
                assertFalse(text.contains(secret), "log message leaked '$secret': $text")
            }
        }
    }

    @Test
    fun `failureDiagnostic reports class chain only and stays bounded`() {
        val chained = IllegalStateException(
            "top /data/secret",
            IOException("middle /data/secret", RuntimeException("inner token=sk-live-secret")),
        )
        val diagnostic = failureDiagnostic(chained)
        assertEquals("IllegalStateException<-IOException<-RuntimeException", diagnostic)
        assertFalse("secret" in diagnostic)
        assertFalse("token" in diagnostic)

        val cycle = RuntimeException("a")
        val other = IllegalStateException("b", cycle)
        cycle.initCause(other)
        assertEquals("RuntimeException<-IllegalStateException", failureDiagnostic(cycle))

        val deep = (1..10).fold<Int, Throwable>(IllegalStateException("deep")) { acc, _ -> RuntimeException(acc) }
        assertEquals(4, failureDiagnostic(deep).split("<-").size)
    }

    @Test
    fun `code sign-in failure logs class chain without raw message, cause, path or token`() = runTest {
        val controller = controller()
        sync.verifyResult = Result.failure(rawFailure())
        LogCapture().use { capture ->
            controller.signInWithEmailCode("me@example.com", "123456")
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException<-FileNotFoundException")
            assertEquals(1, capture.records.size)
        }
    }

    @Test
    fun `request-code failure logs sanitized diagnostics`() = runTest {
        val controller = controller()
        sync.requestResult = Result.failure(IllegalStateException("HTTP 403 {\"token\":\"sk-live-secret\"}"))
        LogCapture().use { capture ->
            controller.requestEmailCode("me@example.com")
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException")
        }
    }

    @Test
    fun `guest adoption sign-in block logs category only and never the exception message`() = runTest {
        val controller = controller()
        sync.verifyResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.NOT_READY, "state at /data/secret.db token=sk-live-secret"),
        )
        LogCapture().use { capture ->
            controller.signInWithEmailCode("me@example.com", "123456")
            runCurrent()
            assertSanitized(capture.records, "NOT_READY")
            assertTrue(capture.records.single().message.orEmpty().contains("guest-library state"))
        }
    }

    @Test
    fun `debug password sign-in failure logs sanitized diagnostics`() = runTest {
        val controller = controller()
        sync.passwordResult = Result.failure(rawFailure())
        LogCapture().use { capture ->
            controller.signInWithEmailPassword("me@example.com", "password", createAccount = false)
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException<-FileNotFoundException")
        }
    }

    @Test
    fun `sign-out failure logs sanitized diagnostics for ordinary and delete-cloud paths`() = runTest {
        val controller = controller()
        sync.signOutResult = Result.failure(rawFailure())
        LogCapture().use { capture ->
            controller.signOutFromCloud(unsyncedConfirmed = true)
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException<-FileNotFoundException")
        }
        sync.signOutResult = Result.failure(IllegalStateException("cloud delete token=sk-live-secret failed"))
        LogCapture().use { capture ->
            controller.signOutFromCloud(deleteCloudData = true)
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException")
        }
    }

    @Test
    fun `resume uploads failure logs sanitized diagnostics`() = runTest {
        val controller = controller()
        sync.allowUploadResult = Result.failure(rawFailure())
        LogCapture().use { capture ->
            controller.allowUploadAfterCloudWipe()
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException<-FileNotFoundException")
        }
    }

    @Test
    fun `guest adoption dialog failure logs sanitized diagnostics`() = runTest {
        val guest = FakeGuestAdoption()
        val controller = controller(guest)
        guest.keepResult = Result.failure(rawFailure())
        LogCapture().use { capture ->
            controller.keepGuestNotesSeparate()
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException<-FileNotFoundException")
        }
        guest.importResult = Result.failure(IllegalStateException("disk full at /data/secret.db"))
        LogCapture().use { capture ->
            controller.importGuestNotes()
            runCurrent()
            assertSanitized(capture.records, "IllegalStateException")
            assertNotNull(state.value.guestAdoptionError)
        }
    }
}

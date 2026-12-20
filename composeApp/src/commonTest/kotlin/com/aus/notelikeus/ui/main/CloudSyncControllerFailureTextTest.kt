package com.aus.notelikeus.ui.main

import com.aus.notelikeus.data.guest.GuestAdoptionException
import com.aus.notelikeus.data.guest.GuestAdoptionFailure
import com.aus.notelikeus.data.guest.GuestAdoptionManager
import com.aus.notelikeus.data.guest.GuestAdoptionOffer
import com.aus.notelikeus.data.guest.SignOutLocalCleanupPendingException
import com.aus.notelikeus.data.remote.EmailCodeException
import com.aus.notelikeus.domain.repository.SyncManager
import com.aus.notelikeus.domain.repository.UnsyncedWork
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.cloud_sign_in_auth_failed
import notelikeus.composeapp.generated.resources.cloud_sign_in_local_failed
import notelikeus.composeapp.generated.resources.cloud_sign_out_cleanup_pending
import notelikeus.composeapp.generated.resources.cloud_sign_out_delete_failed
import notelikeus.composeapp.generated.resources.cloud_sign_out_failed
import notelikeus.composeapp.generated.resources.cloud_sync_upload_resume_failed
import notelikeus.composeapp.generated.resources.guest_adoption_import_failed
import notelikeus.composeapp.generated.resources.guest_adoption_keep_failed
import notelikeus.composeapp.generated.resources.guest_adoption_not_ready
import notelikeus.composeapp.generated.resources.guest_adoption_offer_changed
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * F12: sign-in/sign-out/adoption failures surfaced in the UI must be localized, actionable app
 * wording. Raw exception messages — which can carry storage paths, SQL, server payloads or tokens —
 * stay in diagnostics only.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CloudSyncControllerFailureTextTest {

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
        var importResult: Result<com.aus.notelikeus.data.guest.GuestImportResult> =
            Result.success(com.aus.notelikeus.data.guest.GuestImportResult(1, 0))
        var keepResult: Result<Unit> = Result.success(Unit)

        override suspend fun importGuestNotes() = importResult
        override suspend fun keepGuestNotesSeparate() = keepResult
        override fun dismissGuestAdoptionOffer() {
            _offer.value = null
        }
    }

    private val sync = FakeSyncManager()
    private val state = MutableStateFlow(MainState())

    private fun TestScope.controller(guest: GuestAdoptionManager? = null) =
        CloudSyncController(state, backgroundScope, sync, guestAdoption = guest).also {
            it.observe()
            runCurrent()
        }

    private fun assertLocalizedFailure(expectedRes: org.jetbrains.compose.resources.StringResource) {
        val event = assertIs<CloudSyncEvent.Failure>(state.value.pendingCloudSyncEvent)
        assertEquals(expectedRes, event.messageRes)
        assertEquals("", event.message, "raw exception text must not ride along in the UI message")
    }

    @Test
    fun `raw storage exception on code sign-in is replaced by localized local-failure text`() = runTest {
        val controller = controller()
        val raw = IllegalStateException(
            "Could not persist guest adoption state at /data/user/0/com.aus.notelikeus/files/secret.db" +
                " token=sk-live-secret",
        )
        sync.verifyResult = Result.failure(raw)

        controller.signInWithEmailCode("a@example.com", "123456")
        runCurrent()

        assertLocalizedFailure(Res.string.cloud_sign_in_local_failed)
        val text = assertIs<CloudSyncEvent.Failure>(state.value.pendingCloudSyncEvent).message
        assertFalse(raw.message!! in text)
        assertFalse("secret.db" in text)
    }

    @Test
    fun `raw request-code exception is replaced by localized local-failure text`() = runTest {
        val controller = controller()
        sync.requestResult = Result.failure(IllegalStateException("HTTP 403 {\"token\":\"sk-secret\"}"))

        controller.requestEmailCode("a@example.com")
        runCurrent()

        assertLocalizedFailure(Res.string.cloud_sign_in_local_failed)
    }

    @Test
    fun `authored email-code failure keeps its user-safe actionable message`() = runTest {
        val controller = controller()
        sync.requestResult = Result.failure(
            EmailCodeException("Too many attempts. Wait a minute, then try again.", IllegalStateException()),
        )

        controller.requestEmailCode("a@example.com")
        runCurrent()

        val event = assertIs<CloudSyncEvent.Failure>(state.value.pendingCloudSyncEvent)
        assertEquals("Too many attempts. Wait a minute, then try again.", event.message)
        assertNull(event.messageRes)
    }

    @Test
    fun `guest adoption failures during sign-in map to localized actionable messages`() = runTest {
        val controller = controller()
        sync.verifyResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.NOT_READY, "state at /data/secret"),
        )
        controller.signInWithEmailCode("a@example.com", "123456")
        runCurrent()
        assertLocalizedFailure(Res.string.guest_adoption_not_ready)

        sync.verifyResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.OFFER_CHANGED, "raw"),
        )
        controller.signInWithEmailCode("a@example.com", "123456")
        runCurrent()
        assertLocalizedFailure(Res.string.guest_adoption_offer_changed)

        // A storage failure inside adoption is not a GuestAdoptionException; it must not leak raw text.
        sync.verifyResult = Result.failure(IllegalStateException("Could not persist the guest adoption state"))
        controller.signInWithEmailCode("a@example.com", "123456")
        runCurrent()
        assertLocalizedFailure(Res.string.cloud_sign_in_local_failed)
    }

    @Test
    fun `debug password sign-in raw failure maps to localized auth failure`() = runTest {
        val controller = controller()
        sync.passwordResult = Result.failure(
            IllegalStateException("GoTrue returned 401 {\"msg\":\"Invalid login credentials\"}"),
        )

        controller.signInWithEmailPassword("a@example.com", "password", createAccount = false)
        runCurrent()

        assertLocalizedFailure(Res.string.cloud_sign_in_auth_failed)
    }

    @Test
    fun `sign-out failure never surfaces raw exception text`() = runTest {
        val controller = controller()

        sync.signOutResult = Result.failure(IllegalStateException("SQLite path /data/secret.db locked"))
        controller.signOutFromCloud(unsyncedConfirmed = true)
        runCurrent()
        assertLocalizedFailure(Res.string.cloud_sign_out_failed)

        sync.signOutResult = Result.failure(IllegalStateException("cloud delete token=sk-secret failed"))
        controller.signOutFromCloud(deleteCloudData = true)
        runCurrent()
        assertLocalizedFailure(Res.string.cloud_sign_out_delete_failed)

        sync.signOutResult = Result.failure(SignOutLocalCleanupPendingException(IllegalStateException("raw")))
        controller.signOutFromCloud(unsyncedConfirmed = true)
        runCurrent()
        assertLocalizedFailure(Res.string.cloud_sign_out_cleanup_pending)
    }

    @Test
    fun `resume uploads failure maps to localized message`() = runTest {
        val controller = controller()
        sync.allowUploadResult = Result.failure(IllegalStateException("Worker 503: /secret/path"))

        controller.allowUploadAfterCloudWipe()
        runCurrent()

        assertLocalizedFailure(Res.string.cloud_sync_upload_resume_failed)
    }

    @Test
    fun `guest adoption dialog errors map failures to localized actionable text`() = runTest {
        val guest = FakeGuestAdoption()
        val controller = controller(guest)

        guest.importResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.NOT_READY, "raw path /data/secret"),
        )
        controller.importGuestNotes()
        runCurrent()
        assertEquals(Res.string.guest_adoption_not_ready, state.value.guestAdoptionError)

        guest.importResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.OFFER_CHANGED, "raw"),
        )
        controller.importGuestNotes()
        runCurrent()
        assertEquals(Res.string.guest_adoption_offer_changed, state.value.guestAdoptionError)

        guest.importResult = Result.failure(
            GuestAdoptionException(GuestAdoptionFailure.IMPORT_FAILED, "raw path"),
        )
        controller.importGuestNotes()
        runCurrent()
        assertEquals(Res.string.guest_adoption_import_failed, state.value.guestAdoptionError)

        guest.keepResult = Result.failure(IllegalStateException("disk full at /data/secret"))
        controller.keepGuestNotesSeparate()
        runCurrent()
        assertEquals(
            Res.string.guest_adoption_keep_failed,
            state.value.guestAdoptionError,
        )

        // An unknown failure still gets the import wording, never the exception message.
        guest.importResult = Result.failure(IllegalStateException("secret path /data/private"))
        controller.importGuestNotes()
        runCurrent()
        assertEquals(Res.string.guest_adoption_import_failed, state.value.guestAdoptionError)
        assertNotNull(state.value.guestAdoptionError)
    }
}

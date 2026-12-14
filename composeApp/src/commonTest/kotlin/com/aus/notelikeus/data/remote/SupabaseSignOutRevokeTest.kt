package com.aus.notelikeus.data.remote

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * SEC-01: signing out ends the session on the server, not only on this device.
 *
 * Clearing the stored session alone left its refresh token valid at Supabase Auth, so a copy taken
 * from the device before the sign-out could keep the account open.
 */
class SupabaseSignOutRevokeTest {

    /** A request the stand-in GoTrue saw: the path, and the user bearer when there was one. */
    private data class Seen(val path: String, val bearer: String?)

    private val seen = mutableListOf<Seen>()

    private fun session(access: String = "access", expiresAt: Long = Long.MAX_VALUE) =
        SupabaseAuthSession(access, "refresh", "user-a", "a@example.com", expiresAt)

    private fun manager(
        store: SupabaseSessionStore,
        asUser: (path: String, accessToken: String) -> String = { _, _ -> "" },
        asClient: (path: String) -> String = { error("unexpected ${it}") },
    ) = SupabaseSessionManager(
        authApi = SupabaseAuthApi(
            supabaseUrl = "https://example.supabase.co",
            anonKey = "anon",
            post = { path, _ -> seen += Seen(path, null); asClient(path) },
            postAsUser = { path, _, token -> seen += Seen(path, token); asUser(path, token) },
        ),
        sessionStore = store,
    )

    @Test
    fun signingOutEndsTheSessionOnTheServer() = runTest {
        val store = SupabaseSessionStore().apply { save(session()) }

        assertTrue(manager(store).signOut().isSuccess)

        assertEquals(listOf(Seen(LOGOUT, "access")), seen)
        assertNull(store.userId(), "signed out on this device too")
    }

    @Test
    fun anExpiredAccessTokenIsRefreshedAndTheFreshSessionEnded() = runTest {
        val store = SupabaseSessionStore().apply { save(session()) }
        val manager = manager(
            store,
            asUser = { _, token ->
                if (token == "access") throw SupabaseTransportException("auth", 401, """{"error_code":"bad_jwt"}""")
                ""
            },
            asClient = {
                """{"access_token":"fresh","refresh_token":"r2","expires_in":3600,"user":{"id":"user-a"}}"""
            },
        )

        assertTrue(manager.signOut().isSuccess)

        assertEquals(
            listOf(Seen(LOGOUT, "access"), Seen(REFRESH, null), Seen(LOGOUT, "fresh")),
            seen,
        )
    }

    @Test
    fun signingOutOfflineStillSignsOutHere() = runTest {
        val store = SupabaseSessionStore().apply { save(session()) }
        val manager = manager(store, asUser = { _, _ -> throw java.io.IOException("offline") })

        assertTrue(manager.signOut().isSuccess, "the network never fails a sign-out")
        assertNull(store.userId())
        assertEquals(listOf(Seen(LOGOUT, "access")), seen)
    }

    @Test
    fun aRefusalOtherThanAnExpiredTokenIsNotRetriedWithARefresh() = runTest {
        val store = SupabaseSessionStore().apply { save(session()) }
        val manager = manager(
            store,
            asUser = { _, _ -> throw SupabaseTransportException("auth", 500, "{}") },
        )

        assertTrue(manager.signOut().isSuccess)
        assertFalse(seen.any { it.path == REFRESH })
        assertNull(store.userId())
    }

    @Test
    fun signingOutWithNoSessionCallsNothing() = runTest {
        assertTrue(manager(SupabaseSessionStore()).signOut().isSuccess)
        assertTrue(seen.isEmpty())
    }

    private companion object {
        const val LOGOUT = "/auth/v1/logout?scope=local"
        const val REFRESH = "/auth/v1/token?grant_type=refresh_token"
    }
}

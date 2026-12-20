package com.aus.notelikeus.data.guest

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * Android's durable home for the guest-adoption protocol.
 *
 * Two preferences files, on purpose:
 *  - the **state** record (live owner + transition intent + archive marker) is critical. A failed
 *    `commit()` leaves the in-process map possibly mutated, so it poisons the store and every
 *    later read/write throws until a new process reloads from disk — the same rule
 *    `PendingCloudSyncStore` follows for the dataset epoch;
 *  - **decisions** are advisory evidence ("asked once per set per account"). A failed commit keeps
 *    the previously confirmed map in memory and throws to the caller, so the user can be told the
 *    choice was not remembered rather than the app trusting a write that may not be on disk.
 *
 * Neither file lives in `NoteSyncStateStore`, which is cleared at every account boundary: a
 * "Keep separate" or "Import" decision has to survive sign-out and be evaluated against a later
 * guest set.
 */
class AndroidGuestAdoptionStore(context: Context) : GuestAdoptionStore {
    private val statePrefs: SharedPreferences =
        context.getSharedPreferences(STATE_PREFS, Context.MODE_PRIVATE)
    private val decisionsPrefs: SharedPreferences =
        context.getSharedPreferences(DECISIONS_PREFS, Context.MODE_PRIVATE)
    private val lock = Any()
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    @Volatile
    private var stateWriteFailed = false

    /** Only updated after a successful commit, so a failed write cannot be read back as durable. */
    private var confirmedDecisions: Map<String, String>? = null

    override suspend fun loadState(): GuestAdoptionState = synchronized(lock) {
        check(!stateWriteFailed) {
            "Guest adoption state requires a process restart after a failed durable write"
        }
        val raw = statePrefs.getString(KEY_STATE, null) ?: return GuestAdoptionState()
        runCatching { json.decodeFromString(GuestAdoptionState.serializer(), raw) }.getOrThrow()
    }

    override suspend fun saveState(state: GuestAdoptionState) = synchronized(lock) {
        check(!stateWriteFailed) {
            "Guest adoption state requires a process restart after a failed durable write"
        }
        val encoded = json.encodeToString(GuestAdoptionState.serializer(), state)
        val committed = try {
            statePrefs.edit().putString(KEY_STATE, encoded).commit()
        } catch (failure: Exception) {
            stateWriteFailed = true
            throw IllegalStateException("Could not persist the guest adoption state", failure)
        }
        if (!committed) {
            stateWriteFailed = true
            error("Could not persist the guest adoption state")
        }
        Unit
    }

    override suspend fun decidedFingerprint(accountUid: String): String? = synchronized(lock) {
        decisions()[accountUid]
    }

    override suspend fun recordDecision(accountUid: String, fingerprint: String) = synchronized(lock) {
        val next = decisions().toMutableMap().apply { put(accountUid, fingerprint) }
        persistDecisions(next)
    }

    override suspend fun clearDecision(accountUid: String) = synchronized(lock) {
        val current = decisions()
        if (accountUid !in current) return@synchronized
        persistDecisions(current - accountUid)
    }

    private fun decisions(): Map<String, String> {
        confirmedDecisions?.let { return it }
        val raw = decisionsPrefs.getString(KEY_DECISIONS, null) ?: return emptyMap()
        val loaded = runCatching {
            json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), raw)
        }.getOrElse { error ->
            throw IllegalStateException("Could not read guest adoption decisions", error)
        }
        return loaded.also { confirmedDecisions = it }
    }

    private fun persistDecisions(next: Map<String, String>) {
        val encoded = json.encodeToString(MapSerializer(String.serializer(), String.serializer()), next)
        val committed = decisionsPrefs.edit().putString(KEY_DECISIONS, encoded).commit()
        if (!committed) {
            error("Could not persist the guest adoption decision")
        }
        confirmedDecisions = next
    }

    private companion object {
        const val STATE_PREFS = "guest_adoption_state"
        const val DECISIONS_PREFS = "guest_adoption_decisions"
        const val KEY_STATE = "state"
        const val KEY_DECISIONS = "decisions"
    }
}

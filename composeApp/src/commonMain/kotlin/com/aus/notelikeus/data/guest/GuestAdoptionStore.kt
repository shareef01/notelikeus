package com.aus.notelikeus.data.guest

import kotlinx.serialization.Serializable

/** Owner of the rows currently in the live tables, as recorded by the adoption protocol. */
sealed interface GuestLiveOwner {
    /** No durable marker yet (fresh install, or a pre-guest-adoption database). */
    data object Unknown : GuestLiveOwner

    /** The live tables hold guest notes written without an account. */
    data object Guest : GuestLiveOwner

    /** The live tables hold [uid]'s account library; any undecided guest notes are parked. */
    data class Account(val uid: String) : GuestLiveOwner
}

/**
 * A durable, crash-recoverable owner transition. Written before the epoch isolation starts and
 * cleared only once the rows, sync state and epoch agree on the new owner.
 *
 * [guestNoteCount] is the number of parked guest notes at the start of a restore. It is how
 * recovery tells "the guest library was empty, so account rows still need wiping" apart from "the
 * row switch already happened and live rows are now the guest's".
 */
@Serializable
data class GuestTransitionIntent(
    val kind: String,
    val fromUid: String? = null,
    val toUid: String? = null,
    val guestNoteCount: Int = 0,
    val keepWork: Boolean = false,
) {
    companion object {
        const val PARK = "park"
        const val RESTORE = "restore"
        const val SWITCH = "switch"

        fun park(uid: String) = GuestTransitionIntent(kind = PARK, toUid = uid)

        fun restore(uid: String, guestNoteCount: Int, keepWork: Boolean) = GuestTransitionIntent(
            kind = RESTORE,
            fromUid = uid,
            guestNoteCount = guestNoteCount,
            keepWork = keepWork,
        )

        fun switch(fromUid: String, toUid: String) =
            GuestTransitionIntent(kind = SWITCH, fromUid = fromUid, toUid = toUid)
    }
}

/**
 * A legacy populated account library whose owner could not be proved (account sync evidence
 * without a recorded uid). It is preserved in `sealed_accounts` under [archiveKey] — never
 * armed for a real uid, offered as guest, or uploaded — and this record is the diagnostic trail.
 */
@Serializable
data class UnattributedGuestArchive(
    val noteCount: Int,
    val archivedAt: Long,
    val archiveKey: String = RESERVED_ARCHIVE_KEY,
) {
    companion object {
        /** Not a Supabase uid, so `SignedOutAccountVault.restore(uid)` can never match it. */
        const val RESERVED_ARCHIVE_KEY = "legacy-unattributed"
    }
}

/**
 * Reminder alarms/notifications armed for a departing owner that still need cancelling.
 *
 * A reminder is keyed by note id and an Android alarm/notification outlives the transition that
 * made the note unreachable. [departingOwner] is the owner key that armed them ([GUEST_LIVE_OWNER_KEY]
 * or the account uid; null for an unowned legacy library), so cancellation is scoped to exactly
 * that owner and can never remove an alarm or notification later armed by the same note id under
 * another owner. The record is written with the transition intent before any row/owner change and
 * cleared only once cancellation succeeds; an id that fails stays here for the next sweep.
 */
@Serializable
data class PendingAlarmCleanup(
    val departingOwner: String? = null,
    val noteIds: List<Long> = emptyList(),
)

/** Durable adoption state. `decisions` lives beside it and is not cleared by sync-state resets. */
@Serializable
data class GuestAdoptionState(
    val liveOwnerKind: String? = null,
    val liveOwnerUid: String? = null,
    val intent: GuestTransitionIntent? = null,
    val unattributedArchive: UnattributedGuestArchive? = null,
    /**
     * Departing-owner alarms/notifications still pending cancellation. Defaulted so adoption state
     * written before this field existed still decodes; old write keys and schema are unchanged.
     */
    val pendingAlarmCleanups: List<PendingAlarmCleanup> = emptyList(),
) {
    val owner: GuestLiveOwner
        get() = when (liveOwnerKind) {
            KIND_GUEST -> GuestLiveOwner.Guest
            KIND_ACCOUNT -> liveOwnerUid?.takeIf { it.isNotBlank() }
                ?.let(GuestLiveOwner::Account)
                ?: GuestLiveOwner.Unknown
            else -> GuestLiveOwner.Unknown
        }

    companion object {
        const val KIND_GUEST = "guest"
        const val KIND_ACCOUNT = "account"
    }
}

fun GuestAdoptionState.withOwner(owner: GuestLiveOwner, intent: GuestTransitionIntent? = this.intent) =
    when (owner) {
        GuestLiveOwner.Unknown -> copy(liveOwnerKind = null, liveOwnerUid = null, intent = intent)
        GuestLiveOwner.Guest -> copy(
            liveOwnerKind = GuestAdoptionState.KIND_GUEST,
            liveOwnerUid = null,
            intent = intent,
        )
        is GuestLiveOwner.Account ->
            copy(liveOwnerKind = GuestAdoptionState.KIND_ACCOUNT, liveOwnerUid = owner.uid, intent = intent)
    }

/**
 * Durable home for the adoption protocol. Implementations must make each [saveState] a single
 * durable write and fail closed rather than serve an ambiguous in-memory value after a failed one.
 * Decisions survive sign-out and sync-state clears, because "asked once per set per account" must
 * outlive the session that was asked.
 */
interface GuestAdoptionStore {
    suspend fun loadState(): GuestAdoptionState

    suspend fun saveState(state: GuestAdoptionState)

    suspend fun decidedFingerprint(accountUid: String): String?

    suspend fun recordDecision(accountUid: String, fingerprint: String)

    suspend fun clearDecision(accountUid: String)
}

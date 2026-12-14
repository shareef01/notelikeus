package com.aus.notelikeus.data.local

import com.aus.notelikeus.data.local.LiveLibraryState.Ready
import com.aus.notelikeus.data.sync.DatasetAuthority
import com.aus.notelikeus.data.sync.DatasetEpoch
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.DatasetPending
import com.aus.notelikeus.data.sync.LibraryIsolationOwners
import com.aus.notelikeus.data.sync.LocalCommitGate
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Local Room/epoch protocol, not an auth or read fence. Use one epoch authority for the database
 * and do not mix this protocol with the legacy account wipe. Platform wiring must keep both old
 * and new owners' reads/writes and token capture fenced until recovery returns the expected owner
 * and epoch. Account evacuation, attachment files/staging, and non-Room sync tombstones are not
 * modified here and must be scoped separately before wiring this into sign-in/out.
 */
internal class GuestLibraryTransitionCoordinator(
    private val room: GuestLibraryStore,
    private val epochs: DatasetEpochAuthority,
) {
    /** Only records a caller-selected owner when Room proves there are no live or parked rows. */
    suspend fun claimEmpty(owner: LiveLibraryOwner): Ready = transitions.withLock {
        val pending = epochs.awaitLibraryPending()
        val epoch = pending.stableEpoch()
        LocalCommitGate.mutex.withLock {
            check(epochs.authorityOrNull() == DatasetAuthority.Stable(epoch)) { "Dataset is no longer stable" }
            val ready = Ready(owner, epoch)
            check(room.state() == ready || room.claimEmptyLibrary(ready)) { "Library ownership is not established" }
            ready
        }
    }

    /** Starts a guest/account switch, or resumes the same still-pending intent. */
    suspend fun transition(from: Ready, to: LiveLibraryOwner): Ready = transitions.withLock {
        val owners = LibraryIsolationOwners(from.owner.uidOrNull, to.uidOrNull)
        val pending = epochs.awaitLibraryPending()
        val marked = if (pending.isIsolating) {
            check(pending.epoch == from.epoch && pending.libraryIsolation == owners) {
                "Different isolation is pending"
            }
            pending
        } else {
            check(pending.stableEpoch() == from.epoch && room.state() == from) { "Unexpected source library or epoch" }
            epochs.beginLibraryIsolation(from.epoch, owners)
        }
        resume(marked)
    }

    /** Resumes only a durable, owner-bound intent. A legacy isolation is not a Room switch. */
    suspend fun recover(): Ready? = transitions.withLock {
        val pending = epochs.awaitLibraryPending()
        if (pending.isIsolating) return@withLock resume(pending)
        val stable = pending.stableEpoch()
        when (val current = room.state()) {
            LiveLibraryState.Unclassified -> null
            is Ready -> current.also { check(it.epoch == stable) { "Room and epoch store disagree" } }
            is LiveLibraryState.RowsSwitched -> error("Room switched rows without a pending epoch")
        }
    }

    private suspend fun resume(pending: DatasetPending): Ready {
        val fromEpoch = checkNotNull(pending.epoch) { "Missing source epoch" }
        val nextEpoch = checkNotNull(pending.isolationTarget) { "Missing replacement epoch" }
        check(fromEpoch != nextEpoch && fromEpoch.value.isNotBlank() && nextEpoch.value.isNotBlank()) {
            "Invalid isolation epochs"
        }
        val owners = checkNotNull(pending.libraryIsolation) { "No durable Room isolation intent" }
        val marked = DatasetAuthority.Isolating(fromEpoch, nextEpoch)
        val from = Ready(owner(owners.fromUid), fromEpoch)
        val to = Ready(owner(owners.toUid), nextEpoch)
        return LocalCommitGate.isolate {
            check(epochs.authorityOrNull() == marked) { "Isolation epoch changed" }
            val current = room.state()
            when (current) {
                from -> {
                    val switched = if (from.owner == LiveLibraryOwner.Guest) room.parkGuest(to, marked)
                    else room.restoreGuest(from, marked)
                    check(switched) { "Room refused the row switch; library was not cleared" }
                }
                LiveLibraryState.RowsSwitched(from, to) -> Unit // Never run the row move again.
                to -> Unit // Room ready committed; only epoch publication is left.
                else -> error("Room does not match the pending isolation")
            }
            if (current != to) check(room.finish(to)) { "Room refused to finish the isolation" }
            epochs.completeLibraryIsolation(marked, owners)
            to
        }
    }

    private fun DatasetPending.stableEpoch(): DatasetEpoch {
        val current = checkNotNull(epoch) { "Missing stable epoch" }
        check(!isIsolating && libraryIsolation == null && current.value.isNotBlank()) { "Dataset is not stable" }
        return current
    }

    private val LiveLibraryOwner.uidOrNull: String? get() = (this as? LiveLibraryOwner.Account)?.uid

    private fun owner(uid: String?): LiveLibraryOwner =
        uid?.let { LiveLibraryOwner.Account(it) } ?: LiveLibraryOwner.Guest

    private companion object {
        // Serialize the entire two-store protocol, including the marker write outside the gate.
        val transitions = Mutex()
    }
}

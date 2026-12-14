package com.aus.notelikeus.data.local

import androidx.room.immediateTransaction
import androidx.room.useWriterConnection
import com.aus.notelikeus.data.local.entity.GuestLibraryEntity
import com.aus.notelikeus.data.sync.DatasetAuthority
import com.aus.notelikeus.data.sync.DatasetEpoch

internal sealed interface LiveLibraryOwner {
    data object Guest : LiveLibraryOwner
    data class Account(val uid: String) : LiveLibraryOwner {
        init { require(uid.isNotBlank()) }
    }
}

internal sealed interface LiveLibraryState {
    data object Unclassified : LiveLibraryState
    data class Ready(val owner: LiveLibraryOwner, val epoch: DatasetEpoch) : LiveLibraryState

    /** The row move committed, but the coordinator has not finished the isolation. Not ready. */
    data class RowsSwitched(val from: Ready, val to: Ready) : LiveLibraryState
}

/**
 * Room primitives only. No auth, worker, or sync path consults this store yet.
 *
 * The eventual caller must start the durable [DatasetAuthority.Isolating] phase before switching
 * rows, perform the switch and cleanup under `LocalCommitGate.isolate`, and publish epoch completion
 * only after Room is ready. Both markers must agree before access; recovery must not run the old
 * unconditional wipe when rows have already switched. This store does not own non-Room state (e.g.
 * staged image bytes, pending work, sync preferences, reminders, or caches).
 */
internal class GuestLibraryStore(private val db: NotelikeusDatabase) {
    private val dao get() = db.guestLibraryDao

    suspend fun state(): LiveLibraryState = dao.get()?.let { row ->
        val from = ready(row.accountUid, row.epoch)
        row.nextEpoch?.let { LiveLibraryState.RowsSwitched(from, ready(row.nextAccountUid, it)) } ?: from
    } ?: LiveLibraryState.Unclassified

    /** A populated unclassified library requires a separate ownership decision, not a guess. */
    suspend fun claimEmptyLibrary(ready: LiveLibraryState.Ready): Boolean = inTransaction {
        if (dao.get() != null || !dao.isLiveLibraryEmpty() || !dao.isParkedLibraryEmpty()) return@inTransaction false
        require(ready.epoch.value.isNotBlank())
        dao.insert(ready.asRow())
        true
    }

    /** Copies the known guest library and removes it from the live tables in the same commit. */
    suspend fun parkGuest(incoming: LiveLibraryState.Ready, authority: DatasetAuthority.Isolating): Boolean {
        val from = authority.from ?: return false
        if (incoming.owner !is LiveLibraryOwner.Account || incoming.epoch != authority.next) return false
        return switchRows(LiveLibraryState.Ready(LiveLibraryOwner.Guest, from), incoming) {
            if (!dao.isParkedLibraryEmpty()) return@switchRows false
            dao.parkNotes()
            dao.parkLabels()
            dao.parkChecklist()
            dao.parkLabelLinks()
            db.noteDao.deleteAllChecklistItems()
            db.noteDao.deleteAllNoteLabelCrossRefs()
            db.noteDao.deleteAllNotes()
            db.labelDao.deleteAllLabels()
            true
        }
    }

    /** Refuses to replace account data: handling the departing library belongs to the caller. */
    suspend fun restoreGuest(departing: LiveLibraryState.Ready, authority: DatasetAuthority.Isolating): Boolean {
        if (departing.owner !is LiveLibraryOwner.Account || departing.epoch != authority.from) return false
        val incoming = LiveLibraryState.Ready(LiveLibraryOwner.Guest, authority.next)
        return switchRows(departing, incoming) {
            if (!dao.isLiveLibraryEmpty()) return@switchRows false
            dao.restoreNotes()
            dao.restoreLabels()
            dao.restoreChecklist()
            dao.restoreLabelLinks()
            dao.clearParkedLabelLinks()
            dao.clearParkedChecklist()
            dao.clearParkedLabels()
            dao.clearParkedNotes()
            true
        }
    }

    /** Called after the coordinator finishes other local cleanup, before publishing the new epoch. */
    suspend fun finish(expected: LiveLibraryState.Ready): Boolean = inTransaction {
        val current = state()
        if (current == expected) return@inTransaction true
        if (current !is LiveLibraryState.RowsSwitched || current.to != expected) return@inTransaction false
        dao.update(expected.asRow())
        true
    }

    private suspend fun switchRows(
        from: LiveLibraryState.Ready,
        to: LiveLibraryState.Ready,
        move: suspend () -> Boolean,
    ): Boolean = inTransaction {
        if (to.epoch == from.epoch || to.epoch.value.isBlank()) return@inTransaction false
        val switching = LiveLibraryState.RowsSwitched(from, to)
        val current = state()
        if (current == switching) return@inTransaction true
        if (current != from || !move()) return@inTransaction false
        dao.update(from.asRow().copy(nextAccountUid = to.accountUid, nextEpoch = to.epoch.value))
        true
    }

    private fun ready(uid: String?, epoch: String) = LiveLibraryState.Ready(
        uid?.let { LiveLibraryOwner.Account(it) } ?: LiveLibraryOwner.Guest,
        DatasetEpoch(epoch.also { check(it.isNotBlank()) }),
    )

    private val LiveLibraryState.Ready.accountUid get() = (owner as? LiveLibraryOwner.Account)?.uid

    private fun LiveLibraryState.Ready.asRow() = GuestLibraryEntity(accountUid = accountUid, epoch = epoch.value)

    private suspend fun <T> inTransaction(block: suspend () -> T): T =
        db.useWriterConnection { tx -> tx.immediateTransaction { block() } }
}

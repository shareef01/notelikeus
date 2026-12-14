package com.aus.notelikeus.data.local

import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.data.sync.ScheduledWorkOrigin
import com.aus.notelikeus.domain.repository.LocalCommitResult
import com.aus.notelikeus.domain.repository.LocalCommitToken
import kotlinx.coroutines.sync.withLock

/**
 * Opt-in fence for a Room library and its **same** epoch authority/coordinator. Unlike a restored
 * session or a stable queue epoch alone, only a confirmed Room owner at that epoch authorizes rows.
 * [rawOwner] must be an in-memory auth read: null means unresolved, [LiveLibraryOwner.Guest] means
 * confirmed signed out, and [LiveLibraryOwner.Account] carries the exact authenticated UID.
 * Never derive it from a sync checkpoint, the Room owner, or a previous session.
 *
 * Auth/recovery refreshes after startup or row replacement. Refresh does not classify legacy rows,
 * run recovery or change auth. The composition must serialize account boundaries, scope existing
 * caches/observers to their originating access, and not mix the legacy wipe with this protocol.
 */
internal class LibraryReadinessFence(
    private val room: GuestLibraryStore,
    private val epochs: DatasetEpochAuthority,
    private val rawOwner: () -> LiveLibraryOwner?,
) {
    class Access internal constructor(
        internal val library: LiveLibraryState.Ready,
        internal val generation: Long,
    ) {
        internal val accountUid: String? get() = (library.owner as? LiveLibraryOwner.Account)?.uid
    }

    @Volatile
    private var confirmed: Access? = null

    /** Read the marker under the gate, but never load the epoch store under it. */
    suspend fun refresh() {
        epochs.awaitAuthority()
        LocalCommitGate.mutex.withLock {
            val previous = confirmed
            confirmed = null
            val epoch = epochs.currentEpochOrNull() ?: return@withLock
            val ready = room.state() as? LiveLibraryState.Ready ?: return@withLock
            if (ready.epoch == epoch && epochs.currentEpochOrNull() == epoch) {
                val generation = LocalCommitGate.currentGeneration()
                confirmed = previous?.takeIf { it.library == ready && it.generation == generation }
                    ?: Access(ready, generation)
            }
        }
    }

    /** Capture before debouncing or suspending. Revalidate at the actual point of use. */
    fun capture(): Access? = confirmed?.takeIf(::isCurrent)

    /** Cloud sync must use a credential for the exact raw owner (never guest or unresolved). */
    fun captureForSync(credentialUid: String): Access? = capture()?.takeIf { it.accountUid == credentialUid }

    /** Queue this exact origin with a conditional epoch write outside the gate; never restamp it. */
    suspend fun schedulingOrigin(access: Access): ScheduledWorkOrigin? = LocalCommitGate.mutex.withLock {
        val uid = access.accountUid ?: return@withLock null
        if (!isCurrent(access)) return@withLock null
        ScheduledWorkOrigin(uid, access.library.epoch)
    }

    /** Refuse execution, not necessarily queue retention: null also covers temporarily unready auth. */
    suspend fun resolveScheduledOrigin(origin: ScheduledWorkOrigin): Access? = LocalCommitGate.mutex.withLock {
        val uid = origin.expectedUid ?: return@withLock null
        captureForSync(uid)?.takeIf { it.library.epoch == origin.datasetEpoch }
    }

    /** Grant one request using the originating credential, without holding the gate across network I/O. */
    suspend fun authorizeRemoteMutationStart(
        access: Access,
        credentialUid: String,
        mutationName: String,
    ): LocalCommitGate.RemoteMutationAuthorization? {
        if (access.accountUid != credentialUid) return null
        return LocalCommitGate.authorizeClassifiedRemoteMutationStart(
            LocalCommitToken(generation = access.generation, initiatingUid = credentialUid),
            mutationName,
        ) { isCurrent(access) }
    }

    /** Read a snapshot, then recheck before returning it; auth may publish while the DAO suspends. */
    suspend fun <T> readLocal(access: Access, block: suspend () -> T): LocalCommitResult<T> =
        LocalCommitGate.mutex.withLock {
            if (!isCurrent(access)) return@withLock LocalCommitResult.StaleGeneration
            val result = block()
            if (!isCurrent(access)) LocalCommitResult.StaleGeneration else LocalCommitResult.Applied(result)
        }

    /** Only finite local mutations here; never call back into the gate or perform network I/O. */
    suspend fun <T> commitLocal(access: Access, block: suspend () -> T): LocalCommitResult<T> =
        LocalCommitGate.mutex.withLock {
            if (!isCurrent(access)) LocalCommitResult.StaleGeneration
            else LocalCommitResult.Applied(block())
        }

    private fun isCurrent(access: Access): Boolean =
        confirmed === access &&
            rawOwner() == access.library.owner &&
            epochs.currentEpochOrNull() == access.library.epoch &&
            LocalCommitGate.currentGeneration() == access.generation
}

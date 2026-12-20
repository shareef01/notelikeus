package com.aus.notelikeus.data.guest

import androidx.room.immediateTransaction
import androidx.room.useWriterConnection
import com.aus.notelikeus.data.attachments.decodeAttachments
import com.aus.notelikeus.data.attachments.encodeAttachments
import com.aus.notelikeus.data.local.NoteIdAllocator
import com.aus.notelikeus.data.local.NotelikeusDatabase
import com.aus.notelikeus.data.local.dao.GuestLibraryDao
import com.aus.notelikeus.data.local.dao.LabelDao
import com.aus.notelikeus.data.local.dao.NoteDao
import com.aus.notelikeus.data.local.entity.ChecklistItemEntity
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.local.entity.NoteLabelCrossRef
import com.aus.notelikeus.data.local.entity.ParkedGuestChecklistItem
import com.aus.notelikeus.data.local.entity.ParkedGuestLabel
import com.aus.notelikeus.data.local.entity.ParkedGuestLabelLink
import com.aus.notelikeus.data.local.entity.ParkedGuestNote
import com.aus.notelikeus.domain.query.buildSearchText
import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.util.DateUtils
import kotlin.random.Random

/**
 * What a parked guest library contains, read in one place so the offer, the fingerprint and the
 * import copy all describe the same rows.
 */
internal data class ParkedGuestSnapshot(
    val notes: List<ParkedGuestNote>,
    val labels: List<ParkedGuestLabel>,
    val checklist: List<ParkedGuestChecklistItem>,
    val labelLinks: List<ParkedGuestLabelLink>,
) {
    val noteCount: Int get() = notes.size

    val pictureCount: Int
        get() = notes.sumOf { decodeAttachments(it.row.attachmentsJson).size }

    val noteIds: List<Long> get() = notes.map { it.row.id }

    /**
     * The contract's fingerprint: ids and edit times, plus picture ids. Sorted canonically so two
     * reads of the same guest set produce the same value, and a later guest note or edit produces a
     * new one (so the question is asked again).
     */
    val fingerprint: String
        get() {
            val lines = notes.map { parked ->
                val row = parked.row
                val pictures = decodeAttachments(row.attachmentsJson)
                    .map { it.id }
                    .sorted()
                    .joinToString(",")
                "${row.id}:${row.timestamp}:$pictures"
            }.sorted()
            return stableFingerprint(lines)
        }

    fun attachmentsByNote(): Map<Long, List<Attachment>> =
        notes.associate { it.row.id to decodeAttachments(it.row.attachmentsJson) }
}

/** The account-owned copy of guest pending bytes, prepared before the Room transaction. */
internal data class PreparedGuestAttachments(
    val byOldNoteId: Map<Long, List<Attachment>>,
    val stagedPendingByOldNoteId: Map<Long, List<String>>,
    val guestPendingToRelease: List<String>,
    val picturesImported: Int,
    val picturesSkipped: Int,
)

/** The durable result of one atomic import transaction. */
internal data class GuestImportCommit(
    val newNoteIds: List<Long>,
    val newIdByOldNoteId: Map<Long, Long>,
    val notesImported: Int,
    val picturesImported: Int,
    val picturesSkipped: Int,
)

/**
 * Room primitives for the guest-adoption protocol. Only the live tables and the already-present
 * `parked_guest_*` tables are used; the test-only `guest_library` marker protocol is deliberately
 * not mixed in (the legacy epoch/isolation protocol stays the single dataset authority).
 */
internal class GuestAdoptionRows(
    private val db: NotelikeusDatabase,
    private val noteDao: NoteDao,
    private val labelDao: LabelDao,
    private val guestDao: GuestLibraryDao,
    private val now: () -> Long = { DateUtils.currentTimeMillis() },
    private val random: Random = Random.Default,
) {
    suspend fun hasLiveRows(): Boolean = !guestDao.isLiveLibraryEmpty()

    suspend fun hasParkedRows(): Boolean = !guestDao.isParkedLibraryEmpty()

    suspend fun liveNoteIds(): List<Long> = guestDao.getLiveNoteIds()

    suspend fun parkedNoteIds(): List<Long> = guestDao.getParkedNoteIds()

    suspend fun parkedNoteCount(): Int = guestDao.parkedNoteCount()

    suspend fun hasAnyServerStampedLiveNote(): Boolean =
        noteDao.getAllNotesForBackup().any { it.note.serverUpdatedAt != null }

    suspend fun snapshotParked(): ParkedGuestSnapshot = ParkedGuestSnapshot(
        notes = guestDao.getParkedNotes(),
        labels = guestDao.getParkedLabels(),
        checklist = guestDao.getParkedChecklist(),
        labelLinks = guestDao.getParkedLabelLinks(),
    )

    /** Live notes whose future reminder alarms should be armed for the current owner. */
    suspend fun activeLiveReminders(nowMillis: Long = now()): List<Pair<Long, Long>> =
        noteDao.getNotesWithActiveReminders(nowMillis).mapNotNull { noteWithLabels ->
            val row = noteWithLabels.note
            val timestamp = row.reminderTimestamp ?: return@mapNotNull null
            row.id to timestamp
        }

    /** Future, active reminders among a specific set of note ids (used after an import copy). */
    suspend fun activeRemindersAmong(noteIds: List<Long>, nowMillis: Long = now()): List<Pair<Long, Long>> =
        noteIds.mapNotNull { noteId ->
            val row = noteDao.getNoteById(noteId)?.note ?: return@mapNotNull null
            val timestamp = row.reminderTimestamp ?: return@mapNotNull null
            if (row.isTrashed || row.isArchived || timestamp <= nowMillis) null else noteId to timestamp
        }

    /**
     * Moves the live guest library into the parked tables in one transaction. Idempotent: a
     * retry after the move sees the live tables empty and leaves the parked rows alone.
     */
    suspend fun parkLiveAsGuest() = inTransaction {
        val liveEmpty = guestDao.isLiveLibraryEmpty()
        val parkedEmpty = guestDao.isParkedLibraryEmpty()
        when {
            liveEmpty -> Unit
            parkedEmpty -> {
                guestDao.parkNotes()
                guestDao.parkLabels()
                guestDao.parkChecklist()
                guestDao.parkLabelLinks()
                deleteLiveRows()
            }
            else -> error("Both the live and parked guest libraries hold rows; refusing to merge them")
        }
    }

    /**
     * Replaces the live library with the parked guest rows in one transaction. The departing
     * account rows are expected to have been sealed/discarded by the caller; this is the atomic
     * switch that makes recovery skip the row move after a crash.
     */
    suspend fun restoreParkedAsGuest() = inTransaction {
        deleteLiveRows()
        if (!guestDao.isParkedLibraryEmpty()) {
            guestDao.restoreNotes()
            guestDao.restoreLabels()
            guestDao.restoreChecklist()
            guestDao.restoreLabelLinks()
            guestDao.clearParkedLabelLinks()
            guestDao.clearParkedChecklist()
            guestDao.clearParkedLabels()
            guestDao.clearParkedNotes()
        }
    }

    /** Evacuates the live account rows while leaving parked guest rows untouched. */
    suspend fun wipeLiveAccountRows() = inTransaction {
        deleteLiveRows()
    }

    /**
     * Copies the parked guest library into the live account library as new notes in one
     * transaction, then removes the parked rows in that same commit.
     *
     * Returns null without changing anything when the parked fingerprint no longer matches
     * [expectedFingerprint] (the guest set changed after the offer was presented). Notes receive
     * fresh ids, so unrelated account rows are never overwritten; labels are matched by name.
     * Attachments arrive already prepared under the account's staging namespace.
     */
    @Suppress("LongMethod") // one atomic transaction: mapping, insert, checklist/link fan-out and parked clear
    suspend fun importParkedIntoAccount(
        expectedFingerprint: String,
        prepared: PreparedGuestAttachments,
    ): GuestImportCommit? = inTransaction {
        val snapshot = snapshotParked()
        if (snapshot.fingerprint != expectedFingerprint) return@inTransaction null

        val labelsByName = labelDao.getAllLabelsOnce()
            .associateByTo(mutableMapOf()) { normalizeLabelName(it.name) }
        val labelsById = labelsByName.values.associateByTo(mutableMapOf()) { it.id }
        val mappedLabelIdByOldId = mutableMapOf<Long, Long>()
        for (parkedLabel in snapshot.labels) {
            val raw = parkedLabel.row.name
            val name = raw.trim().ifBlank { raw }
            val key = normalizeLabelName(name)
            val resolved = labelsByName[key] ?: run {
                val insertedId = labelDao.insertLabel(LabelEntity(name = name))
                LabelEntity(id = insertedId, name = name).also {
                    labelsByName[key] = it
                    labelsById[insertedId] = it
                }
            }
            mappedLabelIdByOldId[parkedLabel.row.id] = resolved.id
        }

        val linksByNote = snapshot.labelLinks.groupBy { it.row.noteId }
        val checklistByNote = snapshot.checklist.groupBy { it.row.noteId }
        val allocated = mutableSetOf<Long>()
        val newIdByOldId = mutableMapOf<Long, Long>()
        val newNoteIds = mutableListOf<Long>()
        for (parked in snapshot.notes) {
            val oldId = parked.row.id
            val newId = NoteIdAllocator.next(now(), random) { candidate ->
                candidate in allocated || noteDao.getNoteById(candidate) != null
            }
            allocated.add(newId)
            newIdByOldId[oldId] = newId
            newNoteIds.add(newId)

            val mappedLabelIds = linksByNote[oldId].orEmpty()
                .mapNotNull { mappedLabelIdByOldId[it.row.labelId] }
                .distinct()
            val mappedLabels = mappedLabelIds.mapNotNull { labelsById[it] }
            val checklist = checklistByNote[oldId].orEmpty()
                .sortedWith(compareBy({ it.row.position }, { it.row.id }))
                .map {
                    ChecklistItemEntity(
                        id = 0L,
                        noteId = newId,
                        text = it.row.text,
                        isChecked = it.row.isChecked,
                        position = it.row.position,
                    )
                }
            val attachments = prepared.byOldNoteId[oldId].orEmpty()
                .map { it.copy(noteId = newId) }
            val row = parked.row
            val entity = NoteEntity(
                id = newId,
                title = row.title,
                content = row.content,
                timestamp = row.timestamp,
                color = row.color,
                isPinned = row.isPinned,
                isArchived = row.isArchived,
                isTrashed = row.isTrashed,
                position = row.position,
                isLocked = row.isLocked,
                reminderTimestamp = row.reminderTimestamp,
                // Guest rows were never synced; a stale server stamp would make the first upload
                // look like an already-confirmed revision.
                serverUpdatedAt = null,
                searchText = buildSearchText(
                    title = row.title,
                    content = row.content,
                    checklistTexts = checklist.map { it.text },
                    labelNames = mappedLabels.map { it.name },
                ),
                attachmentsJson = encodeAttachments(attachments),
            )
            noteDao.insertNote(entity)
            for (labelId in mappedLabelIds) {
                noteDao.insertNoteLabelCrossRef(NoteLabelCrossRef(noteId = newId, labelId = labelId))
            }
            for (item in checklist) {
                noteDao.insertChecklistItem(item)
            }
        }

        guestDao.clearParkedLabelLinks()
        guestDao.clearParkedChecklist()
        guestDao.clearParkedLabels()
        guestDao.clearParkedNotes()
        GuestImportCommit(
            newNoteIds = newNoteIds,
            newIdByOldNoteId = newIdByOldId,
            notesImported = newNoteIds.size,
            picturesImported = prepared.picturesImported,
            picturesSkipped = prepared.picturesSkipped,
        )
    }

    private suspend fun deleteLiveRows() {
        noteDao.deleteAllChecklistItems()
        noteDao.deleteAllNoteLabelCrossRefs()
        noteDao.deleteAllNotes()
        labelDao.deleteAllLabels()
    }

    private suspend fun <T> inTransaction(block: suspend () -> T): T =
        db.useWriterConnection { transactor -> transactor.immediateTransaction { block() } }
}

internal fun normalizeLabelName(name: String): String = name.trim().lowercase()

/**
 * FNV-1a 64 over the canonical guest-set lines. Not a security primitive: the input is a short
 * deterministic list of local ids/timestamps, and the value only needs to change when the set does
 * and stay stable across processes. Short enough to keep the per-account decision map compact.
 */
internal fun stableFingerprint(lines: List<String>): String {
    var hash = FNV_OFFSET_BASIS
    for (line in lines) {
        for (char in line) {
            hash = hash xor char.code.toLong()
            hash *= FNV_PRIME
        }
        hash = hash xor 0x1fL
        hash *= FNV_PRIME
    }
    return hash.toULong().toString(16).padStart(16, '0')
}

private const val FNV_OFFSET_BASIS = -3750763034362895579L
private const val FNV_PRIME = 1099511628211L

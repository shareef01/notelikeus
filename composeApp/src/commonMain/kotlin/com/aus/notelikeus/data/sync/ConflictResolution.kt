package com.aus.notelikeus.data.sync

import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.domain.model.Note

/**
 * Concurrent-edit preservation — the Kotlin twin of the web client's `conflictResolution.ts`.
 *
 * The server's revision check stops a stale upload from overwriting a newer cloud copy, but it does
 * not say what happens to the stale side. [NoteSyncEngine.downloadAllNotes] used to answer "the cloud
 * wins" and write the cloud copy over the local row even when that row held an edit this device had
 * never uploaded, so two devices editing the same note offline lost whichever edit synced second.
 *
 * The rule now: when the cloud moved on (or deleted the note) *and* this device holds an unsynced
 * authored edit that differs, the cloud copy keeps the original id and the local edit is re-homed
 * under a new id as a "conflicted copy", which uploads like any new note. Nothing is merged and
 * nothing is discarded.
 *
 * "Unsynced edit" is measured against [NoteSyncStateStore.syncedTimestampById]: the client
 * timestamp of the version last known identical to the cloud's. Every local edit re-stamps the row,
 * so a different timestamp means an edit. Equality, not ordering: a skewed clock cannot fake one.
 */
internal object ConflictResolution {
    const val COPY_SUFFIX = " (conflicted copy)"
    const val BLANK_COPY_TITLE = "Conflicted copy"

    /** `validate_note_payload` rejects longer titles; a copy that can never upload is not preserved. */
    private const val MAX_TITLE_LENGTH = 2000

    /**
     * Exact with a baseline. Without one (state from before baselines existed) it falls back to
     * "edited after the last server stamp the row saw", which trusts the clock — one redundant copy is
     * the cost of a mistake there, lost text the cost of the opposite one. A row never stamped and
     * without a baseline has nothing to measure against and is not treated as edited: it is either
     * local-only, or an upload whose result never landed, which [authoredContentEqual] covers.
     */
    fun isLocallyEdited(local: Note, syncedTimestamp: Long?): Boolean {
        if (syncedTimestamp != null) return local.timestamp != syncedTimestamp
        val stamp = local.serverUpdatedAt ?: return false
        return local.timestamp > stamp
    }

    /**
     * Whether [local] holds anything the cloud has not confirmed: an edit since the synced baseline
     * ([isLocallyEdited]), or a note that has never been uploaded at all (no server stamp, no
     * baseline). Drives the editor's "Sync pending" footer, not any sync decision.
     */
    fun awaitsUpload(local: Note, syncedTimestamp: Long?): Boolean =
        (local.serverUpdatedAt == null && syncedTimestamp == null) || isLocallyEdited(local, syncedTimestamp)

    /**
     * Same words: title, body, labels and checklist. Pin, colour, order, archive state and reminders
     * are not worth a duplicate note; attachments are not carried by a cloud record at all.
     */
    fun authoredContentEqual(a: Note, b: Note): Boolean =
        a.title == b.title &&
            a.content == b.content &&
            a.labels.map { it.name }.sorted() == b.labels.map { it.name }.sorted() &&
            a.checklist.sortedBy { it.position }.map { it.isChecked to it.text } ==
            b.checklist.sortedBy { it.position }.map { it.isChecked to it.text }

    /** A note's flags: everything a user changes that is not its words (SDI-03). */
    data class NoteFlags(
        val isPinned: Boolean,
        val color: Int,
        val isArchived: Boolean,
        val isTrashed: Boolean,
        val reminderTimestamp: Long?,
    ) {
        fun applyTo(note: Note): Note = note.copy(
            isPinned = isPinned,
            color = color,
            isArchived = isArchived,
            isTrashed = isTrashed,
            reminderTimestamp = reminderTimestamp,
        )

        companion object {
            fun of(note: Note) = NoteFlags(
                isPinned = note.isPinned,
                color = note.color,
                isArchived = note.isArchived,
                isTrashed = note.isTrashed,
                reminderTimestamp = note.reminderTimestamp,
            )
        }
    }

    /**
     * What this device and the cloud last agreed a note was: its words' digest and its flags. Recorded
     * with the synced baseline, and used only to tell which side changed what when they next disagree.
     * Stored encoded ([encode]) beside the baseline timestamps; not a secret (see [authoredContentDigest]).
     */
    data class SyncedBase(val digest: String, val flags: NoteFlags) {
        fun encode(): String = listOf(
            "b1",
            digest,
            if (flags.isPinned) "1" else "0",
            flags.color.toString(),
            if (flags.isArchived) "1" else "0",
            if (flags.isTrashed) "1" else "0",
            flags.reminderTimestamp?.toString() ?: "",
        ).joinToString("|")

        companion object {
            fun of(note: Note) = SyncedBase(authoredContentDigest(note), NoteFlags.of(note))

            /** Null for anything this build did not write: the note then resolves by the older rule. */
            fun decode(encoded: String): SyncedBase? {
                val parts = encoded.split("|")
                if (parts.size != 7 || parts[0] != "b1") return null
                val color = parts[3].toIntOrNull() ?: return null
                val reminder = if (parts[6].isEmpty()) null else parts[6].toLongOrNull() ?: return null
                val flags = NoteFlags(
                    isPinned = parts[2] == "1",
                    color = color,
                    isArchived = parts[4] == "1",
                    isTrashed = parts[5] == "1",
                    reminderTimestamp = reminder,
                )
                return SyncedBase(parts[1], flags)
            }
        }
    }

    /** Each flag from [local] when it changed here since [base], otherwise from [cloud]. */
    fun mergeNoteFlags(local: NoteFlags, base: NoteFlags, cloud: NoteFlags): NoteFlags {
        fun <T> pick(l: T, b: T, c: T): T = if (l != b) l else c
        return NoteFlags(
            isPinned = pick(local.isPinned, base.isPinned, cloud.isPinned),
            color = pick(local.color, base.color, cloud.color),
            isArchived = pick(local.isArchived, base.isArchived, cloud.isArchived),
            isTrashed = pick(local.isTrashed, base.isTrashed, cloud.isTrashed),
            reminderTimestamp = pick(local.reminderTimestamp, base.reminderTimestamp, cloud.reminderTimestamp),
        )
    }

    /** How an unconfirmed local version meets the cloud's newer one. */
    sealed interface CloudMerge {
        /** The cloud's version is the answer as it is. */
        data object Accept : CloudMerge

        /** Both sides changed the words differently: the local words become a conflicted copy. */
        data object Fork : CloudMerge

        /** Both sides changed different things: [note] holds both and must be uploaded. */
        data class Merged(val note: Note) : CloudMerge
    }

    /**
     * Combines [local] (unconfirmed) with [cloud] (the cloud's newer version) against [base], the
     * version both last agreed on: the same rule as Rust `conflict::merge_with_cloud` and the web's
     * `mergeWithCloud`, pinned by `contracts/sync/scenarios.json`. Words: whichever side changed them,
     * a fork only when both changed them differently. Flags: each from the side that changed it, this
     * device's value when both did. Everything else is the cloud's.
     */
    fun mergeWithCloud(local: Note, cloud: Note, base: SyncedBase): CloudMerge {
        val wordsEqual = authoredContentEqual(local, cloud)
        val localWordsChanged = authoredContentDigest(local) != base.digest
        val cloudWordsChanged = authoredContentDigest(cloud) != base.digest
        if (!wordsEqual && localWordsChanged && cloudWordsChanged) return CloudMerge.Fork
        val flags = mergeNoteFlags(NoteFlags.of(local), base.flags, NoteFlags.of(cloud))
        val words = if (localWordsChanged && !cloudWordsChanged) {
            cloud.copy(title = local.title, content = local.content, labels = local.labels, checklist = local.checklist)
        } else {
            cloud
        }
        val merged = flags.applyTo(words)
        return if (authoredContentEqual(merged, cloud) && flags == NoteFlags.of(cloud)) {
            CloudMerge.Accept
        } else {
            CloudMerge.Merged(merged)
        }
    }

    /** What an inbound cloud version may do to the local row. Pinned by `contracts/sync/inbound-resolution.json`. */
    enum class InboundAction {
        /** Write the cloud version (a no-op when identical). */
        ACCEPT,

        /** Keep the local row; it is newer or a pending edit on the current revision, and is pushed. */
        KEEP_LOCAL,

        /** Re-home the local words as a conflicted copy, then write the cloud version. */
        FORK,
    }

    /**
     * The download's decision for one cloud record, shared by [NoteSyncEngine] and the contract test.
     *
     * @param cloudWinsByStamp [NoteSyncEngine.cloudWinsConflict] for this pair: whether the server
     *   stamps (and, on a tie, the client clocks) favour the cloud copy.
     */
    fun decide(local: Note?, syncedTimestamp: Long?, cloud: Note, cloudWinsByStamp: Boolean): InboundAction {
        if (local == null) return InboundAction.ACCEPT
        val edited = isLocallyEdited(local, syncedTimestamp)
        // The edit sits on exactly the revision the cloud still holds: pending, not conflicting,
        // whatever the two client clocks say about each other.
        if (edited && cloud.serverUpdatedAt != null && cloud.serverUpdatedAt == local.serverUpdatedAt) {
            return InboundAction.KEEP_LOCAL
        }
        if (!cloudWinsByStamp) return InboundAction.KEEP_LOCAL
        return if (edited && !authoredContentEqual(local, cloud)) InboundAction.FORK else InboundAction.ACCEPT
    }

    /**
     * A short fingerprint of a note's words (the fields [authoredContentEqual] compares), recorded
     * when a note is deleted so a later download can tell whether the cloud copy still says exactly
     * what the user deleted (AU-07). The same 53-bit hash (cyrb53) and key as the web client's
     * `authoredContentDigest`, so the two agree on any note; not a secret and not reversible.
     */
    fun authoredContentDigest(note: Note): String = authoredContentDigest(
        title = note.title,
        content = note.content,
        checklist = note.checklist.map { Triple(it.position, it.isChecked, it.text) },
        labels = note.labels.map { it.name },
    )

    /** [authoredContentDigest] from raw fields, for a cloud record whose labels are not resolved. */
    fun authoredContentDigest(
        title: String,
        content: String,
        checklist: List<Triple<Int, Boolean, String>>,
        labels: List<String>,
    ): String {
        // Lengths are UTF-16 code units on Kotlin/JVM and JavaScript, including surrogate pairs.
        val key = buildString {
            append("v2|")
            appendFramed(title)
            appendFramed(content)
            append(checklist.size).append(':')
            for (item in checklist.sortedBy { it.first }) {
                append(if (item.second) '1' else '0')
                appendFramed(item.third)
            }
            append(labels.size).append(':')
            for (label in labels.sorted()) appendFramed(label)
        }
        // Int arithmetic wraps exactly like JavaScript's Math.imul; ushr is >>>.
        var h1 = 0xdeadbeef.toInt()
        var h2 = 0x41c6ce57
        for (ch in key) {
            val c = ch.code
            h1 = (h1 xor c) * -1640531535 // 2654435761
            h2 = (h2 xor c) * 1597334677
        }
        h1 = ((h1 xor (h1 ushr 16)) * -2048144789) xor ((h2 xor (h2 ushr 13)) * -1028477387)
        h2 = ((h2 xor (h2 ushr 16)) * -2048144789) xor ((h1 xor (h1 ushr 13)) * -1028477387)
        val value = 4294967296L * (2097151L and h2.toLong()) + (h1.toLong() and 0xffffffffL)
        return "v2:" + value.toString(36)
    }

    private fun StringBuilder.appendFramed(value: String) {
        append(value.length).append(':').append(value)
    }

    /** Whether [title] is one a conflict resolution wrote (every client writes the same suffix). */
    fun isConflictedCopyTitle(title: String): Boolean =
        title == BLANK_COPY_TITLE || title.endsWith(COPY_SUFFIX)

    /**
     * A new, never-synced note carrying [local]'s words. Room assigns the id on insert.
     *
     * [attachments] are the copy's own: attachment rows and R2 objects are keyed by the original
     * note id and stay with it, so only images re-staged for the copy under new ids
     * ([com.aus.notelikeus.data.attachments.AttachmentSyncService.stageForCopy]) may come along.
     */
    fun conflictedCopyOf(local: Note, attachments: List<Attachment> = emptyList()): Note {
        val title = if (local.title.isBlank()) {
            BLANK_COPY_TITLE
        } else {
            local.title.take(MAX_TITLE_LENGTH - COPY_SUFFIX.length) + COPY_SUFFIX
        }
        return local.copy(
            id = null,
            title = title,
            serverUpdatedAt = null,
            attachments = attachments,
            checklist = local.checklist.map { it.copy(id = null) },
            searchText = null,
        )
    }
}

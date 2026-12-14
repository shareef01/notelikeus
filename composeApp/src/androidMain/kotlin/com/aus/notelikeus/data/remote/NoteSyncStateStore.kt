package com.aus.notelikeus.data.remote

import android.content.Context
import android.content.SharedPreferences
import com.aus.notelikeus.data.sync.NoteSyncStateStore
import org.json.JSONObject

/**
 * Android SharedPreferences implementation of [NoteSyncStateStore].
 *
 * Tombstone timestamps align with cloud `users/{uid}/tombstones/{id}.deletedAt`.
 */
class SharedPrefsNoteSyncStateStore(
    context: Context
) : NoteSyncStateStore {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    @Volatile private var signOutPending = prefs.getBoolean(KEY_SIGN_OUT_PENDING, false)

    override fun markDeleted(noteId: Long, deletedAt: Long, baselineRevision: Long?) {
        val editor = prefs.edit()

        val map = deletedAtById().toMutableMap()
        if (noteId !in map) {
            map[noteId] = deletedAt
            val obj = JSONObject()
            for ((id, dAt) in map) {
                obj.put(id.toString(), dAt)
            }
            editor.putString(KEY_DELETED_JSON, obj.toString())
        }

        if (baselineRevision != null) {
            val revMap = baselineDeleteRevisionById().toMutableMap()
            revMap[noteId] = baselineRevision
            val revObj = JSONObject()
            for ((id, rev) in revMap) {
                revObj.put(id.toString(), rev)
            }
            editor.putString(KEY_BASELINE_DELETE_REVISIONS, revObj.toString())
        }

        editor.apply()
    }

    override fun mergeDeleted(entries: Map<Long, Long>) {
        val map = deletedAtById().toMutableMap()
        var changed = false
        for ((id, deletedAt) in entries) {
            val existing = map[id]
            if (existing == null || deletedAt < existing) {
                map[id] = deletedAt
                changed = true
            }
        }
        if (changed) writeDeletedMap(map)
    }

    override fun isDeleted(noteId: Long): Boolean = noteId in deletedAtById()

    override fun deletedIds(): Set<Long> = deletedAtById().keys

    override fun deletedAtById(): Map<Long, Long> {
        val json = prefs.getString(KEY_DELETED_JSON, null)
        if (json.isNullOrBlank()) {
            // Migrate legacy string-set tombstones (no timestamps).
            val legacy = prefs.getStringSet(KEY_DELETED, emptySet()).orEmpty()
            if (legacy.isEmpty()) return emptyMap()
            val now = System.currentTimeMillis()
            val migrated = legacy.mapNotNull { it.toLongOrNull()?.let { id -> id to now } }.toMap()
            writeDeletedMap(migrated)
            prefs.edit().remove(KEY_DELETED).apply()
            return migrated
        }
        return runCatching {
            val obj = JSONObject(json)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val id = key.toLongOrNull() ?: continue
                    put(id, obj.optLong(key, System.currentTimeMillis()))
                }
            }
        }.getOrDefault(emptyMap())
    }

    /** Removes local tombstones older than [maxAgeMs]; returns pruned ids. */
    override fun pruneExpired(maxAgeMs: Long, now: Long): Set<Long> {
        val map = deletedAtById().toMutableMap()
        val pruned = mutableSetOf<Long>()
        val iterator = map.entries.iterator()
        while (iterator.hasNext()) {
            val (id, deletedAt) = iterator.next()
            if (now - deletedAt >= maxAgeMs) {
                iterator.remove()
                pruned.add(id)
            }
        }
        if (pruned.isNotEmpty()) writeDeletedMap(map)
        return pruned
    }

    override fun clearDeleted(ids: Collection<Long>) {
        if (ids.isEmpty()) return
        val map = deletedAtById().toMutableMap()
        var changed = false
        for (id in ids) {
            if (map.remove(id) != null) changed = true
        }
        if (changed) writeDeletedMap(map)
    }

    /**
     * Notes brought back by an undo of a permanent delete, held until the cloud tombstone is
     * confirmed gone. Without this, a restore whose sync work exhausts its retries leaves the
     * cloud tombstone in place, and the next [mergeDeleted] re-imports it and the note is purged
     * again — so the marker survives process death and every sync re-attempts the cleanup.
     */
    override fun markRestored(noteId: Long) {
        val ids = restoredIds().toMutableSet()
        if (ids.add(noteId)) writeRestored(ids)
    }

    override fun restoredIds(): Set<Long> =
        prefs.getStringSet(KEY_RESTORED, emptySet())
            .orEmpty()
            .mapNotNull { it.toLongOrNull() }
            .toSet()

    override fun clearRestored(ids: Collection<Long>) {
        if (ids.isEmpty()) return
        val current = restoredIds().toMutableSet()
        if (current.removeAll(ids.toSet())) writeRestored(current)
    }

    override fun markRecommitNeeded(noteId: Long) {
        val ids = recommitNeededIds().toMutableSet()
        if (ids.add(noteId)) writeLongSet(KEY_RECOMMIT_NEEDED, ids)
    }

    override fun recommitNeededIds(): Set<Long> =
        prefs.getStringSet(KEY_RECOMMIT_NEEDED, emptySet())
            .orEmpty()
            .mapNotNull { it.toLongOrNull() }
            .toSet()

    override fun clearRecommitNeeded(ids: Collection<Long>) {
        if (ids.isEmpty()) return
        val current = recommitNeededIds().toMutableSet()
        if (current.removeAll(ids.toSet())) writeLongSet(KEY_RECOMMIT_NEEDED, current)
    }

    override fun markPendingAttachmentGc(noteId: Long, attachmentIds: Collection<String>) {
        val map = pendingAttachmentGcEntries().mapValues { it.value.toMutableSet() }.toMutableMap()
        map.getOrPut(noteId) { mutableSetOf() }.addAll(attachmentIds)
        writePendingGc(map)
    }

    override fun pendingAttachmentGcIds(): Set<Long> = pendingAttachmentGcEntries().keys

    override fun pendingAttachmentGcEntries(): Map<Long, Set<String>> {
        val json = prefs.getString(KEY_PENDING_ATTACHMENT_GC, null) ?: return emptyMap()
        return runCatching {
            val obj = JSONObject(json)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val id = key.toLongOrNull() ?: continue
                    val array = obj.optJSONArray(key)
                    val ids = buildSet {
                        if (array != null) {
                            for (i in 0 until array.length()) add(array.optString(i))
                        }
                    }
                    put(id, ids)
                }
            }
        }.getOrDefault(emptyMap())
    }

    override fun clearPendingAttachmentGc(noteId: Long) {
        val map = pendingAttachmentGcEntries().toMutableMap()
        if (map.remove(noteId) != null) writePendingGc(map)
    }

    private fun writePendingGc(map: Map<Long, Set<String>>) {
        val obj = JSONObject()
        for ((id, attachmentIds) in map) {
            obj.put(id.toString(), org.json.JSONArray(attachmentIds.toList()))
        }
        prefs.edit().putString(KEY_PENDING_ATTACHMENT_GC, obj.toString()).apply()
    }

    private fun writeRestored(ids: Set<Long>) = writeLongSet(KEY_RESTORED, ids)

    private fun writeLongSet(key: String, ids: Set<Long>) {
        prefs.edit().putStringSet(key, ids.map { it.toString() }.toSet()).apply()
    }

    /**
     * High-water mark (note timestamp) up to which the periodic reconciliation worker has already
     * pushed local changes. It lets that worker re-check only notes changed since, instead of
     * reading the whole cloud collection every cycle.
     */
    override fun lastReconciledAt(): Long = prefs.getLong(KEY_LAST_RECONCILED, 0L)

    override fun markReconciled(at: Long) {
        prefs.edit().putLong(KEY_LAST_RECONCILED, at).apply()
    }

    override fun knownCloudIds(): Set<Long> =
        prefs.getStringSet(KEY_KNOWN_CLOUD, emptySet())
            .orEmpty()
            .mapNotNull { it.toLongOrNull() }
            .toSet()

    override fun setKnownCloudIds(ids: Set<Long>) {
        prefs.edit().putStringSet(KEY_KNOWN_CLOUD, ids.map { it.toString() }.toSet()).apply()
    }

    override fun knownServerRevisionById(): Map<Long, Long> = readLongMap(KEY_KNOWN_SERVER_REVISIONS)

    override fun updateKnownServerRevision(noteId: Long, revision: Long) {
        val map = knownServerRevisionById().toMutableMap()
        map[noteId] = revision
        writeLongMap(KEY_KNOWN_SERVER_REVISIONS, map)
    }

    override fun updateKnownServerRevisions(revisions: Map<Long, Long>) {
        val map = knownServerRevisionById().toMutableMap()
        map.putAll(revisions)
        writeLongMap(KEY_KNOWN_SERVER_REVISIONS, map)
    }

    override fun clearKnownServerRevisions(noteIds: Collection<Long>) {
        if (noteIds.isEmpty()) return
        val map = knownServerRevisionById().toMutableMap()
        var changed = false
        for (id in noteIds) {
            if (map.remove(id) != null) changed = true
        }
        if (changed) writeLongMap(KEY_KNOWN_SERVER_REVISIONS, map)
    }

    override fun syncedTimestampById(): Map<Long, Long> = readLongMap(KEY_SYNCED_TIMESTAMPS)

    override fun updateSyncedTimestamps(timestamps: Map<Long, Long>) {
        if (timestamps.isEmpty()) return
        val map = syncedTimestampById().toMutableMap()
        map.putAll(timestamps)
        writeLongMap(KEY_SYNCED_TIMESTAMPS, map)
    }

    override fun clearSyncedTimestamps(noteIds: Collection<Long>) {
        if (noteIds.isEmpty()) return
        val map = syncedTimestampById().toMutableMap()
        var changed = false
        for (id in noteIds) {
            if (map.remove(id) != null) changed = true
        }
        if (changed) writeLongMap(KEY_SYNCED_TIMESTAMPS, map)
    }

    override fun syncedBaseById(): Map<Long, String> = readStringMap(KEY_SYNCED_BASES)

    override fun updateSyncedBases(bases: Map<Long, String>) {
        if (bases.isEmpty()) return
        writeStringMap(KEY_SYNCED_BASES, syncedBaseById() + bases)
    }

    override fun clearSyncedBases(noteIds: Collection<Long>) {
        if (noteIds.isEmpty()) return
        val current = syncedBaseById()
        val next = current - noteIds.toSet()
        if (next.size != current.size) writeStringMap(KEY_SYNCED_BASES, next)
    }

    private fun readStringMap(key: String): Map<Long, String> {
        val json = prefs.getString(key, null)
        if (json.isNullOrBlank()) return emptyMap()
        return runCatching {
            val obj = JSONObject(json)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val name = keys.next()
                    val id = name.toLongOrNull() ?: continue
                    val value = obj.optString(name)
                    if (value.isNotEmpty()) put(id, value)
                }
            }
        }.getOrDefault(emptyMap())
    }

    private fun writeStringMap(key: String, map: Map<Long, String>) {
        val obj = JSONObject()
        for ((id, value) in map) obj.put(id.toString(), value)
        prefs.edit().putString(key, obj.toString()).apply()
    }

    override fun deletedDigestById(): Map<Long, String> {
        val json = prefs.getString(KEY_DELETED_DIGESTS, null)
        if (json.isNullOrBlank()) return emptyMap()
        return runCatching {
            val obj = JSONObject(json)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val name = keys.next()
                    val id = name.toLongOrNull() ?: continue
                    val value = obj.optString(name)
                    if (value.isNotEmpty()) put(id, value)
                }
            }
        }.getOrDefault(emptyMap())
    }

    override fun setDeletedDigest(noteId: Long, digest: String) {
        writeDigests(deletedDigestById() + (noteId to digest))
    }

    override fun clearDeletedDigests(noteIds: Collection<Long>) {
        if (noteIds.isEmpty()) return
        val current = deletedDigestById()
        val next = current - noteIds.toSet()
        if (next.size != current.size) writeDigests(next)
    }

    private fun writeDigests(map: Map<Long, String>) {
        val obj = JSONObject()
        for ((id, value) in map) obj.put(id.toString(), value)
        prefs.edit().putString(KEY_DELETED_DIGESTS, obj.toString()).apply()
    }

    override fun baselineDeleteRevisionById(): Map<Long, Long> = readLongMap(KEY_BASELINE_DELETE_REVISIONS)

    override fun setBaselineDeleteRevision(noteId: Long, revision: Long) {
        val map = baselineDeleteRevisionById().toMutableMap()
        map[noteId] = revision
        writeLongMap(KEY_BASELINE_DELETE_REVISIONS, map)
    }

    override fun clearBaselineDeleteRevision(noteId: Long) {
        val map = baselineDeleteRevisionById().toMutableMap()
        if (map.remove(noteId) != null) {
            writeLongMap(KEY_BASELINE_DELETE_REVISIONS, map)
        }
    }

    override fun isSignOutPending(): Boolean = signOutPending

    @Synchronized
    override fun setSignOutPending(pending: Boolean) {
        val editor = prefs.edit()
        if (pending) editor.putBoolean(KEY_SIGN_OUT_PENDING, true) else editor.remove(KEY_SIGN_OUT_PENDING)
        check(editor.commit()) {
            "Could not persist the sign-out intent"
        }
        signOutPending = pending
    }

    override fun lastMergedUserId(): String? =
        prefs.getString(KEY_LAST_MERGED_USER_ID, null)?.takeIf { it.isNotBlank() }

    override fun setLastMergedUserId(userId: String) {
        prefs.edit().putString(KEY_LAST_MERGED_USER_ID, userId).apply()
    }

    // Both wipe keys live in the same preferences file, so clear() removes them with everything
    // else this store owns. A fresh sign-in therefore starts unacknowledged and unblocked, which is
    // what makes the first sync after it re-detect a wipe instead of trusting a stale number.
    override fun wipeGeneration(): Long = prefs.getLong(KEY_WIPE_GENERATION, 0L)

    override fun setWipeGeneration(generation: Long) {
        prefs.edit().putLong(KEY_WIPE_GENERATION, generation).apply()
    }

    override fun uploadsBlockedAfterCloudWipe(): Boolean =
        prefs.getBoolean(KEY_WIPE_UPLOADS_BLOCKED, false)

    override fun blockUploadsAfterCloudWipe() {
        prefs.edit().putBoolean(KEY_WIPE_UPLOADS_BLOCKED, true).apply()
    }

    override fun allowUploadsAfterCloudWipe() {
        prefs.edit().putBoolean(KEY_WIPE_UPLOADS_BLOCKED, false).apply()
    }

    @Synchronized
    override fun clear() {
        // A sync-state reset must not erase the intent before account isolation finishes.
        val editor = prefs.edit().clear()
        if (isSignOutPending()) editor.putBoolean(KEY_SIGN_OUT_PENDING, true)
        check(editor.commit()) { "Could not clear local sync state" }
    }

    override fun currentTimeMillis(): Long = System.currentTimeMillis()

    private fun writeDeletedMap(map: Map<Long, Long>) {
        val obj = JSONObject()
        for ((id, deletedAt) in map) {
            obj.put(id.toString(), deletedAt)
        }
        prefs.edit().putString(KEY_DELETED_JSON, obj.toString()).apply()
    }

    /**
     * Reads a `{noteId: long}` map.
     *
     * A stored value that is not a number is skipped rather than defaulted. [deletedAtById] reads
     * a missing tombstone timestamp as "now", which is safe for a deletion that has already been
     * decided, but the same trick is not safe here: a revision invented on read would be handed
     * back to the engine as a confirmed server revision and would authorise a delete or skip a
     * conflict against it. Absent has to stay absent.
     */
    private fun readLongMap(key: String): Map<Long, Long> {
        val json = prefs.getString(key, null)
        if (json.isNullOrBlank()) return emptyMap()
        return runCatching {
            val obj = JSONObject(json)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val name = keys.next()
                    val id = name.toLongOrNull() ?: continue
                    val value = obj.opt(name)
                    if (value !is Number) continue
                    put(id, value.toLong())
                }
            }
        }.getOrDefault(emptyMap())
    }

    private fun writeLongMap(key: String, map: Map<Long, Long>) {
        val obj = JSONObject()
        for ((id, value) in map) {
            obj.put(id.toString(), value)
        }
        prefs.edit().putString(key, obj.toString()).apply()
    }

    companion object {
        private const val PREFS_NAME = "note_sync_state"
        private const val KEY_DELETED = "deleted_ids"
        private const val KEY_DELETED_JSON = "deleted_at_by_id"
        private const val KEY_KNOWN_CLOUD = "known_cloud_ids"
        private const val KEY_RESTORED = "restored_ids"
        private const val KEY_RECOMMIT_NEEDED = "recommit_needed_ids"
        private const val KEY_PENDING_ATTACHMENT_GC = "pending_attachment_gc_ids"
        private const val KEY_KNOWN_SERVER_REVISIONS = "known_server_revisions"
        private const val KEY_BASELINE_DELETE_REVISIONS = "baseline_delete_revisions"
        private const val KEY_SYNCED_TIMESTAMPS = "synced_timestamps"
        private const val KEY_DELETED_DIGESTS = "deleted_digests"
        private const val KEY_SYNCED_BASES = "synced_bases"
        private const val KEY_SIGN_OUT_PENDING = "sign_out_pending"
        private const val KEY_LAST_MERGED_USER_ID = "last_merged_user_id"
        private const val KEY_LAST_RECONCILED = "last_reconciled_at"
        private const val KEY_WIPE_GENERATION = "wipe_generation"
        private const val KEY_WIPE_UPLOADS_BLOCKED = "wipe_uploads_blocked"
    }
}

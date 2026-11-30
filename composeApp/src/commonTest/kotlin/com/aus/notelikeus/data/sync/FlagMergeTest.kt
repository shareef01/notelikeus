package com.aus.notelikeus.data.sync

import com.aus.notelikeus.data.sync.ConflictResolution.CloudMerge
import com.aus.notelikeus.data.sync.ConflictResolution.SyncedBase
import com.aus.notelikeus.domain.model.Note
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** SDI-03: flags merge instead of being dropped, or splitting a note into a conflicted copy. */
class FlagMergeTest {
    private fun note(content: String) = Note(id = 1, title = "Groceries", content = content, timestamp = 900, color = 0)
    private val base = SyncedBase.of(note("milk"))

    @Test
    fun `flags changed on different sides both survive`() {
        val merged = ConflictResolution.mergeWithCloud(
            local = note("milk").copy(isTrashed = true),
            cloud = note("milk").copy(reminderTimestamp = 9_000, color = 4),
            base = base,
        )
        val note = assertIs<CloudMerge.Merged>(merged).note
        assertTrue(note.isTrashed, "trashed here")
        assertEquals(9_000L to 4, note.reminderTimestamp to note.color, "set elsewhere")
    }

    @Test
    fun `words changed on one side only are kept without a copy`() {
        val merged = ConflictResolution.mergeWithCloud(note("milk, bread"), note("milk").copy(isArchived = true), base)
        val note = assertIs<CloudMerge.Merged>(merged).note
        assertEquals("milk, bread" to true, note.content to note.isArchived)
        // A cloud that already holds everything is accepted as it is.
        assertEquals(CloudMerge.Accept, ConflictResolution.mergeWithCloud(note("milk"), note("milk").copy(isArchived = true), base))
    }

    @Test
    fun `different words on both sides still fork`() {
        assertEquals(
            CloudMerge.Fork,
            ConflictResolution.mergeWithCloud(note("milk, bread").copy(isPinned = true), note("milk, eggs"), base),
        )
    }

    @Test
    fun `a flag both changed takes this device's value`() {
        val merged = ConflictResolution.mergeWithCloud(note("milk").copy(color = 3), note("milk").copy(color = 5), base)
        assertEquals(3, assertIs<CloudMerge.Merged>(merged).note.color)
    }

    @Test
    fun `a stored base round-trips, and anything else reads as none`() {
        val stored = SyncedBase.of(note("milk").copy(isPinned = true, reminderTimestamp = 42, color = -16_777_216))
        assertEquals(stored, SyncedBase.decode(stored.encode()))
        assertEquals(SyncedBase.of(note("milk")), SyncedBase.decode(SyncedBase.of(note("milk")).encode()), "no reminder")
        assertNull(SyncedBase.decode("v2:abc"), "not written by this build")
        assertNull(SyncedBase.decode("b1|d|1|not-a-number|0|0|"))
    }

    @Test
    fun `a signed-out vault written before synced bases still restores`() {
        val old = """{"syncedTimestamps":{"1":900}}"""
        val snapshot = Json { ignoreUnknownKeys = true }.decodeFromString(SyncStateSnapshot.serializer(), old)
        assertTrue(snapshot.syncedBases.isEmpty())
        assertEquals(mapOf(1L to 900L), snapshot.syncedTimestamps)
    }
}

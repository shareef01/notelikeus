package com.aus.notelikeus.data.sync

import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.measureTime

/**
 * Times [NoteSyncEngine.downloadAllNotes] over an in-memory cloud and in-memory DAOs: the engine's
 * own work for a first sync and for a later one in which one note changed. No network and no SQLite,
 * so this is the engine's cost alone (docs/audits/PERFORMANCE.md).
 *
 * Skipped unless NLK_PERF=1, so the ordinary suite does not pay for 10,000 notes:
 *
 *     $env:NLK_PERF=1; .\gradlew.bat :composeApp:desktopTest --tests "*SyncPerformanceTest*"
 */
class SyncPerformanceTest {

    private fun record(i: Long, revision: Long, title: String = "Performance note $i") = CloudNoteRecord(
        noteId = i, serverUpdatedAt = 100_000L + i, clientTimestamp = 1_700_000_000_000L - i * 1000,
        title = title,
        content = "Body text for note $i with #tag and a few more words so the preview wraps onto a second line.",
        timestamp = 1_700_000_000_000L - i * 1000, color = 0,
        isPinned = i < 4, isArchived = false, isTrashed = false,
        position = i.toInt(), reminderTimestamp = null,
        labels = emptyList(),
        checklistItems = if (i % 5 == 0L) {
            listOf(ChecklistItemData("First task", false, 0), ChecklistItemData("Second task", true, 1))
        } else {
            emptyList()
        },
        revision = revision,
    )

    @Test
    fun `first and later download over an in-memory cloud`() = runBlocking {
        if (System.getenv("NLK_PERF") != "1") return@runBlocking
        println("\n## Android/Kotlin: NoteSyncEngine.downloadAllNotes (in-memory cloud and DAOs)")
        for (count in listOf(1_000, 10_000)) {
            val transport = FakeCloudNoteTransport()
            val stateStore = FakeNoteSyncStateStore()
            val noteDao = FakeNoteDao()
            val engine = NoteSyncEngine(
                transport = transport,
                remoteIdentityProvider = testRemoteIdentityProvider { "uid" },
                noteDao = noteDao,
                labelDao = FakeLabelDao(),
                syncStateStore = stateStore,
                uidProvider = { Result.success("uid") },
            )
            for (i in 1L..count) transport.notes[i] = record(i, revision = i)

            val first = measureTime { engine.downloadAllNotes().getOrThrow() }
            assertEquals(count, noteDao.getAllNotesForBackup().size)

            transport.notes[3L] = record(3L, revision = count + 1L, title = "Changed elsewhere")
            val snapshotsBefore = transport.fetchNotesSnapshotCalls
            val later = measureTime { engine.downloadAllNotes().getOrThrow() }
            println(
                "| $count notes | first download ${first.inWholeMilliseconds} ms | " +
                    "later download, one note changed ${later.inWholeMilliseconds} ms " +
                    "(full snapshots fetched: ${transport.fetchNotesSnapshotCalls - snapshotsBefore}) |"
            )
        }
    }
}

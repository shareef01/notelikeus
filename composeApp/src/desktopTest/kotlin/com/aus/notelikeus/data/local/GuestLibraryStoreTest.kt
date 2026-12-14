package com.aus.notelikeus.data.local

import androidx.room.Room
import androidx.room.useWriterConnection
import androidx.sqlite.SQLiteDriver
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import com.aus.notelikeus.data.local.entity.ChecklistItemEntity
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.local.entity.NoteLabelCrossRef
import com.aus.notelikeus.data.sync.DatasetAuthority
import com.aus.notelikeus.data.sync.DatasetEpoch
import com.aus.notelikeus.data.sync.LocalCommitGate
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

class GuestLibraryStoreTest {
    @Test
    fun `ready owner and epoch survive reopening without allowing a second claim`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertEquals(LiveLibraryState.Unclassified, store.state())
                assertTrue(store.claimEmptyLibrary(guest))
            }
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertFalse(store.claimEmptyLibrary(alice))
                assertEquals(guest, store.state())
            }
        }
    }

    @Test
    fun `a populated unclassified library cannot be assigned an owner`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                val label = LabelEntity(id = 7, name = "Unlinked original")
                db.labelDao.insertLabel(label)
                val store = GuestLibraryStore(db)
                assertFalse(store.claimEmptyLibrary(guest))
                assertFalse(store.claimEmptyLibrary(alice))
                assertEquals(LiveLibraryState.Unclassified, store.state())
                assertEquals(listOf(label), db.labelDao.getAllLabelsOnce())
            }
        }
    }

    @Test
    fun `parking survives restart and restoring round trips exact guest rows`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertTrue(store.claimEmptyLibrary(guest))
                seedGuest(db)
                LocalCommitGate.isolate { assertTrue(store.parkGuest(alice, toAlice)) }
                assertNull(db.noteDao.getNoteEntityById(guestNote.id))
                assertTrue(db.labelDao.getAllLabelsOnce().isEmpty())
                assertTrue(db.noteDao.getChecklistItemsForNote(guestNote.id).isEmpty())
            }
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertEquals(LiveLibraryState.RowsSwitched(guest, alice), store.state())
                LocalCommitGate.isolate {
                    assertFalse(store.finish(alice.copy(epoch = guest.epoch)))
                    assertFalse(store.finish(alice.copy(owner = LiveLibraryOwner.Account("bob"))))
                    assertTrue(store.parkGuest(alice, toAlice))
                    assertTrue(store.finish(alice))
                }
                assertEquals(alice, store.state())
                val accountNote = guestNote.copy(title = "An account note with the same id")
                db.noteDao.insertNote(accountNote)
                LocalCommitGate.isolate { assertFalse(store.restoreGuest(alice, toGuest)) }
                assertEquals(accountNote, db.noteDao.getNoteEntityById(guestNote.id))
                assertEquals(alice, store.state())

                // A future coordinator must handle outgoing account data before restoring guest rows.
                db.noteDao.deleteAllNotes()
                LocalCommitGate.isolate { assertTrue(store.restoreGuest(alice, toGuest)) }
                assertEquals(LiveLibraryState.RowsSwitched(alice, returnedGuest), store.state())
            }
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertEquals(LiveLibraryState.RowsSwitched(alice, returnedGuest), store.state())
                LocalCommitGate.isolate {
                    assertTrue(store.restoreGuest(alice, toGuest))
                    assertTrue(store.finish(returnedGuest))
                }
                assertEquals(returnedGuest, store.state())
                assertGuestRows(db)
            }
        }
    }

    @Test
    fun `failure after live deletions rolls back parking and leaves retry possible`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertTrue(store.claimEmptyLibrary(guest))
                seedGuest(db)
                db.useWriterConnection {
                    it.usePrepared("CREATE TRIGGER refuse_park BEFORE UPDATE ON guest_library " +
                        "BEGIN SELECT RAISE(ABORT, 'injected park failure'); END") { stmt -> stmt.step() }
                }
                val failure = assertFails { LocalCommitGate.isolate { store.parkGuest(alice, toAlice) } }
                assertTrue(failure.message.orEmpty().contains("injected park failure"), failure.toString())
                assertEquals(guest, store.state())
                assertGuestRows(db)
                db.useWriterConnection { it.usePrepared("DROP TRIGGER refuse_park") { stmt -> stmt.step() } }
                LocalCommitGate.isolate { assertTrue(store.parkGuest(alice, toAlice)) }
            }
        }
    }

    @Test
    fun `failure during guest restore keeps the parked copy recoverable`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                val store = GuestLibraryStore(db)
                assertTrue(store.claimEmptyLibrary(guest))
                seedGuest(db)
                LocalCommitGate.isolate {
                    assertTrue(store.parkGuest(alice, toAlice))
                    assertTrue(store.finish(alice))
                }
                db.useWriterConnection {
                    it.usePrepared("CREATE TRIGGER refuse_restore BEFORE UPDATE ON guest_library " +
                        "BEGIN SELECT RAISE(ABORT, 'injected restore failure'); END") { stmt -> stmt.step() }
                }
                val failure = assertFails { LocalCommitGate.isolate { store.restoreGuest(alice, toGuest) } }
                assertTrue(failure.message.orEmpty().contains("injected restore failure"), failure.toString())
                assertEquals(alice, store.state())
                assertNull(db.noteDao.getNoteEntityById(guestNote.id))
                assertTrue(db.labelDao.getAllLabelsOnce().isEmpty())
                db.useWriterConnection { it.usePrepared("DROP TRIGGER refuse_restore") { stmt -> stmt.step() } }
                LocalCommitGate.isolate { assertTrue(store.restoreGuest(alice, toGuest)) }
                assertGuestRows(db)
            }
        }
    }

    @Test
    fun `Room upgrades legacy v12 libraries without assigning or losing data`() = runTest(timeout = 30.seconds) {
        val drivers = listOf(BundledSQLiteDriver(), JdbcSQLiteDriver(ByteArray(32) { 42 }))
        for (driver in drivers) withDatabaseFile { path ->
            val schemaPath = "schemas/com.aus.notelikeus.data.local.NotelikeusDatabase/12.json"
            val schema = listOf(File(schemaPath), File("composeApp", schemaPath)).first(File::isFile)
            val v12 = Json.parseToJsonElement(schema.readText()).jsonObject.getValue("database").jsonObject
            driver.open(path).use { conn ->
                v12.getValue("entities").jsonArray.forEach { encoded ->
                    val table = encoded.jsonObject
                    val name = table.getValue("tableName").jsonPrimitive.content
                    fun String.withTableName() = replace("\${TABLE_NAME}", name)
                    conn.execSQL(table.getValue("createSql").jsonPrimitive.content.withTableName())
                    table["indices"]?.jsonArray?.forEach { index ->
                        conn.execSQL(index.jsonObject.getValue("createSql").jsonPrimitive.content.withTableName())
                    }
                }
                v12.getValue("setupQueries").jsonArray.forEach { conn.execSQL(it.jsonPrimitive.content) }
                conn.execSQL("PRAGMA user_version=12")
                conn.execSQL("""
                    INSERT INTO notes VALUES (42, 'Guest original', 'Café', 41, 8, 1, 1, 1, 4, 1, 500, 311, 'cafe',
                        '[{"id":"local-image"}]')
                """.trimIndent())
                conn.execSQL("INSERT INTO labels VALUES (8, 'Linked'), (9, 'Unlinked')")
                conn.execSQL("INSERT INTO note_label_cross_ref VALUES (42, 8)")
                conn.execSQL("INSERT INTO checklist_items VALUES (28, 42, 'Exact', 1, 4)")
                conn.execSQL("INSERT INTO sealed_accounts VALUES ('old-owner', 'payload', 51, 1)")
            }
            repeat(2) {
                withDatabase(path, driver) { db ->
                    val store = GuestLibraryStore(db)
                    assertEquals(LiveLibraryState.Unclassified, store.state())
                    assertFalse(store.claimEmptyLibrary(guest))
                    LocalCommitGate.isolate { assertFalse(store.parkGuest(alice, toAlice)) }
                    assertGuestRows(db)
                    assertEquals("old-owner", db.sealedAccountDao.getAll().single().ownerUid)
                    assertTrue(db.guestLibraryDao.isParkedLibraryEmpty())
                    var started = false
                    assertFalse(startDesktopLibrary(db) { started = true })
                    assertFalse(started, "neither auth recovery nor normal application startup may run")
                }
            }
        }
    }

    @Test
    fun `a fresh Room library can start and reopen with new notes`() = runTest(timeout = 30.seconds) {
        withDatabaseFile { path ->
            withDatabase(path) { db ->
                assertTrue(startDesktopLibrary(db) { db.noteDao.insertNote(guestNote) })
            }
            withDatabase(path) { db ->
                var started = false
                assertTrue(startDesktopLibrary(db) {
                    assertEquals(guestNote, db.noteDao.getNoteEntityById(guestNote.id))
                    started = true
                })
                assertTrue(started)
            }
        }
    }

    private suspend fun seedGuest(db: NotelikeusDatabase) {
        db.noteDao.insertNote(guestNote)
        db.labelDao.insertLabel(linkedLabel)
        db.labelDao.insertLabel(unlinkedLabel)
        db.noteDao.insertNoteLabelCrossRef(NoteLabelCrossRef(guestNote.id, linkedLabel.id))
        db.noteDao.insertChecklistItem(checklistItem)
    }

    private suspend fun assertGuestRows(db: NotelikeusDatabase) {
        assertEquals(guestNote, db.noteDao.getNoteEntityById(guestNote.id))
        assertEquals(listOf(linkedLabel, unlinkedLabel), db.labelDao.getAllLabelsOnce())
        assertEquals(listOf(linkedLabel), db.noteDao.getLabelsForNote(guestNote.id))
        assertEquals(listOf(checklistItem), db.noteDao.getChecklistItemsForNote(guestNote.id))
    }

    private val guest = LiveLibraryState.Ready(LiveLibraryOwner.Guest, DatasetEpoch("guest-epoch"))
    private val alice = LiveLibraryState.Ready(LiveLibraryOwner.Account("alice"), DatasetEpoch("account-epoch"))
    private val returnedGuest = guest.copy(epoch = DatasetEpoch("returned-epoch"))
    private val toAlice = DatasetAuthority.Isolating(guest.epoch, alice.epoch)
    private val toGuest = DatasetAuthority.Isolating(alice.epoch, returnedGuest.epoch)
    private val guestNote = NoteEntity(
        id = 42, title = "Guest original", content = "Café", timestamp = 41, color = 8,
        isPinned = true, isArchived = true, isTrashed = true, position = 4, isLocked = true,
        reminderTimestamp = 500, serverUpdatedAt = 311, searchText = "cafe",
        attachmentsJson = """[{"id":"local-image"}]""",
    )
    private val linkedLabel = LabelEntity(id = 8, name = "Linked")
    private val unlinkedLabel = LabelEntity(id = 9, name = "Unlinked")
    private val checklistItem = ChecklistItemEntity(id = 28, noteId = guestNote.id, text = "Exact", isChecked = true, position = 4)

    // Room's addMigrations is vararg-only; the production builders spread the same array.
    @Suppress("SpreadOperator")
    private fun open(path: String, driver: SQLiteDriver) = Room.databaseBuilder<NotelikeusDatabase>(name = path)
        .setDriver(driver)
        .addMigrations(*DatabaseMigrations.ALL)
        .build()

    private suspend fun withDatabase(
        path: String,
        driver: SQLiteDriver = BundledSQLiteDriver(),
        block: suspend (NotelikeusDatabase) -> Unit,
    ) {
        val db = open(path, driver)
        try {
            block(db)
        } finally {
            db.close()
        }
    }

    private suspend fun withDatabaseFile(block: suspend (String) -> Unit) {
        val directory = Files.createTempDirectory("notelikeus-guest-library").toFile()
        try {
            block(directory.resolve("test.db").absolutePath)
        } finally {
            directory.deleteRecursively()
        }
    }
}

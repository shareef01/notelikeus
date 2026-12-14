package com.aus.notelikeus.data.local

import androidx.room.Room
import net.zetetic.database.sqlcipher.SupportOpenHelperFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore

/**
 * The lock decisions against the real AndroidKeyStore, whose exceptions the unit tests can only
 * imitate: what a tampered file and a removed alias actually throw decides what the user is told.
 */
@RunWith(AndroidJUnit4::class)
class DatabaseKeyManagerDeviceTest {

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val passphraseFile = File(context.filesDir, DatabaseKeyManager.PASSPHRASE_FILE)
    private val databaseFile = context.getDatabasePath(NotelikeusDatabase.DATABASE_NAME)

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun cleanUp() {
        keyStore().deleteEntry(AndroidPassphraseKeyStore.DB_PASSPHRASE_ALIAS)
        context.filesDir.listFiles().orEmpty()
            .filter { it.name.startsWith(DatabaseKeyManager.PASSPHRASE_FILE) }.forEach { it.delete() }
        databaseFile.parentFile?.listFiles().orEmpty()
            .filter { it.name.startsWith(NotelikeusDatabase.DATABASE_NAME) }.forEach { it.delete() }
        File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER).delete()
        File(context.filesDir, "away").delete()
        DatabaseRecoveryNotice.consume(context)
    }

    companion object {
        init {
            System.loadLibrary("sqlcipher")
        }
    }

    @Before fun setUp() = cleanUp()

    @After fun tearDown() = cleanUp()

    private fun installed(): ByteArray {
        val passphrase = DatabaseKeyManager(context).getPassphrase()
        databaseFile.parentFile?.mkdirs()
        databaseFile.writeBytes(ByteArray(4096) { 7 })
        return passphrase
    }

    private fun problem() = assertThrows(DatabaseLockedException::class.java) {
        DatabaseKeyManager(context).getPassphrase()
    }.problem

    @Test
    fun thePassphraseSurvivesARestart() {
        val passphrase = installed()

        assertArrayEquals(passphrase, DatabaseKeyManager(context).getPassphrase())
    }

    @Test
    fun aTamperedFileIsDamagedAndStaysAsItIs() {
        installed()
        val tampered = passphraseFile.readBytes().also { it[it.lastIndex] = (it.last() + 1).toByte() }
        passphraseFile.writeBytes(tampered)

        assertEquals(DatabaseKeyProblem.DAMAGED, problem())

        assertArrayEquals(tampered, passphraseFile.readBytes())
    }

    @Test
    fun aRemovedAliasIsReportedAndNotRecreated() {
        installed()
        val stored = passphraseFile.readBytes()
        keyStore().deleteEntry(AndroidPassphraseKeyStore.DB_PASSPHRASE_ALIAS)

        assertEquals(DatabaseKeyProblem.KEY_MISSING, problem())

        assertArrayEquals(stored, passphraseFile.readBytes())
        assertNull(keyStore().getKey(AndroidPassphraseKeyStore.DB_PASSPHRASE_ALIAS, null))
    }

    @Test
    fun startingOverLetsTheAppOpenAgain() {
        val passphrase = installed()
        keyStore().deleteEntry(AndroidPassphraseKeyStore.DB_PASSPHRASE_ALIAS)

        DatabaseKeyManager(context).startOverKeepingOldFiles()

        assertFalse(databaseFile.exists())
        assertFalse(DatabaseKeyManager(context).getPassphrase().contentEquals(passphrase))
    }

    private fun openNotes(passphrase: ByteArray) = SupportOpenHelperFactory(passphrase.copyOf())
        .let { factory ->
            Room.databaseBuilder(context, NotelikeusDatabase::class.java, NotelikeusDatabase.DATABASE_NAME)
                .openHelperFactory(factory)
                .build()
        }

    private fun NotelikeusDatabase.note(): String =
        openHelper.writableDatabase.query("SELECT body FROM recovery_probe").use {
            check(it.moveToFirst())
            it.getString(0)
        }

    private fun databaseFiles() = databaseFile.parentFile!!.listFiles().orEmpty()
        .filter { it.name.startsWith(NotelikeusDatabase.DATABASE_NAME) && !it.name.endsWith("-shm") }
        .associate { it.name to it.readBytes().toList() }

    /**
     * The database and its log as a killed process leaves them: the row is in the -wal only. The
     * open connection's files are copied aside and put back after it closes and checkpoints.
     */
    private fun databaseWithUncheckpointedNote(passphrase: ByteArray) {
        databaseFile.delete()
        val database = openNotes(passphrase)
        val sql = database.openHelper.writableDatabase
        sql.query("PRAGMA wal_autocheckpoint=0").use { it.moveToFirst() }
        sql.execSQL("CREATE TABLE recovery_probe (body TEXT)")
        sql.execSQL("INSERT INTO recovery_probe VALUES ('written just before the lock')")
        val wal = File(databaseFile.path + "-wal")
        check(wal.length() > 0) { "no write-ahead log to lose" }
        val main = databaseFile.readBytes()
        val log = wal.readBytes()
        database.close()
        databaseFile.writeBytes(main)
        wal.writeBytes(log)
        File(databaseFile.path + "-shm").delete()
    }

    @Test
    fun aKeyThatComesBackLaterOpensTheOriginalNotes() {
        val passphrase = DatabaseKeyManager(context).getPassphrase()
        databaseWithUncheckpointedNote(passphrase)
        val away = File(context.filesDir, "away")
        check(passphraseFile.renameTo(away))
        val before = databaseFiles()

        repeat(5) { assertEquals(DatabaseKeyProblem.KEY_MISSING, problem()) }
        assertEquals(before, databaseFiles())

        check(away.renameTo(passphraseFile))
        val recovered = DatabaseKeyManager(context).getPassphrase()
        assertArrayEquals(passphrase, recovered)
        openNotes(recovered).also { assertEquals("written just before the lock", it.note()) }.close()
    }

    @Test
    fun aMarkerThatOutlivesStartOverLeavesTheReplacementAndTheOldNotesAlone() {
        val passphrase = DatabaseKeyManager(context).getPassphrase()
        databaseWithUncheckpointedNote(passphrase)
        DatabaseKeyManager(context).startOverKeepingOldFiles()
        val suffix = databaseFile.parentFile!!.list()!!
            .first { it.startsWith("${databaseFile.name}.quarantined-") }.substringAfterLast('-')
        val preserved = File(databaseFile.path + ".quarantined-$suffix")
        val oldBytes = preserved.readBytes()
        val replacement = DatabaseKeyManager(context).getPassphrase()
        databaseWithUncheckpointedNote(replacement)
        File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER)
            .writeText("$suffix\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")

        assertArrayEquals(replacement, DatabaseKeyManager(context).getPassphrase())

        assertArrayEquals(oldBytes, preserved.readBytes())
        openNotes(replacement).also { assertEquals("written just before the lock", it.note()) }.close()
    }

    @Test
    fun anInterruptedStartOverKeepsTheNotesAndTheirLogTogether() {
        val passphrase = DatabaseKeyManager(context).getPassphrase()
        databaseWithUncheckpointedNote(passphrase)
        val wal = File(databaseFile.path + "-wal")
        // Died after moving the log and before moving the database.
        File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER)
            .writeText("77\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")
        check(wal.renameTo(File(wal.path + ".quarantined-77")))

        DatabaseKeyManager(context).getPassphrase()

        assertFalse(databaseFile.exists())
        // Both halves are there to be put back, and the preserved passphrase still opens them.
        check(File(databaseFile.path + ".quarantined-77").renameTo(databaseFile))
        check(File(wal.path + ".quarantined-77").renameTo(wal))
        openNotes(passphrase).also { assertEquals("written just before the lock", it.note()) }.close()
    }
}


package com.aus.notelikeus.data.local

import android.os.SystemClock
import android.util.Log
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import net.zetetic.database.sqlcipher.SQLiteDatabase
import net.zetetic.database.sqlcipher.SupportOpenHelperFactory
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.SecureRandom

/**
 * PERF-05: the raw key derived in Kotlin must open exactly what the passphrase opens, in both
 * directions, against real SQLCipher. These run on a device or emulator only, for the reason given
 * in [PlaintextDatabaseMigratorTest].
 */
@RunWith(AndroidJUnit4::class)
class SqlCipherRawKeyTest {

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val dbName = "raw_key_test_db"

    companion object {
        init {
            System.loadLibrary("sqlcipher")
        }
    }

    private fun databaseFile() = context.getDatabasePath(dbName)

    /** A random binary passphrase, like the one [DatabaseKeyManager] generates. */
    private fun passphrase() = ByteArray(32).also { SecureRandom().nextBytes(it) }

    private fun cleanUp() {
        databaseFile().parentFile?.listFiles()?.filter { it.name.startsWith(dbName) }?.forEach { it.delete() }
        DatabaseRecoveryNotice.consume(context)
    }

    @Before fun setUp() = cleanUp()

    @After fun tearDown() = cleanUp()

    private fun createWithKey(file: File, key: ByteArray) {
        file.parentFile?.mkdirs()
        SQLiteDatabase.openDatabase(file.absolutePath, key, null, SQLiteDatabase.CREATE_IF_NECESSARY, null, null)
            .use { db ->
                db.execSQL("CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT)")
                db.execSQL("INSERT INTO probe (value) VALUES ('survives')")
            }
    }

    private fun readProbe(file: File, key: ByteArray): String =
        SQLiteDatabase.openDatabase(file.absolutePath, key, null, SQLiteDatabase.OPEN_READONLY, null, null)
            .use { db ->
                db.rawQuery("SELECT value FROM probe", null).use { c ->
                    assertTrue(c.moveToFirst())
                    c.getString(0)
                }
            }

    @Test
    fun theRawKeyOpensADatabaseCreatedWithThePassphrase() {
        // Every existing install: the file was keyed through SQLCipher's own KDF.
        val passphrase = passphrase()
        createWithKey(databaseFile(), passphrase)

        val raw = SqlCipherRawKey(passphrase).forExistingDatabase(databaseFile())

        assertNotNull(raw)
        assertEquals("survives", readProbe(databaseFile(), raw!!))
    }

    @Test
    fun aDatabaseCreatedWithTheRawKeyStillOpensWithThePassphrase() {
        // New installs: an older app version, the migrator and the quarantine path all open the
        // file with the passphrase, so the raw key must not create anything they cannot read.
        val passphrase = passphrase()
        val key = SqlCipherRawKey(passphrase).keyForOpenHelper(databaseFile())
        assertTrue("a new database should get the raw key", key.decodeToString().startsWith("x'"))

        createWithKey(databaseFile(), key)

        assertEquals("survives", readProbe(databaseFile(), passphrase))
        assertEquals("survives", readProbe(databaseFile(), key))
        // The salt SQLCipher wrote is the one the key was derived from.
        assertArrayEquals(
            SqlCipherRawKey.readSalt(databaseFile()),
            key.decodeToString().substring(2 + 64, 2 + 64 + 32).chunked(2).map { it.toInt(16).toByte() }.toByteArray(),
        )
    }

    @Test
    fun theRawKeyOfAnotherPassphraseOpensNothing() {
        createWithKey(databaseFile(), passphrase())

        val wrong = SqlCipherRawKey(passphrase()).forExistingDatabase(databaseFile())

        assertNotNull(wrong)
        assertFalse(SqlCipherRawKey.opens(databaseFile(), wrong!!))
    }

    @Test
    fun aDerivedKeyThatDoesNotOpenTheDatabaseFallsBackToThePassphrase() {
        // Stands in for a derivation that disagreed with SQLCipher's: fewer rounds give a different
        // key. The open helper must then get the passphrase, which still opens the notes.
        val passphrase = passphrase()
        createWithKey(databaseFile(), passphrase)

        val key = SqlCipherRawKey(passphrase, iterations = 1_000, random = SecureRandom())
            .keyForOpenHelper(databaseFile())

        assertArrayEquals(passphrase, key)
        assertEquals("survives", readProbe(databaseFile(), key))
    }

    @Test
    fun thereIsNoSaltToDeriveFromInAPlaintextOrMissingDatabase() {
        assertNull(SqlCipherRawKey.readSalt(databaseFile()))
        databaseFile().parentFile?.mkdirs()
        SQLiteDatabase.openDatabase(databaseFile().absolutePath, "", null, SQLiteDatabase.CREATE_IF_NECESSARY, null)
            .use { it.execSQL("CREATE TABLE t (x)") }

        assertNull(SqlCipherRawKey.readSalt(databaseFile()))
        assertArrayEquals(
            "a plaintext file must not be given a raw key",
            "pw".encodeToByteArray(),
            SqlCipherRawKey("pw".encodeToByteArray()).keyForOpenHelper(databaseFile()),
        )
    }

    @Test
    fun roomsOpenHelperOpensAnExistingDatabaseWithTheRawKey() {
        // The production path: SupportOpenHelperFactory, as PlatformModule wires it.
        val passphrase = passphrase()
        createWithKey(databaseFile(), passphrase)
        val key = SqlCipherRawKey(passphrase).keyForOpenHelper(databaseFile())
        assertTrue(key.decodeToString().startsWith("x'"))

        val helper = SupportOpenHelperFactory(key).create(
            SupportSQLiteOpenHelper.Configuration.builder(context)
                .name(dbName)
                .callback(object : SupportSQLiteOpenHelper.Callback(1) {
                    override fun onCreate(db: SupportSQLiteDatabase) = Unit
                    override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                })
                .build()
        )
        try {
            helper.writableDatabase.query("SELECT value FROM probe").use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("survives", c.getString(0))
            }
        } finally {
            helper.close()
        }
    }

    @Test
    fun theMigratorAcceptsTheRawKeyAndStillEncryptsAPlaintextDatabase() {
        val passphrase = passphrase()
        databaseFile().parentFile?.mkdirs()
        SQLiteDatabase.openDatabase(databaseFile().absolutePath, "", null, SQLiteDatabase.CREATE_IF_NECESSARY, null)
            .use { db ->
                db.execSQL("CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT)")
                db.execSQL("INSERT INTO probe (value) VALUES ('survives')")
            }
        val rawKey = SqlCipherRawKey(passphrase)

        val outcome = PlaintextDatabaseMigrator.migrateToEncryptedIfNeeded(context, dbName, passphrase, rawKey)

        assertEquals(DatabaseEncryptionOutcome.ENCRYPTED, outcome)
        val key = rawKey.keyForOpenHelper(databaseFile())
        assertTrue("the encrypted copy should open with the raw key", key.decodeToString().startsWith("x'"))
        assertEquals("survives", readProbe(databaseFile(), key))
        assertEquals("survives", readProbe(databaseFile(), passphrase))
    }

    @Test
    fun aDatabaseTheRawKeyOpensIsLeftAloneByTheMigrator() {
        val passphrase = passphrase()
        createWithKey(databaseFile(), passphrase)
        val before = databaseFile().readBytes()

        val outcome = PlaintextDatabaseMigrator.migrateToEncryptedIfNeeded(
            context, dbName, passphrase, SqlCipherRawKey(passphrase)
        )

        assertEquals(DatabaseEncryptionOutcome.ENCRYPTED, outcome)
        assertArrayEquals(before, databaseFile().readBytes())
        assertNull(DatabaseRecoveryNotice.pending(context))
    }

    /** Not an assertion: the numbers behind PERF-05's verification, read from logcat. */
    @Test
    fun reportsWhatAnOpenCostsWithEachKey() {
        val passphrase = passphrase()
        createWithKey(databaseFile(), passphrase)
        fun timeOpens(key: ByteArray, n: Int): Long {
            val start = SystemClock.elapsedRealtime()
            repeat(n) { assertTrue(SqlCipherRawKey.opens(databaseFile(), key)) }
            return (SystemClock.elapsedRealtime() - start) / n
        }
        val passphraseOpen = timeOpens(passphrase, 3)
        val deriveStart = SystemClock.elapsedRealtime()
        val raw = SqlCipherRawKey(passphrase).forExistingDatabase(databaseFile())!!
        val derive = SystemClock.elapsedRealtime() - deriveStart
        val rawOpen = timeOpens(raw, 10)
        Log.i("PERF-05", "open with passphrase ${passphraseOpen} ms; derive once ${derive} ms; open with raw key ${rawOpen} ms")
    }
}

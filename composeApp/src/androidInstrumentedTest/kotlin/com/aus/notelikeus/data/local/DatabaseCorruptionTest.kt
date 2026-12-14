package com.aus.notelikeus.data.local

import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import net.zetetic.database.sqlcipher.SupportOpenHelperFactory
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.RandomAccessFile

/** A damaged page must not get the note database deleted by a default corruption handler. */
@RunWith(AndroidJUnit4::class)
class DatabaseCorruptionTest {

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val name = "corruption_test_db"
    private val passphrase = "test-passphrase".toByteArray()

    companion object {
        init {
            System.loadLibrary("sqlcipher")
        }
    }

    private fun cleanUp() {
        context.getDatabasePath(name).parentFile?.listFiles().orEmpty()
            .filter { it.name.startsWith(name) }.forEach { it.delete() }
    }

    @Before fun setUp() = cleanUp()

    @After fun tearDown() = cleanUp()

    private fun open() = Room.databaseBuilder(context, NotelikeusDatabase::class.java, name)
        .openHelperFactory(SupportOpenHelperFactory(passphrase.copyOf()))
        .build()

    @Test
    fun aCorruptDatabaseIsNotDeleted() {
        val file: File = context.getDatabasePath(name)
        open().apply {
            openHelper.writableDatabase.execSQL("CREATE TABLE filler (body TEXT)")
            repeat(200) { openHelper.writableDatabase.execSQL("INSERT INTO filler VALUES (hex(randomblob(512)))") }
            openHelper.writableDatabase.query("PRAGMA wal_checkpoint(TRUNCATE)").use { it.moveToFirst() }
            close()
        }
        val sizeBefore = file.length()
        // Every page after the first, so the schema still reads and the damage is met on a query.
        RandomAccessFile(file, "rw").use { raw ->
            raw.seek(4096L * 2)
            raw.write(ByteArray((sizeBefore - 4096L * 2).toInt()) { 0x5A })
        }

        val read = runCatching {
            open().apply {
                openHelper.writableDatabase.query("SELECT sum(length(body)) FROM filler").use { it.moveToFirst() }
                close()
            }
        }

        assertTrue("the damage was never met, so this proves nothing", read.isFailure)
        assertTrue("the database file was deleted or replaced", file.exists() && file.length() == sizeBefore)
    }
}

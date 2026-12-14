package com.aus.notelikeus.data.local

import android.content.Context
import android.security.keystore.KeyPermanentlyInvalidatedException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec

/**
 * The key-replacement path, which shipped reasoned-about but unverified.
 *
 * An invalidated AndroidKeyStore key still *exists* — it only fails at `Cipher.init` — so
 * `getOrCreateKey` keeps handing back the same dead alias and every attempt fails identically.
 * Left alone that is permanent: the passphrase falls back to the legacy `EncryptedSharedPreferences`
 * and stays there for good, which is the deprecated store `DatabaseKeyManager` exists to replace.
 *
 * None of that could be tested before, because a real key cannot be invalidated from a test — it
 * takes a lock-screen credential reset or a device-to-device transfer. [PassphraseKeyStore] is the
 * seam that makes it reachable: a key that genuinely fails to encrypt is just an AES key of the
 * wrong length, and `Cipher.init` rejects it exactly the way an invalidated one does.
 */
@RunWith(RobolectricTestRunner::class)
class DatabaseKeyManagerRecoveryTest {

    private lateinit var context: Context

    @Before
    fun setUp() {
        context = RuntimeEnvironment.getApplication()
        File(context.filesDir, DatabaseKeyManager.PASSPHRASE_FILE).delete()
        context.filesDir.listFiles().orEmpty()
            .filter { it.name.startsWith(DatabaseKeyManager.PASSPHRASE_FILE) }.forEach { it.delete() }
        databaseFile().parentFile!!.apply { deleteRecursively(); mkdirs() }
        legacy = FakeLegacyStore()
    }

    private lateinit var legacy: FakeLegacyStore

    private class FakeLegacyStore(
        var value: ByteArray? = null,
        var unreadable: Boolean = false,
        var unwritable: Boolean = false,
    ) : LegacyPassphraseStore {
        override fun read(): ByteArray? = if (unreadable) error("cannot open") else value?.copyOf()

        override fun write(passphrase: ByteArray): Boolean {
            if (unwritable || value != null) return false
            value = passphrase.copyOf()
            return true
        }

        override fun clear() {
            value = null
        }
    }

    /**
     * A healthy key behind a Keystore that can be made to fail, lose its alias or call it dead.
     * Deleting the key while a database exists is never right, so it is counted.
     */
    private class FlakyKeyStore : PassphraseKeyStore {
        var failure: (() -> Exception)? = null
        var key: SecretKey? = null
        var created = 0
        var deleted = 0

        override fun existingKey(): SecretKey? {
            failure?.let { throw it() }
            return key
        }

        override fun getOrCreateKey(): SecretKey =
            existingKey() ?: FakeKeyStore.freshKey().also {
                key = it
                created++
            }

        override fun deleteKey(): Boolean {
            deleted++
            key = null
            return true
        }
    }

    private fun manager(keyStore: PassphraseKeyStore) = DatabaseKeyManager(context, keyStore, legacy)

    private fun databaseFile(): File = context.getDatabasePath(NotelikeusDatabase.DATABASE_NAME)

    /** Stands in for an encrypted database: anything without the plaintext header. */
    private fun encryptedDatabase() = databaseFile().apply { writeBytes(ByteArray(4096) { 7 }) }

    private fun preservedFiles() = context.filesDir.listFiles().orEmpty()
        .filter { it.name.startsWith("${DatabaseKeyManager.PASSPHRASE_FILE}.unrecoverable-") }

    private fun problemOf(keyStore: PassphraseKeyStore): DatabaseKeyProblem =
        assertThrows(DatabaseLockedException::class.java) { manager(keyStore).getPassphrase() }.problem

    /** A device with a passphrase, an encrypted database and nothing wrong yet. */
    private fun installed(): Pair<FlakyKeyStore, ByteArray> {
        val keyStore = FlakyKeyStore()
        val passphrase = manager(keyStore).getPassphrase()
        encryptedDatabase()
        return keyStore to passphrase
    }

    /** The two things that must survive every failure, byte for byte. */
    private fun snapshot() = passphraseFile().takeIf { it.exists() }?.readBytes()?.toList() to
        databaseFile().readBytes().toList()

    @Test
    fun `transient failures repeated over many restarts never replace anything, and recover`() {
        val (keyStore, passphrase) = installed()
        val before = snapshot()

        keyStore.failure = { java.security.KeyStoreException("Keystore is busy") }
        repeat(20) { assertEquals(DatabaseKeyProblem.TEMPORARY, problemOf(keyStore)) }

        assertEquals(before, snapshot())
        assertTrue(preservedFiles().isEmpty())
        assertEquals(0, keyStore.deleted)
        keyStore.failure = null
        assertArrayEquals(passphrase, manager(keyStore).getPassphrase())
    }

    @Test
    fun `a permanently invalidated key locks the database and replaces nothing`() {
        val (keyStore, passphrase) = installed()
        val before = snapshot()
        val key = keyStore.key

        keyStore.failure = { KeyPermanentlyInvalidatedException() }
        repeat(5) { assertEquals(DatabaseKeyProblem.KEY_INVALIDATED, problemOf(keyStore)) }

        assertEquals(before, snapshot())
        assertEquals(0, keyStore.deleted)
        keyStore.failure = null
        keyStore.key = key
        assertArrayEquals(passphrase, manager(keyStore).getPassphrase())
    }

    @Test
    fun `a missing alias is reported and not filled with a new key`() {
        val (keyStore, _) = installed()
        val before = snapshot()
        keyStore.key = null

        assertEquals(DatabaseKeyProblem.KEY_MISSING, problemOf(keyStore))

        assertEquals(before, snapshot())
        assertEquals("a key was generated over the missing one", 1, keyStore.created)
    }

    @Test
    fun `a missing passphrase file over an encrypted database mints nothing`() {
        val (keyStore, _) = installed()
        passphraseFile().delete()

        assertEquals(DatabaseKeyProblem.KEY_MISSING, problemOf(keyStore))

        assertFalse(passphraseFile().exists())
    }

    @Test
    fun `damaged ciphertext is kept in place while the database is encrypted`() {
        val (keyStore, _) = installed()
        passphraseFile().writeBytes(passphraseFile().readBytes().also { it[it.lastIndex] = (it.last() + 1).toByte() })
        val before = snapshot()

        assertEquals(DatabaseKeyProblem.DAMAGED, problemOf(keyStore))

        assertEquals(before, snapshot())
    }

    @Test
    fun `an unreadable legacy store over an encrypted database is not treated as empty`() {
        encryptedDatabase()
        legacy.unreadable = true

        assertEquals(DatabaseKeyProblem.TEMPORARY, problemOf(FlakyKeyStore()))

        assertFalse(passphraseFile().exists())
    }

    @Test
    fun `a damaged file that protects nothing is set aside and replaced`() {
        val keyStore = FlakyKeyStore()
        passphraseFile().writeBytes(byteArrayOf(1, 2, 3))

        assertEquals(32, manager(keyStore).getPassphrase().size)

        assertEquals(1, preservedFiles().size)
    }

    @Test
    fun `starting over keeps the old database, passphrase file and key`() {
        val (keyStore, passphrase) = installed()
        val (oldPassphraseFile, oldDatabase) = snapshot()
        keyStore.failure = null

        manager(keyStore).startOverKeepingOldFiles()

        assertFalse(databaseFile().exists())
        val quarantined = databaseFile().parentFile!!.listFiles()!!.single { "quarantined" in it.name }
        assertEquals(oldDatabase, quarantined.readBytes().toList())
        assertEquals(oldPassphraseFile, preservedFiles().single().readBytes().toList())
        assertEquals("the key that opens them was dropped", 0, keyStore.deleted)
        assertFalse(manager(keyStore).getPassphrase().contentEquals(passphrase))
    }

    @Test
    fun `no passphrase is handed out when neither store can keep it`() {
        legacy.unwritable = true
        val keyStore = FakeKeyStore().apply { deleteSucceeds = false }

        assertEquals(DatabaseKeyProblem.TEMPORARY, problemOf(keyStore))
    }

    /**
     * A key that exists and cannot encrypt — the shape of an invalidated Keystore key.
     *
     * 7 bytes is not a legal AES key length, so `Cipher.init` throws `InvalidKeyException`, which is
     * what `encryptUnderKeystoreKey` catches. [deleteKey] swaps in a real 256-bit key, standing in
     * for the fresh alias the real Keystore generates once the dead one is removed.
     */
    private class FakeKeyStore(startBroken: Boolean = true) : PassphraseKeyStore {
        var deleteCount = 0
            private set
        var deleteSucceeds = true
        private var current: SecretKey =
            if (startBroken) SecretKeySpec(ByteArray(7), "AES") else freshKey()

        override fun existingKey(): SecretKey = current

        override fun getOrCreateKey(): SecretKey = current

        override fun deleteKey(): Boolean {
            deleteCount++
            if (!deleteSucceeds) return false
            current = freshKey()
            return true
        }

        companion object {
            fun freshKey(): SecretKey =
                KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        }
    }

    private fun passphraseFile() = File(context.filesDir, DatabaseKeyManager.PASSPHRASE_FILE)

    @Test
    fun `a key that cannot encrypt is replaced, and the passphrase is persisted under the new one`() {
        val keyStore = FakeKeyStore()

        val passphrase = manager(keyStore).getPassphrase()

        assertEquals("passphrase should be 256 bits", 32, passphrase.size)
        assertEquals("the dead key should be replaced exactly once", 1, keyStore.deleteCount)
        assertTrue("nothing was published", passphraseFile().exists())

        // The real property: it did not merely return a passphrase, it persisted one the
        // replacement key can read back. Without the retry this file would not exist at all and
        // every launch would regenerate a different passphrase — which is how an openable database
        // becomes a quarantined one.
        val readBack = manager(keyStore).getPassphrase()
        assertArrayEquals("the persisted passphrase did not survive", passphrase, readBack)
        assertEquals("a healthy key was deleted on the second run", 1, keyStore.deleteCount)
    }

    @Test
    fun `a healthy key is never deleted`() {
        // Deletion must be driven by encryption failing and by nothing else, so the ordinary path
        // must not touch the key at all.
        //
        // Note what this does *not* cover, because it would be easy to read it as more than it is.
        // The bug this fix introduced on its first attempt deleted a healthy key when *publishing*
        // failed — a rename losing a race — and that variant cannot be reached here: publish always
        // succeeds against Robolectric's temp filesDir, so `deleteCount` stays 0 either way and this
        // test passes against the buggy version too. It is a guard against deletion becoming
        // unconditional, not against that specific race. Forcing a rename failure was attempted and
        // abandoned: a directory planted at the target path is moved aside by
        // preserveUnreadablePassphraseFile before publish is ever reached.
        val keyStore = FakeKeyStore(startBroken = false)

        val passphrase = manager(keyStore).getPassphrase()

        assertEquals(32, passphrase.size)
        assertEquals("a healthy key must never be deleted", 0, keyStore.deleteCount)
        assertTrue(passphraseFile().exists())

        val readBack = manager(keyStore).getPassphrase()
        assertArrayEquals(passphrase, readBack)
        assertEquals(0, keyStore.deleteCount)
    }

    @Test
    fun `a key that cannot be deleted is not retried into a loop`() {
        // deleteKey failing means the alias is stuck, so a retry would resolve to the same unusable
        // key. The caller still has to hand back a working passphrase for this session rather than
        // throw — the database has to open.
        val keyStore = FakeKeyStore().apply { deleteSucceeds = false }

        val passphrase = manager(keyStore).getPassphrase()

        assertEquals(32, passphrase.size)
        assertEquals("deletion should be attempted once, not retried", 1, keyStore.deleteCount)
    }

    private fun sidecar(suffix: String) = File(databaseFile().path + suffix)

    /** What a death part-way through "Start over" leaves: the intent, and the log already moved. */
    private fun interruptedStartOver(): FlakyKeyStore {
        val (keyStore, _) = installed()
        sidecar("-wal").writeText("the newest notes")
        File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER)
            .writeText("123\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")
        check(sidecar("-wal").renameTo(sidecar("-wal.quarantined-123")))
        return keyStore
    }

    @Test
    fun `an interrupted start over is finished before the database can open without its log`() {
        val keyStore = interruptedStartOver()
        val before = databaseFile().readBytes()

        manager(keyStore).getPassphrase()

        assertFalse(databaseFile().exists())
        assertArrayEquals(before, sidecar(".quarantined-123").readBytes())
        assertEquals("the newest notes", sidecar("-wal.quarantined-123").readText())
        assertEquals(1, preservedFiles().size)
        assertFalse(File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER).exists())
        assertEquals("the user was not told", 123L, DatabaseRecoveryNotice.pending(context))
    }

    @Test
    fun `a file that cannot be moved leaves every other file where it was`() {
        installed()
        sidecar("-wal").writeText("the newest notes")

        val moved = PlaintextDatabaseMigrator.quarantineDatabaseFiles(
            context, NotelikeusDatabase.DATABASE_NAME, 5L,
        ) { from, to -> from.name != NotelikeusDatabase.DATABASE_NAME && from.renameTo(to) }

        assertFalse(moved)
        assertTrue(databaseFile().exists())
        assertEquals("the newest notes", sidecar("-wal").readText())
    }

    private fun marker() = File(context.filesDir, DatabaseKeyManager.START_OVER_MARKER)

    /** A finished "Start over" whose marker could not be deleted, then a replacement with notes. */
    @Test
    fun `a marker that outlives a finished start over never touches the replacement`() {
        val (keyStore, _) = installed()
        val oldNotes = databaseFile().readBytes()
        sidecar("-wal").writeText("old newest notes")
        manager(keyStore).startOverKeepingOldFiles()
        val suffix = databaseFile().parentFile!!.list()!!.first { "quarantined-" in it }.substringAfterLast('-')
        marker().writeText("$suffix\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")

        val replacementKey = manager(keyStore).getPassphrase()
        databaseFile().writeBytes(ByteArray(4096) { 9 })
        sidecar("-wal").writeText("notes written since")
        val preserved = preservedFiles().single().readBytes()
        marker().writeText("$suffix\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")

        repeat(2) { assertArrayEquals(replacementKey, manager(keyStore).getPassphrase()) }

        assertArrayEquals(ByteArray(4096) { 9 }, databaseFile().readBytes())
        assertEquals("notes written since", sidecar("-wal").readText())
        assertArrayEquals("the preserved database was overwritten", oldNotes,
            sidecar(".quarantined-$suffix").readBytes())
        assertEquals("old newest notes", sidecar("-wal.quarantined-$suffix").readText())
        assertArrayEquals(preserved, preservedFiles().single().readBytes())
        assertFalse(marker().exists())
    }

    /** With no passphrase file to begin with, a second pass must not set aside the new one. */
    @Test
    fun `a surviving marker does not replace the replacement's passphrase`() {
        encryptedDatabase()
        val keyStore = FlakyKeyStore()
        manager(keyStore).startOverKeepingOldFiles()
        val suffix = databaseFile().parentFile!!.list()!!.single().substringAfterLast('-')
        val replacementKey = manager(keyStore).getPassphrase()
        encryptedDatabase()
        marker().writeText("$suffix\n${NotelikeusDatabase.DATABASE_NAME}\nend\n")

        assertArrayEquals(replacementKey, manager(keyStore).getPassphrase())
        assertTrue(preservedFiles().isEmpty())
    }

    @Test
    fun `a marker cut off inside the database name is not acted on`() {
        val (keyStore, passphrase) = installed()
        val before = snapshot()
        marker().writeText("123\n${NotelikeusDatabase.DATABASE_NAME.dropLast(3)}")

        assertArrayEquals(passphrase, manager(keyStore).getPassphrase())

        assertEquals(before, snapshot())
        assertTrue(preservedFiles().isEmpty())
        assertFalse(marker().exists())
    }

    @Test
    fun `a move that cannot be undone is finished at the next launch, not opened half moved`() {
        val (keyStore, _) = installed()
        val notes = databaseFile().readBytes()
        sidecar("-wal").writeText("the newest notes")
        // The database will not move, and neither will the log back.
        val stuck = DatabaseKeyManager(context, keyStore, legacy) { from, to ->
            from.name != NotelikeusDatabase.DATABASE_NAME && "quarantined" !in from.name && from.renameTo(to)
        }

        assertThrows(DatabaseLockedException::class.java) { stuck.startOverKeepingOldFiles() }
        assertTrue("nothing remembers the half-finished move", marker().exists())
        assertThrows(DatabaseLockedException::class.java) { stuck.getPassphrase() }

        manager(keyStore).getPassphrase()

        val suffix = databaseFile().parentFile!!.list()!!.first { "quarantined-" in it }.substringAfterLast('-')
        assertArrayEquals(notes, sidecar(".quarantined-$suffix").readBytes())
        assertEquals("the newest notes", sidecar("-wal.quarantined-$suffix").readText())
        assertFalse(marker().exists())
    }

    @Test
    fun `an earlier preserved file is never renamed over`() {
        installed()
        sidecar(".quarantined-5").writeText("an earlier database")

        assertFalse(PlaintextDatabaseMigrator.quarantineDatabaseFiles(
            context, NotelikeusDatabase.DATABASE_NAME, 5L))

        assertEquals("an earlier database", sidecar(".quarantined-5").readText())
        assertTrue(databaseFile().exists())
    }
}

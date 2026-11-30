package com.aus.notelikeus.data.attachments

import android.content.Context
import android.security.keystore.KeyPermanentlyInvalidatedException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import okio.Path.Companion.toPath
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
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.security.InvalidKeyException
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec

/**
 * An in-memory [AttachmentKeyRing]: index 0 is the newest key. With [newKeysDead], every key it
 * generates is dead too: a Keystore that refuses every key.
 */
private class FakeKeyRing(vararg initial: SecretKey, private val newKeysDead: Boolean = false) : AttachmentKeyRing {
    val keys = initial.toMutableList()
    var added = 0
        private set
    var removed = 0
        private set

    override fun keys(): List<SecretKey> = synchronized(this) { keys.toList() }

    override fun addKey(): SecretKey = synchronized(this) {
        (if (newKeysDead) deadKey() else freshKey()).also { keys.add(0, it); added++ }
    }

    override fun removeKey(key: SecretKey): Boolean = synchronized(this) {
        keys.removeIf { it === key }.also { if (it) removed++ }
    }

    companion object {
        fun freshKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

        /**
         * A key that exists but cannot encrypt or decrypt: the shape of an invalidated Keystore key.
         * 7 bytes is not a legal AES length, so `Cipher.init` throws as an invalidated key does.
         */
        fun deadKey(): SecretKey = SecretKeySpec(ByteArray(7), "AES")

        fun isDead(key: SecretKey): Boolean = key.encoded?.size == 7
    }
}

/**
 * A key ring that behaves like AndroidKeyStore where it matters for concurrency: [addKey] picks the
 * next generation, takes a moment, then stores the key under it, and storing under a generation that
 * already exists replaces the key there, as `KeyGenerator.generateKey` does for an existing alias.
 */
private class RacyKeyRing(first: SecretKey) : AttachmentKeyRing {
    private val slots = java.util.TreeMap<Int, SecretKey>().apply { put(0, first) }
    private val generations = AtomicInteger()
    val generated: Int get() = generations.get()

    override fun keys(): List<SecretKey> = synchronized(slots) { slots.descendingMap().values.toList() }

    override fun addKey(): SecretKey {
        val generation = synchronized(slots) { slots.lastKey() + 1 }
        Thread.sleep(100)
        val key = FakeKeyRing.freshKey()
        synchronized(slots) { slots[generation] = key }
        generations.incrementAndGet()
        return key
    }

    override fun removeKey(key: SecretKey): Boolean = synchronized(slots) { slots.values.removeIf { it === key } }
}

/** What AndroidKeyStore throws for an invalidated key; the fakes' dead keys throw it too. */
private fun deadKeyFailure() = KeyPermanentlyInvalidatedException("key permanently invalidated")

/**
 * A real `android.security.KeyStoreException` whose [android.security.KeyStoreException.isTransientFailure]
 * is [transient]. Its constructor is hidden from the SDK stubs, so it is found by reflection and the
 * code is picked by asking the class itself, not by hard-coding Keystore's internal numbering.
 */
private fun keystoreError(transient: Boolean): android.security.KeyStoreException {
    val make = android.security.KeyStoreException::class.java
        .getConstructor(Int::class.javaPrimitiveType, String::class.java)
    return (-300..300).asSequence()
        .map { make.newInstance(it, "Keystore error $it") }
        .first { it.isTransientFailure == transient }
}

/** A passing failure in the shape AndroidKeyStore reports it: a plain [InvalidKeyException] around its error. */
private fun busyKeystore() = InvalidKeyException("Keystore operation failed", keystoreError(transient = true))

/** A lasting failure in the same shape, such as a key blob the Keystore can no longer read. */
private fun brokenKeyBlob() = InvalidKeyException("Keystore operation failed", keystoreError(transient = false))

/**
 * A protector over [ring] whose dead keys ([FakeKeyRing.deadKey]) fail the way a real invalidated key
 * does, with [KeyPermanentlyInvalidatedException], when sealing and when probed.
 */
private fun ringProtector(
    ring: AttachmentKeyRing,
    sealWith: (SecretKey, ByteArray, ByteArray) -> ByteArray = AttachmentBytesCodec::seal,
    probe: (SecretKey) -> Unit = KeyRingAttachmentBytesProtector::probeKey,
) = KeyRingAttachmentBytesProtector(
    ring,
    sealWith = { key, plaintext, aad ->
        if (FakeKeyRing.isDead(key)) throw deadKeyFailure()
        sealWith(key, plaintext, aad)
    },
    probe = { key ->
        if (FakeKeyRing.isDead(key)) throw deadKeyFailure()
        probe(key)
    },
)

/** A JPEG start-of-image marker followed by some bytes, so "is this plaintext?" is easy to see. */
private val JPEG = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3, 4, 5, 6, 7, 8)

private fun ByteArray.startsWithJpegMarker(): Boolean =
    size >= 2 && this[0] == 0xFF.toByte() && this[1] == 0xD8.toByte()

/**
 * SEC-04: picture bytes on Android are sealed at rest, and keep opening for every reader.
 *
 * Every reader goes through one of two doors: [AndroidAttachmentLocalStorage.readBytes] for legacy
 * `file:` pictures (image loading, upload, backup export, conflict copies) and
 * [FileAttachmentStagingStore.readBytes] for staged pictures (the same, plus guest adoption). So
 * those two doors are what these tests drive.
 */
@RunWith(RobolectricTestRunner::class)
class AndroidPictureSealingTest {

    private lateinit var context: Context
    private lateinit var attachments: File
    private lateinit var staging: File

    @Before
    fun setUp() {
        context = RuntimeEnvironment.getApplication()
        attachments = File(context.filesDir, "attachments")
        staging = File(context.filesDir, "pending-attachments")
        cleanUp()
    }

    @After
    fun cleanUp() {
        listOf("attachments", "pending-attachments", "attachments-quarantine", "pending-attachments-quarantine")
            .forEach { File(context.filesDir, it).deleteRecursively() }
    }

    private fun stagingStore(protector: AttachmentBytesProtector) = FileAttachmentStagingStore(
        root = staging.absolutePath.toPath(),
        ioDispatcher = Dispatchers.Unconfined,
        protector = protector,
    )

    private fun stagedFile(owner: String, id: String) = File(File(staging, owner), "$id.bin")

    // --- What is on disk -------------------------------------------------------------------

    @Test
    fun `negative control - without a seal the picture is written to disk as plaintext`() = runTest {
        val store = stagingStore(NoopAttachmentBytesProtector)
        assertNotNull(store.stage("att-1", "owner-a", null, JPEG, "image/jpeg"))

        val onDisk = stagedFile("owner-a", "att-1").readBytes()
        assertArrayEquals("this is the exposure SEC-04 describes", JPEG, onDisk)
        assertTrue(onDisk.startsWithJpegMarker())
    }

    @Test
    fun `a staged picture is ciphertext on disk, bound to its owner and id`() = runTest {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        val store = stagingStore(protector)
        assertNotNull(store.stage("att-1", "owner-a", null, JPEG, "image/jpeg"))

        val onDisk = stagedFile("owner-a", "att-1").readBytes()
        assertTrue(AttachmentBytesCodec.looksSealed(onDisk))
        assertFalse(onDisk.startsWithJpegMarker())
        assertFalse(onDisk.toList().windowed(JPEG.size).any { it == JPEG.toList() })

        assertArrayEquals(JPEG, store.readBytes("att-1", "owner-a"))
        assertNull("another owner's identity must not open it", protector.open(onDisk, "owner-b/att-1".toByteArray()))
        assertNull("another id must not open it", protector.open(onDisk, "owner-a/att-2".toByteArray()))
    }

    @Test
    fun `a legacy file picture is ciphertext on disk and reads back through local storage`() {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        val storage = AndroidAttachmentLocalStorage(context, protector)

        val path = storage.persistImageBytes(JPEG, "jpg")
        assertNotNull(path)
        val file = File(localFilePath(path!!)!!)

        assertTrue(AttachmentBytesCodec.looksSealed(file.readBytes()))
        assertFalse(file.readBytes().startsWithJpegMarker())
        assertArrayEquals(JPEG, storage.readBytes(path))
        assertNull(protector.open(file.readBytes(), "some-other-picture.jpg".toByteArray()))
    }

    @Test
    fun `guest adoption re-seals the picture under the account's identity`() = runTest {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        val store = stagingStore(protector)
        store.stage("att-1", "guest", 7L, JPEG, "image/jpeg")

        // What AttachmentSyncService.adoptGuestStagedAttachments does, step by step.
        val bytes = store.readBytes("att-1", "guest")
        assertNotNull(bytes)
        assertNotNull(store.stage("att-1", "user-1", 7L, bytes!!, "image/jpeg"))
        store.release("att-1", "guest")

        val adopted = stagedFile("user-1", "att-1").readBytes()
        assertTrue(AttachmentBytesCodec.looksSealed(adopted))
        assertArrayEquals(JPEG, store.readBytes("att-1", "user-1"))
        assertNull(protector.open(adopted, "guest/att-1".toByteArray()))
    }

    // --- Key loss ----------------------------------------------------------------------------

    @Test
    fun `a key that cannot encrypt is retired by adding a key, and older pictures still open`() {
        val old = FakeKeyRing.freshKey()
        val ring = FakeKeyRing(old)
        val protector = ringProtector(ring)
        val before = protector.seal(JPEG, "before.jpg".toByteArray())

        // The newest key dies, the way an invalidated Keystore key does: it exists, but fails.
        ring.keys.add(0, FakeKeyRing.deadKey())

        val after = protector.seal(JPEG, "after.jpg".toByteArray())
        assertEquals("one new key, exactly once", 1, ring.added)
        assertArrayEquals(JPEG, protector.open(after, "after.jpg".toByteArray()))
        assertArrayEquals("the old key is kept, never deleted", JPEG, protector.open(before, "before.jpg".toByteArray()))

        protector.seal(JPEG, "third.jpg".toByteArray())
        assertEquals("a healthy newest key is not rotated again", 1, ring.added)
    }

    @Test
    fun `a lost key leaves the sealed file untouched and new pictures still work`() = runTest {
        val store = stagingStore(ringProtector(FakeKeyRing(FakeKeyRing.freshKey())))
        store.stage("att-1", "owner-a", null, JPEG, "image/jpeg")
        val sealedBefore = stagedFile("owner-a", "att-1").readBytes()

        // The alias is gone (for example a Keystore wipe), so a new key is all there is.
        val afterLoss = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        val storeAfterLoss = stagingStore(afterLoss)
        assertNull(storeAfterLoss.readBytes("att-1", "owner-a"))
        AttachmentAtRestMigrator.migratePendingStagingRoot(staging, afterLoss)
        assertArrayEquals("preserved byte for byte", sealedBefore, stagedFile("owner-a", "att-1").readBytes())

        assertNotNull(storeAfterLoss.stage("att-2", "owner-a", null, JPEG, "image/jpeg"))
        assertArrayEquals(JPEG, storeAfterLoss.readBytes("att-2", "owner-a"))
    }

    @Test
    fun `a Keystore that refuses every key refuses the picture instead of writing plaintext`() = runTest {
        val ring = FakeKeyRing(
            *Array(KeyRingAttachmentBytesProtector.MAX_KEYS) { FakeKeyRing.deadKey() },
            newKeysDead = true,
        )
        val store = stagingStore(ringProtector(ring))

        repeat(20) { i -> assertNull(store.stage("att-$i", "owner-a", null, JPEG, "image/jpeg")) }
        assertFalse(stagedFile("owner-a", "att-0").exists())
        assertTrue("the ring stays bounded", ring.keys().size <= KeyRingAttachmentBytesProtector.MAX_KEYS)
    }

    @Test
    fun `key aliases keep generation 0 as the original alias`() {
        assertEquals(AndroidAttachmentBytesProtector.ATTACHMENT_ALIAS, AndroidAttachmentKeyRing.aliasFor(0))
        assertEquals("notelikeus_attachment_aes.g3", AndroidAttachmentKeyRing.aliasFor(3))
        assertEquals(0, AndroidAttachmentKeyRing.generationOf("notelikeus_attachment_aes"))
        assertEquals(3, AndroidAttachmentKeyRing.generationOf("notelikeus_attachment_aes.g3"))
        assertNull(AndroidAttachmentKeyRing.generationOf("notelikeus_db_passphrase_aes"))
        assertNull(AndroidAttachmentKeyRing.generationOf("notelikeus_attachment_aes.g0"))
        assertNull(AndroidAttachmentKeyRing.generationOf("notelikeus_attachment_aes.gx"))
    }

    @Test
    fun `two pictures failing on a dead key at once share one new key, and both open`() {
        val dead = FakeKeyRing.deadKey()
        val ring = RacyKeyRing(dead)
        // Both callers must have tried the dead key before either may rotate: that is the race.
        val bothFailed = java.util.concurrent.CyclicBarrier(2)
        val protector = KeyRingAttachmentBytesProtector(ring, sealWith = { key, plaintext, aad ->
            if (key === dead) {
                bothFailed.await(5, java.util.concurrent.TimeUnit.SECONDS)
                throw deadKeyFailure()
            }
            AttachmentBytesCodec.seal(key, plaintext, aad)
        })
        val start = java.util.concurrent.CountDownLatch(1)
        val sealed = arrayOfNulls<ByteArray>(2)
        val threads = (0..1).map { i ->
            Thread {
                start.await()
                sealed[i] = protector.seal(JPEG + byteArrayOf(i.toByte()), "pic-$i".toByteArray())
            }.apply { start() }
        }
        start.countDown()
        threads.forEach { it.join() }

        (0..1).forEach { i ->
            assertArrayEquals(
                "picture $i must still open after the rotation",
                JPEG + byteArrayOf(i.toByte()),
                protector.open(sealed[i]!!, "pic-$i".toByteArray()),
            )
        }
        assertEquals("one rotation, not one per caller", 1, ring.generated)
    }

    @Test
    fun `a passing Keystore error, reported as InvalidKeyException, refuses that picture but changes no key`() {
        val ring = FakeKeyRing(FakeKeyRing.freshKey())
        var failNext = true
        val protector = ringProtector(ring, sealWith = { key, plaintext, aad ->
            if (failNext) {
                failNext = false
                throw busyKeystore()
            }
            AttachmentBytesCodec.seal(key, plaintext, aad)
        })

        assertTrue(runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.isFailure)
        assertEquals("no alias spent on a passing error", 0, ring.added)
        val retried = protector.seal(JPEG, "a.jpg".toByteArray())
        assertArrayEquals(JPEG, protector.open(retried, "a.jpg".toByteArray()))
        assertEquals(1, ring.keys().size)
    }

    @Test
    fun `a full ring where no key works refuses the picture and deletes nothing`() {
        val ring = FakeKeyRing(*Array(KeyRingAttachmentBytesProtector.MAX_KEYS) { FakeKeyRing.deadKey() })
        val protector = ringProtector(ring)

        val failure = runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.exceptionOrNull()

        assertTrue(failure is IllegalStateException)
        assertEquals("a fault in the whole Keystore must not delete every key", 0, ring.removed)
        assertEquals(KeyRingAttachmentBytesProtector.MAX_KEYS, ring.keys().size)
    }

    @Test
    fun `a key the Keystore reports permanently broken, without KPIE, is replaced`() {
        val broken = FakeKeyRing.freshKey()
        val ring = FakeKeyRing(broken)
        val protector = ringProtector(ring, sealWith = { key, plaintext, aad ->
            if (key === broken) throw brokenKeyBlob()
            AttachmentBytesCodec.seal(key, plaintext, aad)
        })

        val sealed = protector.seal(JPEG, "a.jpg".toByteArray())

        assertEquals(1, ring.added)
        assertArrayEquals(JPEG, protector.open(sealed, "a.jpg".toByteArray()))
    }

    @Test
    fun `when the Keystore gives no verdict, a key is retired only after failing for a minute`() {
        val stuck = FakeKeyRing.freshKey()
        val ring = FakeKeyRing(stuck)
        var clock = 0L
        val protector = KeyRingAttachmentBytesProtector(
            ring,
            sealWith = { key, plaintext, aad ->
                if (key === stuck) throw InvalidKeyException("no verdict")
                AttachmentBytesCodec.seal(key, plaintext, aad)
            },
            verdictOf = { null },
            now = { clock },
        )

        for (at in listOf(0L, 20_000L, 40_000L)) {
            clock = at
            assertTrue(runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.isFailure)
        }
        assertEquals("three failures inside a minute are not enough", 0, ring.added)

        clock = 61_000L
        val sealed = protector.seal(JPEG, "a.jpg".toByteArray())
        assertEquals(1, ring.added)
        assertArrayEquals(JPEG, protector.open(sealed, "a.jpg".toByteArray()))
    }

    @Test
    fun `a success clears a key's failure history`() {
        val flaky = FakeKeyRing.freshKey()
        val ring = FakeKeyRing(flaky)
        var clock = 0L
        var failing = true
        val protector = KeyRingAttachmentBytesProtector(
            ring,
            sealWith = { key, plaintext, aad ->
                if (failing) throw InvalidKeyException("no verdict")
                AttachmentBytesCodec.seal(key, plaintext, aad)
            },
            verdictOf = { null },
            now = { clock },
        )

        for (at in listOf(0L, 30_000L)) {
            clock = at
            assertTrue(runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.isFailure)
        }
        clock = 40_000L
        failing = false
        protector.seal(JPEG, "a.jpg".toByteArray())
        failing = true
        for (at in listOf(70_000L, 90_000L)) {
            clock = at
            assertTrue(runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.isFailure)
        }

        assertEquals("the count started again after the success", 0, ring.added)
    }

    @Test
    fun `the Keystore's own verdict reads KPIE as dead, a lasting error as dead, a passing one as not`() {
        assertEquals(true, KeyRingAttachmentBytesProtector.keystoreVerdict(deadKeyFailure()))
        assertEquals(true, KeyRingAttachmentBytesProtector.keystoreVerdict(brokenKeyBlob()))
        assertEquals(false, KeyRingAttachmentBytesProtector.keystoreVerdict(busyKeystore()))
        assertNull(KeyRingAttachmentBytesProtector.keystoreVerdict(InvalidKeyException("no Keystore error inside")))
    }

    @Test
    fun `pruning at the cap never removes a key that still opens pictures`() {
        val healthy = List(KeyRingAttachmentBytesProtector.MAX_KEYS - 1) { FakeKeyRing.freshKey() }
        val ring = FakeKeyRing(*healthy.toTypedArray())
        val protector = ringProtector(ring)
        val old = healthy.mapIndexed { i, key -> i to AttachmentBytesCodec.seal(key, JPEG, "old-$i".toByteArray()) }
        ring.keys.add(0, FakeKeyRing.deadKey())

        val fresh = protector.seal(JPEG, "new.jpg".toByteArray())

        assertEquals("only the dead key went", 1, ring.removed)
        assertArrayEquals(JPEG, protector.open(fresh, "new.jpg".toByteArray()))
        old.forEach { (i, bytes) -> assertArrayEquals(JPEG, protector.open(bytes, "old-$i".toByteArray())) }
    }

    @Test
    fun `at the cap, a working key whose probe hits a passing Keystore error is kept`() {
        val healthy = List(KeyRingAttachmentBytesProtector.MAX_KEYS - 1) { FakeKeyRing.freshKey() }
        val busy = healthy[2]
        val ring = FakeKeyRing(*healthy.toTypedArray())
        val protector = ringProtector(ring, probe = { key ->
            if (key === busy) throw busyKeystore()
            KeyRingAttachmentBytesProtector.probeKey(key)
        })
        val sealedUnderBusy = AttachmentBytesCodec.seal(busy, JPEG, "busy.jpg".toByteArray())
        ring.keys.add(0, FakeKeyRing.deadKey())

        protector.seal(JPEG, "new.jpg".toByteArray())

        assertEquals("only the dead key went", 1, ring.removed)
        assertTrue("the busy key is still in the ring", ring.keys().any { it === busy })
        assertArrayEquals(JPEG, protector.open(sealedUnderBusy, "busy.jpg".toByteArray()))
    }

    @Test
    fun `a key that looks dead to only one of the two probes is kept`() {
        val healthy = List(KeyRingAttachmentBytesProtector.MAX_KEYS - 1) { FakeKeyRing.freshKey() }
        val flaky = healthy[0]
        var flakyProbes = 0
        val ring = FakeKeyRing(*healthy.toTypedArray())
        val protector = ringProtector(ring, probe = { key ->
            if (key === flaky && flakyProbes++ == 0) throw deadKeyFailure()
            KeyRingAttachmentBytesProtector.probeKey(key)
        })
        ring.keys.add(0, FakeKeyRing.deadKey())

        protector.seal(JPEG, "new.jpg".toByteArray())

        assertEquals(1, ring.removed)
        assertTrue(ring.keys().any { it === flaky })
    }

    @Test
    fun `a full ring with no key proven dead refuses the picture and deletes nothing`() {
        val ring = FakeKeyRing(*Array(KeyRingAttachmentBytesProtector.MAX_KEYS) { FakeKeyRing.freshKey() })
        val newest = ring.keys().first()
        // The newest key says "permanently invalid" when sealing but passes every probe: no proof.
        val protector = KeyRingAttachmentBytesProtector(ring, sealWith = { key, plaintext, aad ->
            if (key === newest) throw deadKeyFailure()
            AttachmentBytesCodec.seal(key, plaintext, aad)
        })

        val failure = runCatching { protector.seal(JPEG, "a.jpg".toByteArray()) }.exceptionOrNull()

        assertTrue(failure is IllegalStateException)
        assertTrue(failure!!.message!!, failure.message!!.contains("no key is proven permanently dead"))
        assertEquals(0, ring.removed)
        assertEquals(0, ring.added)
    }

    // --- Migrating an existing install -------------------------------------------------------

    private fun writeLegacyStaged(owner: String, id: String, bytes: ByteArray) {
        val dir = File(staging, owner).apply { mkdirs() }
        File(dir, "$id.bin").writeBytes(bytes)
        File(dir, "$id.json").writeText(
            """{"attachmentId":"$id","ownerId":"$owner","noteId":1,"mimeType":"image/jpeg","sizeBytes":${bytes.size},"createdAt":1}""",
        )
    }

    private fun allPictureFiles(): List<File> =
        (attachments.walkTopDown() + staging.walkTopDown())
            .filter { it.isFile && !it.name.endsWith(".json") }
            .toList()

    @Test
    fun `an existing install migrates to ciphertext without losing a picture, and a rerun changes nothing`() = runTest {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        attachments.mkdirs()
        val legacy = (1..3).associate { i -> "legacy-$i.jpg" to JPEG + byteArrayOf(i.toByte()) }
        legacy.forEach { (name, bytes) -> File(attachments, name).writeBytes(bytes) }
        writeLegacyStaged("guest", "att-g", JPEG + byteArrayOf(10))
        writeLegacyStaged("user-1", "att-u", JPEG + byteArrayOf(11))
        assertTrue("before: plaintext on disk", allPictureFiles().all { it.readBytes().startsWithJpegMarker() })

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)
        AttachmentAtRestMigrator.migratePendingStagingRoot(staging, protector)

        val files = allPictureFiles()
        assertEquals("no file appeared or vanished", 5, files.size)
        files.forEach {
            assertTrue("${it.name} is sealed", AttachmentBytesCodec.looksSealed(it.readBytes()))
            assertFalse("${it.name} is not a JPEG", it.readBytes().startsWithJpegMarker())
        }

        val storage = AndroidAttachmentLocalStorage(context, protector)
        legacy.forEach { (name, bytes) ->
            assertArrayEquals(bytes, storage.readBytes(fileStoragePath(File(attachments, name).absolutePath)))
        }
        val store = stagingStore(protector)
        assertArrayEquals(JPEG + byteArrayOf(10), store.readBytes("att-g", "guest"))
        assertArrayEquals(JPEG + byteArrayOf(11), store.readBytes("att-u", "user-1"))

        val snapshot = files.associateWith { it.readBytes() }
        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)
        AttachmentAtRestMigrator.migratePendingStagingRoot(staging, protector)
        snapshot.forEach { (file, bytes) -> assertArrayEquals("rerun rewrote ${file.name}", bytes, file.readBytes()) }
    }

    @Test
    fun `a picture that cannot be sealed stays where it is, readable, and is sealed on a later start`() {
        attachments.mkdirs()
        val picture = File(attachments, "legacy.jpg").apply { writeBytes(JPEG) }
        val broken = ringProtector(
            FakeKeyRing(*Array(KeyRingAttachmentBytesProtector.MAX_KEYS) { FakeKeyRing.deadKey() }, newKeysDead = true),
        )

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, broken)

        assertArrayEquals("left in place, not quarantined", JPEG, picture.readBytes())
        assertFalse(File(context.filesDir, "attachments-quarantine").exists())
        assertArrayEquals(JPEG, AndroidAttachmentLocalStorage(context, broken).readBytes(fileStoragePath(picture.absolutePath)))

        val healthy = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, healthy)
        assertTrue(AttachmentBytesCodec.looksSealed(picture.readBytes()))
        assertArrayEquals(JPEG, healthy.open(picture.readBytes(), picture.name.toByteArray()))
    }

    @Test
    fun `a crash after publishing the ciphertext does not leave the plaintext copy behind`() {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        attachments.mkdirs()
        // Steps 1-3 done, step 4 (delete the backup) never ran.
        File(attachments, "legacy.jpg").writeBytes(protector.seal(JPEG, "legacy.jpg".toByteArray()))
        val backup = File(attachments, "legacy.jpg${AttachmentAtRestMigrator.BACKUP_SUFFIX}").apply { writeBytes(JPEG) }

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)

        assertFalse("plaintext backup must not outlive the swap", backup.exists())
        assertArrayEquals(JPEG, protector.open(File(attachments, "legacy.jpg").readBytes(), "legacy.jpg".toByteArray()))
    }

    @Test
    fun `a backup that differs from the published file is kept, never deleted`() {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        attachments.mkdirs()
        File(attachments, "legacy.jpg").writeBytes(protector.seal(JPEG, "legacy.jpg".toByteArray()))
        val other = JPEG + byteArrayOf(42)
        val backup = File(attachments, "legacy.jpg${AttachmentAtRestMigrator.BACKUP_SUFFIX}").apply { writeBytes(other) }

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)

        assertArrayEquals(other, backup.readBytes())
    }

    @Test
    fun `a crash before the swap started leaves no stray ciphertext`() {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        attachments.mkdirs()
        val picture = File(attachments, "legacy.jpg").apply { writeBytes(JPEG) }
        val stray = File(attachments, "legacy.jpg${AttachmentAtRestMigrator.TEMP_SUFFIX}")
            .apply { writeBytes(protector.seal(JPEG, "legacy.jpg".toByteArray())) }

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)

        assertFalse(stray.exists())
        assertArrayEquals(JPEG, protector.open(picture.readBytes(), "legacy.jpg".toByteArray()))
    }

    @Test
    fun `pictures an earlier version quarantined are brought back and sealed`() = runTest {
        val protector = ringProtector(FakeKeyRing(FakeKeyRing.freshKey()))
        attachments.mkdirs()
        File(context.filesDir, "attachments-quarantine").apply { mkdirs() }
            .let { File(it, "legacy.jpg.1764000000000").writeBytes(JPEG) }
        // The old staging quarantine dropped the owner directory but left the metadata behind.
        writeLegacyStaged("user-1", "att-u", JPEG)
        File(staging, "user-1/att-u.bin").delete()
        File(context.filesDir, "pending-attachments-quarantine").apply { mkdirs() }
            .let { File(it, "att-u.bin.1764000000000").writeBytes(JPEG) }

        AttachmentAtRestMigrator.migrateAttachmentsRoot(attachments, protector)
        AttachmentAtRestMigrator.migratePendingStagingRoot(staging, protector)

        val restored = File(attachments, "legacy.jpg")
        assertTrue(AttachmentBytesCodec.looksSealed(restored.readBytes()))
        assertArrayEquals(JPEG, AndroidAttachmentLocalStorage(context, protector).readBytes(fileStoragePath(restored.absolutePath)))
        assertTrue(AttachmentBytesCodec.looksSealed(stagedFile("user-1", "att-u").readBytes()))
        assertArrayEquals(JPEG, stagingStore(protector).readBytes("att-u", "user-1"))
        assertFalse(File(context.filesDir, "attachments-quarantine").exists())
        assertFalse(File(context.filesDir, "pending-attachments-quarantine").exists())
    }
}

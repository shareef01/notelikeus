package com.aus.notelikeus.data.attachments

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore

/**
 * The real AndroidKeyStore behind [AndroidAttachmentKeyRing].
 *
 * Two things only a device can show: keys loaded by separate [AndroidAttachmentKeyRing.keys] calls
 * compare equal (the rotation lock relies on that to see that another caller already rotated, and
 * [AndroidAttachmentKeyRing.removeKey] relies on it to find the alias), and removing one key leaves the
 * others, and the pictures they sealed, alone.
 */
@RunWith(AndroidJUnit4::class)
class AttachmentKeyRingDeviceTest {
    private val ring = AndroidAttachmentKeyRing()

    @Before
    @After
    fun dropAttachmentKeys() {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        keyStore.aliases().toList()
            .filter { AndroidAttachmentKeyRing.generationOf(it) != null }
            .forEach { keyStore.deleteEntry(it) }
    }

    @Test
    fun keysLoadedSeparatelyAreEqualAndRemovingOneKeepsTheOthers() {
        ring.addKey()
        ring.addKey()
        assertEquals(2, ring.keys().size)
        assertEquals("the same Keystore key, loaded twice, is equal", ring.keys()[0], ring.keys()[0])
        assertTrue(ring.keys()[0] != ring.keys()[1])

        val older = ring.keys()[1]
        val sealed = AttachmentBytesCodec.seal(older, byteArrayOf(1, 2, 3), "old".toByteArray())

        ring.removeKey(ring.keys()[0])

        val left = ring.keys()
        assertEquals(1, left.size)
        assertEquals(older, left.single())
        assertArrayEquals(byteArrayOf(1, 2, 3), AttachmentBytesCodec.open(left.single(), sealed, "old".toByteArray()))
    }

    @Test
    fun theProtectorSealsAndOpensThroughTheRealRing() {
        val protector = KeyRingAttachmentBytesProtector(ring)
        val sealed = protector.seal(byteArrayOf(9, 8, 7), "pic".toByteArray())
        assertArrayEquals(byteArrayOf(9, 8, 7), protector.open(sealed, "pic".toByteArray()))
        assertEquals("one key, created on first use", 1, ring.keys().size)
        assertTrue(KeyRingAttachmentBytesProtector.canInitialise(ring.keys().single()))
    }
}

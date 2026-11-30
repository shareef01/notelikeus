package com.aus.notelikeus.data.attachments

import com.aus.notelikeus.data.local.AndroidPassphraseKeyStore
import com.aus.notelikeus.util.AppLog
import java.security.KeyStore
import javax.crypto.SecretKey

/**
 * The AndroidKeyStore keys that seal picture bytes, behind a seam so key loss can be tested.
 *
 * A real key cannot be invalidated from a test (that takes a lock-screen reset or a device
 * transfer), so without this seam the recovery below could only be reasoned about, which is the
 * same reason [com.aus.notelikeus.data.local.PassphraseKeyStore] exists for the database key.
 */
internal interface AttachmentKeyRing {
    /** Every attachment key that can still be loaded, newest first. Empty before the first seal. */
    fun keys(): List<SecretKey>

    /** Generates a key under a new alias and makes it the newest. Existing aliases are kept. */
    fun addKey(): SecretKey
}

/**
 * AES-GCM [AttachmentBytesProtector] over an [AttachmentKeyRing].
 *
 * Key loss is handled the way [com.aus.notelikeus.data.local.DatabaseKeyManager] handles it for the
 * database, with one difference: a key here protects files that already exist, so it is never
 * deleted.
 *
 * - A key that can no longer encrypt (an invalidated Keystore key still exists and fails only at
 *   `Cipher.init`) is retired by adding a new alias. New pictures are sealed under the new key, and
 *   older pictures still open under the old one whenever it can decrypt them.
 * - A sealed file that no key can open is left on disk unchanged, and [open] returns null. Nothing
 *   here deletes or rewrites it, so the bytes survive in case the key becomes readable again.
 */
internal class KeyRingAttachmentBytesProtector(
    private val ring: AttachmentKeyRing,
) : AttachmentBytesProtector {

    override fun looksSealed(payload: ByteArray): Boolean = AttachmentBytesCodec.looksSealed(payload)

    override fun seal(plaintext: ByteArray, aad: ByteArray): ByteArray {
        val keys = ring.keys()
        val current = keys.firstOrNull() ?: ring.addKey()
        return try {
            AttachmentBytesCodec.seal(current, plaintext, aad)
        } catch (error: Exception) {
            if (keys.size >= MAX_KEYS) throw error
            AppLog.warn(TAG, "Attachment key could not encrypt; adding a new key", error)
            AttachmentBytesCodec.seal(ring.addKey(), plaintext, aad)
        }
    }

    override fun open(payload: ByteArray, aad: ByteArray): ByteArray? {
        if (!looksSealed(payload)) return payload
        val keys = try {
            ring.keys()
        } catch (error: Exception) {
            AppLog.warn(TAG, "Could not load attachment keys", error)
            return null
        }
        for (key in keys) {
            try {
                return AttachmentBytesCodec.open(key, payload, aad)
            } catch (_: Exception) {
                // Wrong key, wrong identity, or a dead key: try the next one.
            }
        }
        AppLog.warn(TAG, "No attachment key opens these sealed bytes; leaving the file as it is")
        return null
    }

    internal companion object {
        const val TAG = "AttachmentCrypto"

        /**
         * Bounds how many aliases a Keystore that refuses every key can accumulate. Each rotation
         * happens only when a seal fails, so a healthy device stays on one key.
         */
        const val MAX_KEYS = 8
    }
}

/**
 * The real key ring. Generation 0 is the original alias, [ATTACHMENT_ALIAS], so every picture
 * sealed before rotation existed still opens. Later generations are `<alias>.g<n>`.
 */
internal class AndroidAttachmentKeyRing : AttachmentKeyRing {

    override fun keys(): List<SecretKey> {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.aliases().toList()
            .mapNotNull { alias -> generationOf(alias)?.let { it to alias } }
            .sortedByDescending { it.first }
            .mapNotNull { (_, alias) ->
                runCatching { keyStore.getKey(alias, null) as? SecretKey }.getOrNull()
            }
    }

    override fun addKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val newest = keyStore.aliases().toList().mapNotNull(::generationOf).maxOrNull()
        val alias = aliasFor(if (newest == null) 0 else newest + 1)
        return AndroidPassphraseKeyStore(alias).getOrCreateKey()
    }

    internal companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val ATTACHMENT_ALIAS = "notelikeus_attachment_aes"
        private const val GENERATION_MARKER = ".g"

        fun aliasFor(generation: Int): String =
            if (generation == 0) ATTACHMENT_ALIAS else "$ATTACHMENT_ALIAS$GENERATION_MARKER$generation"

        /** The generation an alias names, or null when it is not an attachment key. */
        fun generationOf(alias: String): Int? = when {
            alias == ATTACHMENT_ALIAS -> 0
            alias.startsWith(ATTACHMENT_ALIAS + GENERATION_MARKER) ->
                alias.removePrefix(ATTACHMENT_ALIAS + GENERATION_MARKER).toIntOrNull()?.takeIf { it > 0 }
            else -> null
        }
    }
}

/**
 * Android Keystore-backed [AttachmentBytesProtector].
 *
 * Uses dedicated aliases, never the SQLCipher passphrase key, so a passphrase rotation cannot
 * orphan picture files and vice versa.
 */
class AndroidAttachmentBytesProtector internal constructor(
    delegate: AttachmentBytesProtector,
) : AttachmentBytesProtector by delegate {

    constructor() : this(KeyRingAttachmentBytesProtector(AndroidAttachmentKeyRing()))

    companion object {
        const val ATTACHMENT_ALIAS = AndroidAttachmentKeyRing.ATTACHMENT_ALIAS
    }
}

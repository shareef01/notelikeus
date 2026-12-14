package com.aus.notelikeus.data.attachments

import android.os.Build
import android.security.keystore.KeyPermanentlyInvalidatedException
import com.aus.notelikeus.data.local.AndroidPassphraseKeyStore
import com.aus.notelikeus.util.AppLog
import java.security.InvalidKeyException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.SecretKey

/**
 * The AndroidKeyStore keys that seal picture bytes, behind a seam so key loss can be tested.
 *
 * A real key cannot be broken on purpose from a test, so without this seam the recovery below could
 * only be reasoned about, which is the same reason [com.aus.notelikeus.data.local.PassphraseKeyStore]
 * exists for the database key. These keys need no user authentication, so a lock-screen change does
 * not invalidate them; what does break them is a key blob the Keystore can no longer read or upgrade
 * (after an OTA, a restore, or Keystore corruption), which surfaces at `Cipher.init`. A key whose alias
 * is gone is simply missing from [keys].
 */
internal interface AttachmentKeyRing {
    /** Every attachment key that can still be loaded, newest first. Empty before the first seal. */
    fun keys(): List<SecretKey>

    /** Generates a key under a new alias and makes it the newest. Existing aliases are kept. */
    fun addKey(): SecretKey

    /**
     * Deletes [key], one of those [keys] returned. Only ever called for a key proven permanently
     * dead. Returns false when no alias holding [key] was found, so nothing was deleted.
     */
    fun removeKey(key: SecretKey): Boolean
}

/**
 * AES-GCM [AttachmentBytesProtector] over an [AttachmentKeyRing].
 *
 * Key loss is handled the way [com.aus.notelikeus.data.local.DatabaseKeyManager] handles it for the
 * database, with one difference: a key here protects files that already exist, so a key that still
 * works is never deleted.
 *
 * - A key is treated as permanently dead only on evidence ([isDead]): the Keystore says so outright,
 *   or the key has kept failing for [DEAD_AFTER_MS] without a success in between. A dead key is
 *   retired by adding a new alias. New pictures are sealed under the new key; older pictures still
 *   open under any older key that can decrypt them.
 * - Any other failure refuses that one picture and changes no key, so passing Keystore errors (a busy
 *   Keystore, too many open operations) neither use up aliases nor get a working key deleted.
 * - Rotation is serialized across every instance in the process by [ROTATION_LOCK]. Generating a key
 *   under an alias that already exists replaces it, so two callers rotating at once would otherwise
 *   both create the same alias, and the pictures sealed under the first of the two would never open.
 *   A caller that finds the ring already rotated past its failed key uses the newer key instead.
 * - At [MAX_KEYS], a key is removed only when two probes both fail with evidence it is dead, and only
 *   while some other key in the ring still passes a probe. Such a key can open no file, so removing
 *   it loses nothing; and a fault in the whole Keystore, which makes every key fail, deletes nothing.
 * - A sealed file that no key can open is left on disk unchanged, and [open] returns null.
 */
internal class KeyRingAttachmentBytesProtector(
    private val ring: AttachmentKeyRing,
    /** The encryption itself; a seam so tests can make the Keystore fail in ways a fake key cannot. */
    private val sealWith: (SecretKey, ByteArray, ByteArray) -> ByteArray = AttachmentBytesCodec::seal,
    /** Starts and finishes one operation with a key; throws when the key cannot be used. */
    private val probe: (SecretKey) -> Unit = ::probeKey,
    /** What a failure says about the key: true dead, false passing, null cannot tell. */
    private val verdictOf: (Exception) -> Boolean? = ::keystoreVerdict,
    private val now: () -> Long = System::currentTimeMillis,
) : AttachmentBytesProtector {

    override fun looksSealed(payload: ByteArray): Boolean = AttachmentBytesCodec.looksSealed(payload)

    override fun seal(plaintext: ByteArray, aad: ByteArray): ByteArray {
        val current = synchronized(ROTATION_LOCK) { ring.keys().firstOrNull() ?: ring.addKey() }
        try {
            return sealWith(current, plaintext, aad).also { forgetFailures(current) }
        } catch (error: InvalidKeyException) {
            if (!isDead(current, error)) throw error
            AppLog.warn(TAG, "Attachment key can no longer be used; moving to a new key", error)
        }
        val replacement = synchronized(ROTATION_LOCK) { rotateAwayFrom(current) }
        return sealWith(replacement, plaintext, aad).also { forgetFailures(replacement) }
    }

    /** The key to use instead of [dead]. Call only while holding [ROTATION_LOCK]. */
    private fun rotateAwayFrom(dead: SecretKey): SecretKey {
        val keys = ring.keys()
        val newest = keys.firstOrNull()
        // Another caller rotated while this one waited for the lock: share its key, add no other.
        if (newest != null && newest != dead) return newest
        if (keys.size >= MAX_KEYS) {
            val probes = keys.associateWith { key -> List(2) { probeFailure(key) } }
            // When no key works at all, the fault is the Keystore's, not any one key's: delete nothing.
            check(probes.values.any { failures -> failures.any { it == null } }) {
                "No attachment key works; refusing the picture and deleting no key"
            }
            val provenDead = keys.filter { key ->
                probes.getValue(key).all { it is InvalidKeyException && isDead(key, it) }
            }
            val removed = provenDead.count { ring.removeKey(it) }
            check(ring.keys().size < MAX_KEYS) {
                when {
                    provenDead.isEmpty() -> "Attachment key ring is full and no key is proven permanently dead"
                    removed < provenDead.size -> "Could not delete ${provenDead.size - removed} dead attachment key(s)"
                    else -> "Attachment key ring is still full after removing dead keys"
                }
            }
        }
        return ring.addKey()
    }

    private fun probeFailure(key: SecretKey): Exception? = try {
        probe(key)
        forgetFailures(key)
        null
    } catch (error: Exception) {
        error
    }

    /**
     * Whether [error] from [key] proves the key dead. When the Keystore does not say, the failure is
     * recorded, and the key counts as dead once it has failed [DEAD_AFTER_FAILURES] times across at
     * least [DEAD_AFTER_MS] with no success in between. A passing error is never recorded.
     */
    private fun isDead(key: SecretKey, error: Exception): Boolean = when (verdictOf(error)) {
        true -> true
        false -> false
        null -> synchronized(FAILURES) {
            val (first, count) = FAILURES[key] ?: (now() to 0)
            FAILURES[key] = first to count + 1
            count + 1 >= DEAD_AFTER_FAILURES && now() - first >= DEAD_AFTER_MS
        }
    }

    private fun forgetFailures(key: SecretKey) {
        synchronized(FAILURES) { FAILURES.remove(key) }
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

        /** Bounds how many aliases the ring holds; proven-dead ones are pruned to stay under it. */
        const val MAX_KEYS = 8

        /** Failures, without a verdict from the Keystore, that a key needs before it counts as dead. */
        const val DEAD_AFTER_FAILURES = 3

        /** ...spread across at least this long, so one burst of passing errors never qualifies. */
        const val DEAD_AFTER_MS = 60_000L

        /** Shared by every instance: the Koin single and each [AndroidAttachmentLocalStorage]. */
        private val ROTATION_LOCK = Any()

        /** Per key: when it first failed without a verdict, and how often since. Cleared on success. */
        private val FAILURES = HashMap<SecretKey, Pair<Long, Int>>()

        /**
         * Encrypts nothing with [key], start to finish. Finishing matters: an AndroidKeyStore cipher that
         * is only initialised holds one of the app's limited operation slots until it is collected, and
         * running out of them is itself a reason a cipher fails to start.
         */
        fun probeKey(key: SecretKey) {
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key) }.doFinal(ByteArray(0))
        }

        /**
         * What the Keystore itself says about a failure. [KeyPermanentlyInvalidatedException] is dead.
         * Otherwise AndroidKeyStore wraps its own error in a plain [InvalidKeyException]; from API 33
         * that error tells passing failures from lasting ones
         * ([android.security.KeyStoreException.isTransientFailure]). Below 33, or with no Keystore error
         * inside, it cannot tell (null).
         */
        fun keystoreVerdict(error: Exception): Boolean? {
            if (error is KeyPermanentlyInvalidatedException) return true
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
            val keystoreError = generateSequence<Throwable>(error) { it.cause }.take(MAX_CAUSE_DEPTH)
                .filterIsInstance<android.security.KeyStoreException>()
                .firstOrNull()
                ?: return null
            return !keystoreError.isTransientFailure
        }

        private const val MAX_CAUSE_DEPTH = 8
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

    override fun removeKey(key: SecretKey): Boolean {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val alias = keyStore.aliases().toList()
            .filter { generationOf(it) != null }
            .firstOrNull { runCatching { keyStore.getKey(it, null) }.getOrNull() == key }
            ?: return false
        keyStore.deleteEntry(alias)
        AppLog.warn(TAG, "Deleted attachment key $alias: it is permanently invalid")
        return true
    }

    internal companion object {
        private const val TAG = "AttachmentKeyRing"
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

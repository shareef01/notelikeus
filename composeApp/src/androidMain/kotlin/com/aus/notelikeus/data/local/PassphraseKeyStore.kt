package com.aus.notelikeus.data.local

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.aus.notelikeus.util.formatFailureDiagnostic
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * The two AndroidKeyStore operations [DatabaseKeyManager] needs, behind a seam.
 *
 * Extracted for the same reason [PassphraseFileCodec] was: the interesting behaviour cannot be
 * reached otherwise. [DatabaseKeyManager] replaces its key when encryption fails, because an
 * invalidated AndroidKeyStore key still *exists* and would otherwise be handed back on every
 * attempt forever — and there is no way to invalidate a real key from a test. Invalidation is a
 * lock-screen credential reset or a device-to-device transfer, not an API call.
 *
 * So the recovery path was reasoned about and shipped unverified. This interface is what lets a
 * test supply a key that genuinely fails to encrypt, and then observe whether the manager replaces
 * it, replaces it exactly once, and leaves a passphrase file the replacement can read back.
 */
internal interface PassphraseKeyStore {

    /** The key under the alias, or null when there is none. Never generates one. */
    fun existingKey(): SecretKey?

    /** The key for the passphrase file, generating it if the alias does not exist yet. */
    fun getOrCreateKey(): SecretKey

    /**
     * Drops the alias so the next [getOrCreateKey] generates a fresh one.
     *
     * @return false when the alias could not be removed, which is the caller's signal to give up
     *   rather than retry — a retry would resolve to the same unusable key.
     */
    fun deleteKey(): Boolean
}

/** The real one. Everything here is AndroidKeyStore-specific and untestable off-device. */
internal class AndroidPassphraseKeyStore(
    private val alias: String = DB_PASSPHRASE_ALIAS,
) : PassphraseKeyStore {

    override fun existingKey(): SecretKey? {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.getKey(alias, null) as? SecretKey
    }

    override fun getOrCreateKey(): SecretKey {
        existingKey()?.let { return it }

        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        keyGenerator.init(
            KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return keyGenerator.generateKey()
    }

    override fun deleteKey(): Boolean = try {
        KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }.deleteEntry(alias)
        Log.w(TAG, "Deleted unusable AndroidKeyStore key; regenerating")
        true
    } catch (error: Exception) {
        Log.e(
            TAG,
            "Could not delete unusable AndroidKeyStore key (${formatFailureDiagnostic(error)})",
        )
        false
    }

    internal companion object {
        const val TAG = "PassphraseKeyStore"
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val DB_PASSPHRASE_ALIAS = "notelikeus_db_passphrase_aes"
        const val SESSION_ALIAS = "notelikeus_supabase_session_aes"
    }
}

package com.aus.notelikeus.data.local

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.aus.notelikeus.data.local.DatabaseKeyManager.Companion.hexToByteArray
import com.aus.notelikeus.data.local.DatabaseKeyManager.Companion.toHexString
import com.aus.notelikeus.util.formatFailureDiagnostic
import java.io.File

/** Where older versions kept the passphrase, behind a seam so its failures can be tested. */
internal interface LegacyPassphraseStore {
    /** The stored passphrase, or null when there is none. Throws when it exists but cannot be read. */
    fun read(): ByteArray?

    /** False when it could not be stored, including when a passphrase is already there. */
    fun write(passphrase: ByteArray): Boolean

    fun clear()
}

/** The deprecated `EncryptedSharedPreferences` file. */
internal class EspPassphraseStore(private val context: Context) : LegacyPassphraseStore {

    private fun file() = File(context.applicationInfo.dataDir, "shared_prefs/$PREFS_NAME.xml")

    private fun open(): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    // Opening creates the file and its master key, so a device that never had one is left alone.
    override fun read(): ByteArray? =
        if (!file().exists()) null else open().getString(PASSPHRASE_KEY, null)?.hexToByteArray()

    override fun write(passphrase: ByteArray): Boolean = try {
        val prefs = open()
        !prefs.contains(PASSPHRASE_KEY) &&
            prefs.edit().putString(PASSPHRASE_KEY, passphrase.toHexString()).commit()
    } catch (error: Exception) {
        Log.e(TAG, "Failed to persist passphrase to legacy ESP (${formatFailureDiagnostic(error)})")
        false
    }

    override fun clear() {
        try {
            open().edit().remove(PASSPHRASE_KEY).apply()
            context.deleteSharedPreferences(PREFS_NAME)
        } catch (error: Exception) {
            Log.w(
                TAG,
                "Failed to clear legacy ESP after migration (${formatFailureDiagnostic(error)})",
            )
        }
    }

    private companion object {
        const val TAG = "LegacyPassphraseStore"
        const val PREFS_NAME = "db_security_prefs"
        const val PASSPHRASE_KEY = "db_passphrase"
    }
}

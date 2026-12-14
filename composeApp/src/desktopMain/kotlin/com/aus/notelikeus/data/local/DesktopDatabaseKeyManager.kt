package com.aus.notelikeus.data.local

import com.aus.notelikeus.data.attachments.SecureBlobStore
import com.aus.notelikeus.platform.Dpapi
import com.aus.notelikeus.util.AppLog
import java.io.File
import java.security.SecureRandom

/**
 * Holds the Desktop SQLCipher / sqlite-jdbc-crypt passphrase.
 *
 * Mints and persists a 32-byte key under DPAPI with dedicated entropy
 * ([Dpapi.databaseKeyEntropy]), separate from the session token and attachment AES key.
 * Consumed when [DesktopSqliteFlags.useJdbcSqlite] is true (default on Windows).
 * Failure policy: a present key file that DPAPI cannot unwrap is preserved in place intact,
 * never silently replaced or moved aside — minting a new key would orphan an encrypted DB,
 * and moving it aside would cause a subsequent launch to mint a fresh key and quarantine the DB.
 * Inject [blobStore] so Linux CI can exercise persistence without Crypt32.
 */
class DesktopDatabaseKeyManager(
    private val keyDir: File = File(System.getProperty("user.home"), ".notelikeus"),
    private val blobStore: SecureBlobStore = DpapiDatabaseKeyBlobStore,
    /** The database the key belongs to. While it is encrypted, a missing key is never re-minted. */
    private val databaseFile: File? = null,
) {
    @Volatile
    private var cached: ByteArray? = null
    private val lock = Any()

    /** Where the key file lives, so a startup failure can tell the user what was left untouched. */
    val keyDirectory: File get() = keyDir

    /**
     * Loads the key now and returns the failure instead of throwing it (FU-2).
     *
     * Startup calls this before anything opens the database, so an unreadable key is explained to
     * the user rather than surfacing as an uncaught exception from the database singleton, which
     * ended the app on every launch with no message. Like [getPassphrase], it never moves,
     * replaces or deletes the key file.
     */
    fun checkReadable(): Throwable? = runCatching { getPassphrase() }.exceptionOrNull()

    fun getPassphrase(): ByteArray = synchronized(lock) {
        cached?.let { return it.copyOf() }
        val loaded = loadOrCreate()
        cached = loaded
        return loaded.copyOf()
    }

    private fun loadOrCreate(): ByteArray {
        keyDir.mkdirs()
        val file = keyFile()
        if (file.exists()) {
            val plaintext = try {
                blobStore.unprotect(file.readBytes())
            } catch (error: Exception) {
                AppLog.warn(TAG, "Database key file present but DPAPI unwrap failed; preserving key file intact", error)
                throw IllegalStateException("Database key file present but DPAPI unwrap failed; preserving key file intact to prevent data loss", error)
            }
            require(plaintext.size == KEY_BYTES) {
                "Database key unwrap produced ${plaintext.size} bytes; expected $KEY_BYTES"
            }
            return plaintext
        }

        // A new key cannot open an existing encrypted database, and the migrator would move that
        // database aside. A key file restored to its place still would.
        check(!hasEncryptedDatabase()) {
            "Database key file is missing but an encrypted database exists; nothing was changed"
        }

        val generated = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
        val sealed = blobStore.protect(generated)
        if (!publishByRename(sealed)) {
            error("Could not publish desktop database key file")
        }
        return generated
    }

    private fun publishByRename(payload: ByteArray): Boolean {
        val tmp = File(keyDir, "$KEY_FILE_NAME.tmp")
        return try {
            tmp.writeBytes(payload)
            if (tmp.renameTo(keyFile())) {
                true
            } else {
                tmp.delete()
                AppLog.warn(TAG, "Could not publish database key by rename")
                false
            }
        } catch (error: Exception) {
            tmp.delete()
            AppLog.warn(TAG, "Failed to write database key file", error)
            false
        }
    }

    private fun hasEncryptedDatabase(): Boolean {
        val file = databaseFile ?: return false
        if (file.length() == 0L) return false
        val header = runCatching { file.inputStream().use { it.readNBytes(PLAINTEXT_HEADER.size) } }
        return !header.getOrNull().contentEquals(PLAINTEXT_HEADER)
    }

    private fun keyFile(): File = File(keyDir, KEY_FILE_NAME)

    companion object {
        private const val TAG = "DesktopDbKey"
        const val KEY_FILE_NAME = "notes-db.key"
        private const val KEY_BYTES = 32
        private val PLAINTEXT_HEADER = "SQLite format 3\u0000".encodeToByteArray()
    }
}

internal object DpapiDatabaseKeyBlobStore : SecureBlobStore {
    override fun protect(plaintext: ByteArray): ByteArray =
        Dpapi.protect(plaintext, Dpapi.databaseKeyEntropy, "Notelikeus notes database key")

    override fun unprotect(sealed: ByteArray): ByteArray =
        Dpapi.unprotect(sealed, Dpapi.databaseKeyEntropy)
}

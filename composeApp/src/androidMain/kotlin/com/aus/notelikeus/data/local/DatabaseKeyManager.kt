package com.aus.notelikeus.data.local

import android.content.Context
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.util.Log
import com.aus.notelikeus.data.attachments.KeyRingAttachmentBytesProtector
import com.aus.notelikeus.util.formatFailureDiagnostic
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.security.SecureRandom
import javax.crypto.AEADBadTagException

/**
 * Holds the SQLCipher passphrase.
 *
 * Primary store: AES-GCM file under [Context.getFilesDir], key in AndroidKeyStore
 * (replacement for deprecated EncryptedSharedPreferences).
 * Legacy: one-time read from ESP, then migrate and clear.
 *
 * While an encrypted database exists, its passphrase is never replaced on the app's own judgement:
 * every failure throws [DatabaseLockedException] and leaves the files as they were.
 */
class DatabaseKeyManager internal constructor(
    private val context: Context,
    /**
     * The AndroidKeyStore operations, behind a seam so the key-replacement path can be tested.
     * A real key cannot be invalidated from a test -- that is a lock-screen credential reset, not
     * an API call -- so without this the recovery below could only ever be reasoned about.
     */
    private val keyStore: PassphraseKeyStore,
    private val legacy: LegacyPassphraseStore = EspPassphraseStore(context),
    private val rename: (File, File) -> Boolean = File::renameTo,
) {

    /** The production entry point. The seams above are visible to tests only. */
    constructor(context: Context) : this(context, AndroidPassphraseKeyStore())

    private var passingEncryptFailure = false

    /** The passphrase of the note database. Throws [DatabaseLockedException] and changes nothing. */
    fun getPassphrase(): ByteArray = synchronized(lock) {
        finishInterruptedStartOver()
        if (passphraseFile().exists()) {
            try {
                return decryptPassphraseFile()
            } catch (locked: DatabaseLockedException) {
                // Without an encrypted database an unreadable passphrase protects nothing.
                if (locked.problem == DatabaseKeyProblem.TEMPORARY || hasEncryptedDatabase()) throw locked
                preserveUnreadablePassphraseFile(System.currentTimeMillis())
            }
        }

        readLegacyPassphrase()?.let { stored ->
            // Cleared only once the new copy has been read back.
            if (writeToKeystoreFile(stored) &&
                runCatching { decryptPassphraseFile() }.getOrNull()?.contentEquals(stored) == true
            ) {
                legacy.clear()
            }
            return stored
        }

        if (hasEncryptedDatabase()) throw DatabaseLockedException(DatabaseKeyProblem.KEY_MISSING)
        persistNewPassphrase()
    }

    /**
     * The one way an encrypted database is given up on, and only ever on the user's explicit
     * confirmation. The database and the passphrase file are renamed, never deleted, and the key
     * that could still open them is kept unless it cannot even encrypt any more.
     */
    fun startOverKeepingOldFiles(databaseName: String = NotelikeusDatabase.DATABASE_NAME) {
        synchronized(lock) {
            val suffix = System.currentTimeMillis()
            // The intent reaches disk first, so a death part-way is finished at the next launch
            // instead of leaving a database that opens without its -wal.
            FileOutputStream(startOverMarker()).use {
                it.write("$suffix\n$databaseName\n$MARKER_END\n".encodeToByteArray())
                it.fd.sync()
            }
            completeStartOver(suffix, databaseName)
        }
    }

    private fun finishInterruptedStartOver() {
        val marker = startOverMarker()
        if (!marker.exists()) return
        val lines = try {
            marker.readText().lines()
        } catch (error: IOException) {
            throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY, error)
        }
        val suffix = lines.first().toLongOrNull()
        // A marker without its last line was cut short, and nothing moves until it is complete and
        // synced. Acting on half a database name would set the key aside and leave the database.
        if (suffix == null || lines.getOrNull(2) != MARKER_END) {
            retireStartOverMarker()
            return
        }
        completeStartOver(suffix, lines[1])
    }

    /**
     * Safe to run again with the same [suffix] from any point it stopped at, and after it finished:
     * the marker may outlive the work, because deleting it can fail.
     */
    private fun completeStartOver(suffix: Long, databaseName: String) {
        val database = context.getDatabasePath(databaseName)
        // The database moves last, so its quarantined copy says every file has moved.
        if (!PlaintextDatabaseMigrator.quarantineTarget(database, suffix).exists()) {
            if (!PlaintextDatabaseMigrator.quarantineDatabaseFiles(context, databaseName, suffix, rename)) {
                // Files that could not be put back stay claimed by the marker, so the next launch
                // finishes the move instead of opening the database without them.
                if (!PlaintextDatabaseMigrator.hasQuarantinedFiles(context, databaseName, suffix)) {
                    retireStartOverMarker()
                }
                throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY)
            }
        } else if (database.exists()) {
            // A replacement exists, so this start over finished. Nothing here is its to touch.
            retireStartOverMarker()
            return
        }
        if (!File(context.filesDir, "$PASSPHRASE_FILE.unrecoverable-$suffix").exists()) {
            preserveUnreadablePassphraseFile(suffix)
        }
        if (!passphraseFile().exists()) persistNewPassphrase()
        // The app is about to open empty; the user is owed an explanation.
        DatabaseRecoveryNotice.record(context, suffix)
        retireStartOverMarker()
    }

    /** An emptied marker reads as cut short, so it is inert where it cannot be removed. */
    private fun retireStartOverMarker() {
        val marker = startOverMarker()
        if (!marker.delete()) runCatching { marker.writeText("") }
    }

    private fun startOverMarker(): File = File(context.filesDir, START_OVER_MARKER)

    private fun persistNewPassphrase(): ByteArray {
        val generated = ByteArray(32).also { SecureRandom().nextBytes(it) }
        if (!writeToKeystoreFile(generated)) {
            // A database encrypted with a passphrase that is not stored anywhere is lost, so
            // nothing is created unless one of the two stores took it.
            if (!legacy.write(generated)) throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY)
            Log.w(TAG, "Persisted DB passphrase via legacy ESP; Keystore file write failed")
        }
        return generated
    }

    private fun readLegacyPassphrase(): ByteArray? = try {
        legacy.read()
    } catch (error: Exception) {
        Log.w(TAG, "Legacy passphrase store unreadable (${formatFailureDiagnostic(error)})")
        if (hasEncryptedDatabase()) throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY, error)
        null
    }

    private fun passphraseFile(): File = File(context.filesDir, PASSPHRASE_FILE)

    /** True unless the database is absent, empty or plaintext. A header that cannot be read counts. */
    private fun hasEncryptedDatabase(): Boolean {
        val file = context.getDatabasePath(NotelikeusDatabase.DATABASE_NAME)
        if (file.length() == 0L) return false
        val header = ByteArray(PLAINTEXT_HEADER.size)
        return runCatching { RandomAccessFile(file, "r").use { it.readFully(header) } }.isFailure ||
            !header.contentEquals(PLAINTEXT_HEADER)
    }

    /** Never creates, replaces or deletes a key: a missing alias is reported, not filled. */
    private fun decryptPassphraseFile(): ByteArray {
        val payload = try {
            passphraseFile().readBytes()
        } catch (error: IOException) {
            throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY, error)
        }
        var failure: Exception? = null
        repeat(READ_ATTEMPTS) { attempt ->
            try {
                val key = keyStore.existingKey()
                    ?: throw DatabaseLockedException(DatabaseKeyProblem.KEY_MISSING)
                return PassphraseFileCodec.decrypt(key, payload).hexToByteArray()
            } catch (locked: DatabaseLockedException) {
                throw locked
            } catch (error: Exception) {
                Log.e(
                    TAG,
                    "Passphrase file present but undecryptable (${formatFailureDiagnostic(error)})",
                )
                val problem = classify(error)
                if (problem != DatabaseKeyProblem.TEMPORARY) throw DatabaseLockedException(problem, error)
                failure = error
                if (attempt < READ_ATTEMPTS - 1) Thread.sleep(READ_RETRY_DELAY_MS)
            }
        }
        throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY, failure)
    }

    /**
     * The tag check comes before the Keystore's own verdict: the real AndroidKeyStore wraps a
     * tampered file's failure in an error it calls permanent, which would blame the key.
     */
    private fun classify(error: Exception): DatabaseKeyProblem {
        val verdict = KeyRingAttachmentBytesProtector.keystoreVerdict(error)
        return when {
            verdict == false -> DatabaseKeyProblem.TEMPORARY
            error is KeyPermanentlyInvalidatedException -> DatabaseKeyProblem.KEY_INVALIDATED
            error is AEADBadTagException || error is IllegalArgumentException -> DatabaseKeyProblem.DAMAGED
            verdict == true -> DatabaseKeyProblem.KEY_INVALIDATED
            else -> DatabaseKeyProblem.TEMPORARY
        }
    }

    /** Renames the unreadable blob aside, so it survives in case the key becomes readable again. */
    private fun preserveUnreadablePassphraseFile(suffix: Long) {
        val file = passphraseFile()
        if (!file.exists()) return
        check(file.renameTo(File(file.parent, "$PASSPHRASE_FILE.unrecoverable-$suffix"))) {
            "The old passphrase file could not be preserved"
        }
    }

    /**
     * Persists the passphrase under the AndroidKeyStore key, replacing that key if it has died.
     *
     * Returns false only when the second attempt fails too; the caller then falls back to the
     * legacy ESP. A failure the Keystore calls passing never costs the key.
     */
    private fun writeToKeystoreFile(passphrase: ByteArray): Boolean {
        val payload = encryptUnderKeystoreKey(passphrase)
            // Encryption itself failed, which is the one signal that proves the key rather than the
            // filesystem is at fault — an invalidated AndroidKeyStore key still *exists*, so
            // getOrCreateKey keeps handing back the same dead alias and every attempt, this
            // launch and every launch after, fails identically. Left alone that is permanent: the
            // passphrase falls back to the legacy ESP and stays there for good, which is precisely
            // the deprecated store this class was written to replace.
            //
            // Deleting the alias is safe here and only here. By this point the key protects
            // nothing in use: there is no encrypted database, the passphrase came from the legacy
            // store, or the user chose to start over. The decrypt path never creates or drops one.
            ?: run {
                if (passingEncryptFailure || !keyStore.deleteKey()) return false
                encryptUnderKeystoreKey(passphrase) ?: return false
            }
        return publishByRename(payload)
    }

    /** The encrypted payload, or null when the Keystore key could not produce one. */
    private fun encryptUnderKeystoreKey(passphrase: ByteArray): ByteArray? = try {
        passingEncryptFailure = false
        PassphraseFileCodec.encrypt(keyStore.getOrCreateKey(), passphrase.toHexString())
    } catch (error: Exception) {
        Log.w(
            TAG,
            "Keystore key could not encrypt the passphrase (${formatFailureDiagnostic(error)})",
        )
        passingEncryptFailure = KeyRingAttachmentBytesProtector.keystoreVerdict(error) == false
        null
    }

    /**
     * Publishes the passphrase only by rename, never by writing to the live path.
     *
     * The previous fallback wrote the payload straight to [passphraseFile] when the rename failed.
     * A crash part-way through that write leaves a truncated file, which locks the database as
     * [DatabaseKeyProblem.DAMAGED] on the next launch. Failing here is better: the caller falls
     * back to the legacy ESP and the database still opens.
     *
     * A failure here says nothing about the key, which is why it never triggers the replacement
     * above: deleting a healthy key because a rename lost a race would make the existing passphrase
     * file undecryptable — the exact outcome this method exists to avoid.
     */
    private fun publishByRename(payload: ByteArray): Boolean {
        val tmp = File(context.filesDir, "$PASSPHRASE_FILE.tmp")
        return try {
            tmp.writeBytes(payload)
            if (tmp.renameTo(passphraseFile())) {
                true
            } else {
                tmp.delete()
                Log.w(TAG, "Could not publish passphrase file by rename; leaving previous state intact")
                false
            }
        } catch (error: Exception) {
            tmp.delete()
            Log.w(
                TAG,
                "Failed to write Keystore passphrase file (${formatFailureDiagnostic(error)})",
            )
            false
        }
    }

    companion object {
        private const val TAG = "DatabaseKeyManager"
        const val START_OVER_MARKER = "db_start_over_pending"
        private const val MARKER_END = "end"
        /** Shared: every instance works on the same files. */
        private val lock = Any()
        private const val READ_ATTEMPTS = 3
        private const val READ_RETRY_DELAY_MS = 100L
        const val PASSPHRASE_FILE = "db_passphrase.enc"

        private val PLAINTEXT_HEADER = "SQLite format 3\u0000".encodeToByteArray()
        internal fun ByteArray.toHexString(): String =
            joinToString(separator = "") { byte -> "%02x".format(byte) }

        internal fun String.hexToByteArray(): ByteArray =
            chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    }
}

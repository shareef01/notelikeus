package com.aus.notelikeus.data.local

import android.content.Context
import android.util.Log
import com.aus.notelikeus.util.formatFailureDiagnostic
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.io.File

object PlaintextDatabaseMigrator {

    private const val TAG = "PlaintextDatabaseMigrator"

    /**
     * Test seam: runs just before the encrypted export, so a test can make it fail the way a full
     * disk or an I/O error would. Never set in production.
     */
    internal var beforeExportForTests: (() -> Unit)? = null

    /**
     * Encrypts a plaintext database in place, and reports how the database must be opened now.
     *
     * A file that opens neither with the passphrase nor as plaintext throws
     * [DatabaseLockedException] and stays where it is. A readable
     * plaintext database that cannot be encrypted this time is left exactly where it is
     * ([DatabaseEncryptionOutcome.PLAINTEXT_RETAINED]); the next launch tries again (F-10).
     */
    fun migrateToEncryptedIfNeeded(
        context: Context,
        databaseName: String,
        passphrase: ByteArray,
        rawKey: SqlCipherRawKey? = null,
    ): DatabaseEncryptionOutcome {
        val databaseFile = context.getDatabasePath(databaseName)
        val encryptedTemp = context.getDatabasePath("$databaseName-encrypted-temp")
        val backup = context.getDatabasePath("$databaseName.pre-encrypt")

        if (!databaseFile.exists()) {
            recoverInterruptedSwap(databaseFile, encryptedTemp, backup, passphrase)?.let { return it }
        }

        // A stale export from an earlier interrupted run is safe to remove now: the source database
        // is intact at this point, so no data is destroyed.
        if (encryptedTemp.exists()) encryptedTemp.delete()

        // Room opens the DB with the raw passphrase bytes via SupportOpenHelperFactory(byte[]),
        // which SQLCipher keys through sqlite3_key() and derives with PBKDF2. If the file already
        // opens with that derivation there is nothing to migrate. The raw key is the same derivation
        // done once in Kotlin (PERF-05), tried first because it costs no second KDF; the passphrase
        // stays the fallback, so a raw key that failed could never send an encrypted database to
        // quarantine.
        val opensWithRawKey = rawKey?.forExistingDatabase(databaseFile)
            ?.let { SqlCipherRawKey.opens(databaseFile, it) } == true
        if (opensWithRawKey || canOpenEncrypted(databaseFile, passphrase)) {
            return DatabaseEncryptionOutcome.ENCRYPTED
        }

        if (!opensAsPlaintext(databaseFile)) {
            // Reachable when the database outlives the key that encrypted it, and also when a read
            // simply fails. Starting an empty database over it is the user's decision, not ours.
            throw DatabaseLockedException(DatabaseKeyProblem.DATABASE_MISMATCH)
        }

        // Every failure from here on leaves a readable plaintext database holding every note, so it
        // stays in place rather than being quarantined: the cause (a full disk, an I/O error) may
        // well be gone by the next launch (F-10).
        if (!exportEncryptedCopy(databaseFile, encryptedTemp, passphrase)) {
            return DatabaseEncryptionOutcome.PLAINTEXT_RETAINED
        }

        // Proven before the swap, while the plaintext original is still the canonical file: the swap
        // deletes the original, so a copy that turned out not to open afterwards left nothing to fall
        // back on.
        if (!canOpenEncrypted(encryptedTemp, passphrase)) {
            encryptedTemp.delete()
            Log.e(TAG, "Encrypted copy did not open; keeping the plaintext database for now")
            return DatabaseEncryptionOutcome.PLAINTEXT_RETAINED
        }

        if (!swapEncryptedIntoPlace(databaseFile, encryptedTemp)) {
            // The swap puts the original back when it cannot finish.
            encryptedTemp.delete()
            Log.e(TAG, "Could not swap the encrypted copy in; keeping the plaintext database for now")
            return DatabaseEncryptionOutcome.PLAINTEXT_RETAINED
        }
        if (!canOpenEncrypted(databaseFile, passphrase)) {
            // The swapped-in file must open with our key; if it does not, do not trust it.
            throw DatabaseLockedException(DatabaseKeyProblem.DATABASE_MISMATCH)
        }
        // Auxiliary files belonged to the old plaintext database; the fresh encrypted copy starts
        // without them.
        for (name in listOf("$databaseName-journal", "$databaseName-shm", "$databaseName-wal")) {
            context.getDatabasePath(name).delete()
        }
        return DatabaseEncryptionOutcome.ENCRYPTED
    }

    /**
     * A previous run may have been interrupted mid-swap (original moved aside but the encrypted copy
     * not yet moved into place). Prefers the encrypted copy when it opens with our key; otherwise
     * puts the original back and returns null, so the caller migrates it like any plaintext
     * database — returning early here handed a plaintext file to an encrypted open.
     */
    private fun recoverInterruptedSwap(
        databaseFile: File,
        encryptedTemp: File,
        backup: File,
        passphrase: ByteArray,
    ): DatabaseEncryptionOutcome? {
        if (encryptedTemp.exists() && canOpenEncrypted(encryptedTemp, passphrase) &&
            encryptedTemp.renameTo(databaseFile)
        ) {
            backup.delete()
            return DatabaseEncryptionOutcome.ENCRYPTED
        }
        // Nothing to recover: no database yet, so Room creates a fresh, encrypted one.
        if (!(backup.exists() && backup.renameTo(databaseFile))) return DatabaseEncryptionOutcome.ENCRYPTED
        return null
    }

    private fun opensAsPlaintext(databaseFile: File): Boolean =
        try {
            SQLiteDatabase.openDatabase(
                databaseFile.absolutePath,
                "",
                null,
                SQLiteDatabase.OPEN_READWRITE,
                null
            ).close()
            true
        } catch (error: Exception) {
            Log.i(TAG, "Database does not open as plaintext (${formatFailureDiagnostic(error)})")
            false
        }

    /**
     * Writes an encrypted copy of the plaintext [databaseFile] to [encryptedTemp]. False, with the
     * partial copy removed and the source untouched, when the export fails.
     */
    private fun exportEncryptedCopy(
        databaseFile: File,
        encryptedTemp: File,
        passphrase: ByteArray,
    ): Boolean =
        try {
            beforeExportForTests?.invoke()
            // Create the encrypted copy with the SAME key derivation Room will use: raw passphrase
            // bytes through the byte[] open API (identical code path to SupportOpenHelperFactory).
            // The previous approach — ATTACH ... KEY "x'<hex>'" — was a key-format mismatch: SQLCipher
            // parses that double-quoted text literal as a *raw* key (the x'...' prefix), which
            // bypasses PBKDF2 and produces a file Room cannot open.
            val encryptedDb = SQLiteDatabase.openDatabase(
                encryptedTemp.absolutePath,
                passphrase,
                null,
                SQLiteDatabase.CREATE_IF_NECESSARY,
                null,
                null
            )
            try {
                // Attach the plaintext source (empty key -> plaintext attachment, per SQLCipher)
                // and copy its schema and data into the encrypted 'main' database.
                val escapedSource = databaseFile.absolutePath.replace("'", "''")
                encryptedDb.execSQL("ATTACH DATABASE '$escapedSource' AS plain KEY ''")
                encryptedDb.rawExecSQL("SELECT sqlcipher_export('main', 'plain')")
                encryptedDb.execSQL("DETACH DATABASE plain")
            } finally {
                encryptedDb.close()
            }
            true
        } catch (error: Exception) {
            encryptedTemp.delete()
            Log.e(
                TAG,
                "Could not encrypt the database; keeping it as plaintext for now (${formatFailureDiagnostic(error)})",
            )
            false
        }

    /**
     * Swaps the encrypted copy into the canonical database path without ever deleting the original
     * before the replacement is in place: the original is first moved to a sidecar backup, the
     * encrypted copy is moved into the canonical path, and only then is the backup removed. A crash
     * or failed rename at any step leaves at least one complete copy on disk.
     */
    internal fun swapEncryptedIntoPlace(databaseFile: File, encryptedTemp: File): Boolean {
        val backup = File(databaseFile.parent, "${databaseFile.name}.pre-encrypt")
        if (backup.exists()) backup.delete()

        val sourceMoved = databaseFile.renameTo(backup)
        val encryptedMoved = sourceMoved && encryptedTemp.renameTo(databaseFile)
        if (!sourceMoved || !encryptedMoved) {
            // Restore the original when the canonical path is empty.
            if (!databaseFile.exists() && backup.exists()) {
                backup.renameTo(databaseFile)
            }
            return false
        }
        backup.delete()
        return true
    }

    private fun canOpenEncrypted(databaseFile: File, passphrase: ByteArray): Boolean {
        return try {
            SQLiteDatabase.openDatabase(
                databaseFile.absolutePath,
                passphrase,
                null,
                SQLiteDatabase.OPEN_READONLY,
                null,
                null
            ).close()
            true
        } catch (error: Exception) {
            Log.i(
                TAG,
                "Database does not open with the current passphrase: ${databaseFile.name} " +
                    "(${formatFailureDiagnostic(error)})",
            )
            false
        }
    }

    internal fun quarantineTarget(file: File, suffix: Long): File =
        File(file.parent, "${file.name}.quarantined-$suffix")

    /** Whether any file of this database still sits under [suffix], as after a failed rollback. */
    internal fun hasQuarantinedFiles(context: Context, databaseName: String, suffix: Long): Boolean =
        listOf("-journal", "-shm", "-wal", "")
            .any { quarantineTarget(context.getDatabasePath(databaseName + it), suffix).exists() }

    /**
     * Renames the database and its sidecar files aside instead of deleting them. Only for
     * [DatabaseKeyManager.startOverKeepingOldFiles]. All of them move or none does: a database
     * separated from its -wal is missing its newest writes. False when they were put back.
     */
    internal fun quarantineDatabaseFiles(
        context: Context,
        databaseName: String,
        suffix: Long,
        rename: (File, File) -> Boolean = File::renameTo,
    ): Boolean {
        val moved = mutableListOf<Pair<File, File>>()
        // The sidecars first, so the database is the last thing to leave its place.
        for (
            name in listOf(
                "$databaseName-journal",
                "$databaseName-shm",
                "$databaseName-wal",
                databaseName,
            )
        ) {
            val file = context.getDatabasePath(name)
            if (!file.exists()) continue
            val target = quarantineTarget(file, suffix)
            // A rename replaces what is there, and what is there is an earlier database.
            if (target.exists() || !rename(file, target)) {
                moved.asReversed().forEach { (from, to) -> rename(to, from) }
                return false
            }
            moved += file to target
        }
        // The app is about to start with an empty database; the user is owed an explanation.
        if (moved.isNotEmpty()) DatabaseRecoveryNotice.record(context, suffix)
        return true
    }
}

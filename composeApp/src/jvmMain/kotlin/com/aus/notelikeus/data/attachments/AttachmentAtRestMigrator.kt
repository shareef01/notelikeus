package com.aus.notelikeus.data.attachments

import com.aus.notelikeus.util.AppLog
import java.io.File

/**
 * Seals plaintext picture files in place. Runs on every cold start and is idempotent: a file that
 * is already sealed is skipped after a cheap magic check.
 *
 * Losing a picture is worse than leaving it unsealed for one more launch, so every failure leaves
 * the readable plaintext where it is. Readers accept plaintext ([AttachmentBytesProtector.open]
 * passes it through), and the next start tries again. Nothing here deletes a picture's only copy.
 *
 * Each swap is crash-safe:
 * 1. write the ciphertext to `<name>.encrypt-tmp` and check that it opens to the same bytes;
 * 2. rename the plaintext to `<name>.pre-encrypt`;
 * 3. rename the ciphertext to `<name>`;
 * 4. delete `<name>.pre-encrypt`.
 * A crash between any two steps is finished or undone by [recoverInterruptedSwaps] on the next run.
 *
 * Earlier versions moved a picture they could not seal into `attachments-quarantine/` or
 * `pending-attachments-quarantine/`, where nothing reads it. Those files are moved back first, so
 * the pictures reappear and are sealed like any other.
 */
object AttachmentAtRestMigrator {
    private const val TAG = "AttachmentMigrate"
    private const val QUARANTINE_DIR = "attachments-quarantine"
    private const val STAGING_QUARANTINE_DIR = "pending-attachments-quarantine"
    internal const val TEMP_SUFFIX = ".encrypt-tmp"
    internal const val BACKUP_SUFFIX = ".pre-encrypt"
    private const val STAGED_BYTES_SUFFIX = ".bin"
    private const val STAGED_METADATA_SUFFIX = ".json"

    /** `<original name>.<epoch millis>`, the name the old quarantine gave a file. */
    private val QUARANTINE_NAME = Regex("""^(.+)\.\d{10,}$""")

    fun migrateAttachmentsRoot(attachmentsDir: File, protector: AttachmentBytesProtector) {
        if (protector === NoopAttachmentBytesProtector) return
        restoreQuarantined(File(attachmentsDir.parentFile, QUARANTINE_DIR)) { originalName ->
            File(attachmentsDir, originalName)
        }
        migrateDirectory(
            root = attachmentsDir,
            protector = protector,
            aadFor = { file -> file.name.toByteArray(Charsets.UTF_8) },
            include = { file ->
                !file.name.endsWith(TEMP_SUFFIX) &&
                    !file.name.endsWith(BACKUP_SUFFIX) &&
                    !file.name.startsWith(".")
            },
        )
    }

    fun migratePendingStagingRoot(stagingRoot: File, protector: AttachmentBytesProtector) {
        if (protector === NoopAttachmentBytesProtector) return
        // The old quarantine kept only the file name, not the owner directory. The metadata file
        // stayed behind, so it says which owner the bytes belong to.
        restoreQuarantined(File(stagingRoot.parentFile, STAGING_QUARANTINE_DIR)) { originalName ->
            if (!originalName.endsWith(STAGED_BYTES_SUFFIX)) return@restoreQuarantined null
            val metadataName = originalName.removeSuffix(STAGED_BYTES_SUFFIX) + STAGED_METADATA_SUFFIX
            stagingRoot.listFiles { dir -> dir.isDirectory && File(dir, metadataName).isFile }
                ?.singleOrNull()
                ?.let { owner -> File(owner, originalName) }
        }
        migrateDirectory(
            root = stagingRoot,
            protector = protector,
            aadFor = { file ->
                // Layout: <root>/<ownerId>/<attachmentId>.bin
                val owner = file.parentFile?.name.orEmpty()
                val id = file.name.removeSuffix(STAGED_BYTES_SUFFIX)
                "$owner/$id".toByteArray(Charsets.UTF_8)
            },
            include = { file ->
                file.name.endsWith(STAGED_BYTES_SUFFIX) &&
                    !file.name.endsWith(TEMP_SUFFIX) &&
                    !file.name.endsWith(BACKUP_SUFFIX)
            },
        )
    }

    private fun migrateDirectory(
        root: File,
        protector: AttachmentBytesProtector,
        aadFor: (File) -> ByteArray,
        include: (File) -> Boolean,
    ) {
        if (!root.exists()) return
        recoverInterruptedSwaps(root, protector, aadFor, include)
        val files = root.walkTopDown()
            .filter { it.isFile && include(it) }
            .toList()
        for (file in files) {
            migrateOne(file, protector, aadFor(file))
        }
    }

    /**
     * Moves files the old quarantine took back to where they came from, when that place is free.
     * A file whose destination is taken or unknown stays in the quarantine directory.
     */
    private fun restoreQuarantined(quarantineRoot: File, destinationFor: (String) -> File?) {
        val quarantined = quarantineRoot.listFiles { file -> file.isFile } ?: return
        quarantined
            .mapNotNull { file -> quarantineDestination(file, destinationFor)?.let { file to it } }
            .forEach { (file, destination) ->
                runCatching {
                    destination.parentFile?.mkdirs()
                    if (file.renameTo(destination)) {
                        AppLog.warn(TAG, "Restored quarantined attachment ${destination.name}")
                    }
                }.onFailure { AppLog.warn(TAG, "Could not restore quarantined attachment ${file.name}", it) }
            }
        if (quarantineRoot.listFiles()?.isEmpty() == true) quarantineRoot.delete()
    }

    /** Where a quarantined file came from, or null when that is unknown or already taken. */
    private fun quarantineDestination(file: File, destinationFor: (String) -> File?): File? {
        val originalName = QUARANTINE_NAME.matchEntire(file.name)?.groupValues?.get(1) ?: return null
        return runCatching { destinationFor(originalName) }.getOrNull()?.takeUnless { it.exists() }
    }

    private fun recoverInterruptedSwaps(
        root: File,
        protector: AttachmentBytesProtector,
        aadFor: (File) -> ByteArray,
        include: (File) -> Boolean,
    ) {
        root.walkTopDown()
            .filter { it.isFile && it.name.endsWith(BACKUP_SUFFIX) }
            .toList()
            .forEach { backup ->
                val original = File(backup.parentFile, backup.name.removeSuffix(BACKUP_SUFFIX))
                if (include(original)) {
                    runCatching { recoverSwap(backup, original, protector, aadFor(original)) }
                        .onFailure { AppLog.warn(TAG, "Could not recover attachment swap", it) }
                }
            }
        // A ciphertext written in step 1 whose swap never started (crash before step 2) is useless
        // once nothing is mid-swap; the scan writes a fresh one if the file is still plaintext.
        root.walkTopDown()
            .filter { it.isFile && it.name.endsWith(TEMP_SUFFIX) }
            .filter { !File(it.parentFile, it.name.removeSuffix(TEMP_SUFFIX) + BACKUP_SUFFIX).exists() }
            .forEach { runCatching { it.delete() } }
    }

    private fun recoverSwap(backup: File, original: File, protector: AttachmentBytesProtector, aad: ByteArray) {
        val temp = File(original.parentFile, original.name + TEMP_SUFFIX)
        val source = protector.open(backup.readBytes(), aad)
        if (original.exists()) {
            // Crashed between steps 3 and 4: the sealed file is published and the backup is a
            // leftover plaintext copy. Drop it once the published file is proven to hold the same
            // picture; otherwise keep both and let a person look.
            if (publishedMatches(original.readBytes(), source, protector, aad)) {
                backup.delete()
                temp.delete()
            } else {
                AppLog.warn(TAG, "Kept ${backup.name}: it does not match the published file")
            }
            return
        }
        val candidate = if (temp.exists()) protector.open(temp.readBytes(), aad) else null
        val verified = source != null && candidate?.contentEquals(source) == true
        if (verified && temp.renameTo(original)) {
            backup.delete()
        } else {
            // Restore the only verified source; the ordinary scan seals it again.
            backup.renameTo(original)
        }
    }

    /** Whether [published] is sealed and opens to exactly [source]. */
    private fun publishedMatches(
        published: ByteArray,
        source: ByteArray?,
        protector: AttachmentBytesProtector,
        aad: ByteArray,
    ): Boolean {
        if (source == null || !protector.looksSealed(published)) return false
        return protector.open(published, aad)?.contentEquals(source) == true
    }

    private fun migrateOne(file: File, protector: AttachmentBytesProtector, aad: ByteArray) {
        val raw = runCatching { file.readBytes() }.getOrElse {
            AppLog.warn(TAG, "Could not read attachment for migration: ${file.name}", it)
            return
        }
        if (protector.looksSealed(raw)) return
        val backup = File(file.parentFile, file.name + BACKUP_SUFFIX)
        if (backup.exists()) {
            // Recovery kept this backup because it differs from the file; both may matter.
            AppLog.warn(TAG, "Skipped ${file.name}: a different ${backup.name} is beside it")
            return
        }

        val sealed = try {
            protector.seal(raw, aad)
        } catch (error: Exception) {
            AppLog.warn(TAG, "Could not seal ${file.name}; leaving it readable for the next start", error)
            return
        }

        val opened = protector.open(sealed, aad)
        if (opened == null || !opened.contentEquals(raw)) {
            AppLog.warn(TAG, "Sealed ${file.name} did not open to the same bytes; leaving it as it is")
            return
        }

        val temp = File(file.parentFile, file.name + TEMP_SUFFIX)
        try {
            temp.writeBytes(sealed)
            val written = protector.open(temp.readBytes(), aad)
            if (written == null || !written.contentEquals(raw)) {
                AppLog.warn(TAG, "Ciphertext for ${file.name} did not read back; leaving it as it is")
                temp.delete()
                return
            }
            if (!file.renameTo(backup)) {
                AppLog.warn(TAG, "Could not move aside ${file.name}; leaving it as it is")
                temp.delete()
                return
            }
            if (!temp.renameTo(file)) {
                AppLog.warn(TAG, "Could not publish sealed ${file.name}; restoring the original")
                backup.renameTo(file)
                temp.delete()
                return
            }
            backup.delete()
        } catch (error: Exception) {
            AppLog.warn(TAG, "Migration write failed for ${file.name}; restoring the original", error)
            runCatching { if (!file.exists() && backup.exists()) backup.renameTo(file) }
            runCatching { temp.delete() }
        }
    }
}

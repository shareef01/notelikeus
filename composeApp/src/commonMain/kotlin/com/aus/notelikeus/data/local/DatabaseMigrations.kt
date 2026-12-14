package com.aus.notelikeus.data.local

import androidx.room.migration.Migration
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.execSQL

/** True when [table] currently has a column named [column]. */
private fun SQLiteConnection.hasColumn(table: String, column: String): Boolean =
    prepare("SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?").let { statement ->
        try {
            statement.bindText(1, table)
            statement.bindText(2, column)
            statement.step() && statement.getLong(0) > 0L
        } finally {
            statement.close()
        }
    }

/**
 * Recreates `note_label_cross_ref` with its foreign keys and copies over only the rows whose note
 * and label still exist, dropping orphans SQLite accepted while FKs were unenforced.
 *
 * Applied by both MIGRATION_4_5 and MIGRATION_7_8: the second pass exists because the first ran
 * before the FKs were declared on every path, so it re-applies the same rebuild defensively.
 */
private fun SQLiteConnection.rebuildNoteLabelCrossRef() {
    execSQL("DROP TABLE IF EXISTS note_label_cross_ref_new")
    execSQL(
        """
        CREATE TABLE note_label_cross_ref_new (
            noteId INTEGER NOT NULL,
            labelId INTEGER NOT NULL,
            PRIMARY KEY(noteId, labelId),
            FOREIGN KEY(noteId) REFERENCES notes(id) ON DELETE CASCADE,
            FOREIGN KEY(labelId) REFERENCES labels(id) ON DELETE CASCADE
        )
        """.trimIndent()
    )
    execSQL(
        """
        INSERT INTO note_label_cross_ref_new (noteId, labelId)
        SELECT noteId, labelId FROM note_label_cross_ref
        WHERE noteId IN (SELECT id FROM notes) AND labelId IN (SELECT id FROM labels)
        """.trimIndent()
    )
    execSQL("DROP TABLE note_label_cross_ref")
    execSQL("ALTER TABLE note_label_cross_ref_new RENAME TO note_label_cross_ref")
    execSQL(
        "CREATE INDEX IF NOT EXISTS index_note_label_cross_ref_labelId ON note_label_cross_ref(labelId)"
    )
}

object DatabaseMigrations {

    val MIGRATION_1_2 = object : RoomMigration(1, 2) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                """
                CREATE TABLE IF NOT EXISTS labels (
                    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                    name TEXT NOT NULL
                )
                """.trimIndent()
            )
            connection.execSQL(
                """
                CREATE TABLE IF NOT EXISTS note_label_cross_ref (
                    noteId INTEGER NOT NULL,
                    labelId INTEGER NOT NULL,
                    PRIMARY KEY(noteId, labelId),
                    FOREIGN KEY(noteId) REFERENCES notes(id) ON DELETE CASCADE,
                    FOREIGN KEY(labelId) REFERENCES labels(id) ON DELETE CASCADE
                )
                """.trimIndent()
            )
            connection.execSQL(
                "CREATE INDEX IF NOT EXISTS index_note_label_cross_ref_labelId ON note_label_cross_ref(labelId)"
            )
        }
    }

    val MIGRATION_2_3 = object : RoomMigration(2, 3) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                "ALTER TABLE notes ADD COLUMN isLocked INTEGER NOT NULL DEFAULT 0"
            )
            connection.execSQL(
                "ALTER TABLE notes ADD COLUMN reminderTimestamp INTEGER"
            )
        }
    }

    val MIGRATION_3_4 = object : RoomMigration(3, 4) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                """
                CREATE TABLE IF NOT EXISTS checklist_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                    noteId INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    isChecked INTEGER NOT NULL,
                    position INTEGER NOT NULL,
                    FOREIGN KEY(noteId) REFERENCES notes(id) ON DELETE CASCADE
                )
                """.trimIndent()
            )
            connection.execSQL(
                "CREATE INDEX IF NOT EXISTS index_checklist_items_noteId ON checklist_items(noteId)"
            )
            connection.execSQL(
                """
                CREATE TABLE IF NOT EXISTS attachments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                    noteId INTEGER NOT NULL,
                    uri TEXT NOT NULL,
                    type TEXT NOT NULL,
                    FOREIGN KEY(noteId) REFERENCES notes(id) ON DELETE CASCADE
                )
                """.trimIndent()
            )
            connection.execSQL(
                "CREATE INDEX IF NOT EXISTS index_attachments_noteId ON attachments(noteId)"
            )
        }
    }

    val MIGRATION_4_5 = object : RoomMigration(4, 5) {
        override fun migrate(connection: SQLiteConnection) {
            connection.rebuildNoteLabelCrossRef()
        }
    }

    val MIGRATION_5_6 = object : RoomMigration(5, 6) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL("ALTER TABLE notes ADD COLUMN serverUpdatedAt INTEGER")
        }
    }

    val MIGRATION_6_7 = object : RoomMigration(6, 7) {
        override fun migrate(connection: SQLiteConnection) {
            // Only drop the column when it's actually there, so the migration is idempotent
            // without a blanket try/catch. Swallowing the failure instead would let a genuinely
            // failed DROP report success, leaving a schema that no longer matches Room's expected
            // identity hash — which surfaces later as an unrecoverable crash on open.
            if (connection.hasColumn(table = "notes", column = "cloudId")) {
                connection.execSQL("ALTER TABLE notes DROP COLUMN cloudId")
            }
        }
    }

    val MIGRATION_7_8 = object : RoomMigration(7, 8) {
        override fun migrate(connection: SQLiteConnection) {
            // Defensively re-apply FKs if possible. For KMP, we might need a better check.
            connection.rebuildNoteLabelCrossRef()
        }
    }

    val MIGRATION_8_9 = object : RoomMigration(8, 9) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL("DROP TABLE IF EXISTS attachments")
        }
    }

    /**
     * Adds the folded search column.
     *
     * Nullable with no default on purpose. The value cannot be computed in SQL — folding
     * diacritics needs the Kotlin table in `SearchText.kt` — so every existing row starts null and
     * `SearchIndexBackfill` fills them in afterwards. Null reads as "not yet indexed" and the
     * matcher falls back to folding on the spot, so there is no window in which a note is
     * unfindable. A `DEFAULT ''` would have created exactly that window.
     *
     * ALTER TABLE ADD COLUMN is the whole migration: no table rebuild, so the ON DELETE CASCADE
     * that checklist_items and note_label_cross_ref declare against `notes` never fires.
     */
    val MIGRATION_9_10 = object : RoomMigration(9, 10) {
        override fun migrate(connection: SQLiteConnection) {
            if (!connection.hasColumn("notes", "searchText")) {
                connection.execSQL("ALTER TABLE notes ADD COLUMN searchText TEXT")
            }
        }
    }

    val MIGRATION_10_11 = object : RoomMigration(10, 11) {
        override fun migrate(connection: SQLiteConnection) {
            if (!connection.hasColumn("notes", "attachmentsJson")) {
                connection.execSQL("ALTER TABLE notes ADD COLUMN attachmentsJson TEXT")
            }
        }
    }

    /**
     * Adds the table that keeps a signed-out account's library while it still holds unsynced work
     * (NL-03). A new table only, so no existing row is touched.
     */
    val MIGRATION_11_12 = object : RoomMigration(11, 12) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS `sealed_accounts` (`ownerUid` TEXT NOT NULL, " +
                    "`payload` TEXT NOT NULL, `sealedAt` INTEGER NOT NULL, `armed` INTEGER NOT NULL, " +
                    "PRIMARY KEY(`ownerUid`))",
            )
        }
    }

    // An absent marker is unclassified. Neither authentication nor old sync preferences prove
    // ownership of existing rows, so this migration deliberately does not seed a marker.
    val MIGRATION_12_13 = object : RoomMigration(12, 13) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS `guest_library` (`id` INTEGER NOT NULL, " +
                    "`accountUid` TEXT, `epoch` TEXT NOT NULL, `nextAccountUid` TEXT, " +
                    "`nextEpoch` TEXT, PRIMARY KEY(`id`))",
            )
            connection.execSQL(
                """
                CREATE TABLE IF NOT EXISTS parked_guest_notes (
                    id INTEGER NOT NULL PRIMARY KEY,
                    title TEXT NOT NULL, content TEXT NOT NULL, timestamp INTEGER NOT NULL,
                    color INTEGER NOT NULL, isPinned INTEGER NOT NULL, isArchived INTEGER NOT NULL,
                    isTrashed INTEGER NOT NULL, position INTEGER NOT NULL, isLocked INTEGER NOT NULL,
                    reminderTimestamp INTEGER, serverUpdatedAt INTEGER, searchText TEXT, attachmentsJson TEXT
                )
                """.trimIndent(),
            )
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS parked_guest_labels (id INTEGER NOT NULL PRIMARY KEY, name TEXT NOT NULL)",
            )
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS parked_guest_checklist (id INTEGER NOT NULL PRIMARY KEY, " +
                    "noteId INTEGER NOT NULL, text TEXT NOT NULL, isChecked INTEGER NOT NULL, " +
                    "position INTEGER NOT NULL)",
            )
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS parked_guest_label_links (noteId INTEGER NOT NULL, " +
                    "labelId INTEGER NOT NULL, PRIMARY KEY(noteId, labelId))",
            )
        }
    }

    // The rollout does not yet know how to prove a legacy dataset's owner. Record an in-place
    // quarantine instead: nothing is copied, cleared, or re-owned, including any parked rows.
    // A v13 marker also requires recovery: the legacy startup cannot resume a v13 row move.
    val MIGRATION_13_14 = object : RoomMigration(13, 14) {
        override fun migrate(connection: SQLiteConnection) {
            connection.execSQL(
                "CREATE TABLE IF NOT EXISTS legacy_library_quarantine (id INTEGER NOT NULL PRIMARY KEY)",
            )
            connection.execSQL(
                """
                INSERT OR IGNORE INTO legacy_library_quarantine (id)
                SELECT 0 WHERE EXISTS (SELECT 1 FROM notes)
                    OR EXISTS (SELECT 1 FROM labels)
                    OR EXISTS (SELECT 1 FROM note_label_cross_ref)
                    OR EXISTS (SELECT 1 FROM checklist_items)
                    OR EXISTS (SELECT 1 FROM sealed_accounts)
                    OR EXISTS (SELECT 1 FROM guest_library)
                    OR EXISTS (SELECT 1 FROM parked_guest_notes)
                    OR EXISTS (SELECT 1 FROM parked_guest_labels)
                    OR EXISTS (SELECT 1 FROM parked_guest_label_links)
                    OR EXISTS (SELECT 1 FROM parked_guest_checklist)
                """.trimIndent(),
            )
        }
    }

    val ALL = arrayOf(
        MIGRATION_1_2,
        MIGRATION_2_3,
        MIGRATION_3_4,
        MIGRATION_4_5,
        MIGRATION_5_6,
        MIGRATION_6_7,
        MIGRATION_7_8,
        MIGRATION_8_9,
        MIGRATION_9_10,
        MIGRATION_10_11,
        MIGRATION_11_12,
        MIGRATION_12_13,
        MIGRATION_13_14,
    )
}

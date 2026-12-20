package com.aus.notelikeus.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Update
import com.aus.notelikeus.data.local.entity.GuestLibraryEntity
import com.aus.notelikeus.data.local.entity.ParkedGuestChecklistItem
import com.aus.notelikeus.data.local.entity.ParkedGuestLabel
import com.aus.notelikeus.data.local.entity.ParkedGuestLabelLink
import com.aus.notelikeus.data.local.entity.ParkedGuestNote

private const val NOTE_COLUMNS = "id, title, content, timestamp, color, isPinned, isArchived, " +
    "isTrashed, position, isLocked, reminderTimestamp, serverUpdatedAt, searchText, attachmentsJson"

@Dao
internal interface GuestLibraryDao {
    @Query("SELECT EXISTS (SELECT 1 FROM legacy_library_quarantine)")
    suspend fun requiresLegacyRecovery(): Boolean

    @Query("SELECT * FROM guest_library WHERE id = 0")
    suspend fun get(): GuestLibraryEntity?

    @Query("SELECT * FROM parked_guest_notes ORDER BY id ASC")
    suspend fun getParkedNotes(): List<ParkedGuestNote>

    @Query("SELECT * FROM parked_guest_labels ORDER BY id ASC")
    suspend fun getParkedLabels(): List<ParkedGuestLabel>

    @Query("SELECT * FROM parked_guest_checklist ORDER BY id ASC")
    suspend fun getParkedChecklist(): List<ParkedGuestChecklistItem>

    @Query("SELECT * FROM parked_guest_label_links ORDER BY noteId ASC, labelId ASC")
    suspend fun getParkedLabelLinks(): List<ParkedGuestLabelLink>

    @Query("SELECT id FROM notes ORDER BY id ASC")
    suspend fun getLiveNoteIds(): List<Long>

    @Query("SELECT id FROM parked_guest_notes ORDER BY id ASC")
    suspend fun getParkedNoteIds(): List<Long>

    @Query("SELECT COUNT(*) FROM parked_guest_notes")
    suspend fun parkedNoteCount(): Int

    @Insert
    suspend fun insert(row: GuestLibraryEntity)

    @Update
    suspend fun update(row: GuestLibraryEntity)

    @Query("""
        SELECT NOT (EXISTS (SELECT 1 FROM notes) OR EXISTS (SELECT 1 FROM labels)
            OR EXISTS (SELECT 1 FROM note_label_cross_ref) OR EXISTS (SELECT 1 FROM checklist_items))
    """)
    suspend fun isLiveLibraryEmpty(): Boolean

    @Query("""
        SELECT NOT (EXISTS (SELECT 1 FROM parked_guest_notes) OR EXISTS (SELECT 1 FROM parked_guest_labels)
            OR EXISTS (SELECT 1 FROM parked_guest_label_links) OR EXISTS (SELECT 1 FROM parked_guest_checklist))
    """)
    suspend fun isParkedLibraryEmpty(): Boolean

    @Query("INSERT INTO parked_guest_notes ($NOTE_COLUMNS) SELECT $NOTE_COLUMNS FROM notes")
    suspend fun parkNotes()

    @Query("INSERT INTO parked_guest_labels (id, name) SELECT id, name FROM labels")
    suspend fun parkLabels()

    @Query("""
        INSERT INTO parked_guest_checklist (id, noteId, text, isChecked, position)
        SELECT id, noteId, text, isChecked, position FROM checklist_items
    """)
    suspend fun parkChecklist()

    @Query("""
        INSERT INTO parked_guest_label_links (noteId, labelId) SELECT noteId, labelId FROM note_label_cross_ref
    """)
    suspend fun parkLabelLinks()

    @Query("INSERT INTO notes ($NOTE_COLUMNS) SELECT $NOTE_COLUMNS FROM parked_guest_notes")
    suspend fun restoreNotes()

    @Query("INSERT INTO labels (id, name) SELECT id, name FROM parked_guest_labels")
    suspend fun restoreLabels()

    @Query("""
        INSERT INTO checklist_items (id, noteId, text, isChecked, position)
        SELECT id, noteId, text, isChecked, position FROM parked_guest_checklist
    """)
    suspend fun restoreChecklist()

    @Query("""
        INSERT INTO note_label_cross_ref (noteId, labelId) SELECT noteId, labelId FROM parked_guest_label_links
    """)
    suspend fun restoreLabelLinks()

    @Query("DELETE FROM parked_guest_notes")
    suspend fun clearParkedNotes()

    @Query("DELETE FROM parked_guest_labels")
    suspend fun clearParkedLabels()

    @Query("DELETE FROM parked_guest_checklist")
    suspend fun clearParkedChecklist()

    @Query("DELETE FROM parked_guest_label_links")
    suspend fun clearParkedLabelLinks()
}

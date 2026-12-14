package com.aus.notelikeus.data.local

import androidx.room.Database
import androidx.room.RoomDatabase
import com.aus.notelikeus.data.local.dao.GuestLibraryDao
import com.aus.notelikeus.data.local.dao.LabelDao
import com.aus.notelikeus.data.local.dao.NoteDao
import com.aus.notelikeus.data.local.dao.SealedAccountDao
import com.aus.notelikeus.data.local.entity.ChecklistItemEntity
import com.aus.notelikeus.data.local.entity.GuestLibraryEntity
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.local.entity.LegacyLibraryQuarantineEntity
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.local.entity.NoteLabelCrossRef
import com.aus.notelikeus.data.local.entity.ParkedGuestChecklistItem
import com.aus.notelikeus.data.local.entity.ParkedGuestLabel
import com.aus.notelikeus.data.local.entity.ParkedGuestLabelLink
import com.aus.notelikeus.data.local.entity.ParkedGuestNote
import com.aus.notelikeus.data.local.entity.SealedAccountEntity

/**
 * The Room schema version, named so the diagnostics report can state it without a second literal
 * drifting away from the one Room actually uses.
 */
const val NOTELIKEUS_DATABASE_VERSION = 14

@Database(
    entities = [
        NoteEntity::class,
        LabelEntity::class,
        NoteLabelCrossRef::class,
        ChecklistItemEntity::class,
        SealedAccountEntity::class,
        GuestLibraryEntity::class,
        ParkedGuestNote::class,
        ParkedGuestLabel::class,
        ParkedGuestChecklistItem::class,
        ParkedGuestLabelLink::class,
        LegacyLibraryQuarantineEntity::class,
    ],
    version = NOTELIKEUS_DATABASE_VERSION,
    exportSchema = true
)
abstract class NotelikeusDatabase : RoomDatabase() {
    abstract val noteDao: NoteDao
    abstract val labelDao: LabelDao
    abstract val sealedAccountDao: SealedAccountDao
    internal abstract val guestLibraryDao: GuestLibraryDao

    companion object {
        const val DATABASE_NAME = "notelikeus_db"
    }
}

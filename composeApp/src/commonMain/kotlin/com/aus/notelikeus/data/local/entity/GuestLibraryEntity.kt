package com.aus.notelikeus.data.local.entity

import androidx.room.Embedded
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.RoomWarnings

@Entity(tableName = "guest_library")
internal data class GuestLibraryEntity(
    @PrimaryKey val id: Int = 0,
    val accountUid: String?,
    val epoch: String,
    val nextAccountUid: String? = null,
    val nextEpoch: String? = null,
)

// Copy rows in SQLite, without converting through domain/backup models or loading the library into
// memory. The parked tables deliberately have no foreign keys into the live namespace.
@Entity(tableName = "parked_guest_notes", primaryKeys = ["id"])
@Suppress(RoomWarnings.PRIMARY_KEY_FROM_EMBEDDED_IS_DROPPED)
internal data class ParkedGuestNote(@Embedded val row: NoteEntity)

@Entity(tableName = "parked_guest_labels", primaryKeys = ["id"])
@Suppress(RoomWarnings.PRIMARY_KEY_FROM_EMBEDDED_IS_DROPPED)
internal data class ParkedGuestLabel(@Embedded val row: LabelEntity)

@Entity(tableName = "parked_guest_checklist", primaryKeys = ["id"])
@Suppress(RoomWarnings.PRIMARY_KEY_FROM_EMBEDDED_IS_DROPPED, RoomWarnings.INDEX_FROM_EMBEDDED_ENTITY_IS_DROPPED)
internal data class ParkedGuestChecklistItem(@Embedded val row: ChecklistItemEntity)

@Entity(tableName = "parked_guest_label_links", primaryKeys = ["noteId", "labelId"])
@Suppress(RoomWarnings.INDEX_FROM_EMBEDDED_ENTITY_IS_DROPPED)
internal data class ParkedGuestLabelLink(@Embedded val row: NoteLabelCrossRef)

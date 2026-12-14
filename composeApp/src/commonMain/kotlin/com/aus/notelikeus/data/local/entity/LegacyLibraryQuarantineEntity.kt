package com.aus.notelikeus.data.local.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

/** A durable refusal, not an owner marker. No application DAO can dismiss it. */
@Entity(tableName = "legacy_library_quarantine")
internal data class LegacyLibraryQuarantineEntity(@PrimaryKey val id: Int)

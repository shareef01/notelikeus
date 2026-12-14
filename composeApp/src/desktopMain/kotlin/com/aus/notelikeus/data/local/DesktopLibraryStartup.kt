package com.aus.notelikeus.data.local

/** Run before resolving the auth, epoch and sync graph. An unreadable marker also refuses startup. */
internal suspend fun startDesktopLibrary(db: NotelikeusDatabase, start: suspend () -> Unit): Boolean {
    if (db.guestLibraryDao.requiresLegacyRecovery()) return false
    start()
    return true
}

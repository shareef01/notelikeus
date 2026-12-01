package com.aus.notelikeus.ui.main

/**
 * What Back (the system gesture or button) and Esc undo first in the notes library, before Back
 * is allowed to leave the screen.
 *
 * Esc already cleared a selection and then a search; the system Back gesture had no handler, so
 * with notes selected it closed the app and dropped the selection. Both now go through this rule.
 */
internal enum class LibraryBack {
    CLEAR_SELECTION,
    CLEAR_SEARCH,
}

/** Null when there is nothing to undo, so Back falls through to the system (leave the app). */
internal fun libraryBackFor(selectedCount: Int, searchQuery: String): LibraryBack? = when {
    selectedCount > 0 -> LibraryBack.CLEAR_SELECTION
    searchQuery.isNotEmpty() -> LibraryBack.CLEAR_SEARCH
    else -> null
}

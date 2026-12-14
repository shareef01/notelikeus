package com.aus.notelikeus.ui.main

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class LibraryBackTest {

    @Test
    fun `back clears a selection before anything else`() {
        assertEquals(LibraryBack.CLEAR_SELECTION, libraryBackFor(selectedCount = 2, searchQuery = "milk"))
        assertEquals(LibraryBack.CLEAR_SELECTION, libraryBackFor(selectedCount = 1, searchQuery = ""))
    }

    @Test
    fun `back clears a search when nothing is selected`() {
        assertEquals(LibraryBack.CLEAR_SEARCH, libraryBackFor(selectedCount = 0, searchQuery = "milk"))
    }

    @Test
    fun `back leaves the screen when there is nothing to undo`() {
        assertNull(libraryBackFor(selectedCount = 0, searchQuery = ""))
    }
}

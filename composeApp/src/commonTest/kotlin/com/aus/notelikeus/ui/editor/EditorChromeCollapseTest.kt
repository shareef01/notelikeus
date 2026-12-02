package com.aus.notelikeus.ui.editor

import androidx.compose.ui.unit.dp
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** EDIT-A1: a landscape phone with the keyboard up had no height left for the note. */
class EditorChromeCollapseTest {

    @Test
    fun `a landscape phone with the keyboard up gives the bars' room to the text`() {
        // 1080px at 2.625 density is about 411dp; the keyboard took about 260dp of it.
        assertTrue(collapseEditorChrome(keyboardUp = true, roomAboveKeyboard = 150.dp))
    }

    @Test
    fun `a portrait phone with the keyboard up keeps both bars`() {
        // 914dp tall, keyboard about 330dp.
        assertFalse(collapseEditorChrome(keyboardUp = true, roomAboveKeyboard = 584.dp))
    }

    @Test
    fun `a tablet in landscape with the keyboard up keeps both bars`() {
        assertFalse(collapseEditorChrome(keyboardUp = true, roomAboveKeyboard = 450.dp))
    }

    @Test
    fun `without the keyboard the bars stay however short the window`() {
        assertFalse(collapseEditorChrome(keyboardUp = false, roomAboveKeyboard = 150.dp))
    }

    @Test
    fun `the threshold itself keeps the bars`() {
        assertFalse(collapseEditorChrome(keyboardUp = true, roomAboveKeyboard = EditorChromeMinRoomAboveKeyboard))
    }
}

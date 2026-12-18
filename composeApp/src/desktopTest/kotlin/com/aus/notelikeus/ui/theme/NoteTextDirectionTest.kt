package com.aus.notelikeus.ui.theme

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.runComposeUiTest
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDirection
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Note text follows its own first strong character, not the UI locale. Without this an Arabic
 * note in an English UI was drawn flush left in the card and the editor (seen on Android).
 */
@OptIn(ExperimentalTestApi::class)
class NoteTextDirectionTest {

    @Test
    fun noteTextStylesTakeTheirDirectionFromTheContent() {
        val styles = mutableMapOf<String, TextStyle>()
        runComposeUiTest {
            setContent {
                NotelikeusTheme {
                    styles["card title"] = AppType.noteCardTitle
                    styles["card body"] = AppType.noteCardBody
                    styles["card checklist item"] = AppType.noteCardChecklistItem
                    styles["editor title"] = AppType.editorTitle
                    styles["editor body"] = AppType.editorBody
                }
            }
            waitForIdle()
        }
        assertEquals(5, styles.size)
        styles.forEach { (name, style) ->
            assertEquals(TextDirection.Content, style.textDirection, name)
        }
    }
}

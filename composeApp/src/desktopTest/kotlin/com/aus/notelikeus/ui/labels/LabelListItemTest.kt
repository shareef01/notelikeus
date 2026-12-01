package com.aus.notelikeus.ui.labels

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.runComposeUiTest
import com.aus.notelikeus.domain.model.Label
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * LP-A04: each row's buttons say which label they act on, so a screen reader moving from button
 * to button does not hear a column of identical "Delete" buttons.
 */
@OptIn(ExperimentalTestApi::class)
class LabelListItemTest {

    @Test
    fun `each row's buttons name their label`() = runComposeUiTest {
        var deleted = ""
        var renamed = ""
        setContent {
            MaterialTheme {
                Column {
                    LabelListItem(Label(1, "Work"), 2, onEditClick = { renamed = "Work" }, onDeleteClick = { deleted = "Work" })
                    LabelListItem(Label(2, "Home"), 0, onEditClick = { renamed = "Home" }, onDeleteClick = { deleted = "Home" })
                }
            }
        }

        onNodeWithContentDescription("Delete label Home").performClick()
        assertEquals("Home", deleted)
        onNodeWithContentDescription("Rename label Work").performClick()
        assertEquals("Work", renamed)
        onNodeWithContentDescription("Delete label Work").assertExists()
    }
}

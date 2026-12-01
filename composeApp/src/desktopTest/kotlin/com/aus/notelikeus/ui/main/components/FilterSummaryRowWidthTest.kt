package com.aus.notelikeus.ui.main.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.runComposeUiTest
import androidx.compose.ui.unit.dp
import com.aus.notelikeus.domain.model.NoteQuery
import com.aus.notelikeus.domain.model.NoteSortOrder
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * LP-A05: on a 320dp phone the library header's sort chip read "Manual (drag to reorder)" and was
 * so wide that the view-mode button sat almost entirely off screen. The chip now shows the short
 * label, leaving room for Android's view-mode button.
 */
@OptIn(ExperimentalTestApi::class)
class FilterSummaryRowWidthTest {

    @Test
    fun `the view-mode button fits beside the sort chip at 320dp`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                Box(Modifier.width(320.dp)) {
                    FilterSummaryRow(
                        query = NoteQuery(sort = NoteSortOrder.MANUAL),
                        allLabels = emptyList(),
                        onOpenFilters = {},
                        onQueryChange = {},
                        onClearFilters = {},
                        onViewModeChange = {},
                        onSortOrderCycle = {},
                    )
                }
            }
        }

        onNodeWithText("Manual (drag to reorder)").assertDoesNotExist()
        // Desktop draws the view control as a segmented row; on Android it is one 48dp icon
        // button after an 8dp gap, inside a 16dp gutter. The sort chip must leave room for it.
        val sort = onNodeWithText("Manual order").getBoundsInRoot()
        val room = 320.dp - sort.right
        assertTrue(room >= 48.dp + 8.dp + 16.dp, "only $room left after the sort chip at 320dp")
    }
}

package com.aus.notelikeus.ui.main.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.runComposeUiTest
import androidx.compose.ui.unit.dp
import kotlin.test.Test

/** LP-A06: the selection bar's count shows the number alone when the words do not fit. */
@OptIn(ExperimentalTestApi::class)
class SelectionCountTest {

    @Test
    fun `a narrow bar shows the number and still announces the phrase`() = runComposeUiTest {
        setContent {
            MaterialTheme { Box(Modifier.width(40.dp)) { SelectionCount(12) } }
        }
        onNodeWithText("12").assertExists()
        onNodeWithText("12 selected").assertDoesNotExist()
        onNodeWithContentDescription("12 selected").assertExists()
    }

    @Test
    fun `a wide bar shows the words`() = runComposeUiTest {
        setContent {
            MaterialTheme { Box(Modifier.width(200.dp)) { SelectionCount(1) } }
        }
        onNodeWithText("1 selected").assertExists()
    }
}

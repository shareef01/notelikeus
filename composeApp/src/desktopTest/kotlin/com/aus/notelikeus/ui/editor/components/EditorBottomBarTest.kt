package com.aus.notelikeus.ui.editor.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.runComposeUiTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The editor's bottom bar is where a crash slipped through to `main`.
 *
 * It formats the note's timestamp during composition, unconditionally, so anything that throws in
 * [com.aus.notelikeus.util.DateUtils] takes the whole editor down the instant it opens — which is
 * exactly what happened on Android, where `formatTime` passed a null Context to the platform
 * formatter and every attempt to open a note killed the process.
 *
 * These render the composable for real rather than asserting on formatted strings: the failure
 * mode is an exception during composition, so *composing at all* is most of the test. The bug
 * itself is guarded on the Android side by DateUtilsAndroidTest; this guards the composition that
 * calls it, on every platform that shares this code.
 */
@OptIn(ExperimentalTestApi::class)
class EditorBottomBarTest {

    private val timestamp = 1_700_000_000_000L

    @Test
    fun `composes with only a timestamp`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        // Reaching an assertion means composition completed without throwing.
        onNodeWithContentDescription("More options").assertExists()
    }

    @Test
    fun `composes with a reminder, which formats both a date and a time`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    // The reminder path calls formatDateTime *and* formatTime, so it touches
                    // strictly more of DateUtils than the default path does.
                    reminderTimestamp = timestamp + 86_400_000L,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithContentDescription("More options").assertExists()
    }

    @Test
    fun `composes for an epoch timestamp`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = 0L,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithContentDescription("More options").assertExists()
    }

    @Test
    fun `the overflow action reports clicks`() = runComposeUiTest {
        var clicks = 0
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    onMoreClick = { clicks++ },
                    contentColor = Color.White
                )
            }
        }

        onNodeWithContentDescription("More options").performClick()

        assertEquals(1, clicks)
        assertTrue(clicks > 0)
    }

    @Test
    fun `shows saving locally when write is in flight`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSaving = true,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Saving…").assertExists()
    }

    @Test
    fun `shows local save failed and handles retry click`() = runComposeUiTest {
        var retried = false
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    saveFailed = true,
                    onRetrySave = { retried = true },
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Tap to retry").performClick()
        assertTrue(retried)
    }

    @Test
    fun `shows sync pending when attachments are pending upload`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = true,
                    isGuest = false,
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Connected,
                    attachmentSyncPending = true,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Waiting to sync").assertExists()
    }

    @Test
    fun `shows offline status when cloud is offline`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = true,
                    isGuest = false,
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Offline,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Offline — changes saved here").assertExists()
    }

    @Test
    fun `does not claim a new note is saved before any write has landed`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    // A note the editor has just opened: nothing in flight, nothing failed, and
                    // nothing written yet. Every "Saved locally" string would be a lie here.
                    isSavedLocally = false,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Not saved yet").assertExists()
    }

    @Test
    fun `an unsaved note reports unsaved even when the cloud looks healthy`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = false,
                    isGuest = false,
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Connected,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        // Local durability is the claim being made, so a connected cloud must not upgrade it.
        onNodeWithText("Not saved yet").assertExists()
    }

    @Test
    fun `a saved note still reports the local save`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = true,
                    isGuest = false,
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Connected,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        // Synced carries the edit time, as on web: "Synced • 5:00 pm".
        onNodeWithText("Synced • ", substring = true).assertExists()
    }

    @Test
    fun `an edit not yet uploaded does not claim Synced while offline`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = true,
                    isGuest = false,
                    // The last full sync succeeded; this note's edit came after it.
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Synced,
                    noteUploadPending = true,
                    isOnline = false,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Offline — changes saved here").assertExists()
    }

    @Test
    fun `an edit not yet uploaded reads sync pending when online`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSavedLocally = true,
                    isGuest = false,
                    cloudSyncStatus = com.aus.notelikeus.ui.main.CloudSyncStatus.Synced,
                    noteUploadPending = true,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Waiting to sync").assertExists()
    }

    @Test
    fun `an in-flight save outranks the unsaved state`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    isSaving = true,
                    isSavedLocally = false,
                    onMoreClick = {},
                    contentColor = Color.White
                )
            }
        }
        onNodeWithText("Saving…").assertExists()
    }

    /**
     * With the formatting tools pinned in the bar, a 320dp phone still shows More and the save
     * status in full: the tools row scrolls sideways instead of pushing More off the edge.
     */
    @Test
    fun `pinned tools leave More and the status on screen at 320dp`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                Box(Modifier.width(320.dp)) {
                    EditorBottomBar(
                        timestamp = timestamp,
                        onMoreClick = {},
                        contentColor = Color.White,
                        toolbar = {
                            RichTextToolbar(
                                onBoldClick = {},
                                onItalicClick = {},
                                onListClick = {},
                                onChecklistClick = {},
                                onLinkClick = {},
                                onAddImageClick = {},
                                contentColor = Color.White,
                            )
                        },
                    )
                }
            }
        }
        val more = onNodeWithContentDescription("More options").assertExists().getBoundsInRoot()
        assertTrue(more.right <= 320.dp, "More ends at ${more.right}, past the 320dp bar")
        val bold = onNodeWithContentDescription("Bold").assertExists().getBoundsInRoot()
        assertTrue(bold.left >= 0.dp && bold.right <= more.left, "Bold sits before More, on screen")
        onNodeWithText("Not saved yet").assertExists()
    }

    private val tools: @androidx.compose.runtime.Composable () -> Unit = {
        RichTextToolbar(
            onBoldClick = {},
            onItalicClick = {},
            onListClick = {},
            onChecklistClick = {},
            onLinkClick = {},
            contentColor = Color.White,
        )
    }

    /** EDIT-A1: in a window too short for it, the status line gives its height to the note. */
    @Test
    fun `a hidden status line keeps the tools and More`() = runComposeUiTest {
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    onMoreClick = {},
                    contentColor = Color.White,
                    toolbar = tools,
                    showStatus = false,
                )
            }
        }
        onNodeWithText("Not saved yet").assertDoesNotExist()
        onNodeWithContentDescription("Bold").assertExists()
        onNodeWithContentDescription("More options").assertExists()
    }

    @Test
    fun `a failed save shows its retry even with the status line hidden`() = runComposeUiTest {
        var retried = false
        setContent {
            MaterialTheme {
                EditorBottomBar(
                    timestamp = timestamp,
                    saveFailed = true,
                    onRetrySave = { retried = true },
                    onMoreClick = {},
                    contentColor = Color.White,
                    toolbar = tools,
                    showStatus = false,
                )
            }
        }
        onNodeWithText("Tap to retry").performClick()
        assertTrue(retried)
    }
}

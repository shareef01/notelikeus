package com.aus.notelikeus.ui.auth

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.runComposeUiTest
import com.aus.notelikeus.data.guest.GuestAdoptionOffer
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The guest-notes question's default and affirmative actions (docs/GUEST_ADOPTION.md).
 *
 * "Not now" must own the initial focus so a dismissive tap, Back or Escape decides nothing and
 * never consents; Import is the only action that uploads and is reachable only by an explicit tap.
 */
@OptIn(ExperimentalTestApi::class)
class GuestAdoptionDialogUiTest {
    private val offer = GuestAdoptionOffer(
        accountUid = "alice",
        notes = 2,
        pictures = 1,
        fingerprint = "fingerprint",
    )

    private val body =
        "This device has 2 guest notes and 1 picture written without an account. Import them into " +
            "this account (they will sync to your other devices), or keep them separate on this " +
            "device (shown again after you sign out). Nothing is uploaded unless you import."

    @Test
    fun `states the counts, focuses Not now, and Not now decides nothing`() = runComposeUiTest {
        var notNow = 0
        var keepSeparate = 0
        var import = 0
        setContent {
            MaterialTheme {
                GuestAdoptionDialog(
                    offer = offer,
                    busy = false,
                    error = null,
                    onImport = { import++ },
                    onKeepSeparate = { keepSeparate++ },
                    onNotNow = { notNow++ },
                )
            }
        }
        waitForIdle()

        onNodeWithText("Notes from guest mode").assertExists()
        onNodeWithText(body).assertExists()
        onNodeWithText("Keep separate").assertExists()
        onNodeWithText("Import guest notes").assertExists()
        // Not now owns the default focus; the affirmative action can only be chosen explicitly.
        onNodeWithText("Not now").assertIsFocused()

        onNodeWithText("Not now").performClick()
        waitForIdle()
        assertEquals(1, notNow)
        assertEquals(0, keepSeparate)
        assertEquals(0, import)
    }

    @Test
    fun `import is the only action that consents`() = runComposeUiTest {
        var import = 0
        setContent {
            MaterialTheme {
                GuestAdoptionDialog(
                    offer = offer,
                    busy = false,
                    error = null,
                    onImport = { import++ },
                    onKeepSeparate = {},
                    onNotNow = {},
                )
            }
        }
        waitForIdle()
        onNodeWithText("Import guest notes").performClick()
        waitForIdle()
        assertEquals(1, import)
    }

    @Test
    fun `keep separate does not import`() = runComposeUiTest {
        var import = 0
        setContent {
            MaterialTheme {
                GuestAdoptionDialog(
                    offer = offer,
                    busy = false,
                    error = null,
                    onImport = { import++ },
                    onKeepSeparate = {},
                    onNotNow = {},
                )
            }
        }
        waitForIdle()
        onNodeWithText("Keep separate").performClick()
        waitForIdle()
        assertEquals(0, import)
    }

    @Test
    fun `error is visible and busy disables every action`() = runComposeUiTest {
        var errorImport = 0
        setContent {
            MaterialTheme {
                GuestAdoptionDialog(
                    offer = offer,
                    busy = true,
                    error = "Couldn’t import the guest notes. They are still in guest mode; try again.",
                    onImport = { errorImport++ },
                    onKeepSeparate = {},
                    onNotNow = {},
                )
            }
        }
        waitForIdle()
        onNodeWithText("Couldn’t import the guest notes. They are still in guest mode; try again.").assertExists()
        onNodeWithContentDescription("Importing…").assertExists()
        onNodeWithText("Not now").assertIsNotEnabled()
        onNodeWithText("Keep separate").assertIsNotEnabled()
        assertEquals(0, errorImport)
    }
}

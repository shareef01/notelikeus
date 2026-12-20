package com.aus.notelikeus

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A reminder tap can arrive before startup recovery has established the live owner. Validating it
 * then would see no owner and drop the current owner's reminder, so an internal note intent is held
 * until `AppStartup.isReady` and re-handled afterwards; there it is accepted for the live owner or
 * rejected if stale/unbound. Shares, create-note intents and legacy wiring never wait.
 */
class MainActivityNoteIntentDeferralTest {

    @Test
    fun `current-owner reminder tap before startup ready is held, not dropped`() {
        assertTrue(
            shouldDeferInternalNoteIntent(
                startupReady = false,
                ownerBindingActive = true,
                internalEditorNoteIntent = true,
            ),
        )
    }

    @Test
    fun `after startup ready the same tap is validated immediately`() {
        assertFalse(
            shouldDeferInternalNoteIntent(
                startupReady = true,
                ownerBindingActive = true,
                internalEditorNoteIntent = true,
            ),
        )
    }

    @Test
    fun `shares and create-note intents are never held behind startup`() {
        assertFalse(
            shouldDeferInternalNoteIntent(
                startupReady = false,
                ownerBindingActive = true,
                internalEditorNoteIntent = false,
            ),
        )
    }

    @Test
    fun `legacy wiring without owner binding keeps previous immediate handling`() {
        assertFalse(
            shouldDeferInternalNoteIntent(
                startupReady = false,
                ownerBindingActive = false,
                internalEditorNoteIntent = true,
            ),
        )
    }
}

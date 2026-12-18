package com.aus.notelikeus.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * NAT-04: a note colour is a bare ARGB int, so a backup can carry alpha 0 with RGB set. The card
 * then shows the surface, and the text colour must be chosen against that surface, not against the
 * invisible RGB (which produced white text on a white card).
 */
class NoteColorContentTest {

    private val lightSurface = Color.White
    private val darkSurface = Color(0xFF1C1B1F)
    private val blackSurface = Color.Black

    @Test
    fun `alpha zero with colour bits reads against the surface behind it`() {
        val invisible = Color(0x00000001)
        // What the card did before: chosen from the invisible RGB, so white on a light surface.
        assertEquals(Color.White, invisible.getContentColor())
        assertEquals(NoteContentDark, invisible.getContentColorOver(lightSurface))
        assertEquals(Color.White, invisible.getContentColorOver(darkSurface))
        assertEquals(Color.White, invisible.getContentColorOver(blackSurface))
    }

    @Test
    fun `alpha zero with light bits still reads against the surface`() {
        val invisible = Color(0x00FFFFFF)
        assertEquals(NoteContentDark, invisible.getContentColorOver(lightSurface))
        assertEquals(Color.White, invisible.getContentColorOver(darkSurface))
    }

    @Test
    fun `partial alpha is measured as composited`() {
        // 10% near-black over white is still a light card; over black it is still a dark one.
        val faint = Color(0x1A000001)
        assertEquals(NoteContentDark, faint.getContentColorOver(lightSurface))
        assertEquals(Color.White, faint.getContentColorOver(blackSurface))
    }

    @Test
    fun `opaque colours and the whole palette are unchanged`() {
        val palette = NOTE_COLOR_OPTIONS.flatMap { listOf(it.light, it.dark) } +
            listOf(Color(0xFF000001), Color(0xFFFFFFFF), Color(0xFF808080))
        palette.forEach { c ->
            assertEquals(c.getContentColor(), c.getContentColorOver(lightSurface), "$c on light")
            assertEquals(c.getContentColor(), c.getContentColorOver(blackSurface), "${c.toArgb()} on black")
        }
    }

    @Test
    fun `the zero sentinel keeps its fallback`() {
        val fallback = Color(0xFF123456)
        assertEquals(fallback, Color.Transparent.getContentColorOver(lightSurface, fallback))
    }
}

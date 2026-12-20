package com.aus.notelikeus.ui.theme

import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.runComposeUiTest
import androidx.compose.ui.text.Paragraph
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Constraints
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

    /**
     * Per paragraph on Android (checked on a device); the desktop text engine gives a whole text block
     * the direction of its first paragraph, so only the first one is asserted for a multi-line note.
     *
     * What `TextDirection.Content` resolves to for the text a note can hold, in an LTR UI: the
     * first strong character of each paragraph decides; text with none (digits, punctuation,
     * emoji, a URL's scheme, nothing) stays left to right.
     */
    @Test
    fun eachParagraphResolvesFromItsFirstStrongCharacter() {
        val cases = listOf(
            "مرحبا بالعالم" to ResolvedTextDirection.Rtl,
            "Hello world" to ResolvedTextDirection.Ltr,
            "Größe Straße" to ResolvedTextDirection.Ltr,
            "123 مرحبا" to ResolvedTextDirection.Rtl,
            "12.5, (3)" to ResolvedTextDirection.Ltr,
            "😀 مرحبا" to ResolvedTextDirection.Rtl,
            "😀😀" to ResolvedTextDirection.Ltr,
            "..." to ResolvedTextDirection.Ltr,
            "" to ResolvedTextDirection.Ltr,
            "https://example.com/a" to ResolvedTextDirection.Ltr,
            "abc مرحبا def" to ResolvedTextDirection.Ltr,
        )
        val got = mutableListOf<Pair<String, ResolvedTextDirection>>()
        var lines: List<ResolvedTextDirection> = emptyList()
        runComposeUiTest {
            setContent {
                val density = LocalDensity.current
                val resolver = LocalFontFamilyResolver.current
                NotelikeusTheme {
                    val style = AppType.editorBody
                    fun paragraph(text: String) = Paragraph(
                        text = text,
                        style = style,
                        constraints = Constraints(maxWidth = 2000),
                        density = density,
                        fontFamilyResolver = resolver,
                    )
                    cases.forEach { (text, _) -> got += text to paragraph(text).getParagraphDirection(0) }
                    val mixed = "مرحبا\nHello\n123 مرحبا"
                    val p = paragraph(mixed)
                    lines = listOf(p.getParagraphDirection(0))
                }
            }
            waitForIdle()
        }
        cases.zip(got).forEach { (expected, actual) -> assertEquals(expected.second, actual.second, "'${expected.first}'") }
        assertEquals(listOf(ResolvedTextDirection.Rtl), lines)
    }
}

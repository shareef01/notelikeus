package com.aus.notelikeus.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import com.aus.notelikeus.domain.model.AccentColor
import com.aus.notelikeus.domain.model.ThemeBase
import com.aus.notelikeus.domain.model.ThemePreference
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * A text field's resting border against every surface a field is drawn on (screens, cards, sheets,
 * dialogs), in every theme combination: WCAG 1.4.11 asks 3:1 of the boundary that identifies a field.
 */
class FieldBorderContrastTest {

    private fun contrast(a: Color, b: Color): Float {
        val lighter = maxOf(a.luminance(), b.luminance())
        val darker = minOf(a.luminance(), b.luminance())
        return (lighter + 0.05f) / (darker + 0.05f)
    }

    @Test
    fun `a resting field border clears 3 to 1 on every surface of every theme`() {
        val failures = ThemeBase.entries.flatMap { base ->
            AccentColor.entries.flatMap { accent ->
                listOf(false, true).flatMap { amoled ->
                    listOf(false, true).flatMap { systemDark ->
                        val preference = ThemePreference(base, amoled, accent)
                        val scheme = colorSchemeFor(preference, systemDark)
                        mapOf(
                            "background" to scheme.background,
                            "surface" to scheme.surface,
                            "surfaceVariant" to scheme.surfaceVariant,
                            "surfaceContainerLow" to scheme.surfaceContainerLow,
                            "surfaceContainer" to scheme.surfaceContainer,
                            "surfaceContainerHigh" to scheme.surfaceContainerHigh,
                        ).mapNotNull { (name, surface) ->
                            val ratio = contrast(fieldBorderColor(scheme).compositeOver(surface), surface)
                            if (ratio >= 3f) {
                                null
                            } else {
                                "$preference/systemDark=$systemDark: border on $name = ${(ratio * 100).toInt() / 100f}"
                            }
                        }
                    }
                }
            }
        }.distinct()
        assertEquals(emptyList(), failures)
    }
}

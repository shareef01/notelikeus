package com.aus.notelikeus.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * How much of the muted role (`onSurfaceVariant`) a text field's resting border uses.
 *
 * Material's default resting border is `outline`, which this app tunes as a quiet divider colour:
 * about 1.2–1.7:1 against the surfaces fields sit on, where WCAG 1.4.11 asks 3:1 of the boundary
 * that shows a field is there. `FieldBorderContrastTest` asserts this value in every theme.
 */
const val FIELD_BORDER_ALPHA = 0.85f

/** A text field's resting border colour in [scheme]. */
fun fieldBorderColor(scheme: ColorScheme): Color = scheme.onSurfaceVariant.copy(alpha = FIELD_BORDER_ALPHA)

/** `OutlinedTextField` colours with a resting border that clears 3:1. Focus and error are Material's. */
@Composable
fun appOutlinedTextFieldColors(): TextFieldColors =
    OutlinedTextFieldDefaults.colors(unfocusedBorderColor = fieldBorderColor(MaterialTheme.colorScheme))

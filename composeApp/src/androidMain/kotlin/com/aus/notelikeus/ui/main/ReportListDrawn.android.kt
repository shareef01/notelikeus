package com.aus.notelikeus.ui.main

import androidx.activity.compose.ReportDrawnWhen
import androidx.compose.runtime.Composable

/** Reports once per activity; does nothing when not hosted by a `ComponentActivity`. */
@Composable
actual fun ReportListDrawnWhen(ready: () -> Boolean) = ReportDrawnWhen(predicate = ready)

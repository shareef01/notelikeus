package com.aus.notelikeus.ui.main

import androidx.compose.runtime.Composable

/** The desktop has no fully-drawn report to feed. */
@Composable
actual fun ReportListDrawnWhen(ready: () -> Boolean) = Unit

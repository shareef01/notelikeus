package com.aus.notelikeus.ui.main

import androidx.compose.runtime.Composable

/**
 * Tells the platform the notes list is fully drawn once [ready] turns true, so time to full display
 * can be measured and held to a budget (PERF-06 in `docs/audits/PERFORMANCE.md`).
 *
 * The first frame only shows the spinner, so `am start -W` cannot see how long the list itself
 * takes. On Android this reports through the activity's `FullyDrawnReporter`, which logs
 * `Fully drawn <activity>: +Ns` and feeds Play vitals and Macrobenchmark's
 * `timeToFullDisplayMs`. Elsewhere it does nothing.
 */
@Composable
expect fun ReportListDrawnWhen(ready: () -> Boolean)

package com.aus.notelikeus.util

import androidx.compose.runtime.Composable

/**
 * Back that follows the predictive-back gesture: [onProgress] gets 0..1 while the user drags, back
 * to 0 if they let go without committing, and [onBack] runs only when they commit. A plain
 * `BackHandler` takes the gesture without a preview (UX27-24).
 */
@Composable
expect fun PlatformPredictiveBackHandler(
    enabled: Boolean = true,
    onProgress: (Float) -> Unit,
    onBack: () -> Unit,
)

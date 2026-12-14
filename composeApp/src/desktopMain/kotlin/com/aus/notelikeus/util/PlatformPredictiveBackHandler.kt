package com.aus.notelikeus.util

import androidx.compose.runtime.Composable

@Composable
actual fun PlatformPredictiveBackHandler(
    enabled: Boolean,
    onProgress: (Float) -> Unit,
    onBack: () -> Unit,
) {
    // No back gesture on desktop; see PlatformBackHandler.
}

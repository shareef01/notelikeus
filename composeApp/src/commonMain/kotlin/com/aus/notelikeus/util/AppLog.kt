package com.aus.notelikeus.util

private const val DIAGNOSTIC_MAX_DEPTH = 4

/**
 * Bounded exception class-chain label for logcat/diagnostic output (G-P3-05 / P4-SEC-002):
 * emits only exception class names along the cause chain, never raw messages, URLs, tokens,
 * storage paths, emails, or stack traces.
 */
fun formatFailureDiagnostic(error: Throwable): String {
    val classes = mutableListOf<String>()
    val seen = mutableSetOf<Throwable>()
    var current: Throwable? = error
    while (current != null && classes.size < DIAGNOSTIC_MAX_DEPTH && seen.add(current)) {
        classes += current::class.simpleName?.takeIf { it.isNotBlank() } ?: "Throwable"
        current = current.cause?.takeIf { it !== current }
    }
    return classes.joinToString("<-")
}

/**
 * Shared log sink for deliberate catch blocks. Common code (ViewModels, editor navigation) had
 * no way to record a failure it recovers from, so recoverable-but-unexpected errors left nothing
 * to diagnose from. Kept to one call per site so the recovery path stays readable.
 */
internal expect object AppLog {
    fun warn(tag: String, message: String, error: Throwable? = null)
}

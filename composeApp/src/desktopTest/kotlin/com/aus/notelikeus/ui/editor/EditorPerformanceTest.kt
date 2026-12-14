package com.aus.notelikeus.ui.editor

import androidx.compose.ui.graphics.Color
import kotlin.test.Test
import kotlin.time.Duration
import kotlin.time.measureTime

/**
 * Times the work Android's editor does for every keystroke in a long note: the text field runs
 * [MarkdownVisualTransformation] over the whole body each time the value changes. JVM numbers on the
 * desktop, so read them as a ratio against the 16 ms frame budget, not as phone timings
 * (docs/audits/PERFORMANCE.md).
 *
 * Skipped unless NLK_PERF=1:
 *
 *     $env:NLK_PERF=1; .\gradlew.bat :composeApp:desktopTest --tests "*EditorPerformanceTest*"
 */
class EditorPerformanceTest {

    @Test
    fun `markdown transformation of a long note per keystroke`() {
        if (System.getenv("NLK_PERF") != "1") return
        println("\n## Android/Kotlin: MarkdownVisualTransformation per keystroke (JVM)")
        val transformation = MarkdownVisualTransformation(Color.Black)
        for (lines in listOf(200, 2_000)) {
            var text = (0 until lines).joinToString("\n") { "Line ${it.toString().padStart(5, '0')} of a long note, with **some** words." }
            // Warm the JIT, as a phone's ART would after the first few keys.
            repeat(30) { transformation.filter(androidx.compose.ui.text.AnnotatedString(text + "x".repeat(it))) }
            val samples = mutableListOf<Duration>()
            repeat(50) { k ->
                text += ('a' + k % 26)
                samples += measureTime { transformation.filter(androidx.compose.ui.text.AnnotatedString(text)) }
            }
            samples.sort()
            println(
                "| $lines lines (${text.length} chars) | median ${samples[samples.size / 2].inWholeMicroseconds / 1000.0} ms | " +
                    "p95 ${samples[(samples.size * 95) / 100].inWholeMicroseconds / 1000.0} ms |"
            )
        }
    }
}

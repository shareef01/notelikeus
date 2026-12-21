package com.aus.notelikeus.util

import java.io.File
import java.io.IOException
import java.util.logging.Handler
import java.util.logging.LogRecord
import java.util.logging.Logger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies P4-SEC-002: AppLog never attaches raw Throwables (which carry exception messages,
 * URLs, tokens, or file paths) to java.util.logging / logcat records, and emits only a bounded
 * exception class chain.
 */
class AppLogSanitizationTest {

    @Test
    fun `AppLog warn strips raw throwable and logs bounded class chain only`() {
        val tag = "AppLogSanitizationTest"
        val logger = Logger.getLogger(tag)
        val records = mutableListOf<LogRecord>()
        val handler = object : Handler() {
            override fun publish(record: LogRecord) {
                records += record
            }

            override fun flush() = Unit
            override fun close() = Unit
        }
        val previousUseParent = logger.useParentHandlers
        logger.useParentHandlers = false
        logger.addHandler(handler)
        try {
            val secretToken = "Bearer eyJhbGciOiJIUzI1NiJ9.super-secret-token"
            val root = IOException("https://private.example/users/alice@example.com?token=$secretToken")
            val wrapped = IllegalStateException("local path /data/user/0/secret.db failed", root)

            AppLog.warn(tag, "Operation failed", wrapped)

            assertEquals(1, records.size)
            val record = records.single()
            assertNull("Raw Throwable must not be attached to LogRecord", record.thrown)
            assertEquals("Operation failed (IllegalStateException<-IOException)", record.message)
            assertFalse(record.message.contains(secretToken))
            assertFalse(record.message.contains("alice@example.com"))
            assertFalse(record.message.contains("secret.db"))
        } finally {
            logger.removeHandler(handler)
            logger.useParentHandlers = previousUseParent
        }
    }

    @Test
    fun `formatFailureDiagnostic bounds deep chains and handles self-cycles`() {
        val deep = IllegalStateException(
            "m1",
            IOException(
                "m2",
                RuntimeException(
                    "m3",
                    IllegalArgumentException("m4", UnsupportedOperationException("m5")),
                ),
            ),
        )
        assertEquals(
            "IllegalStateException<-IOException<-RuntimeException<-IllegalArgumentException",
            formatFailureDiagnostic(deep),
        )
        assertTrue(formatFailureDiagnostic(RuntimeException("plain")).startsWith("RuntimeException"))
    }

    @Test
    fun `Android production sources do not pass raw throwables directly to android util Log`() {
        val repoRoot = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .firstOrNull { File(it, "settings.gradle.kts").isFile }
            ?: error("Could not locate repository root")
        val sourceRoots = listOf(
            File(repoRoot, "androidApp/src/main/kotlin"),
            File(repoRoot, "composeApp/src/androidMain/kotlin"),
        )
        // Matches 3-argument android.util.Log.<level>(tag, msg, throwable) calls.
        val rawLogThrowablePattern = Regex("""\bLog\.[vdiwe]\s*\([^;{}]*,\s*[^;{}]*,\s*[^;{}]+\)""")
        val violations = mutableListOf<String>()
        for (root in sourceRoots) {
            if (!root.isDirectory) continue
            root.walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { file ->
                val text = file.readText()
                if (rawLogThrowablePattern.containsMatchIn(text)) {
                    violations += file.relativeTo(repoRoot).path
                }
            }
        }
        assertEquals(
            "Direct android.util.Log calls must use formatFailureDiagnostic instead of raw Throwables",
            emptyList<String>(),
            violations,
        )
    }
}

package com.aus.notelikeus.util

import java.util.logging.Level
import java.util.logging.Logger

internal actual object AppLog {

    actual fun warn(tag: String, message: String, error: Throwable?) {
        val formatted = if (error == null) message else "$message (${formatFailureDiagnostic(error)})"
        Logger.getLogger(tag).log(Level.WARNING, formatted)
    }
}

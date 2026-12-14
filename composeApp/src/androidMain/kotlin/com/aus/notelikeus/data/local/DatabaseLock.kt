package com.aus.notelikeus.data.local

/** Why the encrypted note database cannot be opened. None of these changes anything on disk. */
enum class DatabaseKeyProblem {
    /** The key could not be read this time. A later attempt may well succeed. */
    TEMPORARY,

    /** The Keystore says the key can never be used again. */
    KEY_INVALIDATED,

    /** There is an encrypted database and nothing left to open it with. */
    KEY_MISSING,

    /** The stored passphrase is malformed or does not authenticate under the key. */
    DAMAGED,

    /** A passphrase was read, and the database does not open with it. */
    DATABASE_MISMATCH,
}

/**
 * The database stays locked. Only the user can decide to give up on it
 * ([DatabaseKeyManager.startOverKeepingOldFiles]); repeated failures never do.
 */
class DatabaseLockedException(
    val problem: DatabaseKeyProblem,
    cause: Throwable? = null,
) : IllegalStateException("The note database is locked ($problem); nothing was changed", cause)

/** The lock behind a failure to build the database, which dependency injection wraps. */
fun Throwable.databaseLock(): DatabaseLockedException? =
    generateSequence(this) { it.cause }.take(MAX_CAUSE_DEPTH)
        .filterIsInstance<DatabaseLockedException>()
        .firstOrNull()

private const val MAX_CAUSE_DEPTH = 12

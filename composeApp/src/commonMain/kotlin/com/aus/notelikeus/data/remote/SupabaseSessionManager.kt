package com.aus.notelikeus.data.remote

import com.aus.notelikeus.util.AppConfig
import com.aus.notelikeus.util.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull

class SupabaseSessionManager(
    private val authApi: SupabaseAuthApi,
    private val sessionStore: SupabaseSessionStore,
    /** Turnstile in front of the code email (D30); [NoCaptcha] in builds without it. */
    private val captcha: CaptchaTokenProvider = NoCaptcha,
) : CloudSessionManager {

    override fun getCurrentAccount(): CloudSessionAccount = sessionStore.account()

    override suspend fun requestEmailCode(email: String): Result<Unit> = runCatching {
        authApi.requestEmailOtp(email.trim(), captcha.obtainToken())
    }.recoverCatching { throw EmailCodeException(describeEmailCodeFailure(it), it) }

    override suspend fun signInWithEmailCode(email: String, code: String): Result<Unit> = runCatching {
        val session = authApi.verifyEmailOtp(email.trim(), code.trim())
        sessionStore.save(session)
    }.recoverCatching { throw EmailCodeException(describeEmailCodeFailure(it), it) }

    override suspend fun signInWithEmailPassword(
        email: String,
        password: String,
        createAccount: Boolean,
    ): Result<Unit> {
        if (!AppConfig.isDebug) {
            return Result.failure(IllegalStateException("Email/password sign-in is debug-only"))
        }
        return runCatching {
            val session = if (createAccount) {
                runCatching { authApi.signUp(email.trim(), password) }
                    .getOrElse { authApi.signInWithPassword(email.trim(), password) }
            } else {
                authApi.signInWithPassword(email.trim(), password)
            }
            sessionStore.save(session)
        }
    }

    /**
     * Signs out here, then ends the session on the server too (SEC-01).
     *
     * Clearing the local session alone left its refresh token valid at Supabase Auth, so a copy taken
     * from the device beforehand could keep the account open. The local sign-out comes first and is
     * the result: ending it on the server is best effort, bounded by [REVOKE_TIMEOUT_MS], and never
     * turns a sign-out into a failure, so signing out offline still works.
     */
    override suspend fun signOut(): Result<Unit> = runCatching {
        val ended = sessionStore.current()
        sessionStore.clear()
        if (ended != null) endOnServer(ended)
    }

    private suspend fun endOnServer(ended: SupabaseAuthSession) {
        try {
            val done = withTimeoutOrNull(REVOKE_TIMEOUT_MS) {
                try {
                    authApi.signOut(ended.accessToken)
                } catch (refused: SupabaseTransportException) {
                    // GoTrue needs a live access token. An expired one is refused; the refresh token
                    // buys a fresh one (rotating the old one away), and that session is ended instead.
                    val refreshToken = ended.refreshToken
                    if (refused.statusCode !in setOf(401, 403) || refreshToken == null) throw refused
                    authApi.signOut(authApi.refreshSession(refreshToken).accessToken)
                }
            }
            if (done == null) AppLog.warn(TAG, "Server-side sign-out timed out")
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            AppLog.warn(TAG, "Server-side sign-out did not complete: ${error.javaClass.simpleName}")
        }
    }

    override suspend fun ensureSignedIn(): Result<String> {
        val account = getCurrentAccount()
        if (!account.isSignedIn || account.userId == null) {
            return Result.failure(IllegalStateException("Sign-in required"))
        }
        return Result.success(account.userId)
    }

    override fun diagnose(error: Throwable): String {
        // AUD-004: at the account's note limit, the database's own sentence says what to do.
        generateSequence(error) { it.cause }.take(8)
            .firstNotNullOfOrNull { (it as? SupabaseTransportException)?.noteLimitMessage }
            ?.let { return it }
        return when {
            error is SupabaseTransportException && error.isAuthFailure ->
                "Your Supabase session expired. Sign in again to sync."
            error.message?.isNotBlank() == true -> "Supabase error — ${error.message}"
            else -> "Supabase error — ${error.javaClass.simpleName}"
        }
    }

    private companion object {
        const val TAG = "SupabaseSession"
        /** How long a sign-out may spend ending the session on the server before giving up. */
        const val REVOKE_TIMEOUT_MS = 10_000L
    }
}

/** An email-code failure whose [message] is fit to show the user as is. */
class EmailCodeException(message: String, cause: Throwable) : Exception(message, cause)

/**
 * GoTrue answers these calls with raw JSON errors ("HTTP 403 {"code":"otp_expired",...}") that
 * mean nothing on a sign-in screen. Map the ones a user can act on; the rest get a generic line.
 */
internal fun describeEmailCodeFailure(error: Throwable): String {
    val transport = error as? SupabaseTransportException ?: return describeLocalFailure(error)
    val body = transport.message.orEmpty()
    return when {
        // GoTrue's `captcha_failed`: the token was missing, spent or refused by Turnstile.
        "captcha" in body ->
            "The security check didn't go through. Try again."
        transport.statusCode == 429 || "rate_limit" in body ->
            "Too many attempts. Wait a minute, then try again."
        "email_address_invalid" in body || "validation_failed" in body ->
            "Enter a valid email address."
        "otp_disabled" in body || "signup_disabled" in body ->
            "Email sign-in isn't available right now."
        "otp_expired" in body || transport.statusCode == 403 ->
            "That code is wrong or has expired. Check it, or send a new one."
        else -> GENERIC_EMAIL_CODE_FAILURE
    }
}

/** A failure before or instead of a GoTrue answer. */
private fun describeLocalFailure(error: Throwable): String = when (error) {
    // A build with no backend configured says so (see requireConfiguredSupabaseUrl).
    is IllegalStateException -> error.message ?: GENERIC_EMAIL_CODE_FAILURE
    is CaptchaUnavailableException -> error.message ?: CAPTCHA_CANCELLED_MESSAGE
    else -> "Couldn't reach the server. Check your connection and try again."
}

private const val GENERIC_EMAIL_CODE_FAILURE = "Sign-in failed. Try again."

package com.aus.notelikeus.data.local

import android.util.Log
import com.aus.notelikeus.util.formatFailureDiagnostic
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Opens the encrypted database without making every connection repeat SQLCipher's key derivation
 * (PERF-05 in `docs/audits/PERFORMANCE.md`).
 *
 * Given a passphrase, SQLCipher 4 derives the page key as PBKDF2-HMAC-SHA512(passphrase, salt,
 * 256,000 rounds, 32 bytes), where the salt is the first 16 bytes of the database file. It does
 * that on every connection it opens, and Room opens several, so a cold start spent most of its CPU
 * in those derivations. This class derives the same key once per process and hands SQLCipher the
 * result in its raw-key form, `x'<key hex><salt hex>'`, which skips the derivation.
 *
 * The key is the one SQLCipher would have derived. The file is not rewritten, and it still opens
 * with the passphrase, so an older app version, [PlaintextDatabaseMigrator] and the quarantine
 * path all keep working. A new database gets a random salt of our choosing and its key is derived
 * from that salt the same way, so the same holds for it.
 *
 * Holding the derived key in memory is no more exposure than holding the passphrase, which the open
 * helper did before: either one opens the database. The passphrase is a random 32-byte secret, so
 * the 256,000 rounds never added strength against guessing; they only cost time.
 */
class SqlCipherRawKey internal constructor(
    private val passphrase: ByteArray,
    private val iterations: Int,
    private val random: SecureRandom,
) {
    constructor(passphrase: ByteArray) : this(passphrase, KDF_ITERATIONS, SecureRandom())

    private val lock = Any()
    private var cachedSalt: ByteArray? = null
    private var cachedKey: ByteArray? = null

    /**
     * The raw-key form for the database already at [databaseFile], or null when that file has no
     * SQLCipher salt to derive from: it is missing, shorter than a salt, or a plaintext SQLite file.
     */
    fun forExistingDatabase(databaseFile: File): ByteArray? {
        val salt = readSalt(databaseFile) ?: return null
        return rawKeySpec(keyFor(salt), salt)
    }

    /**
     * The key to give the open helper for [databaseFile].
     *
     * An existing database gets its raw key only after the raw key has been seen to open it.
     * Otherwise this returns the passphrase, exactly what the app used before, so a derivation that
     * disagreed with SQLCipher's would cost start-up time and never the user's notes. A missing
     * database gets the raw key for a fresh random salt, which SQLCipher writes into the new file.
     */
    fun keyForOpenHelper(databaseFile: File): ByteArray {
        if (databaseFile.length() == 0L) { // Missing or empty: SQLCipher will create it.
            val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
            return rawKeySpec(keyFor(salt), salt)
        }
        val raw = forExistingDatabase(databaseFile)
        if (raw != null && opens(databaseFile, raw)) return raw
        Log.w(TAG, "The derived key did not open the database; opening it with the passphrase")
        return passphrase
    }

    private fun keyFor(salt: ByteArray): ByteArray = synchronized(lock) {
        cachedKey?.takeIf { cachedSalt.contentEquals(salt) }?.let { return it }
        pbkdf2HmacSha512(passphrase, salt, iterations, KEY_BYTES).also {
            cachedSalt = salt.copyOf()
            cachedKey = it
        }
    }

    companion object {
        private const val TAG = "SqlCipherRawKey"

        /** SQLCipher 4's defaults; `cipher_compatibility` is never changed in this app. */
        const val KDF_ITERATIONS = 256_000
        const val SALT_BYTES = 16
        const val KEY_BYTES = 32

        private val PLAINTEXT_HEADER = "SQLite format 3\u0000".encodeToByteArray()

        /** The first [SALT_BYTES] of an encrypted SQLCipher file, which SQLCipher uses as the KDF salt. */
        internal fun readSalt(databaseFile: File): ByteArray? {
            if (!databaseFile.isFile || databaseFile.length() < SALT_BYTES) return null
            val salt = ByteArray(SALT_BYTES)
            return try {
                RandomAccessFile(databaseFile, "r").use { it.readFully(salt) }
                salt.takeUnless { it.contentEquals(PLAINTEXT_HEADER) }
            } catch (error: Exception) {
                Log.w(TAG, "Could not read the database salt (${formatFailureDiagnostic(error)})")
                null
            }
        }

        /** SQLCipher's raw key with explicit salt: the ASCII text `x'<64 hex><32 hex>'`. */
        internal fun rawKeySpec(key: ByteArray, salt: ByteArray): ByteArray =
            ("x'" + key.toHex() + salt.toHex() + "'").encodeToByteArray()

        /** A read-only open with [key], closed straight away. With a raw key this costs no KDF. */
        internal fun opens(databaseFile: File, key: ByteArray): Boolean = try {
            SQLiteDatabase.openDatabase(
                databaseFile.absolutePath,
                key,
                null,
                SQLiteDatabase.OPEN_READONLY,
                null,
                null
            ).use { db -> db.rawQuery("SELECT count(*) FROM sqlite_master", null).use { it.moveToFirst() } }
            true
        } catch (error: Exception) {
            Log.i(
                TAG,
                "Database did not open with the derived key (${formatFailureDiagnostic(error)})",
            )
            false
        }

        /**
         * PBKDF2 (RFC 8018) with HMAC-SHA512 over the passphrase's raw bytes.
         *
         * Not `SecretKeyFactory("PBKDF2WithHmacSHA512")`: that takes the password as `char[]` and
         * encodes it as UTF-8, which changes every byte above 0x7f of a random binary passphrase.
         * SQLCipher hashes the bytes as they are.
         *
         * Not a `Mac` call per round either: 256,000 rounds of JNI into the provider took about
         * three times as long as SQLCipher's own native derivation on the emulator. Each round's
         * input is a single 64-byte digest, so after the first round both HMAC passes are one
         * SHA-512 compression from a precomputed pad state, done here on longs without allocating.
         */
        internal fun pbkdf2HmacSha512(
            password: ByteArray,
            salt: ByteArray,
            iterations: Int,
            length: Int,
        ): ByteArray {
            require(iterations > 0 && length > 0)
            val mac = Mac.getInstance("HmacSHA512")
            mac.init(SecretKeySpec(password, "HmacSHA512"))
            val pads = HmacSha512Pads(password)
            val out = ByteArray(length)
            val u = ByteArray(DIGEST_BYTES)
            val uWords = LongArray(8)
            val tWords = LongArray(8)
            val inner = LongArray(8)
            val w = LongArray(80)
            var block = 1
            var offset = 0
            while (offset < length) {
                mac.update(salt)
                mac.update(
                    byteArrayOf(
                        (block ushr 24).toByte(),
                        (block ushr 16).toByte(),
                        (block ushr 8).toByte(),
                        block.toByte()
                    )
                )
                mac.doFinal(u, 0)
                for (i in 0 until 8) uWords[i] = u.longAt(i * 8)
                uWords.copyInto(tWords)
                repeat(iterations - 1) {
                    compressDigestBlock(pads.inner, uWords, inner, w)
                    compressDigestBlock(pads.outer, inner, uWords, w)
                    for (i in 0 until 8) tWords[i] = tWords[i] xor uWords[i]
                }
                val n = minOf(DIGEST_BYTES, length - offset)
                for (i in 0 until n) out[offset + i] = (tWords[i / 8] ushr (56 - 8 * (i % 8))).toByte()
                offset += n
                block++
            }
            return out
        }

        private const val DIGEST_BYTES = 64
        private const val BLOCK_BYTES = 128

        /** SHA-512 state after the HMAC key block XOR ipad and XOR opad (RFC 2104). */
        private class HmacSha512Pads(password: ByteArray) {
            val inner = LongArray(8)
            val outer = LongArray(8)

            init {
                val key = if (password.size > BLOCK_BYTES) {
                    MessageDigest.getInstance("SHA-512").digest(password)
                } else {
                    password
                }
                val w = LongArray(80)
                for ((state, pad) in listOf(inner to 0x36, outer to 0x5c)) {
                    val block = ByteArray(BLOCK_BYTES) { i ->
                        ((if (i < key.size) key[i].toInt() else 0) xor pad).toByte()
                    }
                    SHA512_IV.copyInto(state)
                    for (i in 0 until 16) w[i] = block.longAt(i * 8)
                    compress(state, w)
                }
            }
        }

        /**
         * SHA-512 of a 128-byte pad block (already folded into [start]) followed by the 64-byte
         * [message]: one final block holding the message, the 0x80 marker and a length of 192 bytes.
         */
        private fun compressDigestBlock(start: LongArray, message: LongArray, out: LongArray, w: LongArray) {
            for (i in 0 until 8) w[i] = message[i]
            w[8] = Long.MIN_VALUE // 0x80 followed by zeros
            for (i in 9 until 15) w[i] = 0L
            w[15] = (BLOCK_BYTES + DIGEST_BYTES) * 8L
            start.copyInto(out)
            compress(out, w)
        }

        /** One SHA-512 compression (FIPS 180-4) of the 16 words in w[0..15] into [state]. */
        private fun compress(state: LongArray, w: LongArray) {
            for (t in 16 until 80) {
                val x = w[t - 15]
                val y = w[t - 2]
                val s0 = (x.rotateRight(1)) xor (x.rotateRight(8)) xor (x ushr 7)
                val s1 = (y.rotateRight(19)) xor (y.rotateRight(61)) xor (y ushr 6)
                w[t] = w[t - 16] + s0 + w[t - 7] + s1
            }
            var a = state[0]
            var b = state[1]
            var c = state[2]
            var d = state[3]
            var e = state[4]
            var f = state[5]
            var g = state[6]
            var h = state[7]
            for (t in 0 until 80) {
                val bigS1 = e.rotateRight(14) xor e.rotateRight(18) xor e.rotateRight(41)
                val ch = (e and f) xor (e.inv() and g)
                val t1 = h + bigS1 + ch + SHA512_K[t] + w[t]
                val bigS0 = a.rotateRight(28) xor a.rotateRight(34) xor a.rotateRight(39)
                val maj = (a and b) xor (a and c) xor (b and c)
                h = g
                g = f
                f = e
                e = d + t1
                d = c
                c = b
                b = a
                a = t1 + bigS0 + maj
            }
            state[0] += a
            state[1] += b
            state[2] += c
            state[3] += d
            state[4] += e
            state[5] += f
            state[6] += g
            state[7] += h
        }

        private fun ByteArray.longAt(offset: Int): Long {
            var v = 0L
            for (i in 0 until 8) v = (v shl 8) or (this[offset + i].toLong() and 0xff)
            return v
        }

        private val SHA512_IV = listOf(
            0x6a09e667f3bcc908UL, 0xbb67ae8584caa73bUL, 0x3c6ef372fe94f82bUL, 0xa54ff53a5f1d36f1UL,
            0x510e527fade682d1UL, 0x9b05688c2b3e6c1fUL, 0x1f83d9abfb41bd6bUL, 0x5be0cd19137e2179UL,
        ).map { it.toLong() }.toLongArray()

        private val SHA512_K = listOf(
            0x428a2f98d728ae22UL, 0x7137449123ef65cdUL, 0xb5c0fbcfec4d3b2fUL, 0xe9b5dba58189dbbcUL,
            0x3956c25bf348b538UL, 0x59f111f1b605d019UL, 0x923f82a4af194f9bUL, 0xab1c5ed5da6d8118UL,
            0xd807aa98a3030242UL, 0x12835b0145706fbeUL, 0x243185be4ee4b28cUL, 0x550c7dc3d5ffb4e2UL,
            0x72be5d74f27b896fUL, 0x80deb1fe3b1696b1UL, 0x9bdc06a725c71235UL, 0xc19bf174cf692694UL,
            0xe49b69c19ef14ad2UL, 0xefbe4786384f25e3UL, 0x0fc19dc68b8cd5b5UL, 0x240ca1cc77ac9c65UL,
            0x2de92c6f592b0275UL, 0x4a7484aa6ea6e483UL, 0x5cb0a9dcbd41fbd4UL, 0x76f988da831153b5UL,
            0x983e5152ee66dfabUL, 0xa831c66d2db43210UL, 0xb00327c898fb213fUL, 0xbf597fc7beef0ee4UL,
            0xc6e00bf33da88fc2UL, 0xd5a79147930aa725UL, 0x06ca6351e003826fUL, 0x142929670a0e6e70UL,
            0x27b70a8546d22ffcUL, 0x2e1b21385c26c926UL, 0x4d2c6dfc5ac42aedUL, 0x53380d139d95b3dfUL,
            0x650a73548baf63deUL, 0x766a0abb3c77b2a8UL, 0x81c2c92e47edaee6UL, 0x92722c851482353bUL,
            0xa2bfe8a14cf10364UL, 0xa81a664bbc423001UL, 0xc24b8b70d0f89791UL, 0xc76c51a30654be30UL,
            0xd192e819d6ef5218UL, 0xd69906245565a910UL, 0xf40e35855771202aUL, 0x106aa07032bbd1b8UL,
            0x19a4c116b8d2d0c8UL, 0x1e376c085141ab53UL, 0x2748774cdf8eeb99UL, 0x34b0bcb5e19b48a8UL,
            0x391c0cb3c5c95a63UL, 0x4ed8aa4ae3418acbUL, 0x5b9cca4f7763e373UL, 0x682e6ff3d6b2b8a3UL,
            0x748f82ee5defb2fcUL, 0x78a5636f43172f60UL, 0x84c87814a1f0ab72UL, 0x8cc702081a6439ecUL,
            0x90befffa23631e28UL, 0xa4506cebde82bde9UL, 0xbef9a3f7b2c67915UL, 0xc67178f2e372532bUL,
            0xca273eceea26619cUL, 0xd186b8c721c0c207UL, 0xeada7dd6cde0eb1eUL, 0xf57d4f7fee6ed178UL,
            0x06f067aa72176fbaUL, 0x0a637dc5a2c898a6UL, 0x113f9804bef90daeUL, 0x1b710b35131c471bUL,
            0x28db77f523047d84UL, 0x32caab7b40c72493UL, 0x3c9ebe0a15c9bebcUL, 0x431d67c49c100d4cUL,
            0x4cc5d4becb3e42b6UL, 0x597f299cfc657e2aUL, 0x5fcb6fab3ad6faecUL, 0x6c44198c4a475817UL,
        ).map { it.toLong() }.toLongArray()


        private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
    }
}

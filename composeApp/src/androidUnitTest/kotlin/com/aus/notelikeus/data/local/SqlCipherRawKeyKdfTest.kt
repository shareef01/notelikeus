package com.aus.notelikeus.data.local

import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals

/**
 * The derivation must match SQLCipher's byte for byte, or the raw key opens nothing. These pin it
 * against published PBKDF2-HMAC-SHA512 vectors and the JDK's own implementation. The device tests
 * in `SqlCipherRawKeyTest` then check it against SQLCipher itself.
 */
class SqlCipherRawKeyKdfTest {

    private fun hex(s: String) = s.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun matchesThePublishedPbkdf2HmacSha512Vectors() {
        // The widely published SHA-512 counterparts of the RFC 6070 vectors.
        assertContentEquals(
            hex(
                "867f70cf1ade02cff3752599a3a53dc4af34c7a669815ae5d513554e1c8cf252" +
                    "c02d470a285a0501bad999bfe943c08f050235d7d68b1da55e63f73b60a57fce"
            ),
            SqlCipherRawKey.pbkdf2HmacSha512("password".encodeToByteArray(), "salt".encodeToByteArray(), 1, 64),
        )
        assertContentEquals(
            hex(
                "e1d9c16aa681708a45f5c7c4e215ceb66e011a2e9f0040713f18aefdb866d53c" +
                    "f76cab2868a39b9f7840edce4fef5a82be67335c77a6068e04112754f27ccf4e"
            ),
            SqlCipherRawKey.pbkdf2HmacSha512("password".encodeToByteArray(), "salt".encodeToByteArray(), 2, 64),
        )
    }

    @Test
    fun agreesWithTheJdkForAsciiPasswordsAndSqlCiphersKeyLength() {
        // The JDK encodes a char[] password as UTF-8, which is the identity for ASCII only; that is
        // why production does not use it for the binary passphrase.
        val random = SecureRandom()
        repeat(20) { round ->
            val password = CharArray(8 + round) { 'a' + random.nextInt(26) }
            val salt = ByteArray(SqlCipherRawKey.SALT_BYTES).also(random::nextBytes)
            val iterations = 1 + random.nextInt(2_000)
            val jdk = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512")
                .generateSecret(PBEKeySpec(password, salt, iterations, SqlCipherRawKey.KEY_BYTES * 8))
                .encoded
            assertContentEquals(
                jdk,
                SqlCipherRawKey.pbkdf2HmacSha512(
                    String(password).encodeToByteArray(),
                    salt,
                    iterations,
                    SqlCipherRawKey.KEY_BYTES,
                ),
            )
        }
    }

    /** RFC 8018 written the plain way, one `Mac` call per round, as the reference. */
    private fun referencePbkdf2(password: ByteArray, salt: ByteArray, iterations: Int, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA512").apply { init(SecretKeySpec(password, "HmacSHA512")) }
        val out = ByteArray(length)
        var block = 1
        var offset = 0
        while (offset < length) {
            var u = mac.doFinal(salt + byteArrayOf(0, 0, (block ushr 8).toByte(), block.toByte()))
            val t = u.copyOf()
            repeat(iterations - 1) {
                u = mac.doFinal(u)
                for (i in t.indices) t[i] = (t[i].toInt() xor u[i].toInt()).toByte()
            }
            val n = minOf(t.size, length - offset)
            t.copyInto(out, offset, 0, n)
            offset += n
            block++
        }
        return out
    }

    @Test
    fun agreesWithThePlainConstructionForBinaryPasswordsOfAnyLength() {
        // Binary bytes above 0x7f, keys longer than SHA-512's block (hashed first) and output
        // longer than one digest: the cases the vectors above do not reach.
        val random = SecureRandom()
        for (passwordLength in listOf(1, 32, 127, 128, 129, 300)) {
            val password = ByteArray(passwordLength).also(random::nextBytes)
            val salt = ByteArray(SqlCipherRawKey.SALT_BYTES).also(random::nextBytes)
            for (length in listOf(32, 64, 100)) {
                val iterations = 1 + random.nextInt(500)
                assertContentEquals(
                    referencePbkdf2(password, salt, iterations, length),
                    SqlCipherRawKey.pbkdf2HmacSha512(password, salt, iterations, length),
                    "password $passwordLength bytes, $iterations rounds, $length bytes out",
                )
            }
        }
    }

    @Test
    fun theRawKeySpecIsSqlCiphersKeyAndSaltForm() {
        val spec = SqlCipherRawKey.rawKeySpec(ByteArray(32) { it.toByte() }, ByteArray(16) { 0xab.toByte() })
            .decodeToString()
        assertEquals(2 + 64 + 32 + 1, spec.length)
        assertEquals(
            "x'000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f" +
                "abababababababababababababababab'",
            spec,
        )
    }
}

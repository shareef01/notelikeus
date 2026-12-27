package com.aus.notelikeus.data.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AttachmentObjectKeyTest {

    @Test
    fun buildsOwnerScopedKeys() {
        val ownerId = "11111111-2222-4333-8444-555555555555"
        val key = AttachmentObjectKey.build(ownerId, "note-1", "att-1")
        assertTrue(AttachmentObjectKey.isForOwner(key, ownerId))
        assertFalse(AttachmentObjectKey.isForOwner(key, "other-owner"))
    }

    @Test
    fun buildsWorkerPaths() {
        assertEquals("/v1/attachments/42/a..b_1.png", AttachmentObjectKey.workerPath(" 42 ", "a..b_1.png"))
        assertEquals("/v2/attachments/42/att-1", AttachmentObjectKey.deferredWorkerPath("42", "att-1"))
    }

    /** `/v1/attachments/../account` resolves to `/v1/account`, where a DELETE deletes the account. */
    @Test
    fun workerPathsRefuseDotSegmentsAndMalformedIds() {
        val builders = listOf(AttachmentObjectKey::workerPath, AttachmentObjectKey::deferredWorkerPath)
        for (path in builders) {
            for (bad in listOf(".", "..", " .. ", "", "../other", "a/b", "a b", "%2e%2e")) {
                assertFailsWith<IllegalArgumentException>(bad) { path(bad, "account") }
                assertFailsWith<IllegalArgumentException>(bad) { path("42", bad) }
            }
        }
    }
}

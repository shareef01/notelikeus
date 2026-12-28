package com.aus.notelikeus.data.remote

private val NOTE_ID_PATTERN = Regex("^[A-Za-z0-9._-]{1,128}$")
private val ATTACHMENT_ID_PATTERN = Regex("^[A-Za-z0-9._-]{1,128}$")

object AttachmentObjectKey {
    fun build(ownerId: String, noteId: String, attachmentId: String): String {
        val trimmedNoteId = noteId.trim()
        val trimmedAttachmentId = attachmentId.trim()
        require(NOTE_ID_PATTERN.matches(trimmedNoteId) && ATTACHMENT_ID_PATTERN.matches(trimmedAttachmentId)) {
            "invalid attachment path segment"
        }
        return "owners/$ownerId/notes/$trimmedNoteId/$trimmedAttachmentId"
    }

    fun workerPath(noteId: String, attachmentId: String): String =
        "/v1/attachments/${pathSegments(noteId, attachmentId)}"

    /**
     * The upload route's deferred-protocol version — R19.2.
     *
     * `v1` (see [workerPath]) commits an upload's metadata row the moment the object is stored. `v2`
     * asks for the deferred protocol instead: the row stays provisional until the note that references
     * the attachment commits, so an upload whose note continuation goes stale can never be hydrated
     * into a note that merely reuses the same id.
     *
     * The version lives in the path rather than in a header on purpose. A Worker deployed before the
     * deferred protocol has no `v2` route at all, so it refuses the request **before** reading the body,
     * writing an object or calling the database. A header would have been ignored by that Worker, which
     * would then have committed the row — the exact orphan this protocol exists to prevent.
     */
    fun deferredWorkerPath(noteId: String, attachmentId: String): String =
        "/v2/attachments/${pathSegments(noteId, attachmentId)}"

    /**
     * `<note>/<attachment>` for a request path. Refuses what the Worker would, and also `.` and `..`:
     * URL parsing resolves those, so `../account` would leave the attachments route.
     */
    private fun pathSegments(noteId: String, attachmentId: String): String {
        val trimmedNoteId = noteId.trim()
        val trimmedAttachmentId = attachmentId.trim()
        require(
            NOTE_ID_PATTERN.matches(trimmedNoteId) &&
                ATTACHMENT_ID_PATTERN.matches(trimmedAttachmentId) &&
                !isDotSegment(trimmedNoteId) &&
                !isDotSegment(trimmedAttachmentId),
        ) {
            "invalid attachment path segment"
        }
        return "$trimmedNoteId/$trimmedAttachmentId"
    }

    private fun isDotSegment(segment: String): Boolean = segment == "." || segment == ".."

    fun isForOwner(objectKey: String, ownerId: String): Boolean {
        val prefix = "owners/$ownerId/notes/"
        if (!objectKey.startsWith(prefix)) return false
        val rest = objectKey.removePrefix(prefix)
        val slash = rest.indexOf('/')
        if (slash <= 0 || slash == rest.lastIndex) return false
        val noteId = rest.substring(0, slash)
        val attachmentId = rest.substring(slash + 1)
        return NOTE_ID_PATTERN.matches(noteId) && ATTACHMENT_ID_PATTERN.matches(attachmentId)
    }
}

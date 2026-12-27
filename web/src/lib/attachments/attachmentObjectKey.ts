const NOTE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export function buildAttachmentObjectKey(
  ownerId: string,
  noteId: string,
  attachmentId: string,
): string {
  const trimmedNoteId = noteId.trim();
  const trimmedAttachmentId = attachmentId.trim();
  if (!NOTE_ID_PATTERN.test(trimmedNoteId) || !ATTACHMENT_ID_PATTERN.test(trimmedAttachmentId)) {
    throw new Error('invalid attachment path segment');
  }
  return `owners/${ownerId}/notes/${trimmedNoteId}/${trimmedAttachmentId}`;
}

export function isAttachmentObjectKeyForOwner(objectKey: string, ownerId: string): boolean {
  const prefix = `owners/${ownerId}/notes/`;
  if (!objectKey.startsWith(prefix)) return false;
  const rest = objectKey.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return false;
  const noteId = rest.slice(0, slash);
  const attachmentId = rest.slice(slash + 1);
  return NOTE_ID_PATTERN.test(noteId) && ATTACHMENT_ID_PATTERN.test(attachmentId);
}

export function parseAttachmentObjectKey(
  objectKey: string,
): { ownerId: string; noteId: string; attachmentId: string } | null {
  const match = /^owners\/([^/]+)\/notes\/([^/]+)\/([^/]+)$/.exec(objectKey.trim());
  if (!match) return null;
  const ownerId = match[1];
  const noteId = match[2];
  const attachmentId = match[3];
  if (!NOTE_ID_PATTERN.test(noteId) || !ATTACHMENT_ID_PATTERN.test(attachmentId)) {
    return null;
  }
  return { ownerId, noteId, attachmentId };
}

/** URL parsing resolves these, even percent-encoded, so `../account` would leave the attachments route. */
function isDotSegment(segment: string): boolean {
  return segment === '.' || segment === '..';
}

function assertValidAttachmentSegment(noteId: string, attachmentId: string): {
  noteId: string;
  attachmentId: string;
} {
  const trimmedNoteId = noteId.trim();
  const trimmedAttachmentId = attachmentId.trim();
  if (
    !NOTE_ID_PATTERN.test(trimmedNoteId) ||
    !ATTACHMENT_ID_PATTERN.test(trimmedAttachmentId) ||
    isDotSegment(trimmedNoteId) ||
    isDotSegment(trimmedAttachmentId)
  ) {
    throw new Error('invalid attachment path segment');
  }
  return { noteId: trimmedNoteId, attachmentId: trimmedAttachmentId };
}

export function attachmentWorkerPath(noteId: string, attachmentId: string): string {
  const validated = assertValidAttachmentSegment(noteId, attachmentId);
  return `/v1/attachments/${encodeURIComponent(validated.noteId)}/${encodeURIComponent(validated.attachmentId)}`;
}

/**
 * The upload route of the deferred protocol (R19.2), as the Kotlin clients use it: the metadata row
 * stays provisional until a note commit names the attachment (`p_attachment_ids`), so an upload whose
 * note never commits cannot be hydrated into a note that merely reuses the id. Versioned in the path
 * on purpose: a Worker without the protocol has no `v2` route and refuses before storing anything,
 * where a header would be ignored and the row committed. Reads and deletes stay on `v1`.
 */
export function attachmentDeferredWorkerPath(noteId: string, attachmentId: string): string {
  const validated = assertValidAttachmentSegment(noteId, attachmentId);
  return `/v2/attachments/${encodeURIComponent(validated.noteId)}/${encodeURIComponent(validated.attachmentId)}`;
}

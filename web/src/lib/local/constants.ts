/** IndexedDB database for web local-first note storage (Phase 2 migration). */
export const NOTES_DB_NAME = 'notelikeus-notes';
/**
 * 3 adds no store. It shuts out builds up to 2, which write a whole note from memory without
 * checking the stored one: they cannot open a newer version, so a tab still running one cannot
 * overwrite. Raise it again if the write protocol ever changes incompatibly. A rollback must keep
 * this number or the app cannot open its own database.
 */
export const NOTES_DB_VERSION = 3;

export const NOTES_STORE = 'notes';
export const META_STORE = 'meta';
export const PENDING_ATTACHMENTS_STORE = 'pendingAttachments';

/** Namespace for guest-mode notes — never used as a cloud user id. */
export const GUEST_OWNER_ID = '__guest__';

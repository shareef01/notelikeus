import {
  attachmentAad,
  looksSealed,
  openAttachmentBytes,
  sealAttachmentBytes,
} from '@/lib/crypto/attachmentBytesCodec';
import { getAttachmentCryptoKey } from '@/lib/crypto/attachmentCryptoKey';
import { PENDING_ATTACHMENTS_STORE } from '@/lib/local/constants';
import { getNotesDatabase, withStore } from '@/lib/local/idb';

export interface PendingAttachmentRecord {
  ownerId: string;
  noteId: string;
  attachmentId: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

/** Raw IndexedDB shape — bytes may be sealed NLA1 or legacy plaintext (Blob or ArrayBuffer). */
interface StoredPendingAttachment {
  /** Changes with every write; also claimed on first read of a legacy row. */
  writeVersion?: string;
  ownerId: string;
  noteId: string;
  attachmentId: string;
  /** Prefer ArrayBuffer for sealed payloads; legacy rows may still hold a Blob. */
  blob: Blob | ArrayBuffer;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

async function blobToBytes(value: unknown): Promise<Uint8Array> {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  // Duck-type before `instanceof Blob`: IndexedDB + happy-dom can rehydrate a Blob that is not
  // an instance of the realm's Blob constructor.
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as Blob).arrayBuffer === 'function'
  ) {
    return new Uint8Array(await (value as Blob).arrayBuffer());
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    if (typeof Response !== 'undefined') {
      return new Uint8Array(await new Response(value).arrayBuffer());
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
      reader.readAsArrayBuffer(value);
    });
  }
  if (value && typeof value === 'object') {
    const record = value as { buffer?: ArrayBuffer; data?: ArrayBuffer };
    if (record.buffer instanceof ArrayBuffer) return new Uint8Array(record.buffer);
    if (record.data instanceof ArrayBuffer) return new Uint8Array(record.data);
  }
  throw new Error('Unsupported pending attachment payload');
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function openStoredBlob(stored: StoredPendingAttachment): Promise<Blob | null> {
  const bytes = await blobToBytes(stored.blob);
  const aad = attachmentAad(stored.ownerId, stored.attachmentId);

  if (!looksSealed(bytes)) {
    // Dual-read: legacy plaintext. Seal via maybeMigratePlaintext when a key is available.
    if (stored.blob instanceof Blob) return stored.blob;
    return new Blob([bytesToArrayBuffer(bytes)], {
      type: stored.mimeType || 'application/octet-stream',
    });
  }

  const key = await getAttachmentCryptoKey();
  if (!key) return null;
  try {
    const plain = await openAttachmentBytes(key, bytes, aad);
    return new Blob([bytesToArrayBuffer(plain)], {
      type: stored.mimeType || 'application/octet-stream',
    });
  } catch {
    return null;
  }
}

/**
 * The image could not be staged because the device key that seals staged images could not be
 * loaded. Nothing was written.
 */
export class AttachmentEncryptionUnavailableError extends Error {
  constructor() {
    super('The key that encrypts stored images could not be loaded');
    this.name = 'AttachmentEncryptionUnavailableError';
  }
}

async function sealRecord(record: PendingAttachmentRecord): Promise<StoredPendingAttachment> {
  const key = await getAttachmentCryptoKey();
  if (!key) {
    // Refused rather than written in the clear (AUDIT-008), as notes are: a staged image is often
    // the only copy, and an unencrypted one would sit in the profile until it uploads. The caller
    // reports it and references nothing. A failed load is not cached, so a retry can succeed.
    throw new AttachmentEncryptionUnavailableError();
  }
  const plain = await blobToBytes(record.blob);
  const sealed = await sealAttachmentBytes(
    key,
    plain,
    attachmentAad(record.ownerId, record.attachmentId),
  );
  return {
    ...record,
    writeVersion: crypto.randomUUID(),
    // ArrayBuffer clones cleanly through IndexedDB (unlike some Blob polyfills in tests).
    blob: bytesToArrayBuffer(sealed),
    // sizeBytes stays the plaintext size callers already computed.
  };
}

async function maybeMigratePlaintext(stored: StoredPendingAttachment): Promise<void> {
  const bytes = await blobToBytes(stored.blob);
  if (looksSealed(bytes)) return;
  const key = await getAttachmentCryptoKey();
  if (!key) return;
  try {
    const sealed = await sealAttachmentBytes(
      key,
      bytes,
      attachmentAad(stored.ownerId, stored.attachmentId),
    );
    const next: StoredPendingAttachment = {
      ...stored,
      writeVersion: crypto.randomUUID(),
      blob: bytesToArrayBuffer(sealed),
    };
    await withStore(PENDING_ATTACHMENTS_STORE, 'readwrite', (store) => {
      const request = store.get([stored.ownerId, stored.noteId, stored.attachmentId]);
      request.onsuccess = () => {
        const current = request.result as StoredPendingAttachment | undefined;
        if (stored.writeVersion && current?.writeVersion === stored.writeVersion) store.put(next);
      };
      return request;
    });
  } catch {
    // Leave plaintext in place; dual-read still works.
  }
}

function toPublic(
  stored: StoredPendingAttachment,
  blob: Blob,
): PendingAttachmentRecord {
  return {
    ownerId: stored.ownerId,
    noteId: stored.noteId,
    attachmentId: stored.attachmentId,
    blob,
    mimeType: stored.mimeType,
    sizeBytes: stored.sizeBytes,
    createdAt: stored.createdAt,
  };
}

export async function putPendingAttachment(record: PendingAttachmentRecord): Promise<void> {
  const sealed = await sealRecord(record);
  await withStore(PENDING_ATTACHMENTS_STORE, 'readwrite', (store) => {
    store.put(sealed);
  });
}

export async function getPendingAttachment(
  ownerId: string,
  noteId: string,
  attachmentId: string,
): Promise<PendingAttachmentRecord | null> {
  const result = await withStore<StoredPendingAttachment | undefined>(
    PENDING_ATTACHMENTS_STORE,
    'readwrite',
    (store) => {
      const request = store.get([ownerId, noteId, attachmentId]);
      request.onsuccess = () => {
        const record = request.result as StoredPendingAttachment | undefined;
        if (record && !record.writeVersion) {
          record.writeVersion = crypto.randomUUID();
          store.put(record);
        }
      };
      return request;
    },
  );
  if (!result) return null;
  const opened = await openStoredBlob(result);
  if (!opened) return null;
  void maybeMigratePlaintext(result);
  return toPublic(result, opened);
}

export async function deletePendingAttachment(
  ownerId: string,
  noteId: string,
  attachmentId: string,
): Promise<void> {
  await deletePendingAttachmentForOwner(ownerId, attachmentId, noteId);
}

export async function deletePendingAttachmentForOwner(
  ownerId: string,
  attachmentId: string,
  noteId?: string,
): Promise<void> {
  const db = await getNotesDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readwrite');
    const store = tx.objectStore(PENDING_ATTACHMENTS_STORE);
    if (noteId) {
      store.delete([ownerId, noteId, attachmentId]);
    }
    store.delete([ownerId, '', attachmentId]);

    const index = store.index('ownerId');
    const request = index.openCursor(IDBKeyRange.only(ownerId));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        if (cursor.value.attachmentId === attachmentId) {
          cursor.delete();
        }
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('deletePendingAttachmentForOwner failed'));
    tx.onabort = () => reject(tx.error ?? new Error('deletePendingAttachmentForOwner aborted'));
  });
}

export async function findPendingAttachmentForOwner(
  ownerId: string,
  attachmentId: string,
): Promise<PendingAttachmentRecord | null> {
  const preIdRecord = await getPendingAttachment(ownerId, '', attachmentId);
  if (preIdRecord) return preIdRecord;

  const db = await getNotesDatabase();
  const stored = await new Promise<StoredPendingAttachment | null>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readonly');
    const store = tx.objectStore(PENDING_ATTACHMENTS_STORE);
    const index = store.index('ownerId');
    const request = index.openCursor(IDBKeyRange.only(ownerId));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(null);
        return;
      }
      if (cursor.value.attachmentId === attachmentId) {
        resolve(cursor.value);
        return;
      }
      cursor.continue();
    };
    request.onerror = () => reject(request.error ?? new Error('findPendingAttachmentForOwner failed'));
  });

  if (!stored) return null;
  return getPendingAttachment(stored.ownerId, stored.noteId, stored.attachmentId);
}

export async function findPendingAttachmentById(
  attachmentId: string,
): Promise<PendingAttachmentRecord | null> {
  const db = await getNotesDatabase();
  const stored = await new Promise<StoredPendingAttachment | null>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readonly');
    const store = tx.objectStore(PENDING_ATTACHMENTS_STORE);
    const index = store.index('attachmentId');
    const request = index.get(attachmentId);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error ?? new Error('findPendingAttachmentById failed'));
  });
  if (!stored) return null;
  return getPendingAttachment(stored.ownerId, stored.noteId, stored.attachmentId);
}

export async function listPendingAttachmentsForOwner(
  ownerId: string,
): Promise<PendingAttachmentRecord[]> {
  const db = await getNotesDatabase();
  const rows = await new Promise<StoredPendingAttachment[]>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readonly');
    const store = tx.objectStore(PENDING_ATTACHMENTS_STORE);
    const index = store.index('ownerId');
    const request = index.getAll(ownerId);
    request.onsuccess = () => resolve(request.result ?? []);
    request.onerror = () =>
      reject(request.error ?? new Error('listPendingAttachmentsForOwner failed'));
  });

  const out: PendingAttachmentRecord[] = [];
  for (const stored of rows) {
    const opened = await getPendingAttachment(stored.ownerId, stored.noteId, stored.attachmentId);
    if (opened) out.push(opened);
  }
  return out;
}

/**
 * How many images are staged for [ownerId], counted from the index without opening any of them.
 *
 * Counting rows rather than readable records matters: a staged image whose key cannot be loaded right
 * now is still the only copy of that image, so it must still count as something not to delete.
 */
export async function countPendingAttachmentsForOwner(ownerId: string): Promise<number> {
  const db = await getNotesDatabase();
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readonly');
    const request = tx.objectStore(PENDING_ATTACHMENTS_STORE).index('ownerId').count(ownerId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('countPendingAttachmentsForOwner failed'));
  });
}

let failNextPendingAttachmentsClear: Error | null = null;

/** Test-only: make the next {@link clearPendingAttachmentsForOwner} reject. */
export function failNextPendingAttachmentsClearForTests(error?: Error): void {
  failNextPendingAttachmentsClear = error ?? new Error('The staged image store is busy.');
}

export async function clearPendingAttachmentsForOwner(ownerId: string): Promise<void> {
  if (failNextPendingAttachmentsClear) {
    const failure = failNextPendingAttachmentsClear;
    failNextPendingAttachmentsClear = null;
    throw failure;
  }
  const db = await getNotesDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PENDING_ATTACHMENTS_STORE, 'readwrite');
    const store = tx.objectStore(PENDING_ATTACHMENTS_STORE);
    const index = store.index('ownerId');
    const request = index.openKeyCursor(IDBKeyRange.only(ownerId));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('clearPendingAttachmentsForOwner failed'));
    tx.onabort = () => reject(tx.error ?? new Error('clearPendingAttachmentsForOwner aborted'));
  });
}

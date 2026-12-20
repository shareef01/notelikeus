import { resolveAuthenticatedUserId, UpstreamServiceError, type WorkerEnv } from './auth';
import { ATTACHMENT_ALLOWED_METHODS, withAttachmentCors } from './cors';
import {
  accountDeletionAvailable,
  failureReason,
  finishAccountDeletion,
  REAUTHENTICATION_REQUIRED,
  reauthenticationRequired,
  recentSignInAt,
  requestAccountDeletion,
  sweepPendingAccountDeletions,
} from './accountDeletion';
import {
  claimOrphanedProvisionalAttachments,
  reportUnreferencedAttachmentObjects,
  rpc,
  serviceRoleHeaders,
  sweepOrphanedDeletedAttachments,
  sweepUnconfirmedAttachmentDeletes,
} from './sweep';
import {
  AttachmentTooLargeError,
  declaredContentLength,
  isAllowedAttachmentMimeType,
  MAX_ATTACHMENT_BYTES,
  normalizeMimeType,
  readBodyWithinLimit,
} from './limits';
import { buildAttachmentObjectKey, parseAttachmentPath } from './objectKey';
import { rateLimitByClient, rateLimitByUser } from './rateLimit';

export type { WorkerEnv };

const SUPPORTED_METHODS = new Set(['GET', 'PUT', 'DELETE']);
/**
 * SHA-256 of an attachment's bytes, lowercase hex: optional on upload, set on download when known.
 * Not exported: workerd treats every named export of the entry module as a handler and refuses to
 * start on any that is not a function or handler object (see the entry-module test).
 */
const CONTENT_HASH_HEADER = 'X-Content-SHA256';
const ACCOUNT_PATH = '/v1/account';

/**
 * Request pipeline, cheapest first.
 *
 * Route and method shape, then the request's own headers, are decided locally. Only then is the
 * bearer token exchanged with Supabase, and only then is the resource authorized. A malformed
 * request such as `PATCH /invalid-path` with a garbage bearer therefore costs no outbound call.
 *
 * Nothing that depends on which notes or attachments exist moves earlier: every status returned
 * before authentication is a property of the request itself, so this ordering cannot be used to
 * probe for another user's notes or attachments.
 */
export async function handleAttachmentRequest(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.pathname === ACCOUNT_PATH) {
      return await deleteAccount(request, env);
    }

    const parsed = parseAttachmentPath(url.pathname);
    if (!parsed) {
      return new Response('Not Found', { status: 404 });
    }

    if (!SUPPORTED_METHODS.has(request.method)) {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { Allow: ATTACHMENT_ALLOWED_METHODS },
      });
    }

    if (request.method === 'PUT') {
      const rejected = rejectUnacceptableUploadHeaders(request);
      if (rejected) return rejected;
    }

    // Throttle before the outbound auth call, so a flood cannot turn one anonymous request into
    // one Supabase Auth request. No-op unless the deployment binds a rate limiter.
    const throttledClient = await rateLimitByClient(request, env.ATTACHMENT_RATE_LIMITER);
    if (throttledClient) return throttledClient;

    const userId = await resolveAuthenticatedUserId(request, env);
    if (!userId) {
      return new Response('Unauthorized', { status: 401 });
    }

    const throttledUser = await rateLimitByUser(userId, env.ATTACHMENT_RATE_LIMITER);
    if (throttledUser) return throttledUser;

    const objectKey = buildAttachmentObjectKey(userId, parsed.noteId, parsed.attachmentId);

    switch (request.method) {
      case 'PUT':
        return await putAttachment(request, env, objectKey, parsed, userId);
      case 'GET':
        return await getAttachment(request, env, objectKey, parsed);
      default:
        return await deleteAttachment(request, env, objectKey, parsed, userId);
    }
  } catch (error) {
    if (error instanceof UpstreamServiceError) {
      return new Response(error.message, { status: error.status });
    }
    throw error;
  }
}

/**
 * Upload rejections that need nothing but the request's own headers.
 *
 * Returns null when the headers are acceptable. These say nothing about what exists on the
 * server, so running them before authentication leaks nothing.
 */
function rejectUnacceptableUploadHeaders(request: Request): Response | null {
  if (!isAllowedAttachmentMimeType(request.headers.get('Content-Type'))) {
    return new Response('Unsupported Media Type', { status: 415 });
  }
  const declared = declaredContentLength(request.headers.get('Content-Length'));
  if (declared != null && declared > MAX_ATTACHMENT_BYTES) {
    return new Response('Payload Too Large', { status: 413 });
  }
  return null;
}

interface AttachmentAuthz {
  allowed?: boolean;
  object_key?: string;
  attachment_id?: string;
  note_id?: string;
  max_bytes?: number;
  /** A live metadata row already exists for this owner/note/attachment. */
  already_live?: boolean;
  mime_type?: string;
  size_bytes?: number;
  /** Delete finalization: the object deletion is recorded against the metadata row. */
  confirmed?: boolean;
  /** Why a refusal was refused. `terminally_deleted` is authoritative — see putAttachment. */
  reason?: string;
  /** `request_account_deletion`'s answer. */
  status?: string;
  /** `claim_note_attachment_content`: the hash the attachment id is bound to. */
  content_sha256?: string;
}

/**
 * The database's authoritative "this attachment identity is retired" answer.
 *
 * It is deliberately a value rather than an error. Only an unambiguous answer lets this Worker
 * delete bytes it has already written: a timeout, a 5xx, and an unreachable database all look
 * alike, and one of them means a live attachment still needs those bytes.
 */
const TERMINALLY_DELETED = 'terminally_deleted';

const SCHEMA_OUT_OF_DATE = 'Upstream database schema out of date';

/**
 * The trusted finalization RPC is absent only on a database that predates its migration. When the
 * Worker has no service-role key, or is talking to such a database, it falls back to the legacy
 * user-token finalize; once the migration has revoked that path, a permission-denied answer is
 * reported as this configuration failure instead of as a refusal of the caller's request.
 */
const FINALIZE_KEY_REQUIRED =
  'Attachment finalization requires the Worker service-role key; configure SUPABASE_SERVICE_ROLE_KEY';

/** Whether a PostgREST error body says the caller lacks EXECUTE on the RPC (SQLSTATE 42501). */
function isPermissionDenied(raw: string): boolean {
  return raw.includes('42501') || /permission denied/i.test(raw);
}

/**
 * An attachment id is an immutable identity, and deleting it retires that identity for good.
 * Replacement content uses a new id, so this asks the client to do that rather than pretending
 * the upload succeeded.
 */
function terminallyDeleted(): Response {
  return new Response('Attachment deleted; use a new attachment id', { status: 409 });
}

/**
 * Calls an attachment RPC with the caller's own bearer token.
 *
 * Returns null when Supabase rejects the token, `{ allowed: false }` when the RPC refuses the
 * request, and throws {@link UpstreamServiceError} when the answer cannot be trusted at all —
 * unreachable, failing, missing, or malformed. Those three outcomes must stay distinct: treating
 * an unreadable answer as a refusal is how a Worker ends up acting on a decision nobody made.
 */
async function authorizeAttachment(
  request: Request,
  env: WorkerEnv,
  rpcName: string,
  body: Record<string, unknown>,
  options: { permissionDeniedIsConfigError?: boolean } = {},
): Promise<AttachmentAuthz | null> {
  const authorization = request.headers.get('Authorization') ?? '';
  let response: Response;
  try {
    response = await fetch(
      `${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${rpcName}`,
      {
        method: 'POST',
        headers: {
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: authorization,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    // Network failure, DNS failure, or the 10s timeout aborting the request.
    throw new UpstreamServiceError('Upstream database unreachable', 503);
  }

  let raw: string;
  try {
    raw = await response.text();
  } catch {
    // The status arrived but the body did not: a truncated or aborted response stream.
    throw new UpstreamServiceError('Upstream database unreachable', 503);
  }

  if (response.status === 401) return null;
  if (response.status >= 500) {
    throw new UpstreamServiceError('Upstream database error', 502);
  }
  // PostgREST answers 404/PGRST202 for an RPC it cannot find. That is a deployment that ran
  // ahead of its migrations, not a decision about this caller — reporting it as a refusal would
  // silently turn a schema mismatch into "you may not do that".
  if (response.status === 404 && raw.includes('PGRST202')) {
    throw new UpstreamServiceError(SCHEMA_OUT_OF_DATE, 503);
  }
  if (!response.ok) {
    if (options.permissionDeniedIsConfigError && isPermissionDenied(raw)) {
      throw new UpstreamServiceError(FINALIZE_KEY_REQUIRED, 503);
    }
    return { allowed: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UpstreamServiceError('Upstream database response malformed', 502);
  }
  // A JSON `null`, array, or scalar is not an authorization decision. Letting `null` through
  // here would be read as "token rejected" and answer 401 to a perfectly valid request.
  const authz = parseAttachmentAuthz(parsed);
  if (!authz) {
    throw new UpstreamServiceError('Upstream database response malformed', 502);
  }
  return authz;
}

type TrustedFinalize =
  | { status: 'ok'; authz: AttachmentAuthz }
  | { status: 'refused' }
  | { status: 'missing' }
  | { status: 'no-key' };

let trustedFinalizeFallbackReported = false;

/**
 * Finalizes an upload through the Worker-only RPC (`finalize_note_attachment_put_worker`).
 *
 * The Worker is the only party that knows the bytes it stored: it verified the bearer, derived the
 * owner and object key, read the body under the cap, and sends the real byte count and normalised
 * Content-Type. That RPC is granted to the service role only, so the authoritative size and type
 * cannot be supplied by a signed-in client calling PostgREST directly.
 *
 * A `missing` result means the database predates the RPC, and the caller falls back to the legacy
 * user-token finalize so the Worker can still be deployed before the migration. Once the migration
 * is applied, the legacy RPC is no longer executable by users and the fallback fails closed with a
 * clear configuration error.
 */
async function finalizeTrusted(
  env: WorkerEnv,
  userId: string,
  body: Record<string, unknown>,
): Promise<TrustedFinalize> {
  const headers = serviceRoleHeaders(env);
  if (!headers) return { status: 'no-key' };

  let response: Response;
  try {
    response = await fetch(
      `${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/finalize_note_attachment_put_worker`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_owner_id: userId, ...body }),
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    throw new UpstreamServiceError('Upstream database unreachable', 503);
  }

  let raw: string;
  try {
    raw = await response.text();
  } catch {
    throw new UpstreamServiceError('Upstream database unreachable', 503);
  }

  // PostgREST answers 404/PGRST202 for an RPC it cannot find: a database that predates the
  // migration, not a decision about this upload.
  if (response.status === 404) return { status: 'missing' };
  if (response.status === 401 || response.status === 403) {
    // The trusted call uses the Worker's own service credential, not the user's token. A rejection
    // here means the deployment is misconfigured (or the key is not the service role); never fall
    // back to the user-token path on a migrated database.
    throw new UpstreamServiceError(FINALIZE_KEY_REQUIRED, 503);
  }
  if (response.status >= 500) {
    throw new UpstreamServiceError('Upstream database error', 502);
  }
  if (!response.ok) {
    if (isPermissionDenied(raw)) {
      throw new UpstreamServiceError(FINALIZE_KEY_REQUIRED, 503);
    }
    return { status: 'refused' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UpstreamServiceError('Upstream database response malformed', 502);
  }
  const authz = parseAttachmentAuthz(parsed);
  if (!authz) {
    throw new UpstreamServiceError('Upstream database response malformed', 502);
  }
  return { status: 'ok', authz };
}

const AUTHZ_BOOLEAN_FIELDS = ['allowed', 'already_live', 'confirmed'] as const;
const AUTHZ_STRING_FIELDS = [
  'content_sha256',
  'object_key',
  'attachment_id',
  'note_id',
  'mime_type',
  'reason',
  'status',
] as const;
const AUTHZ_SIZE_FIELDS = ['max_bytes', 'size_bytes'] as const;

/**
 * Checks an RPC answer against the shape this Worker acts on, field by field.
 *
 * A cast would let `"allowed": "false"` (a truthy string) through as permission, or a string
 * `max_bytes` silently disable the size check. A field of the wrong type means the database and
 * this Worker disagree about the protocol, so the whole answer is refused rather than half-read.
 * JSON `null` is read as absent; unknown fields are ignored so the database can add fields first.
 * Returns null for anything that is not a well-formed decision.
 */
export function parseAttachmentAuthz(value: unknown): AttachmentAuthz | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const result: AttachmentAuthz = {};
  for (const field of AUTHZ_BOOLEAN_FIELDS) {
    const v = record[field];
    if (v == null) continue;
    if (typeof v !== 'boolean') return null;
    result[field] = v;
  }
  for (const field of AUTHZ_STRING_FIELDS) {
    const v = record[field];
    if (v == null) continue;
    if (typeof v !== 'string') return null;
    result[field] = v;
  }
  for (const field of AUTHZ_SIZE_FIELDS) {
    const v = record[field];
    if (v == null) continue;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return null;
    result[field] = v;
  }
  return result;
}

async function putAttachment(
  request: Request,
  env: WorkerEnv,
  objectKey: string,
  parsed: { noteId: string; attachmentId: string; deferred: boolean },
  userId: string,
): Promise<Response> {
  const mimeType = normalizeMimeType(request.headers.get('Content-Type'));
  const declared = declaredContentLength(request.headers.get('Content-Length'));

  // Phase 0: ownership preflight, before a single body byte is read. An authenticated caller who
  // does not own this note is refused here rather than after streaming 10 MB into Worker memory.
  // Advisory only — every authoritative check still happens below, against the real byte count.
  const precheck = await authorizeAttachment(request, env, 'precheck_note_attachment_put', {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
    p_mime_type: mimeType,
    p_declared_size_bytes: declared,
  });
  if (!precheck) return new Response('Unauthorized', { status: 401 });
  if (precheck.reason === TERMINALLY_DELETED) return terminallyDeleted();
  if (!precheck.allowed) return new Response('Forbidden', { status: 403 });
  // Security boundary: NEVER trust a returned object_key over the locally derived key!
  if (!precheck.object_key || precheck.object_key !== objectKey) {
    return new Response('Forbidden', { status: 403 });
  }

  let body: Uint8Array;
  try {
    body = await readBodyWithinLimit(request.body, MAX_ATTACHMENT_BYTES);
  } catch (error) {
    if (error instanceof AttachmentTooLargeError) {
      return new Response('Payload Too Large', { status: 413 });
    }
    throw error;
  }

  // Phase 1: authoritative authorization against the size that actually arrived. Client-declared
  // Content-Length never decides anything here.
  const preflight = await authorizeAttachment(request, env, 'authorize_note_attachment_put', {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
    p_mime_type: mimeType,
    p_size_bytes: body.byteLength,
  });
  if (!preflight) return new Response('Unauthorized', { status: 401 });
  // Still ahead of the R2 write, so there is nothing to compensate for yet.
  if (preflight.reason === TERMINALLY_DELETED) return terminallyDeleted();
  if (!preflight.allowed) return new Response('Forbidden', { status: 403 });

  // Security boundary: NEVER trust preflight object_key over locally derived key!
  if (!preflight.object_key || preflight.object_key !== objectKey) {
    return new Response('Forbidden', { status: 403 });
  }
  if (preflight.max_bytes != null && body.byteLength > preflight.max_bytes) {
    return new Response('Payload Too Large', { status: 413 });
  }

  // Content identity (AUD-06): bind this attachment id to the SHA-256 of these bytes before any of
  // them reach R2. A different upload of the same id is refused here, so the object can only ever
  // hold the claimed content and the row's size and type always describe the bytes stored.
  const contentSha256 = await sha256Hex(body);
  const declaredHash = request.headers.get(CONTENT_HASH_HEADER);
  if (declaredHash != null && declaredHash.trim().toLowerCase() !== contentSha256) {
    return new Response('Content hash mismatch', { status: 400 });
  }
  // For a committed attachment the stored object, not this request, decides what the id holds.
  // An object uploaded before content claims existed has no recorded hash: hash its bytes once, so
  // the claim binds the content actually stored rather than whatever a later retry sends.
  let committed: R2Object | null = null;
  let idHash = contentSha256;
  if (preflight.already_live) {
    committed = await env.ATTACHMENTS_BUCKET.head(objectKey);
    if (committed) {
      const storedHash = committed.customMetadata?.sha256 ?? (await storedObjectHash(env, objectKey));
      if (storedHash) idHash = storedHash;
      else committed = null; // vanished meanwhile: repair below like any missing object
    }
  }

  const claim = await claimContent(request, env, parsed, idHash);
  if (claim === 'unauthorized') return new Response('Unauthorized', { status: 401 });
  if (claim === 'terminal') return terminallyDeleted();
  if (claim === 'conflict') {
    if (committed) {
      // The database bound this id to other bytes than R2 holds. Never paper over that.
      console.error('[Worker] Attachment content claim disagrees with the stored object');
    }
    return contentConflict();
  }
  if (claim === 'refused') return new Response('Forbidden', { status: 403 });
  const hashEnforced = claim === 'claimed';

  // An attachment id is an immutable identity, and its object key is derived from it, so a
  // repeated PUT of a committed attachment is a retry of work that already succeeded — usually a
  // client that never saw the first response. Report the committed state instead of rewriting the
  // object: overwriting it put a live blob at risk from this request's own failure paths.
  // Different bytes under a committed id are refused (AUD-19), with or without claims in the
  // database: they were never stored, so "already uploaded" would be false.
  if (committed) {
    if (idHash !== contentSha256) return contentConflict();
    return Response.json({
      objectKey,
      sizeBytes: preflight.size_bytes ?? committed.size,
      mimeType: preflight.mime_type ?? mimeType,
      alreadyUploaded: true,
    });
  }
  // Otherwise either a fresh upload, or metadata says live but the object is gone: re-upload to
  // repair it; failures below leave the key alone unless the database retires this identity.

  // Preflight is a snapshot, not ownership of this key: a concurrent retry can commit the same
  // identity before this request fails. Only terminal deletion proves no live row can need it.
  const removeRetiredObject = async () => {
    try {
      await env.ATTACHMENTS_BUCKET.delete(objectKey);
    } catch {
      console.error('[Worker] R2 delete failed for terminally deleted identity');
    }
  };

  // Phase 2: write bytes to R2. A retry whose identical bytes are already there (a finalize that
  // failed or whose answer was lost) skips the write instead of rewriting the object.
  try {
    const existing = hashEnforced ? await env.ATTACHMENTS_BUCKET.head(objectKey) : null;
    if (existing?.customMetadata?.sha256 !== contentSha256) {
      await env.ATTACHMENTS_BUCKET.put(objectKey, body, {
        httpMetadata: { contentType: mimeType },
        customMetadata: { sha256: contentSha256 },
      });
    }
  } catch {
    // A throwing put may have landed, or another PUT may have committed this key meanwhile.
    // Keep the bytes for retry; unreferenced-object reporting measures abandoned uploads.
    return new Response('Storage write failed', { status: 502 });
  }

  // Phase 3: metadata finalization in database.
  //
  // A throw here (timeout, 5xx, lost response) is deliberately *not* compensated: it does not say
  // whether finalization committed, and if it did, deleting the object would leave a live attachment
  // whose bytes are gone (F-08). Bytes with no row are the recoverable side of that ambiguity: the
  // client's retry rewrites this same object key, and only an upload abandoned for good leaves them
  // orphaned. Only a terminally retired identity below can safely be compensated.
  //
  // The v2 route asks for the deferred protocol: the row is created provisional and becomes visible
  // only when the note that references it commits (see `apply_note_change`'s attachment-id argument).
  // The v1 payload is byte-identical to what every deployed client and Worker already send, so an
  // older client's upload keeps committing its row at upload time.
  const trustedBody = {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
    p_object_key: objectKey,
    p_mime_type: mimeType,
    p_size_bytes: body.byteLength,
    p_provisional: parsed.deferred,
    p_attachment_type: 'image',
  };
  const legacyBody = parsed.deferred
    ? trustedBody
    : {
        p_note_id: parsed.noteId,
        p_attachment_id: parsed.attachmentId,
        p_object_key: objectKey,
        p_mime_type: mimeType,
        p_size_bytes: body.byteLength,
        p_attachment_type: 'image',
      };

  let finalized: AttachmentAuthz | null;
  const trusted = await finalizeTrusted(env, userId, trustedBody);
  if (trusted.status === 'ok') {
    finalized = trusted.authz;
  } else if (trusted.status === 'refused') {
    finalized = { allowed: false };
  } else {
    if (trusted.status === 'missing' && !trustedFinalizeFallbackReported) {
      trustedFinalizeFallbackReported = true;
      console.warn(
        '[Worker] Trusted attachment finalization RPC unavailable; using the legacy user-token finalize',
      );
    }
    // The database predates the trusted RPC, or this deployment has no service-role key yet. On a
    // migrated database without the key the legacy call is denied (42501), which authorizeAttachment
    // maps to a clear retryable configuration error instead of a refusal.
    finalized = await authorizeAttachment(
      request,
      env,
      'finalize_note_attachment_put',
      legacyBody,
      { permissionDeniedIsConfigError: true },
    );
  }

  // A terminal identity cannot be revived by a retry, so no concurrent commit can need its bytes.
  if (finalized?.reason === TERMINALLY_DELETED) {
    await removeRetiredObject();
    return terminallyDeleted();
  }

  if (!finalized || !finalized.attachment_id || finalized.object_key !== objectKey) {
    return new Response('Forbidden', { status: 403 });
  }

  return Response.json({ objectKey, sizeBytes: body.byteLength, mimeType });
}

function contentConflict(): Response {
  return new Response('Attachment id already holds different content; use a new attachment id', {
    status: 409,
  });
}

/** SHA-256 of a stored object's bytes, or null when it no longer exists. */
async function storedObjectHash(env: WorkerEnv, objectKey: string): Promise<string | null> {
  const object = await env.ATTACHMENTS_BUCKET.get(objectKey);
  if (!object) return null;
  return sha256Hex(new Uint8Array(await object.arrayBuffer()));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether this isolate already warned that the database has no content claims yet. */
let claimUnsupportedReported = false;

/**
 * Claims the content hash for this attachment id (`claim_note_attachment_content`).
 *
 * A missing migration fails closed by default. Only an explicit legacy-mode override can return
 * `unsupported` and permit an upload without database arbitration.
 */
async function claimContent(
  request: Request,
  env: WorkerEnv,
  parsed: { noteId: string; attachmentId: string },
  contentSha256: string,
): Promise<'claimed' | 'conflict' | 'terminal' | 'refused' | 'unauthorized' | 'unsupported'> {
  let answer: AttachmentAuthz | null;
  try {
    answer = await authorizeAttachment(request, env, 'claim_note_attachment_content', {
      p_note_id: parsed.noteId,
      p_attachment_id: parsed.attachmentId,
      p_content_sha256: contentSha256,
    });
  } catch (error) {
    if (error instanceof UpstreamServiceError && error.message === SCHEMA_OUT_OF_DATE) {
      if (env.ALLOW_LEGACY_ATTACHMENT_UPLOADS !== 'true') throw error;
      if (!claimUnsupportedReported) {
        claimUnsupportedReported = true;
        console.warn('[Worker] Attachment content claims unavailable: database migration not applied');
      }
      return 'unsupported';
    }
    throw error;
  }
  if (!answer) return 'unauthorized';
  if (answer.allowed && answer.content_sha256 === contentSha256) return 'claimed';
  if (answer.reason === 'content_conflict') return 'conflict';
  if (answer.reason === TERMINALLY_DELETED) return 'terminal';
  return 'refused';
}

async function getAttachment(
  request: Request,
  env: WorkerEnv,
  objectKey: string,
  parsed: { noteId: string; attachmentId: string },
): Promise<Response> {
  const authz = await authorizeAttachment(request, env, 'authorize_note_attachment_get', {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
  });
  if (!authz) return new Response('Unauthorized', { status: 401 });
  if (!authz.allowed) return new Response('Not Found', { status: 404 });

  // Security boundary: NEVER trust returned object_key over locally derived key!
  if (!authz.object_key || authz.object_key !== objectKey) {
    return new Response('Forbidden', { status: 403 });
  }

  const object = await env.ATTACHMENTS_BUCKET.get(objectKey);
  if (!object) {
    return new Response('Not Found', { status: 404 });
  }
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  const storedHash = object.customMetadata?.sha256;
  if (storedHash) headers.set(CONTENT_HASH_HEADER, storedHash);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Disposition', 'attachment');
  headers.set('Cache-Control', 'private, no-store');
  return new Response(object.body, { headers });
}

/**
 * Deletes an attachment, claim first.
 *
 * The order is the correctness argument. Phase 1 commits the intent to delete: the row is marked
 * deleted and claimed, under a row lock, before a byte moves. Everything after it can fail, be
 * abandoned, or be retried, and the attachment is still deleted — the worst case is bytes left in
 * R2 that nothing references, which the cron sweep finishes. Deleting the object first, as this
 * used to, made the opposite failure possible: a live row pointing at an object that was gone,
 * with a 200 reported to the client either way.
 *
 * Every phase is idempotent, so a repeated DELETE is a no-op that returns the same answer.
 */
async function deleteAttachment(
  request: Request,
  env: WorkerEnv,
  objectKey: string,
  parsed: { noteId: string; attachmentId: string },
  userId: string,
): Promise<Response> {
  // Phase 1: authorize and durably record the deletion.
  const claim = await authorizeAttachment(request, env, 'begin_note_attachment_delete', {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
  });
  if (!claim) return new Response('Unauthorized', { status: 401 });
  if (!claim.allowed) return new Response('Not Found', { status: 404 });

  // Security boundary: NEVER trust returned object_key over locally derived key!
  if (!claim.object_key || claim.object_key !== objectKey) {
    return new Response('Forbidden', { status: 403 });
  }

  // Phase 2: idempotent R2 delete. A failure here leaves the attachment deleted and its bytes
  // orphaned, which the sweeper reclaims — so it is reported as retryable, not as data loss.
  try {
    await env.ATTACHMENTS_BUCKET.delete(objectKey);
  } catch {
    return new Response('Storage delete failed', { status: 502 });
  }

  // Phase 3: record that the object is gone. This is bookkeeping, not the deletion itself: the
  // metadata already says deleted and the bytes already are. A failure here is reported in the
  // body rather than as an error status, because telling the client the delete failed would be
  // the false answer — and the sweep picks the row up from its unconfirmed claim regardless.
  let confirmed = false;
  try {
    confirmed = await confirmObjectDeleted(request, env, userId, parsed);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown failure';
    console.error(`[Worker] Attachment delete left unconfirmed: ${message}`);
  }

  return Response.json({ deleted: true, objectKey, confirmed });
}

/**
 * Stamps the confirmation that releases this attachment's quota, now that this request deleted it.
 *
 * Through the service role: the stamp is what the quota trusts, and since 20261103000000 the user's own
 * token cannot write it, because the user could then write it without deleting anything (AUD-003). The
 * owner is the id this Worker verified, never one the request supplied. A deployment without the key
 * keeps the user-token call, which still records the claim and leaves the confirmation to the sweep.
 */
async function confirmObjectDeleted(
  request: Request,
  env: WorkerEnv,
  userId: string,
  parsed: { noteId: string; attachmentId: string },
): Promise<boolean> {
  if (serviceRoleHeaders(env)) {
    const result = await rpc<{ status?: string }>(env, 'confirm_attachment_object_deleted', {
      p_owner_id: userId,
      p_note_id: parsed.noteId,
      p_attachment_id: parsed.attachmentId,
    });
    return result?.status === 'applied';
  }
  const result = await authorizeAttachment(request, env, 'finalize_note_attachment_delete', {
    p_note_id: parsed.noteId,
    p_attachment_id: parsed.attachmentId,
  });
  // `confirmed` says the stamp landed on a row; `allowed` is the fallback for a database that
  // predates it and did the work without reporting it.
  return result?.confirmed ?? result?.allowed === true;
}

/**
 * Deletes the caller's account: `DELETE /v1/account`.
 *
 * Refuses before anything is destroyed if this deployment could not finish the job. Once the database
 * has accepted the request the answer is a success whatever happens next, 200 when the auth user is
 * already gone and 202 when the cron sweep will finish: the notes are gone and the user cannot do
 * anything further, so reporting a failure here would be the false answer.
 *
 * See `supabase/migrations/20261102010000_account_deletion.sql` for the protocol.
 */
async function deleteAccount(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== 'DELETE') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'DELETE, OPTIONS' } });
  }
  const throttledClient = await rateLimitByClient(request, env.ATTACHMENT_RATE_LIMITER);
  if (throttledClient) return throttledClient;

  const userId = await resolveAuthenticatedUserId(request, env);
  if (!userId) return new Response('Unauthorized', { status: 401 });

  const throttledUser = await rateLimitByUser(userId, env.ATTACHMENT_RATE_LIMITER);
  if (throttledUser) return throttledUser;

  if (!accountDeletionAvailable(env)) {
    console.error('[Worker] Account deletion needs SUPABASE_SERVICE_ROLE_KEY');
    return new Response('Account deletion is not available', { status: 503 });
  }

  // AUD-005: a live token is not enough to destroy the account; its session must have signed in
  // recently. The token was just accepted by Supabase Auth above, so its claims can be read here.
  const signedInAt = recentSignInAt(request.headers.get('Authorization'), userId);
  if (signedInAt === null) return reauthenticationRequired();

  // AUD-006: the user cannot start this from PostgREST any more, only the service role can, and the
  // database checks the sign-in time again.
  const requested = await requestAccountDeletion(env, userId, signedInAt);
  if (requested === REAUTHENTICATION_REQUIRED) return reauthenticationRequired();

  try {
    if (await finishAccountDeletion(env, userId)) {
      return Response.json({ status: 'deleted' });
    }
  } catch (error) {
    // Says which step failed, so a pending answer can be told apart from a wrong key in the log.
    console.error(`[Worker] Account deletion left for the sweep: ${failureReason(error)}`);
  }
  return Response.json({ status: 'pending' }, { status: 202 });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return withAttachmentCors(request, new Response(null, { status: 204 }), env.ALLOWED_ORIGINS);
    }
    return withAttachmentCors(
      request,
      await handleAttachmentRequest(request, env),
      env.ALLOWED_ORIGINS,
    );
  },
  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    // Independent passes: one reclaims blobs whose notes are long gone, one finishes deletes a
    // client abandoned, one claims provisional uploads nothing will ever commit (their bytes go
    // through the unconfirmed-delete pass on a later run), and one only reports objects no row
    // references. None may hide another's failure, so all always run and the first rejection is
    // rethrown for the runtime to log.
    ctx.waitUntil(
      (async () => {
        const results = await Promise.allSettled([
          sweepOrphanedDeletedAttachments(env),
          sweepUnconfirmedAttachmentDeletes(env),
          claimOrphanedProvisionalAttachments(env),
          reportUnreferencedAttachmentObjects(env),
          sweepPendingAccountDeletions(env),
        ]);
        const failed = results.find((result) => result.status === 'rejected');
        if (failed) throw (failed as PromiseRejectedResult).reason;
      })(),
    );
  },
};

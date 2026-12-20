import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { handleAttachmentRequest, parseAttachmentAuthz, type WorkerEnv } from './index';
import * as entryModule from './index';
import { MAX_ATTACHMENT_BYTES } from './limits';

// wrangler's `main` is this module. workerd starts only if every named export is a function or a
// handler object: a plain constant (a header name, say) stops the Worker from starting at all.
describe('entry module', () => {
  it('exports only functions besides the default handler', () => {
    const offending = Object.entries(entryModule)
      .filter(([name, value]) => name !== 'default' && typeof value !== 'function')
      .map(([name]) => name);
    expect(offending).toEqual([]);
  });
});

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Minimal in-memory stand-in for the R2 binding. Keys are opaque strings, as in R2. */
function fakeBucket() {
  const objects = new Map<
    string,
    { body: Uint8Array; contentType: string; customMetadata?: Record<string, string> }
  >();
  let puts = 0;
  return {
    objects,
    get puts() {
      return puts;
    },
    async put(
      key: string,
      body: ArrayBuffer | Uint8Array,
      options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
    ) {
      puts += 1;
      objects.set(key, {
        body: body instanceof Uint8Array ? body : new Uint8Array(body),
        contentType: options?.httpMetadata?.contentType ?? '',
        customMetadata: options?.customMetadata,
      });
    },
    async get(key: string) {
      const stored = objects.get(key);
      if (!stored) return null;
      return {
        body: stored.body,
        httpEtag: '"etag"',
        customMetadata: stored.customMetadata,
        async arrayBuffer() {
          return stored.body.slice().buffer;
        },
        writeHttpMetadata(headers: Headers) {
          headers.set('content-type', stored.contentType);
        },
      };
    },
    async head(key: string) {
      const stored = objects.get(key);
      if (!stored) return null;
      return {
        key,
        size: stored.body.byteLength,
        httpEtag: '"etag"',
        customMetadata: stored.customMetadata,
      };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

/**
 * Attachment metadata, as the database would hold it.
 *
 * The double models the real state machine rather than answering every call the same way: a row
 * exists or it does not, and a delete moves it through claimed and then confirmed. The protocol
 * tests below are about exactly those transitions, so a stateless double cannot express them.
 */
interface AttachmentRow {
  mimeType: string;
  sizeBytes: number;
  deleted: boolean;
  deleteClaimed: boolean;
  objectDeleted: boolean;
  /**
   * R19.2: whether this row's metadata is committed (visible to hydration) or provisional.
   *
   * The real column is `note_attachments.committed_at`; an upload that asks for the deferred protocol
   * creates the row without it, and only a successful note commit referencing the exact attachment id
   * sets it. Modelling it here is what lets the tests assert the protocol rather than the request
   * headers that asked for it.
   */
  committed: boolean;
}

/** Every RPC the Worker issued, with its payload, so the protocol is observable not assumed. */
const rpcCalls: Array<{ name: string; body: Record<string, unknown> }> = [];

const attachmentRows = new Map<string, AttachmentRow>();

/** `note_attachment_content_claims`: row key → the first hash claimed for it. */
const contentClaims = new Map<string, string>();

function rowKey(owner: string, noteId: string, attachmentId: string): string {
  return `${owner}/${noteId}/${attachmentId}`;
}

/** USER_A may use note `1` only; `fake` / `tombstoned` are rejected; USER_B is never allowed. */
function noteIsWritable(userId: string, noteId: string, attachmentId: string): boolean {
  return (
    userId === USER_A &&
    noteId === '1' &&
    attachmentId !== 'missing' &&
    !attachmentId.includes(' ')
  );
}

interface RpcCallLog {
  url: string;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

let rpcLog: RpcCallLog[] = [];
let authCalls = 0;

function rpcNames(): string[] {
  return rpcLog.map((call) => call.url.split('/rpc/')[1]!);
}

/** Bearer token is the user id. */
function mockSupabaseAuth(
  validTokens: Record<string, string>,
  customHandler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined | void,
) {
  rpcLog = [];
  authCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (customHandler) {
        const custom = await customHandler(url, init);
        if (custom) return custom;
      }
      const headers = init?.headers as Record<string, string> | undefined;
      const auth = headers?.Authorization ?? '';
      const token = auth.replace('Bearer ', '');
      const id = validTokens[token];
      if (url.includes('/auth/v1/user')) authCalls += 1;
      // The Worker's service-role calls carry no user token. Only the trusted finalization RPC is
      // handled here; other service-role RPCs (account deletion) are answered by a test's
      // customHandler.
      const serviceKey = env?.SUPABASE_SERVICE_ROLE_KEY;
      const isServiceCall =
        serviceKey != null &&
        (headers?.apikey === serviceKey || headers?.Authorization === `Bearer ${serviceKey}`);
      if (isServiceCall) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const noteId = (body.p_note_id as string) ?? '';
        const attachmentId = (body.p_attachment_id as string) ?? '';
        if (url.includes('/rest/v1/rpc/finalize_note_attachment_put_worker')) {
          const ownerId = String(body.p_owner_id ?? '');
          const key = rowKey(ownerId, noteId, attachmentId);
          const objectKey = `owners/${ownerId}/notes/${noteId}/${attachmentId}`;
          rpcLog.push({ url, body, headers: headers ? { ...headers } : undefined });
          rpcCalls.push({
            name: 'finalize_note_attachment_put_worker',
            body: body as Record<string, unknown>,
          });
          const row = attachmentRows.get(key);
          if (row != null && (row.deleteClaimed || row.objectDeleted)) {
            return Response.json({
              allowed: false,
              reason: 'terminally_deleted',
              object_key: objectKey,
            });
          }
          if (ownerId !== USER_A || noteId !== '1' || body.p_object_key !== objectKey) {
            return new Response(JSON.stringify({ code: '22023', message: 'not authorized' }), {
              status: 400,
            });
          }
          attachmentRows.set(key, {
            mimeType: (body.p_mime_type as string) ?? 'image/png',
            sizeBytes: (body.p_size_bytes as number) ?? 0,
            deleted: false,
            deleteClaimed: false,
            objectDeleted: false,
            committed: body.p_provisional !== true,
          });
          return Response.json({
            attachment_id: attachmentId,
            note_id: noteId,
            object_key: objectKey,
          });
        }
        return new Response('unexpected service-role rpc', { status: 404 });
      }
      if (!id) return new Response('unauthorized', { status: 401 });
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id }), { status: 200 });
      }

      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      rpcLog.push({ url, body, headers: headers ? { ...headers } : undefined });
      const noteId = (body.p_note_id as string) ?? '';
      const attachmentId = (body.p_attachment_id as string) ?? '';
      const key = rowKey(id, noteId, attachmentId);
      const objectKey = `owners/${id}/notes/${noteId}/${attachmentId}`;

      // Once a delete is claimed the identity is retired, and all three PUT RPCs say so.
      const terminal = (() => {
        const row = attachmentRows.get(key);
        return row != null && (row.deleteClaimed || row.objectDeleted);
      })();

      if (url.includes('/rest/v1/rpc/claim_note_attachment_content')) {
        if (terminal) {
          return Response.json({ allowed: false, reason: 'terminally_deleted' });
        }
        if (!noteIsWritable(id, noteId, attachmentId)) {
          return new Response(JSON.stringify({ message: 'note not found' }), { status: 400 });
        }
        const hash = String(body.p_content_sha256 ?? '');
        const claimed = contentClaims.get(key) ?? hash;
        contentClaims.set(key, claimed);
        return Response.json(
          claimed === hash
            ? { allowed: true, content_sha256: hash }
            : { allowed: false, reason: 'content_conflict', content_sha256: claimed },
        );
      }
      if (url.includes('/rest/v1/rpc/precheck_note_attachment_put')) {
        if (terminal) {
          return new Response(
            JSON.stringify({ allowed: false, reason: 'terminally_deleted' }),
            { status: 200 },
          );
        }
        const allowed = noteIsWritable(id, noteId, attachmentId);
        return new Response(
          JSON.stringify({
            allowed,
            object_key: allowed ? objectKey : undefined,
            max_bytes: 10 * 1024 * 1024,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_put')) {
        if (terminal) {
          return new Response(
            JSON.stringify({ allowed: false, reason: 'terminally_deleted' }),
            { status: 200 },
          );
        }
        const allowed = noteIsWritable(id, noteId, attachmentId);
        const row = attachmentRows.get(key);
        const live = row && !row.deleted ? row : undefined;
        return new Response(
          JSON.stringify({
            allowed,
            object_key: allowed ? objectKey : undefined,
            already_live: allowed ? live != null : undefined,
            mime_type: live?.mimeType,
            size_bytes: live?.sizeBytes,
            max_bytes: 10 * 1024 * 1024,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_get')) {
        const row = attachmentRows.get(key);
        const allowed = noteIsWritable(id, noteId, attachmentId) && row != null && !row.deleted;
        return new Response(
          JSON.stringify({ allowed, object_key: allowed ? objectKey : undefined }),
          { status: 200 },
        );
      }
      const rpcName = url.split('/rest/v1/rpc/')[1];
      if (rpcName) rpcCalls.push({ name: rpcName, body: body as Record<string, unknown> });
      if (url.includes('/rest/v1/rpc/finalize_note_attachment_put')) {
        if (terminal) {
          return new Response(
            JSON.stringify({ allowed: false, reason: 'terminally_deleted', object_key: objectKey }),
            { status: 200 },
          );
        }
        const expectedKey = objectKey;
        if (id !== USER_A || noteId !== '1' || (body.p_object_key as string) !== expectedKey) {
          return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 });
        }
        attachmentRows.set(key, {
          mimeType: (body.p_mime_type as string) ?? 'image/png',
          sizeBytes: (body.p_size_bytes as number) ?? 0,
          deleted: false,
          deleteClaimed: false,
          objectDeleted: false,
          committed: body.p_provisional !== true,
        });
        return new Response(
          JSON.stringify({ attachment_id: attachmentId, object_key: expectedKey, status: 'registered' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/begin_note_attachment_delete')) {
        const row = attachmentRows.get(key);
        // No row means nothing this caller owns: the same answer for "never existed" and
        // "already purged", so neither enumerates anything.
        if (!row) return new Response(JSON.stringify({ allowed: false }), { status: 200 });
        const alreadyClaimed = row.deleteClaimed;
        row.deleted = true;
        row.deleteClaimed = true;
        return new Response(
          JSON.stringify({
            allowed: true,
            object_key: objectKey,
            already_claimed: alreadyClaimed,
            object_deleted: row.objectDeleted,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_note_attachment_delete')) {
        const row = attachmentRows.get(key);
        if (row) {
          row.deleted = true;
          row.deleteClaimed = true;
          row.objectDeleted = true;
        }
        return new Response(
          JSON.stringify({ allowed: true, confirmed: row != null, object_key: objectKey }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    }),
  );
}

let bucket: ReturnType<typeof fakeBucket>;
let env: WorkerEnv;

function request(method: string, path: string, token?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return new Request(`https://worker.example${path}`, { ...init, method, headers });
}

async function upload(
  noteId: string,
  attachmentId: string,
  token: string,
  body: BodyInit = new Uint8Array([1, 2, 3]),
  bindings: WorkerEnv = env,
) {
  return handleAttachmentRequest(
    request('PUT', `/v1/attachments/${noteId}/${attachmentId}`, token, {
      body,
      headers: { 'Content-Type': 'image/png' },
    }),
    bindings,
  );
}

/** The deferred-protocol upload: the same request on the versioned route. */
async function deferredUpload(
  noteId: string,
  attachmentId: string,
  token: string,
  body: BodyInit = new Uint8Array([1, 2, 3]),
) {
  return handleAttachmentRequest(
    request('PUT', `/v2/attachments/${noteId}/${attachmentId}`, token, {
      body,
      headers: { 'Content-Type': 'image/png' },
    }),
    env,
  );
}

beforeEach(() => {
  bucket = fakeBucket();
  attachmentRows.clear();
  contentClaims.clear();
  rpcCalls.length = 0;
  env = {
    ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket,
    SUPABASE_URL: 'https://project.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  };
  mockSupabaseAuth({ [USER_A]: USER_A, [USER_B]: USER_B });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R19.2 upload commitment protocol', () => {
  it('WATT-1 the legacy route commits the row at upload, exactly as before', async () => {
    const response = await upload('1', 'att1', USER_A);

    expect(response.status).toBe(200);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))?.committed).toBe(true);
    const finalize = rpcCalls.find((call) => call.name === 'finalize_note_attachment_put');
    expect(finalize).toBeDefined();
    expect(Object.keys(finalize!.body)).not.toContain('p_provisional');
  });

  it('WATT-2 the deferred route creates a provisional row', async () => {
    const response = await deferredUpload('1', 'att1', USER_A);

    expect(response.status).toBe(200);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))?.committed).toBe(false);
    const finalize = rpcCalls.find((call) => call.name === 'finalize_note_attachment_put');
    expect(finalize?.body.p_provisional).toBe(true);
  });

  it('WATT-3 the deferred route forwards the same owner-scoped identity and key', async () => {
    await deferredUpload('1', 'att1', USER_A);

    const finalize = rpcCalls.find((call) => call.name === 'finalize_note_attachment_put');
    expect(finalize?.body.p_note_id).toBe('1');
    expect(finalize?.body.p_attachment_id).toBe('att1');
    expect(finalize?.body.p_object_key).toBe(`owners/${USER_A}/notes/1/att1`);
    expect(finalize?.body.p_mime_type).toBe('image/png');
    expect(finalize?.body.p_provisional).toBe(true);
  });

  it('WATT-4 a provisional finalize failure leaves the bytes for the retry', async () => {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('finalize_note_attachment_put')) {
        return new Response('boom', { status: 500 });
      }
      return originalFetch(input as RequestInfo, init as RequestInit);
    });

    const response = await deferredUpload('1', 'att1', USER_A);

    expect(response.status).toBeGreaterThanOrEqual(500);
    // A 500 does not say whether the row committed (F-08), so the bytes are not destroyed.
    expect(bucket.objects.size).toBe(1);
    expect(attachmentRows.size).toBe(0);
  });

  it('WATT-5 the deferred route rejects an unauthenticated request with no side effects', async () => {
    // A well-formed upload with no bearer: the refusal must come from authentication, and it must leave
    // no object, no row and no RPC behind.
    const response = await handleAttachmentRequest(
      request('PUT', '/v2/attachments/1/att1', undefined, {
        body: new Uint8Array([1, 2, 3]),
        headers: { 'Content-Type': 'image/png' },
      }),
      env,
    );

    expect(response.status).toBe(401);
    expect(bucket.objects.size).toBe(0);
    expect(rpcCalls.length).toBe(0);
    expect(attachmentRows.size).toBe(0);
  });

  it('WATT-6 the deferred route refuses a note this account does not own', async () => {
    const response = await deferredUpload('1', 'att1', USER_B);

    expect(response.status).toBe(403);
    expect(bucket.objects.size).toBe(0);
    expect(rpcCalls.filter((call) => call.name === 'finalize_note_attachment_put').length).toBe(0);
    expect(attachmentRows.size).toBe(0);
  });

  it('WATT-7 an unknown protocol version fails before any side effect', async () => {
    // The pre-R19.1 Worker parsed exactly one route shape. This is that parser, verbatim.
    const legacyParser = (pathname: string) =>
      pathname.match(/^\/v1\/attachments\/([^/]+)\/([^/]+)$/);
    expect(legacyParser('/v2/attachments/1/att1')).toBeNull();

    // ...and a route no version recognises is refused before the body is read, an object is written,
    // or the database is called -- which is the property a new client deployed ahead of a Worker needs.
    const response = await handleAttachmentRequest(
      request('PUT', '/v3/attachments/1/att1', USER_A, { body: new Uint8Array([1, 2, 3]) }),
      env,
    );

    expect(response.status).toBe(404);
    expect(bucket.objects.size).toBe(0);
    expect(rpcCalls.length).toBe(0);
    expect(attachmentRows.size).toBe(0);
  });
});

describe('attachment worker authentication', () => {
  it('rejects a request with no Authorization header', async () => {
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a'), env);
    expect(response.status).toBe(401);
  });

  it('rejects a malformed Authorization header', async () => {
    const req = new Request('https://worker.example/v1/attachments/1/a', {
      headers: { Authorization: 'Basic hunter2' },
    });
    expect((await handleAttachmentRequest(req, env)).status).toBe(401);
  });

  it('rejects a token Supabase does not recognise', async () => {
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', 'expired'), env);
    expect(response.status).toBe(401);
  });

  it('rejects an unknown method with 405 and Allow header', async () => {
    const response = await handleAttachmentRequest(request('PATCH', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, PUT, DELETE, OPTIONS');
  });

  it('maps Supabase auth 401 to Worker 401', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/auth/v1/user')) {
        return new Response('unauthorized', { status: 401 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(401);
  });

  it('maps Supabase auth 500 to Worker 502 Bad Gateway', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/auth/v1/user')) {
        return new Response('internal error', { status: 500 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(502);
  });

  it('maps Supabase auth network failure to Worker 503 Service Unavailable', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/auth/v1/user')) {
        throw new Error('network down');
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(503);
  });

  it('maps Supabase RPC 500 to Worker 502', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_')) {
        return new Response('database error', { status: 500 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(502);
  });

  it('maps Supabase RPC network failure to Worker 503', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_')) {
        throw new Error('rpc unreachable');
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/a', USER_A), env);
    expect(response.status).toBe(503);
  });

  it('maps a missing RPC (schema behind the Worker) to 503, not a refusal', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/')) {
        return new Response(
          JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }),
          { status: 404 },
        );
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(response.status).toBe(503);
  });

  it('treats a malformed RPC body as an upstream failure, not an answer', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/')) {
        return new Response('<html>gateway</html>', { status: 200 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(response.status).toBe(502);
  });

  it.each([
    ['a string "false" as allowed', { allowed: 'false', object_key: 'x' }],
    ['a numeric allowed', { allowed: 1 }],
    ['a numeric object_key', { allowed: true, object_key: 42 }],
    ['a string max_bytes', { allowed: true, max_bytes: '10485760' }],
    ['a negative size_bytes', { allowed: true, size_bytes: -1 }],
  ])('refuses an RPC answer with %s as malformed, not as a decision', async (_label, body) => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/')) {
        return new Response(JSON.stringify(body), { status: 200 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(response.status).toBe(502);
  });

  it('does not read a JSON null RPC body as a rejected token', async () => {
    // `null` is a valid JSON document and used to fall through the `!authz` check as a 401,
    // which blamed the caller's token for an upstream fault.
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/')) {
        return new Response('null', { status: 200 });
      }
    });
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(response.status).toBe(502);
  });
});

/**
 * Cheap local validation runs before anything is spent upstream.
 *
 * Everything decided here is a property of the request alone — the route shape, the method, the
 * upload headers — so refusing early cannot tell an anonymous caller anything about which notes
 * or attachments exist.
 */
describe('attachment worker request ordering', () => {
  it('rejects an unroutable path without authenticating', async () => {
    const response = await handleAttachmentRequest(
      request('PATCH', '/invalid-path', 'garbage'),
      env,
    );
    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects an unsupported method without authenticating', async () => {
    const response = await handleAttachmentRequest(
      request('PATCH', '/v1/attachments/1/att1', 'garbage'),
      env,
    );
    expect(response.status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects an unsupported upload media type without authenticating', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/att1', 'garbage', {
        body: new Uint8Array([1]),
        headers: { 'Content-Type': 'text/html' },
      }),
      env,
    );
    expect(response.status).toBe(415);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a declared oversize upload without authenticating', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/att1', 'garbage', {
        body: new Uint8Array([1]),
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(MAX_ATTACHMENT_BYTES + 1),
        },
      }),
      env,
    );
    expect(response.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('still authenticates before touching any resource on a routable request', async () => {
    const response = await handleAttachmentRequest(
      request('GET', '/v1/attachments/1/att1', 'garbage'),
      env,
    );
    expect(response.status).toBe(401);
    expect(authCalls).toBe(1);
    expect(rpcLog).toHaveLength(0);
  });
});

describe('attachment worker owner isolation', () => {
  it('stores under the authenticated user, not anything the client sends', async () => {
    const response = await upload('1', 'att1', USER_A);
    expect(response.status).toBe(200);
    expect([...bucket.objects.keys()]).toEqual([`owners/${USER_A}/notes/1/att1`]);
  });

  it('does not let B read A object at the same note/attachment path', async () => {
    await upload('1', 'att1', USER_A);
    const response = await handleAttachmentRequest(
      request('GET', '/v1/attachments/1/att1', USER_B),
      env,
    );
    expect(response.status).toBe(404);
    expect(bucket.objects.has(`owners/${USER_A}/notes/1/att1`)).toBe(true);
  });

  it('does not let B delete A object', async () => {
    await upload('1', 'att1', USER_A);
    const response = await handleAttachmentRequest(
      request('DELETE', '/v1/attachments/1/att1', USER_B),
      env,
    );
    expect(response.status).toBe(404);
    // B is not authorized for A's note; generic 404 does not leak A's object. A's object survives.
    expect(bucket.objects.has(`owners/${USER_A}/notes/1/att1`)).toBe(true);
  });

  it('does not let B overwrite A object', async () => {
    await upload('1', 'att1', USER_A);
    await upload('1', 'att1', USER_B, new Uint8Array([9, 9, 9, 9]));
    expect(bucket.objects.get(`owners/${USER_A}/notes/1/att1`)?.body).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it('rejects path segments that try to escape the owner prefix', async () => {
    for (const path of [
      '/v1/attachments/%2e%2e%2f%2e%2e/att1',
      '/v1/attachments/1%2fother/att1',
      '/v1/attachments//att1',
      '/v1/attachments/1/att1/extra',
      `/v1/attachments/${'x'.repeat(129)}/att1`,
    ]) {
      const response = await handleAttachmentRequest(request('GET', path, USER_A), env);
      expect(response.status, path).toBe(404);
    }
  });
});

describe('attachment worker upload limits', () => {
  it('rejects a body larger than the cap even when Content-Length lies', async () => {
    const oversized = new Uint8Array(MAX_ATTACHMENT_BYTES + 1024);
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/big', USER_A, {
        body: oversized,
        headers: { 'Content-Type': 'image/png', 'Content-Length': '10' },
      }),
      env,
    );
    expect(response.status).toBe(413);
    expect(bucket.objects.size).toBe(0);
  });

  it('rejects a declared oversize before reading the body', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/big', USER_A, {
        body: new Uint8Array([1]),
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(MAX_ATTACHMENT_BYTES + 1),
        },
      }),
      env,
    );
    expect(response.status).toBe(413);
  });

  it('accepts a body at exactly the cap', async () => {
    const response = await upload('1', 'atlimit', USER_A, new Uint8Array(MAX_ATTACHMENT_BYTES));
    expect(response.status).toBe(200);
  });

  it('rejects non-image content types', async () => {
    for (const contentType of ['text/html', 'image/svg+xml', 'application/octet-stream']) {
      const response = await handleAttachmentRequest(
        request('PUT', '/v1/attachments/1/x', USER_A, {
          body: new Uint8Array([1]),
          headers: { 'Content-Type': contentType },
        }),
        env,
      );
      expect(response.status, contentType).toBe(415);
    }
    expect(bucket.objects.size).toBe(0);
  });

  it('accepts every MIME type the backup format can produce', async () => {
    // The backup allowlist and this one must agree, or an imported image is dropped at upload.
    for (const contentType of ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']) {
      const response = await handleAttachmentRequest(
        request('PUT', `/v1/attachments/1/${contentType.replace(/\W/g, '')}`, USER_A, {
          body: new Uint8Array([1]),
          headers: { 'Content-Type': contentType },
        }),
        env,
      );
      expect(response.status, contentType).toBe(200);
    }
  });

  it('rejects an upload with no content type at all', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/x', USER_A, { body: new Uint8Array([1]) }),
      env,
    );
    expect(response.status).toBe(415);
  });

  it('rejects a PUT for a note the backend does not authorize', async () => {
    const response = await upload('fake', 'x', USER_A);
    expect(response.status).toBe(403);
    expect(bucket.objects.size).toBe(0);
  });

  it('rejects a PUT for a tombstoned note', async () => {
    const response = await upload('tombstoned', 'x', USER_A);
    expect(response.status).toBe(403);
  });

  it('rejects USER_B uploading into USER_A note 1', async () => {
    const response = await upload('1', 'att1', USER_B);
    expect(response.status).toBe(403);
  });

  it('GET without authorized metadata is a generic 404', async () => {
    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/missing', USER_A), env);
    expect(response.status).toBe(404);
  });

  it('serves stored bytes with sniffing disabled', async () => {
    await upload('1', 'att1', USER_A, new Uint8Array([1]));
    const response = await handleAttachmentRequest(
      request('GET', '/v1/attachments/1/att1', USER_A),
      env,
    );
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Disposition')).toBe('attachment');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('rejects malformed percent-encoded routes with 404 without crashing', async () => {
    for (const badPath of [
      '/v1/attachments/%/att',
      '/v1/attachments/%ZZ/att',
      '/v1/attachments/%E0%A4%A/att',
      '/v1/attachments/note/%C3%28',
    ]) {
      const response = await handleAttachmentRequest(request('GET', badPath, USER_A), env);
      expect(response.status).toBe(404);
    }
  });

  it('never trusts an RPC object_key over the locally derived key on PUT', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_put')) {
        return new Response(
          JSON.stringify({
            allowed: true,
            object_key: `owners/${USER_B}/notes/1/att1`, // Malicious cross-owner key!
            max_bytes: 10 * 1024 * 1024,
          }),
          { status: 200 },
        );
      }
    });

    const response = await upload('1', 'att1', USER_A);
    expect(response.status).toBe(403);
    expect(bucket.objects.size).toBe(0);
  });

  it('never trusts an RPC object_key over the locally derived key on the PUT precheck', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/precheck_note_attachment_put')) {
        return new Response(
          JSON.stringify({
            allowed: true,
            object_key: `owners/${USER_B}/notes/1/att1`, // Malicious cross-owner key!
            max_bytes: 10 * 1024 * 1024,
          }),
          { status: 200 },
        );
      }
    });

    const response = await upload('1', 'att1', USER_A);
    expect(response.status).toBe(403);
    expect(bucket.objects.size).toBe(0);
  });

  it('never trusts an RPC object_key over the locally derived key on GET', async () => {
    bucket.objects.set(`owners/${USER_B}/notes/1/att1`, {
      body: new Uint8Array([9, 9, 9]),
      contentType: 'image/png',
    });

    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/authorize_note_attachment_get')) {
        return new Response(
          JSON.stringify({
            allowed: true,
            object_key: `owners/${USER_B}/notes/1/att1`, // Malicious mismatch!
          }),
          { status: 200 },
        );
      }
    });

    const response = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(response.status).toBe(403);
  });

  it('three-phase PUT prechecks, authorizes against real bytes, writes, then finalizes', async () => {
    const response = await upload('1', 'att1', USER_A);
    expect(response.status).toBe(200);
    expect(rpcNames()).toEqual([
      'precheck_note_attachment_put',
      'authorize_note_attachment_put',
      'claim_note_attachment_content',
      'finalize_note_attachment_put',
    ]);
  });

  it('reports an R2 write failure as retryable and leaves nothing behind', async () => {
    bucket.put = async () => {
      throw new Error('R2 write error');
    };

    const response = await upload('1', 'att1', USER_A);

    expect(response.status).toBe(502);
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
    expect(bucket.objects.size).toBe(0);
  });

  it('keeps bytes for retry when finalization refuses without retiring the identity', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/finalize_note_attachment_put')) {
        return new Response(JSON.stringify({ error: 'quota exceeded' }), { status: 403 });
      }
    });

    const response = await upload('1', 'att1', USER_A);
    expect(response.status).toBe(403);
    // A concurrent retry may have committed this same key after our preflight.
    expect(bucket.objects.has(`owners/${USER_A}/notes/1/att1`)).toBe(true);
  });

  it.each(['v1', 'v2'])('a failed concurrent %s PUT cannot delete a successful retry', async (version) => {
    const put = bucket.put.bind(bucket);
    let entered!: () => void;
    let failFirst!: (error: Error) => void;
    const firstEntered = new Promise<void>((resolve) => { entered = resolve; });
    let writes = 0;
    bucket.put = async (...args) => {
      if (++writes === 1) {
        entered();
        await new Promise<void>((_resolve, reject) => { failFirst = reject; });
      } else await put(...args);
    };
    const send = () => handleAttachmentRequest(request('PUT', `/${version}/attachments/1/att1`, USER_A, {
      body: new Uint8Array([1, 2, 3]), headers: { 'Content-Type': 'image/png' },
    }), env);
    const first = send();
    await firstEntered;
    expect((await send()).status).toBe(200);
    failFirst(new Error('late storage failure'));
    expect((await first).status).toBe(502);
    expect(attachmentRows.has(rowKey(USER_A, '1', 'att1'))).toBe(true);
    expect((await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env)).status).toBe(200);
  });

  it('a rejected finalization cannot delete bytes another retry finalized meanwhile', async () => {
    let entered!: () => void;
    let refuse!: (response: Response) => void;
    const finalizing = new Promise<void>((resolve) => { entered = resolve; });
    let calls = 0;
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/finalize_note_attachment_put') && ++calls === 1) {
        entered();
        return new Promise<Response>((resolve) => { refuse = resolve; });
      }
    });
    const first = deferredUpload('1', 'att1', USER_A);
    await finalizing;
    expect((await deferredUpload('1', 'att1', USER_A)).status).toBe(200);
    refuse(new Response('refused', { status: 403 }));
    expect((await first).status).toBe(403);
    expect(attachmentRows.has(rowKey(USER_A, '1', 'att1'))).toBe(true);
    expect((await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env)).status).toBe(200);
  });
});

/**
 * An upload body is only read once the caller is known to own the note.
 *
 * Before, the Worker buffered up to 10 MB into memory and only then asked whether the caller was
 * allowed to upload it at all, so any authenticated account could make the Worker do that work
 * for someone else's note.
 */
describe('PUT authorization before the body is consumed', () => {
  /** A body that reports how many chunks were actually pulled from it. */
  function countingBody(chunks: number) {
    const state = { pulled: 0 };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.pulled >= chunks) {
          controller.close();
          return;
        }
        state.pulled += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    return { stream, state };
  }

  function streamingUpload(path: string, token: string, body: ReadableStream<Uint8Array>) {
    return handleAttachmentRequest(
      new Request(`https://worker.example${path}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
        body,
        // Node requires this for a streaming request body.
        duplex: 'half',
      } as RequestInit & { duplex: 'half' }),
      env,
    );
  }

  it('does not read the body of an upload for a note the caller does not own', async () => {
    const { stream, state } = countingBody(4096);
    const response = await streamingUpload('/v1/attachments/1/att1', USER_B, stream);

    expect(response.status).toBe(403);
    // Constructing the Request may prime the stream with a single chunk before the Worker ever
    // sees it. What matters is that the Worker never drains the rest: 4096 chunks were offered.
    expect(state.pulled).toBeLessThanOrEqual(1);
    expect(rpcNames()).toEqual(['precheck_note_attachment_put']);
  });

  it('reads the body once the caller does own the note', async () => {
    const { stream, state } = countingBody(2);
    const response = await streamingUpload('/v1/attachments/1/att-stream', USER_A, stream);

    expect(response.status).toBe(200);
    expect(state.pulled).toBe(2);
  });
});

/**
 * Retrying a PUT of an attachment that is already committed.
 *
 * The object key is derived from the attachment id, so a repeat PUT lands on the live object.
 * Compensation for this request's own failure must never reach bytes that a surviving metadata
 * row still points at, or a retry could permanently break an attachment that was fine.
 */
describe('PUT retry against a committed attachment', () => {
  const key = `owners/${USER_A}/notes/1/att1`;

  async function commitAttachment(body = 'original-bytes'): Promise<void> {
    const response = await upload('1', 'att1', USER_A, body);
    expect(response.status).toBe(200);
    expect(bucket.objects.has(key)).toBe(true);
  }

  it('treats a repeated PUT of a committed attachment as already uploaded', async () => {
    await commitAttachment();
    const originalBytes = bucket.objects.get(key)!.body;
    const writes = bucket.puts;

    const response = await upload('1', 'att1', USER_A, 'original-bytes');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ objectKey: key, alreadyUploaded: true });
    // The committed object is left exactly as it was; an id is one immutable image.
    expect(bucket.objects.get(key)!.body).toEqual(originalBytes);
    expect(bucket.puts).toBe(writes);
  });

  it('refuses different bytes under a committed id instead of reporting them uploaded (AUD-06)', async () => {
    await commitAttachment();
    const originalBytes = bucket.objects.get(key)!.body;

    const response = await upload('1', 'att1', USER_A, 'different-bytes');

    // This used to answer 200 alreadyUploaded: the client believed bytes were stored that never were.
    expect(response.status).toBe(409);
    expect(bucket.objects.get(key)!.body).toEqual(originalBytes);
  });

  it('does not re-finalize metadata for an already committed attachment', async () => {
    await commitAttachment();
    const before = rpcNames().filter((name) => name === 'finalize_note_attachment_put').length;

    await upload('1', 'att1', USER_A, 'again');

    const after = rpcNames().filter((name) => name === 'finalize_note_attachment_put').length;
    expect(after).toBe(before);
  });

  it('keeps the committed blob when a repeat PUT hits a database outage', async () => {
    await commitAttachment();
    const originalBytes = bucket.objects.get(key)!.body;

    // Metadata row exists but the object vanished, so the retry genuinely re-uploads — and then
    // finalization fails. The regression: compensation deleted the object the live row needs.
    bucket.objects.delete(key);
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_put')) {
        return new Response('gateway timeout', { status: 504 });
      }
      return undefined;
    });
    attachmentRows.set(rowKey(USER_A, '1', 'att1'), {
      mimeType: 'image/png',
      sizeBytes: originalBytes.byteLength,
      deleted: false,
      deleteClaimed: false,
      objectDeleted: false,
      committed: true,
    });

    const response = await upload('1', 'att1', USER_A, 'original-bytes');

    expect(response.status).toBe(502);
    // Bytes uploaded for a still-live attachment are not this request's to destroy.
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('keeps a fresh upload\'s bytes when finalization fails ambiguously', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_put')) {
        return new Response('gateway timeout', { status: 504 });
      }
      return undefined;
    });

    const response = await upload('1', 'att-fresh', USER_A, 'maybe-committed');

    expect(response.status).toBe(502);
    // F-08: a 504 cannot say whether the row committed. If it did, deleting these bytes would leave
    // a live attachment with nothing behind it, so they stay; the client's retry overwrites them.
    expect(bucket.objects.has(`owners/${USER_A}/notes/1/att-fresh`)).toBe(true);
  });

  it('keeps the bytes when finalization committed but its answer was lost', async () => {
    const freshKey = `owners/${USER_A}/notes/1/att-lost`;
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_put')) {
        // The database committed the row; only the response never made it back.
        attachmentRows.set(rowKey(USER_A, '1', 'att-lost'), {
          mimeType: 'image/png',
          sizeBytes: 'lost-reply'.length,
          deleted: false,
          deleteClaimed: false,
          objectDeleted: false,
          committed: true,
        });
        throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
      }
      return undefined;
    });

    const response = await upload('1', 'att-lost', USER_A, 'lost-reply');

    expect(response.status).toBe(503);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att-lost'))?.deleted).toBe(false);
    expect(bucket.objects.has(freshKey)).toBe(true);

    // Every other device now sees a committed attachment, and it must still be downloadable.
    mockSupabaseAuth({ [USER_A]: USER_A });
    const download = await handleAttachmentRequest(
      request('GET', '/v1/attachments/1/att-lost', USER_A),
      env,
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('lost-reply');
  });

  it('repairs a live attachment whose object is missing', async () => {
    await commitAttachment();
    bucket.objects.delete(key);

    const response = await upload('1', 'att1', USER_A, 'original-bytes');

    expect(response.status).toBe(200);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('does not let another owner reach a committed attachment by retrying its PUT', async () => {
    await commitAttachment();
    const originalBytes = bucket.objects.get(key)!.body;

    const response = await upload('1', 'att1', USER_B, 'intruder');

    expect(response.status).toBe(403);
    expect(bucket.objects.get(key)!.body).toEqual(originalBytes);
  });
});

/**
 * DELETE is claimed before a byte moves.
 *
 * The old order deleted the R2 object first and then asked the database to mark the metadata
 * deleted, without checking the answer — so a refused, failing, or timed-out finalization still
 * produced 200 {"deleted":true} over a live row whose object was gone. Recording the deletion
 * first turns every remaining failure into an orphaned object, which is recoverable, and lets a
 * retry converge from any point.
 */
describe('attachment DELETE protocol', () => {
  const key = `owners/${USER_A}/notes/1/att1`;

  async function commit(): Promise<void> {
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
    rpcLog = [];
  }

  function deleteAtt(token = USER_A, path = '/v1/attachments/1/att1') {
    return handleAttachmentRequest(request('DELETE', path, token), env);
  }

  it('claims the deletion before the object is touched', async () => {
    await commit();
    const deleteOrder: string[] = [];
    const realDelete = bucket.delete.bind(bucket);
    bucket.delete = async (k: string) => {
      deleteOrder.push('r2');
      return realDelete(k);
    };
    const response = await deleteAtt();

    expect(response.status).toBe(200);
    expect(rpcNames()).toEqual(['begin_note_attachment_delete', 'finalize_note_attachment_delete']);
    expect(deleteOrder).toEqual(['r2']);
    expect(await response.json()).toMatchObject({ deleted: true, confirmed: true });
    expect(bucket.objects.has(key)).toBe(false);
  });

  it('does not touch the object when authorization fails', async () => {
    await commit();
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('begin_note_attachment_delete')) {
        return new Response(JSON.stringify({ allowed: false }), { status: 200 });
      }
    });

    const response = await deleteAtt();
    expect(response.status).toBe(404);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('does not touch the object when the claim rejects the token', async () => {
    await commit();
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('begin_note_attachment_delete')) {
        return new Response('unauthorized', { status: 401 });
      }
    });

    const response = await deleteAtt();
    expect(response.status).toBe(401);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('does not touch the object when the claim upstream is unreachable', async () => {
    await commit();
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('begin_note_attachment_delete')) throw new Error('rpc unreachable');
    });

    const response = await deleteAtt();
    expect(response.status).toBe(503);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('never trusts an RPC object_key over the locally derived key on DELETE', async () => {
    bucket.objects.set(`owners/${USER_B}/notes/1/att1`, {
      body: new Uint8Array([9, 9, 9]),
      contentType: 'image/png',
    });

    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('/rest/v1/rpc/begin_note_attachment_delete')) {
        return new Response(
          JSON.stringify({
            allowed: true,
            object_key: `owners/${USER_B}/notes/1/att1`, // Malicious mismatch!
          }),
          { status: 200 },
        );
      }
    });

    const response = await deleteAtt();
    expect(response.status).toBe(403);
    // USER_B's object MUST NOT have been deleted
    expect(bucket.objects.has(`owners/${USER_B}/notes/1/att1`)).toBe(true);
  });

  it('reports an R2 delete failure as retryable, with the claim already recorded', async () => {
    await commit();
    bucket.delete = async () => {
      throw new Error('R2 delete error');
    };

    const response = await deleteAtt();

    expect(response.status).toBe(502);
    expect(rpcNames()).toEqual(['begin_note_attachment_delete']);
    // The claim survives, so the object is no longer referenced by live metadata and the sweep
    // can finish it even if this client never comes back.
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({
      deleted: true,
      deleteClaimed: true,
      objectDeleted: false,
      committed: true,
    });
  });

  it('reports an R2 delete timeout the same way, without confirming the deletion', async () => {
    await commit();
    bucket.delete = async () => {
      throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    };

    const response = await deleteAtt();

    expect(response.status).toBe(502);
    expect(rpcNames()).not.toContain('finalize_note_attachment_delete');
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))?.objectDeleted).toBe(false);
  });

  // Every one of these happens after the deletion has been recorded and the bytes are gone, so
  // the attachment really is deleted. Reporting failure would be the false answer; the response
  // says the confirmation stamp is missing, and the sweep picks the row up from its claim.
  for (const [label, failure] of [
    ['401 Unauthorized', () => new Response('unauthorized', { status: 401 })],
    ['403 Forbidden', () => new Response('forbidden', { status: 403 })],
    ['404 Not Found', () => new Response('not found', { status: 404 })],
    ['500 Internal Server Error', () => new Response('boom', { status: 500 })],
    ['a malformed body', () => new Response('<html>nope</html>', { status: 200 })],
  ] as const) {
    it(`still deletes the object when finalization answers ${label}`, async () => {
      await commit();
      mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
        if (url.includes('finalize_note_attachment_delete')) return failure();
        return undefined;
      });

      const response = await deleteAtt();

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ deleted: true, confirmed: false });
      expect(bucket.objects.has(key)).toBe(false);
    });
  }

  it('still deletes the object when finalization times out', async () => {
    await commit();
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_delete')) {
        throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
      }
      return undefined;
    });

    const response = await deleteAtt();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: true, confirmed: false });
    expect(bucket.objects.has(key)).toBe(false);
  });

  it('converges when retried after the object was already deleted', async () => {
    await commit();
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_delete')) {
        return new Response('boom', { status: 500 });
      }
      return undefined;
    });
    expect((await deleteAtt()).status).toBe(200);
    expect(bucket.objects.has(key)).toBe(false);

    // The client retries; the object is already gone and the row is already claimed.
    mockSupabaseAuth({ [USER_A]: USER_A });
    const retry = await deleteAtt();

    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ deleted: true, confirmed: true });
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))?.objectDeleted).toBe(true);
  });

  it('converges when retried after metadata was already finalized', async () => {
    await commit();
    expect((await deleteAtt()).status).toBe(200);

    const retry = await deleteAtt();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ deleted: true, confirmed: true });
  });

  it('is idempotent across repeated DELETEs', async () => {
    await commit();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      statuses.push((await deleteAtt()).status);
    }
    expect(statuses).toEqual([200, 200, 200]);
    expect(bucket.objects.has(key)).toBe(false);
  });

  it('answers 404 for an attachment that has no metadata row at all', async () => {
    const response = await deleteAtt(USER_A, '/v1/attachments/1/never-existed');
    expect(response.status).toBe(404);
    expect(rpcNames()).toEqual(['begin_note_attachment_delete']);
  });

  it('does not let user A delete user B attachment', async () => {
    // B commits an attachment at the same note/attachment path in their own namespace.
    attachmentRows.set(rowKey(USER_B, '1', 'att1'), {
      mimeType: 'image/png',
      sizeBytes: 3,
      deleted: false,
      deleteClaimed: false,
      objectDeleted: false,
      committed: true,
    });
    const bKey = `owners/${USER_B}/notes/1/att1`;
    bucket.objects.set(bKey, { body: new Uint8Array([9, 9, 9]), contentType: 'image/png' });

    const response = await deleteAtt(USER_A);

    expect(response.status).toBe(404);
    expect(bucket.objects.has(bKey)).toBe(true);
    expect(attachmentRows.get(rowKey(USER_B, '1', 'att1'))).toMatchObject({ deleted: false });
  });
});

/**
 * An attachment id is retired by its own deletion.
 *
 * The delete protocol makes a claimed deletion terminal, but the object key is derived from the
 * attachment id, so a PUT of that same id lands right back on the retired identity. The database
 * is the authority here — a DELETE can be claimed at any point after the Worker's preflight said
 * yes, including while the bytes are still uploading — and it answers `terminally_deleted` as a
 * value so the Worker can act on it without guessing.
 */
describe('PUT against a terminally deleted attachment identity', () => {
  const key = `owners/${USER_A}/notes/1/att1`;

  async function commitThenDelete(): Promise<void> {
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
    expect(
      (await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env))
        .status,
    ).toBe(200);
    expect(bucket.objects.has(key)).toBe(false);
    rpcLog = [];
  }

  it('cannot resurrect an id whose delete completed', async () => {
    await commitThenDelete();

    const response = await upload('1', 'att1', USER_A, 'replacement');

    expect(response.status).toBe(409);
    expect(bucket.objects.has(key)).toBe(false);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({ deleted: true });
  });

  it('refuses at the precheck, without reading the body', async () => {
    await commitThenDelete();

    await upload('1', 'att1', USER_A, 'replacement');

    // Nothing past the precheck runs: no authorization, no finalization, no R2 write.
    expect(rpcNames()).toEqual(['precheck_note_attachment_put']);
  });

  it('cannot resurrect an id claimed but not yet confirmed deleted', async () => {
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
    // The claim has landed; the object delete and its confirmation have not.
    const row = attachmentRows.get(rowKey(USER_A, '1', 'att1'))!;
    row.deleted = true;
    row.deleteClaimed = true;
    row.objectDeleted = false;

    const response = await upload('1', 'att1', USER_A, 'replacement');

    expect(response.status).toBe(409);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({
      deleted: true,
      deleteClaimed: true,
    });
  });

  it('still uploads normally under a new attachment id', async () => {
    await commitThenDelete();

    const response = await upload('1', 'att2', USER_A, 'the replacement image');

    expect(response.status).toBe(200);
    expect(bucket.objects.has(`owners/${USER_A}/notes/1/att2`)).toBe(true);
  });

  it('does not let another owner reach a retired identity', async () => {
    await commitThenDelete();

    // USER_B's own namespace is untouched by USER_A retiring an id, and USER_B still cannot
    // reach USER_A's note either way.
    const response = await upload('1', 'att1', USER_B, 'intruder');

    expect(response.status).toBe(403);
    expect(bucket.objects.has(key)).toBe(false);
  });

  /**
   * The interleaving that makes the authoritative answer necessary, and forced compensation with
   * it. A DELETE lands between this PUT's authorization and its R2 lookup, so the Worker sees a
   * live row, finds the object missing, and re-uploads to "repair" an attachment that has in fact
   * just been retired. A repair shares its key with live metadata, so ordinary compensation would
   * decline to remove the bytes — and nothing would ever collect them: the row's object deletion
   * is already confirmed, so the unconfirmed-delete sweep skips it, and its note is still live, so
   * the orphan sweep never looks at it either.
   */
  it('does not orphan replacement bytes when a DELETE races an already_live repair', async () => {
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
    rpcLog = [];

    let raced = false;
    const realHead = bucket.head.bind(bucket);
    bucket.head = async (k: string) => {
      if (!raced) {
        raced = true;
        // The whole DELETE completes here: claim, object delete, confirmation.
        const deleted = await handleAttachmentRequest(
          request('DELETE', '/v1/attachments/1/att1', USER_A),
          env,
        );
        expect(deleted.status).toBe(200);
      }
      return realHead(k);
    };

    const response = await upload('1', 'att1', USER_A);

    expect(raced).toBe(true);
    expect(response.status).toBe(409);
    // The bytes this request wrote are gone again: the database said, unambiguously, that no row
    // can ever point at this key.
    expect(bucket.objects.has(key)).toBe(false);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({
      deleted: true,
      deleteClaimed: true,
      objectDeleted: true,
    });
  });

  it('leaves a live attachment bytes alone when finalization is merely untrustworthy', async () => {
    // The conservative path must survive the new forced one. Same shape as the race above — live
    // row, missing object, re-upload — but finalization times out instead of answering, so the
    // Worker cannot know whether the row survived and must not destroy bytes it may still need.
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
    bucket.objects.delete(key);
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_put')) {
        throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
      }
      return undefined;
    });

    const response = await upload('1', 'att1', USER_A);

    expect(response.status).toBe(503);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('outer worker returns 502 with CORS headers on upstream Auth 200 malformed JSON without leaking body or secrets', async () => {
    mockSupabaseAuth({}, (url) => {
      if (url.includes('/auth/v1/user')) {
        return new Response('<html>gateway error</html>', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return undefined;
    });

    const request = new Request('https://worker.example.com/v1/attachments/1/att1', {
      method: 'GET',
      headers: {
        Authorization: 'Bearer secret-bearer-token',
        Origin: 'https://notelikeus.pages.dev',
      },
    });

    const response = await worker.fetch(request, env);

    // Controlled 502 Bad Gateway
    expect(response.status).toBe(502);

    // Preserves CORS headers
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://notelikeus.pages.dev');

    // Error body privacy: does not leak bearer token, raw response body, or internal secrets
    const body = await response.text();
    expect(body).toBe('Upstream auth service returned malformed JSON');
    expect(body).not.toContain('secret-bearer-token');
    expect(body).not.toContain('<html>');
  });
});

/**
 * AUD-003: the confirmation that releases quota is written by the service role, for the owner this
 * Worker verified, and only after this request deleted the object.
 */
describe('DELETE confirms through the service role', () => {
  const SERVICE_KEY = 'service-role-key';
  const key = `owners/${USER_A}/notes/1/att1`;
  let confirmCalls: Array<{ apikey: string; authorization: string; body: Record<string, unknown> }>;

  function serviceRoleMock(answer: () => Response = () => Response.json({ status: 'applied' })) {
    confirmCalls = [];
    mockSupabaseAuth({ [USER_A]: USER_A, [USER_B]: USER_B }, (url, init) => {
      if (!url.includes('/rest/v1/rpc/confirm_attachment_object_deleted')) return undefined;
      const headers = init?.headers as Record<string, string>;
      confirmCalls.push({
        apikey: headers.apikey ?? '',
        authorization: headers.Authorization ?? '',
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return answer();
    });
  }

  beforeEach(async () => {
    env = { ...env, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY };
    serviceRoleMock();
    expect((await upload('1', 'att1', USER_A)).status).toBe(200);
  });

  it('deletes the object, then confirms with the service role for the verified owner', async () => {
    const response = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: true, confirmed: true });
    expect(bucket.objects.has(key)).toBe(false);
    expect(confirmCalls).toHaveLength(1);
    // The service key, not the user's token. A non-JWT key goes on apikey only.
    expect(confirmCalls[0]!.apikey).toBe(SERVICE_KEY);
    expect(confirmCalls[0]!.authorization).toBe('');
    expect(confirmCalls[0]!.body).toEqual({ p_owner_id: USER_A, p_note_id: '1', p_attachment_id: 'att1' });
    // The user-token finalize can no longer confirm anything, so it is not asked to.
    expect(rpcNames()).not.toContain('finalize_note_attachment_delete');
  });

  it('never confirms when the claim was refused, so no quota is released', async () => {
    const response = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_B), env);

    expect(response.status).toBe(404);
    expect(bucket.objects.has(key)).toBe(true);
    expect(confirmCalls).toHaveLength(0);
  });

  it('reports an unconfirmed delete when the service-role confirmation fails, and keeps the delete', async () => {
    serviceRoleMock(() => new Response('boom', { status: 500 }));

    const response = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: true, confirmed: false });
    expect(bucket.objects.has(key)).toBe(false);
  });

  it('reports an unconfirmed delete when the service role finds no claim', async () => {
    serviceRoleMock(() => Response.json({ status: 'skipped', reason: 'not_claimed' }));

    const response = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);

    expect(await response.json()).toMatchObject({ deleted: true, confirmed: false });
  });

  it('does not confirm when the object delete itself failed', async () => {
    bucket.delete = async () => {
      throw new Error('R2 unavailable');
    };

    const response = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);

    expect(response.status).toBe(502);
    expect(confirmCalls).toHaveLength(0);
  });

  it('converges on a retry: the second DELETE confirms again and still answers 200', async () => {
    serviceRoleMock(() => new Response('boom', { status: 500 }));
    await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);
    serviceRoleMock();

    const retry = await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);

    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ deleted: true, confirmed: true });
    expect(confirmCalls).toHaveLength(1);
  });
});

describe('parseAttachmentAuthz', () => {
  it('keeps well-typed fields, drops unknown ones, and reads null as absent', () => {
    expect(
      parseAttachmentAuthz({
        allowed: true,
        object_key: 'owners/a/notes/1/attachments/x',
        max_bytes: 10485760,
        size_bytes: null,
        extra: { anything: 1 },
      }),
    ).toEqual({ allowed: true, object_key: 'owners/a/notes/1/attachments/x', max_bytes: 10485760 });
  });

  it('refuses non-objects', () => {
    expect(parseAttachmentAuthz(null)).toBeNull();
    expect(parseAttachmentAuthz([])).toBeNull();
    expect(parseAttachmentAuthz('allowed')).toBeNull();
  });

  it('refuses fractional sizes', () => {
    expect(parseAttachmentAuthz({ allowed: true, max_bytes: 1.5 })).toBeNull();
  });
});

/**
 * AUD-06: an attachment id is bound to the SHA-256 of the bytes it was first uploaded with, before
 * R2 is written, so the object, the row's size and type, and what the client was told always agree.
 */
describe('attachment content identity', () => {
  const key = `owners/${USER_A}/notes/1/att1`;
  const sha256 = async (text: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  };

  it('lets exactly one of two simultaneous uploads with different bytes win', async () => {
    const [first, second] = await Promise.all([
      upload('1', 'att1', USER_A, 'bytes-from-device-one'),
      upload('1', 'att1', USER_A, 'bytes-from-device-two!'),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = first.status === 200 ? 'bytes-from-device-one' : 'bytes-from-device-two!';
    const stored = bucket.objects.get(key)!;
    expect(new TextDecoder().decode(stored.body)).toBe(winner);
    // The row describes the bytes that are actually stored.
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))!.sizeBytes).toBe(stored.body.byteLength);
    expect(stored.customMetadata?.sha256).toBe(await sha256(winner));
  });

  it('lets simultaneous retries of the same bytes all succeed with one stored object', async () => {
    const responses = await Promise.all([1, 2, 3].map(() => upload('1', 'att1', USER_A, 'same')));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new TextDecoder().decode(bucket.objects.get(key)!.body)).toBe('same');
  });

  it('retries an interrupted finalization without rewriting the stored bytes', async () => {
    let finalizeCalls = 0;
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('finalize_note_attachment_put') && finalizeCalls++ === 0) {
        throw new Error('connection reset after commit');
      }
      return undefined;
    });
    const interrupted = await upload('1', 'att1', USER_A, 'photo');
    expect(interrupted.status).toBe(503);
    expect(bucket.objects.has(key)).toBe(true);
    const writes = bucket.puts;

    const retried = await upload('1', 'att1', USER_A, 'photo');

    expect(retried.status).toBe(200);
    expect(bucket.puts).toBe(writes);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toBeDefined();
  });

  it('refuses an upload whose declared hash does not match its body, before writing', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/att1', USER_A, {
        body: 'photo',
        headers: { 'Content-Type': 'image/png', 'X-Content-SHA256': '0'.repeat(64) },
      }),
      env,
    );
    expect(response.status).toBe(400);
    expect(bucket.objects.size).toBe(0);
  });

  it('accepts an upload whose declared hash matches, in any case', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/att1', USER_A, {
        body: 'photo',
        headers: { 'Content-Type': 'image/png', 'X-Content-SHA256': (await sha256('photo')).toUpperCase() },
      }),
      env,
    );
    expect(response.status).toBe(200);
  });

  it('serves the stored hash with the download so clients can verify it', async () => {
    await upload('1', 'att1', USER_A, 'photo');
    const download = await handleAttachmentRequest(request('GET', '/v1/attachments/1/att1', USER_A), env);
    expect(download.status).toBe(200);
    expect(download.headers.get('X-Content-SHA256')).toBe(await sha256('photo'));
  });

  it('a deleted id cannot be claimed again with new bytes', async () => {
    await upload('1', 'att1', USER_A, 'photo');
    await handleAttachmentRequest(request('DELETE', '/v1/attachments/1/att1', USER_A), env);
    const response = await upload('1', 'att1', USER_A, 'other photo');
    expect(response.status).toBe(409);
    expect(bucket.objects.has(key)).toBe(false);
  });

  it('refuses to write or finalize by default when the content-claim RPC is missing', async () => {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) =>
      url.includes('claim_note_attachment_content')
        ? new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 })
        : undefined,
    );
    const response = await upload('1', 'att1', USER_A, 'photo');
    expect(response.status).toBe(503);
    expect(bucket.puts).toBe(0);
    expect(attachmentRows.has(rowKey(USER_A, '1', 'att1'))).toBe(false);
  });

  it('keeps working, without enforcement, against a database that predates the claim', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) => {
      if (url.includes('claim_note_attachment_content')) {
        return new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 });
      }
      return undefined;
    });
    const response = await upload('1', 'att1', USER_A, 'photo', { ...env, ALLOW_LEGACY_ATTACHMENT_UPLOADS: 'true' });
    expect(response.status).toBe(200);
    expect(bucket.objects.get(key)!.customMetadata?.sha256).toBe(await sha256('photo'));
    warn.mockRestore();
  });

  it('binds a pre-migration attachment to the bytes R2 holds, not to a retry', async () => {
    // Uploaded before claims existed: a live row, an object without a recorded hash, no claim.
    await upload('1', 'att1', USER_A, 'original');
    bucket.objects.get(key)!.customMetadata = undefined;
    contentClaims.clear();

    const different = await upload('1', 'att1', USER_A, 'not the original');
    expect(different.status).toBe(409);
    expect(contentClaims.get(rowKey(USER_A, '1', 'att1'))).toBe(await sha256('original'));

    const same = await upload('1', 'att1', USER_A, 'original');
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ alreadyUploaded: true });
    expect(new TextDecoder().decode(bucket.objects.get(key)!.body)).toBe('original');
  });

  it('refuses different bytes for a committed id even before the database has claims', async () => {
    await upload('1', 'att1', USER_A, 'original');
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) =>
      url.includes('claim_note_attachment_content')
        ? new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 })
        : undefined,
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const legacy = { ...env, ALLOW_LEGACY_ATTACHMENT_UPLOADS: 'true' };
    expect((await upload('1', 'att1', USER_A, 'different', legacy)).status).toBe(409);
    expect((await upload('1', 'att1', USER_A, 'original', legacy)).status).toBe(200);
    warn.mockRestore();
  });
});

/**
 * DB-02: authoritative size and MIME type come from the bytes the Worker stored, sent through a
 * service-role RPC that a signed-in client cannot call. The legacy user-token finalize remains only
 * as a fallback for a database that predates the trusted RPC.
 */
describe('trusted Worker finalization (DB-02)', () => {
  const SERVICE_KEY = 'service-role-key';
  const KEY = `owners/${USER_A}/notes/1/att1`;
  let serviceEnv: WorkerEnv;

  beforeEach(() => {
    // The mock decides whether a request is a service-role call from the bindings, so put the key
    // on the shared test env too; `upload`'s default bindings then match the explicit ones.
    env = { ...env, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY };
    serviceEnv = env;
  });

  /** Answers the trusted finalize route with a canned response; everything else runs normally. */
  function trustedAnswer(answer: () => Response) {
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) =>
      url.includes('finalize_note_attachment_put_worker') ? answer() : undefined,
    );
  }

  it('finalizes through the service-role RPC with the bytes that actually arrived', async () => {
    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const response = await upload('1', 'att1', USER_A, body, serviceEnv);

    expect(response.status).toBe(200);
    expect(rpcNames()).toEqual([
      'precheck_note_attachment_put',
      'authorize_note_attachment_put',
      'claim_note_attachment_content',
      'finalize_note_attachment_put_worker',
    ]);
    const call = rpcLog.find((entry) => entry.url.endsWith('/finalize_note_attachment_put_worker'))!;
    expect(call.body).toMatchObject({
      p_owner_id: USER_A,
      p_note_id: '1',
      p_attachment_id: 'att1',
      p_object_key: KEY,
      p_mime_type: 'image/png',
      p_size_bytes: 5,
      p_provisional: false,
      p_attachment_type: 'image',
    });
    // The trusted call uses the Worker's own credential, never the user's bearer.
    expect(call.headers?.apikey).toBe(SERVICE_KEY);
    expect(call.headers?.Authorization ?? '').not.toContain(`Bearer ${USER_A}`);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({
      sizeBytes: 5,
      mimeType: 'image/png',
      committed: true,
    });
  });

  it('asks for a provisional row on the v2 route through the trusted RPC', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v2/attachments/1/att1', USER_A, {
        body: new Uint8Array([1, 2, 3]),
        headers: { 'Content-Type': 'image/png' },
      }),
      serviceEnv,
    );

    expect(response.status).toBe(200);
    const call = rpcLog.find((entry) => entry.url.endsWith('/finalize_note_attachment_put_worker'))!;
    expect(call.body.p_provisional).toBe(true);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))?.committed).toBe(false);
  });

  it('sends the normalised Content-Type and real byte count, not client headers', async () => {
    const response = await handleAttachmentRequest(
      request('PUT', '/v1/attachments/1/att1', USER_A, {
        body: new Uint8Array([1, 2, 3, 4]),
        headers: { 'Content-Type': 'IMAGE/PNG; charset=x', 'Content-Length': '1' },
      }),
      serviceEnv,
    );

    expect(response.status).toBe(200);
    const call = rpcLog.find((entry) => entry.url.endsWith('/finalize_note_attachment_put_worker'))!;
    expect(call.body.p_mime_type).toBe('image/png');
    expect(call.body.p_size_bytes).toBe(4);
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({
      sizeBytes: 4,
      mimeType: 'image/png',
    });
  });

  it('keeps the bytes when the trusted RPC refuses the upload (quota or validation)', async () => {
    trustedAnswer(
      () =>
        new Response(
          JSON.stringify({ code: '22023', message: 'user attachment quota exceeded' }),
          { status: 400 },
        ),
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(403);
    expect(bucket.objects.has(KEY)).toBe(true);
    // A definite refusal from the database is not retried through the user-token finalizer.
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
  });

  it('removes bytes and answers 409 when the trusted RPC reports terminally_deleted', async () => {
    trustedAnswer(() =>
      Response.json({ allowed: false, reason: 'terminally_deleted', object_key: KEY }),
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(409);
    expect(bucket.objects.has(KEY)).toBe(false);
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
  });

  it('never trusts a trusted-finalize object key that disagrees with the locally derived key', async () => {
    trustedAnswer(() =>
      Response.json({
        attachment_id: 'att1',
        object_key: `owners/${USER_B}/notes/1/att1`,
      }),
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(403);
    expect(bucket.objects.has(KEY)).toBe(true);
  });

  it('treats a malformed trusted finalize answer as an upstream failure', async () => {
    trustedAnswer(() => new Response('<html>gateway</html>', { status: 200 }));

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(502);
    expect(bucket.objects.has(KEY)).toBe(true);
  });

  it('does not fall back to the user-token finalize when the trusted call fails ambiguously', async () => {
    trustedAnswer(() => new Response('gateway timeout', { status: 504 }));

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(502);
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
    expect(bucket.objects.has(KEY)).toBe(true);
  });

  it('does not fall back when the trusted service credential is rejected', async () => {
    trustedAnswer(
      () => new Response(JSON.stringify({ code: '401', message: 'Invalid API key' }), { status: 401 }),
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), serviceEnv);

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
    expect(bucket.objects.has(KEY)).toBe(true);
  });

  it('falls back to the legacy finalize only when the trusted RPC is absent (old database)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    trustedAnswer(
      () =>
        new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }), {
          status: 404,
        }),
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2]), serviceEnv);

    expect(response.status).toBe(200);
    expect(rpcNames()).toEqual([
      'precheck_note_attachment_put',
      'authorize_note_attachment_put',
      'claim_note_attachment_content',
      'finalize_note_attachment_put',
    ]);
    const legacy = rpcLog.find((entry) => entry.url.endsWith('/finalize_note_attachment_put'))!;
    expect(legacy.body).toMatchObject({ p_size_bytes: 2, p_mime_type: 'image/png' });
    // The v1 payload stays byte-compatible with what old databases expect.
    expect(legacy.body).not.toHaveProperty('p_provisional');
    expect(attachmentRows.get(rowKey(USER_A, '1', 'att1'))).toMatchObject({ sizeBytes: 2 });
    warn.mockRestore();
  });

  it('fails closed with a clear 503 on a migrated database without the service key', async () => {
    // No SUPABASE_SERVICE_ROLE_KEY in the default env: the Worker only has the legacy path, and the
    // migrated database refuses EXECUTE on it (PostgREST 403 / SQLSTATE 42501).
    const envWithoutKey = { ...env };
    delete envWithoutKey.SUPABASE_SERVICE_ROLE_KEY;
    mockSupabaseAuth({ [USER_A]: USER_A }, (url) =>
      url.includes('/finalize_note_attachment_put') && !url.includes('_worker')
        ? new Response(
            JSON.stringify({
              code: '42501',
              message: 'permission denied for function finalize_note_attachment_put',
            }),
            { status: 403 },
          )
        : undefined,
    );

    const response = await upload('1', 'att1', USER_A, new Uint8Array([1, 2, 3]), envWithoutKey);

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('SUPABASE_SERVICE_ROLE_KEY');
    // The bytes stay for the retry that follows after configuring the secret (F-08).
    expect(bucket.objects.has(KEY)).toBe(true);
  });

  it('refuses a different-content retry before the trusted finalize is called', async () => {
    expect((await upload('1', 'att1', USER_A, 'original', serviceEnv)).status).toBe(200);
    rpcLog = [];

    const response = await upload('1', 'att1', USER_A, 'different', serviceEnv);

    expect(response.status).toBe(409);
    expect(rpcNames()).not.toContain('finalize_note_attachment_put_worker');
    expect(rpcNames()).not.toContain('finalize_note_attachment_put');
  });
});

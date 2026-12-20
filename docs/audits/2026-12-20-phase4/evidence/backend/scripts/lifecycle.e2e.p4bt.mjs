// Local-only end-to-end check: real Auth/PostgREST, real Worker, ephemeral Miniflare R2.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const workerDir = '/home/shareef01/Development/Projects/Active/Notelikeus/workers/attachments/';
const repo = '/home/shareef01/Development/Projects/Active/Notelikeus/';
const api = 'http://127.0.0.1:58326';
const mime = 'image/png';
const hashHeader = 'X-Content-SHA256';
const noteId = '1'; // Intentionally the same in both disposable accounts.
const images = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
].map((image) => Buffer.from(image, 'base64'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Read keys only from the repository's running CLI stack. Do not source its output, accept
// hosted URL/key overrides, or print responses that might include a session or credential.
let local;
try {
  local = JSON.parse(execFileSync(`${repo}node_modules/.bin/supabase`, ['status', '--workdir', '/mnt/dev-data/archive/notelikeus-p4bt/workdir', '-o', 'json'], {
    cwd: repo, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 15_000,
  }));
} catch {
  throw new Error('Cannot read local Supabase status; install root dependencies and start the local stack');
}
assert.ok(local.API_URL === api && local.ANON_KEY && local.SERVICE_ROLE_KEY,
  'The local Supabase CLI must report loopback Kong on port 54326 and both local keys');
const headers = (key, token = key) => ({
  apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
});
const admin = headers(local.SERVICE_ROLE_KEY);
const userHeaders = (user) => headers(local.ANON_KEY, user.token);
const supabase = (path, options) => fetch(`${api}${path}`, {
  ...options, redirect: 'error', signal: AbortSignal.timeout(15_000),
});

const { outputFiles: [bundle] } = await build({
  // Export only the deployed entry point, not the test helpers exported by src/index.ts.
  stdin: { contents: 'export { default } from "./src/index.ts";', resolveDir: workerDir },
  bundle: true, format: 'esm', write: false,
});
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0, compatibilityDate: '2025-09-02',
  modules: [{ type: 'ESModule', path: 'index.mjs', contents: bundle.text }],
  bindings: {
    SUPABASE_URL: api,
    SUPABASE_ANON_KEY: local.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: local.SERVICE_ROLE_KEY,
  },
  r2Buckets: { ATTACHMENTS_BUCKET: 'attachment-lifecycle-e2e' },
  r2Persist: false,
}));
const worker = (path, options) => mf.dispatchFetch(`http://127.0.0.1${path}`, options);
const users = [];
let checks = 0;
function pass(description) {
  console.log(`ok ${++checks} - ${description}`);
}

function status(response, expected, description) {
  assert.equal(response.status, expected, `${description}: HTTP status`);
}

async function createUser(label) {
  const email = `attachment-e2e-${label}-${randomUUID()}@notelikeus.test`;
  const password = randomBytes(24).toString('hex');
  const creation = await supabase('/auth/v1/admin/users', {
    method: 'POST', headers: admin, body: JSON.stringify({ email, password, email_confirm: true }),
  });
  status(creation, 200, `create ${label}`);
  const { id } = await creation.json();
  assert.ok(id, `create ${label}: missing id`);
  const user = { id, label };
  users.push(user); // Register immediately, even if sign-in fails.
  const session = await supabase('/auth/v1/token?grant_type=password', {
    method: 'POST', headers: headers(local.ANON_KEY), body: JSON.stringify({ email, password }),
  });
  status(session, 200, `sign in ${label}`);
  user.token = (await session.json()).access_token;
  assert.ok(user.token, `sign in ${label}: missing token`);
  return user;
}

async function rpc(user, name, args) {
  const response = await supabase(`/rest/v1/rpc/${name}`, {
    method: 'POST', headers: userHeaders(user), body: JSON.stringify(args),
  });
  status(response, 200, `${user.label}: ${name}`);
  return response.json();
}

async function saveNote(user, baseRevision, attachmentIds) {
  const result = await rpc(user, 'apply_note_change', {
    p_note_id: noteId, p_local_id: 1, p_base_revision: baseRevision,
    p_title: 'Attachment lifecycle', p_content: 'Disposable test note',
    p_client_timestamp: Date.now(), p_color: 1, p_is_pinned: false, p_is_archived: false,
    p_is_trashed: false, p_position: 0, p_reminder_timestamp: null, p_labels: [], p_checklist: [],
    ...(attachmentIds ? { p_attachment_ids: attachmentIds, p_wipe_generation: 0 } : {}),
  });
  assert.equal(result.status, 'applied', `${user.label}: save note`);
  assert.ok(Number.isSafeInteger(result.revision), `${user.label}: missing note revision`);
  return result.revision;
}

const objectKey = (user, id) => `owners/${user.id}/notes/${noteId}/${id}`;
function attachment(user, method, version, id, bytes) {
  return worker(`/${version}/attachments/${noteId}/${id}`, {
    method,
    headers: {
      Authorization: `Bearer ${user.token}`,
      ...(bytes ? { 'Content-Type': mime, [hashHeader]: sha256(bytes) } : {}),
    },
    body: bytes,
  });
}

async function uploaded(response, user, id, bytes, retry = false) {
  status(response, 200, `${user.label}: upload ${id}`);
  assert.deepEqual(await response.json(), {
    objectKey: objectKey(user, id), mimeType: mime, sizeBytes: bytes.length,
    ...(retry ? { alreadyUploaded: true } : {}),
  });
}

async function download(user, version, id, bytes) {
  const response = await attachment(user, 'GET', version, id);
  status(response, 200, `${user.label}: download ${id}`);
  const expected = sha256(bytes);
  assert.equal(response.headers.get('Content-Type'), mime);
  assert.equal(response.headers.get(hashHeader), expected);
  assert.equal(sha256(Buffer.from(await response.arrayBuffer())), expected);
}

async function listKeys(user) {
  return (await rpc(user, 'list_user_attachments', {})).map(({ object_key }) => object_key).sort();
}

const sharedId = 'same-id';
async function lifecycle() {
  const bucket = await mf.getR2Bucket('ATTACHMENTS_BUCKET');
  assert.deepEqual((await bucket.list()).objects, [], 'start with an empty isolated R2 bucket');
  const owner = await createUser('owner');
  const other = await createUser('other');
  const revision = await saveNote(owner, null);
  await saveNote(other, null);
  pass('two disposable authenticated accounts with the same note ID; R2 starts empty');

  await uploaded(await attachment(owner, 'PUT', 'v1', sharedId, images[0]), owner, sharedId, images[0]);
  await uploaded(await attachment(owner, 'PUT', 'v1', sharedId, images[0]), owner, sharedId, images[0], true);
  await download(owner, 'v1', sharedId, images[0]);
  pass('v1 identical-byte retry is already uploaded; downloaded bytes and hash header match');

  status(await attachment(other, 'GET', 'v1', sharedId), 404, 'other account cannot download owner bytes');
  assert.deepEqual(await listKeys(other), [], 'other account cannot list owner attachments');
  pass('another account initially cannot download or list the attachment');

  await uploaded(await attachment(other, 'PUT', 'v1', sharedId, images[1]), other, sharedId, images[1]);
  await download(other, 'v1', sharedId, images[1]);
  await download(owner, 'v1', sharedId, images[0]);
  pass('the same note and attachment IDs resolve to separate objects for separate accounts');

  const winners = new Map();
  for (const id of ['race-1', 'race-2', 'race-3', 'race-4']) {
    // Start both PUTs before awaiting either; do not assume which request wins.
    const responses = await Promise.all(images.map((bytes) => attachment(owner, 'PUT', 'v2', id, bytes)));
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409], `${id}: one winner`);
    const winner = responses.findIndex((response) => response.status === 200);
    await uploaded(responses[winner], owner, id, images[winner]);
    assert.match(await responses[1 - winner].text(), /already holds different content/, `${id}: loser reason`);
    winners.set(id, images[winner]);
    pass(`${id}: concurrent v2 PUTs with different bytes yield one 200 and one content-conflict 409`);
  }
  assert.deepEqual(await listKeys(owner), [objectKey(owner, sharedId)], 'v2 uploads stay off the list before commit');
  await saveNote(owner, revision, [sharedId, ...winners.keys()]);
  assert.deepEqual(await listKeys(owner), [sharedId, ...winners.keys()].map((id) => objectKey(owner, id)).sort());
  for (const [id, bytes] of winners) {
    await download(owner, 'v2', id, bytes);
    status(await attachment(other, 'GET', 'v2', id), 404, `other account cannot download ${id}`);
  }
  assert.deepEqual(await listKeys(other), [objectKey(other, sharedId)]);
  pass('note commit publishes v2 winners; their download hashes match and the other account sees only its own object');

  for (const id of [sharedId, ...winners.keys()]) {
    const version = id === sharedId ? 'v1' : 'v2';
    const bytes = winners.get(id) ?? images[0];
    const key = objectKey(owner, id);
    assert.equal((await bucket.head(key))?.customMetadata.sha256, sha256(bytes), `${id}: R2 object before delete`);
    const deleted = await attachment(owner, 'DELETE', version, id);
    status(deleted, 200, `delete ${id}`);
    assert.deepEqual(await deleted.json(), { deleted: true, objectKey: key, confirmed: true });
    status(await attachment(owner, 'GET', version, id), 404, `download deleted ${id}`);
    assert.equal(await bucket.head(key), null, `${id}: object removed from R2`);
    const retired = await attachment(owner, 'PUT', version, id, bytes);
    status(retired, 409, `retry deleted ${id}`);
    assert.match(await retired.text(), /Attachment deleted/, `${id}: terminal delete reason`);
    assert.equal(await bucket.head(key), null, `${id}: retired retry did not recreate object`);
    pass(`${id}: deletion confirmed, bytes removed, and the retired ID cannot be reused`);
  }
  assert.deepEqual(await listKeys(owner), []);
  assert.deepEqual(await listKeys(other), [objectKey(other, sharedId)]);
  await download(other, 'v1', sharedId, images[1]);
  assert.deepEqual((await bucket.list()).objects.map(({ key }) => key), [objectKey(other, sharedId)]);
  pass('owner deletion leaves only the other account’s original bytes and listing intact');
}

async function cleanup(user) {
  if (user.token) {
    const response = await worker('/v1/account', { method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` } });
    status(response, 200, `clean up ${user.label}`);
    assert.equal((await response.json()).status, 'deleted', `clean up ${user.label}`);
  } else {
    // Sign-in failed before any app data could be created.
    const response = await supabase(`/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: admin });
    status(response, 200, `clean up unsigned-in ${user.label}`);
  }
  status(await supabase(`/auth/v1/admin/users/${user.id}`, { headers: admin }), 404, `verify removal of ${user.label}`);
}

try {
  await lifecycle();
} finally {
  try {
    const results = await Promise.allSettled(users.map(cleanup));
    for (const result of results) {
      if (result.status === 'rejected') {
        process.exitCode = 1;
        console.error(`Cleanup failed: ${result.reason.message}`);
      }
    }
    if (users.length === 2 && results.every((result) => result.status === 'fulfilled')) {
      pass('both disposable Auth users removed (verified by local Auth readback)');
    }
  } finally {
    await mf.dispose();
  }
}
if (!process.exitCode) console.log(`Attachment lifecycle: ${checks} checks passed (local Supabase + emulated R2).`);

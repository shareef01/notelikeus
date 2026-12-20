// DB-02/Worker HTTP trust matrix for p4bt (disposable stack + new Worker on 8787).
// Synthetic accounts only. Reads local-only keys from stack.env; never prints them.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ENV_FILE = process.env.STACK_ENV ?? '/mnt/dev-data/archive/notelikeus-p4bt/stack.env';
const env = Object.fromEntries(
  readFileSync(ENV_FILE, 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);
const API = env.API_URL;
const ANON = env.ANON_KEY;
const SVC = env.SERVICE_ROLE_KEY;
const WORKER = env.WORKER_URL ?? 'http://127.0.0.1:8787';
const CONTAINER = 'supabase_db_notelikeus-p4bt';
const WORKER_DIR = '/mnt/dev-data/archive/notelikeus-p4bt/worker';
const WRANGLER = '/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler';
const BUCKET = 'notelikeus-attachments-dev';
const MAX_BYTES = 10 * 1024 * 1024;
if (!API || !ANON || !SVC) throw new Error('stack.env is missing API_URL/ANON_KEY/SERVICE_ROLE_KEY');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const failures = [];
let checks = 0;
function check(name, passed, detail = '') {
  checks += 1;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${!passed && detail ? ` => ${detail}` : ''}`);
  if (!passed) failures.push(name);
}
function eq(name, expected, actual) {
  check(name, JSON.stringify(expected) === JSON.stringify(actual), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function sql(query) {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qtA', '-c', query],
    { encoding: 'utf8' },
  ).trim();
}
function r2(args) {
  return new Promise((resolve) => {
    const child = spawn(WRANGLER, ['r2', 'object', ...args, '--local'], {
      cwd: WORKER_DIR,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => resolve({ status: -1, stderr: String(err) }));
    child.on('close', (status) => resolve({ status, stderr }));
  });
}
async function r2Put(key, bytes) {
  const file = join(mkdtempSync(join(tmpdir(), 'p4bt-r2-')), 'obj');
  writeFileSync(file, bytes);
  return r2(['put', `${BUCKET}/${key}`, '--file', file]);
}
async function r2Delete(key) {
  return r2(['delete', `${BUCKET}/${key}`]);
}
async function r2Exists(key) {
  const file = join(mkdtempSync(join(tmpdir(), 'p4bt-r2-')), 'obj');
  return (await r2(['get', `${BUCKET}/${key}`, '--file', file])).status === 0;
}

const adminHeaders = { apikey: SVC, Authorization: `Bearer ${SVC}`, 'Content-Type': 'application/json' };
const userHeaders = (user, extra = {}) => ({
  apikey: ANON, Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json', ...extra,
});
function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

async function http(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes, text: bytes.toString('utf8') };
}

const users = [];
async function createUser(label) {
  const email = `p4bt-${label}-${randomUUID()}@notelikeus.test`;
  const password = randomBytes(24).toString('hex');
  const created = await http(`${API}/auth/v1/admin/users`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (created.status !== 200) throw new Error(`create ${label}: HTTP ${created.status}`);
  const { id } = JSON.parse(created.text);
  const user = { label, id, email, password, token: null };
  users.push(user);
  await signIn(user);
  return user;
}
async function signIn(user) {
  const session = await http(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  if (session.status !== 200) throw new Error(`sign in ${user.label}: HTTP ${session.status}`);
  user.token = JSON.parse(session.text).access_token;
  if (!user.token) throw new Error(`sign in ${user.label}: no token`);
}

async function rpc(user, name, args) {
  return http(`${API}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: userHeaders(user), body: JSON.stringify(args),
  });
}
async function saveNote(user, noteId, localId, baseRevision, attachmentIds) {
  const result = await rpc(user, 'apply_note_change', {
    p_note_id: noteId, p_local_id: localId, p_base_revision: baseRevision,
    p_title: `p4bt ${noteId}`, p_content: 'matrix', p_client_timestamp: Date.now(), p_color: 1,
    p_is_pinned: false, p_is_archived: false, p_is_trashed: false, p_position: 0,
    p_reminder_timestamp: null, p_labels: [], p_checklist: [],
    ...(attachmentIds ? { p_attachment_ids: attachmentIds, p_wipe_generation: 0 } : {}),
  });
  if (result.status !== 200) throw new Error(`save note ${noteId}: HTTP ${result.status} ${result.text.slice(0, 200)}`);
  const body = JSON.parse(result.text);
  if (body.status !== 'applied') throw new Error(`save note ${noteId}: ${result.text.slice(0, 200)}`);
  return body.revision;
}

const objectKey = (user, noteId, attId) => `owners/${user.id}/notes/${noteId}/${attId}`;
function putRaw(token, path, bytes, contentType, extraHeaders = {}) {
  return http(`${WORKER}${path}`, {
    method: 'PUT',
    headers: {
      ...authHeaders(token),
      ...(contentType ? { 'Content-Type': contentType } : {}),
      ...(bytes != null ? { 'X-Content-SHA256': sha256(bytes) } : {}),
      ...extraHeaders,
    },
    ...(bytes != null ? { body: bytes } : {}),
  });
}
const put = (user, version, noteId, attId, bytes, contentType = 'image/png') =>
  putRaw(user.token, `/${version}/attachments/${noteId}/${attId}`, bytes, contentType);
const get = (user, version, noteId, attId) =>
  http(`${WORKER}/${version}/attachments/${noteId}/${attId}`, { headers: { Authorization: `Bearer ${user.token}` } });
const del = (user, version, noteId, attId) =>
  http(`${WORKER}/${version}/attachments/${noteId}/${attId}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` },
  });

function rowJson(ownerId, attId) {
  const out = sql(`select coalesce(row_to_json(t)::text,'') from (
    select owner_id, note_id, attachment_id, object_key, mime_type, size_bytes, attachment_type,
           committed_at is not null as committed, deleted_at is not null as deleted,
           delete_claimed_at is not null as delete_claimed, object_deleted_at is not null as object_deleted
    from public.note_attachments where owner_id='${ownerId}' and attachment_id='${attId}') t`);
  return out ? JSON.parse(out) : null;
}
const countRows = (ownerId, attId) =>
  Number(sql(`select count(*) from public.note_attachments where owner_id='${ownerId}' and attachment_id='${attId}'`));

async function main() {
  const owner = await createUser('owner');
  const other = await createUser('other');
  const maxUser = await createUser('max');
  console.log(`synthetic owners created: owner=${owner.id} other=${other.id} max=${maxUser.id}`);

  const revA1 = await saveNote(owner, '1', 1, null);
  const revA2 = await saveNote(owner, '2', 2, null);
  const revB1 = await saveNote(other, '1', 1, null);
  await saveNote(maxUser, '1', 1, null);

  // ---------------------------------------------------------------- pre-auth / header rejections
  let r = await putRaw(null, '/v2/attachments/1/att-noauth', Buffer.from('x'), 'image/png');
  eq('missing bearer is rejected 401 before anything', 401, r.status);
  r = await putRaw('not-a-jwt', '/v2/attachments/1/att-badtoken', Buffer.from('x'), 'image/png');
  eq('garbage bearer is rejected 401', 401, r.status);
  for (const [label, mime] of [['plain', 'text/plain'], ['svg', 'image/svg+xml']]) {
    r = await put(owner, 'v2', '1', `att-badmime-${label}`, Buffer.from('x'), mime);
    eq(`disallowed MIME (${mime}) is rejected 415`, 415, r.status);
    eq(`disallowed MIME (${mime}) creates no row`, 0, countRows(owner.id, `att-badmime-${label}`));
  }

  // ------------------------------------------------- normalized MIME + real body bytes (v2 deferred)
  const mimeBytes = Buffer.alloc(600, 0x41);
  r = await put(owner, 'v2', '1', 'att-mime', mimeBytes, 'IMAGE/PNG; charset=binary');
  eq('owner v2 PUT with IMAGE/PNG; charset=binary accepted', 200, r.status);
  const putMime = JSON.parse(r.text);
  eq('PUT response objectKey is bearer-derived', objectKey(owner, '1', 'att-mime'), putMime.objectKey);
  eq('PUT response reports real body length and normalized MIME', { sizeBytes: 600, mimeType: 'image/png' },
    { sizeBytes: putMime.sizeBytes, mimeType: putMime.mimeType });
  let row = rowJson(owner.id, 'att-mime');
  check('v2 row exists provisional before note commit (committed=false)', row && row.committed === false, JSON.stringify(row));
  let list = JSON.parse((await rpc(owner, 'list_user_attachments', {})).text);
  eq('provisional v2 upload is not listed yet', [], list.map((x) => x.attachment_id));
  const rev2 = await saveNote(owner, '1', 1, revA1, ['att-mime']);
  row = rowJson(owner.id, 'att-mime');
  check('committed row owner is the bearer user (not a caller-supplied owner)', row?.owner_id === owner.id, JSON.stringify(row));
  eq('committed row stores normalized MIME and real bytes', 'image/png|600', `${row?.mime_type}|${row?.size_bytes}`);
  eq('committed row object key is namespaced to bearer owner', objectKey(owner, '1', 'att-mime'), row?.object_key);
  check('row committed after note commit', row?.committed === true, JSON.stringify(row));
  list = JSON.parse((await rpc(owner, 'list_user_attachments', {})).text);
  eq('committed attachment listed', ['att-mime'], list.map((x) => x.attachment_id));
  r = await get(owner, 'v2', '1', 'att-mime');
  eq('owner GET returns 200', 200, r.status);
  check('GET bytes match upload', r.bytes.equals(mimeBytes), `len ${r.bytes.length}`);
  eq('GET Content-Type normalized', 'image/png', r.headers.get('content-type'));
  eq('GET X-Content-SHA256 matches stored hash', sha256(mimeBytes), r.headers.get('x-content-sha256'));
  r = await get(other, 'v2', '1', 'att-mime');
  eq('another account GET of owner attachment is 404', 404, r.status);

  // ------------------------------------------------------------------------- cross-owner isolation
  r = await put(other, 'v2', '2', 'att-cross', Buffer.from('cross-owner'));
  eq('other account PUT into owner note 2 is refused 403', 403, r.status);
  eq('cross-owner PUT creates no row', 0, countRows(other.id, 'att-cross'));
  check('cross-owner PUT creates no R2 object under other namespace',
    !(await r2Exists(objectKey(other, '2', 'att-cross'))), objectKey(other, '2', 'att-cross'));
  eq('cross-owner PUT leaves owner note 2 attachment count 0', 0,
    Number(sql(`select count(*) from public.note_attachments where owner_id='${owner.id}' and note_id='2'`)));

  // --------------------------------------------------------------- retry idempotency and conflict
  r = await put(owner, 'v2', '1', 'att-mime', mimeBytes, 'image/png');
  eq('identical retry of committed attachment is 200', 200, r.status);
  eq('identical retry reports alreadyUploaded', true, JSON.parse(r.text).alreadyUploaded);
  const otherBytes = Buffer.alloc(700, 0x42);
  r = await put(owner, 'v2', '1', 'att-mime', otherBytes, 'image/png');
  eq('different bytes under committed id are refused 409', 409, r.status);
  r = await put(owner, 'v2', '1', 'att-second', otherBytes, 'image/png');
  eq('different bytes under a new id are accepted 200', 200, r.status);
  const rev3 = await saveNote(owner, '1', 1, rev2, ['att-mime', 'att-second']);
  eq('two committed rows on note 1', '2', sql(`select count(*) from public.note_attachments where owner_id='${owner.id}' and note_id='1' and deleted_at is null`));

  // ------------------------------------------------------------------------- size boundaries
  r = await put(owner, 'v2', '1', 'att-zero', Buffer.alloc(0));
  check('empty body is refused (not 2xx) and creates no row', r.status >= 400 && countRows(owner.id, 'att-zero') === 0,
    `HTTP ${r.status} rows ${countRows(owner.id, 'att-zero')}`);
  const oneByte = Buffer.from([0x89]);
  r = await put(owner, 'v1', '1', 'att-one', oneByte);
  eq('1-byte upload accepted 200', 200, r.status);
  eq('1-byte row stores size 1', '1|image/png', `${rowJson(owner.id, 'att-one')?.size_bytes}|${rowJson(owner.id, 'att-one')?.mime_type}`);
  const maxBytes = Buffer.alloc(MAX_BYTES, 0x43);
  r = await put(owner, 'v1', '1', 'att-max', maxBytes);
  eq('exactly 10 MiB upload accepted 200', 200, r.status);
  row = rowJson(owner.id, 'att-max');
  eq('exactly 10 MiB row stores full size', `${MAX_BYTES}|image/png`, `${row?.size_bytes}|${row?.mime_type}`);
  const overBytes = Buffer.alloc(MAX_BYTES + 1, 0x44);
  r = await put(owner, 'v1', '1', 'att-over', overBytes);
  eq('10 MiB + 1 byte upload rejected 413', 413, r.status);
  eq('oversize upload creates no row', 0, countRows(owner.id, 'att-over'));

  // ------------------------------------------------------------- partial upload / missing-object repair
  const partialBytes = Buffer.alloc(800, 0x45);
  const partialKey = objectKey(owner, '2', 'att-partial');
  const putStray = await r2Put(partialKey, partialBytes);
  check('partial fixture: stray bytes written directly to R2 without a DB row', putStray.status === 0, putStray.stderr.slice(0, 200));
  r = await put(owner, 'v2', '2', 'att-partial', partialBytes);
  eq('retry after bytes-without-row recovers 200', 200, r.status);
  eq('recovered row exists', 1, countRows(owner.id, 'att-partial'));
  const revA2b = await saveNote(owner, '2', 2, revA2, ['att-partial']);
  r = await get(owner, 'v2', '2', 'att-partial');
  eq('recovered attachment downloads 200', 200, r.status);
  check('recovered attachment bytes match', r.bytes.equals(partialBytes), `len ${r.bytes.length}`);
  const delStray = await r2Delete(objectKey(owner, '1', 'att-mime'));
  check('repair fixture: committed object removed directly from R2', delStray.status === 0, delStray.stderr.slice(0, 200));
  r = await put(owner, 'v2', '1', 'att-mime', mimeBytes);
  eq('retry repairs live row with missing object (200)', 200, r.status);
  r = await get(owner, 'v2', '1', 'att-mime');
  eq('repaired object downloads 200', 200, r.status);
  check('repaired object bytes match', r.bytes.equals(mimeBytes), `len ${r.bytes.length}`);
  eq('repair does not duplicate the row', 1, countRows(owner.id, 'att-mime'));

  // ---------------------------------------------------------------------------- delete lifecycle
  r = await del(owner, 'v2', '1', 'att-second');
  eq('DELETE accepted 200', 200, r.status);
  eq('DELETE reports deleted+confirmed', { deleted: true, confirmed: true, objectKey: objectKey(owner, '1', 'att-second') },
    { deleted: JSON.parse(r.text).deleted, confirmed: JSON.parse(r.text).confirmed, objectKey: JSON.parse(r.text).objectKey });
  row = rowJson(owner.id, 'att-second');
  check('deleted row is soft-deleted, claimed and object-confirmed', row?.deleted && row?.delete_claimed && row?.object_deleted, JSON.stringify(row));
  eq('deleted attachment GET is 404', 404, (await get(owner, 'v2', '1', 'att-second')).status);
  check('deleted attachment object removed from R2', !(await r2Exists(objectKey(owner, '1', 'att-second'))), 'object still present');
  r = await del(owner, 'v2', '1', 'att-second');
  eq('repeated DELETE is idempotent 200', 200, r.status);
  r = await put(owner, 'v2', '1', 'att-second', otherBytes);
  eq('re-upload of retired attachment id is 409', 409, r.status);
  r = await del(other, 'v2', '1', 'att-mime');
  eq('cross-owner DELETE is 404', 404, r.status);
  check('cross-owner DELETE left owner object intact', await r2Exists(objectKey(owner, '1', 'att-mime')), 'object missing');
  const storedBytes = Number(sql(`select coalesce(sum(size_bytes),0) from public.note_attachments where owner_id='${owner.id}' and object_deleted_at is null`));
  const expectedStored = 600 + 1 + MAX_BYTES + 800; // att-mime + att-one + att-max + att-partial; excludes deleted att-second (att-svc is created later)
  eq('quota-relevant stored bytes exclude the confirmed-deleted attachment', expectedStored, storedBytes);

  // -------------------------------------------------- direct RPC role denials as authenticated/anon
  const direct7 = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put`, {
    method: 'POST', headers: userHeaders(owner),
    body: JSON.stringify({ p_note_id: '1', p_attachment_id: 'att-direct7', p_object_key: objectKey(owner, '1', 'att-direct7'), p_mime_type: 'image/png', p_size_bytes: 1, p_provisional: false, p_attachment_type: 'image' }),
  });
  check('direct old 7-arg RPC as authenticated is denied (401/403)', [401, 403].includes(direct7.status) && /42501|permission denied/i.test(direct7.text), `HTTP ${direct7.status} ${direct7.text.slice(0, 160)}`);
  const direct6 = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put`, {
    method: 'POST', headers: userHeaders(owner),
    body: JSON.stringify({ p_note_id: '1', p_attachment_id: 'att-direct6', p_object_key: objectKey(owner, '1', 'att-direct6'), p_mime_type: 'image/png', p_size_bytes: 1, p_attachment_type: 'image' }),
  });
  check('direct old 6-arg RPC as authenticated is denied (401/403)', [401, 403].includes(direct6.status) && /42501|permission denied/i.test(direct6.text), `HTTP ${direct6.status} ${direct6.text.slice(0, 160)}`);
  const directWorker = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put_worker`, {
    method: 'POST', headers: userHeaders(owner),
    body: JSON.stringify({ p_owner_id: owner.id, p_note_id: '1', p_attachment_id: 'att-directw', p_object_key: objectKey(owner, '1', 'att-directw'), p_mime_type: 'image/png', p_size_bytes: 1, p_provisional: false, p_attachment_type: 'image' }),
  });
  check('direct worker RPC as authenticated is denied (401/403)', [401, 403].includes(directWorker.status), `HTTP ${directWorker.status} ${directWorker.text.slice(0, 160)}`);
  const directAnon = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put_worker`, {
    method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_owner_id: owner.id, p_note_id: '1', p_attachment_id: 'att-directa', p_object_key: objectKey(owner, '1', 'att-directa'), p_mime_type: 'image/png', p_size_bytes: 1, p_provisional: false, p_attachment_type: 'image' }),
  });
  check('direct worker RPC as anon is denied (401/403)', [401, 403].includes(directAnon.status), `HTTP ${directAnon.status} ${directAnon.text.slice(0, 160)}`);
  eq('direct RPC denials created no rows', '0',
    sql(`select count(*) from public.note_attachments where owner_id='${owner.id}' and attachment_id in ('att-direct7','att-direct6','att-directw','att-directa')`));

  // ------------------------------------------------------- service_role direct trusted finalization
  const svcBody = {
    p_owner_id: owner.id, p_note_id: '2', p_attachment_id: 'att-svc',
    p_object_key: objectKey(owner, '2', 'att-svc'), p_mime_type: 'IMAGE/WEBP; charset=x',
    p_size_bytes: 9, p_provisional: false, p_attachment_type: 'image',
  };
  let svc = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put_worker`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify(svcBody),
  });
  check('service_role direct trusted RPC accepted', svc.status === 200 || svc.status === 201, `HTTP ${svc.status} ${svc.text.slice(0, 200)}`);
  row = rowJson(owner.id, 'att-svc');
  eq('service_role trusted row has explicit owner, normalized MIME and size', `${owner.id}|image/webp|9`, `${row?.owner_id}|${row?.mime_type}|${row?.size_bytes}`);
  svc = await http(`${API}/rest/v1/rpc/finalize_note_attachment_put_worker`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ ...svcBody, p_attachment_id: 'att-svc-badkey', p_object_key: objectKey(owner, '2', 'someone-else') }),
  });
  check('service_role trusted RPC rejects object key outside owner namespace', svc.status >= 400 && /object_key does not match owner namespace/.test(svc.text),
    `HTTP ${svc.status} ${svc.text.slice(0, 160)}`);
  eq('bad-key trusted RPC created no row', 0, countRows(owner.id, 'att-svc-badkey'));

  // ------------------------------------------------------------------------- final state summary
  const ownerRows = Number(sql(`select count(*) from public.note_attachments where owner_id='${owner.id}'`));
  console.log(`owner attachment rows after matrix: ${ownerRows}`);
  eq('other account still has zero attachment rows', 0,
    Number(sql(`select count(*) from public.note_attachments where owner_id='${other.id}'`)));
}

try {
  await main();
} catch (error) {
  failures.push(`unexpected error: ${error.message}`);
  console.error(`FAIL unexpected error: ${error.stack}`);
} finally {
  // Cleanup: delete each disposable account through the real Worker, then drop our leftover fences.
  for (const user of users) {
    try {
      await signIn(user);
      const deletion = await http(`${WORKER}/v1/account`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` },
      });
      console.log(`cleanup ${user.label}: DELETE /v1/account -> ${deletion.status}`);
      if (deletion.status >= 400) {
        console.error(`cleanup ${user.label} body: ${deletion.text.slice(0, 200)}`);
        failures.push(`cleanup failed for ${user.label}`);
      }
    } catch (error) {
      console.error(`cleanup ${user.label} error: ${error.message}`);
      failures.push(`cleanup error for ${user.label}`);
    }
  }
  if (users.length) {
    const ids = users.map((u) => `'${u.id}'`).join(',');
    try {
      sql(`begin;
        select notelikeus_internal.begin_sync_mutation();
        delete from public.account_deletion_requests where owner_id in (${ids});
        select notelikeus_internal.end_sync_mutation();
        commit;`);
    } catch (error) {
      console.error(`cleanup queue rows error: ${error.message}`);
    }
    const remaining = Number(sql(`select count(*) from auth.users where id in (${ids})`));
    console.log(`cleanup: synthetic auth users remaining = ${remaining}`);
    if (remaining !== 0) failures.push('synthetic auth users remaining after cleanup');
  }
}

console.log(`\nWorker/DB trust matrix: ${checks - failures.length}/${checks} checks passed, ${failures.length} failure(s)`);
if (failures.length) {
  console.log(`failures: ${failures.join('; ')}`);
  process.exitCode = 1;
}

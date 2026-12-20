// Compatibility-matrix smoke for one Worker build against one DB state.
// Env: STACK_ENV (default /mnt/dev-data/archive/notelikeus-p4bt/stack.env), WORKER_URL, EXPECT=full|fallback|denied,
//      R2_CHECK_DIR (optional: wrangler local state dir to inspect objects on denial).
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = Object.fromEntries(
  readFileSync(process.env.STACK_ENV ?? '/mnt/dev-data/archive/notelikeus-p4bt/stack.env', 'utf8')
    .split('\n').filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const API = env.API_URL;
const ANON = env.ANON_KEY;
const SVC = env.SERVICE_ROLE_KEY;
const WORKER = process.env.WORKER_URL ?? env.WORKER_URL ?? 'http://127.0.0.1:8787';
const EXPECT = process.env.EXPECT ?? 'full';
const LABEL = process.env.SMOKE_LABEL ?? EXPECT;
const CONTAINER = 'supabase_db_notelikeus-p4bt';
const WRANGLER = '/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler';
const BUCKET = 'notelikeus-attachments-dev';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const failures = [];
let checks = 0;
function check(name, passed, detail = '') {
  checks += 1;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${!passed && detail ? ` => ${detail}` : ''}`);
  if (!passed) failures.push(name);
}
function sql(q) {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qtA', '-c', q], { encoding: 'utf8' }).trim();
}
async function http(url, opts) {
  const res = await fetch(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString('utf8') };
}
function r2InDir(dir, args) {
  return new Promise((resolve) => {
    const child = spawn(WRANGLER, ['r2', 'object', ...args, '--local'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => resolve({ status: -1, stderr: String(e) }));
    child.on('close', (status) => resolve({ status, stderr: err }));
  });
}
async function r2Exists(dir, key) {
  const file = join(mkdtempSync(join(tmpdir(), 'p4bt-smoke-')), 'obj');
  return (await r2InDir(dir, ['get', `${BUCKET}/${key}`, '--file', file])).status === 0;
}
const adminHeaders = { apikey: SVC, Authorization: `Bearer ${SVC}`, 'Content-Type': 'application/json' };
const users = [];
async function createUser(label) {
  const email = `p4bt-smoke-${label}-${randomUUID()}@notelikeus.test`;
  const password = randomBytes(24).toString('hex');
  const created = await http(`${API}/auth/v1/admin/users`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (created.status !== 200) throw new Error(`create ${label}: HTTP ${created.status}`);
  const user = { label, id: JSON.parse(created.text).id, email, password, token: null };
  users.push(user);
  await signIn(user);
  return user;
}
async function signIn(user) {
  const session = await http(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  user.token = JSON.parse(session.text).access_token;
  if (!user.token) throw new Error(`sign in ${user.label}: no token`);
}
const noteId = '7';
const attId = 'smoke-att';
const objectKey = (user) => `owners/${user.id}/notes/${noteId}/${attId}`;
async function put(user, bytes, contentType = 'image/png') {
  return http(`${WORKER}/v1/attachments/${noteId}/${attId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': contentType, 'X-Content-SHA256': sha256(bytes) },
    body: bytes,
  });
}
const get = (user) => http(`${WORKER}/v1/attachments/${noteId}/${attId}`, { headers: { Authorization: `Bearer ${user.token}` } });
const del = (user) => http(`${WORKER}/v1/attachments/${noteId}/${attId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` } });

try {
  const owner = await createUser('owner');
  const other = EXPECT === 'full' ? await createUser('other') : null;
  for (const u of [owner, other].filter(Boolean)) {
    const saved = await http(`${API}/rest/v1/rpc/apply_note_change`, {
      method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_note_id: noteId, p_local_id: Number(noteId), p_base_revision: null, p_title: 'smoke', p_content: 'x',
        p_client_timestamp: Date.now(), p_color: 1, p_is_pinned: false, p_is_archived: false,
        p_is_trashed: false, p_position: 0, p_reminder_timestamp: null, p_labels: [], p_checklist: [],
      }),
    });
    if (saved.status !== 200) throw new Error(`${u.label}: save note HTTP ${saved.status} ${saved.text.slice(0, 120)}`);
  }
  const bytes = Buffer.alloc(100, 0x51);
  const putRes = await put(owner, bytes);
  console.log(`[${LABEL}] PUT -> HTTP ${putRes.status} ${putRes.text.slice(0, 200)}`);
  const rowCount = Number(sql(`select count(*) from public.note_attachments where owner_id='${owner.id}' and attachment_id='${attId}'`));
  const rowMeta = sql(`select coalesce(size_bytes::text || '|' || mime_type || '|' || owner_id::text, '') from public.note_attachments where owner_id='${owner.id}' and attachment_id='${attId}'`);
  console.log(`[${LABEL}] DB row count=${rowCount} meta=${rowMeta || '(none)'}`);
  if (process.env.R2_CHECK_DIR) {
    const present = await r2Exists(process.env.R2_CHECK_DIR, objectKey(owner));
    console.log(`[${LABEL}] R2 object present=${present}`);
  }

  if (EXPECT === 'denied') {
    check(`${LABEL}: upload is refused (not 2xx)`, putRes.status >= 400, `HTTP ${putRes.status}`);
    check(`${LABEL}: refusal is a permission/configuration failure`, [401, 403, 503].includes(putRes.status), `HTTP ${putRes.status}`);
    check(`${LABEL}: no attachment row was created`, rowCount === 0, `rows=${rowCount}`);
  } else {
    check(`${LABEL}: upload accepted 200`, putRes.status === 200, `HTTP ${putRes.status} ${putRes.text.slice(0, 200)}`);
    const body = JSON.parse(putRes.text);
    check(`${LABEL}: response carries real size and normalized MIME`,
      body.sizeBytes === 100 && body.mimeType === 'image/png' && body.objectKey === objectKey(owner),
      JSON.stringify(body));
    check(`${LABEL}: DB row has real bytes, MIME and owner`, rowMeta === `100|image/png|${owner.id}`, rowMeta);
    const got = await get(owner);
    check(`${LABEL}: GET returns 200 with identical bytes`, got.status === 200 && got.bytes.equals(bytes), `HTTP ${got.status} len=${got.bytes.length}`);
    const retry = await put(owner, bytes);
    check(`${LABEL}: identical retry is 200 alreadyUploaded`, retry.status === 200 && JSON.parse(retry.text).alreadyUploaded === true,
      `HTTP ${retry.status} ${retry.text.slice(0, 160)}`);
    const conflict = await put(owner, Buffer.alloc(101, 0x52));
    check(`${LABEL}: different bytes under same id is 409`, conflict.status === 409, `HTTP ${conflict.status}`);
    if (other) {
      const cross = await http(`${WORKER}/v1/attachments/${noteId}/${attId}`, { headers: { Authorization: `Bearer ${other.token}` } });
      check(`${LABEL}: cross-owner GET is 404`, cross.status === 404, `HTTP ${cross.status}`);
      const crossDel = await http(`${WORKER}/v1/attachments/${noteId}/${attId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${other.token}` } });
      check(`${LABEL}: cross-owner DELETE is 404`, crossDel.status === 404, `HTTP ${crossDel.status}`);
    }
    const deleted = await del(owner);
    check(`${LABEL}: DELETE accepted 200 confirmed`, deleted.status === 200 && JSON.parse(deleted.text).deleted === true && JSON.parse(deleted.text).confirmed === true,
      `HTTP ${deleted.status} ${deleted.text.slice(0, 160)}`);
    check(`${LABEL}: GET after delete is 404`, (await get(owner)).status === 404, 'GET did not 404');
    const reupload = await put(owner, bytes);
    check(`${LABEL}: re-upload of retired id is 409`, reupload.status === 409, `HTTP ${reupload.status}`);
  }
} catch (error) {
  failures.push(`unexpected: ${error.message}`);
  console.error(`FAIL unexpected: ${error.stack}`);
} finally {
  for (const user of users) {
    try {
      await signIn(user);
      const deletion = await http(`${WORKER}/v1/account`, { method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` } });
      console.log(`[${LABEL}] cleanup ${user.label}: DELETE /v1/account -> ${deletion.status}`);
    } catch (error) {
      console.log(`[${LABEL}] cleanup ${user.label} error: ${error.message}`);
    }
  }
  for (const u of users) {
    try {
      sql(`begin;
        select notelikeus_internal.begin_sync_mutation();
        select public.present_wipe_generation(coalesce((select wipe_generation from public.account_sync_state where owner_id='${u.id}'),0));
        delete from public.note_attachments where owner_id='${u.id}';
        delete from public.notes where owner_id='${u.id}';
        delete from public.note_tombstones where owner_id='${u.id}';
        delete from public.sync_meta where owner_id='${u.id}';
        delete from public.account_sync_state where owner_id='${u.id}';
        delete from public.account_deletion_requests where owner_id='${u.id}';
        delete from auth.users where id='${u.id}';
        select notelikeus_internal.end_sync_mutation();
        commit;`);
    } catch (error) {
      console.error(`fallback cleanup error for ${u.label}: ${error.message}`);
    }
  }
}
console.log(`\n[${LABEL}] Worker smoke: ${checks - failures.length}/${checks} passed, ${failures.length} failure(s)`);
if (failures.length) { console.log(`failures: ${failures.join('; ')}`); process.exitCode = 1; }

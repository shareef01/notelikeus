// Fail-closed checks for DB-02 trusted finalization: new Worker without a service-role key, and
// with a wrong-role key (anon key placed in SUPABASE_SERVICE_ROLE_KEY), against the migrated DB.
// Both must answer 503 and create no attachment row. Uses synthetic accounts on the disposable stack.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ENV_FILE = '/mnt/dev-data/archive/notelikeus-p4bt/stack.env';
const env = Object.fromEntries(
  readFileSync(ENV_FILE, 'utf8').split('\n').filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const API = env.API_URL;
const ANON = env.ANON_KEY;
const SVC = env.SERVICE_ROLE_KEY;
const MAIN_WORKER = env.WORKER_URL ?? 'http://127.0.0.1:8787';
const CONTAINER = 'supabase_db_notelikeus-p4bt';
const WRANGLER = '/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler';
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
  const res = await fetch(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  return { status: res.status, text };
}
async function waitReady(port, workerDir, logFile) {
  const fd = await import('node:fs').then((m) => m.openSync(logFile, 'a'));
  const child = spawn(WRANGLER, ['dev', '--port', String(port), '--ip', '127.0.0.1'], {
    cwd: workerDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', fd, fd],
  });
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/account`, { signal: AbortSignal.timeout(1000) });
      if (res.status === 405) return child;
    } catch { /* still starting */ }
  }
  child.kill('SIGTERM');
  throw new Error(`worker on ${port} did not become ready (see ${logFile})`);
}

const users = [];
try {
  // Synthetic user + note.
  const email = `p4bt-keycheck-${randomUUID()}@notelikeus.test`;
  const password = randomBytes(24).toString('hex');
  const created = await http(`${API}/auth/v1/admin/users`, {
    method: 'POST', headers: { apikey: SVC, Authorization: `Bearer ${SVC}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (created.status !== 200) throw new Error(`create user: HTTP ${created.status}`);
  const uid = JSON.parse(created.text).id;
  users.push(uid);
  const session = await http(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const token = JSON.parse(session.text).access_token;
  const userHeaders = { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  await http(`${API}/rest/v1/rpc/apply_note_change`, {
    method: 'POST', headers: userHeaders,
    body: JSON.stringify({
      p_note_id: '1', p_local_id: 1, p_base_revision: null, p_title: 'keycheck', p_content: 'x',
      p_client_timestamp: Date.now(), p_color: 1, p_is_pinned: false, p_is_archived: false,
      p_is_trashed: false, p_position: 0, p_reminder_timestamp: null, p_labels: [], p_checklist: [],
    }),
  });
  const body = Buffer.alloc(64, 0x5a);
  const sha = sha256(body);
  const put = (port, attId) => http(`http://127.0.0.1:${port}/v2/attachments/1/${attId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png', 'X-Content-SHA256': sha },
    body,
  });

  // Variant 1: no service-role key at all.
  const noKeyLog = '/mnt/dev-data/archive/notelikeus-p4bt/logs/worker-nokey.log';
  const wrongKeyLog = '/mnt/dev-data/archive/notelikeus-p4bt/logs/worker-wrongkey.log';
  writeFileSync(noKeyLog, '');
  writeFileSync(wrongKeyLog, '');
  const noKey = await waitReady(8790, '/mnt/dev-data/archive/notelikeus-p4bt/worker-nokey', noKeyLog);
  try {
    const r = await put(8790, 'att-nokey');
    check('Worker without service-role key answers 503 on upload', r.status === 503, `HTTP ${r.status} ${r.text.slice(0, 240)}`);
    check('503 names SUPABASE_SERVICE_ROLE_KEY (fail closed, not silent legacy fallback)', /SUPABASE_SERVICE_ROLE_KEY/.test(r.text), r.text.slice(0, 240));
    check('no-service-key upload creates no DB row', sql(`select count(*) from public.note_attachments where owner_id='${uid}' and attachment_id='att-nokey'`) === '0', 'row created');
  } finally {
    noKey.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
  }

  // Variant 2: anon key in the service-role slot (wrong role).
  const wrongKey = await waitReady(8791, '/mnt/dev-data/archive/notelikeus-p4bt/worker-wrongkey', wrongKeyLog);
  try {
    const r = await put(8791, 'att-wrongkey');
    check('Worker with anon key in SUPABASE_SERVICE_ROLE_KEY answers 503 on upload', r.status === 503, `HTTP ${r.status} ${r.text.slice(0, 240)}`);
    check('wrong-role 503 names SUPABASE_SERVICE_ROLE_KEY (no user-token fallback on migrated DB)', /SUPABASE_SERVICE_ROLE_KEY/.test(r.text), r.text.slice(0, 240));
    check('wrong-role upload creates no DB row', sql(`select count(*) from public.note_attachments where owner_id='${uid}' and attachment_id='att-wrongkey'`) === '0', 'row created');
  } finally {
    wrongKey.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
  }

  // Positive control: the real Worker (with service key) still accepts an upload for the same note.
  const okBody = Buffer.alloc(48, 0x6b);
  const ok = await http(`${MAIN_WORKER}/v2/attachments/1/att-positive`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png', 'X-Content-SHA256': sha256(okBody) },
    body: okBody,
  });
  check('positive control: main Worker with service key accepts upload 200', ok.status === 200, `HTTP ${ok.status} ${ok.text.slice(0, 200)}`);
  check('positive control row exists with real bytes', sql(`select size_bytes from public.note_attachments where owner_id='${uid}' and attachment_id='att-positive'`) === '48', 'row missing/wrong size');

  // Cleanup through the real Worker.
  const deletion = await http(`${MAIN_WORKER}/v1/account`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  check('cleanup: main Worker account deletion 200', deletion.status === 200, `HTTP ${deletion.status} ${deletion.text.slice(0, 200)}`);
  sql(`begin;
    select notelikeus_internal.begin_sync_mutation();
    delete from public.account_deletion_requests where owner_id='${uid}';
    select notelikeus_internal.end_sync_mutation();
    commit;`);
  check('cleanup: synthetic auth user removed', sql(`select count(*) from auth.users where id='${uid}'`) === '0', 'user remains');
} catch (error) {
  failures.push(`unexpected: ${error.message}`);
  console.error(`FAIL unexpected: ${error.stack}`);
} finally {
  for (const uid of users) {
    try {
      sql(`begin;
        select notelikeus_internal.begin_sync_mutation();
        select public.present_wipe_generation(coalesce((select wipe_generation from public.account_sync_state where owner_id='${uid}'),0));
        delete from public.note_attachments where owner_id='${uid}';
        delete from public.notes where owner_id='${uid}';
        delete from public.note_tombstones where owner_id='${uid}';
        delete from public.sync_meta where owner_id='${uid}';
        delete from public.account_sync_state where owner_id='${uid}';
        delete from public.account_deletion_requests where owner_id='${uid}';
        delete from auth.users where id='${uid}';
        select notelikeus_internal.end_sync_mutation();
        commit;`);
    } catch (error) {
      console.error(`fallback cleanup error: ${error.message}`);
    }
  }
}
console.log(`\nWorker key fail-closed checks: ${checks - failures.length}/${checks} passed, ${failures.length} failure(s)`);
if (failures.length) {
  console.log(`failures: ${failures.join('; ')}`);
  process.exitCode = 1;
}

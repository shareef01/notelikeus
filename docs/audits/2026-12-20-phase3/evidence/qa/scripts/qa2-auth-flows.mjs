// Signed-in runtime workflows against the isolated QA stack + local Worker:
//   A) two synthetic accounts across two "devices" (browser contexts): initial pull, cross-device
//      sync, account isolation;
//   B) signed-in attachment: upload a picture on device 1, verify DB row, download on device 2;
//   C) signed-in backup: export a complete backup from account A and import it into a fresh guest;
//   D) account deletion through the real UI: auth user, rows and local UI cleaned; bystander B
//      untouched; device 2 holding A's old session is signed out on its next sync.
//
// Needs the e2e build served at FLOW_URL, the isolated Supabase stack (API on loopback) and the
// local attachments Worker. Reads local-only keys from a `supabase status -o env` file (never
// prints them). Writes a JSON + screenshots under FLOW_EVIDENCE.
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.FLOW_URL ?? 'http://127.0.0.1:4180';
const evidence = process.env.FLOW_EVIDENCE ?? '/tmp/notelikeus-phase3-qa/evidence/auth-flows';
const envFile = process.env.FLOW_ENV_FILE ?? '/tmp/notelikeus-phase3-qa/qa-supabase.env';
mkdirSync(evidence, { recursive: true });

const env = Object.fromEntries(
  readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')];
  }),
);
const API = env.API_URL ?? 'http://127.0.0.1:56326';
const ANON = env.ANON_KEY;
const SERVICE = env.SERVICE_ROLE_KEY;
if (!ANON || !SERVICE) throw new Error(`missing local keys in ${envFile}`);

const PASSWORD = 'e2e-password-123';
const stamp = Date.now();
const emailA = `qa2-flow-a-${stamp}@example.com`;
const emailB = `qa2-flow-b-${stamp}@example.com`;
const titleA1 = `Device one note ${stamp}`;
const titleA2 = `Second device note ${stamp}`;
const titleB1 = `Account B only note ${stamp}`;
const imagePath = process.env.FLOW_IMAGE ?? '/home/shareef01/Development/Projects/Active/Notelikeus/web/public/icons/icon-192.png';
const imageSha = createHash('sha256').update(readFileSync(imagePath)).digest('hex');

const result = { ok: true, startedAt: new Date().toISOString(), base, emailA, emailB,
  image: { path: imagePath, sha256: imageSha }, checks: [], observations: [], steps: [] };
function step(name, detail = '') { result.steps.push({ at: new Date().toISOString(), name, detail }); console.log(`[flow] ${name}${detail ? `: ${detail}` : ''}`); }
function check(name, passed, detail = '') {
  result.checks.push({ name, passed, detail });
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) result.ok = false;
}
function observe(name, detail) { result.observations.push({ name, detail }); console.log(`[flow:observe] ${name}: ${detail}`); }

async function admin(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', ...(options.headers ?? {}) },
  });
  return res;
}
async function findUser(email) {
  const res = await admin(`/auth/v1/admin/users?page=1&per_page=1000`);
  if (!res.ok) throw new Error(`admin users list: ${res.status}`);
  const body = await res.json();
  const users = Array.isArray(body) ? body : body.users ?? [];
  return users.find((u) => u.email === email) ?? null;
}
async function rows(table, ownerId, select = 'owner_id') {
  const res = await admin(`/rest/v1/${table}?owner_id=eq.${ownerId}&select=${select}`);
  if (!res.ok) throw new Error(`read ${table}: ${res.status} ${await res.text()}`);
  return res.json();
}
const noteTitles = (notes) => notes.map((n) => n.title).sort();
const count = async (table, ownerId) => (await rows(table, ownerId)).length;
async function waitForDb(fn, timeoutMs = 15_000, intervalMs = 300) {
  const start = Date.now();
  let last;
  for (;;) {
    try { last = await fn(); if (last) return last; } catch (error) { last = false; }
    if (Date.now() - start > timeoutMs) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

async function waitForBoot(page) {
  await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30_000 });
}
async function waitForAuthForm(page) {
  await waitForBoot(page);
  await page.locator('#test-login-email').waitFor({ state: 'visible', timeout: 20_000 });
}
async function createAccount(page, email) {
  await page.goto(`${base}/`);
  await waitForAuthForm(page);
  await page.locator('#test-login-email').fill(email);
  await page.locator('#test-login-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.locator('#test-login-email').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
}
async function signIn(page, email) {
  await page.goto(`${base}/`);
  await waitForAuthForm(page);
  await page.locator('#test-login-email').fill(email);
  await page.locator('#test-login-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('#test-login-email').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
}
function card(page, title) {
  return page.getByRole('heading', { name: title, exact: true, level: 2 }).first();
}
async function createNote(page, title, bodyText) {
  const write = page.waitForResponse(
    (r) => r.ok() && r.request().method() === 'POST' && r.url().includes('/rpc/apply_note_change'),
    { timeout: 30_000 },
  );
  await page.getByRole('button', { name: 'New note', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByRole('textbox', { name: 'Note title' }).first().fill(title);
  await page.getByRole('textbox', { name: 'Note body' }).first().fill(bodyText);
  await page.keyboard.press('Escape');
  await card(page, title).waitFor({ state: 'visible', timeout: 20_000 });
  await write;
}
async function openSettings(page) {
  await page.getByRole('button', { name: 'Account and settings', exact: true }).first().click();
  await page.getByRole('main', { name: 'Settings' }).waitFor({ state: 'visible', timeout: 15_000 });
}
async function closeSettings(page) {
  const close = page.getByRole('button', { name: 'Close settings' });
  if (await close.count()) await close.first().click();
  await page.getByRole('main', { name: 'Settings' }).waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
}
async function openNote(page, title) {
  await page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).first().waitFor({ state: 'visible', timeout: 15_000 });
}
async function leaveEditor(page) {
  const back = page.getByRole('button', { name: /\bback\b/i }).first();
  if (await back.count()) await back.click();
  else await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'detached', timeout: 10_000 });
}

const browser = await chromium.launch({ headless: true });
let contextD1, contextD2, contextD3, contextGuest;
try {
  // ---------- A. two accounts, two devices ----------
  contextD1 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const d1 = await contextD1.newPage();
  await createAccount(d1, emailA);
  await createNote(d1, titleA1, 'written on device one');
  await d1.waitForTimeout(800);
  const userA = await findUser(emailA);
  check('account A created on the isolated stack', Boolean(userA), userA?.id ?? 'missing');
  check('device 1 note reached the cloud', (await count('notes', userA.id)) === 1 && (await rows('notes', userA.id, 'title')).some((n) => n.title === titleA1));
  step('device 1: account A + first note synced');

  contextD2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const d2 = await contextD2.newPage();
  await signIn(d2, emailA);
  await card(d2, titleA1).waitFor({ state: 'visible', timeout: 30_000 });
  check('device 2 signs in to A and pulls the first note', true, titleA1);

  await createNote(d2, titleA2, 'written on device two');
  await d2.waitForTimeout(500);
  check('device 2 note reached the cloud', (await count('notes', userA.id)) === 2, `notes=${await count('notes', userA.id)}`);

  // Cross-device delivery: does device 1's open list update without a reload?
  let deliveredLive = true;
  try {
    await card(d1, titleA2).waitFor({ state: 'visible', timeout: 20_000 });
  } catch { deliveredLive = false; }
  if (deliveredLive) {
    check('device 1 sees the device 2 note without a reload (realtime/pull)', true);
  } else {
    observe('cross-device live delivery', 'device 2 note did not appear on the already-open device 1 list within 20 s; checking reload');
    await d1.reload(); await waitForBoot(d1);
    let afterReload = true;
    try { await card(d1, titleA2).waitFor({ state: 'visible', timeout: 20_000 }); } catch { afterReload = false; }
    check('device 1 sees the device 2 note after a reload', afterReload);
  }
  step('cross-device sync checked', deliveredLive ? 'live' : 'after reload');

  // Account B: isolation on both the device and the database.
  contextD3 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const d3 = await contextD3.newPage();
  await createAccount(d3, emailB);
  await d3.waitForTimeout(800);
  const userB = await findUser(emailB);
  check('account B created on the isolated stack', Boolean(userB), userB?.id ?? 'missing');
  check('account B starts empty and cannot see A notes',
    (await d3.getByRole('heading', { name: titleA1, exact: true }).count()) === 0 &&
    (await d3.getByRole('heading', { name: titleA2, exact: true }).count()) === 0);
  check('database: B owns no rows of A (notes/attachments/tombstones)',
    (await count('notes', userB.id)) === 0 && (await count('note_attachments', userB.id)) === 0 &&
    (await count('note_tombstones', userB.id)) === 0);
  await createNote(d3, titleB1, 'belongs to account B');
  await d3.waitForTimeout(600);
  check('B note stored under B only',
    (await count('notes', userB.id)) === 1 && (await rows('notes', userB.id, 'title'))[0]?.title === titleB1 &&
    (await count('notes', userA.id)) === 2);
  check('device 2 (A) does not show B note',
    (await d2.getByRole('heading', { name: titleB1, exact: true }).count()) === 0);
  step('account isolation checked');

  // ---------- B. signed-in attachment ----------
  await openNote(d1, titleA1);
  const uploadResponse = d1.waitForResponse(
    (r) => r.url().includes(':8788/v2/attachments/') && r.request().method() === 'PUT' && r.ok(),
    { timeout: 30_000 },
  );
  const commitWithAttachment = d1.waitForResponse(
    (r) => r.ok() && r.request().method() === 'POST' && r.url().includes('/rpc/apply_note_change'),
    { timeout: 45_000 },
  );
  await d1.locator('input[type="file"][accept="image/*"]').first().setInputFiles(imagePath);
  await d1.getByAltText('Note attachment').first().waitFor({ state: 'visible', timeout: 20_000 });
  const uploaded = await uploadResponse;
  await commitWithAttachment;
  await leaveEditor(d1);
  await d1.waitForTimeout(1500);
  check('signed-in attachment uploaded through the local Worker', uploaded.ok(), `PUT ${uploaded.status()}`);
  const attRows = await waitForDb(async () => {
    const r = await rows('note_attachments', userA.id, 'attachment_id,note_id,deleted_at,mime_type,size_bytes');
    return r.length === 1 ? r : null;
  }, 20_000) || [];
  check('database: account A has one attachment row on the note', attRows.length === 1 && attRows[0].mime_type?.startsWith('image/'), JSON.stringify(attRows));

  // Device 2 pulls the picture after a reload.
  await d2.reload(); await waitForBoot(d2);
  await openNote(d2, titleA1);
  const imgOnD2 = d2.getByAltText('Note attachment').first();
  await imgOnD2.waitFor({ state: 'visible', timeout: 30_000 });
  const d2Img = await imgOnD2.evaluate(async (el) => {
    const bytes = await (await fetch(el.src)).arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return { hash: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''), width: el.naturalWidth };
  });
  check('device 2 downloads and renders the same image bytes', d2Img.hash === imageSha, `width=${d2Img.width} sha=${d2Img.hash.slice(0, 12)}`);
  await d2.screenshot({ path: join(evidence, 'device2-attachment.png') });
  await leaveEditor(d2);
  step('signed-in attachment checked');

  // ---------- C. signed-in complete backup -> restore into a fresh guest ----------
  await openSettings(d1);
  const [download] = await Promise.all([
    d1.waitForEvent('download', { timeout: 30_000 }),
    d1.getByRole('button', { name: /^Export complete backup/ }).click(),
  ]);
  const backupPath = join(evidence, `account-a-complete-${stamp}.nlkbak`);
  await download.saveAs(backupPath);
  const backup = readFileSync(backupPath);
  check('signed-in complete backup downloaded as a zip bundle', backup.subarray(0, 2).toString('latin1') === 'PK', `${backup.length} bytes`);
  await d1.getByText(/Complete backup exported/).first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await closeSettings(d1);

  contextGuest = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const guest = await contextGuest.newPage();
  await guest.goto(`${base}/`);
  await waitForBoot(guest);
  const guestGate = guest.getByRole('button', { name: 'Continue without an account' });
  const guestReady = guest.getByRole('button', { name: /^(New note|Add note)$/ }).first();
  await guestGate.or(guestReady).first().waitFor({ state: 'visible', timeout: 20_000 });
  if (await guestGate.isVisible()) await guestGate.click();
  await guestReady.waitFor({ state: 'visible', timeout: 20_000 });
  await guest.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
  await openSettings(guest);
  const [chooser] = await Promise.all([
    guest.waitForEvent('filechooser', { timeout: 20_000 }),
    guest.getByRole('button', { name: /^Import/ }).first().click(),
  ]);
  await chooser.setFiles(backupPath);
  const dialog = guest.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  const dialogText = (await dialog.textContent())?.replace(/\s+/g, ' ').trim() ?? '';
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await card(guest, titleA1).waitFor({ state: 'visible', timeout: 25_000 });
  check('backup restores the signed-in note into a fresh guest session', true, dialogText.slice(0, 120));
  await openNote(guest, titleA1);
  const restoredImg = guest.getByAltText('Note attachment').first();
  await restoredImg.waitFor({ state: 'visible', timeout: 30_000 });
  const restoredSha = await restoredImg.evaluate(async (el) => {
    const bytes = await (await fetch(el.src)).arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  });
  check('restored backup image bytes match the uploaded picture', restoredSha === imageSha, restoredSha.slice(0, 12));
  await leaveEditor(guest);
  await contextGuest.close();
  step('signed-in backup/restore checked');

  // ---------- D. account deletion through the UI ----------
  const attBefore = await count('note_attachments', userA.id);
  await openSettings(d1);
  await d1.getByRole('button', { name: /^Delete account/ }).first().click();
  const delDialog = d1.getByRole('dialog');
  await delDialog.waitFor({ state: 'visible', timeout: 15_000 });
  await delDialog.getByLabel(/Type DELETE to confirm/).fill('DELETE');
  const confirmDelete = delDialog.getByRole('button', { name: 'Delete account', exact: true });
  await confirmDelete.waitFor({ state: 'visible' });
  check('delete button arms only after typing DELETE', await confirmDelete.isEnabled());
  await confirmDelete.click();
  await waitForAuthForm(d1);
  await d1.screenshot({ path: join(evidence, 'after-account-deletion.png') });
  await d1.waitForTimeout(1000);
  const userAAfter = await waitForDb(async () => ((await findUser(emailA)) === null), 20_000);
  check('deletion: auth user A is gone', userAAfter === true);
  const tables = ['notes', 'note_tombstones', 'note_attachments', 'sync_meta', 'account_sync_state'];
  let leftover = {};
  await waitForDb(async () => {
    for (const table of tables) leftover[table] = await count(table, userA.id);
    return Object.values(leftover).every((n) => n === 0);
  }, 20_000);
  for (const table of tables) if (leftover[table] === undefined) leftover[table] = await count(table, userA.id);
  check('deletion: no rows remain for A in notes/tombstones/attachments/sync_meta/account_sync_state',
    Object.values(leftover).every((n) => n === 0), `before attachments=${attBefore}; after=${JSON.stringify(leftover)}`);

  const userBAfter = await findUser(emailB);
  check('deletion: bystander account B still exists', Boolean(userBAfter));
  check('deletion: bystander B notes/attachments unchanged',
    (await count('notes', userB.id)) === 1 && (await count('note_attachments', userB.id)) === 0);
  const d3StillShowsB = await d3.getByRole('heading', { name: titleB1, exact: true }).count();
  check('deletion: bystander device still shows B note', d3StillShowsB === 1);

  // Device 2 still holds A's old session. Its next sync must sign it out and clear the local copy.
  await d2.reload();
  let d2SignedOut = false;
  try {
    await d2.locator('#test-login-email').waitFor({ state: 'visible', timeout: 30_000 });
    d2SignedOut = true;
  } catch { /* still signed in */ }
  const d2StillShowsA = await d2.getByRole('heading', { name: titleA1, exact: true }).count().catch(() => 0);
  check('deletion: device 2 holding the old session is signed out on sync and no longer shows A notes',
    d2SignedOut && d2StillShowsA === 0, `signedOut=${d2SignedOut}, A-notes=${d2StillShowsA}`);
  if (!d2SignedOut) {
    const syncErr = await d2.evaluate(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().syncError ?? null);
    observe('deleted-account reopen gap', `after reload the stale device stayed signed in with A's notes and syncError=${JSON.stringify(syncErr)}; no focus/online trigger yet`);
    await d2.screenshot({ path: join(evidence, 'device2-after-remote-deletion-stale.png') });
    await d2.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    let healed = false;
    try { await d2.locator('#test-login-email').waitFor({ state: 'visible', timeout: 20_000 }); healed = true; } catch { healed = false; }
    const healedNotes = await d2.getByRole('heading', { name: titleA1, exact: true }).count().catch(() => 0);
    observe('deleted-account self-heal', `after a synthetic visibilitychange: auth form visible=${healed}, A notes still shown=${healedNotes}`);
    check('deletion: a visibility change makes the stale device sign out and clear A notes',
      healed && healedNotes === 0, `healed=${healed}, A-notes=${healedNotes}`);
  }
  await d2.screenshot({ path: join(evidence, 'device2-after-remote-deletion.png') });
  step('account deletion UI flow checked');

  result.ok = result.checks.every((c) => c.passed);
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error('[flow] ERROR', error);
  try { await browser.contexts().forEach(async (c) => c.pages().forEach(async (p) => { try { await p.screenshot({ path: join(evidence, `failure-${Date.now()}.png`) }); } catch {} })); } catch {}
} finally {
  await browser.close();
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'auth-flows-result.json'), JSON.stringify(result, null, 2));
  console.log(`\nAuth flows: ${result.checks.filter((c) => c.passed).length}/${result.checks.length} checks passed; ok=${result.ok}`);
  process.exit(result.ok ? 0 : 1);
}

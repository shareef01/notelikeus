// Phase 3 F11 runtime lanes on the real web app + isolated QA stack + local Worker.
//
// Faults are injected through the e2e-only product hook window.__NOTELIKEUS_TEST_FAULTS__
// (exposed strictly in `vite build --mode e2e`). The hook is armed on the live page before the
// account is deleted on device 1, so the app's own detected-NL003 cleanup path (realtime baseline /
// reconcile on `online`) consumes it; reloads then exercise the durable pending-marker path.
//
// Lanes:
//  A. Deleted-account clear failure: fail-closed hide, blocking Retry state, owner-only pending
//     marker, no raw NL003, Retry clears and signs out, marker/local rows gone, reload is a no-op.
//  B. Pending-attachment clear failure: notes owner clear succeeds while staged attachments fail;
//     blocking Retry state persists; Retry completes.
//  C. Reload while a cleanup is still pending: fails closed and finishes the removal (no note
//     resurrection, no raw error, success notice).
//  D. A -> B switch while A's delayed cleanup is in flight (two tabs, shared browser state):
//     B's session/notes/realtime stay untouched; A's rows and marker are removed under A only.
//
// Uses only synthetic @example.com accounts on the isolated p4qa stack; never production/owner data.
// Run: FLOW_URL=http://127.0.0.1:4173 FLOW_EVIDENCE=... node qa3-f11-cleanup.mjs
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.FLOW_URL ?? 'http://127.0.0.1:4173';
const evidence = process.env.FLOW_EVIDENCE ?? '/tmp/notelikeus-phase4-qa/evidence/f11-cleanup';
const envFile = process.env.FLOW_ENV_FILE ?? '/tmp/notelikeus-phase4-qa/qa-supabase.env';
mkdirSync(evidence, { recursive: true });

const env = Object.fromEntries(
  readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')];
  }),
);
const API = env.API_URL ?? 'http://127.0.0.1:62326';
const SERVICE = env.SERVICE_ROLE_KEY;
if (!SERVICE) throw new Error(`missing local service key in ${envFile}`);

const PASSWORD = 'e2e-password-123';
const FAIL_MSG = 'This account was deleted, but its saved copy could not be removed from this browser. Retry to finish removing it.';
const TOAST_MSG = 'This account was deleted. Its notes were removed from this browser.';
const MARKER_KEY = 'notelikeus-deleted-account-cleanup';
const DB_NAME = 'notelikeus-notes';

const result = { ok: true, startedAt: new Date().toISOString(), base, lanes: [], checks: [] };
function check(lane, name, passed, detail = '') {
  result.checks.push({ lane, name, passed, detail });
  console.log(`${passed ? 'ok  ' : 'FAIL'} [${lane}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) { result.ok = false; const l = result.lanes.find((x) => x.name === lane); if (l) l.ok = false; }
}

async function admin(path) {
  return fetch(`${API}${path}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' } });
}
async function findUser(email) {
  const res = await admin(`/auth/v1/admin/users?page=1&per_page=1000`);
  if (!res.ok) throw new Error(`admin users list: ${res.status}`);
  const body = await res.json();
  const users = Array.isArray(body) ? body : body.users ?? [];
  return users.find((u) => u.email === email) ?? null;
}
async function rows(table, ownerId) {
  const res = await fetch(`${API}/rest/v1/${table}?owner_id=eq.${ownerId}&select=*`, {
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
  });
  if (!res.ok) throw new Error(`read ${table}: ${res.status} ${await res.text()}`);
  return res.json();
}
async function waitFor(fn, timeoutMs = 20_000, intervalMs = 150) {
  const start = Date.now();
  let last;
  for (;;) {
    try { last = await fn(); if (last) return last; } catch { last = false; }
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
async function signOutViaUI(page) {
  await openSettings(page);
  await page.getByRole('button', { name: /^Sign out/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
  await waitForAuthForm(page);
}
async function deleteAccountViaUI(page) {
  await openSettings(page);
  await page.getByRole('button', { name: /^Delete account/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  await dialog.getByLabel(/Type DELETE to confirm/).fill('DELETE');
  const confirmDelete = dialog.getByRole('button', { name: 'Delete account', exact: true });
  await confirmDelete.waitFor({ state: 'visible' });
  await confirmDelete.click();
  await waitForAuthForm(page);
}
async function marker(page) {
  return page.evaluate((key) => localStorage.getItem(key), MARKER_KEY);
}
async function localCounts(page, ownerId) {
  return page.evaluate(async ({ dbName, ownerId }) => {
    const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [{ name: dbName }];
    if (!dbs.some((d) => d.name === dbName)) return { notes: 0, pending: 0 };
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const count = (storeName, indexName) => new Promise((resolve) => {
      if (!db.objectStoreNames.contains(storeName)) { resolve(0); return; }
      try {
        const tx = db.transaction([storeName], 'readonly');
        const req = tx.objectStore(storeName).index(indexName).count(IDBKeyRange.only(ownerId));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(-1);
      } catch { resolve(-1); }
    });
    const notes = await count('notes', 'ownerId');
    const pending = await count('pendingAttachments', 'ownerId');
    db.close();
    return { notes, pending };
  }, { dbName: DB_NAME, ownerId });
}
async function storeState(page) {
  return page.evaluate(() => {
    const s = window.__NOTELIKEUS_NOTES_STORE__?.getState();
    return s ? { status: s.status, notes: s.notes?.length ?? null, error: s.error ?? null, syncError: s.syncError ?? null } : null;
  });
}
async function armFault(page, kind, value) {
  await page.evaluate(({ kind, value }) => {
    const f = window.__NOTELIKEUS_TEST_FAULTS__;
    if (!f) throw new Error('e2e test faults hook unavailable');
    if (kind === 'fail-owner') f.failNextOwnerClear();
    else if (kind === 'fail-pending') f.failNextPendingAttachmentsClear();
    else if (kind === 'delay-owner') f.delayNextOwnerClear(value);
    else throw new Error(`unknown fault ${kind}`);
  }, { kind, value });
}
// Make the live app notice the deletion: realtime may detect it on its own; `online` also forces
// the app's real reconcile path (baseline pull_changes -> NL003 -> endSessionOfDeletedAccount).
async function nudgeSync(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
}
async function bodyVisibleText(page) {
  return page.evaluate(() => document.body.innerText ?? '');
}
function countOccurrences(haystack, needle) {
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) { count += 1; index += needle.length; }
  return count;
}

async function setupA(browser, suffix) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const email = `qa3-f11-${suffix}-${Date.now()}@example.com`;
  await createAccount(page, email);
  const title = `F11 ${suffix} secret note ${Date.now()}`;
  await createNote(page, title, `secret body ${suffix}`);
  const user = await waitFor(() => findUser(email), 20_000);
  if (!user) throw new Error(`account ${email} missing from stack`);
  return { ctx, page, email, title, uid: user.id };
}

const browser = await chromium.launch({ headless: true });
const lanes = {
  A: 'clear-failure-retry',
  B: 'pending-attachment-failure',
  C: 'reload-resume-pending',
  D: 'A-to-B-during-cleanup',
  E: 'gate-failure-retry',
};
for (const [name, desc] of Object.entries(lanes)) result.lanes.push({ name, desc, ok: true });

async function runLane(name, fn) {
  const started = Date.now();
  console.log(`\n=== lane ${name}: ${lanes[name]} ===`);
  try { await fn(); } catch (error) {
    result.ok = false;
    const lane = result.lanes.find((l) => l.name === name);
    if (lane) { lane.ok = false; lane.error = String(error?.stack ?? error); }
    console.error(`[f11] lane ${name} ERROR:`, error);
  } finally {
    const lane = result.lanes.find((l) => l.name === name);
    if (lane) lane.ms = Date.now() - started;
  }
}

try {
  // ---------------- Lane A: clear failure -> blocking Retry -> success ----------------
  await runLane('A', async () => {
    const A = await setupA(browser, 'a');
    const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const d2 = await D2.newPage();
    await signIn(d2, A.email);
    await card(d2, A.title).waitFor({ state: 'visible', timeout: 30_000 });
    const before = await localCounts(d2, A.uid);
    check('A', 'device 2 holds a local copy of A notes before deletion', before.notes >= 1, JSON.stringify(before));

    await armFault(d2, 'fail-owner');
    await deleteAccountViaUI(A.page);
    const gone = await waitFor(async () => (await findUser(A.email)) === null, 20_000);
    check('A', 'account A deleted from auth + cloud (device 1)', gone === true);
    check('A', 'cloud rows removed for A (notes/attachments)',
      (await rows('notes', A.uid)).length === 0 && (await rows('note_attachments', A.uid)).length === 0);
    await nudgeSync(d2);

    await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).waitFor({ state: 'visible', timeout: 30_000 });
    const alertText = ((await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).first().textContent()) ?? '').trim();
    check('A', 'clear failure shows the recoverable blocking alert', alertText === FAIL_MSG, alertText.slice(0, 90));
    check('A', 'Retry button is offered', (await d2.getByRole('button', { name: 'Retry', exact: true }).count()) === 1);
    check('A', 'deleted account notes are hidden immediately (fail-closed)', (await card(d2, A.title).count()) === 0);
    check('A', 'user stays signed in while the local copy is uncleaned (no auth gate)',
      (await d2.locator('#test-login-email').count()) === 0);
    const state = await storeState(d2);
    check('A', 'store has no notes and no raw account_deleted sync error',
      state && state.notes === 0 && !String(state.syncError ?? '').includes('account_deleted'),
      JSON.stringify(state));
    const m1 = await marker(d2);
    let parsed1 = null;
    try { parsed1 = m1 ? JSON.parse(m1) : null; } catch { /* ignore */ }
    check('A', 'durable pending marker exists for A (owner id + timestamp only)',
      parsed1 && A.uid in parsed1 && typeof parsed1[A.uid] === 'number' && !m1.includes('secret body'),
      m1 ? `keys=${Object.keys(parsed1 ?? {}).join(',')}` : 'null');
    const localFail = await localCounts(d2, A.uid);
    check('A', 'failed cleanup left A rows in IndexedDB (hidden, not lost) while marker retains ownership',
      localFail.notes >= 1, JSON.stringify(localFail));
    await d2.screenshot({ path: join(evidence, 'f11-01-clear-failure-alert.png') });

    await d2.getByRole('button', { name: 'Retry', exact: true }).click();
    await waitForAuthForm(d2);
    check('A', 'Retry signs out the deleted account and returns to the auth gate', true);
    await d2.waitForTimeout(1500);
    const m2 = await marker(d2);
    check('A', 'pending marker is cleared after successful cleanup', !m2 || !(A.uid in JSON.parse(m2)), m2 ?? 'null');
    const localAfter = await localCounts(d2, A.uid);
    check('A', 'A local rows removed from IndexedDB after Retry', localAfter.notes === 0 && localAfter.pending === 0, JSON.stringify(localAfter));
    check('A', 'deleted notes are not shown after Retry', (await card(d2, A.title).count()) === 0);
    const toastA = (await d2.getByTestId('toast').count()) > 0;
    const textA = await bodyVisibleText(d2);
    check('A', 'QA3-03: success notice shown exactly once on the gate after Retry (no duplicate toast)',
      toastA && countOccurrences(textA, TOAST_MSG) === 1,
      `toast=${toastA} occurrences=${countOccurrences(textA, TOAST_MSG)}`);
    check('A', 'QA3-03: gate shows no pending inline notice after successful cleanup',
      (await d2.getByTestId('deleted-account-cleanup-notice').count()) === 0);
    await d2.screenshot({ path: join(evidence, 'f11-02-after-retry-auth-gate.png') });

    await d2.reload();
    await waitForBoot(d2);
    await d2.locator('#test-login-email').waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    const authAfterReload = (await d2.locator('#test-login-email').count()) > 0;
    check('A', 'reload after successful cleanup: auth gate shown, no alert, no notes resurrected, marker stays cleared',
      authAfterReload && (await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).count()) === 0 &&
      (await card(d2, A.title).count()) === 0 && (await marker(d2)) === null,
      `authForm=${authAfterReload}`);
    await A.ctx.close();
    await D2.close();
  });

  // ---------------- Lane B: pending-attachment clear failure ----------------
  await runLane('B', async () => {
    const A = await setupA(browser, 'b');
    const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const d2 = await D2.newPage();
    await signIn(d2, A.email);
    await card(d2, A.title).waitFor({ state: 'visible', timeout: 30_000 });

    await armFault(d2, 'fail-pending');
    await deleteAccountViaUI(A.page);
    await waitFor(async () => (await findUser(A.email)) === null, 20_000);
    await nudgeSync(d2);

    await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).waitFor({ state: 'visible', timeout: 30_000 });
    check('B', 'staged-attachment clear failure shows the same recoverable blocking alert', true);
    check('B', 'notes are hidden while staged attachments remain uncleaned', (await card(d2, A.title).count()) === 0);
    const m1 = await marker(d2);
    check('B', 'pending marker persists for A after the attachment-clear failure', m1 !== null && A.uid in JSON.parse(m1));
    const localFail = await localCounts(d2, A.uid);
    check('B', 'note rows were cleared before the attachment failure (resumable progress)',
      localFail.notes === 0, JSON.stringify(localFail));
    await d2.screenshot({ path: join(evidence, 'f11-03-pending-attachment-failure.png') });

    await d2.getByRole('button', { name: 'Retry', exact: true }).click();
    await waitForAuthForm(d2);
    await d2.waitForTimeout(1000);
    const m2 = await marker(d2);
    check('B', 'Retry completes the remaining cleanup and signs out',
      (!m2 || !(A.uid in JSON.parse(m2))) && (await d2.locator('#test-login-email').count()) > 0);
    await A.ctx.close();
    await D2.close();
  });

  // ---------------- Lane C: reload resumes a pending cleanup ----------------
  await runLane('C', async () => {
    const A = await setupA(browser, 'c');
    const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const d2 = await D2.newPage();
    await signIn(d2, A.email);
    await card(d2, A.title).waitFor({ state: 'visible', timeout: 30_000 });
    await armFault(d2, 'fail-owner');
    await deleteAccountViaUI(A.page);
    await waitFor(async () => (await findUser(A.email)) === null, 20_000);
    await nudgeSync(d2);
    await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).waitFor({ state: 'visible', timeout: 30_000 });
    check('C', 'first cleanup failure leaves alert + pending marker',
      (await card(d2, A.title).count()) === 0 && (await marker(d2)) !== null);
    await d2.screenshot({ path: join(evidence, 'f11-04-pending-before-reload.png') });

    // Reload with the pending marker: bootstrap must finish the cleanup, never rehydrate A's notes.
    await d2.reload();
    await waitForAuthForm(d2);
    await d2.waitForTimeout(1500);
    const bodyText = (await d2.locator('body').textContent()) ?? '';
    check('C', 'reload with a pending cleanup finishes it and signs out instead of loading A notes',
      (await d2.locator('#test-login-email').count()) > 0 && (await card(d2, A.title).count()) === 0);
    check('C', 'no raw account_deleted error or blocking alert after resumed cleanup',
      (await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).count()) === 0 && !bodyText.includes('account_deleted'));
    const m2 = await marker(d2);
    const localAfter = await localCounts(d2, A.uid);
    check('C', 'resumed cleanup removes A local rows and clears the marker',
      (!m2 || !(A.uid in JSON.parse(m2))) && localAfter.notes === 0 && localAfter.pending === 0,
      `marker=${m2 ?? 'null'} local=${JSON.stringify(localAfter)}`);
    const textC = await bodyVisibleText(d2);
    const toastC = (await d2.getByTestId('toast').count()) > 0;
    check('C', 'QA3-03: success notice shown on the resumed cleanup and visible on the gate',
      toastC && textC.includes(TOAST_MSG), `toast=${toastC} inText=${textC.includes(TOAST_MSG)}`);
    check('C', 'QA3-03: success notice appears exactly once (no duplicate toast)',
      countOccurrences(textC, TOAST_MSG) === 1, `occurrences=${countOccurrences(textC, TOAST_MSG)}`);
    check('C', 'QA3-03: no pending/failed inline gate notice remains after successful sweep',
      (await d2.getByTestId('deleted-account-cleanup-notice').count()) === 0);
    await d2.screenshot({ path: join(evidence, 'f11-05-resumed-cleanup-auth-gate.png') });
    await A.ctx.close();
    await D2.close();
  });

  // ---------------- Lane E: reload-time cleanup FAILS -> gate inline notice + actionable Retry ----------------
  await runLane('E', async () => {
    const A = await setupA(browser, 'e');
    const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const d2 = await D2.newPage();
    await d2.addInitScript(() => {
      try {
        if (sessionStorage.getItem('qa-arm-sweep-fault') !== '1') return;
        sessionStorage.removeItem('qa-arm-sweep-fault');
        let value;
        Object.defineProperty(window, '__NOTELIKEUS_TEST_FAULTS__', {
          configurable: true,
          get() { return value; },
          set(v) {
            value = v;
            try { v?.failNextOwnerClear?.(); } catch { /* ignore */ }
          },
        });
      } catch { /* ignore */ }
    });
    await signIn(d2, A.email);
    await card(d2, A.title).waitFor({ state: 'visible', timeout: 30_000 });
    await armFault(d2, 'fail-owner');
    await deleteAccountViaUI(A.page);
    await waitFor(async () => (await findUser(A.email)) === null, 20_000);
    await nudgeSync(d2);
    await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).waitFor({ state: 'visible', timeout: 30_000 });
    check('E', 'first cleanup failure leaves pending marker before reload', (await marker(d2)) !== null);

    await d2.evaluate(() => sessionStorage.setItem('qa-arm-sweep-fault', '1'));
    await d2.reload();
    await waitForAuthForm(d2);
    const inline = d2.getByTestId('deleted-account-cleanup-notice');
    await inline.waitFor({ state: 'visible', timeout: 30_000 });
    await d2.waitForTimeout(500);
    const inlineRole = await inline.getAttribute('role');
    const inlineText = ((await inline.textContent()) ?? '').trim();
    const textE = await bodyVisibleText(d2);
    check('E', 'QA3-03: failed reload-time cleanup shows an inline alert on the auth gate',
      inlineRole === 'alert' && inlineText.includes(FAIL_MSG), `role=${inlineRole} text=${inlineText.slice(0, 80)}`);
    check('E', 'QA3-03: failure shown once on the gate (no duplicate failure toast)',
      countOccurrences(textE, FAIL_MSG) === 1, `occurrences=${countOccurrences(textE, FAIL_MSG)}`);
    const retryBtn = d2.getByRole('button', { name: 'Retry', exact: true });
    check('E', 'QA3-03: actionable Retry button is offered on the gate', (await retryBtn.count()) === 1 && (await retryBtn.isEnabled()));
    check('E', 'failed reload-time cleanup keeps A hidden and the durable marker queued',
      (await card(d2, A.title).count()) === 0 && (await marker(d2)) !== null);
    const localStill = await localCounts(d2, A.uid);
    check('E', 'failed cleanup leaves A rows in IndexedDB (hidden, not lost)', localStill.notes >= 1, JSON.stringify(localStill));
    await d2.screenshot({ path: join(evidence, 'f11-06-gate-failed-cleanup-retry.png') });

    await retryBtn.click();
    await d2.waitForFunction(
      () => !document.querySelector('[data-testid="deleted-account-cleanup-notice"]'),
      null,
      { timeout: 30_000 },
    ).catch(() => {});
    await d2.waitForTimeout(1500);
    const mE = await marker(d2);
    const localAfterE = await localCounts(d2, A.uid);
    const textE2 = await bodyVisibleText(d2);
    check('E', 'Retry on the gate completes the cleanup: marker and A rows removed, still signed out',
      (!mE || !(A.uid in JSON.parse(mE))) && localAfterE.notes === 0 && localAfterE.pending === 0 && (await d2.locator('#test-login-email').count()) > 0,
      `marker=${mE ?? 'null'} local=${JSON.stringify(localAfterE)}`);
    check('E', 'QA3-03: Retry outcome shows the success notice exactly once',
      countOccurrences(textE2, TOAST_MSG) === 1 && (await d2.getByTestId('toast').count()) > 0,
      `occurrences=${countOccurrences(textE2, TOAST_MSG)}`);
    check('E', 'alert cleared after successful gate Retry',
      (await d2.getByRole('alert').filter({ hasText: FAIL_MSG }).count()) === 0);
    await d2.screenshot({ path: join(evidence, 'f11-07-gate-retry-succeeded.png') });
    await A.ctx.close();
    await D2.close();
  });

  // ---------------- Lane D: A -> B while A's delayed cleanup is in flight ----------------
  await runLane('D', async () => {
    const A = await setupA(browser, 'd');
    const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page1 = await D2.newPage();
    await signIn(page1, A.email);
    await card(page1, A.title).waitFor({ state: 'visible', timeout: 30_000 });
    const page2 = await D2.newPage();
    await page2.goto(`${base}/`);
    await waitForBoot(page2);
    await card(page2, A.title).waitFor({ state: 'visible', timeout: 30_000 });
    check('D', 'second tab in the same browser starts signed in as A', true);

    // Tab 1's cleanup will sleep 5 s inside clearOwner(A).
    await armFault(page1, 'delay-owner', 5000);
    await deleteAccountViaUI(A.page);
    await waitFor(async () => (await findUser(A.email)) === null, 20_000);
    await nudgeSync(page1);
    const markerAppeared = await waitFor(async () => {
      const m = await marker(page1);
      return m && A.uid in JSON.parse(m);
    }, 10_000, 100);
    check('D', 'tab 1 recorded A pending marker and started the delayed owner clear', markerAppeared === true);

    // Meanwhile the user signs out of A and into a fresh account B in tab 2.
    const emailB = `qa3-f11-d-b-${Date.now()}@example.com`;
    await page2.bringToFront();
    await page2.waitForTimeout(300);
    const tab2AlreadySignedOut = (await page2.locator('#test-login-email').count()) > 0;
    if (!tab2AlreadySignedOut) {
      try { await signOutViaUI(page2); } catch (error) {
        const authNow = (await page2.locator('#test-login-email').count()) > 0;
        if (!authNow) throw error;
      }
    }
    await createAccount(page2, emailB);
    const titleB = `F11 B own note ${Date.now()}`;
    await createNote(page2, titleB, 'belongs to B');
    const userB = await waitFor(() => findUser(emailB), 20_000);
    check('D', 'tab 2 signed out of A and created/signed in account B',
      Boolean(userB) && (await card(page2, titleB).count()) === 1, `autoSignedOut=${tab2AlreadySignedOut}`);

    // Let tab 1's delayed cleanup finish against the now-B browser state.
    await page2.waitForTimeout(6_500);
    const tab2Auth = (await page2.locator('#test-login-email').count()) === 0;
    const tab2HasB = (await card(page2, titleB).count()) === 1;
    const tab2HasA = (await card(page2, A.title).count()) > 0;
    const tab2Body = (await page2.locator('body').textContent()) ?? '';
    const tab2HasNotice = tab2Body.includes('This account was deleted') || tab2Body.includes(FAIL_MSG);
    check('D', 'tab 2 (B) remains signed in with B notes after A cleanup finishes',
      tab2Auth && tab2HasB && !tab2HasA, `auth=${tab2Auth} B=${tab2HasB} A=${tab2HasA}`);
    check('D', 'tab 2 (B) shows no A deletion notice or blocking error', !tab2HasNotice);
    await page2.screenshot({ path: join(evidence, 'f11-06-tab2-B-after-A-cleanup.png') });

    // B's session must survive a reload (not revoked by the stale cleanup).
    await page2.reload();
    await waitForBoot(page2);
    let tab2ReloadOk = false;
    try {
      await card(page2, titleB).waitFor({ state: 'visible', timeout: 20_000 });
      tab2ReloadOk = (await page2.locator('#test-login-email').count()) === 0;
    } catch { tab2ReloadOk = false; }
    check('D', 'tab 2 reload keeps B signed in with B notes (B session untouched)', tab2ReloadOk);
    await page2.screenshot({ path: join(evidence, 'f11-07-tab2-B-after-reload.png') });

    if (userB) {
      const bLocal = await localCounts(page2, userB.id);
      const aLocal = await localCounts(page2, A.uid);
      const mAfter = await marker(page2);
      check('D', 'A rows removed under A only; B rows intact; A marker cleared',
        aLocal.notes === 0 && aLocal.pending === 0 && bLocal.notes >= 1 && (!mAfter || !(A.uid in JSON.parse(mAfter))),
        `A=${JSON.stringify(aLocal)} B=${JSON.stringify(bLocal)} marker=${mAfter ?? 'null'}`);
      const bCloud = await rows('notes', userB.id);
      check('D', 'B cloud rows still belong to B only', bCloud.length >= 1 && bCloud.every((n) => n.owner_id === userB.id));
    }
    // Tab 1 must never expose A's deleted note.
    const tab1HasA = (await card(page1, A.title).count()) > 0;
    const tab1HasB = (await card(page1, titleB).count()) > 0;
    check('D', 'tab 1 never shows the deleted A note', !tab1HasA, `tab1HasA=${tab1HasA} tab1HasB=${tab1HasB}`);
    await page1.screenshot({ path: join(evidence, 'f11-08-tab1-after-delayed-cleanup.png') });
    await A.ctx.close();
    await D2.close();
  });
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error('[f11] ERROR', error);
} finally {
  await browser.close();
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'f11-result.json'), JSON.stringify(result, null, 2));
  const passed = result.checks.filter((c) => c.passed).length;
  console.log(`\nF11 cleanup lanes: ${passed}/${result.checks.length} checks passed; ok=${result.ok}`);
  process.exit(result.ok ? 0 : 1);
}

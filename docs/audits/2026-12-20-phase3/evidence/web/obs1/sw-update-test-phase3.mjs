// OBS-1 Phase 3: first-visit service-worker update auto-reload, across two genuinely distinct
// builds (A/B e2e bundles built from the working tree, differing only in <meta qa3-build>).
// Lanes: returning controlled tab with pending autosave; first-visit uncontrolled tab with pending
// autosave; multi-tab first-visit + controlled; repeated update back to build A; offline update.
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const port = Number(process.env.SW_PORT ?? 4192);
const base = `http://127.0.0.1:${port}`;
const root = process.env.SW_ROOT ?? '/tmp/notelikeus-web-p3/sw';
const evidence = process.env.SW_EVIDENCE ?? '/tmp/notelikeus-web-p3/sw/evidence';
const result = { ok: false, checks: [], timings: {}, hashes: {}, lanes: {} };

function step(name, detail) {
  console.log(`[sw] ${name}${detail ? `: ${detail}` : ''}`);
}
function check(name, passed, detail = '') {
  result.checks.push({ name, passed, detail });
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) result.ok = false;
}
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const flip = (which) => execFileSync('ln', ['-sfn', `dist-${which}`, `${root}/current`]);

async function waitForBoot(page) {
  await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30_000 });
}
async function waitForStore(page) {
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
}
async function waitForControl(page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    }
  });
}
async function meta(page) {
  return page.evaluate(() => document.querySelector('meta[name="qa3-build"]')?.getAttribute('content') ?? null);
}
async function waitForBuild(page, build, timeout = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if ((await meta(page)) === build) return Date.now() - start;
    } catch {
      /* navigation in progress */
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`build ${build} did not load within ${timeout} ms`);
}
async function enterGuest(page) {
  await page.goto(`${base}/`);
  await waitForBoot(page);
  const continueButton = page.getByRole('button', { name: 'Continue without an account' });
  const newNoteButton = page.getByRole('button', { name: 'New note', exact: true }).first();
  // AuthScreen is lazy-loaded, so wait for either the gate or the remembered-guest library
  // before deciding whether there is a button to press.
  await continueButton.or(newNoteButton).first().waitFor({ state: 'visible', timeout: 20_000 });
  if (await continueButton.isVisible().catch(() => false)) await continueButton.click();
  await waitForStore(page);
  await waitForControl(page);
}
async function waitForTimeout(page) {
  await page.waitForTimeout(2_000);
}
async function updateRegistration(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) throw new Error('no service worker registration');
    const started = performance.now();
    try {
      await reg.update();
      return { ok: true, ms: Math.round(performance.now() - started) };
    } catch (error) {
      return { ok: false, error: String(error), ms: Math.round(performance.now() - started) };
    }
  });
}
function trackReloads(page) {
  // A real document load, not history.replaceState/same-document navigations.
  const counter = { n: 0 };
  page.on('load', () => {
    counter.n += 1;
  });
  return counter;
}
async function createSavedNote(page, title, text) {
  await page.getByRole('button', { name: 'New note', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByRole('textbox', { name: 'Note title' }).first().fill(title);
  await page.getByRole('textbox', { name: 'Note body' }).first().fill(text);
  await page.waitForTimeout(1_600);
  const back = page.getByRole('button', { name: /\bback\b/i }).first();
  if (await back.count()) await back.click();
  else await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: title, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(1_200);
}
async function openAndType(page, title, marker) {
  await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
  const body = page.getByRole('textbox', { name: 'Note body' }).first();
  await body.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(800);
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(` ${marker}`, { delay: 8 });
  return Date.now();
}
async function readBody(page, title) {
  await page.getByRole('heading', { name: title, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 20_000 });
  await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
  const body = page.getByRole('textbox', { name: 'Note body' }).first();
  await body.waitFor({ state: 'visible', timeout: 15_000 });
  return (await body.textContent()) ?? '';
}

const browser = await chromium.launch({ headless: true });
try {
  result.hashes.swA = sha(`${root}/dist-a/sw.js`);
  result.hashes.swB = sha(`${root}/dist-b/sw.js`);
  check('builds are genuinely distinct (sw.js hash)', result.hashes.swA !== result.hashes.swB,
    `${result.hashes.swA.slice(0, 12)} vs ${result.hashes.swB.slice(0, 12)}`);

  // ---------------- Lane 1: returning controlled visit with unsaved editor ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
      window.__controllerAtStart = !!navigator.serviceWorker?.controller;
    });
    const page = await context.newPage();
    const reloads = trackReloads(page);
    await enterGuest(page);
    await page.reload();
    await waitForBoot(page);
    await waitForStore(page);
    await waitForControl(page);
    check('returning visit starts controlled on build A',
      (await page.evaluate(() => window.__controllerAtStart)) === true && (await meta(page)) === 'a',
      `controllerAtStart=${await page.evaluate(() => window.__controllerAtStart)}, meta=${await meta(page)}`);
    const title = `SW-returning-${Date.now()}`;
    await createSavedNote(page, title, 'first line');
    const marker = `UNSAVED-RET-${Date.now()}`;
    const typedAt = await openAndType(page, title, marker);
    const loadsBefore = reloads.n;
    flip('b');
    const updateStart = Date.now();
    const updatePromise = updateRegistration(page);
    const reloadMs = await waitForBuild(page, 'b', 30_000);
    result.timings.lane1 = { msTypingToB: Date.now() - typedAt, msUpdateToB: Date.now() - updateStart, reloadMs, update: await updatePromise };
    await waitForBoot(page);
    await waitForStore(page);
    check('returning visit: auto-reloads onto build B', (await meta(page)) === 'b');
    check('returning visit: new worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
    check('returning visit: reload waited for the pending autosave', result.timings.lane1.msTypingToB >= 800,
      `${result.timings.lane1.msTypingToB} ms from last key to build B`);
    const body = await readBody(page, title);
    check('returning visit: unsaved marker survived', body.includes(marker), `body="${body}"`);
    check('returning visit: saved text survived', body.includes('first line'));
    await page.waitForTimeout(2_500);
    check('returning visit: exactly one reload (no loop/duplicate)', reloads.n === loadsBefore + 1,
      `loads ${loadsBefore} -> ${reloads.n}`);
    await context.close();
  }

  // ---------------- Lane 2: first-visit tab with pending autosave ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
      window.__controllerAtStart = !!navigator.serviceWorker?.controller;
    });
    const page = await context.newPage();
    const reloads = trackReloads(page);
    await page.goto(`${base}/`);
    await waitForBoot(page);
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await waitForStore(page);
    await waitForControl(page);
    const controllerAtStart = await page.evaluate(() => window.__controllerAtStart);
    check('first visit was uncontrolled when the app registered its worker', controllerAtStart === false, `controllerAtStart=${controllerAtStart}`);
    const title = `SW-first-${Date.now()}`;
    await createSavedNote(page, title, 'first line');
    const marker = `UNSAVED-FIRST-${Date.now()}`;
    const typedAt = await openAndType(page, title, marker);
    const loadsBefore = reloads.n;
    flip('b');
    const updateStart = Date.now();
    const updatePromise = updateRegistration(page);
    const reloadMs = await waitForBuild(page, 'b', 30_000);
    result.timings.lane2 = { msTypingToB: Date.now() - typedAt, msUpdateToB: Date.now() - updateStart, reloadMs, update: await updatePromise };
    await waitForBoot(page);
    await waitForStore(page);
    check('first visit: auto-reloads onto build B without a manual reload', (await meta(page)) === 'b');
    check('first visit: new worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
    check('first visit: reload waited for the pending autosave', result.timings.lane2.msTypingToB >= 800,
      `${result.timings.lane2.msTypingToB} ms from last key to build B`);
    const body = await readBody(page, title);
    check('first visit: unsaved marker survived', body.includes(marker), `body="${body}"`);
    check('first visit: saved text survived', body.includes('first line'));
    await page.waitForTimeout(2_500);
    check('first visit: exactly one reload (no loop/duplicate)', reloads.n === loadsBefore + 1,
      `loads ${loadsBefore} -> ${reloads.n}`);

    // ---------------- Lane 4: repeated update back to build A on the same tab ----------------
    const reloadsBeforeSecond = reloads.n;
    flip('a');
    const secondUpdate = updateRegistration(page);
    const secondMs = await waitForBuild(page, 'a', 30_000);
    result.lanes.repeatedUpdate = { ms: secondMs, update: await secondUpdate };
    await waitForBoot(page);
    await waitForStore(page);
    check('repeated update: controlled tab reloads onto build A', (await meta(page)) === 'a');
    const secondBody = await readBody(page, title);
    check('repeated update: unsaved marker still survived', secondBody.includes(marker), `body="${secondBody}"`);
    await page.waitForTimeout(2_500);
    check('repeated update: exactly one reload', reloads.n === reloadsBeforeSecond + 1,
      `reloads ${reloadsBeforeSecond} -> ${reloads.n}`);
    await context.close();
  }

  // ---------------- Lane 3: multi-tab first-visit + controlled tab ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
      window.__controllerAtStart = !!navigator.serviceWorker?.controller;
    });
    const page1 = await context.newPage();
    const reloads1 = trackReloads(page1);
    await enterGuest(page1);
    const title = `SW-multi-${Date.now()}`;
    await createSavedNote(page1, title, 'shared note');
    const marker = `UNSAVED-MULTI-${Date.now()}`;
    await openAndType(page1, title, marker);

    const page2 = await context.newPage();
    const reloads2 = trackReloads(page2);
    await enterGuest(page2);
    const page2ControllerAtStart = await page2.evaluate(() => window.__controllerAtStart);
    step('second tab opened', `controllerAtStart=${page2ControllerAtStart}`);
    const loads1Before = reloads1.n;
    const loads2Before = reloads2.n;

    flip('b');
    const updateInfo = await updateRegistration(page1);
    const [ms1, ms2] = await Promise.all([
      waitForBuild(page1, 'b', 30_000),
      waitForBuild(page2, 'b', 30_000),
    ]);
    result.lanes.multiTab = { ms1, ms2, update: updateInfo, page2ControllerAtStart };
    await waitForBoot(page1);
    await waitForStore(page1);
    await waitForBoot(page2);
    await waitForStore(page2);
    check('multi-tab: first tab auto-reloads onto build B', (await meta(page1)) === 'b');
    check('multi-tab: second tab reloads onto build B', (await meta(page2)) === 'b');
    await page1.waitForTimeout(2_500);
    check('multi-tab: first tab reloaded exactly once', reloads1.n === loads1Before + 1,
      `loads ${loads1Before} -> ${reloads1.n}`);
    check('multi-tab: second tab reloaded exactly once', reloads2.n === loads2Before + 1,
      `loads ${loads2Before} -> ${reloads2.n}`);
    const body1 = await readBody(page1, title);
    check('multi-tab: first tab’s pending marker survived', body1.includes(marker), `body="${body1}"`);
    await context.close();
  }

  // ---------------- Lane 5: offline app use, then a failed update check, then recovery ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const reloads = trackReloads(page);
    await enterGuest(page);
    const title = `SW-offline-${Date.now()}`;
    await createSavedNote(page, title, 'written before offline');
    const loadsBefore = reloads.n;

    // Offline: the app keeps working from its local store; nothing reloads or errors out.
    await context.setOffline(true);
    await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
    const body = page.getByRole('textbox', { name: 'Note body' }).first();
    await body.waitFor({ state: 'visible', timeout: 15_000 });
    await body.click();
    await page.keyboard.press('Control+End');
    const offlineMarker = `OFFLINE-${Date.now()}`;
    await page.keyboard.type(` ${offlineMarker}`, { delay: 8 });
    await page.waitForTimeout(1_600);
    check('offline: app stays usable and saves locally', (await body.textContent())?.includes(offlineMarker) === true
      && (await page.evaluate(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready')));
    check('offline: no reload happened', reloads.n === loadsBefore, `loads ${loadsBefore} -> ${reloads.n}`);
    await page.keyboard.press('Escape');
    await context.setOffline(false);

    // A failed update check (worker script unreachable) leaves the page on build A, no reload.
    flip('empty');
    const failedUpdate = await updateRegistration(page);
    await page.waitForTimeout(2_500);
    check('failed update check: page stays on build A with no reload', (await meta(page)) === 'a' && reloads.n === loadsBefore,
      `meta=${await meta(page)}, loads ${loadsBefore} -> ${reloads.n}, update=${JSON.stringify(failedUpdate)}`);

    // When the update becomes fetchable again, the next check picks it up and reloads once.
    flip('b');
    let ms = -1;
    let onlineUpdate = null;
    for (let attempt = 0; attempt < 5 && ms < 0; attempt += 1) {
      onlineUpdate = await updateRegistration(page);
      try {
        ms = await waitForBuild(page, 'b', 8_000);
      } catch {
        await page.waitForTimeout(1_000);
      }
    }
    result.lanes.offline = { failedUpdate, onlineUpdate, msToB: ms };
    await waitForBoot(page);
    check('update recovery: reloads onto build B', (await meta(page)) === 'b', `ms=${ms}`);
    await waitForTimeout(page);
    check('update recovery: exactly one reload', reloads.n === loadsBefore + 1, `loads ${loadsBefore} -> ${reloads.n}`);
    await context.close();
  }

  result.ok = result.checks.every((c) => c.passed);
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error('[sw] ERROR', error);
} finally {
  await browser.close();
}

writeFileSync(`${evidence}/sw-update-result.json`, JSON.stringify(result, null, 2));
console.log(`\nSW update test: ${result.checks.filter((c) => c.passed).length}/${result.checks.length} checks passed; ok=${result.ok}`);
process.exit(result.ok ? 0 : 1);

// Real service-worker update across two real builds.
//
// Build A and build B are separate `vite build --mode e2e` bundles of the same commit; B differs
// only by `<meta name="qa2-build" content="b">` in index.html, hence a different precache manifest
// and sw.js. A symlink flips the static server from A to B while a page is open on A; the page calls
// registration.update() and we record what the app does.
//
// Scenario 1 (returning visit, unsaved editor): the page is already controlled when the app
//   registers its service worker (a normal returning visit). Open a note, type inside the 1 s
//   autosave window, flip to build B, call registration.update(). The new worker must wait for the
//   pending edit to settle, activate, and reload the page onto build B without losing the edit.
// Scenario 2 (first-visit tab, no editor): the page was NOT controlled when registerSW ran; the
//   first worker claimed it later. After flipping to B and updating, record whether the page
//   reloads onto B or stays on A until a manual reload. (Observed and reported separately.)
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const port = Number(process.env.SW_PORT ?? 4286);
const base = `http://127.0.0.1:${port}`;
const root = process.env.SW_ROOT ?? '/mnt/dev-data/archive/notelikeus-p4qa/sw-builds';
const evidence = process.env.SW_EVIDENCE ?? '/tmp/notelikeus-phase4-qa/evidence/sw-update';
const result = { ok: false, steps: [], checks: [], timings: {}, hashes: {}, scenario2: {} };

function step(name, detail) {
  result.steps.push({ at: new Date().toISOString(), name, detail });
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
async function waitForBuild(page, build, timeout = 30_000) {
  const start = Date.now();
  let lastLog = 0;
  while (Date.now() - start < timeout) {
    try {
      const v = await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.getAttribute('content') ?? null);
      if (v === build) return Date.now() - start;
    } catch { /* navigation in progress */ }
    if (Date.now() - lastLog > 3000) {
      lastLog = Date.now();
      console.log(`[sw] still waiting for build ${build} after ${Date.now() - start} ms`);
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`build ${build} did not load within ${timeout} ms`);
}
async function waitForActiveBuildUnchanged(page, ms) {
  // For scenario 2: wait until a new worker has activated (controllerchange) or timeout, then
  // observe whether the page reloaded onto B by itself.
  const start = Date.now();
  while (Date.now() - start < ms) {
    const state = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return { meta: document.querySelector('meta[name="qa2-build"]')?.getAttribute('content') ?? null,
        active: reg?.active?.state ?? null, waiting: reg?.waiting?.state ?? null, installing: reg?.installing?.state ?? null };
    }).catch(() => null);
    if (state && state.active === 'activated' && state.meta === 'b') return { reloaded: true, state, ms: Date.now() - start };
    await page.waitForTimeout(100);
  }
  const final = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return { meta: document.querySelector('meta[name="qa2-build"]')?.getAttribute('content') ?? null,
      active: reg?.active?.state ?? null, waiting: reg?.waiting?.state ?? null, installing: reg?.installing?.state ?? null };
  }).catch(() => null);
  return { reloaded: false, state: final, ms: Date.now() - start };
}

const browser = await chromium.launch({ headless: true });
try {
  result.hashes.swA = sha(`${root}/dist-a/sw.js`);
  result.hashes.swB = sha(`${root}/dist-b/sw.js`);
  check('builds differ (sw.js hash)', result.hashes.swA !== result.hashes.swB,
    `${result.hashes.swA.slice(0, 12)} vs ${result.hashes.swB.slice(0, 12)}`);

  // ---------------- Scenario 1: returning visit with an unsaved editor ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
      const log = (...args) => console.info(`[sw-event] ${Math.round(performance.now())} ${args.join(' ')}`);
      const reg = navigator.serviceWorker?.getRegistration?.();
      // Capture the events that matter across reloads through the console (Playwright sees them).
      navigator.serviceWorker?.addEventListener('controllerchange', () => log('controllerchange', navigator.serviceWorker.controller?.scriptURL ?? 'none'));
      window.addEventListener('beforeunload', () => log('beforeunload'));
      navigator.serviceWorker?.ready.then((r) => r.addEventListener('updatefound', () => {
        const w = r.installing;
        log('updatefound', w?.state);
        w?.addEventListener('statechange', () => log('worker-state', w.state));
      }));
    });
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.text().includes('[sw-event]')) console.log(`[sw] ${msg.text()}`); });

    await page.goto(`${base}/`);
    await waitForBoot(page);
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await waitForStore(page);
    await waitForControl(page);
    // Returning visit: reload once so registerSW runs while the page is already controlled.
    await page.reload();
    await waitForBoot(page);
    await waitForStore(page);
    await waitForControl(page);
    const controlledAtStart = await page.evaluate(() => !!navigator.serviceWorker.controller);
    const startBuild = await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.getAttribute('content'));
    check('returning-visit page starts controlled on build A', controlledAtStart && startBuild === 'a',
      `controlled=${controlledAtStart}, meta=${startBuild}`);
    step('returning-visit page ready on build A');

    // Create and save a note.
    const title = `SW update unsaved work ${Date.now()}`;
    await page.getByRole('button', { name: 'New note', exact: true }).first().click();
    await page.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByRole('textbox', { name: 'Note title' }).first().fill(title);
    await page.getByRole('textbox', { name: 'Note body' }).first().fill('first line');
    await page.waitForTimeout(1_600);
    const back = page.getByRole('button', { name: /\bback\b/i }).first();
    if (await back.count()) await back.click();
    else await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: title, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1_200);
    step('saved note created on build A');

    // Reopen and type an edit that is still inside the 1 s autosave debounce.
    await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
    const body = page.getByRole('textbox', { name: 'Note body' }).first();
    await body.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(800);
    await body.click();
    await page.keyboard.press('Control+End');
    const marker = `UNSAVED-${Date.now()}-marker`;
    await page.keyboard.type(` ${marker}`, { delay: 8 });
    const typingEndedAt = Date.now();
    step('typed unsaved marker inside the 1 s autosave window', marker);

    // Flip the server to build B and ask the registered SW to check for updates.
    flip('b');
    const updateStart = Date.now();
    const updatePromise = page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error('no service worker registration');
      const started = performance.now();
      await registration.update();
      return { updateReturnedMs: Math.round(performance.now() - started) };
    });
    const updateSettled = updatePromise.then((v) => ({ ok: true, ...v }), (e) => ({ ok: false, error: String(e) }));
    updateSettled.then((v) => console.log('[sw] registration.update() settled:', JSON.stringify(v)));

    const reloadMs = await waitForBuild(page, 'b', 30_000);
    result.timings.msFromTypingEndToBuildB = Date.now() - typingEndedAt;
    result.timings.msFromUpdateCallToBuildB = Date.now() - updateStart;
    result.timings.reloadDetectedAfterMs = reloadMs;
    const updateInfo = await Promise.race([updateSettled, new Promise((resolve) => setTimeout(() => resolve({ ok: 'pending' }), 2000))]);
    step('page reloaded onto build B', JSON.stringify(updateInfo));
    await waitForBoot(page);
    await waitForStore(page);

    const afterBuild = await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.getAttribute('content'));
    check('the page is now running build B', afterBuild === 'b', `meta=${afterBuild}`);
    check('the new service worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));

    const cardAfter = page.getByRole('heading', { name: title, exact: true, level: 2 }).first();
    await cardAfter.waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
    const bodyAfter = page.getByRole('textbox', { name: 'Note body' }).first();
    await bodyAfter.waitFor({ state: 'visible', timeout: 15_000 });
    const bodyText = (await bodyAfter.textContent()) ?? '';
    check('the unsaved marker typed just before the update survived the reload', bodyText.includes(marker), `body="${bodyText}"`);
    check('the previously saved text is still present', bodyText.includes('first line'));
    check('reload waited for the pending autosave instead of racing it',
      result.timings.msFromTypingEndToBuildB >= 800,
      `${result.timings.msFromTypingEndToBuildB} ms from last key; ${result.timings.msFromUpdateCallToBuildB} ms from update call`);

    // The edit is durable after another reload on build B.
    await page.waitForTimeout(1_600);
    await page.reload();
    await waitForBoot(page);
    await waitForStore(page);
    await page.getByRole('heading', { name: title, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByRole('button', { name: new RegExp(`^${title}$`) }).first().click();
    const bodyAgain = (await page.getByRole('textbox', { name: 'Note body' }).first().textContent()) ?? '';
    check('the marker is durable after a further reload on build B', bodyAgain.includes(marker), `body="${bodyAgain}"`);
    const finalBuild = await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.getAttribute('content'));
    check('still on build B after the follow-up reload', finalBuild === 'b', `meta=${finalBuild}`);
    await page.screenshot({ path: `${evidence}/sw-update-after-build-b.png` });
    await context.close();
  }

  // ---------------- Scenario 2: first-visit tab (uncontrolled when registerSW ran) ----------------
  flip('a');
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    context.on('serviceworker', (worker) => {
      worker.on('console', (msg) => { if (msg.text().includes('[sw-event]')) console.log(`[sw-worker] ${msg.text()}`); });
    });
    await context.addInitScript(() => {
      const log = (...args) => console.info(`[sw-event] ${Math.round(performance.now())} ${args.join(' ')}`);
      navigator.serviceWorker?.addEventListener('controllerchange', () => log('controllerchange', navigator.serviceWorker.controller?.scriptURL ?? 'none'));
      window.addEventListener('beforeunload', () => log('beforeunload'));
      navigator.serviceWorker?.ready.then((r) => r.addEventListener('updatefound', () => {
        const w = r.installing;
        log('updatefound', w?.state);
        w?.addEventListener('statechange', () => log('worker-state', w.state));
      }));
    });
    const page = await context.newPage();
    let navigations = 0;
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) { navigations += 1; console.log(`[sw] first-visit navigation #${navigations}: ${frame.url()}`); } });
    page.on('console', (msg) => { if (msg.text().includes('[sw-event]')) console.log(`[sw] ${msg.text()}`); });
    await page.goto(`${base}/`);
    await waitForBoot(page);
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await waitForStore(page);
    await waitForControl(page);
    const controlledAtRegister = await page.evaluate(() => !!navigator.serviceWorker.controller);
    const navigationsBeforeUpdate = navigations;
    step('first-visit page claimed by the first worker (registerSW ran uncontrolled)', `controlled now=${controlledAtRegister}`);

    flip('b');
    const updateInfo = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const t0 = performance.now();
      try { await reg.update(); return { ok: true, ms: Math.round(performance.now() - t0) }; }
      catch (e) { return { ok: false, error: String(e), ms: Math.round(performance.now() - t0) }; }
    });
    const observation = await waitForActiveBuildUnchanged(page, 6_000);
    result.scenario2 = { updateInfo, ...observation, navigationsBeforeUpdate, navigations };
    step('first-visit tab after update check', JSON.stringify(result.scenario2));
    check('first-visit tab: new worker activated', observation.state?.active === 'activated', JSON.stringify(observation.state));
    // OBS-1 fix: a tab that was uncontrolled at registerSW time must reload itself onto B when the
    // waiting worker activates (instead of staying on the old bundle until a manual reload).
    check('OBS-1 first-visit tab: page reloads automatically onto build B when the update activates',
      observation.reloaded === true && observation.state?.meta === 'b',
      `reloaded=${observation.reloaded} meta=${observation.state?.meta} ms=${observation.ms}`);
    check('OBS-1 first-visit tab: exactly one automatic reload happened (no reload loop)',
      navigations - navigationsBeforeUpdate === 1,
      `reload navigations=${navigations - navigationsBeforeUpdate}`);
    // Stay a moment and confirm the reload loop does not continue.
    await page.waitForTimeout(3_000);
    const afterSettle = await page.evaluate(() => ({
      meta: document.querySelector('meta[name="qa2-build"]')?.getAttribute('content') ?? null,
      controlled: !!navigator.serviceWorker.controller,
      booted: !document.querySelector('#boot-splash'),
    }));
    check('OBS-1 first-visit tab: settled on build B after the automatic reload (no loop)',
      afterSettle.meta === 'b' && afterSettle.controlled && afterSettle.booted, JSON.stringify(afterSettle));
    result.scenario2.navigationsAfterSettle = navigations;
    result.scenario2.afterSettle = afterSettle;
    // Then a manual reload must still serve build B.
    await page.reload();
    await waitForBoot(page);
    const afterManualReload = await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.getAttribute('content'));
    check('first-visit tab: manual reload still serves build B', afterManualReload === 'b', `meta=${afterManualReload}`);
    result.scenario2.reloadedAutomatically = observation.reloaded;
    result.scenario2.afterManualReload = afterManualReload;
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

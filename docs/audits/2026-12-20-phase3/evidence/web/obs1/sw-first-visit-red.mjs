import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const port = Number(process.env.SW_PORT ?? 4193);
const base = `http://127.0.0.1:${port}`;
const root = process.env.SW_ROOT ?? '/tmp/notelikeus-web-p3/sw-red';
const evidence = process.env.SW_EVIDENCE ?? root + '/evidence';
const result = { ok: false, checks: [], lanes: {}, hashes: {} };
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const flip = (w) => execFileSync('ln', ['-sfn', `dist-${w}`, `${root}/current`]);
function check(name, passed, detail = '') { result.checks.push({ name, passed, detail }); console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); if (!passed) result.ok = true; }
const waitBoot = (p) => p.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
const waitStore = (p) => p.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20000 });
const waitControl = (p) => p.evaluate(async () => { await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true })); });
const meta = (p) => p.evaluate(() => document.querySelector('meta[name="qa3-build"]')?.getAttribute('content') ?? null);
async function enterGuest(p) { await p.goto(`${base}/`); await waitBoot(p); await p.getByRole('button', { name: 'Continue without an account' }).click(); await waitStore(p); await waitControl(p); }
async function update(p) { return p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); const t = performance.now(); try { await r.update(); return { ok: true, ms: Math.round(performance.now() - t) }; } catch (e) { return { ok: false, error: String(e), ms: Math.round(performance.now() - t) }; } }); }
const browser = await chromium.launch({ headless: true });
try {
  result.hashes.swA = sha(`${root}/dist-a/sw.js`); result.hashes.swB = sha(`${root}/dist-b/sw.js`);
  check('red builds distinct', result.hashes.swA !== result.hashes.swB);
  // Returning controlled visit (expected: plugin path still auto-reloads).
  flip('a');
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(() => { window.__controllerAtStart = !!navigator.serviceWorker?.controller; });
    const p = await ctx.newPage();
    let loads = 0; p.on('load', () => { loads += 1; });
    await enterGuest(p); await p.reload(); await waitBoot(p); await waitStore(p); await waitControl(p);
    const before = loads; flip('b'); const up = await update(p);
    let reloaded = false; for (let i = 0; i < 250; i += 1) { try { if ((await meta(p)) === 'b') { reloaded = true; break; } } catch {} await p.waitForTimeout(100); }
    result.lanes.returning = { controllerAtStart: await p.evaluate(() => window.__controllerAtStart), reloaded, update: up, loadsDelta: loads - before, meta: await meta(p) };
    check('old build: returning controlled tab still auto-reloads to B', reloaded, `meta=${result.lanes.returning.meta}, loadsDelta=${result.lanes.returning.loadsDelta}`);
    await ctx.close();
  }
  // First-visit uncontrolled tab (expected on old code: activates new worker but stays on A).
  flip('a');
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(() => { window.__controllerAtStart = !!navigator.serviceWorker?.controller; });
    const p = await ctx.newPage();
    let loads = 0; p.on('load', () => { loads += 1; });
    await enterGuest(p);
    const controllerAtStart = await p.evaluate(() => window.__controllerAtStart);
    const before = loads; flip('b'); const up = await update(p);
    let reloaded = false; for (let i = 0; i < 60; i += 1) { try { if ((await meta(p)) === 'b') { reloaded = true; break; } } catch {} await p.waitForTimeout(100); }
    const swState = await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return { active: r?.active?.state, waiting: r?.waiting?.state, installing: r?.installing?.state }; });
    result.lanes.firstVisit = { controllerAtStart, reloadedAutomatically: reloaded, update: up, loadsDelta: loads - before, meta: await meta(p), swState };
    check('old build: first-visit tab does NOT auto-reload (OBS-1 reproduced)', reloaded === false, `meta=${result.lanes.firstVisit.meta}, loadsDelta=${result.lanes.firstVisit.loadsDelta}, sw=${JSON.stringify(swState)}`);
    // Then a manual reload serves B (the worker did activate).
    await p.reload(); await waitBoot(p);
    result.lanes.firstVisit.afterManualReload = await meta(p);
    check('old build: first-visit manual reload serves B', result.lanes.firstVisit.afterManualReload === 'b');
    await ctx.close();
  }
} catch (e) { result.error = String(e?.stack ?? e); console.error(e); }
await browser.close();
result.ok = result.checks.every((c) => c.passed);
writeFileSync(`${evidence}/sw-first-visit-red.json`, JSON.stringify(result, null, 2));
console.log(`red result ok=${result.ok}`);

import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
const root = '/mnt/dev-data/archive/notelikeus-p4qa/sw-builds';
const base = 'http://127.0.0.1:4286';
execFileSync('ln', ['-sfn', 'dist-a', `${root}/current`]);
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
context.on('serviceworker', (w) => {
  console.log('[worker started]', w.url());
  w.on('console', (m) => console.log('[worker console]', m.type(), m.text()));
  w.on('close', () => console.log('[worker closed]', w.url()));
});
const page = await context.newPage();
page.on('console', (m) => console.log('[page console]', m.type(), m.text()));
page.on('pageerror', (e) => console.log('[page error]', String(e)));
page.on('framenavigated', (f) => { if (f === page.mainFrame()) console.log('[navigated]', f.url()); });
await page.goto(base + '/');
await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
await page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  window.__events = [];
  const reg = await navigator.serviceWorker.getRegistration();
  reg.addEventListener('updatefound', () => {
    window.__events.push(['updatefound', reg.installing?.state]);
    const nw = reg.installing;
    if (nw) nw.addEventListener('statechange', () => window.__events.push(['statechange', nw.state]));
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => window.__events.push(['controllerchange', navigator.serviceWorker.controller?.scriptURL]));
});
// Return-visit shape: the page is already controlled when registerSW runs.
await page.reload();
await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
await page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  window.__events = [];
  const reg = await navigator.serviceWorker.getRegistration();
  reg.addEventListener('updatefound', () => {
    window.__events.push(['updatefound', reg.installing?.state]);
    const nw = reg.installing;
    if (nw) nw.addEventListener('statechange', () => window.__events.push(['statechange', nw.state]));
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => window.__events.push(['controllerchange', navigator.serviceWorker.controller?.scriptURL]));
});
console.log('after reload: controlled =', await page.evaluate(() => !!navigator.serviceWorker.controller));
console.log('meta before:', await page.evaluate(() => document.querySelector('meta[name="qa2-build"]')?.content));
execFileSync('ln', ['-sfn', 'dist-b', `${root}/current`]);
console.log('flipped to B; calling update');
const updateInfo = await page.evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration();
  const t0 = performance.now();
  try { await reg.update(); return { ok: true, ms: Math.round(performance.now() - t0) }; }
  catch (e) { return { ok: false, error: String(e), ms: Math.round(performance.now() - t0) }; }
});
console.log('update:', JSON.stringify(updateInfo));
for (let i = 0; i < 16; i += 1) {
  await page.waitForTimeout(500);
  const diag = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const s = (w) => w ? w.state : null;
    return { meta: document.querySelector('meta[name="qa2-build"]')?.content, installing: s(reg?.installing), waiting: s(reg?.waiting), active: s(reg?.active), events: window.__events, caches: await caches.keys() };
  }).catch((e) => ({ error: String(e) }));
  console.log(`t=${(i + 1) * 500}ms`, JSON.stringify(diag));
}
await browser.close();

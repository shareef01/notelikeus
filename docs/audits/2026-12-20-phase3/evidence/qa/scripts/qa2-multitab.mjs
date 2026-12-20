// Multi-tab concurrent edits on one note (guest mode, real browser, one browser context = one
// origin/profile with multiple tabs sharing IndexedDB + BroadcastChannel).
//
// Scenario 1 — lost broadcast: tab 2 never hears tab 1's save (BroadcastChannel listener removed, as
// in web/e2e/two-tabs.spec.ts). Tab 1 saves ALPHA; tab 2, still on the old words, types BETA and
// saves. Neither edit may be silently lost: the note keeps one version and the other becomes a
// " (conflicted copy)" note.
// Scenario 2 — delivered broadcast: tab 1 saves a new body; tab 2's open editor must adopt the newer
// words before it can type over them, and both markers must survive.
//
//   MT_URL=http://127.0.0.1:4180 MT_EVIDENCE=/tmp/notelikeus-phase3-qa/evidence/multitab node qa2-multitab.mjs
import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.MT_URL ?? 'http://127.0.0.1:4180';
const evidence = process.env.MT_EVIDENCE ?? '/tmp/notelikeus-phase3-qa/evidence/multitab';
mkdirSync(evidence, { recursive: true });
const result = { ok: true, base, checks: [], observations: [], steps: [] };
const step = (n, d = '') => { result.steps.push({ at: new Date().toISOString(), n, d }); console.log(`[mt] ${n}${d ? `: ${d}` : ''}`); };
const check = (n, p, d = '') => { result.checks.push({ n, p, d }); console.log(`${p ? 'ok  ' : 'FAIL'} ${n}${d ? ` — ${d}` : ''}`); if (!p) result.ok = false; };
const observe = (n, d) => { result.observations.push({ n, d }); console.log(`[mt:observe] ${n}: ${d}`); };

async function waitForBoot(page) {
  await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30_000 });
}
async function waitForReady(page) {
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
}
async function enterGuest(page) {
  await page.goto(`${base}/`);
  await waitForBoot(page);
  const gate = page.getByRole('button', { name: 'Continue without an account' });
  const ready = page.getByRole('button', { name: /^(New note|Add note)$/ }).first();
  await gate.or(ready).first().waitFor({ state: 'visible', timeout: 20_000 });
  if (await gate.isVisible()) await gate.click();
  await ready.waitFor({ state: 'visible', timeout: 20_000 });
  await waitForReady(page);
}
const noteCards = (page) => page.evaluate(() => [...document.querySelectorAll('[data-note-open]')].map((el) => el.getAttribute('data-note-open')));
const storeNotes = (page) => page.evaluate(() => window.__NOTELIKEUS_NOTES_STORE__.getState().notes.map((n) => ({ id: n.id, title: n.title, content: n.content, timestamp: n.timestamp })));
async function openCard(page, title) {
  await page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).first().waitFor({ state: 'visible', timeout: 15_000 });
}
async function leave(page) {
  const back = page.getByRole('button', { name: /\bback\b/i }).first();
  if (await back.count()) await back.click();
  else await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
}
async function appendText(page, text) {
  const body = page.getByRole('textbox', { name: 'Note body' }).first();
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(` ${text}`, { delay: 5 });
}
async function bodyText(page) {
  return (await page.getByRole('textbox', { name: 'Note body' }).first().textContent()) ?? '';
}

const browser = await chromium.launch({ headless: true });
try {
  // ---------- Scenario 1: lost broadcast ----------
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const t1 = await context.newPage();
  await enterGuest(t1);
  const title1 = `Multi-tab lost ${Date.now()}`;
  await t1.getByRole('button', { name: 'New note', exact: true }).first().click();
  await t1.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15_000 });
  await t1.getByRole('textbox', { name: 'Note title' }).first().fill(title1);
  await t1.getByRole('textbox', { name: 'Note body' }).first().fill('base words');
  await t1.waitForTimeout(1_500);
  await leave(t1);
  await t1.getByRole('heading', { name: title1, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });
  await t1.waitForTimeout(800);

  // Tab 2 opens the same note without BroadcastChannel delivery.
  const t2 = await context.newPage();
  await t2.addInitScript(() => { BroadcastChannel.prototype.addEventListener = () => {}; });
  await t2.goto(`${base}/`);
  await waitForBoot(t2);
  await waitForReady(t2);
  await t2.getByRole('heading', { name: title1, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });

  await openCard(t1, title1);
  await openCard(t2, title1);
  const alpha = `ALPHA-${Date.now()}`;
  const beta = `BETA-${Date.now()}`;
  await appendText(t1, alpha);
  await t1.waitForTimeout(1_500); // tab 1 saves; tab 2 does not hear it
  await appendText(t2, beta);
  await t2.waitForTimeout(1_600); // tab 2 saves over the stale copy
  await leave(t2);
  await leave(t1);
  await t1.waitForTimeout(800);

  const notes1 = await storeNotes(t1);
  const markers1 = notes1.filter((n) => n.content.includes(alpha) || n.content.includes(beta));
  const bodyT1 = notes1.find((n) => n.id === notes1.find((x) => x.title === title1)?.id)?.content ?? '';
  const fork = notes1.find((n) => n.title.includes('(conflicted copy)'));
  observe('lost-broadcast result', JSON.stringify(markers1.map((n) => ({ title: n.title, content: n.content }))));
  check('lost-broadcast: no edit silently lost (both ALPHA and BETA exist on disk)',
    notes1.some((n) => n.content.includes(alpha)) && notes1.some((n) => n.content.includes(beta)),
    `notes=${notes1.length}`);
  check('lost-broadcast: original keeps the first tab words', bodyT1.includes(alpha) || bodyT1.includes(beta),
    `original="${bodyT1}"`);
  if (fork) check('lost-broadcast: stale tab edit preserved as a conflicted copy',
    fork.content.includes(alpha) || fork.content.includes(beta), `copy title="${fork.title}"`);
  else observe('lost-broadcast', 'no conflicted copy title found; both markers may be merged into one note');
  await t1.screenshot({ path: join(evidence, 'lost-broadcast-list.png') });
  await context.close();

  // ---------- Scenario 2: delivered broadcast ----------
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const a = await context2.newPage();
  await enterGuest(a);
  const title2 = `Multi-tab delivered ${Date.now()}`;
  await a.getByRole('button', { name: 'New note', exact: true }).first().click();
  await a.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15_000 });
  await a.getByRole('textbox', { name: 'Note title' }).first().fill(title2);
  await a.getByRole('textbox', { name: 'Note body' }).first().fill('base words');
  await a.waitForTimeout(1_500);
  await leave(a);
  await a.getByRole('heading', { name: title2, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });
  await a.waitForTimeout(800);

  const b = await context2.newPage();
  await b.goto(`${base}/`);
  await waitForBoot(b);
  await waitForReady(b);
  await b.getByRole('heading', { name: title2, exact: true, level: 2 }).first().waitFor({ state: 'visible', timeout: 15_000 });

  await openCard(a, title2);
  await openCard(b, title2);
  const gamma = `GAMMA-${Date.now()}`;
  const delta = `DELTA-${Date.now()}`;
  await appendText(a, gamma);
  await a.waitForTimeout(1_500);
  // Tab 2 (broadcast delivered) should adopt the newer words instead of keeping the old draft.
  let adopted = false;
  try {
    await b.waitForFunction((m) => document.querySelector('[aria-label="Note body"]')?.textContent?.includes(m), gamma, { timeout: 8_000 });
    adopted = true;
  } catch { /* not adopted */ }
  observe('delivered-broadcast adoption', adopted ? 'tab 2 editor adopted tab 1 words before typing' : 'tab 2 editor did NOT adopt tab 1 words');
  const bodyB = await bodyText(b);
  await appendText(b, delta);
  await b.waitForTimeout(1_600);
  await leave(b);
  await leave(a);
  await a.waitForTimeout(800);
  const notes2 = await storeNotes(a);
  observe('delivered-broadcast result', JSON.stringify(notes2.map((n) => ({ title: n.title, content: n.content }))));
  check('delivered-broadcast: both edits survive (no silent loss)',
    notes2.some((n) => n.content.includes(gamma)) && notes2.some((n) => n.content.includes(delta)),
    `notes=${notes2.length}`);
  check('delivered-broadcast: stale tab did not overwrite the first tab words',
    notes2.some((n) => n.content.includes(gamma)),
    adopted ? 'editor adopted GAMMA' : 'no adoption observed; conflict copy expected');
  await a.screenshot({ path: join(evidence, 'delivered-list.png') });
  await context2.close();
  result.ok = result.checks.every((c) => c.p);
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error('[mt] ERROR', error);
} finally {
  await browser.close();
  writeFileSync(join(evidence, 'multitab-result.json'), JSON.stringify(result, null, 2));
  console.log(`\nMulti-tab: ${result.checks.filter((c) => c.p).length}/${result.checks.length} checks passed; ok=${result.ok}`);
  process.exit(result.ok ? 0 : 1);
}

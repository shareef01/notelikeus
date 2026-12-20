import { firefox } from '@playwright/test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const base = 'http://127.0.0.1:4195';
const browser = await firefox.launch({ headless: true });
async function run(name, newIds) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const events = [];
  page.on('crash', () => events.push('crash'));
  let axeRes = null, after = null;
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    const menu = page.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible().catch(() => false)) await menu.click();
    await page.getByRole('button', { name: 'Edit labels' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit labels' });
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByLabel('Create new label').fill('Work');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await dialog.getByRole('button', { name: /^Work No notes$/ }).first().waitFor({ state: 'visible' });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' });
    if (newIds) await page.evaluate((ids) => {
      const b = document.querySelector('button[aria-labelledby]');
      const old = b.getAttribute('aria-labelledby').split(' ');
      old.forEach((id, i) => { const el = document.getElementById(id); if (el) el.id = ids[i]; });
      b.setAttribute('aria-labelledby', ids.join(' '));
    }, newIds);
    await page.addScriptTag({ path: axePath });
    axeRes = await page.evaluate(async () => {
      try { const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa'] }, resultTypes: ['violations'] }); return { ok: true, n: r.violations.length }; }
      catch (e) { return { ok: false, error: String(e).slice(0, 120) }; }
    });
    await page.waitForTimeout(1500);
    after = await page.evaluate(() => ({ alive: true, ids: [...document.querySelectorAll('[id]')].map(e => e.id) })).catch((e) => ({ alive: false, error: String(e).slice(0, 100) }));
  } catch (e) { after = { setupError: String(e).slice(0, 150) }; }
  console.log(`${name}: axe=${JSON.stringify(axeRes)} afterWait=${JSON.stringify(after)} events=${JSON.stringify(events)}`);
  await ctx.close().catch(() => {});
}
await run('baseline (labels-row-0-name / labels-row-0)', null);
await run('renamed (labels-row-0-name / labels-row-0-count)', ['labels-row-0-name', 'labels-row-0-count']);
await run('renamed (a-b / a)', ['a-b', 'a']);
await browser.close();

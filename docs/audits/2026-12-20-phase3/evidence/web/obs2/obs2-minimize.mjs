import { firefox } from '@playwright/test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const base = 'http://127.0.0.1:4194';
const browser = await firefox.launch({ headless: true });
async function scenario(name, mutate) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const events = [];
  page.on('crash', () => events.push('page:crash'));
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
    const menu = page.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible().catch(() => false)) await menu.click();
    await page.getByRole('button', { name: 'Edit labels' }).click();
    await page.getByRole('dialog', { name: 'Edit labels' }).waitFor({ state: 'visible' });
    await page.getByLabel('Create new label').fill('Work');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: /^Work No notes$/ }).first().waitFor({ state: 'visible' });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' });
    if (mutate) await page.evaluate(mutate);
    await page.addScriptTag({ path: axePath });
    let res;
    try {
      res = await page.evaluate(async () => {
        try {
          const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] });
          return { ok: true, violations: r.violations.map((v) => v.id) };
        } catch (e) { return { ok: false, error: String(e).slice(0, 160) }; }
      });
    } catch (e) { res = { crashed: true, error: String(e?.message ?? e).slice(0, 160) }; }
    console.log(`${events.length ? 'CRASH' : res.ok ? 'OK   ' : 'ERR  '} ${name} => ${JSON.stringify(res)}`);
    if (name === 'baseline') {
      const html = await page.evaluate(() => document.querySelector('button[aria-labelledby]')?.outerHTML ?? '').catch(() => '');
      console.log('ROW HTML:', html.slice(0, 600));
    }
  } catch (e) { console.log(`SETUP-ERR ${name}: ${String(e).slice(0, 200)}`); }
  await ctx.close().catch(() => {});
}
const scenarios = [
  ['baseline', null],
  ['strip aria-labelledby', () => document.querySelectorAll('[aria-labelledby]').forEach((e) => e.removeAttribute('aria-labelledby'))],
  ['strip all id attrs', () => document.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'))],
  ['strip aria-labelledby + ids', () => { document.querySelectorAll('[aria-labelledby]').forEach((e) => e.removeAttribute('aria-labelledby')); document.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id')); }],
  ['remove rename/delete icon buttons', () => document.querySelectorAll('button[aria-label^="Rename"],button[aria-label^="Delete"]').forEach((e) => e.remove())],
  ['remove create form', () => document.querySelector('form')?.remove()],
  ['remove svg icons', () => document.querySelectorAll('svg').forEach((e) => e.remove())],
  ['remove dialog class attr', () => document.querySelector('[role="dialog"]')?.removeAttribute('class')],
  ['strip class attrs inside dialog', () => document.querySelectorAll('[role="dialog"], [role="dialog"] *').forEach((e) => e.removeAttribute('class'))],
  ['strip class attrs whole document', () => document.querySelectorAll('[class]').forEach((e) => e.removeAttribute('class'))],
  ['strip style tags', () => document.querySelectorAll('style,link[rel="stylesheet"]').forEach((e) => e.remove())],
  ['replace label button content with plain text', () => { const b = document.querySelector('button[aria-labelledby]'); if (b) { b.removeAttribute('aria-labelledby'); b.textContent = 'Work No notes'; } }],
  ['remove label row container (control -> no rows)', () => { const b = document.querySelector('button[aria-labelledby]'); b?.closest('div.space-y-0')?.remove(); }],
];
for (const [name, fn] of scenarios) await scenario(name, fn);
await browser.close();

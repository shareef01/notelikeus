import { firefox } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const base = process.env.OBS2_BASE ?? 'http://127.0.0.1:4194';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const browser = await firefox.launch({ headless: true });
async function fresh() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const events = [];
  page.on('crash', () => events.push('page:crash'));
  page.on('pageerror', (e) => events.push(`pageerror:${String(e).slice(0, 120)}`));
  page.on('console', (m) => { if (m.type() === 'error') events.push(`console:${m.text().slice(0, 120)}`); });
  await page.goto(base + '/');
  await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
  return { ctx, page, events };
}
async function enterGuest(page) {
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
}
async function openLabels(page) {
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByRole('button', { name: 'Edit labels' }).click();
  await page.getByRole('dialog', { name: 'Edit labels' }).waitFor({ state: 'visible' });
}
async function scan(page, opts = {}) {
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' });
  let b = new AxeBuilder({ page }).withTags(opts.tags ?? WCAG);
  if (opts.disableRules) b = b.disableRules(opts.disableRules);
  const t = Date.now();
  try {
    const r = await b.analyze();
    return { ok: true, violations: r.violations.map((v) => v.id), ms: Date.now() - t };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 300), ms: Date.now() - t };
  }
}
const out = [];
async function variant(name, fn) {
  const { ctx, page, events } = await fresh();
  let result;
  try { result = await fn(page, events); } catch (e) { result = { setupError: String(e).slice(0, 250) }; }
  console.log(`\n=== ${name} ===\n${JSON.stringify({ ...result, events }, null, 2)}`);
  out.push({ name, result, events });
  await ctx.close().catch(() => {});
}
await variant('A entry screen axe', async (page) => await scan(page));
await variant('B notes grid axe', async (page) => { await enterGuest(page); return await scan(page); });
await variant('C labels dialog no rows axe', async (page) => { await enterGuest(page); await openLabels(page); return await scan(page); });
await variant('D labels dialog + Work row axe (WCAG)', async (page) => {
  await enterGuest(page); await openLabels(page);
  await page.getByLabel('Create new label').fill('Work');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: /^Work No notes$/ }).first().waitFor({ state: 'visible' });
  return await scan(page);
});
await variant('E labels dialog + Work row axe (disable color-contrast)', async (page) => {
  await enterGuest(page); await openLabels(page);
  await page.getByLabel('Create new label').fill('Work');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: /^Work No notes$/ }).first().waitFor({ state: 'visible' });
  return await scan(page, { disableRules: ['color-contrast'] });
});
await variant('F labels dialog + Work row axe (wcag2a only)', async (page) => {
  await enterGuest(page); await openLabels(page);
  await page.getByLabel('Create new label').fill('Work');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: /^Work No notes$/ }).first().waitFor({ state: 'visible' });
  return await scan(page, { tags: ['wcag2a'] });
});
await browser.close();
console.log('\nSUMMARY', JSON.stringify(out.map((o) => ({ name: o.name, ok: o.result?.ok, error: o.result?.error, violations: o.result?.violations, ms: o.result?.ms, events: o.events })), null, 1));

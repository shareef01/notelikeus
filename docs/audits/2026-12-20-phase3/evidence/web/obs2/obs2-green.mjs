import { chromium, firefox } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const base = 'http://127.0.0.1:4195';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const results = [];
async function lane(engine, label, options) {
  const browser = await engine.launch({ headless: true });
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const events = [];
  page.on('crash', () => events.push('page:crash'));
  let out;
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 });
    const menu = page.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible().catch(() => false)) await menu.click();
    await page.getByRole('button', { name: 'Continue without an account' }).click().catch(async () => {
      // mobile/desktop: if a gate button is not present, guest mode may already be active
    });
    await page.getByRole('button', { name: 'Open menu' }).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const menu2 = page.getByRole('button', { name: 'Open menu' });
    if (await menu2.isVisible().catch(() => false)) await menu2.click();
    await page.getByRole('button', { name: 'Edit labels' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit labels' });
    await dialog.waitFor({ state: 'visible', timeout: 15000 });
    await dialog.getByLabel('Create new label').fill('Work');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    const rowButton = dialog.getByRole('button', { name: /^Work No notes$/ }).first();
    await rowButton.waitFor({ state: 'visible', timeout: 15000 });
    const ids = await rowButton.evaluate((el) => ({
      labelledby: el.getAttribute('aria-labelledby'),
      targetIds: (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? null),
    }));
    const accessibleName = await rowButton.evaluate((el) => el.getAttribute('aria-labelledby'));
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' });
    const scan = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    out = { ok: true, ids, accessibleName, violations: scan.violations.map((v) => v.id) };
  } catch (e) {
    out = { ok: false, error: String(e?.message ?? e).slice(0, 220) };
  }
  console.log(`${events.length ? 'CRASH' : out.ok ? 'OK   ' : 'FAIL '} ${label} => ${JSON.stringify({ ...out, events })}`);
  results.push({ label, ...out, events });
  await ctx.close().catch(() => {});
  await browser.close().catch(() => {});
}
await lane(chromium, 'chromium desktop', { viewport: { width: 1280, height: 800 } });
await lane(chromium, 'mobile-chrome', { viewport: { width: 393, height: 851 }, hasTouch: true, isMobile: true });
await lane(firefox, 'firefox desktop', { viewport: { width: 1280, height: 800 } });
await lane(firefox, 'mobile-firefox', { viewport: { width: 393, height: 851 }, hasTouch: true });
console.log('\nRESULT', JSON.stringify({ ok: results.every((r) => r.ok && r.violations?.length === 0 && r.events.length === 0), results }, null, 1));

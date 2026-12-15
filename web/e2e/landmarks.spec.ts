import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openNewNote } from './helpers/newNote';

/**
 * Page structure for screen readers: one h1, one banner, and no content outside a landmark. These are
 * best-practice rules, which the WCAG-tagged scan in accessibility.spec.ts does not run.
 */
const RULES = ['page-has-heading-one', 'region', 'landmark-no-duplicate-banner', 'landmark-unique', 'landmark-one-main'];

for (const width of [390, 1366]) {
  test(`the list and the editor have clean landmarks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Notes' })).toBeAttached();

    const scan = async () =>
      (await new AxeBuilder({ page }).withRules(RULES).analyze()).violations.map(
        (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      );
    expect(await scan()).toEqual([]);

    await openNewNote(page);
    await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });
    expect(await scan()).toEqual([]);
  });
}

test.describe('the iOS Add to Home Screen hint', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });

  test('sits in a labelled region, not loose on the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    await expect(page.getByRole('region', { name: 'Install Notelikeus' })).toBeVisible({ timeout: 10_000 });
    const violations = (await new AxeBuilder({ page }).withRules(RULES).analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});

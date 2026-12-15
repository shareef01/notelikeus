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

    const scan = () => new AxeBuilder({ page }).withRules(RULES).analyze();
    expect((await scan()).violations.map((v) => v.id)).toEqual([]);

    await openNewNote(page);
    await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });
    expect((await scan()).violations.map((v) => v.id)).toEqual([]);
  });
}

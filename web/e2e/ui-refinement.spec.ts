import { expect, test, type Page } from '@playwright/test';
import { enterGuestBoard, seedVisualBoard } from './helpers/visualFixture';

/**
 * Regressions for the confirmed interaction issues of the UI/UX refinement pass (UX-03, UX-04,
 * UX-05), on the shared synthetic board. Desktop Chromium only: they need a hovering pointer.
 */
test.beforeEach(({ browserName }, testInfo) => {
  test.skip(browserName !== 'chromium' || testInfo.project.name !== 'chromium', 'hover behaviour is checked once, on desktop Chromium');
});

const toolbars = (page: Page) => page.locator('[data-quick-actions]');
const visibleToolbars = (page: Page) =>
  toolbars(page).evaluateAll((els) => els.filter((el) => Number(getComputedStyle(el).opacity) > 0.5).length);
const card = (page: Page, title: string) => page.locator(`[data-note-open][aria-label*="${title}"]`).first();

test('UX-03: returning from a note does not leave its toolbar up while another card is hovered', async ({ page }) => {
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  await card(page, 'Groceries').click();
  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  await card(page, 'Reading list').hover();
  // Focus returns to the opened card once the editor has closed; give it time, then count.
  await page.waitForTimeout(800);
  expect(await visibleToolbars(page)).toBe(1);
});

test('UX-03: a keyboard-focused card keeps its toolbar', async ({ page }) => {
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  await page.mouse.move(2, 2);
  await page.locator('[data-note-open]').first().focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-note-open]').first()).toBeFocused();
  await expect.poll(() => visibleToolbars(page)).toBe(1);
});

test('UX-04: the only pinned note offers neither reorder arrow', async ({ page }) => {
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  const pinned = page.locator('[data-note-open][aria-label*="Quarterly planning"]').locator('xpath=..');
  await expect(pinned.getByRole('button', { name: 'Move up' })).toHaveCount(0);
  await expect(pinned.getByRole('button', { name: 'Move down' })).toHaveCount(0);
  await expect(pinned.getByRole('button', { name: /unpin/i })).toHaveCount(1);
  const first = card(page, 'Groceries').locator('xpath=..');
  await expect(first.getByRole('button', { name: 'Move up' })).toHaveCount(0);
  await expect(first.getByRole('button', { name: 'Move down' })).toHaveCount(1);
});

test('UX-05: the chosen theme keeps its preview uncovered; the check sits on the corner', async ({ page }) => {
  await enterGuestBoard(page, 1366, 900);
  await page.getByRole('button', { name: 'Account and settings' }).click();
  const group = page.getByRole('radiogroup', { name: 'Accent' });
  const blue = group.getByRole('radio', { name: 'Blue' });
  await blue.click();
  await expect(blue).toHaveAttribute('aria-checked', 'true');
  const geometry = await blue.evaluate((el) => {
    const badgeEl = el.querySelector('[data-swatch-check]')!;
    const badge = badgeEl.getBoundingClientRect();
    const disc = badgeEl.parentElement!.firstElementChild!.getBoundingClientRect();
    const dot = disc.left + disc.width / 2;
    return { badgeLeft: badge.left, discCentre: dot, discTop: disc.top, badgeBottom: badge.bottom, discCentreY: disc.top + disc.height / 2 };
  });
  // The badge is in the upper-right corner, clear of the centre where the accent dot is drawn.
  expect(geometry.badgeLeft).toBeGreaterThan(geometry.discCentre);
  expect(geometry.badgeBottom).toBeLessThan(geometry.discCentreY);
});

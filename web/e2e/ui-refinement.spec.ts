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

test('UX-09: Note options keeps Done in view while scrolling and sets Delete apart from Share and Download', async ({ page }) => {
  // A short viewport makes the sheet scroll internally on every width.
  await enterGuestBoard(page, 390, 380);
  await seedVisualBoard(page);
  await card(page, 'Reading list').click();
  await page.getByRole('button', { name: 'More options', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Note options' });
  await expect(dialog).toBeVisible();
  const done = dialog.getByRole('button', { name: 'Done', exact: true });
  const del = dialog.getByRole('button', { name: 'Delete note' });
  const download = dialog.getByRole('button', { name: /Download as Markdown/ });

  // Reach the bottom with the pointer over the sheet; Done must still be on screen.
  await dialog.hover({ position: { x: 20, y: 120 } });
  for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 600);
  await expect(del).toBeInViewport({ ratio: 1 });
  await expect(done).toBeInViewport({ ratio: 1 });

  // Delete is not in the same group as Share and Download.
  const apart = await dialog.evaluate((d) => {
    const find = (text: string) => [...d.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))!;
    return find('Delete note').closest('section') !== find('Download').closest('section');
  });
  expect(apart).toBe(true);
  void download;

  // Keyboard: Escape closes and focus returns to the opener.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More options', exact: true }).first()).toBeFocused();
});

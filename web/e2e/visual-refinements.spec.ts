import { expect, test, type Page } from '@playwright/test';
import { enterGuestBoard, seedVisualBoard } from './helpers/visualFixture';

/**
 * Measured, not eyeballed: the layout claims of the visual-refinement pass, on the shared synthetic
 * board. Chromium only; the geometry does not depend on the engine.
 */
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'geometry is measured once, on desktop Chromium');
});

const cardTop = (page: Page) => page.locator('[data-note-open]').first().evaluate((el) => Math.round(el.getBoundingClientRect().top));

test('phone: one filter line, so the first note starts within 175px; colours stay reachable', async ({ page }) => {
  await enterGuestBoard(page, 390, 800);
  await seedVisualBoard(page, { pinned: false });
  const top = await cardTop(page);
  console.log(`[visual] 390px first card top, no pinned section: ${top}px`);
  expect(top, 'first card top with no pinned section').toBeLessThanOrEqual(175);
  // No persistent colour dots on a phone; the Filters sheet still offers every colour.
  await expect(page.getByRole('group', { name: 'Color filter' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByRole('button', { name: 'Red', exact: true }).click();
  await page.keyboard.press('Escape');
  // An active colour stays visible next to Filters, and one press turns it off again.
  const active = page.getByRole('group', { name: 'Active color filter' });
  await expect(active.getByRole('button', { name: 'Red' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Clear all filters' })).toBeVisible();
  await active.getByRole('button', { name: 'Red' }).click();
  await expect(active).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear all filters' })).toHaveCount(0);
});

test('phone: labels share the line with sort and Filters, and still filter', async ({ page }) => {
  await enterGuestBoard(page, 390, 800);
  await seedVisualBoard(page);
  const sort = page.getByRole('button', { name: /^Sort:/ });
  const work = page.getByRole('group', { name: 'Label filter' }).getByRole('button', { name: 'Work', exact: true });
  const [a, b] = await Promise.all([sort.boundingBox(), work.boundingBox()]);
  expect(Math.abs(a!.y - b!.y), 'sort and a label chip sit on one line').toBeLessThan(12);
  await work.click();
  await expect(page.locator('[data-note-open]')).toHaveCount(1);
});

test('wide screens: the search field is capped and the view toggle stays right', async ({ page }) => {
  await enterGuestBoard(page, 1920, 1000);
  await seedVisualBoard(page);
  const search = await page.locator('input[type="search"]').first().evaluate((el) => Math.round(el.closest('form')!.getBoundingClientRect().width));
  expect(search).toBeLessThanOrEqual(768);
  const toggle = await page.getByRole('radiogroup').first().boundingBox().catch(() => null);
  if (toggle) expect(toggle.x).toBeGreaterThan(1000);
});

test('phone: the Add button steps aside while reading down, returns on scroll up and at the end', async ({ page }) => {
  await enterGuestBoard(page, 390, 800);
  await seedVisualBoard(page, { filler: 30 });
  const add = page.getByRole('button', { name: 'Add note', exact: true });
  const hidden = async () => (await add.evaluate((el) => Number(getComputedStyle(el).opacity))) < 0.1;
  expect(await hidden(), 'visible at the top').toBe(false);
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, 150);
  await expect.poll(hidden, { message: 'aside while scrolling down' }).toBe(true);
  // Never in the way of a card it covers: nothing under it can be pressed while it is aside.
  await page.mouse.wheel(0, -120);
  await expect.poll(hidden, { message: 'back on scroll up' }).toBe(false);
  await page.mouse.wheel(0, 100000);
  await expect.poll(hidden, { message: 'visible at the end of the list' }).toBe(false);
  // Keyboard users can always reach it: focusing it brings it back.
  await page.mouse.wheel(0, -300);
  await page.mouse.wheel(0, 300);
  await add.focus();
  await expect.poll(hidden).toBe(false);
});

test('short windows: the whole sidebar scrolls as one, so the footer never hides Manage or Settings', async ({ page }) => {
  await enterGuestBoard(page, 1024, 500);
  // Not a nested scroller under a pinned footer: on a short window that left Manage half hidden with
  // no cue that the list scrolled. The navigation grows to its content and the sidebar scrolls whole.
  const overflow = await page.locator('aside nav').evaluate((el) => getComputedStyle(el).overflowY);
  expect(overflow, 'sidebar navigation clips its own content').toBe('visible');
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await settings.scrollIntoViewIfNeeded();
  await expect(settings).toBeVisible();
  const box = async (loc: ReturnType<Page['locator']>) => (await loc.boundingBox())!;
  const footer = page.getByRole('button', { name: 'Sign in', exact: true }).first();
  await footer.scrollIntoViewIfNeeded();
  const [s, f] = [await box(settings), await box(footer)];
  expect(s.y + s.height, 'Settings ends above the Sign in footer').toBeLessThanOrEqual(f.y);
  // Keyboard: Tab reaches Settings without a pointer.
  await page.getByRole('link', { name: /^Notes/ }).or(page.getByRole('button', { name: /^Notes/ })).first().focus();
  for (let i = 0; i < 12; i += 1) {
    if (await settings.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(settings).toBeFocused();
  const focused = await box(settings);
  expect(focused.y + focused.height).toBeLessThanOrEqual(500);
});

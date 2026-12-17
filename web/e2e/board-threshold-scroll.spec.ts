import { expect, test, type Page } from '@playwright/test';

// The board swaps its layout when it grows past 1,500 items (sections that unmount off-screen) and
// back below it. An edit that crosses that line while someone is reading far down must not move
// their place. Measured on main: the first card in view stays within a pixel; where the board has
// several columns the new sections restart rows every 80 notes, so the row can hold up to two
// different neighbours, never a different place.
test.use({ trace: 'off' });
test.beforeEach(({ browserName }, testInfo) => {
  test.skip(browserName !== 'chromium' || testInfo.project.name !== 'chromium', 'geometry is measured once, on desktop Chromium');
});

async function seed(page: Page, count: number, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate((total) => {
    const make = (i: number) => ({
      id: `n${i}`, localId: i + 1, title: `Note ${i}`, content: `Body of note ${i}`, color: 0, timestamp: 1_700_000_000_000 - i * 1000,
      isPinned: false, isArchived: false, isTrashed: false, position: i, reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [],
    });
    (window as any).__make = make;
    (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes(Array.from({ length: total }, (_, i) => make(i)));
  }, count);
  await expect(page.locator('[data-note-open]').first()).toBeVisible();
}

const frames = (page: Page) =>
  page.evaluate(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });

/** Scrolls until note [index] is mounted, then puts it in the middle of the screen. */
async function readAt(page: Page, index: number): Promise<void> {
  const card = page.locator(`[data-note-open="n${index}"]`);
  for (let step = 0; step < 80 && (await card.count()) === 0; step += 1) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await frames(page);
    await page.waitForTimeout(120);
  }
  await expect(card, `note ${index} should have mounted while scrolling down`).toHaveCount(1);
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await frames(page);
  await page.waitForTimeout(400);
  await frames(page);
}

/** The first card whose bottom is below the top of the screen: where the reader is. */
const firstInView = (page: Page) =>
  page.evaluate(() => {
    const card = [...document.querySelectorAll<HTMLElement>('[data-note-open]')].find((c) => c.getBoundingClientRect().bottom > 0);
    return { index: Number(card?.dataset.noteOpen?.slice(1)), top: Math.round(card?.getBoundingClientRect().top ?? NaN), scrollY: Math.round(scrollY) };
  });

const edit = (page: Page, code: string) =>
  page.evaluate(async (body) => {
    const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
    store.getState().setNotes(new Function('current', 'make', body)(store.getState().notes, (window as any).__make));
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  }, code);

for (const [width, name] of [[1280, 'board'], [390, 'phone']] as const) {
  for (const [label, from, code] of [
    ['grows past 1,500', 1500, 'return [...current, make(900001)]'],
    ['shrinks back to 1,500', 1501, 'return current.slice(0, -1)'],
  ] as const) {
    test(`${name}: the reader keeps their place when the list ${label}`, async ({ page }) => {
      await seed(page, from, width);
      await readAt(page, 900);
      const before = await firstInView(page);
      expect(before.scrollY, 'the reader should be far down the list').toBeGreaterThan(20_000);

      await edit(page, code);
      await page.waitForTimeout(1500);
      await frames(page);

      const after = await firstInView(page);
      expect(Math.abs(after.index - before.index), 'the first card in view is at most one row away').toBeLessThanOrEqual(3);
      expect(Math.abs(after.top - before.top), 'and it has not moved on screen').toBeLessThanOrEqual(2);
      expect(after.scrollY, 'the page has not jumped back towards the top').toBeGreaterThan(20_000);
    });
  }
}

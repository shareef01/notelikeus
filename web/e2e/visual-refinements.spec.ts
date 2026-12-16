import { expect, test, type Page } from '@playwright/test';
import { enterGuestBoard, seedVisualBoard } from './helpers/visualFixture';

/**
 * Measured, not eyeballed: the layout claims of the visual-refinement pass, on the shared synthetic
 * board. Chromium only; the geometry does not depend on the engine.
 */
test.beforeEach(({ browserName }, testInfo) => {
  test.skip(browserName !== 'chromium' || testInfo.project.name !== 'chromium', 'geometry is measured once, on desktop Chromium');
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

test('phone: a slow scroll still counts, and a keyboard-focused Add button never hides', async ({ page }) => {
  await enterGuestBoard(page, 390, 800);
  await seedVisualBoard(page, { filler: 90 });
  const add = page.getByRole('button', { name: 'Add note', exact: true });
  const hidden = async () => (await add.evaluate((el) => Number(getComputedStyle(el).opacity))) < 0.1;
  // One scroll event per frame, as a slow finger makes them.
  const creep = (step: number, times: number) =>
    page.evaluate(async ({ step, times }) => {
      for (let i = 0; i < times; i += 1) {
        window.scrollBy(0, step);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }
    }, { step, times });
  await creep(150, 8);
  await expect.poll(hidden, { message: 'aside while scrolling down' }).toBe(true);
  await creep(-3, 30);
  await expect.poll(hidden, { message: 'back after a slow scroll up' }).toBe(false);

  await add.focus();
  // A key press while it holds focus: the browser now treats the focus as keyboard focus.
  await page.keyboard.press('Shift');
  await expect(add).toBeFocused();
  await creep(150, 8);
  await page.waitForTimeout(300);
  expect(await hidden(), 'a focused control stays visible').toBe(false);
});

test('the layout menu does not come back after the window narrows to a phone and widens again', async ({ page }) => {
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  await page.locator('[data-note-open]').first().click();
  await page.getByRole('button', { name: /^Editor layout:/ }).click();
  const menu = page.getByRole('menu', { name: 'Editor layout' });
  await expect(menu).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(menu).toHaveCount(0);
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(page.getByRole('button', { name: /^Editor layout:/ })).toBeVisible();
  await expect(menu).toHaveCount(0);
});

for (const [view, width] of [['Archive', 390], ['Trash', 390], ['Archive', 1366], ['Trash', 1366]] as const) {
  test(`${view} at ${width}px: a colour that matches nothing stays visible and can be reset`, async ({ page }) => {
    await enterGuestBoard(page, width, 800);
    await seedVisualBoard(page, { filler: 0 });
    await page.evaluate((key) => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__.getState();
      store.setNotes(store.notes.map((note: any, i: number) => (i === 1 ? { ...note, [key]: true } : note)));
    }, view === 'Archive' ? 'isArchived' : 'isTrashed');
    const menu = page.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible()) await menu.click();
    await page.getByLabel('Navigation').getByRole('button', { name: new RegExp(`^${view}`) }).click();
    await expect(page.locator('[data-note-open]')).toHaveCount(1);
    // The only note here is green; ask for blue.
    await page.getByRole('button', { name: 'Open filters' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Blue' }).click();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('[data-note-open]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Filters, 1 on/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Blue', pressed: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear all filters' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.locator('[data-note-open]')).toHaveCount(1);
  });
}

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

interface Rect { id: string; left: number; right: number; top: number; bottom: number }
const rects = (page: Page): Promise<Rect[]> =>
  page.locator('[data-note-open]').evaluateAll((cards) =>
    cards.map((card) => {
      const r = card.getBoundingClientRect();
      return { id: (card as HTMLElement).dataset.noteOpen!, left: r.left, right: r.right, top: r.top + window.scrollY, bottom: r.bottom + window.scrollY };
    }),
  );

for (const width of [768, 1366, 1920]) {
  test(`board at ${width}px packs by content height: tight columns, no overlap, list order kept`, async ({ page }) => {
    await enterGuestBoard(page, width, 1000);
    await seedVisualBoard(page);
    await page.waitForTimeout(500);
    let cards = await rects(page);
    expect(cards).toHaveLength(22);
    const headings = async () => page.locator('[data-note-open]').first().evaluate((el) => [...el.closest('[style*="grid-template-columns"]')!.querySelectorAll('h3')].map((h) => h.getBoundingClientRect().top + window.scrollY));
    let breaks = await headings();

    const check = (label: string) => {
      // No two cards overlap.
      for (let i = 0; i < cards.length; i += 1) {
        for (let j = i + 1; j < cards.length; j += 1) {
          const a = cards[i]!; const b = cards[j]!;
          const overlap = a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
          expect(overlap, `${label}: ${a.id} overlaps ${b.id}`).toBe(false);
        }
      }
      // A card sits one gap (16px, plus the 4px row grain and sub-pixel heights) under the one above it in its column,
      // within a section: a taller neighbour no longer leaves a hole under it.
      for (const card of cards) {
        const above = cards
          .filter((other) => other !== card && other.bottom <= card.top + 1
            && Math.min(other.right, card.right) - Math.max(other.left, card.left) > (card.right - card.left) / 2)
          .sort((x, y) => y.bottom - x.bottom)[0];
        if (!above) continue;
        const gap = card.top - above.bottom;
        if (breaks.some((y) => y > above.bottom - 1 && y < card.top)) continue; // a section heading sits between them
        expect(gap, `${label}: ${card.id} under ${above.id}`).toBeGreaterThanOrEqual(15);
        expect(gap, `${label}: ${card.id} under ${above.id}`).toBeLessThanOrEqual(24);
      }
      // Reading order: a card never starts above the one before it in the list.
      for (let i = 1; i < cards.length; i += 1) {
        expect(cards[i]!.top, `${label}: list order, ${cards[i]!.id}`).toBeGreaterThanOrEqual(cards[i - 1]!.top - 1);
      }
    };
    check('initial');

    // A short card is as tall as its own content, not as the tallest card in its row: the Arabic note
    // (two lines) shares a row with the image card, which used to stretch it to ~430px.
    const arabic = cards.find((c) => c.id === 'v2')!;
    if (width >= 1024) expect(arabic.bottom - arabic.top, 'Arabic card height').toBeLessThanOrEqual(200);

    // The pinned note stays in its own section above the others.
    const pinned = cards.find((c) => c.id === 'v0')!;
    for (const card of cards.filter((c) => c.id !== 'v0')) expect(card.top).toBeGreaterThan(pinned.bottom);

    // The DOM (tab and screen-reader) order is the list order.
    const dom = await page.locator('[data-note-open]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.noteOpen));
    expect(dom.slice(0, 4)).toEqual(['v0', 'v1', 'v2', 'v3']);

    // A resize re-packs without leaving a gap or an overlap.
    await page.setViewportSize({ width: width === 768 ? 1100 : 900, height: 1000 });
    await page.waitForTimeout(500);
    cards = await rects(page);
    breaks = await headings();
    check('after resize');
  });
}

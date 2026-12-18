import { expect, test, type Page } from '@playwright/test';
import { enterGuestBoard, seedVisualBoard } from './helpers/visualFixture';

/**
 * Regressions for the confirmed interaction issues of the UI/UX refinement pass (UX-03 to UX-14), on
 * the shared synthetic board.
 *
 * Browser scope is per test, not per file: the two UX-03 tests need a hovering pointer and
 * :focus-visible behaviour, so they stay on desktop Chromium; the quick-action toolbar is hidden
 * below the sm breakpoint, so the keyboard reorder tests (UX-13) run on the desktop projects; the
 * DOM, geometry and dialog tests (UX-04, UX-05, UX-09, UX-14) run on every project.
 */
const desktopChromiumOnly = (browserName: string, projectName: string) =>
  browserName !== 'chromium' || projectName !== 'chromium';

const toolbars = (page: Page) => page.locator('[data-quick-actions]');
const visibleToolbars = (page: Page) =>
  toolbars(page).evaluateAll((els) => els.filter((el) => Number(getComputedStyle(el).opacity) > 0.5).length);
const card = (page: Page, title: string) => page.locator(`[data-note-open][aria-label*="${title}"]`).first();

test('UX-03: returning from a note does not leave its toolbar up while another card is hovered', async ({ page, browserName }, testInfo) => {
  test.skip(desktopChromiumOnly(browserName, testInfo.project.name), 'needs a hovering pointer; checked once, on desktop Chromium');
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  await card(page, 'Groceries').click();
  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  await card(page, 'Reading list').hover();
  // Focus returns to the opened card once the editor has closed; give it time, then count.
  await page.waitForTimeout(800);
  expect(await visibleToolbars(page)).toBe(1);
});

test('UX-03: a keyboard-focused card keeps its toolbar', async ({ page, browserName }, testInfo) => {
  test.skip(desktopChromiumOnly(browserName, testInfo.project.name), 'depends on :focus-visible after Tab; checked once, on desktop Chromium');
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

  // Scroll to the bottom; Done must still be on screen.
  await dialog.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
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

// UX-13: the Move buttons leave the toolbar at a section boundary; keyboard focus must not fall to the page.
const activeCardAndLabel = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const group = el?.parentElement?.parentElement; // toolbar button -> toolbar -> card group
    const open = group?.querySelector('[data-note-open]');
    return { isBody: el === document.body || el === null, label: el?.getAttribute('aria-label') ?? null, card: open?.getAttribute('aria-label') ?? null };
  });

async function pressMoveUntilItLeaves(page: Page, title: string, button: 'Move up' | 'Move down') {
  const group = card(page, title).locator('xpath=..');
  await group.getByRole('button', { name: button, exact: true }).focus();
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    if ((await activeCardAndLabel(page)).label !== button) break;
  }
  return activeCardAndLabel(page);
}

const opposite = { 'Move up': 'Move down', 'Move down': 'Move up' } as const;
const reorderCases: Array<{ name: string; title: string; button: 'Move up' | 'Move down'; pin?: string }> = [
  { name: 'first unpinned card moved down to the end of its section', title: 'Groceries', button: 'Move down' },
  { name: 'last unpinned card moved up to the start of its section', title: 'Note 12', button: 'Move up' },
  { name: 'top of two pinned notes moved down', title: 'Quarterly planning', button: 'Move down', pin: 'Call dentist' },
  { name: 'bottom of two pinned notes moved up', title: 'Call dentist', button: 'Move up', pin: 'Call dentist' },
];
for (const scenario of reorderCases) {
  test(`UX-13: keyboard focus stays on the moved card when its Move button goes away: ${scenario.name}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('mobile'), 'the quick-action toolbar is hidden below the sm breakpoint');
    await enterGuestBoard(page, 1366, 900);
    await seedVisualBoard(page);
    if (scenario.pin) {
      await card(page, scenario.pin).locator('xpath=..').getByRole('button', { name: 'Pin note', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(card(page, scenario.pin)).toHaveAttribute('aria-label', /Pinned/);
    }
    const after = await pressMoveUntilItLeaves(page, scenario.title, scenario.button);
    expect(after.isBody).toBe(false);
    expect(after.card).toContain(scenario.title);
    expect(after.label).toBe(opposite[scenario.button]);
  });
}

test('UX-13: rapid consecutive reorders end on the moved card, never on the page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith('mobile'), 'the quick-action toolbar is hidden below the sm breakpoint');
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  await card(page, 'Groceries').locator('xpath=..').getByRole('button', { name: 'Move down', exact: true }).focus();
  // Batches of back-to-back presses with no pause; a press that lands while the previous move is still
  // settling is ignored, so keep going until the card reaches the end of its section.
  for (let batch = 0; batch < 12; batch += 1) {
    for (let i = 0; i < 10; i += 1) await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    if ((await activeCardAndLabel(page)).label !== 'Move down') break;
  }
  await expect.poll(async () => (await activeCardAndLabel(page)).label).toBe('Move up');
  const after = await activeCardAndLabel(page);
  expect(after.isBody).toBe(false);
  expect(after.card).toContain('Groceries');
});

test('UX-13: a card pushed to the end by another card keeps no claim on focus the person parked on the page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith('mobile'), 'the quick-action toolbar is hidden below the sm breakpoint');
  await enterGuestBoard(page, 1366, 900);
  await seedVisualBoard(page);
  // The last three cards of the unpinned section, in order: third, second, last.
  const titles = await page.locator('[data-note-open]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
  const [third, , last] = titles.slice(-3);
  const thirdCard = card(page, third).locator('xpath=..');
  const lastCard = card(page, last).locator('xpath=..');
  // Move the third-from-last card down once (it can still move down), then park focus on the page.
  await thirdCard.getByRole('button', { name: 'Move down', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await page.mouse.click(5, 450);
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  // The last card moves above it, so the first card is now last and loses its Move down button.
  await lastCard.getByRole('button', { name: 'Move up', exact: true }).evaluate((el) => (el as HTMLElement).click());
  await expect(thirdCard.getByRole('button', { name: 'Move down', exact: true })).toHaveCount(0);
  await page.waitForTimeout(900);
  expect((await activeCardAndLabel(page)).isBody).toBe(true);
});

// UX-14: with a sticky header, a focused control must not end up behind it (browsers do not know the header's height).
for (const [width, height] of [[390, 380], [341, 225]] as const) {
  test(`UX-14: focus never lands behind the sticky Note options header at ${width}x${height}`, async ({ page }) => {
    await enterGuestBoard(page, width, height);
    await seedVisualBoard(page);
    await card(page, 'Reading list').click();
    await page.getByRole('button', { name: 'More options', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Note options' });
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    // Every focusable control except the header's own, from the bottom up, as Shift+Tab visits them.
    const total = await dialog.evaluate((el) => [...el.querySelectorAll<HTMLElement>('button, input')].filter((c) => !c.closest('header') && !(c as HTMLButtonElement).disabled).length);
    expect(total).toBeGreaterThan(10);
    const hidden: string[] = [];
    for (let index = total - 1; index >= 0; index -= 1) {
      const result = await dialog.evaluate(async (el, i) => {
        const controls = [...el.querySelectorAll<HTMLElement>('button, input')].filter((c) => !c.closest('header') && !(c as HTMLButtonElement).disabled);
        const control = controls[i];
        control.focus();
        // The sheet settles a focused control clear of its header on the next frame.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const header = el.querySelector('header')!.getBoundingClientRect();
        const box = control.getBoundingClientRect();
        const centre = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const covered = !(centre === control || control.contains(centre) || centre?.closest('label') === control.closest('label'));
        // A 2px outline with a 2px offset must clear the header too.
        return { name: control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName, clearance: box.top - header.bottom, covered };
      }, index);
      if (result.covered || result.clearance < 4) hidden.push(`${result.name} (clearance ${Math.round(result.clearance)}px, covered ${result.covered})`);
    }
    expect(hidden).toEqual([]);
  });
}

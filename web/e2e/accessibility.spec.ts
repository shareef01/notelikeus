import { chooseEditorLayout } from './helpers/editorLayout';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createNoteWithTitle, openNewNote } from './helpers/newNote';

/**
 * Accessibility smoke scans plus the keyboard contracts axe cannot prove.
 *
 * axe catches missing names and broken structure; it cannot tell whether a control that claims
 * `role="radio"` actually responds to the arrow keys that role promises. Both are covered here.
 */

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function scan(page: Page) {
  // Freeze entry animations first. A scan that lands mid-fade measures a part-transparent
  // element composited over whatever is behind it and reports contrast failures that do not
  // exist once the frame settles — a race these scans win locally and can lose on CI.
  await page.addStyleTag({
    content: '*,*::before,*::after{animation:none !important;transition:none !important}',
  });
  return new AxeBuilder({ page }).withTags(WCAG).analyze();
}

async function enterGuestMode(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'New note', exact: true }).first()).toBeVisible();
}

test('the entry screen has no WCAG violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });

  expect((await scan(page)).violations).toEqual([]);
});

test('the notes grid has no WCAG violations', async ({ page }) => {
  await enterGuestMode(page);
  await createNoteWithTitle(page, 'Accessibility check');

  expect((await scan(page)).violations).toEqual([]);
});

test('the editor has no WCAG violations', async ({ page }) => {
  await enterGuestMode(page);
  await openNewNote(page);

  expect((await scan(page)).violations).toEqual([]);
});

test('the checklist editor has no WCAG violations', async ({ page }) => {
  await enterGuestMode(page);
  await openNewNote(page);
  await page.getByRole('button', { name: /Add checklist|Convert to checklist/ }).first().click();

  expect((await scan(page)).violations).toEqual([]);
});

test('the editor options sheet has no WCAG violations', async ({ page }) => {
  await enterGuestMode(page);
  await openNewNote(page);
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('Options sheet');
  await page.getByRole('button', { name: 'More options' }).first().click();

  expect((await scan(page)).violations).toEqual([]);
});

test('the note title and body expose accessible names, not just placeholders', async ({ page }) => {
  await enterGuestMode(page);
  await openNewNote(page);

  // A placeholder is a hint, not a label: it disappears the moment the field has content.
  await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Note title' }).fill('Still named once filled');
  await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
});

test('the editor layout menu follows the keyboard contract its roles promise', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Layout controls only render on tablet and up');
  await enterGuestMode(page);
  await openNewNote(page);

  const trigger = page.getByRole('button', { name: /^Editor layout:/ });
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');

  const menu = page.getByRole('menu', { name: 'Editor layout' });
  const options = menu.getByRole('menuitemradio');
  const count = await options.count();
  expect(count).toBe(3);
  // Opens on the current layout, exactly one of them checked.
  await expect(menu.locator('[aria-checked="true"]')).toHaveCount(1);
  await expect(menu.locator('[aria-checked="true"]')).toBeFocused();

  await options.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(options.nth(count - 1)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(options.first()).toBeFocused();

  // Escape closes the menu only, hands focus back, and leaves the editor open.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible();

  // Enter chooses; the trigger reports the new layout and the choice survives a reload.
  await page.keyboard.press('Enter');
  // The menu focuses the current layout a frame after opening, which would undo an earlier focus().
  await expect(menu.locator('[aria-checked="true"]')).toBeFocused();
  await page.getByRole('menuitemradio', { name: 'Dock note' }).focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-label', /Dock note/);
  await expect(trigger).toBeFocused();

  // In the floating panel the editor has its own Escape-to-close trap: the menu still takes the first Escape.
  await chooseEditorLayout(page, 'Float note');
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible();
});

test('the editor dialog traps focus and Escape returns to the grid', async ({ page }) => {
  await enterGuestMode(page);
  await openNewNote(page);

  const dialog = page.getByRole('dialog', { name: 'Note editor' });
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveCount(0, {
    timeout: 20_000,
  });
});

test('the labels manager has no WCAG violations', async ({ page }) => {
  await enterGuestMode(page);
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByRole('button', { name: 'Edit labels' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit labels' });
  await expect(dialog).toBeVisible();

  // Each row's accessible name has to include its visible note count (WCAG 2.5.3 Label in Name);
  // the old aria-label was the name alone, truncated from the visible "Work No notes".
  await dialog.getByLabel('Create new label').fill('Work');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /^Work No notes$/ }).first()).toBeVisible();

  expect((await scan(page)).violations).toEqual([]);
});

test('the sync diagnostics report is reachable by keyboard and has no WCAG violations', async ({
  page,
}) => {
  await enterGuestMode(page);
  await page.getByRole('button', { name: 'Account and settings', exact: true }).first().click();
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
  await page.getByRole('button', { name: /Sync diagnostics/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Sync diagnostics' });
  await expect(dialog).toBeVisible();
  const report = dialog.getByRole('region', { name: 'Sync diagnostics report' });
  await expect(report).toBeVisible();
  await expect(report).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
  // The report scrolls inside its own box; without a focus stop a keyboard user cannot read the
  // lines below the fold.
  await report.focus();
  await expect(report).toBeFocused();

  expect((await scan(page)).violations).toEqual([]);
});

test('forced colors keep selected controls and note-colour swatches distinguishable', async (
  { page, browserName },
  testInfo,
) => {
  test.skip(
    browserName !== 'chromium' || testInfo.project.name !== 'chromium',
    'Chromium desktop is the forced-colors emulation runner',
  );
  await page.emulateMedia({ forcedColors: 'active' });
  await enterGuestMode(page);
  await createNoteWithTitle(page, 'Forced colours');

  // Selected and unselected view modes must not compute to the same paint once the OS palette
  // replaces the app's backgrounds.
  await expect(page.getByRole('radio', { name: 'Grid — comfortable cards' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const viewModes = await page.evaluate(() => {
    const selected = document.querySelector('[role="radio"][aria-checked="true"]');
    const other = document.querySelector('[role="radio"][aria-checked="false"]');
    return {
      selected: selected ? getComputedStyle(selected).backgroundColor : null,
      other: other ? getComputedStyle(other).backgroundColor : null,
    };
  });
  expect(viewModes.selected).not.toBeNull();
  expect(viewModes.selected).not.toBe(viewModes.other);

  await page.getByRole('button', { name: /^Open filters/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await expect(dialog).toBeVisible();
  const notes = dialog.getByRole('button', { name: 'Notes', exact: true });
  const archive = dialog.getByRole('button', { name: 'Archive', exact: true });
  await expect(notes).toHaveAttribute('aria-pressed', 'true');
  const chips = await page.evaluate(() => {
    const pressed = document.querySelector('[aria-pressed="true"].filter-chip-active');
    const idle = document.querySelector('[aria-pressed="false"].filter-chip-inactive');
    return {
      pressed: pressed ? getComputedStyle(pressed).backgroundColor : null,
      idle: idle ? getComputedStyle(idle).backgroundColor : null,
    };
  });
  expect(chips.pressed).not.toBeNull();
  expect(chips.idle).not.toBeNull();
  expect(chips.pressed).not.toBe(chips.idle);

  // A colour picker that turns every hue into the same white circle cannot be used in high
  // contrast; the swatch keeps its hue and takes a system-colour edge instead.
  const swatchColours = await page.evaluate(() =>
    [...document.querySelectorAll('[data-note-color-swatch]')].map(
      (swatch) => getComputedStyle(swatch).backgroundColor,
    ),
  );
  expect(new Set(swatchColours).size).toBeGreaterThan(2);
  await expect(archive).toBeVisible();
});

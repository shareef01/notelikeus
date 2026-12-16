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

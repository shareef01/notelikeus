import { expect, test, type Page } from '@playwright/test';

/**
 * Where the caret goes when the editor changes shape: title → body, text → checklist, checklist
 * → text. TipTap's `focus()` command performs the DOM focus in `requestAnimationFrame`, so a key
 * pressed in the same frame as the switch used to land in the control that was leaving (or in
 * <body>): text was silently split between title and body, or dropped.
 */

async function openEditor(page: Page) {
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.getByRole('button', { name: 'New note' }).first().click();
  const title = page.getByRole('textbox', { name: 'Note title' });
  const body = page.getByRole('textbox', { name: 'Note body' });
  await expect(body).toBeVisible({ timeout: 15_000 });
  return { title, body };
}

test('Enter in the title moves focus to the body in the same frame', async ({ page }) => {
  const { title, body } = await openEditor(page);
  await title.fill('Title');

  // Press Enter and read focus without yielding a frame: before the fix this returned the title,
  // because the focus() command had scheduled its work for requestAnimationFrame.
  const focusedNow = await title.evaluate((el) => {
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null;
  });
  expect(focusedNow).toBe('Note body');

  await page.keyboard.type('Body text');
  await expect(title).toHaveValue('Title');
  await expect(body).toHaveText('Body text');
});

test('typing the [] shortcut starts an empty focused checklist item', async ({ page }) => {
  const { body } = await openEditor(page);
  await body.click();
  await body.pressSequentially('[] ');

  const first = page.getByPlaceholder('List item').first();
  await expect(first).toBeVisible();
  // The trigger itself is not an item: Android clears it before converting.
  await expect(first).toHaveValue('');
  await expect(first).toBeFocused();

  await page.keyboard.type('milk');
  await expect(first).toHaveValue('milk');
});

test('choosing + Add checklist puts the caret in the first item', async ({ page }) => {
  await openEditor(page);
  await page.getByRole('button', { name: '+ Add checklist' }).click();

  const first = page.getByPlaceholder('List item').first();
  await expect(first).toBeFocused();
  await page.keyboard.type('milk');
  await expect(first).toHaveValue('milk');
});

test('the toolbar Checklist button puts the caret in the first item', async ({ page }) => {
  await openEditor(page);
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();

  const first = page.getByPlaceholder('List item').first();
  await expect(first).toBeFocused();
  await page.keyboard.type('eggs');
  await expect(first).toHaveValue('eggs');
});

test('the [] shortcut stays text when the note already has words', async ({ page }) => {
  const { body } = await openEditor(page);
  await body.fill('Plan the week');
  await body.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] ');

  // Android only treats the shortcut as a conversion when the note holds nothing else; turning
  // every line of a written note into checklist items is lossy.
  await expect(page.getByPlaceholder('List item')).toHaveCount(0);
  await expect(body).toContainText('Plan the week');
  await expect(body).toContainText('[]');
});

test('converting a checklist to text leaves the caret in the body', async ({ page }) => {
  const { body } = await openEditor(page);
  await page.getByRole('button', { name: '+ Add checklist' }).click();
  const first = page.getByPlaceholder('List item').first();
  await expect(first).toBeFocused();
  await page.keyboard.type('one');

  await page.getByRole('button', { name: 'Convert to text', exact: true }).click();
  await expect(body).toBeFocused();
  await page.keyboard.type(' and two');
  await expect(body).toContainText('one and two');
});

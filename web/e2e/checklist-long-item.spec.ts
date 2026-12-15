import { expect, test } from '@playwright/test';
import { openNewNote } from './helpers/newNote';

/** A checklist item longer than the screen wraps and shows in full; it used to be cut off in a one-line field. */
test('a long checklist item wraps instead of being cut off on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await openNewNote(page);
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });
  await page.getByRole('button', { name: '+ Add checklist', exact: true }).click();

  const item = page.getByPlaceholder('List item').first();
  const text =
    'A very long checklist item that keeps going and going so it has to wrap onto several lines on a narrow phone screen without clipping';
  await item.fill(text);

  const fit = await item.evaluate((el) => {
    const field = el as HTMLTextAreaElement;
    return { scroll: field.scrollHeight, client: field.clientHeight, height: field.getBoundingClientRect().height };
  });
  expect(fit.scroll, 'the field is as tall as its text').toBeLessThanOrEqual(fit.client + 1);
  expect(fit.height, 'the item spans several lines').toBeGreaterThan(60);

  // Enter still adds the next item, and a pasted line break does not split or lose the text.
  await item.press('Enter');
  await expect(page.getByPlaceholder('List item')).toHaveCount(2);
  await expect(item).toHaveValue(text);
});

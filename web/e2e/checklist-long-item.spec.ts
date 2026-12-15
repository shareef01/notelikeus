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

async function newChecklist(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await openNewNote(page);
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });
  await page.getByRole('button', { name: '+ Add checklist', exact: true }).click();
  return page.getByPlaceholder('List item');
}

test('an item grows with its text and shrinks again when text is deleted', async ({ page }) => {
  const items = await newChecklist(page);
  const item = items.first();
  const oneLine = (await item.boundingBox())!.height;
  await item.fill('word '.repeat(60));
  const grown = (await item.boundingBox())!.height;
  expect(grown).toBeGreaterThan(oneLine * 3);
  await item.fill('short');
  expect((await item.boundingBox())!.height).toBeLessThanOrEqual(oneLine + 1);
});

test('Enter and Shift+Enter add the next item and never put a line break in one', async ({ page }) => {
  const items = await newChecklist(page);
  await items.first().fill('first');
  await items.first().press('Enter');
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toBeFocused();
  await items.nth(1).fill('second');
  await items.nth(1).press('Shift+Enter');
  await expect(items).toHaveCount(3);
  await expect(items.first()).toHaveValue('first');
  await expect(items.nth(1)).toHaveValue('second');
});

test('pasted line breaks become spaces, and editing in the middle keeps the caret', async ({ page }) => {
  const items = await newChecklist(page);
  const item = items.first();
  await item.fill('one\ntwo\r\nthree');
  await expect(item).toHaveValue('one two three');
  await item.fill('abcd');
  await item.press('Home');
  await item.press('ArrowRight');
  await item.press('ArrowRight');
  await page.keyboard.type('X');
  await expect(item).toHaveValue('abXcd');
});

test('Backspace on an empty item removes it and moves to the one above; an empty item does not add another', async ({ page }) => {
  const items = await newChecklist(page);
  await items.first().fill('keep');
  await items.first().press('Enter');
  await expect(items).toHaveCount(2);
  await items.nth(1).press('Enter'); // empty: no endless items
  await expect(items).toHaveCount(2);
  await items.nth(1).press('Backspace');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toBeFocused();
  await expect(items.first()).toHaveValue('keep');
});

test('typing in a 300-item checklist stays responsive', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await openNewNote(page);
  const body = page.getByRole('textbox', { name: 'Note body' });
  await expect(body).toBeFocused({ timeout: 15_000 });
  await page.keyboard.insertText(Array.from({ length: 300 }, (_, i) => `Task number ${i}`).join('\n'));
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();
  const items = page.getByPlaceholder('List item');
  await expect(items).toHaveCount(300, { timeout: 20_000 });
  await items.nth(150).click();
  const ms = await page.evaluate(async () => {
    const field = document.activeElement as HTMLTextAreaElement;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    const times: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      set.call(field, `${field.value}x`);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      times.push(performance.now() - t0);
    }
    return times.sort((a, b) => a - b)[10];
  });
  console.log(`[perf] 300-item checklist keystroke to next frame, median ${ms.toFixed(1)} ms`);
  expect(ms).toBeLessThan(100);
});

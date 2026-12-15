import { expect, test } from '@playwright/test';
import { openNewNote } from './helpers/newNote';

/**
 * Arabic (and Hebrew) notes read right to left. The app is English-only, but notes hold whatever the
 * user writes, so each text block takes its direction from its own first strong character.
 */
test('an Arabic note is right-aligned in the editor and on its card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();

  await openNewNote(page);
  const body = page.getByRole('textbox', { name: 'Note body' });
  await expect(body).toBeFocused({ timeout: 15_000 });
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('ملاحظة بالعربية');
  await body.click();
  await page.keyboard.insertText('هذه ملاحظة قصيرة');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('English line');

  // The text's own edge against its container's edge: right for Arabic, left for English.
  const edges = await page.evaluate(() => {
    const gap = (el: Element, side: 'left' | 'right') => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return side === 'right' ? box.right - text.right : text.left - box.left;
    };
    const paragraphs = document.querySelectorAll('.rich-note-body p');
    const title = document.querySelector('textarea[placeholder="Title"]') as HTMLTextAreaElement;
    return {
      titleDir: getComputedStyle(title).direction,
      arabicParagraph: gap(paragraphs[0], 'right'),
      englishParagraph: gap(paragraphs[1], 'left'),
    };
  });
  expect(edges.titleDir).toBe('rtl');
  expect(edges.arabicParagraph).toBeLessThan(4);
  expect(edges.englishParagraph).toBeLessThan(4);

  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  const heading = page.getByRole('heading', { name: 'ملاحظة بالعربية', level: 2 }).first();
  await expect(heading).toBeVisible({ timeout: 15_000 });
  expect(await heading.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
});

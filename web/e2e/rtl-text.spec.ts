import { expect, test, type Locator, type Page } from '@playwright/test';
import { openNewNote } from './helpers/newNote';

/**
 * Types into the rich-text body. The engines disagree: WebKit ignores insertText into this editor
 * (it needs key events), while Firefox drops letters when Arabic is sent key by key (it needs
 * insertText after one real keystroke). Chromium takes either.
 */
async function typeText(page: Page, text: string): Promise<void> {
  // Latin text goes in as key events everywhere (touch-emulated Chromium inserts a bare insertText at
  // the selection from before the last Enter); Arabic is the case Firefox drops letters on.
  const latin = /^[\x20-\x7e]+$/.test(text);
  if (latin || page.context().browser()?.browserType().name() === 'webkit') await page.keyboard.type(text);
  else await page.keyboard.insertText(text);
}

/**
 * Enter, then make sure the caret is in the new last paragraph before anything is typed. Touch-emulated
 * Chromium intermittently leaves the DOM selection in the previous paragraph after Enter (it does so on
 * the unchanged main branch too), so the new line is tapped as a user would, and the caret is checked.
 */
async function enterNewParagraph(page: Page, paragraphs: number): Promise<void> {
  await page.keyboard.press('Enter');
  await expect(page.locator('.rich-note-body p')).toHaveCount(paragraphs);
  await page.locator('.rich-note-body p').last().click();
  await expect
    .poll(
      () => page.evaluate((count) => {
        const node = getSelection()?.anchorNode;
        const block = (node instanceof Element ? node : node?.parentElement)?.closest('.rich-note-body p');
        return block === document.querySelectorAll('.rich-note-body p')[count - 1];
      }, paragraphs),
      { message: 'the caret should be in the new paragraph' },
    )
    .toBe(true);
}

async function typeInBody(page: Page, body: Locator, text: string): Promise<void> {
  await body.focus();
  await body.pressSequentially('x');
  await page.keyboard.press('Backspace');
  await typeText(page, text);
}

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
  await typeInBody(page, body, 'هذه ملاحظة قصيرة');
  await enterNewParagraph(page, 2);
  await typeText(page, 'English line');

  await expect(page.locator('.rich-note-body p').nth(1)).toContainText('English line');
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

  // And it sits on the right of the card, with the English-only card text staying on the left.
  const gap = await heading.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const card = el.closest('[data-note-card], article, li, div')!.getBoundingClientRect();
    return Math.round(card.right - range.getBoundingClientRect().right);
  });
  expect(gap, 'the Arabic title should sit at the right edge of its card padding').toBeLessThan(48);
});

test('Arabic, English and German share one note; each block keeps its side through reload, checklists and search', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();

  await openNewNote(page);
  const body = page.getByRole('textbox', { name: 'Note body' });
  await expect(body).toBeFocused({ timeout: 15_000 });
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('Trilingual ملاحظة');
  const lines = [
    'هذه فقرة عربية 123 مع رابط https://example.com/path و (أقواس).',
    'An English paragraph with 456 numbers.',
    'Ein deutscher Absatz mit Umlauten: Größe, Straße.',
    'English start ثم عربي ثم English end',
  ];
  await typeInBody(page, body, lines[0]);
  for (const [index, line] of lines.slice(1).entries()) {
    await enterNewParagraph(page, index + 2);
    await typeText(page, line);
  }
  await expect(page.locator('.rich-note-body p')).toHaveCount(4);
  await page.waitForTimeout(1500);

  const sides = () =>
    page.evaluate(() => {
      const right = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.round(el.getBoundingClientRect().right - range.getBoundingClientRect().right);
      };
      const left = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.round(range.getBoundingClientRect().left - el.getBoundingClientRect().left);
      };
      const p = [...document.querySelectorAll('.rich-note-body p')];
      return {
        count: p.length,
        arabicFlushRight: right(p[0]) < 4,
        englishFlushLeft: left(p[1]) < 4,
        germanFlushLeft: left(p[2]) < 4,
        mixedFollowsFirstLetter: left(p[3]) < 4,
        pageDirection: getComputedStyle(document.documentElement).direction,
      };
    });
  const expected = { count: 4, arabicFlushRight: true, englishFlushLeft: true, germanFlushLeft: true, mixedFollowsFirstLetter: true, pageDirection: 'ltr' };
  expect(await sides()).toEqual(expected);

  // Saved and reloaded: the direction comes from the text, so it survives.
  await page.reload();
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.locator('[data-note-open]').first().click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible();
  expect(await sides()).toEqual(expected);

  // The interface itself never flips, whatever the note says.
  expect(await page.evaluate(() => document.documentElement.getAttribute('dir'))).toBeNull();

  // Search highlights inside a right-to-left card.
  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  await expect(page.getByRole('textbox', { name: 'Note body' }), 'Back should have closed the editor').toHaveCount(0);
  const card = page.locator('[data-note-open]');
  await expect(card, 'the saved note should be the only card').toHaveCount(1);
  await page.locator('input[type="search"]').first().fill('عربية');
  await expect(card).toHaveCount(1);
  await expect(page.locator('mark').first()).toBeVisible({ timeout: 10_000 });
});

test('an Arabic checklist item is right-to-left while Latin items stay left-to-right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await openNewNote(page);
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });
  await page.getByRole('button', { name: '+ Add checklist', exact: true }).click();
  const items = page.getByPlaceholder('List item');
  await items.first().fill('عنصر عربي');
  await items.first().press('Enter');
  await items.nth(1).fill('Milk and eggs');
  const dirs = await items.evaluateAll((els) => els.map((el) => getComputedStyle(el).direction));
  expect(dirs).toEqual(['rtl', 'ltr']);
});

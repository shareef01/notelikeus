import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

const opacity = (locator: import('@playwright/test').Locator) =>
  locator.evaluate((el) => Number(getComputedStyle(el).opacity));

// On touch screens every card wore an empty selection circle all the time: clutter on each card,
// for a mode most visits never enter. Long press is the way in, as on Android; the circles appear
// once selecting starts, so the rest can be added with a tap.
async function seedTwoNotes(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate((notes) => {
    (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
  }, [
    createEmptyNote({ id: 'circle-a', localId: 1, title: 'Alpha', content: 'One', position: 0 }),
    createEmptyNote({ id: 'circle-b', localId: 2, title: 'Beta', content: 'Two', position: 1 }),
  ]);
}

test('on touch, selection circles appear only once selecting starts', async ({ page }, info) => {
  test.skip(info.project.use.isMobile !== true, 'touch screens only; a mouse reveals the circle on hover');
  await seedTwoNotes(page);

  const alpha = page.getByRole('checkbox', { name: 'Select Alpha' });
  const beta = page.getByRole('checkbox', { name: 'Select Beta' });
  await expect(alpha).toBeAttached();
  expect(await opacity(alpha)).toBe(0);
  expect(await opacity(beta)).toBe(0);

  // Long press the first card to start selecting.
  const card = page.locator('[data-note-open="circle-a"]');
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();

  await expect(alpha).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => opacity(beta)).toBe(1);
  const betaBox = (await beta.boundingBox())!;
  await page.touchscreen.tap(betaBox.x + betaBox.width / 2, betaBox.y + betaBox.height / 2);
  await expect(beta).toHaveAttribute('aria-checked', 'true');
});

// A circle nobody can see must not take taps: a tap near a card's corner started selecting
// instead of opening the note.
test('on touch, a tap where the hidden circle sits opens the note', async ({ page }, info) => {
  test.skip(info.project.use.isMobile !== true, 'touch screens only');
  await seedTwoNotes(page);

  const alpha = page.getByRole('checkbox', { name: 'Select Alpha' });
  expect(await opacity(alpha)).toBe(0);
  const box = (await alpha.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);

  await expect(page.getByRole('textbox', { name: 'Note title' }).first()).toHaveValue('Alpha');
  await expect(page.locator('[data-selecting]')).toHaveCount(0);
});

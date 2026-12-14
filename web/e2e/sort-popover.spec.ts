import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// On desktop the sort menu opened as a modal in the middle of the screen, behind a full-page blur,
// far from the Sort button that opened it. From tablet width up it now drops down from that button.
test('the sort menu opens under its button on desktop, without blurring the page', async ({ page }, info) => {
  test.skip(info.project.name.startsWith('mobile-'), 'phones keep the bottom sheet');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  // Guest start-up replaces the notes with IndexedDB's; inject after that read.
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate((note) => {
    (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes([note]);
  }, createEmptyNote({ id: 'sort-seed', localId: 1, title: 'Seed', content: 'Body', position: 0 }));
  const trigger = page.getByRole('button', { name: /Choose sort order/ });
  await trigger.click();
  const menu = page.getByRole('dialog', { name: 'Sort notes' });
  await expect(menu).toBeVisible();
  const button = (await trigger.boundingBox())!;
  const panel = (await menu.boundingBox())!;
  expect(panel.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(panel.y - (button.y + button.height)).toBeLessThanOrEqual(16);
  expect(Math.abs(panel.x - button.x)).toBeLessThanOrEqual(16);
  const blurred = await page.evaluate(() =>
    [...document.querySelectorAll('body *')].some((el) => getComputedStyle(el).backdropFilter !== 'none'));
  expect(blurred).toBe(false);
  // Choosing still works, and closes the menu with focus back on the button.
  await menu.getByRole('button', { name: /Newest first/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

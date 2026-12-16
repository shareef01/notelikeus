import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';
import { labelFromName } from '../src/types/label';

const BLUE = 0xffbbdefb | 0;

// The colour and label chips offered every colour and label in the library, so Archive and Trash
// showed Blue and Travel although nothing there was blue or labelled: each led to an empty list.
// The chips now offer what the notes on screen use.
test('Archive offers only the colours and labels its notes use', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate((notes) => {
    (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
  }, [
    createEmptyNote({ id: 'scope-active', localId: 1, title: 'Trip', content: 'Lisbon', color: BLUE, labels: [labelFromName('Travel')], position: 0 }),
    createEmptyNote({ id: 'scope-archived', localId: 2, title: 'Old', content: 'Done', isArchived: true, position: 1 }),
  ]);

  const colors = page.getByRole('group', { name: 'Color filter' });
  const labels = page.getByRole('group', { name: 'Label filter' });
  // A phone has no colour dots (colour lives in the Filters sheet); everywhere else the row offers them.
  const hasColourRow = (page.viewportSize()?.width ?? 0) >= 640;
  if (hasColourRow) await expect(colors.getByRole('button', { name: 'Blue' })).toBeVisible();
  else await expect(colors).toHaveCount(0);
  await expect(labels.getByRole('button', { name: 'Travel' })).toBeVisible();

  // On phones the sidebar is a drawer behind the menu button.
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click();
  await page.getByLabel('Navigation').getByRole('button', { name: /^Archive/ }).click();
  await expect(page.locator('[data-note-id="scope-archived"]')).toBeVisible();

  await expect(colors.getByRole('button', { name: 'Blue' })).toHaveCount(0);
  await expect(labels.getByRole('button', { name: 'Travel' })).toHaveCount(0);
});

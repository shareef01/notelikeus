import { expect, test, type Page } from '@playwright/test';
import { createNoteWithTitle, leaveEditor, typeNewNoteTitle } from './helpers/newNote';

/**
 * Phone-sized feedback and narrowing fixes from the 2026-12-20 design review:
 * - a toast is as wide as its message, not shrink-fitted into the right half of the viewport;
 * - the Filters sheet's primary actions stay in reach at the smallest supported viewport;
 * - composing from a narrowed view clears that narrowing, so the new note is visible on return.
 */

async function enterGuest(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: /^(New note|Add note)$/ }).first()).toBeVisible({
    timeout: 20_000,
  });
}

test('a phone toast is readable and stays inside the viewport', async ({ page }) => {
  await enterGuest(page, 390, 844);
  await createNoteWithTitle(page, 'Toast target');

  await page.getByRole('button', { name: 'Toast target', exact: true }).first().click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible();
  await page.getByRole('button', { name: 'More options' }).first().click();
  await page
    .getByRole('dialog', { name: 'Note options' })
    .getByRole('button', { name: 'Delete note', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: 'Delete note?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();

  const toast = page.getByTestId('toast');
  await expect(toast).toBeVisible();
  const box = await toast.boundingBox();
  expect(box).not.toBeNull();
  // Before the fix this measured 195px (half the viewport) and wrapped into four lines.
  expect(box!.width).toBeGreaterThan(240);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test('the Filters sheet keeps its Show action in view at 320x640', async ({ page }) => {
  await enterGuest(page, 320, 640);
  await createNoteWithTitle(page, 'Filter footer');
  await page.getByRole('button', { name: /^Open filters/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await expect(dialog).toBeVisible();
  const show = dialog.getByRole('button', { name: /^Show \d+ notes?$/ });
  await expect(show).toBeInViewport();
});

test('a new note created from a search clears the search and is visible on return', async ({ page }) => {
  await enterGuest(page, 390, 844);
  await createNoteWithTitle(page, 'Alpha note');
  await createNoteWithTitle(page, 'Beta note');

  const search = page.getByRole('searchbox').first();
  await search.fill('Alpha');
  await expect(page.getByRole('heading', { name: 'Alpha note', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Beta note', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await typeNewNoteTitle(page, 'Zebra plan');
  await leaveEditor(page);

  await expect(search).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Zebra plan', exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });
});

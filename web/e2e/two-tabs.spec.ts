import { expect, test, type Page } from '@playwright/test';
import { createNoteWithTitle, leaveEditor } from './helpers/newNote';

/**
 * Every action writes the whole note from memory, so a second tab holding an older copy used to put
 * it back over newer words the next time it touched that note.
 */

function card(page: Page, title: string) {
  return page.getByRole('heading', { name: title, exact: true, level: 2 }).first();
}

for (const delivery of ['delivered', 'lost'] as const) {
test(`a tab never writes an older copy over words saved in another tab (announcement ${delivery})`, async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await createNoteWithTitle(page, 'first words');

  const other = await context.newPage();
  if (delivery === 'lost') {
    // A tab that never hears about the other one's save: IndexedDB has to be what protects it.
    await other.addInitScript(() => {
      BroadcastChannel.prototype.addEventListener = () => {};
    });
  }
  await other.goto('/');
  await expect(card(other, 'first words')).toBeVisible();

  await page.getByRole('button', { name: 'first words', exact: true }).click();
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('newer words');
  await leaveEditor(page);
  await expect(card(page, 'newer words')).toBeVisible();

  const shownElsewhere = delivery === 'lost' ? 'first words' : 'newer words';
  await expect(card(other, shownElsewhere)).toBeVisible();
  await card(other, shownElsewhere).hover({ force: true });
  await other.getByRole('button', { name: 'Pin note', exact: true }).first().click();
  await expect(other.getByRole('button', { name: 'Unpin note', exact: true }).first()).toBeAttached();

  await page.reload();
  await expect(card(page, 'newer words')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unpin note', exact: true }).first()).toBeAttached();
});
}

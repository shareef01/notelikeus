import { expect, test, type Page } from '@playwright/test';
import { createNoteWithTitle, leaveEditor } from './helpers/newNote';

/**
 * Every action writes the whole note from memory, so a second tab holding an older copy used to put
 * it back over newer words the next time it touched that note.
 */

function card(page: Page, title: string) {
  return page.getByRole('heading', { name: title, exact: true, level: 2 }).first();
}

async function openCard(page: Page, title: string) {
  // A pinned card's button is named "<title>, Pinned".
  await page.getByRole('button', { name: new RegExp(`^${title}(, Pinned)?$`) }).first().click();
}

const pinToggle = (page: Page) => page.getByRole('button', { name: 'Pin', exact: true }).first();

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
  // Pinned from the editor: the card's quick actions need a pointer that hovers.
  await openCard(other, shownElsewhere);
  await pinToggle(other).click();
  await expect(pinToggle(other)).toHaveAttribute('title', 'Unpin note');
  // Only the pin was changed, so the editor takes the newer words instead of copying the old ones.
  await expect(other.getByRole('textbox', { name: 'Note title' }).first()).toHaveValue('newer words');
  await leaveEditor(other);
  await expect(other.getByText('(conflicted copy)')).toHaveCount(0);
  // The stale tab saved: it now shows what is on disk, not what it had.
  await expect(card(other, 'newer words')).toBeVisible();

  await page.reload();
  await openCard(page, 'newer words');
  await expect(pinToggle(page)).toHaveAttribute('title', 'Unpin note');
});
}

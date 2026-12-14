import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// On a phone the search, the sort/filter row and the label chips all stayed pinned: about 165px of
// an 812px screen. Only the search stays pinned now; the filter rows scroll away with the notes.
test('the filter rows scroll away on a phone while search stays pinned', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  // Guest start-up replaces the notes with IndexedDB's; inject after that read.
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate((fixture) => {
    (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes(fixture);
  }, Array.from({ length: 20 }, (_, index) =>
    createEmptyNote({ id: `scroll-${index}`, localId: index + 1, title: `Note ${index + 1}`, content: 'Body text.', position: index })));
  const filters = page.getByRole('group', { name: 'Filters' });
  await expect(filters).toBeInViewport();
  // A page scroll rather than the mouse wheel, which mobile WebKit does not have.
  await page.evaluate(() => window.scrollBy(0, 600));
  await expect(page.locator('[data-note-id="scroll-0"]')).not.toBeInViewport();
  await expect(page.getByRole('searchbox').or(page.getByRole('textbox', { name: /search/i })).first()).toBeInViewport();
  await expect(filters).not.toBeInViewport();
});

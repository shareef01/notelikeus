import { expect, test } from '@playwright/test';
import type { Note } from '../src/types/note';

/**
 * Switching the editor between Dock, Full screen and Float restyles it rather than rebuilding it.
 *
 * Two regressions: MainScreen mounted docked and overlay editors from different branches, which
 * unmounted the whole editor (caret, selection and undo history lost); and EditorScreen returned a
 * different element tree per layout, which still rebuilt everything inside the editor (the title
 * field became a new element and the scroll position reset to the top). A marker set on a DOM node
 * survives only if the node does. TipTap re-attaches its own DOM node when its container remounts,
 * so the title field and the scroll container are what tell the second regression apart.
 */
test('changing editor layout keeps the same editor, its place and its undo history', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'layouts are a desktop control');
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible();
  const note: Note = {
    id: 'layout-state', localId: 1, title: 'Layout state',
    content: Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the note.`).join('\n'),
    timestamp: 1700000000000, serverUpdatedAt: null, position: 0, color: 0,
    isPinned: false, isArchived: false, isTrashed: false, reminderTimestamp: null,
    labels: [], attachments: [], checklist: [],
  };
  await page.evaluate(n => {
    (window as unknown as { __NOTELIKEUS_NOTES_STORE__: { getState(): { setNotes(notes: Note[]): void } } })
      .__NOTELIKEUS_NOTES_STORE__.getState().setNotes([n]);
  }, note);
  await page.locator('[data-note-open="layout-state"]').click();
  await page.getByRole('radio', { name: 'Dock note', exact: true }).click();

  const body = page.getByRole('textbox', { name: 'Note body' });
  const title = page.getByRole('textbox', { name: 'Note title' });
  const scroller = page.locator('[data-editor-surface] .overflow-y-auto').first();
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' Typed before the switch');
  await expect(body).toContainText('Line 60 of the note. Typed before the switch');
  for (const field of [body, title]) {
    await field.evaluate(el => { (el as HTMLElement & { __layoutMarker?: number }).__layoutMarker = 1; });
  }
  await scroller.evaluate(el => { el.scrollTop = 400; });
  const scrolled = await scroller.evaluate(el => el.scrollTop);
  expect(scrolled, 'the note is long enough to scroll').toBeGreaterThan(100);

  for (const layout of ['Full screen', 'Float note', 'Dock note']) {
    await page.getByRole('radio', { name: layout, exact: true }).click();
    await expect(page.getByRole('radio', { name: layout, exact: true })).toHaveAttribute('aria-checked', 'true');
    for (const [name, field] of [['body', body], ['title', title]] as const) {
      const kept = await field.evaluate(el => (el as HTMLElement & { __layoutMarker?: number }).__layoutMarker);
      expect(kept, `the note ${name} survives the switch to ${layout}`).toBe(1);
    }
    expect(await scroller.evaluate(el => el.scrollTop), `scroll position after ${layout}`).toBe(scrolled);
  }

  // The caret is where it was left, and the typing before the switches can still be undone.
  await body.focus();
  await page.keyboard.type('!');
  await expect(body).toContainText('Typed before the switch!');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(body).not.toContainText('Typed before the switch');
  await expect(body).toContainText('Line 60 of the note.');
});

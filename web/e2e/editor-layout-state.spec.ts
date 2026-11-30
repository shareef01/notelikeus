import { expect, test } from '@playwright/test';
import type { Note } from '../src/types/note';

/**
 * Switching the editor between Dock, Full screen and Float restyles it rather than rebuilding it.
 *
 * The regression: each layout returned its own element tree, and MainScreen mounted docked and
 * overlay editors from different branches, so a switch unmounted the note. The caret jumped to the
 * start, the selection and scroll position went, and Ctrl+Z could no longer undo what had just been
 * typed. A marker set on the body's DOM node survives only if the node does.
 */
test('changing editor layout keeps the same editor, its caret and its undo history', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'layouts are a desktop control');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible();
  const note: Note = {
    id: 'layout-state', localId: 1, title: 'Layout state',
    content: 'First line of the note.\nSecond line.',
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
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' Typed before the switch');
  await expect(body).toContainText('Second line. Typed before the switch');
  await body.evaluate(el => { (el as HTMLElement & { __layoutMarker?: number }).__layoutMarker = 1; });

  for (const layout of ['Full screen', 'Float note', 'Dock note']) {
    await page.getByRole('radio', { name: layout, exact: true }).click();
    await expect(page.getByRole('radio', { name: layout, exact: true })).toHaveAttribute('aria-checked', 'true');
    const kept = await body.evaluate(el => (el as HTMLElement & { __layoutMarker?: number }).__layoutMarker);
    expect(kept, `the note body survives the switch to ${layout}`).toBe(1);
  }

  // The caret is where it was left, and the typing before the switches can still be undone.
  await body.focus();
  await page.keyboard.type('!');
  await expect(body).toContainText('Typed before the switch!');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(body).not.toContainText('Typed before the switch');
  await expect(body).toContainText('Second line.');
});

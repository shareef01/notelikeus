import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// Grid and Compact read across rows, like the list order: note 2 sits beside note 1, not below it.
for (const view of [2, 3] as const) {
  test(`board view ${view} places notes in row order`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript((viewColumns) => {
      localStorage.setItem('notelikeus-ui', JSON.stringify({ state: { viewColumns, sidebarCollapsed: true }, version: 0 }));
    }, view);
    await page.goto('/');
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    const notes = ['one', 'two', 'three', 'four', 'five', 'six'].map((word, index) =>
      createEmptyNote({
        id: `order-${index}`,
        localId: index + 1,
        title: `Note ${word}`,
        // Uneven heights: column balancing used to push the second note under the first.
        content: index % 2 === 0 ? 'Short.' : 'A longer body that wraps over several lines. '.repeat(4),
        timestamp: Date.now() - index * 60_000,
        position: index,
      }),
    );
    await page.evaluate((fixture) => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__.getState();
      store.setFilters({ sortOrder: 'manual' });
      store.setNotes(fixture);
    }, notes);
    await expect(page.locator('[data-note-id="order-5"]')).toBeVisible();

    const boxes = await Promise.all(
      notes.map(async (note) => (await page.locator(`[data-note-id="${note.id}"]`).boundingBox())!),
    );
    const columns = boxes.filter((box) => Math.abs(box.y - boxes[0]!.y) < 1).length;
    expect(columns).toBeGreaterThanOrEqual(2);
    // Each row holds consecutive notes, left to right, and starts below the previous row.
    for (let index = 1; index < boxes.length; index += 1) {
      const box = boxes[index]!;
      const previous = boxes[index - 1]!;
      if (index % columns === 0) {
        expect(box.x).toBeCloseTo(boxes[0]!.x, 0);
        expect(box.y).toBeGreaterThan(previous.y);
      } else {
        expect(box.y).toBeCloseTo(previous.y, 0);
        expect(box.x).toBeGreaterThan(previous.x);
      }
    }
  });
}

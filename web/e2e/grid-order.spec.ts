import { expect, test } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// Grid and Compact read across the first row, like the list order: note 2 sits beside note 1, not below it,
// and later notes pack under the shortest column without ever starting above the note before them.
for (const view of [2, 3] as const) {
  test(`board view ${view} places notes in row order`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript((viewColumns) => {
      localStorage.setItem('notelikeus-ui', JSON.stringify({ state: { viewColumns, sidebarCollapsed: true }, version: 0 }));
    }, view);
    await page.goto('/');
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    // Guest start-up replaces the notes with IndexedDB's; inject after that read.
    await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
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
    // The first row holds the first notes, left to right: the second note sits beside the first, not
    // under it (CSS columns put it under). After that the board packs by height, and a note never
    // starts above the one before it in the list.
    for (let index = 1; index < boxes.length; index += 1) {
      const box = boxes[index]!;
      const previous = boxes[index - 1]!;
      if (index < columns) {
        expect(box.y).toBeCloseTo(boxes[0]!.y, 0);
        expect(box.x).toBeGreaterThan(previous.x);
      } else {
        expect(box.y).toBeGreaterThanOrEqual(previous.y - 1);
        expect(box.y).toBeGreaterThan(boxes[0]!.y);
        // Notes starting on one line still read left to right.
        if (Math.abs(box.y - previous.y) < 1) expect(box.x).toBeGreaterThan(previous.x);
      }
    }
  });
}

// Tablet portrait with the sidebar open leaves the board about 513px wide. Grid's 320px card
// minimum gave one full-width column there, so the Grid toggle looked exactly like List.
for (const view of [2, 3] as const) {
  test(`board view ${view} shows two columns beside the open sidebar at 768px`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.addInitScript((viewColumns) => {
      localStorage.setItem('notelikeus-ui', JSON.stringify({ state: { viewColumns, sidebarCollapsed: false }, version: 0 }));
    }, view);
    await page.goto('/');
    await page.getByRole('button', { name: 'Continue without an account' }).click();
    // Guest start-up replaces the notes with IndexedDB's; inject after that read.
    await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
    await page.evaluate((fixture) => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__.getState();
      store.setFilters({ sortOrder: 'manual' });
      store.setNotes(fixture);
    }, ['one', 'two'].map((word, index) =>
      createEmptyNote({ id: `tablet-${index}`, localId: index + 1, title: `Note ${word}`, content: 'Short.', position: index })));
    const first = (await page.locator('[data-note-id="tablet-0"]').boundingBox())!;
    const second = (await page.locator('[data-note-id="tablet-1"]').boundingBox())!;
    expect(second.y).toBeCloseTo(first.y, 0);
    expect(second.x).toBeGreaterThan(first.x);
  });
}

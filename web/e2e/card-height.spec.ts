import { expect, test, type Page } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// Cards take the height of their content. A one-line note is not padded out to a fixed
// 160px box, and on a board the cards of one row match the tallest of them.
const LONG = 'A longer body that wraps over several lines. '.repeat(6);

async function showNotes(page: Page, viewColumns: 1 | 2 | 3, bodies: string[]) {
  await page.addInitScript((columns) => {
    localStorage.setItem('notelikeus-ui', JSON.stringify({ state: { viewColumns: columns, sidebarCollapsed: true }, version: 0 }));
  }, viewColumns);
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  // Guest start-up replaces the notes with IndexedDB's; inject after that read.
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  const notes = bodies.map((content, index) =>
    createEmptyNote({ id: `height-${index}`, localId: index + 1, content, timestamp: Date.now() - index * 60_000, position: index }),
  );
  await page.evaluate((fixture) => {
    const store = (window as any).__NOTELIKEUS_NOTES_STORE__.getState();
    store.setFilters({ sortOrder: 'manual' });
    store.setNotes(fixture);
  }, notes);
  await expect(page.locator(`[data-note-id="height-${bodies.length - 1}"]`)).toBeVisible();
  return Promise.all(
    notes.map(async (note) => (await page.locator(`[data-note-id="${note.id}"]`).boundingBox())!),
  );
}

for (const view of [2, 3] as const) {
  test(`board view ${view}: short rows are short, mixed rows share the tallest height`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // Row one pairs a one-liner with a long note; every later row holds one-liners only.
    const boxes = await showNotes(page, view, ['Milk', LONG, ...Array(8).fill('Eggs')]);
    const short = boxes[0]!;
    const tall = boxes[1]!;
    const last = boxes.at(-1)!;
    expect(last.y).toBeGreaterThan(tall.y + tall.height);
    expect(last.height).toBeLessThan(120);
    expect(short.y).toBeCloseTo(tall.y, 0);
    expect(tall.height).toBeGreaterThan(last.height + 30);
    expect(short.height).toBeCloseTo(tall.height, 0);
  });
}

test('phone: a one-line note is not a 160px box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const boxes = await showNotes(page, 2, ['Milk', 'Eggs']);
  expect(boxes[0]!.height).toBeLessThan(120);
});

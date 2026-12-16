import { expect, test, type Page } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';

// Cards take the height of their content. A one-line note is not padded out to a fixed
// 160px box, and on a board a short card keeps its own height beside a tall one: the next card packs
// into the space under it instead of waiting for the tall card's row to end.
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
  test(`board view ${view}: a short card stays short beside a tall one and the board packs under it`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // Row one pairs a one-liner with a long note; every later row holds one-liners only.
    const boxes = await showNotes(page, view, ['Milk', LONG, ...Array(8).fill('Eggs')]);
    const short = boxes[0]!;
    const tall = boxes[1]!;
    expect(short.y).toBeCloseTo(tall.y, 0);
    expect(short.height, 'the one-liner keeps its own height').toBeLessThan(120);
    expect(tall.height).toBeGreaterThan(short.height + 30);
    for (const box of [short, ...boxes.slice(2)]) expect(box.height, 'no one-liner is padded out').toBeLessThan(120);
    // Some later note sits under the short card, beside the tall one: not pushed below its row.
    const packed = boxes.slice(2).filter((b) => b.y > short.y + short.height && b.y < tall.y + tall.height);
    expect(packed.length, 'a note packs under the short card, beside the tall one').toBeGreaterThan(0);
  });
}

test('phone: a one-line note is not a 160px box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const boxes = await showNotes(page, 2, ['Milk', 'Eggs']);
  expect(boxes[0]!.height).toBeLessThan(120);
});

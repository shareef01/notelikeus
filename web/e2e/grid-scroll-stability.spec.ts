import { expect, test, type Page } from '@playwright/test';

// In scalability & stress suites with thousands of DOM nodes, tracing captures millions
// of DOM mutation records that exhaust Node/CDP memory buffers and lock up teardown serialization.
test.use({ trace: 'off' });

/**
 * Scalability & Regression Suite:
 * 1. Progressive grid scroll stability across ordinary updates (>1,000 notes).
 * 2. Structural scroll regression tests above viewport: insertion, deletion, archiving, pinning, reordering.
 * 3. Offscreen thumbnail retention and stabilization across 1,000 image notes.
 * 4. Full 10,000-note traversal to final note, measuring DOM, heap, latency, and return-to-top memory.
 */

async function enterGuestWithNotes(
  page: Page,
  count: number,
  options: { withImages?: boolean } = {},
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible({
    timeout: 20_000,
  });
  // Guest bootstrap replaces the in-memory list with IndexedDB results. Inject the fixture
  // after that read so a slower local load cannot overwrite the synthetic notes.
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');

  // Populate synthetic notes in store via test hook
  await page.evaluate(
    async ({ total, withImages }) => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const metrics = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
      if (!store) throw new Error('Store hook not available in e2e mode');

      // Create a 1x1 transparent PNG blob for synthetic image attachments
      let sampleBlob: Blob | null = null;
      if (withImages) {
        const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
        const bytes = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j += 1) bytes[j] = bin.charCodeAt(j);
        sampleBlob = new Blob([bytes], { type: 'image/png' });
      }

      const notes = [];
      for (let i = 0; i < total; i += 1) {
        const hasImage = withImages;
        const attId = `img-att-${i}`;
        if (hasImage && sampleBlob && metrics?.storePendingAttachment) {
          await metrics.storePendingAttachment(attId, sampleBlob, 'image/png', `perf-note-${i}`);
        }

        notes.push({
          id: `perf-note-${i}`,
          localId: i + 1,
          title: `Performance Note ${i}`,
          content: `Body text for note ${i} with #tag and details`,
          color: 0,
          timestamp: 1_700_000_000_000 - i * 1000,
          isPinned: false,
          isArchived: false,
          isTrashed: false,
          position: i,
          reminderTimestamp: null,
          serverUpdatedAt: null,
          labels: [],
          attachments: hasImage
            ? [
                {
                  id: attId,
                  noteId: i + 1,
                  storagePath: `pending:${attId}`,
                  type: 'image' as const,
                  mimeType: 'image/png',
                },
              ]
            : [],
          checklist:
            i % 5 === 0
              ? [
                  { id: `c-${i}-1`, text: 'Checklist task item 1', isChecked: false, position: 0 },
                  { id: `c-${i}-2`, text: 'Checklist task item 2', isChecked: true, position: 1 },
                ]
              : [],
        });
      }

      store.getState().setNotes(notes);
    },
    { total: count, withImages: Boolean(options.withImages) },
  );

  // Wait for initial render of cards
  await expect(page.locator('[data-note-open]').first()).toBeVisible({ timeout: 15_000 });
}

/**
 * Scrolls until more than `minimum` cards are mounted, and returns the count once it has settled.
 *
 * Below the windowing threshold the grid only adds cards: each time its load sentinel comes within
 * 600px of the viewport it mounts the next chunk. Each step therefore waits for the chunk to arrive
 * instead of pausing for a fixed time. A cold WebKit worker took longer than the old 150 ms pause,
 * ran out of attempts with one or two chunks mounted, and failed every first attempt in CI. A grid
 * that really stops growing still fails here, with a message saying where it stopped.
 *
 * The callers compare later counts with the one returned, so a chunk must not land afterwards:
 * the page scrolls back until the sentinel is outside its margin, and the count must hold still.
 * They also compare scroll positions, and the grid records its scroll anchor from a scroll event
 * in the next animation frame; until then an update scrolls back to the old anchor. WebKit did
 * exactly that, 2000px, so every scroll here waits for the page to render that frame.
 */
async function scrollUntilMounted(page: Page, minimum: number): Promise<number> {
  const cards = page.locator('[data-note-open]');
  const scrollAndRender = (dy: number | 'end') =>
    page.evaluate(async (delta) => {
      if (delta === 'end') window.scrollTo(0, document.documentElement.scrollHeight);
      else window.scrollBy(0, delta);
      // The scroll event fires on the next frame, and the grid reads its anchor on the one after.
      for (let frame = 0; frame < 3; frame += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    }, dy);

  let mounted = await cards.count();
  for (let step = 0; mounted <= minimum && step < 20; step += 1) {
    const before = mounted;
    await scrollAndRender('end');
    await expect
      .poll(() => cards.count(), {
        message: `the grid stopped mounting cards at ${before}`,
        timeout: 10_000,
      })
      .toBeGreaterThan(before);
    mounted = await cards.count();
  }

  await scrollAndRender(-2000);
  let previous = -1;
  await expect
    .poll(
      async () => {
        const now = await cards.count();
        const settled = now === previous;
        previous = now;
        return settled;
      },
      { message: 'the mounted card count kept changing', intervals: [300], timeout: 10_000 },
    )
    .toBe(true);
  return previous;
}

test.describe('Scalability & Progressive Grid Validation', () => {
  test('large List bounds mounted cards and preserves reorder across sections', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Exercises mouse and keyboard reordering on desktop');
    await enterGuestWithNotes(page, 2_000);
    await page.getByRole('radio', { name: 'List — one column', exact: true }).click();

    const cards = page.locator('[data-note-open]');
    const boundaryRow = page.locator('[data-reorder-note="perf-note-79"]');
    const handle = boundaryRow.getByRole('button', { name: 'Reorder note' });
    await page.locator('[data-sentinel="notes-grid"]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-note-open="perf-note-80"]')).toBeAttached();
    await expect(boundaryRow).toHaveAttribute('data-board-index', '79');

    await handle.focus();
    await page.keyboard.press('ArrowDown');
    await expect(boundaryRow).toHaveAttribute('data-board-index', '80');
    await expect(handle).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(boundaryRow).toHaveAttribute('data-board-index', '79');
    await expect(handle).toBeFocused();

    await handle.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    // Scrolling draws rows for a few frames; measure once the handle has stopped moving.
    let box: Awaited<ReturnType<typeof handle.boundingBox>> = null;
    let previousY: number | undefined;
    await expect.poll(async () => {
      previousY = box?.y;
      box = await handle.boundingBox();
      return box != null && box.y === previousY;
    }).toBe(true);
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 80);
    await expect(boundaryRow).toHaveAttribute('data-board-index', '80');
    await page.mouse.move(x, y + 160);
    await page.mouse.up();
    await expect(boundaryRow).toHaveAttribute('data-board-index', '81');
    await handle.evaluate((element) => element.blur());

    const finalCard = page.locator('[data-note-open="perf-note-1999"]');
    await expect.poll(async () => {
      if (await finalCard.count()) return true;
      await page.evaluate(() => document.querySelector('[data-sentinel="notes-grid"]')?.scrollIntoView({ block: 'end' }));
      return false;
    }, { timeout: 25_000, intervals: [50] }).toBe(true);
    await finalCard.scrollIntoViewIfNeeded();
    await expect(finalCard).toBeInViewport();
    await expect.poll(() => cards.count()).toBeLessThanOrEqual(480);

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('[data-note-open="perf-note-0"]')).toBeInViewport();
    await expect(finalCard).toHaveCount(0);
    await expect.poll(() => cards.count()).toBeLessThanOrEqual(480);
    console.log(`[2,000 List Return to Top] Cards: ${await cards.count()}`);
  });

  test('large mobile List lets a touch drag cross sections without swiping the card', async ({ page, browserName }, testInfo) => {
    test.skip(
      !(testInfo.project.name.startsWith('mobile-') && browserName === 'chromium'),
      'Exercises touch through CDP on a narrow Chromium viewport',
    );
    await enterGuestWithNotes(page, 2_000);
    await page.getByRole('radio', { name: 'List — one column', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'View: List. Tap to change', exact: true })).toBeVisible();

    await page.locator('[data-sentinel="notes-grid"]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-note-open="perf-note-80"]')).toBeAttached();
    const row = page.locator('[data-reorder-note="perf-note-79"]');
    const handle = row.getByRole('button', { name: 'Reorder note' });
    await handle.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 80 }] });
    await expect(row).toHaveAttribute('data-board-index', '80');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 160 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await expect(row).toHaveAttribute('data-board-index', '81');
    await expect(page.getByRole('button', { name: 'Clear selection', exact: true })).toHaveCount(0);
  });

  test('scroll position and card count stability across sync, edits, pinning, and checkboxes (>1,000 notes)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await enterGuestWithNotes(page, 1000);

    // Initial render should be bounded to 80 cards
    const initialCount = await page.locator('[data-note-open]').count();
    expect(initialCount).toBeLessThanOrEqual(80);

    // Scroll down until more than 300 cards are mounted in the DOM
    const mountedCards = await scrollUntilMounted(page, 300);

    expect(mountedCards).toBeGreaterThan(300);

    // Capture initial scroll position and anchor note near the middle of viewport
    const beforeScrollY = await page.evaluate(() => window.scrollY);
    expect(beforeScrollY).toBeGreaterThan(500);

    const anchor = await page.evaluate(() => {
      const centerY = window.innerHeight / 2;
      const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-note-open]'));
      const found = cards.find((card) => {
        const rect = card.getBoundingClientRect();
        return rect.top <= centerY && rect.bottom >= centerY;
      });
      return found ? { id: found.dataset.noteOpen, top: found.getBoundingClientRect().top } : null;
    });

    expect(anchor).not.toBeNull();
    const anchorId = anchor!.id;

    // 1. Simulate an incoming background synchronization update (modifying a note offscreen)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 10 ? { ...n, title: 'Sync Updated Note 10' } : n,
      );
      store.getState().setNotes(updated);
    });

    await page.waitForTimeout(200);

    const countAfterSync = await page.locator('[data-note-open]').count();
    expect(countAfterSync).toBeGreaterThan(300);
    expect(Math.abs(countAfterSync - mountedCards)).toBeLessThanOrEqual(5);

    const scrollAfterSync = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfterSync - beforeScrollY)).toBeLessThanOrEqual(5);

    const anchorAfterSync = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      return el ? el.getBoundingClientRect().top : null;
    }, anchorId);
    expect(anchorAfterSync).not.toBeNull();
    expect(Math.abs(anchorAfterSync! - anchor!.top)).toBeLessThanOrEqual(5);

    // 2. Note content edit
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 25 ? { ...n, content: 'User edited content directly' } : n,
      );
      store.getState().setNotes(updated);
    });

    await page.waitForTimeout(200);
    const countAfterEdit = await page.locator('[data-note-open]').count();
    expect(countAfterEdit).toBeGreaterThan(300);
    expect(Math.abs(countAfterEdit - mountedCards)).toBeLessThanOrEqual(5);
    // A card above the reader that gains a line moves the cards after it in its column on a packed
    // board, so scrollY follows to keep the reader's card where it was: that card must not move.
    const anchorAfterEdit = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      return el ? el.getBoundingClientRect().top : null;
    }, anchorId);
    expect(anchorAfterEdit).not.toBeNull();
    expect(Math.abs(anchorAfterEdit! - anchor!.top)).toBeLessThanOrEqual(5);

    // 3. Checklist checkbox toggle
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 50 && n.checklist.length > 0
          ? {
              ...n,
              checklist: n.checklist.map((c: any, cIdx: number) =>
                cIdx === 0 ? { ...c, isChecked: true } : c,
              ),
            }
          : n,
      );
      store.getState().setNotes(updated);
    });

    await page.waitForTimeout(200);
    const countAfterChecklist = await page.locator('[data-note-open]').count();
    expect(countAfterChecklist).toBeGreaterThan(300);
    expect(Math.abs(countAfterChecklist - mountedCards)).toBeLessThanOrEqual(5);
    // Ticking an item reorders the card's preview, which can change its height by a line. On a packed
    // board that moves the cards after it, so what must hold still is the card the reader is on (as
    // for pinning below); scrollY may change so that it does.
    const anchorAfterChecklist = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      return el ? el.getBoundingClientRect().top : null;
    }, anchorId);
    expect(anchorAfterChecklist).not.toBeNull();
    expect(Math.abs(anchorAfterChecklist! - anchor!.top)).toBeLessThanOrEqual(5);

    // 4. Pinning a note
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 1 ? { ...n, isPinned: true } : n,
      );
      store.getState().setNotes(updated);
    });

    await page.waitForTimeout(200);
    const countAfterPin = await page.locator('[data-note-open]').count();
    expect(countAfterPin).toBeGreaterThan(300);
    expect(Math.abs(countAfterPin - mountedCards)).toBeLessThanOrEqual(5);
    // Pinning adds a "Pinned" group above the reader. What must not move is the card they are
    // looking at; scrollY may change so that it doesn't. (Measured: with the sidebar static,
    // scrollY held still and the card jumped 32 px; with the sticky sidebar, the browser's scroll
    // anchoring keeps the card in place and moves scrollY by the group's height.)
    const anchorAfterPin = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      return el ? el.getBoundingClientRect().top : null;
    }, anchorId);
    expect(anchorAfterPin).not.toBeNull();
    expect(Math.abs(anchorAfterPin! - anchor!.top)).toBeLessThanOrEqual(5);
  });

  test('structural scroll regression tests: insertion, deletion, archiving, pinning, and reordering above viewport', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await enterGuestWithNotes(page, 1000);

    // Scroll down until 300+ cards are mounted
    const mountedCards = await scrollUntilMounted(page, 300);
    expect(mountedCards).toBeGreaterThan(300);

    // Pick an anchor note near middle of viewport (e.g. index ~150)
    const anchor = await page.evaluate(() => {
      const centerY = window.innerHeight / 2;
      const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-note-open]'));
      const found = cards.find((card) => {
        const rect = card.getBoundingClientRect();
        return rect.top <= centerY && rect.bottom >= centerY;
      });
      return found ? { id: found.dataset.noteOpen, top: found.getBoundingClientRect().top } : null;
    });
    expect(anchor).not.toBeNull();
    const anchorId = anchor!.id;

    // A. Insertion ABOVE current viewport (at index 0)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const insertedNote = {
        id: 'perf-note-inserted-top',
        localId: 99999,
        title: 'Inserted Note At Top',
        content: 'Inserted content above viewport',
        color: 0,
        timestamp: Date.now(),
        isPinned: false,
        isArchived: false,
        isTrashed: false,
        position: -1,
        reminderTimestamp: null,
        serverUpdatedAt: null,
        labels: [],
        attachments: [],
        checklist: [],
      };
      store.getState().setNotes([insertedNote, ...current]);
    });
    await page.waitForTimeout(200);

    // Verify anchor note is still rendered and visible
    const anchorAfterInsert = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { top: rect.top, visible: rect.bottom > 0 && rect.top < window.innerHeight };
    }, anchorId);
    expect(anchorAfterInsert).not.toBeNull();
    expect(anchorAfterInsert!.visible).toBe(true);

    // B. Deletion ABOVE current viewport (delete note at index 5)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const filtered = current.filter((_: any, idx: number) => idx !== 5);
      store.getState().setNotes(filtered);
    });
    await page.waitForTimeout(200);

    const anchorAfterDelete = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { top: rect.top, visible: rect.bottom > 0 && rect.top < window.innerHeight };
    }, anchorId);
    expect(anchorAfterDelete).not.toBeNull();
    expect(anchorAfterDelete!.visible).toBe(true);

    // C. Archiving ABOVE current viewport (archive note at index 10)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 10 ? { ...n, isArchived: true } : n,
      );
      store.getState().setNotes(updated);
    });
    await page.waitForTimeout(200);

    const anchorAfterArchive = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { top: rect.top, visible: rect.bottom > 0 && rect.top < window.innerHeight };
    }, anchorId);
    expect(anchorAfterArchive).not.toBeNull();
    expect(anchorAfterArchive!.visible).toBe(true);

    // D. Pinning note ABOVE viewport (pin note at index 8)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = store.getState().notes;
      const updated = current.map((n: any, idx: number) =>
        idx === 8 ? { ...n, isPinned: true } : n,
      );
      store.getState().setNotes(updated);
    });
    await page.waitForTimeout(200);

    const anchorAfterPin = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { top: rect.top, visible: rect.bottom > 0 && rect.top < window.innerHeight };
    }, anchorId);
    expect(anchorAfterPin).not.toBeNull();
    expect(anchorAfterPin!.visible).toBe(true);

    // E. Reordering notes ABOVE viewport (swap index 2 and index 3)
    await page.evaluate(() => {
      const store = (window as any).__NOTELIKEUS_NOTES_STORE__;
      const current = [...store.getState().notes];
      const temp = current[2];
      current[2] = current[3];
      current[3] = temp;
      store.getState().setNotes(current);
    });
    await page.waitForTimeout(200);

    const anchorAfterReorder = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-note-open="${id}"]`);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { top: rect.top, visible: rect.bottom > 0 && rect.top < window.innerHeight };
    }, anchorId);
    expect(anchorAfterReorder).not.toBeNull();
    expect(anchorAfterReorder!.visible).toBe(true);
  });

  test('offscreen thumbnail retention: resource usage stabilizes across 1,000 image notes', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await enterGuestWithNotes(page, 1000, { withImages: true });

    // Wait for initial image cards to settle
    await page.waitForTimeout(500);

    const initialMetrics = await page.evaluate(() => {
      const m = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
      return {
        cachedUrls: m?.getCachedThumbnailCount() ?? 0,
        activeRefs: m?.getTotalActiveThumbnailRefCount() ?? 0,
        domNodes: document.querySelectorAll('*').length,
      };
    });

    console.log(
      `[Thumbnail Init] Cached URLs: ${initialMetrics.cachedUrls}, Active Refs: ${initialMetrics.activeRefs}, DOM Nodes: ${initialMetrics.domNodes}`,
    );

    // Progressively scroll through 500+ cards. The cap is a scroll budget, not a performance
    // bound: image cards are ~450px tall, so 500 cards in rows of three need ~75,000px.
    let mountedCards = await page.locator('[data-note-open]').count();
    let scrollStep = 0;
    while (mountedCards < 500 && scrollStep < 60) {
      scrollStep += 1;
      await page.evaluate(() => window.scrollBy(0, 1800));
      await page.waitForTimeout(100);
      mountedCards = await page.locator('[data-note-open]').count();
    }

    expect(mountedCards).toBeGreaterThanOrEqual(500);

    // Measure metrics at depth of 500 image cards
    const deepMetrics = await page.evaluate(() => {
      const m = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
      const perfMemory = (performance as any).memory;
      return {
        cachedUrls: m?.getCachedThumbnailCount() ?? 0,
        activeRefs: m?.getTotalActiveThumbnailRefCount() ?? 0,
        domNodes: document.querySelectorAll('*').length,
        usedJsHeapMb: perfMemory ? Math.round(perfMemory.usedJSHeapSize / 1024 / 1024) : null,
      };
    });

    console.log(
      `[Thumbnail At 500 Cards] Cached URLs: ${deepMetrics.cachedUrls}, Active Refs: ${deepMetrics.activeRefs}, DOM Nodes: ${deepMetrics.domNodes}, Heap: ${deepMetrics.usedJsHeapMb}MB`,
    );

    // CRITICAL: Even though 500+ cards are mounted, active references MUST be bounded
    // to only cards near the viewport (via hysteresis observer), NOT all 500!
    expect(deepMetrics.activeRefs).toBeLessThanOrEqual(120);

    // CRITICAL: Total cached Object URLs in memory MUST NOT grow unbounded
    // Capped by LRU cache at MAX_CACHED_THUMBNAILS (128)
    expect(deepMetrics.cachedUrls).toBeLessThanOrEqual(128);

    // Continue scrolling down another 200 cards to verify stabilization
    for (let extra = 0; extra < 15; extra += 1) {
      await page.evaluate(() => window.scrollBy(0, 2000));
      await page.waitForTimeout(80);
    }

    const stabilizedMetrics = await page.evaluate(() => {
      const m = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
      return {
        cachedUrls: m?.getCachedThumbnailCount() ?? 0,
        activeRefs: m?.getTotalActiveThumbnailRefCount() ?? 0,
      };
    });

    console.log(
      `[Thumbnail Stabilized After 700+ Cards] Cached URLs: ${stabilizedMetrics.cachedUrls}, Active Refs: ${stabilizedMetrics.activeRefs}`,
    );

    // Resource usage stays flat and stabilized
    expect(stabilizedMetrics.cachedUrls).toBeLessThanOrEqual(128);
    expect(stabilizedMetrics.activeRefs).toBeLessThanOrEqual(120);
  });

  test('complete 10,000-note traversal to final note (perf-note-9999)', async ({ page }) => {
      test.setTimeout(420_000);
      await enterGuestWithNotes(page, 10_000);

      const initialStats = await page.evaluate(() => {
        const perfMemory = (performance as any).memory;
        return {
          cards: document.querySelectorAll('[data-note-open]').length,
          domNodes: document.querySelectorAll('*').length,
          heapMb: perfMemory ? Math.round(perfMemory.usedJSHeapSize / 1024 / 1024) : null,
        };
      });

      expect(initialStats.cards).toBeLessThanOrEqual(80);

      // Execute full 10k traversal and measure peak & return-to-top metrics in a single in-page session
      // to avoid CDP IPC overhead and headless rAF throttling over a 10,000-node DOM.
      const benchmarkResult = await page.evaluate(async () => {
        const t0 = performance.now();
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            const count = document.querySelectorAll('[data-note-open]').length;
            reject(new Error(`10k traversal timed out after 300s with ${count} cards mounted`));
          }, 300_000);

          function tick() {
            // Fast O(1) check for the final card
            const finalCard = document.querySelector('[data-note-open="perf-note-9999"]');
            if (finalCard) {
              clearTimeout(timeout);
              resolve();
              return;
            }

            const sentinel = document.querySelector('[data-sentinel="notes-grid"]');
            if (sentinel) {
              sentinel.scrollIntoView({ block: 'end' });
            } else {
              window.scrollTo(0, document.documentElement.scrollHeight);
            }

            requestAnimationFrame(tick);
          }

          tick();
        });

        const traversalDurationMs = Math.round(performance.now() - t0);

        // 1. Verify final card is rendered in the DOM and active in layout
        const finalCard = document.querySelector<HTMLElement>('[data-note-open="perf-note-9999"]');
        let finalNoteRendered = false;
        if (finalCard) {
          finalCard.scrollIntoView({ block: 'nearest' });
          const rect = finalCard.getBoundingClientRect();
          const style = window.getComputedStyle(finalCard);
          finalNoteRendered = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        }

        // 2. Measure peak stats at 10,000 notes
        const perfMemory = (performance as any).memory;
        const peakStats = {
          cards: document.querySelectorAll('[data-note-open]').length,
          domNodes: document.querySelectorAll('*').length,
          heapMb: perfMemory ? Math.round(perfMemory.usedJSHeapSize / 1024 / 1024) : null,
        };

        // 3. Measure synchronous interaction latency / focus responsiveness at 10,000 cards
        const tFocus = performance.now();
        finalCard?.focus();
        const interactionLatencyMs = Math.round(performance.now() - tFocus);

        // 4. Return to top and wait for offscreen cards to be released.
        window.scrollTo(0, 0);
        await new Promise<void>((resolve, reject) => {
          const deadline = performance.now() + 5_000;
          function tick() {
            if (document.querySelector('[data-note-open="perf-note-0"]')
                && document.querySelectorAll('[data-note-open]').length <= 480) {
              resolve();
            } else if (performance.now() >= deadline) {
              reject(new Error('The first section did not return within the card budget'));
            } else {
              requestAnimationFrame(tick);
            }
          }
          tick();
        });
        const returnTopStats = {
          scrollY: window.scrollY,
          cards: document.querySelectorAll('[data-note-open]').length,
          domNodes: document.querySelectorAll('*').length,
          heapMb: perfMemory ? Math.round(perfMemory.usedJSHeapSize / 1024 / 1024) : null,
        };

        return {
          traversalDurationMs,
          finalNoteRendered,
          peakStats,
          interactionLatencyMs,
          returnTopStats,
        };
      });

      expect(benchmarkResult.finalNoteRendered).toBe(true);
      expect(benchmarkResult.peakStats.cards).toBeLessThanOrEqual(480);
      expect(benchmarkResult.returnTopStats.cards).toBeLessThanOrEqual(480);
      expect(benchmarkResult.returnTopStats.domNodes).toBeLessThan(18_000);
      expect(benchmarkResult.returnTopStats.scrollY).toBe(0);

      console.log(
        `[10,000 Traversal Peak] Cards: ${benchmarkResult.peakStats.cards}, DOM Nodes: ${benchmarkResult.peakStats.domNodes}, Heap: ${benchmarkResult.peakStats.heapMb}MB, Traversal Time: ${benchmarkResult.traversalDurationMs}ms, Focus Latency: ${benchmarkResult.interactionLatencyMs}ms`,
      );
      console.log(
        `[10,000 Return to Top] ScrollY: ${benchmarkResult.returnTopStats.scrollY}, Cards: ${benchmarkResult.returnTopStats.cards}, DOM Nodes: ${benchmarkResult.returnTopStats.domNodes}, Heap: ${benchmarkResult.returnTopStats.heapMb}MB`,
      );

    });
});

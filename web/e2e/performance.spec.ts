import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

/**
 * Performance measurements for the web app (docs/audits/PERFORMANCE.md). Guest mode, so no backend is
 * needed. Each test prints a `[perf]` line with its numbers and asserts a generous budget, so a
 * regression of several times fails while ordinary run-to-run noise does not. Desktop Chromium only.
 *
 *   npx playwright test performance.spec.ts --project=chromium
 *
 * The Playwright config runs one worker; keep it that way on a 4-CPU machine.
 */
test.use({ trace: 'off' });

interface SeedOptions {
  withImages?: boolean;
  longLines?: number;
}

async function enterGuest(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
}

/** Writes the notes to IndexedDB (sealed, as the app stores them) and puts them in the store. */
async function seed(page: Page, total: number, options: SeedOptions = {}): Promise<void> {
  await page.evaluate(
    async ({ count, withImages, longLines }) => {
      const notes = [];
      for (let i = 0; i < count; i += 1) {
        const attId = `perf-img-${i}`;
        notes.push({
          id: `perf-note-${i}`,
          localId: i + 1,
          title: i === 0 && longLines ? 'A long note' : `Performance Note ${i}`,
          content:
            i === 0 && longLines
              ? Array.from({ length: longLines }, (_, line) => `Line ${String(line).padStart(5, '0')} of a long note, with some words.`).join('\n')
              : `Body text for note ${i} with #tag and a few more words so the preview wraps onto a second line.`,
          color: 0,
          timestamp: 1_700_000_000_000 - i * 1000,
          isPinned: i > 0 && i < 4,
          isArchived: false,
          isTrashed: false,
          position: i,
          reminderTimestamp: null,
          serverUpdatedAt: null,
          labels: [],
          attachments: withImages
            ? [{ id: attId, noteId: i + 1, storagePath: `pending:${attId}`, type: 'image' as const, mimeType: 'image/jpeg' }]
            : [],
          checklist:
            i % 5 === 0 && !(i === 0 && longLines)
              ? [
                  { id: `c-${i}-1`, text: 'First task', isChecked: false, position: 0 },
                  { id: `c-${i}-2`, text: 'Second task', isChecked: true, position: 1 },
                ]
              : [],
        });
      }

      if (withImages) {
        // A photo-sized JPEG (1600x1200) drawn once and stored for every note.
        const canvas = new OffscreenCanvas(1600, 1200);
        const ctx = canvas.getContext('2d')!;
        const gradient = ctx.createLinearGradient(0, 0, 1600, 1200);
        gradient.addColorStop(0, '#2a6');
        gradient.addColorStop(1, '#a26');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 1600, 1200);
        for (let k = 0; k < 400; k += 1) {
          ctx.fillStyle = `hsl(${k * 37} 70% 50%)`;
          ctx.fillRect((k * 97) % 1600, (k * 53) % 1200, 60, 40);
        }
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
        const metrics = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
        for (const note of notes) {
          await metrics.storePendingAttachment(note.attachments[0].id, blob, 'image/jpeg', note.id);
        }
      }
      await (window as any).__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
      (window as any).__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
    },
    { count: total, withImages: Boolean(options.withImages), longLines: options.longLines ?? 0 },
  );
  await expect(page.locator('[data-note-open]').first()).toBeVisible({ timeout: 30_000 });
}

/** Milliseconds from navigation start until the list shows a card and the store is ready, plus one frame. */
async function reloadToList(page: Page): Promise<number> {
  await page.reload();
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const check = () => {
          const ready = (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready';
          if (ready && document.querySelector('[data-note-open]')) {
            requestAnimationFrame(() => resolve(Math.round(performance.now())));
          } else {
            requestAnimationFrame(check);
          }
        };
        check();
      }),
  );
}

/**
 * Types a sentence at the end of the open note. The Event Timing API gives, per keystroke, the time
 * from input to the next paint (`duration`, rounded to 8 ms and including the wait for the frame) and
 * the time the page's handlers ran (`processingEnd - processingStart`, summed over the keystroke's
 * keydown, beforeinput, input and keyup events).
 */
async function measureTyping(page: Page) {
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.click();
  await page.keyboard.press('Control+End');
  await page.evaluate(() => {
    (window as any).__perfEvents = [];
    (window as any).__perfObserver?.disconnect();
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as any[]) {
        if (entry.interactionId || entry.name === 'beforeinput' || entry.name === 'input') {
          (window as any).__perfEvents.push({
            name: entry.name,
            start: entry.startTime,
            duration: entry.duration,
            processing: entry.processingEnd - entry.processingStart,
            id: entry.interactionId,
          });
        }
      }
    });
    observer.observe({ type: 'event', durationThreshold: 16, buffered: false } as PerformanceObserverInit);
    (window as any).__perfObserver = observer;
  });
  const text = 'the quick brown fox jumps over the lazy dog ';
  for (const ch of text) await page.keyboard.type(ch);
  await page.waitForTimeout(600);
  const events = (await page.evaluate(() => (window as any).__perfEvents)) as {
    name: string;
    start: number;
    duration: number;
    processing: number;
    id: number;
  }[];
  // Group by keystroke: events of one keystroke share their keydown's interaction, or start within it.
  const keys: { duration: number; processing: number }[] = [];
  for (const e of [...events].sort((a, b) => a.start - b.start)) {
    if (e.name === 'keydown') keys.push({ duration: e.duration, processing: e.processing });
    else if (keys.length) {
      const last = keys[keys.length - 1];
      last.duration = Math.max(last.duration, e.duration);
      last.processing += e.processing;
    }
  }
  const durations = keys.map((k) => k.duration);
  const processing = keys.map((k) => Math.round(k.processing * 10) / 10);
  return {
    keys: keys.length,
    median: median(durations),
    p95: percentile(durations, 0.95),
    processingMedian: median(processing),
    processingP95: percentile(processing, 0.95),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

test.describe('web performance', () => {
  test.beforeEach(({ browserName: _browserName }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Desktop Chromium measurements');
  });

  for (const total of [1_000, 10_000]) {
    test(`cold start to an interactive list with ${total} notes on disk`, async ({ page }) => {
      test.setTimeout(180_000);
      await enterGuest(page);
      await seed(page, total);
      // First reload warms the service worker and HTTP caches, as for a returning user.
      const runs: number[] = [];
      for (let run = 0; run < 3; run += 1) runs.push(await reloadToList(page));
      const nav = await page.evaluate(() => {
        const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        return { domContentLoaded: Math.round(entry.domContentLoadedEventEnd), load: Math.round(entry.loadEventEnd) };
      });
      const cards = await page.locator('[data-note-open]').count();
      console.log(
        `[perf] web cold start ${total} notes: list interactive ${runs.join(' / ')} ms (median ${median(runs)}), DOMContentLoaded ${nav.domContentLoaded} ms, cards mounted ${cards}`,
      );
      expect(median(runs)).toBeLessThan(total >= 10_000 ? 6_000 : 3_000);
    });
  }

  test('opening a note and typing in a 2,000-line note', async ({ page }) => {
    test.setTimeout(180_000);
    await enterGuest(page);
    await seed(page, 1_000, { longLines: 2_000 });

    // Open a short note: click to the editor body showing its text, plus one frame.
    const openShort = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const card = document.querySelector<HTMLElement>('[data-note-open="perf-note-11"]')!;
          const t0 = performance.now();
          card.click();
          const check = () => {
            const body = document.querySelector('[aria-label="Note body"]');
            if (body && body.textContent?.includes('Body text for note 11')) {
              requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
            } else requestAnimationFrame(check);
          };
          check();
        }),
    );
    await page.keyboard.press('Escape');
    await expect(page.locator('[aria-label="Note body"]')).toHaveCount(0);

    const openLong = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const card = document.querySelector<HTMLElement>('[data-note-open="perf-note-0"]')!;
          const t0 = performance.now();
          card.click();
          const check = () => {
            const body = document.querySelector('[aria-label="Note body"]');
            if (body && body.textContent?.includes('Line 01999')) {
              requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
            } else requestAnimationFrame(check);
          };
          check();
        }),
    );

    const long = await measureTyping(page);
    await page.keyboard.press('Escape');
    await page.locator('[data-note-open="perf-note-11"]').click();
    const short = await measureTyping(page);
    console.log(
      `[perf] web editor (1,000 notes): open short ${openShort} ms, open 2,000-line ${openLong} ms; ` +
        `typing in the 2,000-line note: input-to-paint median ${long.median} ms, p95 ${long.p95} ms, handler time median ${long.processingMedian} ms, p95 ${long.processingP95} ms; ` +
        `in a one-line note: input-to-paint median ${short.median} ms, p95 ${short.p95} ms, handler time median ${short.processingMedian} ms, p95 ${short.processingP95} ms`,
    );
    expect(openShort).toBeLessThan(1_000);
    expect(openLong).toBeLessThan(3_000);
    expect(long.p95).toBeLessThan(200);
  });

  for (const total of [1_000, 10_000]) {
    test(`scrolling a grid of ${total} notes`, async ({ page }) => {
      test.setTimeout(240_000);
      await enterGuest(page);
      await seed(page, total);
      // Wheel through the list for a fixed number of steps and record every frame interval.
      await page.evaluate(() => {
        (window as any).__frames = [];
        let last = performance.now();
        const tick = (now: number) => {
          (window as any).__frames.push(now - last);
          last = now;
          if ((window as any).__frames.length < 100_000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const steps = 150;
      for (let i = 0; i < steps; i += 1) {
        await page.mouse.move(640, 400);
        await page.mouse.wheel(0, 1200);
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(300);
      const result = await page.evaluate(() => {
        const frames = ((window as any).__frames as number[]).slice(1);
        const perf = (performance as any).memory;
        return {
          frames,
          scrollY: Math.round(window.scrollY),
          cards: document.querySelectorAll('[data-note-open]').length,
          domNodes: document.querySelectorAll('*').length,
          heapMb: perf ? Math.round(perf.usedJSHeapSize / 1024 / 1024) : null,
        };
      });
      const long = result.frames.filter((f) => f > 50).length;
      console.log(
        `[perf] web scroll ${total} notes: ${result.frames.length} frames, p50 ${median(result.frames).toFixed(1)} ms, p95 ${percentile(result.frames, 0.95).toFixed(1)} ms, max ${Math.max(...result.frames).toFixed(0)} ms, frames over 50 ms ${long}; scrolled to ${result.scrollY}px, cards mounted ${result.cards}, DOM nodes ${result.domNodes}, JS heap ${result.heapMb} MB`,
      );
      expect(percentile(result.frames, 0.95)).toBeLessThan(100);
    });
  }

  test('memory with 300 photo notes', async ({ page, browserName }) => {
    test.setTimeout(240_000);
    await enterGuest(page);
    const before = rendererMemoryMb();
    await seed(page, 300, { withImages: true });
    await page.waitForTimeout(1_000);
    for (let i = 0; i < 60; i += 1) {
      await page.mouse.move(640, 400);
      await page.mouse.wheel(0, 1200);
      await page.waitForTimeout(50);
    }
    await page.waitForTimeout(1_000);
    const result = await page.evaluate(() => {
      const m = (window as any).__NOTELIKEUS_THUMBNAIL_METRICS__;
      const perf = (performance as any).memory;
      return {
        cached: m.getCachedThumbnailCount(),
        active: m.getTotalActiveThumbnailRefCount(),
        cards: document.querySelectorAll('[data-note-open]').length,
        heapMb: perf ? Math.round(perf.usedJSHeapSize / 1024 / 1024) : null,
      };
    });
    const after = rendererMemoryMb();
    console.log(
      `[perf] web ${browserName} 300 photo notes after scrolling: thumbnails cached ${result.cached}, in use ${result.active}, cards ${result.cards}, JS heap ${result.heapMb} MB, browser working set ${before ?? '?'} -> ${after ?? '?'} MB`,
    );
    expect(result.cached).toBeLessThanOrEqual(128);
  });
});

/** Sum of the working sets of Playwright's Chromium processes, in MB (Windows only). */
function rendererMemoryMb(): number | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "(Get-Process | Where-Object { $_.Path -like '*ms-playwright*' } | Measure-Object WorkingSet64 -Sum).Sum",
      ],
      { encoding: 'utf8' },
    );
    return Math.round(Number(out.trim()) / 1024 / 1024);
  } catch {
    return null;
  }
}

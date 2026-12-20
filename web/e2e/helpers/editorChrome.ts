import { expect, type Page } from '@playwright/test';
import type { Note } from '../../src/types/note';

/**
 * D-03 regression fixture: one long rich note, seeded through the same guest store the other
 * editor specs use. Sixteen paragraphs give every viewport plenty to scroll.
 */
export const LONG_TOOLBAR_NOTE: Note = {
  id: 'd03-long-note',
  localId: 1,
  title: 'A long note for the formatting toolbar audit',
  content: Array.from(
    { length: 16 },
    (_, i) =>
      `Paragraph ${i + 1}: The quick brown fox jumps over the lazy dog while the app is being audited at several viewport sizes.`,
  ).join('\n\n'),
  timestamp: 1_700_000_000_000,
  serverUpdatedAt: null,
  position: 0,
  color: 0,
  isPinned: false,
  isArchived: false,
  isTrashed: false,
  reminderTimestamp: null,
  labels: [],
  attachments: [],
  checklist: [],
};

/**
 * Lands in the guest library at an explicit viewport. A spec that loops over viewports reuses one
 * page: the first pass shows the welcome gate, while a later `goto('/')` may land straight in the
 * guest library or show the gate again. Wait for either, then pass the gate if it is there.
 */
export async function enterGuestLibrary(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  // The notes store reports ready on its own, a beat before the mandatory welcome gate mounts
  // (measured: store ready at 250 ms, gate mounted at 500 ms). So waiting on the store alone
  // returns while neither the gate button nor the library exists, and the later card click waits
  // forever behind the modal that mounts in between. Wait for one of the two real surfaces:
  // either the welcome gate's button or the library's <main>.
  await page.waitForFunction(
    () => {
      const gate = [...document.querySelectorAll('button')].some((button) =>
        button.textContent?.includes('Continue without an account'),
      );
      return gate || document.querySelector('main') !== null;
    },
    undefined,
    { timeout: 30_000 },
  );
  const continueButton = page.getByRole('button', { name: 'Continue without an account' });
  if (await continueButton.isVisible().catch(() => false)) {
    await continueButton.click();
    // The gate is a modal over the library: wait until the button is unmounted and the library is
    // mounted before seeding or clicking a card, or the click lands on the modal backdrop.
    await expect(continueButton, 'the welcome gate closes after choosing guest mode').toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('main')).toBeVisible({ timeout: 15_000 });
  }
  await page.waitForFunction(
    () => (window as unknown as { __NOTELIKEUS_NOTES_STORE__?: { getState(): { status?: string } } }).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready',
    undefined,
    { timeout: 30_000 },
  );
}

/** Opens the long note in guest mode at an explicit viewport. */
export async function openLongToolbarNote(page: Page, width: number, height: number): Promise<void> {
  await enterGuestLibrary(page, width, height);
  await page.evaluate((note) => {
    (window as unknown as { __NOTELIKEUS_NOTES_STORE__: { getState(): { setNotes(notes: Note[]): void } } })
      .__NOTELIKEUS_NOTES_STORE__.getState().setNotes([note]);
  }, LONG_TOOLBAR_NOTE);
  await page.locator('[data-note-open="d03-long-note"]').click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(200);
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface LineBox extends Rect {
  text: string;
}

export interface LineOverlap {
  text: string;
  coveredFraction: number;
  visible: Rect;
}

export interface EditorChrome {
  scrollport: Rect;
  band: Rect | null;
  toolbar: Rect | null;
  toolbarInsideScrollport: boolean;
  bandPosition: string | null;
  toolbarPosition: string | null;
  bandBackground: string | null;
  surfaceBackground: string | null;
  bandToScrollportGap: number | null;
  title: Rect | null;
  bottomBar: Rect | null;
  lines: LineBox[];
  firstLine: LineBox | null;
  lastLine: LineBox | null;
  visibleLines: LineBox[];
  coveredByBand: LineOverlap[];
  coveredByPill: LineOverlap[];
  titleCoveredByBand: boolean;
  scrollTop: number;
}

/**
 * Measures the editor chrome and the body's rendered line boxes. Character ranges give real line
 * boxes (a block element's `getClientRects` only returns its border box), so overlap between text
 * and the toolbar is measured rather than inferred from a screenshot.
 */
export async function measureEditorChrome(page: Page): Promise<EditorChrome> {
  return page.evaluate(() => {
    type RectLike = { left: number; top: number; right: number; bottom: number; width: number; height: number };
    const rect = (el: Element | null): RectLike | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const body = document.querySelector<HTMLElement>('[aria-label="Note body"]');
    const scrollport = document.querySelector<HTMLElement>('[data-editor-scrollport]');
    const band = document.querySelector<HTMLElement>('[data-editor-toolbar-band]');
    const toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Text formatting"]');
    const surface = document.querySelector<HTMLElement>('[data-editor-surface]');
    const titleEl = document.querySelector<HTMLElement>('#note-title');
    const footer = surface?.querySelector('footer') ?? null;
    const bottomBar = footer?.closest('.pointer-events-auto') ?? null;
    const s = rect(scrollport);
    const b = rect(band);
    const t = rect(toolbar);
    if (!body || !scrollport || !s) throw new Error('editor chrome not measured: body or scrollport missing');

    // Per-line text boxes from character ranges, grouped by top edge (one group per line box).
    const byLine = new Map<number, { top: number; bottom: number; left: number; right: number; text: string }>();
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '\n') continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const key = Math.round(r.top * 2) / 2;
        const existing = byLine.get(key);
        if (!existing) {
          byLine.set(key, { top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: text[i] });
        } else {
          existing.left = Math.min(existing.left, r.left);
          existing.right = Math.max(existing.right, r.right);
          existing.top = Math.min(existing.top, r.top);
          existing.bottom = Math.max(existing.bottom, r.bottom);
          existing.text += text[i];
        }
      }
    }
    const lines = [...byLine.values()]
      .map((line) => ({
        left: line.left, top: line.top, right: line.right, bottom: line.bottom,
        width: line.right - line.left, height: line.bottom - line.top,
        text: line.text.trim(),
      }))
      .sort((a, aa) => a.top - aa.top);

    const visiblePart = (line: RectLike): RectLike | null => {
      const top = Math.max(line.top, s.top);
      const bottom = Math.min(line.bottom, s.bottom);
      if (bottom - top <= 0.5) return null;
      const left = Math.max(line.left, s.left);
      const right = Math.min(line.right, s.right);
      if (right - left <= 0.5) return null;
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const overlapWith = (target: RectLike | null) => {
      if (!target) return [];
      const out: { text: string; coveredFraction: number; visible: RectLike }[] = [];
      for (const line of lines) {
        const visible = visiblePart(line);
        if (!visible) continue;
        const ox = Math.max(0, Math.min(visible.right, target.right) - Math.max(visible.left, target.left));
        const oy = Math.max(0, Math.min(visible.bottom, target.bottom) - Math.max(visible.top, target.top));
        if (ox <= 0.5 || oy <= 0.5) continue;
        out.push({
          text: line.text.slice(0, 60),
          coveredFraction: Number(((ox * oy) / (visible.width * visible.height)).toFixed(3)),
          visible,
        });
      }
      return out;
    };
    const title = rect(titleEl);
    let titleCoveredByBand = false;
    if (title && b) {
      const vTop = Math.max(title.top, s.top);
      const vBottom = Math.min(title.bottom, s.bottom);
      if (vBottom - vTop > 0.5) {
        const ox = Math.max(0, Math.min(title.right, b.right) - Math.max(title.left, b.left));
        const oy = Math.max(0, Math.min(vBottom, b.bottom) - Math.max(vTop, b.top));
        titleCoveredByBand = ox > 0.5 && oy > 0.5;
      }
    }
    const visibleLines = lines.filter((line) => visiblePart(line));
    return {
      scrollport: s,
      band: b,
      toolbar: t,
      toolbarInsideScrollport: Boolean(toolbar && scrollport.contains(toolbar)),
      bandPosition: band ? getComputedStyle(band).position : null,
      toolbarPosition: toolbar ? getComputedStyle(toolbar).position : null,
      bandBackground: band ? getComputedStyle(band).backgroundColor : null,
      surfaceBackground: surface ? getComputedStyle(surface).backgroundColor : null,
      bandToScrollportGap: b ? Number((s.top - b.bottom).toFixed(2)) : null,
      title,
      bottomBar: rect(bottomBar),
      lines,
      firstLine: lines[0] ?? null,
      lastLine: lines[lines.length - 1] ?? null,
      visibleLines,
      coveredByBand: overlapWith(b),
      coveredByPill: overlapWith(t),
      titleCoveredByBand,
      scrollTop: scrollport.scrollTop,
    };
  });
}

/** Scrolls so paragraph `index` starts `offset` px below the scrollport's top edge. */
export async function scrollToParagraph(page: Page, index: number, offset = 8): Promise<void> {
  await page.evaluate(({ index: i, offset: off }) => {
    const body = document.querySelector('[aria-label="Note body"]')!;
    const scroller = document.querySelector<HTMLElement>('[data-editor-scrollport]')!;
    const p = body.querySelectorAll('p')[i];
    if (!p) throw new Error(`paragraph ${i} not found`);
    scroller.scrollTop += p.getBoundingClientRect().top - scroller.getBoundingClientRect().top - off;
  }, { index, offset });
  await page.waitForTimeout(80);
}

/** Scrolls the scrollport to the very top or bottom. */
export async function scrollEditorTo(page: Page, edge: 'top' | 'end'): Promise<void> {
  await page.evaluate((where) => {
    const scroller = document.querySelector<HTMLElement>('[data-editor-scrollport]')!;
    scroller.scrollTop = where === 'top' ? 0 : scroller.scrollHeight;
  }, edge);
  await page.waitForTimeout(80);
}

/**
 * Soft assertion helper: returns the worst visible line the given target paints over. Used for
 * readable failure messages ("line X is 87% covered by the toolbar").
 */
export function worstCovered(lines: LineOverlap[]): LineOverlap | null {
  return lines.reduce<LineOverlap | null>(
    (worst, line) => (worst == null || line.coveredFraction > worst.coveredFraction ? line : worst),
    null,
  );
}

/** Any CSS colour that is not fully transparent or fully opaque fails this check. */
export function assertOpaque(color: string | null, label: string): void {
  expect(color, `${label} should have a computed background`).not.toBeNull();
  const value = color!;
  const rgba = value.match(/rgba?\(([^)]+)\)/);
  if (rgba) {
    const parts = rgba[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length === 4) expect(Number(parts[3]), `${label} should be opaque`).toBe(1);
  } else {
    expect(value, `${label} should be an opaque paint`).not.toBe('transparent');
  }
}

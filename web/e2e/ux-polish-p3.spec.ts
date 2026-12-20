import { expect, test, type Page } from '@playwright/test';
import { createEmptyNote } from '../src/types/note';
import { enterGuestLibrary } from './helpers/editorChrome';

/**
 * P3 polish from the 2026-12-20 UX review, each pinned by a measurement rather than a screenshot:
 * D-08 preview blank lines, D-09 Compact wording, D-11 phone scope label, D-14 checklist cue
 * placement out of the empty writing prompt, and D-07 hit areas for controls that were under 44px.
 */

const enterGuest = enterGuestLibrary;

async function seedNotes(page: Page, notes: unknown[]): Promise<void> {
  await page.evaluate((ns) => {
    (window as unknown as { __NOTELIKEUS_NOTES_STORE__: { getState(): { setNotes(notes: unknown[]): void } } })
      .__NOTELIKEUS_NOTES_STORE__.getState().setNotes(ns);
  }, notes);
}

/** Cycles the phone's single view button until the requested view is active. */
async function choosePhoneView(page: Page, view: 'List' | 'Grid' | 'Compact'): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    const current = await page.getByRole('button', { name: /^View:/ }).getAttribute('aria-label');
    if (current?.startsWith(`View: ${view}`)) return;
    await page.getByRole('button', { name: /^View:/ }).click();
    await page.waitForTimeout(200);
  }
  throw new Error(`could not switch to ${view}`);
}

/**
 * Returns the rendered text lines inside a card's preview paragraph. A character range gives real
 * line boxes, and only boxes inside the clamped paragraph's own rect count (overflowing lines are
 * hidden by `line-clamp`). A clamped line with no characters is exactly the lone "…" bug.
 */
async function previewLines(page: Page, noteId: string) {
  return page.evaluate((id) => {
    const article = document.querySelector(`[data-note-id="${id}"]`);
    const p = article?.querySelector<HTMLElement>('p.bidi-plain');
    if (!p) return null;
    const pr = p.getBoundingClientRect();
    const byLine = new Map<number, { top: number; bottom: number; left: number; right: number; text: string }>();
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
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
        if (r.bottom <= pr.top + 0.5 || r.top >= pr.bottom - 0.5) continue;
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
    const lines = [...byLine.values()].sort((a, bb) => a.top - bb.top);
    return {
      paragraphTop: pr.top,
      paragraphBottom: pr.bottom,
      paragraphHeight: pr.height,
      text: p.textContent ?? '',
      lines: lines.map((line) => ({ top: line.top, text: line.text.trim() })),
    };
  }, noteId);
}

test.describe('D-08 card previews collapse blank lines', () => {
  const spacedContent = 'Saturday morning\n\nBuy groceries, pick up the parcel, call the bike shop about the brake pads and then head to the market before lunch.';
  const leadingContent = '\n\n\nLeading blank lines before the text so the preview begins with empty line boxes, then a long sentence that must be clamped.';

  test('a blank line no longer consumes the clamp, so no lone ellipsis is left behind', async ({ page }) => {
    await enterGuest(page, 390, 844);
    await seedNotes(page, [
      createEmptyNote({ id: 'd08-spaced', localId: 1, title: 'Weekend plan', content: spacedContent, position: 0 }),
      createEmptyNote({ id: 'd08-leading', localId: 2, title: '', content: leadingContent, position: 1 }),
      createEmptyNote({ id: 'd08-blank', localId: 3, title: 'Blank only', content: '\n\n   \n', position: 2 }),
    ]);
    await expect(page.locator('[data-note-id="d08-spaced"]')).toBeVisible();
    await page.waitForTimeout(300);

    for (const view of ['List', 'Compact'] as const) {
      await choosePhoneView(page, view);
      await page.waitForTimeout(250);

      const spaced = await previewLines(page, 'd08-spaced');
      expect(spaced, `${view}: the spaced preview should render`).not.toBeNull();
      expect(spaced!.text, `${view}: stored blank lines are not shown`).toBe('Saturday morning\nBuy groceries, pick up the parcel, call the bike shop about the brake pads and then head to the market before lunch.');
      // Two clamped lines, both carrying text. Before the fix line 2 was an empty line box whose
      // only mark was the clamp's ellipsis.
      expect(spaced!.lines.length, `${view}: both clamped lines should hold text`).toBeGreaterThanOrEqual(2);
      expect(spaced!.lines[0]!.text).toContain('Saturday morning');
      expect(spaced!.lines[1]!.text).toContain('Buy groceries');

      const leading = await previewLines(page, 'd08-leading');
      expect(leading, `${view}: the leading-blank preview should render`).not.toBeNull();
      expect(leading!.text.startsWith('\n')).toBe(false);
      expect(leading!.lines.length, `${view}: the leading-blank preview should start on its first line`).toBeGreaterThanOrEqual(2);
      // Firefox positions the first glyph's line box up to ~2.5 px below the paragraph box top
      // (half-leading/font metrics vs Chromium); allow 4 px for that rendering difference. An
      // uncollapsed leading blank line would be a full line-height (~20 px) lower and still fail.
      expect(leading!.lines[0]!.top, `${view}: text begins on the first preview line`).toBeLessThanOrEqual(leading!.paragraphTop + 4);
      expect(leading!.lines[0]!.text).toContain('Leading blank lines');
    }

    // A note holding only blank lines shows no empty preview row.
    await expect(page.locator('[data-note-id="d08-blank"] p.bidi-plain')).toHaveCount(0);

    // The stored content is unchanged: only the card preview is reshaped.
    const stored = await page.evaluate(() => {
      const notes = (window as unknown as { __NOTELIKEUS_NOTES_STORE__: { getState(): { notes: { id: string; content: string }[] } } })
        .__NOTELIKEUS_NOTES_STORE__.getState().notes;
      return Object.fromEntries(notes.map((n) => [n.id, n.content]));
    });
    expect(stored['d08-spaced']).toBe(spacedContent);
    expect(stored['d08-leading']).toBe(leadingContent);

    // Opening the note still shows the stored text and its paragraph break in the editor.
    await page.locator('[data-note-open="d08-spaced"]').click();
    const body = page.getByRole('textbox', { name: 'Note body' });
    await expect(body).toBeVisible();
    const paragraphs = (await body.locator('p').allTextContents()).map((text) => text.trim()).filter(Boolean);
    expect(paragraphs.some((text) => text.includes('Saturday morning'))).toBe(true);
    expect(paragraphs.some((text) => text.includes('Buy groceries'))).toBe(true);
  });
});

test.describe('D-09 Compact wording matches the measured columns', () => {
  test('at 1280 with the sidebar open, Compact is three columns like Grid — the label says denser cards', async ({ page }) => {
    await enterGuest(page, 1280, 900);
    await seedNotes(page, Array.from({ length: 18 }, (_, i) => createEmptyNote({
      id: `d09-${i}`, localId: i + 1, title: `Note ${i + 1}`, content: 'Body text for the board.', position: i,
      timestamp: Date.now() - i * 3_600_000,
    })));
    await expect(page.locator('[data-note-open]').first()).toBeVisible();
    await page.waitForTimeout(300);

    const columns = () => page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-note-open]')].map((el) => el.closest('article')!.getBoundingClientRect());
      const firstTop = Math.min(...cards.map((c) => c.top));
      const row = cards.filter((c) => Math.abs(c.top - firstTop) < 10);
      return { columns: new Set(row.map((c) => Math.round(c.left))).size, width: Math.round(row[0]!.width) };
    });

    const grid = await columns();
    const compactRadio = page.getByRole('radio', { name: 'Compact — denser cards', exact: true });
    await expect(compactRadio).toHaveAttribute('aria-label', 'Compact — denser cards');
    await compactRadio.click();
    await expect(compactRadio).toHaveAttribute('aria-checked', 'true');
    await page.waitForTimeout(300);
    const compact = await columns();

    // Measured, not assumed: 3 columns at both settings here, so "more columns" would overpromise.
    expect(grid.columns).toBe(3);
    expect(compact.columns).toBe(3);
    expect(compact.width).toBeLessThanOrEqual(grid.width);
    await expect(page.getByRole('radio', { name: /more columns/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /more columns/i })).toHaveCount(0);
  });
});

test.describe('D-11 phone scope label', () => {
  test('Archive and Trash are named next to the pinned search on a phone', async ({ page }) => {
    await enterGuest(page, 390, 844);
    await seedNotes(page, [
      createEmptyNote({ id: 'd11-active', localId: 1, title: 'Active note', content: 'Visible on Notes.', position: 0 }),
      createEmptyNote({ id: 'd11-archived', localId: 2, title: 'Archived note', content: 'Visible in Archive.', isArchived: true, position: 1 }),
      createEmptyNote({ id: 'd11-trashed', localId: 3, title: 'Trashed note', content: 'Visible in Trash.', isTrashed: true, position: 2 }),
    ]);
    await expect(page.locator('[data-note-open]').first()).toBeVisible();
    await expect(page.locator('[data-mobile-scope]')).toHaveCount(0);

    const search = page.getByRole('searchbox').or(page.getByRole('textbox', { name: /search/i })).first();
    const openScope = async (name: 'Archive' | 'Trash') => {
      await page.getByRole('button', { name: 'Open menu' }).click();
      await page.getByLabel('Navigation').getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await expect(page.locator('[data-mobile-scope]')).toBeVisible();
    };

    await openScope('Archive');
    const archived = page.locator('[data-mobile-scope="archived"]');
    await expect(archived).toContainText('Viewing Archive');
    await expect(archived.locator('[role="status"]')).toHaveText('Viewing Archive');
    await expect(page.getByRole('heading', { name: 'Archive', level: 1 })).toHaveCount(1);
    await expect(search).toHaveAttribute('placeholder', 'Search archive');
    await expect(search).toBeInViewport();
    const [scopeBox, searchBox] = [await archived.boundingBox(), await search.boundingBox()];
    expect(scopeBox, 'the scope label renders').not.toBeNull();
    // "Near the search": directly under the pinned search row, not buried in the drawer.
    expect(scopeBox!.y).toBeGreaterThanOrEqual(searchBox!.y + searchBox!.height - 4);
    expect(scopeBox!.y - (searchBox!.y + searchBox!.height)).toBeLessThanOrEqual(48);

    await openScope('Trash');
    await expect(page.locator('[data-mobile-scope="trashed"]')).toContainText('Viewing Trash');
    await expect(search).toHaveAttribute('placeholder', 'Search trash');

    // Narrowest phone: the label still fits with no horizontal overflow.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.locator('[data-mobile-scope="trashed"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

    // Back to Notes: the default scope needs no label.
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByLabel('Navigation').getByRole('button', { name: /^Notes/ }).click();
    await expect(page.locator('[data-mobile-scope]')).toHaveCount(0);

    // Above md the sidebar already shows the scope, so the phone row stays hidden.
    await page.setViewportSize({ width: 1280, height: 900 });
    const sidebarArchive = page.getByLabel('Navigation').getByRole('button', { name: /^Archive/ });
    await sidebarArchive.click();
    await expect(page.locator('[data-mobile-scope]')).toHaveCount(1);
    await expect(page.locator('[data-mobile-scope]')).toBeHidden();
    await expect(sidebarArchive).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('D-14 checklist discovery near the writing prompt', () => {
  test('"+ Add checklist" sits just under "Start writing…", stays reachable and keeps focus behavior', async ({ page }) => {
    for (const [width, height] of [[390, 844], [1280, 720], [320, 640], [640, 450]] as const) {
      await enterGuest(page, width, height);
      const newNote = page.getByRole('button', { name: 'New note', exact: true }).first();
      if (await newNote.isVisible().catch(() => false)) await newNote.click();
      else await page.getByRole('button', { name: 'Add note', exact: true }).first().click();
      const body = page.getByRole('textbox', { name: 'Note body' });
      await expect(body).toBeFocused({ timeout: 15_000 });
      const cue = page.getByRole('button', { name: '+ Add checklist', exact: true });
      await expect(cue).toBeVisible();
      const where = `${width}x${height}`;
      const [bodyBox, cueBox] = [await body.boundingBox(), await cue.boundingBox()];
      const bottomBar = await page.evaluate(() => {
        const footer = document.querySelector('[data-editor-surface] footer');
        return footer?.closest('.pointer-events-auto')?.getBoundingClientRect().toJSON() ?? null;
      });
      expect(cueBox, `${where}: the checklist cue should render`).not.toBeNull();
      // Near the prompt: the empty body's writing floor is 7rem, so the cue is roughly one floor
      // below "Start writing…" instead of at the bottom of a full-height editor.
      expect(cueBox!.y - bodyBox!.y, `${where}: cue distance from the writing prompt`).toBeLessThanOrEqual(170);
      expect(cueBox!.y, `${where}: the cue stays inside the viewport`).toBeLessThan(height);
      expect(cueBox!.y + cueBox!.height, `${where}: the cue clears the bottom bar`).toBeLessThanOrEqual(bottomBar!.top + 1);

      // No empty-note scrollbar: the empty note fits without scrolling.
      const overflow = await body.evaluate((el) => {
        let scroller = el.parentElement;
        while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement;
        return scroller!.scrollHeight - scroller!.clientHeight;
      });
      expect(overflow, `${where}: an empty note should not scroll`).toBeLessThanOrEqual(0);

      // Keyboard activation still lands in the first item (WEB-03), and converting back focuses the body.
      await cue.focus();
      await page.keyboard.press('Enter');
      const first = page.getByPlaceholder('List item').first();
      await expect(first).toBeFocused();
      await page.keyboard.type('milk');
      await expect(first).toHaveValue('milk');
      await page.getByRole('button', { name: 'Convert to text', exact: true }).click();
      await expect(body).toBeFocused();
      await expect(body).toContainText('milk');
      await expect(page.locator('[data-editor-toolbar-band]')).toHaveCount(1);
    }
  });
});

test.describe('D-07 hit areas for controls that were under 44px', () => {
  const effective = (page: Page, names: string[]) =>
    page.evaluate((wanted) => {
      const out: { name: string; visualWidth: number; visualHeight: number; width: number; height: number; centerX: number; centerY: number }[] = [];
      for (const name of wanted) {
        const el = [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.getAttribute('aria-label') === name);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const after = getComputedStyle(el, '::after');
        const targetWidth = el.classList.contains('tap-target') ? Math.max(r.width, Number.parseFloat(after.width) || 0) : r.width;
        const targetHeight = el.classList.contains('tap-target') ? Math.max(r.height, Number.parseFloat(after.height) || 0) : r.height;
        out.push({
          name,
          visualWidth: r.width, visualHeight: r.height,
          width: targetWidth, height: targetHeight,
          centerX: r.left + r.width / 2, centerY: r.top + r.height / 2,
        });
      }
      return out;
    }, names);

  function assertNoOverlap(targets: { name: string; width: number; height: number; centerX: number; centerY: number }[]) {
    for (let i = 0; i < targets.length; i += 1) {
      for (let j = i + 1; j < targets.length; j += 1) {
        const a = targets[i]!;
        const b = targets[j]!;
        const ox = Math.max(0, Math.min(a.centerX + a.width / 2, b.centerX + b.width / 2) - Math.max(a.centerX - a.width / 2, b.centerX - b.width / 2));
        const oy = Math.max(0, Math.min(a.centerY + a.height / 2, b.centerY + b.height / 2) - Math.max(a.centerY - a.height / 2, b.centerY - b.height / 2));
        expect(ox * oy, `"${a.name}" and "${b.name}" should not fight over the same hit pixels`).toBeLessThanOrEqual(1);
      }
    }
  }

  test('editor header, formatting controls, checklist remove and label actions gain 44px targets without visual growth', async ({ page }) => {
    await enterGuest(page, 390, 844);
    await page.getByRole('button', { name: 'New note', exact: true }).first().click();
    await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused({ timeout: 15_000 });

    // Header actions and the formatting pill: 40px visual boxes, 44px hit areas.
    const header = await effective(page, ['Set reminder', 'Pin', 'Archive']);
    expect(header.map((t) => t.name)).toEqual(['Set reminder', 'Pin', 'Archive']);
    for (const target of header) {
      expect(target.width, `${target.name} hit width`).toBeGreaterThanOrEqual(44);
      expect(target.height, `${target.name} hit height`).toBeGreaterThanOrEqual(44);
      expect(target.visualWidth, `${target.name} visual box is unchanged`).toBe(40);
      expect(target.visualHeight, `${target.name} visual box is unchanged`).toBe(40);
    }
    assertNoOverlap(header);

    const format = await effective(page, ['Bold', 'Italic', 'Link', 'Bullet list', 'Checklist', 'Add image']);
    expect(format.length, 'all formatting buttons should render').toBe(6);
    for (const target of format) {
      expect(target.width, `${target.name} hit width`).toBeGreaterThanOrEqual(44);
      expect(target.height, `${target.name} hit height`).toBeGreaterThanOrEqual(44);
      expect(target.visualWidth, `${target.name} visual box is unchanged`).toBe(40);
      expect(target.visualHeight, `${target.name} visual box is unchanged`).toBe(40);
    }
    assertNoOverlap(format);

    // Checklist remove: 36px visual button with a 44px hit area.
    await page.getByRole('button', { name: '+ Add checklist', exact: true }).click();
    const first = page.getByPlaceholder('List item').first();
    await expect(first).toBeFocused();
    await page.keyboard.type('milk');
    const remove = (await effective(page, ['Remove milk']))[0];
    expect(remove, 'the checklist remove button should render').toBeTruthy();
    expect(remove!.width).toBeGreaterThanOrEqual(44);
    expect(remove!.height).toBeGreaterThanOrEqual(44);
    expect(remove!.visualWidth).toBe(36);
    expect(remove!.visualHeight).toBe(36);

    // Label rename/delete: 40px visual buttons with 44px hit areas that meet without overlapping.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Edit labels', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Create new label', exact: true });
    await input.fill('Work');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const labelActions = await effective(page, ['Rename Work', 'Delete Work']);
    expect(labelActions.map((t) => t.name)).toEqual(['Rename Work', 'Delete Work']);
    for (const target of labelActions) {
      expect(target.width, `${target.name} hit width`).toBeGreaterThanOrEqual(44);
      expect(target.height, `${target.name} hit height`).toBeGreaterThanOrEqual(44);
      expect(target.visualWidth, `${target.name} visual box is unchanged`).toBe(40);
      expect(target.visualHeight, `${target.name} visual box is unchanged`).toBe(40);
    }
    assertNoOverlap(labelActions);
  });
});

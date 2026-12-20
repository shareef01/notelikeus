import { expect, test, type Page } from '@playwright/test';
import { chooseEditorLayout } from './helpers/editorLayout';
import {
  assertOpaque,
  measureEditorChrome,
  openLongToolbarNote,
  scrollEditorTo,
  scrollToParagraph,
  worstCovered,
} from './helpers/editorChrome';

/**
 * D-03: the formatting toolbar used to be a `sticky` pill inside the editor's writing scrollport.
 * Because it was opaque but did not reserve space, it painted over whatever line scrolled beneath
 * it — a whole line at 390 and the start of a line at 1280. These specs measure the rendered line
 * boxes against the toolbar band, so a return to any overlay (sticky, fixed, absolute) fails rather
 * than being masked by a screenshot.
 */

const toolbarButtons = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="toolbar"][aria-label="Text formatting"] button')].map(
      (button) => {
        const r = button.getBoundingClientRect();
        return {
          name: button.getAttribute('aria-label') ?? '',
          inViewport: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        };
      },
    ),
  );

const expectToolbarReachable = async (page: Page) => {
  const buttons = await toolbarButtons(page);
  expect(buttons.length, 'the formatting toolbar should render its buttons').toBeGreaterThanOrEqual(5);
  for (const button of buttons) {
    expect(button.inViewport, `"${button.name}" should be inside the viewport`).toBe(true);
  }
};

const scrollTop = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('[data-editor-scrollport]')!.scrollTop);

const assertBandGeometry = async (page: Page, where: string) => {
  const chrome = await measureEditorChrome(page);
  expect(chrome.toolbarInsideScrollport, `${where}: toolbar must live outside the scrollport`).toBe(false);
  expect(chrome.band, `${where}: the toolbar band should render`).not.toBeNull();
  expect(Math.abs(chrome.bandToScrollportGap!), `${where}: band and scrollport should meet`).toBeLessThanOrEqual(1);
  // Not an overlay with a paint order trick: both boxes are normal flow rows of the editor column.
  expect(['static', 'relative']).toContain(chrome.bandPosition);
  expect(['static', 'relative']).toContain(chrome.toolbarPosition);
  assertOpaque(chrome.bandBackground, `${where}: toolbar band`);
  const worst = worstCovered([...chrome.coveredByBand, ...chrome.coveredByPill]);
  expect(worst, `${where}: a visible line is covered by the toolbar: ${JSON.stringify(worst)}`).toBeNull();
  expect(chrome.titleCoveredByBand, `${where}: the title is covered by the toolbar`).toBe(false);
  return chrome;
};

test('the toolbar band never covers a line while scrolling a long note', async ({ page }) => {
  for (const [width, height] of [[390, 844], [1280, 720], [1440, 900]] as const) {
    await openLongToolbarNote(page, width, height);
    const where = `${width}x${height}`;

    const top = await assertBandGeometry(page, `${where} top`);
    expect(top.firstLine, 'the first paragraph should render').not.toBeNull();
    expect(top.firstLine!.top, 'the first line sits below the band').toBeGreaterThanOrEqual(top.scrollport.top - 0.5);
    expect(top.titleCoveredByBand).toBe(false);
    await expectToolbarReachable(page);

    await scrollToParagraph(page, 2, 8);
    const scrolled = await assertBandGeometry(page, `${where} scrolled`);
    expect(scrolled.scrollTop, `${where}: the note should be scrolled`).toBeGreaterThan(0);
    expect(scrolled.visibleLines.length, `${where}: visible body lines should be measured`).toBeGreaterThan(0);

    // Sweep offsets across the top edge of the scrollport: this is where the sticky pill used to
    // sit over whole lines and the starts of lines.
    for (const offset of [0, 60, 120, 180, 240, 300, 360]) {
      await page.evaluate((value) => {
        document.querySelector<HTMLElement>('[data-editor-scrollport]')!.scrollTop = value;
      }, offset);
      await page.waitForTimeout(40);
      await assertBandGeometry(page, `${where} offset ${offset}`);
    }

    await scrollEditorTo(page, 'end');
    const end = await assertBandGeometry(page, `${where} end`);
    expect(end.lastLine, 'the last line should render').not.toBeNull();
    expect(end.bottomBar, 'the bottom bar should render').not.toBeNull();
    expect(
      end.lastLine!.bottom,
      `${where}: the last line should clear the bottom bar at the end of the note`,
    ).toBeLessThanOrEqual(end.bottomBar!.top + 1);

    // The caret at the end of the note stays above the bottom bar and is never under the toolbar.
    const body = page.getByRole('textbox', { name: 'Note body' });
    await body.focus();
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(120);
    const caret = await page.evaluate(() => {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      if (!range) return null;
      const rects = [...range.getClientRects()];
      const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
      const footer = document.querySelector('[data-editor-surface] footer');
      const bottomBar = footer?.closest('.pointer-events-auto')?.getBoundingClientRect();
      return {
        caretBottom: r.bottom,
        caretTop: r.top,
        bottomBarTop: bottomBar?.top ?? null,
        scrollport: document.querySelector('[data-editor-scrollport]')!.getBoundingClientRect().toJSON(),
      };
    });
    expect(caret, 'the caret should have a measurable rect').not.toBeNull();
    expect(caret!.caretBottom, `${where}: the end caret should stay above the bottom bar`).toBeLessThanOrEqual(
      caret!.bottomBarTop! + 1,
    );
    expect(caret!.caretTop, `${where}: the end caret should sit below the toolbar band`).toBeGreaterThanOrEqual(
      caret!.scrollport.top - 0.5,
    );
    await assertBandGeometry(page, `${where} end with caret`);
  }
});

test('the toolbar band stays compact and reachable at 320x640 and 640x450', async ({ page }) => {
  for (const [width, height] of [[320, 640], [640, 450]] as const) {
    await openLongToolbarNote(page, width, height);
    const where = `${width}x${height}`;
    const top = await assertBandGeometry(page, `${where} top`);
    // The pill stays one row on small screens (50px) instead of wrapping into a two-row block that
    // would shrink the writing space; the band is only its height plus padding and a hairline.
    expect(top.toolbar!.height, `${where}: formatting controls should stay on one row`).toBeLessThanOrEqual(52);
    expect(top.band!.height, `${where}: the band should stay compact`).toBeLessThanOrEqual(72);
    expect(top.firstLine!.top, `${where}: the first line sits below the band`).toBeGreaterThanOrEqual(
      top.scrollport.top - 0.5,
    );
    await expectToolbarReachable(page);

    await scrollToParagraph(page, 2, 8);
    await assertBandGeometry(page, `${where} scrolled`);
    await scrollEditorTo(page, 'end');
    const end = await assertBandGeometry(page, `${where} end`);
    expect(end.lastLine!.bottom).toBeLessThanOrEqual(end.bottomBar!.top + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});

test('formatting, selection, focus and undo work while the note is scrolled', async ({ page }) => {
  for (const [width, height] of [[390, 844], [1280, 720]] as const) {
    await openLongToolbarNote(page, width, height);
    await scrollToParagraph(page, 5, 60);
    const where = `${width}x${height}`;

    // Select the word "quick" in a paragraph below the scrolled top.
    const selected = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>('[aria-label="Note body"]')!;
      body.focus();
      const scroller = document.querySelector<HTMLElement>('[data-editor-scrollport]')!;
      const top = scroller.getBoundingClientRect().top;
      const candidates = [...body.querySelectorAll('p')].filter(
        (p) => p.getBoundingClientRect().top > top + 24,
      );
      for (const paragraph of candidates) {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const index = (node.textContent ?? '').indexOf('quick');
          if (index === -1) continue;
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 5);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          const rect = range.getBoundingClientRect();
          return { word: 'quick', top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        }
      }
      return null;
    });
    expect(selected, `${where}: a visible "quick" should be selectable`).not.toBeNull();
    await page.waitForTimeout(80);

    const before = await measureEditorChrome(page);
    const beforeScroll = await scrollTop(page);
    expect(before.coveredByBand, `${where}: the selected line is clear of the toolbar`).toEqual([]);
    expect(selected!.top, `${where}: the selected word is visible`).toBeGreaterThanOrEqual(before.scrollport.top - 0.5);
    expect(selected!.bottom, `${where}: the selected word is above the bottom bar`).toBeLessThanOrEqual(
      before.bottomBar!.top + 1,
    );

    const bold = page.getByRole('button', { name: 'Bold', exact: true });
    const boldBox = await bold.boundingBox();
    expect(boldBox, `${where}: Bold should be visible`).not.toBeNull();
    expect(boldBox!.y + boldBox!.height, `${where}: Bold is above the bottom bar`).toBeLessThanOrEqual(
      before.bottomBar!.top + 1,
    );
    await bold.click();
    const body = page.getByRole('textbox', { name: 'Note body' });
    await expect(body.locator('strong')).toHaveText('quick');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');

    const afterFormat = await page.evaluate(() => ({
      selection: window.getSelection()?.toString() ?? '',
      active: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? '',
      scrollTop: document.querySelector<HTMLElement>('[data-editor-scrollport]')!.scrollTop,
    }));
    expect(afterFormat.selection, `${where}: the selection survives the toolbar click`).toBe('quick');
    expect(afterFormat.active, `${where}: focus stays in the body for typing`).toBe('Note body');
    expect(afterFormat.scrollTop, `${where}: formatting should not scroll the note`).toBeCloseTo(beforeScroll, 0);
    const formatted = await assertBandGeometry(page, `${where} formatting`);
    expect(formatted.coveredByBand, `${where}: the formatted line stays unobscured`).toEqual([]);
    await expectToolbarReachable(page);

    // Undo removes the bold run without losing the word or moving the scrolled position.
    await page.keyboard.press('Control+z');
    await expect(body.locator('strong')).toHaveCount(0);
    await expect(body).toContainText('quick');
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    expect(await scrollTop(page), `${where}: undo should not scroll the note`).toBeCloseTo(beforeScroll, 0);
    await assertBandGeometry(page, `${where} after undo`);
  }
});

test('title focus and checklist conversion keep their focus with the toolbar band out of the flow', async ({ page }) => {
  await openLongToolbarNote(page, 390, 844);
  const title = page.getByRole('textbox', { name: 'Note title' });
  const body = page.getByRole('textbox', { name: 'Note body' });

  // Title → body (WEB-01) is unaffected by the toolbar moving out of the scrollport.
  await title.focus();
  await page.keyboard.press('Enter');
  await expect(body).toBeFocused();

  // Converting from the toolbar while scrolled focuses the first checklist item; the band leaves
  // with the rich body and the checklist fills the scrollport.
  await scrollToParagraph(page, 6, 40);
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();
  const firstItem = page.getByPlaceholder('List item').first();
  await expect(firstItem).toBeFocused();
  await expect(firstItem).toBeVisible();
  await expect(page.locator('[data-editor-toolbar-band]')).toHaveCount(0);
  // The existing first paragraph became the first item and holds the focus.
  await expect(firstItem).toHaveValue(/^Paragraph 1: The quick brown fox/);

  // Back to text: the band returns above the scrollport and the body takes focus (WEB-03).
  const convert = page.getByRole('button', { name: 'Convert to text', exact: true });
  await convert.scrollIntoViewIfNeeded();
  await convert.click();
  await expect(body).toBeFocused();
  await expect(page.locator('[data-editor-toolbar-band]')).toHaveCount(1);
  const chrome = await assertBandGeometry(page, 'after converting back to text');
  expect(chrome.toolbarInsideScrollport).toBe(false);
});

test('the toolbar band stays above the scrollport in Float, Dock and Full screen', async ({ page }, testInfo) => {
  test.skip(!['chromium', 'mobile-chrome'].includes(testInfo.project.name), 'editor layouts are a tablet/desktop control');
  await openLongToolbarNote(page, 1280, 720);
  await chooseEditorLayout(page, 'Dock note');
  await scrollToParagraph(page, 4, 8);
  const before = await assertBandGeometry(page, 'Dock note');
  const dockScroll = before.scrollTop;
  expect(dockScroll).toBeGreaterThan(0);

  for (const layout of ['Float note', 'Full screen', 'Dock note'] as const) {
    await chooseEditorLayout(page, layout);
    await page.waitForTimeout(120);
    const chrome = await assertBandGeometry(page, layout);
    expect(chrome.scrollTop, `${layout}: scrolling position is preserved`).toBeCloseTo(dockScroll, 0);
    await expectToolbarReachable(page);
  }

  // Formatting still works inside the floating panel.
  await chooseEditorLayout(page, 'Float note');
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.focus();
  await page.keyboard.press('Control+a');
  await bold.click();
  await expect(body.locator('strong').first()).toBeVisible();
  await assertBandGeometry(page, 'Float note formatting');
});

test('the opaque toolbar band holds in dark, pure black and forced colors', async ({ browser, browserName }) => {
  const themes = [
    { name: 'dark', background: 'rgb(27, 27, 27)' },
    { name: 'amoled', background: 'rgb(0, 0, 0)' },
  ] as const;
  for (const theme of themes) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript((name) => {
      localStorage.setItem(
        'notelikeus-settings',
        JSON.stringify({ state: { theme: { base: 'dark', accent: 'neutral', amoled: name === 'amoled' } }, version: 1 }),
      );
    }, theme.name);
    const page = await context.newPage();
    await openLongToolbarNote(page, 390, 844);
    await scrollToParagraph(page, 2, 8);
    const chrome = await assertBandGeometry(page, `${theme.name} theme`);
    expect(chrome.bandBackground, `${theme.name}: the band paints the editor surface`).toBe(theme.background);
    expect(chrome.surfaceBackground, `${theme.name}: the editor surface colour`).toBe(theme.background);
    await expectToolbarReachable(page);
    await context.close();
  }

  if (browserName === 'chromium') {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.emulateMedia({ forcedColors: 'active' });
    await openLongToolbarNote(page, 390, 844);
    await scrollToParagraph(page, 2, 8);
    const chrome = await assertBandGeometry(page, 'forced colors');
    assertOpaque(chrome.bandBackground, 'forced colors: toolbar band');
    await expectToolbarReachable(page);
    await page.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await context.close();
  }
});

test('a keyboard-sized visual viewport keeps the band and caret visible', async ({ page }) => {
  await openLongToolbarNote(page, 390, 844);
  await scrollToParagraph(page, 2, 8);

  // Simulate the mobile keyboard: the visual viewport shrinks while the layout viewport stays 844.
  const keyboardTop = 420;
  await page.evaluate((top) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, 'height', { configurable: true, value: top });
    vv.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
  }, keyboardTop);
  await page.waitForTimeout(200);

  const shrunk = await page.evaluate(() => {
    const band = document.querySelector('[data-editor-toolbar-band]')!.getBoundingClientRect();
    const scroller = document.querySelector('[data-editor-scrollport]')!.getBoundingClientRect();
    const footer = document.querySelector('[data-editor-surface] footer');
    const bottomBar = footer?.closest('.pointer-events-auto')?.getBoundingClientRect();
    return { band: band.toJSON(), scroller: scroller.toJSON(), bottomBar: bottomBar?.toJSON() };
  });
  expect(shrunk.scroller.bottom, 'the writing scrollport ends at the keyboard top').toBeLessThanOrEqual(keyboardTop + 1);
  expect(shrunk.bottomBar!.bottom, 'the bottom bar sits on the keyboard top').toBeLessThanOrEqual(keyboardTop + 1);
  expect(shrunk.band.bottom, 'the formatting band stays above the writing scrollport').toBeLessThanOrEqual(
    shrunk.scroller.top + 1,
  );
  expect(shrunk.band.bottom, 'the formatting band stays above the keyboard').toBeLessThanOrEqual(keyboardTop);
  await expectToolbarReachable(page);

  const chrome = await assertBandGeometry(page, 'keyboard open');
  expect(chrome.coveredByBand).toEqual([]);

  // Scrolling to the end with the keyboard open still leaves the caret above the bottom bar.
  await scrollEditorTo(page, 'end');
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.focus();
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(150);
  const caret = await page.evaluate(() => {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    if (!range) return null;
    const rects = [...range.getClientRects()];
    const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const footer = document.querySelector('[data-editor-surface] footer');
    const bottomBar = footer?.closest('.pointer-events-auto')?.getBoundingClientRect();
    return { caretBottom: r.bottom, bottomBarTop: bottomBar?.top ?? null };
  });
  expect(caret, 'the end caret should be measurable').not.toBeNull();
  expect(caret!.caretBottom, 'the caret stays above the keyboard-positioned bottom bar').toBeLessThanOrEqual(
    caret!.bottomBarTop! + 1,
  );
  await assertBandGeometry(page, 'keyboard open, end');

  // Keyboard dismissed: the scrollport and bottom bar return to the full viewport.
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, 'height', { configurable: true, value: 844 });
    vv.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForTimeout(200);
  const restored = await measureEditorChrome(page);
  expect(restored.scrollport.bottom, 'the scrollport returns to the full viewport').toBeGreaterThanOrEqual(840);
  expect(restored.bandToScrollportGap!).toBeLessThanOrEqual(1);
});

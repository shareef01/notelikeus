// Post-change web performance probe. Same dataset/method as the Phase 1 report and
// web/e2e/performance.spec.ts: guest mode, synthetic notes seeded through the app's own
// __NOTELIKEUS_LOCAL_NOTES__ hook, Event Timing (8 ms granularity) for typing/search, one worker,
// desktop Chromium 1280x800, `vite preview` on loopback. Prints raw medians and writes JSON.
//
//   PERF_URL=http://127.0.0.1:4181 PERF_LABEL=final PERF_OUT=/tmp/.../perf-final.json node perf-qa2.mjs
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const url = process.env.PERF_URL ?? 'http://127.0.0.1:4181';
const label = process.env.PERF_LABEL ?? 'run';
const outFile = process.env.PERF_OUT ?? `/tmp/notelikeus-phase4-perf/perf/perf-${label}.json`;
const result = { label, url, startedAt: new Date().toISOString(), metrics: {}, notes: [] };
const note = (text) => { result.notes.push(text); console.log(`[perf:${label}] ${text}`); };

const median = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const pct = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const r1 = (n) => Math.round(n * 10) / 10;

async function enterGuest(page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30_000 });
  const gate = page.getByRole('button', { name: 'Continue without an account' });
  const ready = page.getByRole('button', { name: /^(New note|Add note)$/ }).first();
  await gate.or(ready).first().waitFor({ state: 'visible', timeout: 20_000 });
  if (await gate.isVisible()) await gate.click();
  await ready.waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
}

async function seed(page, total, { longLines = 0 } = {}) {
  const started = Date.now();
  await page.evaluate(async ({ count, longLines }) => {
    const notes = [];
    for (let i = 0; i < count; i += 1) {
      notes.push({
        id: `perf-note-${i}`,
        localId: i + 1,
        title: i === 0 && longLines ? 'A long note' : `Performance Note ${i}`,
        content: i === 0 && longLines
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
        attachments: [],
        checklist: i % 5 === 0 && !(i === 0 && longLines)
          ? [{ id: `c-${i}-1`, text: 'First task', isChecked: false, position: 0 },
             { id: `c-${i}-2`, text: 'Second task', isChecked: true, position: 1 }]
          : [],
      });
    }
    await window.__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
    window.__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
  }, { count: total, longLines });
  if (total > 0) {
    await page.locator('[data-note-open]').first().waitFor({ state: 'visible', timeout: 30_000 });
  } else {
    await page.getByRole('button', { name: /^(New note|Add note)$/ }).first().waitFor({ state: 'visible', timeout: 20_000 });
  }
  return Date.now() - started;
}

async function reloadToList(page, total) {
  await page.reload();
  return page.evaluate((count) => new Promise((resolve) => {
    const check = () => {
      const ready = window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready';
      const list = count === 0
        ? !!document.querySelector('button') && !document.querySelector('#boot-splash')
        : !!document.querySelector('[data-note-open]');
      if (ready && list) requestAnimationFrame(() => resolve(Math.round(performance.now())));
      else requestAnimationFrame(check);
    };
    check();
  }), total);
}

async function measureTyping(page) {
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.click();
  await page.keyboard.press('Control+End');
  await page.evaluate(() => {
    window.__perfEvents = [];
    window.__perfObserver?.disconnect();
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.interactionId || entry.name === 'beforeinput' || entry.name === 'input') {
          window.__perfEvents.push({ name: entry.name, start: entry.startTime, duration: entry.duration,
            processing: entry.processingEnd - entry.processingStart, id: entry.interactionId });
        }
      }
    });
    observer.observe({ type: 'event', durationThreshold: 16, buffered: false });
    window.__perfObserver = observer;
  });
  const text = 'the quick brown fox jumps over the lazy dog ';
  for (const ch of text) await page.keyboard.type(ch);
  await page.waitForTimeout(600);
  const events = await page.evaluate(() => window.__perfEvents);
  const keys = [];
  for (const e of [...events].sort((a, b) => a.start - b.start)) {
    if (e.name === 'keydown') keys.push({ duration: e.duration, processing: e.processing });
    else if (keys.length) {
      const last = keys[keys.length - 1];
      last.duration = Math.max(last.duration, e.duration);
      last.processing += e.processing;
    }
  }
  const durations = keys.map((k) => k.duration);
  const processing = keys.map((k) => r1(k.processing));
  return { keys: keys.length, median: median(durations), p95: pct(durations, 0.95),
    processingMedian: median(processing), processingP95: pct(processing, 0.95) };
}

async function openNoteByCard(page, id) {
  return page.evaluate((noteId) => new Promise((resolve) => {
    const card = document.querySelector(`[data-note-open="${noteId}"]`);
    if (!card) { resolve(-1); return; }
    const t0 = performance.now();
    card.click();
    const check = () => {
      const body = document.querySelector('[aria-label="Note body"]');
      if (body && (body.textContent?.includes('Body text for note') || body.textContent?.includes('Line 01999') || body.textContent?.includes('Line 00000'))) {
        requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
      } else requestAnimationFrame(check);
    };
    check();
  }), id);
}

async function measureScroll(page, steps = 30, stepPx = 1200) {
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      if (window.__frames.length < 100_000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(640, 500);
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, stepPx);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const frames = window.__frames.slice(1);
    const perf = performance.memory;
    return {
      frames, scrollY: Math.round(window.scrollY),
      cards: document.querySelectorAll('[data-note-open]').length,
      domNodes: document.querySelectorAll('*').length,
      heapMb: perf ? Math.round(perf.usedJSHeapSize / 1024 / 1024) : null,
    };
  });
}

async function measureSearch(page) {
  const search = page.getByRole('searchbox').first();
  const countCards = () => page.locator('[data-note-open]').count();
  const fillAndWait = async (query, predicate) => {
    await search.fill('');
    await page.waitForTimeout(150);
    const t0 = Date.now();
    await search.fill(query);
    const start = Date.now();
    for (;;) {
      if (await predicate()) break;
      if (Date.now() - start > 10_000) throw new Error(`search "${query}" did not settle`);
      await page.waitForTimeout(10);
    }
    return { ms: Date.now() - t0, cards: await countCards() };
  };
  const one = [], zero = [];
  for (let i = 0; i < 3; i += 1) {
    one.push((await fillAndWait('A long note', async () => (await countCards()) === 1)).ms);
    zero.push((await fillAndWait('zzz-no-such-note', async () => (await countCards()) === 0)).ms);
  }
  await search.fill('');
  // Per-keystroke search cost while typing a no-match query (Event Timing).
  await search.click();
  await page.evaluate(() => {
    window.__perfEvents = [];
    window.__perfObserver?.disconnect();
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.interactionId || entry.name === 'beforeinput' || entry.name === 'input') {
          window.__perfEvents.push({ name: entry.name, start: entry.startTime, duration: entry.duration });
        }
      }
    });
    observer.observe({ type: 'event', durationThreshold: 16, buffered: false });
    window.__perfObserver = observer;
  });
  for (const ch of 'zzz-no-such-note') await page.keyboard.type(ch);
  await page.waitForTimeout(500);
  const events = await page.evaluate(() => window.__perfEvents);
  const durs = events.filter((e) => e.name === 'input' || e.name === 'keydown').map((e) => e.duration);
  await search.fill('');
  return { oneResultMedian: median(one), oneResultRuns: one, zeroResultMedian: median(zero), zeroResultRuns: zero,
    keystrokeP50: median(durs), keystrokeP95: pct(durs, 0.95), keystrokeSamples: durs.length };
}

async function measureToolbar(page) {
  const geometry = await page.evaluate(() => {
    const toolbar = document.querySelector('[role="toolbar"][aria-label="Text formatting"]');
    const body = document.querySelector('[aria-label="Note body"]');
    if (!toolbar || !body) return null;
    // Scrollport: the new explicit hook, or (baseline ae327d80) the nearest scrolling ancestor.
    let scrollport = document.querySelector('[data-editor-scrollport]');
    if (!scrollport) {
      let el = body.parentElement;
      while (el) {
        const style = getComputedStyle(el);
        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) { scrollport = el; break; }
        el = el.parentElement;
      }
    }
    if (scrollport) scrollport.scrollTop = Math.round((scrollport.scrollHeight - scrollport.clientHeight) / 2);
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const tr = toolbar.getBoundingClientRect();
      const sr = scrollport ? scrollport.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
      // Visible part of the scrollport after its own overflow clipping.
      const visible = {
        top: Math.max(sr.top, 0), bottom: Math.min(sr.bottom, innerHeight),
        left: Math.max(sr.left, 0), right: Math.min(sr.right, innerWidth),
      };
      const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const blocks = [...body.querySelectorAll('p, li, h1, h2, h3, div')].filter((el) => el.children.length === 0);
      const rects = blocks.map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0);
      // A text block really under the pill: its clipped-visible rect intersects both the scrollport
      // clip and the toolbar rect.
      const under = rects.filter((r) => {
        const clipped = { top: Math.max(r.top, visible.top), bottom: Math.min(r.bottom, visible.bottom),
          left: Math.max(r.left, visible.left), right: Math.min(r.right, visible.right) };
        return clipped.bottom > clipped.top && clipped.right > clipped.left && overlap(clipped, tr);
      }).length;
      const visibleBlocks = rects.filter((r) => r.bottom > visible.top && r.top < visible.bottom && r.right > visible.left && r.left < visible.right).length;
      resolve({
        toolbar: { top: Math.round(tr.top), bottom: Math.round(tr.bottom), left: Math.round(tr.left), right: Math.round(tr.right) },
        scrollport: { top: Math.round(sr.top), bottom: Math.round(sr.bottom) },
        hasToolbarBand: !!document.querySelector('[data-editor-toolbar-band]'),
        visibleTextBlocks: visibleBlocks, textBlocksUnderToolbar: under,
        position: getComputedStyle(toolbar).position,
        toolbarInsideScrollport: scrollport ? scrollport.contains(toolbar) : null,
      });
    })));
  });
  // Click Bold in-page and time to next two paints; toggle back.
  const latency = await page.evaluate(() => new Promise((resolve) => {
    const btn = document.querySelector('[role="toolbar"] button[aria-label="Bold"]');
    if (!btn) { resolve(-1); return; }
    const t0 = performance.now();
    btn.click();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - t0))));
  }));
  await page.waitForTimeout(120);
  const pressed = await page.evaluate(() => document.querySelector('[role="toolbar"] button[aria-label="Bold"]')?.getAttribute('aria-pressed'));
  await page.evaluate(() => document.querySelector('[role="toolbar"] button[aria-label="Bold"]')?.click());
  return { ...geometry, boldClickToPaintMs: latency, boldPressedAfterClick: pressed };
}

async function measurePersistence(page, noteId) {
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.click();
  await page.keyboard.press('Control+End');
  const marker = `PERSIST-${Date.now()}-MARKER`;
  await page.keyboard.type(` ${marker}`, { delay: 5 });
  const typedAt = Date.now();
  await page.waitForFunction(
    ({ id, marker }) => window.__NOTELIKEUS_NOTES_STORE__?.getState().notes.some((n) => n.id === id && n.content.includes(marker)),
    { id: noteId, marker }, { timeout: 15_000 },
  );
  const autosaveMs = Date.now() - typedAt;
  await page.waitForTimeout(400);
  await page.reload();
  await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20_000 });
  const openMs = await page.evaluate((id) => new Promise((resolve) => {
    const card = document.querySelector(`[data-note-open="${id}"]`);
    if (!card) { resolve(-1); return; }
    const t0 = performance.now();
    card.click();
    const check = () => {
      const body = document.querySelector('[aria-label="Note body"]');
      if (body && body.textContent?.includes('Line 01999')) requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
      else requestAnimationFrame(check);
    };
    check();
  }), noteId);
  const content = await page.getByRole('textbox', { name: 'Note body' }).first().textContent();
  await page.keyboard.press('Escape');
  return { autosaveAfterLastKeyMs: autosaveMs, markerPersistedAfterReload: content?.includes(marker) ?? false, reopenLongNoteMs: openMs };
}

const browser = await chromium.launch({ headless: true });
try {
  // A. Cold start at 0 / 10 / 100 / 1000 / 10000 notes.
  const cold = {};
  for (const total of [0, 10, 100, 1_000, 10_000]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await enterGuest(page);
    const seedMs = await seed(page, total);
    const runs = [];
    for (let i = 0; i < 3; i += 1) runs.push(await reloadToList(page, total));
    const rest = await page.evaluate(() => ({
      cards: document.querySelectorAll('[data-note-open]').length,
      heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1024 / 1024) : null,
    }));
    cold[total] = { seedMs, runs, medianMs: median(runs), cardsMounted: rest.cards, heapMb: rest.heapMb };
    note(`cold start ${total} notes: runs ${runs.join('/')} ms, median ${median(runs)} ms; cards ${rest.cards}, heap ${rest.heapMb} MB; seed write ${seedMs} ms`);
    await context.close();
  }
  result.metrics.coldStart = cold;

  // B. Editor, typing, toolbar, persistence at 1,000 notes with a 2,000-line note.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await enterGuest(page);
    await seed(page, 1_000, { longLines: 2_000 });
    const openShort = await openNoteByCard(page, 'perf-note-11');
    await page.keyboard.press('Escape');
    await page.locator('[aria-label="Note body"]').waitFor({ state: 'detached', timeout: 10_000 });
    const openLong = await openNoteByCard(page, 'perf-note-0');
    const longTyping = await measureTyping(page);
    note(`editor open: short ${openShort} ms, 2,000-line ${openLong} ms; typing long: input→paint p50 ${longTyping.median} / p95 ${longTyping.p95} ms, handler p50 ${longTyping.processingMedian} / p95 ${longTyping.processingP95} ms (${longTyping.keys} keys)`);
    const toolbar = await measureToolbar(page);
    note(`toolbar: ${JSON.stringify(toolbar)}`);
    const persistence = await measurePersistence(page, 'perf-note-0');
    note(`persistence: autosave after last key ${persistence.autosaveAfterLastKeyMs} ms; marker after reload ${persistence.markerPersistedAfterReload}; reopen long note ${persistence.reopenLongNoteMs} ms`);
    // Single-note write through the app's own putNotes hook.
    const singleWriteMs = await page.evaluate(async () => {
      const { putNotes } = window.__NOTELIKEUS_LOCAL_NOTES__;
      const t0 = performance.now();
      await putNotes('__guest__', [{ id: 'perf-extra', localId: 99999, title: 'extra', content: 'x', color: 0,
        timestamp: 1, isPinned: false, isArchived: false, isTrashed: false, position: 99999,
        reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [] }]);
      return Math.round((performance.now() - t0) * 10) / 10;
    });
    result.metrics.editor = { openShort, openLong, typingLong: longTyping, toolbar, persistence, singleWriteMs };
    await page.keyboard.press('Escape');
    await page.locator('[aria-label="Note body"]').waitFor({ state: 'detached', timeout: 10_000 });
    // Scroll and search on the 1,000-note list.
    const scroll = await measureScroll(page);
    result.metrics.scroll = result.metrics.scroll ?? {};
    result.metrics.scroll[1000] = { frames: scroll.frames.length, p50: r1(median(scroll.frames)), p95: r1(pct(scroll.frames, 0.95)),
      max: Math.round(Math.max(...scroll.frames)), framesOver50: scroll.frames.filter((f) => f > 50).length,
      scrollY: scroll.scrollY, cards: scroll.cards, domNodes: scroll.domNodes, heapMb: scroll.heapMb };
    note(`scroll 1,000: ${JSON.stringify(result.metrics.scroll[1000])}`);
    const search = await measureSearch(page);
    result.metrics.search = result.metrics.search ?? {};
    result.metrics.search[1000] = search;
    note(`search 1,000: 1-result median ${search.oneResultMedian} ms (${search.oneResultRuns.join('/')}), 0-result median ${search.zeroResultMedian} ms (${search.zeroResultRuns.join('/')}); keystroke p50 ${search.keystrokeP50} / p95 ${search.keystrokeP95} ms`);
    await context.close();
  }

  // C. Scroll and search at 10,000 notes.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await enterGuest(page);
    await seed(page, 10_000, { longLines: 2_000 });
    const scroll = await measureScroll(page);
    result.metrics.scroll = result.metrics.scroll ?? {};
    result.metrics.scroll[10000] = { frames: scroll.frames.length, p50: r1(median(scroll.frames)), p95: r1(pct(scroll.frames, 0.95)),
      max: Math.round(Math.max(...scroll.frames)), framesOver50: scroll.frames.filter((f) => f > 50).length,
      scrollY: scroll.scrollY, cards: scroll.cards, domNodes: scroll.domNodes, heapMb: scroll.heapMb };
    note(`scroll 10,000: ${JSON.stringify(result.metrics.scroll[10000])}`);
    const search = await measureSearch(page);
    result.metrics.search[10000] = search;
    note(`search 10,000: 1-result median ${search.oneResultMedian} ms (${search.oneResultRuns.join('/')}), 0-result median ${search.zeroResultMedian} ms (${search.zeroResultRuns.join('/')}); keystroke p50 ${search.keystrokeP50} / p95 ${search.keystrokeP95} ms`);
    await context.close();
  }
  result.ok = true;
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error(`[perf:${label}] ERROR`, error);
} finally {
  await browser.close();
  result.finishedAt = new Date().toISOString();
  writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log(`[perf:${label}] wrote ${outFile}; ok=${result.ok}`);
}
process.exit(result.ok ? 0 : 1);

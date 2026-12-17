# 2026-12-17 verification and reliability pass: read this first
See STATE.md, section "2026-12-17 verification and reliability pass", for evidence, numbers and limits. Files: `.audit/verification-2026-12-17/`. Code: one local commit 3c86726a (test only) on `test/board-threshold-scroll`; nothing pushed.

## Findings
| Item | Result |
|---|---|
| Production 35d616d0, Chromium + Firefox guest | all checks pass; Firefox offline proven with a dead proxy (the offline pref did not apply) |
| Pixel web, real touch/keys | Arabic, Enter, English works with no extra tap; keyboard resize, long checklist, Add button, Filters sheet all as designed |
| Pixel native app 2.10.0 | signed in to a real account: not written to; photo share, reminder, Arabic typing untested |
| 1500/1501 scroll | not reproduced (reader within 1 px; at 3 columns 1-2 neighbours regroup); guard test added, no source change |
| PERF-04, 07 | re-measured on the JVM, same as the doc; still open |
| PERF-06, 08 | not re-measured (needs benchmark build and bundles); open |
| de2wz2 branch origin | same account and identity, pushed once 90 s before this session; tool not provable |

## Source references
`web/src/components/notes/NoteStaggeredGrid.tsx`: WINDOWED_BOARD_THRESHOLD 148, readScrollAnchor 157-168, windowBoard 217, anchor restore 292-300, sectioned render 537-550. `web/src/screens/MainScreen.tsx`: Add-button scroll logic 300-319, `data-aside` on the button 700-701. `docs/audits/PERFORMANCE.md` rows 25-29.

## Limits
Pixel web run: one device, Vanadium 159 only (not Firefox for Android); Arabic entered through the DevTools text-insert path, Enter as a real key event, so the on-screen keyboard's own composition was not exercised. The geometry guard runs in desktop Chromium only. 1500/1501 not measured in Firefox or WebKit.

---

# PR 611 MERGED as 35d616d0; deploy awaiting owner approval
https://github.com/shareef01/notelikeus/pull/611 merged 2026-12-16 (35d616d0), deployed; see STATE.md for the 2026-12-17 pass. Risks: visual-refinements geometry tests are desktop Chromium only; no physical device; V-02 and the 1,500-item scroll jump stay open.

# Decision 2026-12-16: packing dropped
`ux/visual-audit` is now 7c994949. Gates rerun and green (see STATE.md). The sections below are the history behind the decision.

# V-02 resize performance (2026-12-16): read this first
Two local branches, nothing pushed:
- `ux/visual-audit` 3d3df509: packing kept (b3708079 + one test).
- `ux/visual-audit-no-packing` 7c994949: **recommended**. Same plus one commit reverting packing (bd169036 and 10bb86fb in NoteStaggeredGrid.tsx; card-height, grid-order, grid-scroll-stability back to main's assertions; packing tests removed).

## Root cause
Packed cells drop `content-visibility` (main: `CARD_CONTENT_VISIBILITY_STYLE` on each card wrapper; branch: `PACKED_CELL_STYLE` instead, `NoteStaggeredGrid.tsx` ~line 91 and the card wrapper in `renderItem`). Any width change then styles, lays out and pre-paints every loaded card, and again after the ResizeObserver writes new spans. Traced at 1,000 notes, column-changing resize: max layout objects 30,175 (main 2,305); layout 165ms, style recalc 136ms, pre-paint 112ms, paint 24ms (main 106/24/38/63). ResizeObserver callbacks 6-21ms, about 4 React commits: not the bottleneck. Forced layouts are the same layout done early inside the anchor restore, not extra work.

## Optimisations tried
| Attempt | Result |
|---|---|
| content-visibility on packed cells (CSS experiment) | speed restored (297 -> 67ms) but scrolling up after a resize shifted cards in 46/60 frames, 56 column swaps, up to 52px; main and packed: 0 |
| contain: layout style paint | no change (310ms) |
Not tried: idle re-measure after resize (only defers the same work and shifts visible cards), column assignment in JS (ruled out earlier).

## Time to next paint, ms, median [min-max] of 5 (same session, identical fixtures, production e2e builds, Chromium)
| notes | scenario | main | packed | no packing |
|---|---|---|---|---|
| 100 | same columns | 11 [11-12] | 21 [20-22] | 11 [11-12] |
| 100 | column change | 25 [24-27] | 38 [36-46] | 26 [25-28] |
| 100 | zoom 125% | 24 [24-26] | 37 [36-44] | 24 [24-28] |
| 100 | orientation | 17 [17-18] | 41 [36-54] | 16 [16-17] |
| 100 | sidebar collapse | 6 [6-7] | 12 [11-12] | 6 [6-7] |
| 100 | continuous, per step | 22 [20-24] | 38 [36-38] | 20 [19-21] |
| 200 | same columns | 11 [11-12] | 32 [30-38] | 11 [11-12] |
| 200 | column change | 27 [26-30] | 69 [69-73] | 28 [26-30] |
| 200 | zoom 125% | 27 [26-29] | 68 [68-69] | 27 [27-29] |
| 200 | orientation | 19 [19-21] | 64 [63-66] | 19 [18-21] |
| 200 | sidebar collapse | 6 [6-7] | 12 [12-13] | 6 [6-9] |
| 200 | continuous, per step | 22 [20-22] | 50 [49-53] | 24 [21-26] |
| 300 | same columns | 13 [12-16] | 34 [31-38] | 13 [12-14] |
| 300 | column change | 38 [32-69] | 88 [87-95] | 32 [30-34] |
| 300 | zoom 125% | 37 [32-44] | 93 [88-96] | 31 [31-35] |
| 300 | orientation | 22 [21-23] | 88 [86-88] | 21 [21-22] |
| 300 | sidebar collapse | 7 [7-10] | 9 [8-9] | 7 [6-7] |
| 300 | continuous, per step | 24 [22-27] | 62 [61-63] | 25 [22-27] |
| 500 | same columns | 13 [12-14] | 55 [53-58] | 14 [14-17] |
| 500 | column change | 38 [37-42] | 142 [139-152] | 39 [38-41] |
| 500 | zoom 125% | 37 [36-37] | 142 [140-143] | 39 [38-40] |
| 500 | orientation | 26 [26-28] | 140 [139-146] | 27 [25-27] |
| 500 | sidebar collapse | 8 [7-9] | 11 [11-11] | 8 [7-11] |
| 500 | continuous, per step | 29 [29-31] | 86 [85-88] | 32 [30-45] |
| 1000 | same columns | 22 [20-23] | 90 [89-96] | 18 [17-20] |
| 1000 | column change | 61 [56-61] | 287 [275-295] | 57 [55-61] |
| 1000 | zoom 125% | 56 [56-63] | 271 [270-280] | 59 [56-64] |
| 1000 | orientation | 37 [36-38] | 267 [263-270] | 37 [36-37] |
| 1000 | sidebar collapse | 12 [9-26] | 15 [13-17] | 10 [9-11] |
| 1000 | continuous, per step | 40 [37-46] | 137 [131-140] | 38 [36-39] |
| 1500 | same columns | 24 [23-25] | 128 [127-130] | 23 [23-25] |
| 1500 | column change | 78 [74-81] | 408 [390-419] | 76 [72-80] |
| 1500 | zoom 125% | 72 [71-73] | 397 [392-412] | 76 [75-77] |
| 1500 | orientation | 51 [49-54] | 397 [387-399] | 49 [49-50] |
| 1500 | sidebar collapse | 12 [12-15] | 21 [12-24] | 11 [11-13] |
| 1500 | continuous, per step | 46 [45-54] | 187 [186-188] | 45 [45-48] |
| 1501 | same columns | 13 [13-14] | 14 [13-15] | 13 [13-14] |
| 1501 | column change | 31 [31-32] | 31 [31-33] | 31 [30-32] |
| 1501 | zoom 125% | 32 [31-32] | 32 [31-32] | 31 [31-33] |
| 1501 | orientation | 31 [31-34] | 31 [31-34] | 32 [31-33] |
| 1501 | sidebar collapse | 6 [6-7] | 6 [5-7] | 6 [5-7] |
| 1501 | continuous, per step | 30 [29-30] | 31 [30-45] | 30 [29-47] |

### Final stable layout, ms (median)
| notes | scenario | main | packed | no packing |
|---|---|---|---|---|
| 100 | column change | 308 | 316 | 310 |
| 100 | zoom 125% | 313 | 315 | 313 |
| 100 | orientation | 310 | 314 | 311 |
| 100 | sidebar collapse | 317 | 323 | 318 |
| 500 | column change | 318 | 355 | 320 |
| 500 | zoom 125% | 320 | 349 | 321 |
| 500 | orientation | 321 | 364 | 320 |
| 500 | sidebar collapse | 319 | 374 | 316 |
| 1000 | column change | 317 | 479 | 318 |
| 1000 | zoom 125% | 312 | 433 | 312 |
| 1000 | orientation | 317 | 413 | 316 |
| 1000 | sidebar collapse | 336 | 460 | 331 |
| 1500 | column change | 326 | 580 | 327 |
| 1500 | zoom 125% | 321 | 511 | 324 |
| 1500 | orientation | 335 | 505 | 319 |
| 1500 | sidebar collapse | 339 | 555 | 344 |

Stable includes the app's own ~300ms transitions. Zoom and orientation are emulated viewports. Timing overhead: one protocol round trip in every number (equal across builds). The real revert build (7c994949), re-run separately on a busier machine: 1,000 column change 79ms, 1,500 115ms [93-184]. Cold start and scroll-to-end, main vs revert: 1,000 246/216 and 1069/1222ms; 1,500 309/287 and 2335/2308; 10,000 857/867 and 7380/7699 (overlapping ranges).

## Thresholds (if packing is kept with a limit)
Column change / same-column, packed vs main: 100 notes 1.5x/1.9x; 200 2.6x/2.9x; 300 2.3x/2.6x (88ms/34ms); 500 3.7x/4.2x (142ms); 1,000 4.7x/4.1x (287ms). "About 2x" holds only near 100; "under 100ms" up to 300. A limit keeps two layout paths and adds a layout switch when the count crosses it. 1501 is main in all builds (windowed).

## Density given up by the recommendation
Total board height, 22-note fixture, packed vs no packing (= main): 390 4700/4908 (4%); 768 2978/3197 (7%); 1024 2734/3024 (10%); 1366 2098/2166 (3%); 1920 1722/1966 (12%). 1,000 uniform notes: about 8.6%. Without packing, short cards stretch to the tallest card in their row again (the original V-02 finding stays open).

## Validation
7c994949: tsc clean, oxlint exit 0, vitest 218 files / 1720, production build OK, Playwright chromium 222 passed / 4 skipped, mobile-chrome 198 / 28 skipped, retries off.
3d3df509: differs from b3708079 (chromium 221, mobile-chrome 198, vitest 1720) only by the Archive/Trash test, run separately (4 passed, chromium).

## Archive/Trash colour filtering
Verified at 390 and 1366 in both views: a colour that matches nothing shows "Filters, 1 on", the pressed colour swatch, "Clear all filters", and a "Clear filters" button in the empty state, which restores the notes.

## Outstanding
1. Decision: take the revert (recommended), keep packing with a limit, or keep it as is.
2. Pre-existing 1501 -> 1500 scroll jump: main loses the reading position crossing 1,500 items in both directions. Separate issue; identical to main on the revert branch.
3. Firefox, WebKit, Edge, a physical Android device: not tested.

---

# Review packet: ux/visual-audit at b3708079 (2026-12-16)
Base 526ddafa (production). 18 local commits from f07ea45a to b3708079. Nothing pushed, no PR, no version bump, no native changes. Earlier packets: .audit/archive/.

## Behaviour to review
Board packing (V-02), phone filter line without colour dots (V-03), Add button steps aside (V-13), editor layout menu (V-08), checklist preview order (V-16), reminder dialog copy. V-06 deferred; Pinned/Others separate; windowed fallback kept.

## Regression pass results
Packing stress (temporary Chromium spec, 1366px unless noted): 1499/1500/1501/1500 notes, search across the threshold, create, delete, pin, unpin, reorder, 7 viewports incl. 200%-zoom equivalent and landscape, list/compact/grid, 200% root font, font change, grown card, delayed image, incoming updates above the reader, Tab order. No overlap, duplicate, missing or unreachable card, DOM = list = visual order, anchor held on updates. No packing code changed.
Fixed (b3708079, each red/green): slow upward scroll never restored the Add button; keyboard-focused Add button faded on scroll; layout menu reappeared after phone width and back.
Caret on Enter: not an editor defect as far as reproducible. Plain Playwright-library runs: 0 wrong of 410 across main and branch, Pixel 5 / desktop, Android and desktop user agents, Arabic and Latin, saved text matching after reload (reload checked on 3 runs per variant of the first 210). Test runner on unchanged main: 8/10 fail with tracing on, 0/10 off; DOM snapshots alone 5/8 fail, screenshots alone 0/8, desktop UA with tracing 0/8. Mechanism inside the snapshotter not established; no physical Android device tried. d16e61b3 removes the tap workaround and disables snapshots for rtl-text only (24/24 mobile-chrome).

## Test changes against 526ddafa
| Spec | Removed assertion | Replacement |
|---|---|---|
| card-height | last card starts below the tall card; short height equals tall | a later note packs beside the tall card; every one-liner <120px; tall > short+30 (2ecf18e3) |
| grid-order | every row holds consecutive notes left to right, below the previous row | first row left to right; no note starts above its predecessor; equal tops read left to right |
| grid-scroll-stability | scrollY within 5px after edit and after tick | the reader's card top within 5px (as the pin step already did); mounted-count checks unchanged |
| filter-row | 9 colour swatches on a phone; colour row overflows | phone has no colour group and the label line overflows; 9 swatches asserted at >=640px |
| filter-chips-scope | on a phone: Blue offered in Notes | phone asserts no colour row; wide unchanged. Its later "no Blue in Archive" check is vacuous on a phone |
| layout specs (6) | radiogroup clicks | chooseEditorLayout helper; accessibility rewritten for the menu keyboard contract |
| rtl-text | none | added card-edge gap (f07ea45a); trace snapshots off |

## Validation at b3708079
tsc clean; oxlint exit 0; vitest 218 files / 1720; production build OK; Playwright chromium 221 passed, 4 skipped; mobile-chrome 198 passed, 27 skipped; no failures, retries off. Firefox, WebKit, Edge not run: CI.

## Performance: 5 alternating runs each, identical synthetic notes, median [min-max], ms
Main = 526ddafa, branch = b3708079, Chromium 1366x900.
| notes | metric | main | branch |
|---|---|---|---|
| 1,000 | cold | 179 [171-182] | 191 [187-195] |
| 1,000 | scroll to end | 816 [778-841] | 850 [804-863] |
| 1,000 | resize, all loaded | 75 [73-78] | 418 [411-419] |
| 1,000 | long tasks total | 0 | 134 [132-135] |
| 1,500 | cold | 205 [195-210] | 218 [213-240] |
| 1,500 | scroll to end | 1419 | 1408 |
| 1,500 | resize, all loaded | 106 [103-109] | 519 [495-539] |
| 1,500 | long tasks total | 51 | 240 |
| 10,000 | cold / scroll / resize / long | 852 / 6401 / 49 / 169 | 856 / 6363 / 48 / 174 |
Document height: -8.6% at 1,000, -8.0% at 1,500, equal at 10,000.

## Remaining limitations
1. **Resize regression** on large packed boards after everything has loaded (table above). Cause (inferred, not profiled): packed cards have no content-visibility, so a column change lays out all of them, then spans and the anchor are reapplied. Untried options: lower the packing limit (e.g. 500), or content-visibility with re-measure on reveal (risks shifting cards).
2. Crossing 1,500 items while scrolled loses the reading position (1501 -> 1500 returns to near the top). Main also loses it in both directions; 1500 -> 1501 holds on the branch.
3. Phone colour filtering is only in the Filters sheet, which offers all colours (as before), so Archive/Trash can be filtered to empty.
4. Pinned keeps its own row; boards over 1,500 items and List are not packed.
5. Visual package screenshots were taken at 31da4773; later commits change behaviour and tests only.

## Packing implementation
`web/src/components/notes/NoteStaggeredGrid.tsx`: constants and hook 85-155, anchor 232-260, mode selection 301-305, anchor restore 381-390, hook call 559, `data-pack` cells 569/607/651.

```tsx
// web/src/components/notes/NoteStaggeredGrid.tsx:85,155
export const PACK_ROW_PX = 4;

export function packedGridStyle(cardMin: number): React.CSSProperties {
  return { ...boardGridStyle(cardMin), gridAutoRows: `${PACK_ROW_PX}px`, rowGap: 0 };
}

const PACKED_CELL_STYLE: React.CSSProperties = { alignSelf: 'start' };

const spanFor = (height: number) => Math.max(1, Math.ceil((height + BOARD_GAP_PX) / PACK_ROW_PX));

/**
 * Keeps every `[data-pack]` child of the grid spanning its own height. New children are measured in
 * one batch before paint (reads, then writes); a ResizeObserver follows later changes (an image
 * arriving, a resize, a note edited) without touching React state.
 */
function usePackedRows(
  gridRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  items: unknown,
  shown: number,
  onRepacked: () => void,
) {
  const repacked = useRef(onRepacked);
  repacked.current = onRepacked;
  const observer = useRef<ResizeObserver | null>(null);
  const seen = useRef(new WeakSet<Element>());
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!enabled || !grid) return undefined;
    seen.current = new WeakSet();
    observer.current = new ResizeObserver((entries) => {
      const heights = entries.map((entry) => entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
      entries.forEach((entry, i) => {
        (entry.target as HTMLElement).style.gridRowEnd = `span ${spanFor(heights[i]!)}`;
      });
      // Cards after a resized one moved: keep the reader's card where it was.
      repacked.current();
    });
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      for (const child of Array.from(grid.children) as HTMLElement[]) child.style.removeProperty('grid-row-end');
    };
  }, [enabled, gridRef]);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const ro = observer.current;
    if (!enabled || !grid || !ro) return;
    const fresh = (Array.from(grid.children) as HTMLElement[]).filter(
      (child) => child.hasAttribute('data-pack') && !seen.current.has(child),
    );
    const heights = fresh.map((child) => child.offsetHeight);
    fresh.forEach((child, i) => {
      child.style.gridRowEnd = `span ${spanFor(heights[i]!)}`;
      seen.current.add(child);
      ro.observe(child);
    });
    if (fresh.length > 0) repacked.current();
  }, [enabled, gridRef, items, shown]);
}

const DENSITY: Record<ViewColumns, NoteCardDensity> = {
  1: 'list',
  2: 'grid',
  3: 'dense',
};

const REORDER_THRESHOLD_PX = 72;

interface NoteHandlers {
  open: () => void;
```

```tsx
// web/src/components/notes/NoteStaggeredGrid.tsx:232,260
function readScrollAnchor(grid: HTMLElement | null): ScrollAnchor | null {
  if (!grid || window.scrollY <= 0) return null;
  const cards = grid.querySelectorAll<HTMLElement>('[data-note-open]');
  const middle = window.innerHeight / 2;
  let low = 0;
  let high = cards.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cards[mid]!.getBoundingClientRect().top >= middle) high = mid;
    else low = mid + 1;
  }
  let card = cards[low] ?? cards[cards.length - 1];
  // Several columns can cross the middle; the earliest in reading order is the reader's card.
  for (let i = Math.max(0, low - 12); i < low; i += 1) {
    const box = cards[i]!.getBoundingClientRect();
    if (box.top <= middle && box.bottom >= middle) {
      card = cards[i];
      break;
    }
  }
  return card?.dataset.noteOpen ? { id: card.dataset.noteOpen, top: card.getBoundingClientRect().top } : null;
}
const WINDOWED_SECTION_SIZE = 80;
const WINDOWED_HANDLER_CACHE_LIMIT = WINDOWED_SECTION_SIZE * 6;

const CARD_CONTENT_VISIBILITY_STYLE: Record<ViewColumns, React.CSSProperties> = {
  1: { contentVisibility: 'auto', containIntrinsicSize: 'auto 110px' },
  2: { contentVisibility: 'auto', containIntrinsicSize: 'auto 180px' },
  3: { contentVisibility: 'auto', containIntrinsicSize: 'auto 140px' },
```

```tsx
// web/src/components/notes/NoteStaggeredGrid.tsx:299,306
  );
  // Each section starts a new row of the board. Use them on large collections only.
  const windowBoard = boardItems.length > WINDOWED_BOARD_THRESHOLD
    && typeof IntersectionObserver !== 'undefined';
  // Packing needs to measure cards. A windowed board (past 1,500 items) swaps whole sections for
  // placeholders and keeps the plain rows; List is one column and has nothing to pack.
  const packed = !isList && !windowBoard && typeof ResizeObserver !== 'undefined';

```

```tsx
// web/src/components/notes/NoteStaggeredGrid.tsx:381,390
  const restoreScrollAnchor = () => {
    const anchor = scrollAnchor.current;
    const card = anchor && gridRef.current?.querySelector<HTMLElement>(`[data-note-open="${CSS.escape(anchor.id)}"]`);
    if (anchor && card && window.scrollY > 0) {
      const moved = card.getBoundingClientRect().top - anchor.top;
      if (Math.abs(moved) >= 1) window.scrollBy(0, moved);
    }
    scrollAnchor.current = readScrollAnchor(gridRef.current);
  };
  useLayoutEffect(restoreScrollAnchor, [boardItems]);
```

```tsx
// web/src/components/notes/NoteStaggeredGrid.tsx:557,560
  const visibleItems =
    boardItems.length > INITIAL_RENDER_COUNT ? boardItems.slice(0, visibleCount) : boardItems;
  usePackedRows(gridRef, packed, boardItems, visibleItems.length, restoreScrollAnchor);

```

# V-02 resize performance (2026-12-16): read this first
Two local branches, nothing pushed:
- `ux/visual-audit` 3d3df509: packing kept (b3708079 + one test).
- `ux/visual-audit-no-packing` 7c994949: **recommended**. Same plus one commit reverting packing (bd169036 and 10bb86fb in NoteStaggeredGrid.tsx; card-height, grid-order, grid-scroll-stability back to main's assertions; packing tests removed).

V-02 status: packing fails the resize targets; revert recommended (branch ux/visual-audit-no-packing). Measurements: REVIEW_PACKET.md.

---

# Notelikeus visual audit (web, build 526ddafa = main after PR 610)
Method: production-mode e2e build, 22 synthetic notes (pinned, coloured, checklist, image, reminder, labels, Arabic, German, long title, untitled), real Chromium rendering.
Matrix: 360/390/768/1024/1366/1920 px x light/dark (66 PNGs in `.audit/visual/`, names `<screen>-<theme>-<width>.png`); contact sheet `.audit/visual/CONTACT_SHEET.png` (4340x1132: mobile + desktop, both themes).
Automated: axe color-contrast + target-size clean in all 12 width/theme boards; no horizontal overflow at any width; the FAB does not cover the last card at scroll end (17 px clear).
Limits: Chromium only; Android/Windows compared by source (shared radius 18 px, shared `contracts/design/{note,theme}-colors.json`), no pixel comparison. Reminder dialog was captured with notifications blocked (disabled state).

## Fixed in this branch (objective defect)
**V-01 P2 - Arabic card text flush left.** `NoteCard` forced `text-left`, so per-line direction (PR 610) ordered Arabic right-to-left but left it against the left edge, with the full stop on the wrong side. Now `text-start`; bidi spec measures the Arabic title against the card's right edge (red with `text-left`: gap 208 px; green: <48 px). Commit f07ea45a. See `board-light-1366.png`, `board-dark-1920.png`.

## Findings needing approval (nothing below is implemented)
| ID | Sev | Where | Problem | Recommendation | Class |
|---|---|---|---|---|---|
| V-02 | Med | Board grid >=768 (`board-light-1366`, `board-dark-1920`) | Cards stretch to the row height: a 3-line Arabic or checklist card is ~430 px tall with ~65% empty fill, which breaks the rhythm and makes colour blocks read as heavy. | Top-align cards to content (`align-items:start`) or CSS-columns masonry; keep manual order semantics. | Larger |
| V-03 | Med | Mobile board top (`board-light-390`) | Search, sort, Filters, colour dots and label chips stack to ~220 px before the first note (28% of an 800 px screen). | Remove the colour-dot row (duplicates the Filters sheet "Colors"); keep label chips only. | Larger |
| V-04 | Low | Colour filter row | First control is an unlabeled check-in-circle meaning "any colour"; meaning is not visible. | Add a visible "All" or tooltip; at 360 px the last dot is clipped by the scroller chevron. | Quick |
| V-05 | Low | Section labels "PINNED / OTHERS", sidebar group labels | 11 px uppercase grey is the smallest text in the app (passes AA, but the least readable). | Token `--text-label: 12px / 0.06em`, same colour. | Quick |
| V-06 | Low | Dark theme, yellow/red cards (`board-dark-1920`) | Yellow reads olive/muddy; red is brick; saturation uneven against the neutral surface. | Retune dark fills (about -10-15% chroma). Colours are a cross-platform contract, so change Android and Windows together and migrate nothing (indices stay). | Larger |
| V-07 | Low | Checklist (`editor-checklist-light-390` vs card preview) | Card preview uses round check marks; editor uses square black-filled boxes. | Pick one shape (round, as the card and the Android app). | Quick |
| V-08 | Low | Desktop header (`editor-text-dark-1366`) | Float / Dock / Full screen chips are always visible while writing. | Collapse to one icon menu; show only when a docked editor is available. | Larger |
| V-09 | Low | Image cards | Attachment glyph at bottom-left is ~12 px, low weight. | 16 px, or drop it where the image is already visible on the card. | Quick |
| V-10 | Low | 1920 header (`board-dark-1920`) | Search bar spans ~1380 px. | `max-width: 720px`, left aligned. | Quick |
| V-11 | Low | Empty state (`empty-light-1366`) | Three "new note" entry points at once: header "+", the "New note" button, and (mobile) the FAB. | Keep the empty-state button and the header action; this is minor. | Quick |
| V-12 | Info | Reminder dialog (`reminder-light-390`) | With notifications blocked, quick chips and Set are disabled, so the sheet is mostly greyed. Correct behaviour, but the warning box is the loudest element. | Tone the warning to neutral with a small icon. | Quick |

## What works (keep)
Restrained palette; flat coloured cards with one border/shadow weight; clear title/body/meta hierarchy (20/15/12 px); the editor is distraction-free (title, one floating toolbar pill, quiet "Saved on this device" footer); dark/light parity of surfaces; mobile drawer and Filters sheet are clear; Arabic and German content wrap and align correctly after V-01; touch targets and contrast pass automated checks.

## Proposed tokens (only where justified)
`--text-label: 12px` (V-05); `--search-max: 720px` (V-10); `--card-align: start` (V-02). No new colours; dark note-colour retune goes through `contracts/design/note-colors.json` (V-06).

## Quick wins vs decisions
Quick (no layout change, safe to ship together, ~1 PR, low risk, AA unaffected): V-04, V-05, V-07, V-09, V-10, V-12. Decisions (change layout or a cross-platform contract): V-02, V-03, V-06, V-08.
Compatibility: all web-only except V-06 (shared contract, needs Android and Rust parity tests). Accessibility: V-03/V-08 reduce tab stops; none lowers contrast.

# Refinement pass (branch ux/visual-audit, 13 local commits on top of 526ddafa, unpushed)
Before = build f07ea45a (`.audit/visual-before/`), after = HEAD (`.audit/visual-after/`), same synthetic fixture and script, 6 widths x 2 themes. Package: `Notelikeus-visual-review-2026-12-16-before-after/`. Card clock labels differ ("11:30 PM" vs "Yesterday") only because the runs were hours apart.

| ID | Status | Commit | Evidence |
|---|---|---|---|
| V-01 Arabic card alignment | kept | f07ea45a | bidi spec measures card edge (red/green) |
| V-04 all-colours control | done | 4614cf5e | keeps palette glyph; selection is the ring |
| V-05 section labels 12px, 0.06em | done | 4614cf5e | token `--text-section-label` |
| V-07 round checklist indicators | done | b5685bf1 | CSS mask on the native checkbox; forced-colors falls back |
| V-08 layout menu | done | fc8838ab | trigger + menuitemradio menu; Esc closes menu only (also in Float); 6 specs moved to a helper |
| V-09 status glyphs 16px | done | 9f156a9c | pin / reminder / attachment |
| V-10 search max 48rem, toggle right | done | da4523b7 | spec at 1920 |
| V-12/V-15 reminder dialog | done | 9285cf24 | one-line web caveat; platform notes in a collapsed disclosure under the controls; blocked warning first |
| V-03 phone filter line | done | 7bd82b4a | first card 182 -> 124px (no pinned), 222 -> 164px (pinned section) at 390 |
| V-13 Add button | done | 87a145bf | steps aside while reading down; returns on scroll up, near top, at end, on focus |
| V-14 sidebar footer | done (presentation only) | e81b3b83 | everything was reachable (nav scrolled under a 73px footer); <640px tall the whole panel now scrolls |
| V-16 checklist order | fixed | 19834a54 | editors (web, Android) list done items last; card previewed stored order, so unsorted data (import, sync) hid open items |
| V-02 board density | done, sectioned | bd169036, 10bb86fb | see below |
| V-06 dark note colours | deferred as instructed | - | shared contract |
| V-11 | kept | - | - |

## V-02 board density: method and numbers
Method: the same CSS grid; rows are 4px; each cell spans its own height (ResizeObserver + one pre-paint batch for new cells), so the grid's own placement drops each next card into the first free slot at or below the previous one. No CSS columns, no reordering: DOM order (tab, screen reader), pinned/others sections (full-width headings), manual and date order, List and Compact preferences, 18px radius, thumbnails untouched. Anchor: card across the viewport middle (earliest in reading order), restored after list changes and after re-measures.
Identical fixture, total board height: 768px 3145 -> 2926 (-7%); 1024px 2933 -> 2686 (-8%); 1366px 2141 -> 2074 (-3%); 1920px 1941 -> 1698 (-12.5%). 1,000 uniform-ish notes at 1366: 86,706 -> 76,569px (-11.7%). The Arabic two-line card: 436px -> ~159px beside the image card. The gain depends on how uneven heights are; the image card still sets its column, and the Pinned row stays mostly empty to its right by design (separation kept).
Performance (same machine, Chromium): cold 1k notes 191-222ms before vs 206-219ms after (existing spec: 153ms, baseline 152ms); 10k cold 869/864 vs 876/866ms (existing spec 636ms, baseline 667ms); scroll through 1,000 notes 1.27-1.33s before vs 1.14-1.17s after; long tasks 52-55ms vs 64-73ms (noise level); search 211-239ms vs 226-251ms. Windowed boards (>1,500 items) and List keep the plain rows, so 10k is unchanged by construction.
Limits: heights re-measure when images load or the window resizes (RO), so a late image can move cards below it, as before but now across columns; a card above gaining a line moves scrollY, not the card being read. Packing is skipped without ResizeObserver.
Alternatives for review (not implemented): (a) keep rows but top-align cards (no space reclaimed, rejected); (b) pack the Pinned section next to the first Others row (loses the strict separation); (c) JS column assignment with explicit columns (same result as now, more code, needed only if the monotone placement ever leaves holes - none measured on the fixture); (d) extend packing to windowed boards by estimating heights.

## Specs that encoded the old layout (changed on purpose)
card-height (rows no longer share the tallest height), grid-order (first row left to right; later notes never start above the one before), grid-scroll-stability (the reader's card must not move after an edit or tick above, as the pin step already asserted, instead of scrollY staying put), filter-row (phone line holds labels; colours on wide screens). The layout-chip specs now go through `chooseEditorLayout`.

## Found while validating (not visual, not fixed here)
Touch-emulated Chromium (mobile-chrome) leaves the DOM selection in the previous paragraph after Enter in ~3 of 4 local runs, on the unchanged main build too; CI mobile-chrome was green. The bidi spec taps the new line instead. Worth a look at the editor on Android Chrome if reports of text landing in the wrong paragraph appear.

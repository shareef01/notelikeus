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

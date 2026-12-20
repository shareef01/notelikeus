# Phase 2 design / UX review — D-03 and P3 follow-ups

Web commit `15f7bf55` closes D-03 and the actionable web P3 items from the Phase 1 UX review. The
Phase 1 report ([`../2026-12-20/UX_REVIEW.md`](../2026-12-20/UX_REVIEW.md)) remains the historical
baseline.

## D-03: toolbar no longer covers body text

### Change

The formatting pill was `sticky top-0` inside the writing scrollport. It was opaque but reserved no
space, so whichever line scrolled beneath it was painted over. In `EditorScreen.tsx` the toolbar
now sits in its own non-scrolling, full-width opaque band (`[data-editor-toolbar-band]`) between
the header and `[data-editor-scrollport]`; `RichTextToolbar` is no longer sticky. Below `sm`,
separator margins and gaps tighten so all six controls fit one row at 320 px. In checklist mode the
band is absent; converting back restores it and focuses the body (WEB-03). Editor layouts (Float,
Dock, Full screen) keep the band above the scrollport.

### Measured before / after

Measurements are from `e2e/helpers/editorChrome.ts` against a real long note, using per-line text
rectangles (not screenshots alone), at scroll offsets 0–360 px and top/scrolled/end positions.

| Viewport | Before: lines intersecting toolbar (worst) | After: lines intersecting toolbar |
|---|---|---|
| 320×640 | 4 lines including whole lines (100%) | **0** |
| 390×844 | 2 lines (max 87.7%; worst whole line 100%) | **0** |
| 640×450 | 2 lines (71.8%) | **0** |
| 1280×720 | 2 lines (line-start 8.7% + whole line 100%) | **0** |
| 1440×900 | 2 lines (line-start 8.7% + whole line 100%) | **0** |

After the fix: band is outside the scrollport, 0 px gap, opaque; 0 covered lines at every
viewport/offset in light, dark, AMOLED and forced-colors; caret/end line clear of the bottom bar;
formatting, selection and undo preserved while scrolled; 0 horizontal overflow; 0 console errors.
The band is 67 px at 390 (50 px pill + padding + hairline); at 320 the pill is 280×50 on one row
(previously 280×94 on two rows), so writing space is not reduced at the narrowest viewport.

Evidence:

- Before: `evidence/web-d03/before-390x844-light-scrolled.png`,
  `before-1280x720-light-scrolled.png`, `before-measurements.json`.
- After: `evidence/web-d03/after-390x844-light-scrolled.png`,
  `after-1280x720-light-scrolled.png`, `after-390x844-light-top.png`,
  `after-320x640-light-top.png`, `after-measurements-light.json`.

At 390 the Phase 1 screenshot showed the pill covering a whole paragraph line; the after screenshot
shows that line fully below the band and the note scrolling cleanly at the band's lower edge.

### Tests

- `web/e2e/editor-toolbar-layout.spec.ts` (new, 7 tests): long-note geometry at 390/1280/1440,
  scroll sweep, 320/640 compact reachability, formatting/selection/focus/undo while scrolled,
  title→body and checklist conversion, Float/Dock/Full screen layouts.
- `chromium`: 7/7; `mobile-chrome`: 7/7.
- Adjacent existing specs run by web-editor stopped after 17/17 pass (editor-focus 6,
  editor-formatting 6, editor-layout-state 1, editor-workspace 4); QA ran the full matrix.

## P3 items

| ID | Change | Test / evidence |
|---|---|---|
| D-07 | 44 px effective touch targets added to editor header/format buttons, checklist remove, labels rename/delete (visual size unchanged: 40 px / 36 px, expanded hit area reaches into adjacent gap/padding without overlap). | `tap-target` classes; E2E focus/target checks; no overlap measured. |
| D-08 | Card previews collapse blank lines before clamping, so List/Compact no longer show a lone "…" line. Preview-only (`cardPreview.ts`), saved content untouched. | 6 unit tests in `cardPreview.test.ts`; `NoteCard.test.tsx`; E2E `ux-polish-p3.spec.ts`. |
| D-09 | "Compact — more columns" renamed to **"Compact — denser cards"**. Measured: at 1280 Grid and Compact both 3 columns; at 1440 expanded Grid is 3×373, Compact 4×276. "More columns" was not guaranteed. | `ViewModeToggle.tsx`; `ux-polish-p3.spec.ts`; `web-density.spec.ts` copy updated. |
| D-11 | On phones (`md:hidden`) a "Viewing Archive" / "Viewing Trash" status pill appears under the pinned search when the scope is not Notes; desktop sidebar still marks it. | `TopBar.tsx` + `TopBar.test.tsx` + E2E; screenshot `evidence/web-p3/after-d11-archive-390x844.png`. |
| D-14 | Empty note body no longer flex-stretches to the footer; `+ Add checklist` sits 124 px below body top at 390 and 1280. | `EditorScreen.tsx`; E2E `ux-polish-p3.spec.ts`; `after-d14-empty-390x844.png`. |
| D-08/D-09 desktop | List and Compact after screenshots. | `after-d08-list-390x844.png`, `after-d08-compact-390x844.png`, `after-d09-compact-1280x900.png`. |

`e2e/ux-polish-p3.spec.ts` (new, 5 tests): chromium 5/5, mobile-chrome 5/5.

## Intentionally not changed

- **D-06 / V-06 (owner decision):** web/Android paint the shell on `surface`; Windows paints a
  `background` canvas with `surface` cards; dark note colours remain as shipped. Changing this is a
  cross-platform visual identity decision and cannot be visually validated for Windows on this
  Linux host. **Recommendation: keep current defaults** (documented in DECISIONS/UX), and revisit
  only with a Windows runtime pass. The documented `canvas` token remains unused on web; this is a
  known inconsistency, not a functional defect.
- **D-12 (blocked on Windows runtime):** FAB can cover a card timestamp at 640×480. Source is
  unchanged since Phase 1 and could not be reproduced/captured on Windows here. Adding scroll padding
  blind is not justified; resolve on a Windows host with a measured 640×480 pass.
- **V-02:** equal-height row stretch remains; no regression found.
- **F5:** editor body/textarea focus is caret-only; all buttons show focus rings. Not scored as a
  WCAG failure; leave caret-first editing.
- **D-07 leftovers:** compact card label chips, card selection circle (24 px AA), segmented view
  radios (36 px) and bottom-bar 40 px buttons were left as-is because 44 px expansion would overlap
  neighbours or change the dense layout. All remain at least 24 px.

## Deleted-account reload (QA2-01)

Independent QA found a pre-existing bug during the signed-in account-deletion flow: after account A
was deleted on device 1, device 2's reload kept A's local notes and "signed in" state, showing the
raw `account_deleted: ...` server error until a visibility or online event triggered reconciliation.
This contradicted the deletion dialog's promise that other devices remove their copies on the next
sync.

`15f7bf55` handles `isAccountDeletedError` in the `useNotesSync` bootstrap hydration catch, calls
`endSessionOfDeletedAccount` (exported from `notesSyncService`), and returns before loading local
notes or setting a raw sync error. QA's two-device repro showed the reload path short-circuits
hydration when the owner was already hydrated; the NL003 comes from the realtime baseline instead.
`df6d8233` adds the same handling to the realtime `onError` and to `retryNotesLoad`'s cloud catch.
QA re-ran the real two-device repro on `df6d8233`: **23/23** checks pass, with device 2 signing out
and clearing A's notes on reload and no raw error. `useNotesSync.test.ts` covers the hydration
path (3/3); targeted `emptyRemoteSnapshot`/`retryNotesLoad` tests pass.

## Evidence limitations

- Measurements/screenshots are Chromium; Firefox/WebKit/Edge depend on QA matrix availability.
- Before evidence for D-11/D-14 was not captured; those are after-only fixes with E2E assertions.
- Phase 1 screenshots were not regenerated; only the Phase 2 findings have before/after pairs.

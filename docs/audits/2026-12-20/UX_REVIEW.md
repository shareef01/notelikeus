# UX and design review — 2026-12-20

> **Phase 2 update (2026-12-20):** Historical Phase 1 design review. D-03 and the actionable P3 web
> items were implemented in Phase 2 (`15f7bf55`); before/after measurements, remaining D-06/V-06/
> D-12/V-02/F5 decisions and the QA2-01 deleted-account fix are in
> [`../2026-12-20-phase2/UX_REVIEW.md`](../2026-12-20-phase2/UX_REVIEW.md).

**Runtime scope:** web (Chromium headless, guest mode, synthetic notes only) at 320×640, 375×812,
390×844, 430×932, 768×1024, 1024×768, 1280×720, 1440×900, 1920×1080 in light, dark and true black,
plus forced-colors emulation. Android and Windows were reviewed from current source and dated
rendered evidence; no device/Windows runtime was available. The design system and prior audits
(`docs/design/DESIGN_SYSTEM.md`, `docs/UI_UX_AUDIT_2026.md`, `docs/audits/2026-12-14/REPORT.md`,
`#610`–`#612`) were treated as the baseline, not replaced.

## 1. What was reviewed

| Area | States inspected |
|---|---|
| Entry / onboarding | Welcome gate (light/dark/320–1440), guest path, sign-in form, email code, test login (e2e), sign-in from Settings, guest-adoption dialog (source), error state |
| Library | Empty; 1, 10, 100, 1,000 and 10,000 notes; grid/list/compact; pinned/others; coloured and neutral cards; Arabic/German/long titles; checklists; images; selection mode; bulk bar; archive; trash; empty archive/trash |
| Search and filters | Search results, no results, fuzzy results, ignored operators, history, filters sheet (all sections, saved filters, naming), sort sheet, smart views (Reminders, Unfinished, Unlabelled), labels |
| Editor | New note, empty, title/body, Arabic/mixed RTL, long note, checklist (long/wrapped/Arabic), image, positioned images, toolbar, layout menu (Float/Dock/Full screen), reminder picker (allowed/blocked/unsupported), link dialog, options sheet, delete confirm, unpaired and paired conflict review, offline/outdated-DB/save-failure states |
| Settings | Account & Sync, Appearance (themes/accents/pure black), Layout, Data & Backup, About, privacy dialog, diagnostics, sign-out, delete account, danger zone |
| Global feedback | Toasts (undo/error/export), sync banners, offline banner, CloudWipe notice, install prompt, focus rings, reduced motion, forced colors |

329 logged states were captured; **zero horizontal overflow and zero console errors** were found.
The 373 screenshots and probes are in the design working set; curated evidence is in
[`evidence/`](evidence/), and prior baselines are in the 2026-12-14 and earlier audit folders.

## 2. Baseline visual read

- The guest-first welcome gate, neutral card system, 18 px note cards, dense-but-calm library,
  neutral editor writing surface with note-colour accent, and the two-column Settings at desktop
  all hold up. Recent #610–#612 refinements (per-line RTL, checklist wrapping, theme swatch checks,
  neutral sort chip, quieter sign-out/danger zone) were verified, not redone.
- Android and Windows share the same palette/type contracts; Windows uses the documented canvas
  (`background`) + white cards, while web/Android paint the shell on `surface` (D-06 — owner
  decision, not changed).
- The audit UI matrix passed on the baseline: reflow, dialog focus, palette contrast, touch targets
  and typography.

## 3. Findings fixed in this pass (with before/after evidence)

| ID | Sev | Finding | Before | After / verification |
|---|---|---|---|---|
| WEB-01 | P1 | Enter in title → body focus | Typing immediately could land in title (`Title 1B`/`ody text`, 3/5 runs) | Synchronous `view.focus()`; 5/5 clean; `editor-focus.spec.ts` |
| WEB-02 | P2 | `[] ` checklist shortcut | Empty note created literal `[]` item; written notes converted lossily | Matches Android: only blank note converts, trigger cleared, written notes stay text; Playwright |
| WEB-03 | P2 | Checklist/text mode focus | `+ Add checklist`, toolbar, `[] ` left focus on `<body>`; Convert-to-text lost caret | First item/body focused in the commit; content sync in layout effect; 18/18 across Chromium/mobile/Firefox |
| WEB-04 | P2 | Nested confirm focus | Options → Delete → Escape → Escape left focus on `<body>` | `closeOnEscape` ref; after: More options focused; unit + `dialog-a11y` |
| WEB-05 | P2 | Labels accessible name | Visible count omitted (WCAG 2.5.3; axe serious) | Name includes label + count; axe clean; row stays 492×56 |
| WEB-06 | P2 | Diagnostics keyboard scroll | Scrollable report unreachable by Tab (WCAG 2.1.1; axe serious) | Focusable labelled region with ring; axe + keyboard test |
| WEB-07 | P3 | Duplicate auth rows | "Sign in" and "Create account" opened the same one-flow screen | One "Sign in or create an account" row |
| WEB-08 | P2 | `__bold__` parity | Preview `_bold_`; editor mangled `__bold__` and following italic; save rewrote markers | Preview `bold`; editor bold/italic; save normalizes to `**bold**`; evidence `underscore-bold-*` |
| WEB-09 | P2 | Phone toast width | 195×158 export toast at 390 (half-screen column) | Message-width toast clamped to gutters; measured **275×50** for "Note moved to trash"; e2e >240 px and in-viewport |
| WEB-10 | P2 | Filters primary action | Show button at y=962 of a 640 px viewport; header/action scrolled away | Sticky opaque footer; Show at **y=576 of 640** at 320×640; e2e `toBeInViewport` |
| WEB-11 | P2 | New note under narrowing | New note vanished under search/smart view/filter with no feedback | Narrowing cleared when composing; new note visible on return; e2e |
| WEB-12 | P2 | Blocking DB error controls | New note/FAB/filter row stayed active; composer could not save | New note/FAB/filter row hidden and `N`/New note declined while blocking error; search field remains, but no composer opens; 0 create buttons measured at 390; extended spec |
| WEB-13 | P2/P3 | Forced-colors selected states | Selected filters/view/settings and swatches collapsed to near-identical white/black | Highlight/HighlightText selected; swatches keep hue with system edge; Chromium forced-colors e2e |
| WEB-14 | P3 | Unpaired conflict copy | "Keep both"/"Kept both versions" though only one version exists | "Keep this copy"/"Kept this copy." |
| WIN-01/02 | P3 | RTL alignment on Windows | Note text always flush left; live checklist row would stay left while typing Arabic | First-strong alignment for cards/editor/preview/review; live checklist callback; direction assertions for cards/editor, pixel checks for reading/checklist/review, rendered frames in `evidence/windows/` |
| WIN-03 | P3 | Black theme copy | "AMOLED black" on Windows vs "Pure black" elsewhere | Aligned copy; UI test |
| D-01…05 | P2 | Design findings | See §5 | D-01, D-02, D-04, D-05 fixed; D-03 deferred (see below) |

### Before/after assets

- `evidence/web/underscore-bold-editor-before.png` vs `underscore-bold-editor-after.png`; card:
  `underscore-bold-card-after.png`; text logs in `VERIFICATION_REPORT.md`.
- `evidence/web/labels-after.png`, `settings-guest-after.png`, `diagnostics-after.png` (post-fix
  axe/keyboard checks).
- `evidence/design/toast-trash-before-390x844.png` vs `toast-trash-after-390x844.png`
  (275×50); `toast-export-before-390x844.png`; `filters-before-320x640.png` vs
  `filters-after-320x640.png` (Show visible); `filters-before-390x844-scrolled.png`;
  `blocking-error-before-390x844.png` vs `blocking-error-after-390x844.png` (no create/FAB/filter
  controls); `forced-colors-notes-before/after.png`, `forced-colors-filters-before/after.png`
  (selected view/filter uses Highlight; colour swatches keep hue).
- `evidence/windows/rtl-cards.png`, `rtl-editor-title-body.png`, `rtl-checklist-arabic.png`,
  `rtl-checklist-digits.png`, `rtl-reading.png`, `rtl-review.png`.
- Baseline web captures: `evidence/web/baseline-*.png` (1440×900 light/dark, 390×844,
  editor/settings/gate). Before/after for D-01/D-02/D-04/D-05 is verified by the new Playwright
  assertions and the "before" images; the screenshots of the fixed states were not all re-captured.

## 4. Accessibility findings

**Automated:** 42 axe scans (light/dark/AMOLED, 1280×900 and 390×844, plus forced colors) found only
F2 (diagnostics) and F3 (labels), both fixed. The audit UI matrix (184 tests) and 12 isolated
surface tests passed on the baseline; targeted accessibility/dialog tests passed post-fix,
including the new forced-colors test.

**Manual/scripted keyboard and focus:** mandatory gate opens focused on "Continue without an
account", traps Tab/Shift+Tab and refuses Escape; guest reachable in 4 Tabs + Enter; hidden drawer
is `inert` at 390/640; editor/options/filters/sort/labels/settings/mobile drawer traps held over
8–20 Tabs; focus restored after each except WEB-04 (fixed); reduced-motion transitions removed;
reflow and 200% text have no horizontal overflow; touch targets are ≥24 px AA (44 px hit areas
covered by the audit suite), with the P3 28–40 px visual targets noted in D-07.

**Not verified:** real screen-reader speech (Narrator/NVDA/TalkBack/VoiceOver), real touch
hardware, OS-level zoom/text scaling, real Windows high-contrast themes, Firefox/WebKit/Edge.

## 5. Design decisions and deferred polish

- **Implemented:** D-01 phone toast width, D-02 sticky Filters actions, D-04 clear narrowing when
  composing, D-05 hide create/filter controls on blocking error, D-10 unpaired conflict copy,
  D-13 "Pure black" copy. D-07 (touch targets) not widened in this pass; all are ≥24 px AA.
- **D-03 (open, P2):** the sticky editor formatting pill covers body text while scrolling — a whole
  line at 390, the start of a line at 1280. The right fix is layout (move the toolbar outside the
  scrollport or give it an opaque full-width band), not a rushed CSS tweak; evidence:
  `evidence/design/editor-long-before-390x844-scrolled.png`.
- **D-06 (owner decision):** web/Android shell paints `surface`; Windows paints `background` canvas
  + surface cards. Adopting the canvas changes the visual identity across two clients; decide
  together with V-06 dark note colours.
- **D-07:** 28–40 px controls (editor header/format, checklist remove, labels rename/delete,
  compact chips) meet AA 24 px and the existing 44 px hit-area tests, but not 44 px visual size.
- **D-08:** a lone "…" line appears in List/Compact previews with a blank line before truncated
  text; collapse blank lines in card previews.
- **D-09:** "Compact — more columns" overpromises at ≤1280 (same column count as Grid); rename or
  lower min width.
- **D-11/D-14:** phone scope unlabelled in chrome; empty-note "+ Add checklist" far from the
  writing prompt.
- **D-12 (Windows):** FAB can cover the card timestamp at 640×480; unchanged source, not
  re-captured at HEAD.
- **V-02 (deferred earlier):** equal-height row stretch remains; V-06 dark note palette deferred.
- **F5:** editor body/textarea focus is caret-only; all buttons have rings. Not scored as a WCAG
  failure; record as a design decision rather than changing caret-first editing.

## 6. Cross-platform consistency

- **Editor model:** common subset `**bold**`, `__bold__`, `_italic_`, `[label](url)`, `• ` bullets;
  Android supports bare-URL auto-links while web/Windows do not; Markdown beyond that stays literal.
  `__bold__` now agrees everywhere. Direction: web per line, Android per paragraph, Windows per
  field/block (Slint limitation documented in `DESIGN_SYSTEM.md §3.1`).
- **Status vocabulary:** "Saved on this device" vs "Synced" vs "Waiting to sync" remains truthful;
  reminders explain best-effort delivery on web, tray-only on Windows, approximate on Android.
- **Windows** remains a desktop-first layout with keyboard shortcuts; this pass did not add bulk
  selection or clipboard actions to it (feature matrix notes the gap).
- **Android** remains phone-first; guest adoption is the outstanding parity/trust gap (G-1).

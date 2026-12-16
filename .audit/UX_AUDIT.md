# UX audit, web, post-2.10.1 (2026-12-15)
Method: local e2e build (`vite build --mode e2e`), Playwright Chromium, guest mode, synthetic notes (long English, 50-char German compounds, Arabic, mixed, checklist with long/Arabic items, long URL, 40 fillers), light and dark, widths 360/390/768/1024/1366/1920, axe-core per page. Screenshots in `.audit/ux/`.
Existing coverage not repeated: reflow, touch targets, contrast, typography, dialog a11y, 198 e2e tests.

| ID | Sev | Finding | Repro | Status |
|---|---|---|---|---|
| UX-01 | P2 | Long checklist items clipped to one line (single-line input), unreadable on phones. Rust app already wraps; Android BasicTextField wraps. | 360px, checklist, item of ~130 chars: `editor-checklist-dark-360.png` vs `after-editor-checklist-light-360.png` | Fixed 15c4d679; e2e `checklist-long-item.spec.ts` red without fix (height 26 vs >60), green with |
| UX-02 | P3 | Arabic notes laid out LTR: flush left, ragged, punctuation misplaced (cards, title, checklist, body). App UI is English-only; note content is user text. | Arabic title+body: `editor-arabic-light-360.png` vs `after-editor-arabic-light-360.png` | Fixed 5cad82a9 (dir=auto, unicode-bidi: plaintext); e2e `rtl-text.spec.ts` red without fix, green with |
| UX-03 | P3 | axe: `page-has-heading-one` (all widths) and `region` (<=390px), moderate | axe run | Open, low value; no h1 in the list view |
| UX-04 | info | Outdated-database load banner offered Retry only | fixed earlier, PR #609 | Merged |
Checked, no defect: no horizontal overflow at any width/theme; German 50-char compounds wrap inside cards and editor; long URL wraps; closed mobile drawer not focusable (Tab leaves page after 6 stops); focus returns to the card after Escape and to the account button after the settings dialog; Ctrl+K focuses search; search 3-43 ms at 5,000 notes; no console errors.
Not verifiable here: on-screen keyboard obstruction (headless), screen-reader speech, real touch hardware, Slint RTL shaping (Linux host, no native build), Android RTL (Compose defaults to content-based direction; unchecked on device).
Cross-platform: checklist wrapping now consistent web/Android/Rust. Arabic alignment: web fixed; Android and Rust not verified.
Suggested next release: 2.10.2 (patch). Two P2/P3 fixes, no schema or feature change.

## Update: PR 610 (ux/audit, b4eaa670)
UX-01 wrap + hardened (two-pass fit, tests for grow/shrink, Enter, Shift+Enter, paste, caret, Backspace, 300 items ~25 ms). UX-02 extended: card previews use unicode-bidi: plaintext per line (evidence `after-card-bidi-390.png`: Arabic line RTL, English/German lines LTR in the same card); tests for mixed blocks through reload, search highlight, Arabic checklist, interface dir stays ltr. UX-03 fixed (h1, labelled filter region, plain-container editor/drawer headers); axe clean in 16 states (360/390/768/1366 x light/dark x list/editor). Focus restoration rechecked.
Limits: no drag-reorder exists; Android/Slint RTL unverified; keyboard obstruction and screen-reader speech not testable headless.

## Final (PR 610 @de6838fa, CI green 37 pass / 15 skipped / 1 neutral, CLEAN)
Extra findings fixed in the PR: UX-04 P2 stale editor history entry after reload -> Back reopens a blank new note (f5316403; reproduced locally in Chromium, unit test red/green); UX-05 P3 iOS install hint outside a landmark (a76489b3 area; WebKit-only). Test-harness lessons (not app bugs): WebKit needs key events for the rich editor, Firefox drops letters when Arabic is typed key by key; specs now choose per engine. WebKit cannot run on this host (missing system libs, needs sudo), so CI was the only WebKit validator.

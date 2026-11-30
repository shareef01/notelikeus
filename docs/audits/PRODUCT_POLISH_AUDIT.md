# Notelikeus product polish audit — 2026-11-30

Branch `main` at `24d8f7a7` (uncommitted `desktop-rust/Cargo.lock` change present beforehand, left
untouched). Scope of this pass: **the note editor on all three primary clients** — Windows (Rust +
Slint, `desktop-rust/crates/nlk-native`), Android (Compose, `composeApp` + `androidApp`) and the web
PWA (React + TipTap, `web/`). The legacy Kotlin desktop target and `nlk-tauri` were not redesigned;
the shared Compose change still compiles for desktop.

Five earlier passes (`docs/audits/2026-11-05` … `2026-11-23`, `docs/UI_UX_AUDIT_2026.md`) already
covered card typography, semantic type roles, contrast, high-contrast themes, reflow, touch targets
and the library grid. This document records what was found and fixed **in this pass**, and is
explicit about what it did not cover (§7).

Severity: **P0** security, data loss or critical failure · **P1** major functional failure or serious
usability problem · **P2** visual inconsistency, responsive or performance problem · **P3** polish.

---

## 1. Issue register

| ID | Sev | Platform | Component | Finding and root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| PP-01 | **P1** | Android | `composeApp/.../ui/editor/EditorScreen.kt` (Scaffold) | **The keyboard covered the caret, the save status and the More button.** `MainActivity` calls `enableEdgeToEdge()` (targetSdk 37), so `adjustResize` no longer shrinks the window; the editor applied only `statusBarsPadding()` + `navigationBarsPadding()`, and nothing in the app consumed IME insets. | Emulator API 36, 411dp: open a note, type ~15 lines with the soft keyboard up. Lines 13+ and the caret are behind the keyboard; the bottom bar is hidden while typing. | `.imePadding()` after the system-bar padding (insets padding consumes what it applies, so only the part of the keyboard above the nav bar is added). | Emulator before/after: `2026-11-30/android/before-keyboard-covers-caret.png` → `after-keyboard-caret-visible.png` (caret, status, tools and More above the keyboard while typing at the end) | **Fixed, emulator-verified** |
| PP-02 | P2 | Android | `EditorScreen.kt`, `components/EditorBottomBar.kt` | Formatting toolbar sat inside the scrolling text, so at the end of a long note it was off screen; an extra `Spacer(80.dp)` "for the bottom bars" doubled the Scaffold's own content padding. | Long note → scroll to end → toolbar gone. | Toolbar moved into the bottom bar (new optional `toolbar` slot): a slim status line over one row of tools + More. The row scrolls sideways on narrow phones, with the library's `scrollEdgeFades` hint. Spacer reduced to `Spacing.xxxl`. Without a toolbar (checklists) the bar is unchanged. | Emulator at 411dp and 320dp (`after-320dp-pinned-toolbar.png`); new `EditorBottomBarTest` "pinned tools leave More and the status on screen at 320dp" (negative control: tightening the bound to 200dp fails) | **Fixed** |
| PP-03 | **P1** | Windows | `ui/app.slint` `EditorSheet` | **At small windows the writing surface was a sliver.** Header (72px), an unscrolled title, a separate toolbar row, a 48px footer and fixed 40px sheet margins left ~70px of 480 for the body at the 640×480 minimum; a three-line title took more than the body. | `tests/editor_screens.rs` at 640×480 (`2026-11-30/before/editor-light-640x480.png`). | Title, labels, pictures and body now scroll together in one `Flickable`; header compacted to one 56px bar; slim status line; the sheet goes full-bleed under 720×560. | `after/editor-light-640x480.png`: ~9 body lines visible vs ~1 | **Fixed** |
| PP-04 | P2 | Windows | `EditorSheet` header | Seven icon buttons in a row with no grouping or overflow, a **duplicate Add image** (header and toolbar), no tooltips anywhere in the app. | Open any note. | Header: Back · formatting tools · Read · Pin · Reminder · Colour/labels · More (Archive, Move to trash). One Add image (in the tools). `IconButton` gained `tip` + Slint `Tooltip`; formatting tips name shortcuts. Under 620px the tools move to a second header row instead of crowding the actions. | `editor_screens.rs` asserts Back, Pin, More, Bold, Read and Save status are inside the window at 640×480 … 2560×1440; `after/editor-light-800x600-menu.png` | **Fixed** |
| PP-05 | P2 | Windows | `EditorSheet` content grid | Header at 24px, body/footer at 40px, banners 40px: no common content edge. Body text ran 880px wide on large screens (~105 characters/line); natural line height (≈1.2) was tight. | `before/editor-light-1920x1080.png` | One computed `edge` for header, banners, document and status (back icon optically on the edge); writing column capped at a 680px measure and centred; sheet max 840px; `line-height-factor: 1.25` (≈1.5) on body. | `editor_screens.rs` asserts title/body share an edge, the back icon is within 2.5px of it, and the column is ≤680px at every size (negative control: a 600px bound fails at 800×600) | **Fixed** |
| PP-06 | P2 | Windows | `EditorSheet` labels / trash banner | Label row was a non-wrapping `HorizontalLayout` (overflowed with many labels); trash banner had a fixed 40px height (clips when wrapped). | Note with many labels; trashed note at narrow width. | Labels in a `FlexboxLayout` (wraps); banners padded and word-wrapped, no fixed height. | Code review + render at 640px | **Fixed** (many-label render not in the automated matrix) |
| PP-07 | P2 | Windows | Markdown editing (`EditorSheet`, `view.rs`, `controller.rs`) | The editor shows Markdown markers (`**`, `_`, `[ ](…)`) while editing. **Root cause:** Slint 1.19's `TextInput` is plain text; `StyledText` can render inline styles but is display-only and rejects headings, quotes and raw HTML. A WYSIWYG editor would need cursor/selection overlays — fragile, and it would break IME, undo and accessibility. | Open any formatted note. | **Read view** (eye button / Ctrl+E): `view::read_blocks` parses the line-based note format (same inline grammar as the web's `richNoteDocument.ts`), escapes every literal ASCII punctuation character, and hands each line to `StyledText` as CommonMark. Bullets, task boxes, bold, italic and *safe* links (validated by `normalize_safe_href`, opened with `ShellExecute`) are drawn; unsafe links stay literal, as on the web. Selectable; never changes the text. Trashed notes open in it. Edit mode stays the reliable `TextInput`. | 4 new unit tests (format, escaping, safe links, every output parses in `StyledText`); `editor_screens.rs` toggles Read and back and asserts the body is unchanged; `after/editor-light-1280x720-read.png` | **Mitigated; limitation documented** (§6) |
| PP-08 | P3 | Windows | Editor status | No document statistics. | — | Status line shows "N words" or "x of y done". | Unit test `note_stats_count_words_or_ticked_items` | **Added** |
| PP-09 | **P1** | Web | `screens/MainScreen.tsx`, `screens/EditorScreen.tsx` | **Changing editor layout remounted the editor.** MainScreen rendered docked and overlay editors from different branches, and `editorShell` returned a different element tree per layout, so Dock ↔ Full screen ↔ Float unmounted TipTap: the caret went to the start, selection/scroll were lost, and Ctrl+Z could not undo text typed before the switch. (The code already worked around one symptom by stashing focus intent outside the component.) | Desktop width, open a note docked, type, switch to Full screen, press Ctrl+Z. | One editor slot in MainScreen (`display: contents` when not docked); one two-element shell in EditorScreen whose classes, roles and refs follow `editorShellKind` / `editorShellClasses` (pure, in `editorShellLayout.ts`). | New `e2e/editor-layout-state.spec.ts`: a marker on the body's DOM node survives all three switches and Ctrl+Z still undoes earlier typing. **Negative control:** against the old code it fails ("the note body survives the switch to Full screen … Received: undefined"). Existing editor e2e (alignment, axe) and audit suites pass. | **Fixed** |

Checked and still fine (from earlier audits, re-run here): web dialog focus traps, reflow 320–1440px,
palette contrast, touch targets and typography floor (172/172), Windows library rendering matrix
(`tests/screens.rs`).

---

## 2. Changed files

| File | Purpose |
|---|---|
| `desktop-rust/crates/nlk-native/ui/app.slint` | New `EditorSheet` (header, single document scroll, Read view, overflow menu, status + stats), `FormatTools`, `MenuItem`, `ReadBlock`; responsive sheet frame; Esc closes the menu |
| `desktop-rust/crates/nlk-native/ui/theme.slint` | `IconButton.tip` + `Tooltip`; `visibility` and `more-vert` icons |
| `desktop-rust/crates/nlk-native/src/view.rs` | `read_blocks`, `inline_commonmark`, `note_stats` + tests |
| `desktop-rust/crates/nlk-native/src/controller.rs`, `controller/account.rs` | Read toggle, safe link opening, stats, reset Read/menu per note |
| `desktop-rust/crates/nlk-native/tests/editor_screens.rs` (new) | Rendered editor matrix 640×480 … 2560×1440, light/dark, Read view, menu, checklist |
| `desktop-rust/crates/nlk-native/tests/ui.rs` | Archive/trash now via the More menu (`press_in_menu`) |
| `composeApp/.../ui/editor/EditorScreen.kt` | `imePadding`; toolbar into the bottom bar; bottom spacer |
| `composeApp/.../ui/editor/components/EditorBottomBar.kt` | Optional `toolbar` slot, `SaveStatusLines` extracted |
| `composeApp/src/desktopTest/.../EditorBottomBarTest.kt` | 320dp regression test |
| `web/src/screens/EditorScreen.tsx`, `web/src/screens/MainScreen.tsx` | Single shell and single editor slot |
| `web/src/screens/main/editorShellLayout.ts` (+ test) | `editorShellKind`, `editorShellClasses` |
| `web/e2e/editor-layout-state.spec.ts` (new) | Layout switch keeps the editor |
| `CHANGELOG.md` | Unreleased entries |
| `docs/audits/2026-11-30/` | Before/after evidence |

Untouched: data model, sync, storage, encryption, auth, backup formats, the note text format, TipTap
schema and serialization.

---

## 3. Responsive verification (this pass)

| Surface | Sizes | How | Result |
|---|---|---|---|
| Windows editor | 640×480, 800×600, 1024×768, 1280×720, 1920×1080, 2560×1440; light + dark | Slint software renderer, real `AppWindow` (`editor_screens.rs`) | Essential controls inside the window; one content edge; ≤680px measure. Frames inspected by eye |
| Windows display scaling | 125–200% | Covered as logical size only (e.g. 1920×1080 @200% = 960×540 is inside the tested range) | Text crispness at real DPI **not verified** |
| Android editor | 411dp (1080×2400 @420) and 320dp (`wm size 840x1866`), portrait, keyboard up | Emulator API 36, guest mode | Caret and bottom bar above the keyboard; tools scroll at 320dp |
| Web editor | 1280×900 (layout switch); existing suites 320–1920 | Playwright Chromium | Pass |

Not run in this pass: Android landscape/tablet/split-screen, font scale, TalkBack; Firefox/WebKit;
installed-PWA mode; real Windows multi-monitor/Snap/DPI moves.

---

## 4. Build and test results (this session, Windows 11)

| Check | Command | Result |
|---|---|---|
| Rust format | `cargo fmt --all -- --check` (desktop-rust) | Pass (after `cargo fmt`) |
| Rust clippy | `cargo clippy -p nlk-native --tests` | Pass, no warnings |
| Rust tests | `cargo test -p nlk-native` | **Pass**: 24 unit, `editor_screens` 1, `live` 1, `screens` 1, `ui` 1 |
| Rust negative control | measure bound 680→600 | Fails as intended at 800×600, restored |
| Android build | `gradlew :androidApp:assembleDebug` | Pass |
| Kotlin editor tests | `gradlew :composeApp:desktopTest --tests "com.aus.notelikeus.ui.editor.*" :composeApp:testDebugUnitTest --tests "com.aus.notelikeus.ui.editor.*" detekt` | Pass |
| Kotlin negative control | 320dp test bound → 200dp | Fails as intended, restored |
| Web typecheck / lint | `npm run typecheck`, `npm run lint` | Pass (lint: existing warnings only) |
| Web unit | `npm test` | **Pass**: 189 files, 1538 tests |
| Web editor e2e | `playwright test editor-layout-state editor-workspace editor-design --project chromium` | **Pass**: 11 |
| Web audit UI | `npm run test:audit-ui` | **Pass**: 172 |
| Web negative control | new layout spec against the old EditorScreen/MainScreen | Fails as intended, restored |

Not run: full workspace `cargo test`, Android instrumentation tests, `npm run test:e2e` against local
Supabase (sync suites), release builds and packaging, dependency audits.

---

## 5. Exact commands

```
# Windows (from desktop-rust/)
cargo fmt --all -- --check
cargo test -p nlk-native                       # NLK_SCREENSHOT_DIR=<dir> writes the frames
cargo build -p nlk-native --release

# Android (repo root)
./gradlew :androidApp:assembleDebug
./gradlew :composeApp:testDebugUnitTest :composeApp:desktopTest detekt

# Web (web/)
npm run typecheck && npm run lint && npm test
npm run test:audit-ui
npx vite build --mode e2e --outDir dist-e2e && npx playwright test e2e/editor-layout-state.spec.ts --project chromium
```

---

## 6. Remaining limitations

- **Windows editing still shows Markdown markers.** Read view is the mitigation. True inline rich
  text needs an editable styled-text element in Slint; revisit when Slint ships one. Read view has no
  line-height control (`StyledText` lacks `line-height-factor`), so wrapped lines there sit tighter
  than in Edit.
- **Mixed-direction lines** follow Slint's paragraph direction from the first strong character; a line
  starting with Arabic renders right-to-left as a whole, as before.
- Android tools row and the content column are aligned on phones; on tablets the bar spans the window
  while the text column centres at 720dp.

---

## 7. Not covered in this pass (roadmap, in priority order)

The brief asked for a full product audit; this pass was deliberately limited to the editor on the
three clients. These were **not** re-audited here and should not be read as verified:

1. **Data integrity and sync scenarios** (two-device edits, offline/reconnect, delete vs pending edit,
   kill during save, account switching, malformed/duplicate backups). Existing contract and
   durability tests ran (web unit suite) but no new scenario testing was done.
2. **Security review** (key storage, RLS, Workers/R2, CSP, logging of sensitive data, dependency
   audit). Link handling touched here reuses the existing `normalize_safe_href` validation.
3. **Android**: landscape/tablet/split-screen editor, TalkBack walkthrough of the new bottom bar, font
   scale 2.0 with the pinned tools, process-death restoration, IME handling on other screens (search,
   label dialogs) — `imePadding` was added only to the editor.
4. **Windows**: real-DPI rendering, Narrator on the Read view and overflow menu, keyboard focus order
   through the new header, packaging/installer.
5. **Performance** measurements (startup, typing latency, large collections) before/after.
6. **Cross-platform feature matrix** — see `docs/PLATFORM_FEATURES.md`; not re-verified here.
7. **Library, settings and dialogs** polish on Android and Windows beyond earlier audits.

Production readiness: **not assessed** by this pass. The changes above are verified in the
environments listed; nothing here supports a claim that the whole product is production-ready.

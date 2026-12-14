# Notelikeus product polish audit — 2026-11-30

Started from `main` at `24d8f7a7` (an uncommitted `desktop-rust/Cargo.lock` change was present
beforehand and left untouched), then **reconciled with `main` at `bbef6aad`** (2.8.0 and #511–#518),
which had redesigned the same editors in parallel. §0 explains what that changed; everything below
describes the merged result.

Scope of this pass: **the note editor on all three primary clients** — Windows (Rust + Slint,
`desktop-rust/crates/nlk-native`), Android (Compose, `composeApp` + `androidApp`) and the web PWA
(React + TipTap, `web/`). The legacy Kotlin desktop target and `nlk-tauri` were not redesigned; the
shared Compose change still compiles for desktop.

Five earlier passes (`docs/audits/2026-11-05` … `2026-11-23`, `docs/UI_UX_AUDIT_2026.md`) already
covered card typography, semantic type roles, contrast, high-contrast themes, reflow, touch targets
and the library grid. This document records what was found and fixed **in this pass**, and is
explicit about what it did not cover (§7).

Severity: **P0** security, data loss or critical failure · **P1** major functional failure or serious
usability problem · **P2** visual inconsistency, responsive or performance problem · **P3** polish.

---

## 0. Reconciliation with main (2.8.0, #511–#518)

While this pass was in progress, `main` shipped its own editor work. Where both sides fixed the same
thing, main's version was kept:

- **Windows Read mode.** Main added "Read note" / "Edit note" with a richer renderer (`DocumentBlock`:
  headings, code, quotes, dividers, inline pictures). This pass's separate Read view (`read_blocks`,
  `ReadBlock`, Ctrl+E) was **dropped**. Main also opens existing text notes in Read mode; that is
  preserved (an auto-merged reset to edit mode was caught and removed).
- **Windows frame.** `EditorSheet` became main's full-window `NoteWorkspace` with a 720px document
  column, so this pass's floating-sheet sizing no longer applies. The structural fixes were ported
  onto `NoteWorkspace` (PP-03 … PP-06, PP-08).
- **Android keyboard.** Main added the same `imePadding` (desktop-guarded). Main's line was kept
  (PP-01).
- **Web single slot.** Main made the same one-slot change in `MainScreen`. Main's version was kept.
  This branch's `EditorScreen` shell change is still needed: with main's shells, a layout switch
  still rebuilt the inside of the editor (the title field became a new element and the scroll
  position reset to the top). The e2e test checks exactly that, and fails against main's
  `EditorScreen` (PP-09).

---

## 1. Issue register

| ID | Sev | Platform | Component | Finding and root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| PP-01 | **P1** | Android | `composeApp/.../ui/editor/EditorScreen.kt` (Scaffold) | **The keyboard covered the caret, the save status and the More button.** `MainActivity` calls `enableEdgeToEdge()` (targetSdk 37), so `adjustResize` no longer shrinks the window, and the editor applied no IME insets. | Emulator API 36, 411dp: type ~15 lines with the soft keyboard up. Lines 13+ and the caret sit behind the keyboard; the bottom bar is hidden. | `imePadding()` after the system-bar padding. | Emulator before/after: `2026-11-30/android/before-keyboard-covers-caret.png` → `after-keyboard-caret-visible.png` | **Fixed, emulator-verified** (pre-merge). The same fix also landed on main; main's line is kept |
| PP-02 | P2 | Android | `EditorScreen.kt`, `components/EditorBottomBar.kt` | The formatting toolbar sat inside the scrolling text, so at the end of a long note it was off screen. A `Spacer(80.dp)` "for the bottom bars" doubled the Scaffold's own content padding. | Long note → scroll to the end → toolbar gone. | Toolbar moved into the bottom bar (new optional `toolbar` slot): a slim status line over one row of tools + More. The row scrolls sideways on narrow phones with the library's `scrollEdgeFades` hint, and is hidden while reading (as main's in-text toolbar was). Spacer reduced to `Spacing.xxxl`. Without a toolbar (checklists) the bar is unchanged. | Emulator at 411dp and 320dp (`after-320dp-pinned-toolbar.png`, pre-merge); `EditorBottomBarTest` "pinned tools leave More and the status on screen at 320dp" (negative control: a 200dp bound fails) | **Fixed** |
| PP-03 | **P1** | Windows | `ui/app.slint` editor | **At small windows the writing surface was a sliver.** Header, an unscrolled title, a separate toolbar row and the footer left very little of a 640×480 window for the body; only the body scrolled. Still true of main's `NoteWorkspace`. | `tests/editor_screens.rs` at 640×480 (`2026-11-30/before/editor-light-640x480.png`, pre-merge). | Title, labels, body (or main's Read preview), checklist and pictures scroll together in one `Flickable`; one compact header; slim status line. | `after/editor-light-640x480.png` | **Fixed** |
| PP-04 | P2 | Windows | Editor header | Seven icon buttons with no grouping or overflow, a **duplicate Add image** (header and toolbar), no tooltips anywhere in the app. | Open any note. | Header: Back · Read note · formatting tools · Reminder · Colour and labels · Pin · More (Archive, Move to trash). One Add image (in the tools). `IconButton` gained `tip` + Slint `Tooltip`; formatting tips name shortcuts. Under 760px the tools take a second header row. | `editor_screens.rs` asserts Back, Pin, More, Bold, Read note and Save status are inside the window at 640×480 … 2560×1440; `after/editor-light-800x600-menu.png` | **Fixed** |
| PP-05 | P2 | Windows | Editor content grid | Header, banners and document used different horizontal padding (24/40px), so nothing shared an edge; natural line height (≈1.2) was tight. | `before/editor-light-1920x1080.png` | Main's `document-inset` (720px column) now also drives the header (icons optically on the edge), banners and status line; `line-height-factor: 1.25` (≈1.5) on the body. | `editor_screens.rs` asserts title and body share an edge, the back icon is within 2.5px of it, and the column is ≤720px at every size | **Fixed** |
| PP-06 | P2 | Windows | Labels, trash banner | The label row was a non-wrapping `HorizontalLayout`; the trash banner had a fixed 40px height and unwrapped text. | Note with many labels; trashed note at narrow width. | Labels in a `FlexboxLayout`; banners padded and word-wrapped, no fixed height. | Code review + render at 640px | **Fixed** (many-label render not in the automated matrix) |
| PP-07 | P2 | Windows | Markdown editing | The editor shows Markdown markers while editing: Slint 1.19's `TextInput` is plain text and `StyledText` is display-only. | Open any formatted note. | **Superseded by main's Read mode.** This pass's own Read view was dropped in the merge. | `editor_screens.rs` toggles Read note / Edit note and asserts the text is unchanged | **Superseded (main)**; limitation in §6 |
| PP-08 | P3 | Windows | Editor status | No document statistics. | — | The status line shows "N words" or "x of y done". | Unit test `note_stats_count_words_or_ticked_items` | **Added** |
| PP-09 | **P1** | Web | `screens/EditorScreen.tsx` (and `MainScreen.tsx`) | **Changing editor layout rebuilt the editor.** MainScreen mounted docked and overlay editors from different branches, so the whole editor remounted: caret, selection and undo history were lost (main fixed this part independently). `editorShell` also returned a different element tree per layout, so a switch still rebuilt everything inside the editor: the title field became a new element and the scroll position reset to the top. | Desktop width: open a long note docked, scroll, switch to Full screen. | One two-element shell in EditorScreen whose classes, roles and refs follow `editorShellKind` / `editorShellClasses` (pure, in `editorShellLayout.ts`). Main's single slot in MainScreen is kept. | `e2e/editor-layout-state.spec.ts`: markers on the body and title nodes and the scroll position survive all three switches, and Ctrl+Z still undoes earlier typing. **Negative controls:** fails against the original code (body remounted) and against main's `EditorScreen` ("the note title survives the switch to Full screen … Received: undefined") | **Fixed** |

Checked and still fine (from earlier audits, re-run here): web dialog focus traps, reflow 320–1440px,
palette contrast, touch targets and typography floor, Windows library rendering matrix
(`tests/screens.rs`).

---

## 2. Changed files

| File | Purpose |
|---|---|
| `desktop-rust/crates/nlk-native/ui/app.slint` | Main's `NoteWorkspace` with: one document scroll, grouped header with `FormatTools` and a More menu (`MenuItem`), shared content edge, wrapping labels and banners, body line height, status + stats; Esc closes the menu |
| `desktop-rust/crates/nlk-native/ui/theme.slint` | `IconButton.tip` + `Tooltip`; `more-vert` icon |
| `desktop-rust/crates/nlk-native/src/view.rs` | `note_stats` + test |
| `desktop-rust/crates/nlk-native/src/controller.rs` | Status-line stats; the menu closes when a note opens |
| `desktop-rust/crates/nlk-native/tests/editor_screens.rs` (new) | Rendered editor matrix 640×480 … 2560×1440, light/dark, Read note, menu, checklist |
| `desktop-rust/crates/nlk-native/tests/ui.rs` | Archive and trash now go through the More menu (`press_in_menu`) |
| `composeApp/.../ui/editor/EditorScreen.kt` | Toolbar into the bottom bar; bottom spacer (`imePadding` is main's) |
| `composeApp/.../ui/editor/components/EditorBottomBar.kt` | Optional `toolbar` slot; `SaveStatusLines` extracted |
| `composeApp/src/desktopTest/.../EditorBottomBarTest.kt` | 320dp regression test |
| `web/src/screens/EditorScreen.tsx` | Single shell for every layout; corrected focus-restore comment |
| `web/src/screens/main/editorShellLayout.ts` (+ test) | `editorShellKind`, `editorShellClasses` |
| `web/e2e/editor-layout-state.spec.ts` (new) | A layout switch keeps the editor, its title field, its scroll position and its undo history |
| `CHANGELOG.md` | Unreleased entries |
| `docs/audits/2026-11-30/` | Before (pre-merge) and after (merged) evidence |

Untouched: data model, sync, storage, encryption, auth, backup formats, the note text format, TipTap
schema and serialization, and main's picture-placement work.

---

## 3. Responsive verification

| Surface | Sizes | How | Result |
|---|---|---|---|
| Windows editor | 640×480, 800×600, 1024×768, 1280×720, 1920×1080, 2560×1440; light + dark | Slint software renderer, real `AppWindow` (`editor_screens.rs`), merged tree | Essential controls inside the window; one content edge; ≤720px column. Frames inspected by eye |
| Windows display scaling | 125–200% | Covered as logical size only (1920×1080 @200% = 960×540 is inside the tested range) | Text crispness at real DPI **not verified** |
| Android editor | 411dp and 320dp, portrait, keyboard up | Emulator API 36, guest mode, **pre-merge build** | Caret and bottom bar above the keyboard; tools scroll at 320dp. Re-run on 2026-12-01 with the merged build (main at `4a2ef542`, `androidApp-debug.apk`, emulator API 36, 411dp portrait): status line over the pinned tools with More at the end, and with the keyboard up the caret, status and tools stay above it while typing |
| Android editor, landscape | 2400×1080 phone in landscape, keyboard up and down | 2026-12-01, main at `56b73085`, debug APK, emulator API 36, guest mode | **Fails with the keyboard up (EDIT-A1)**: the top bar, status line and tool bar fill the space above the keyboard and no line of the note is visible, so the caret and what is typed cannot be seen ([evidence](../evidence/android-editor/landscape-keyboard.png)). Keyboard down: fine. **Fixed** on 2026-12-02: with the keyboard up the top bar and status line give way, and the caret, the typed text and the next line show above the tools ([evidence](../evidence/android-editor/landscape-keyboard-fixed.png)); hiding the keyboard brings both bars back, and portrait with the keyboard up keeps them |
| Android editor, tablet | 900dp × 1280dp (`wm size 1800x2560`, density 320) | Same build | Pass: the text column is bounded and centred; with the keyboard up the caret stays visible ([evidence](../evidence/android-editor/tablet-900dp-keyboard.png)). The tools stay at the left edge (§6) |
| Android editor, font scale 2.0 | 411dp portrait | Same build | Pass: caret, status and tools stay above the keyboard; the status line wraps to two lines ([evidence](../evidence/android-editor/font-2x-keyboard.png)) |
| Android editor, screen reader | 411dp portrait | Same build; accessibility tree (`uiautomator dump`) | Every control has a label: Back, Set reminder, Pin note, Archive note, Bold, Italic, Link, List, Checklist, Add image, More options; the body is an EditText labelled "Note". A live TalkBack walkthrough was **not** done: TalkBack ran, but `adb` swipes and Alt+Arrow did not move its focus on this emulator |
| Web editor | 1280×700 (layout switch); existing suites 320–1920 | Playwright Chromium, merged tree | Pass |

Not run in this pass: Android split-screen and a hands-on TalkBack walkthrough; Firefox/WebKit;
installed-PWA mode; real Windows multi-monitor, Snap or DPI moves.

---

## 4. Build and test results (this session, Windows 11)

On the merged tree (main `bbef6aad` + this branch) unless marked pre-merge.

| Check | Command | Result |
|---|---|---|
| Rust format | `cargo fmt --all -- --check` (desktop-rust) | Pass |
| Rust clippy | `cargo clippy -p nlk-native --tests` | Pass, no warnings |
| Rust tests | `cargo test -p nlk-native` | **Pass**: 31 unit, `editor_screens` 1, `live` 2, `screens` 1, `ui` 1 |
| Rust negative control (pre-merge) | measure bound tightened | Fails as intended, restored |
| Android build | `gradlew :androidApp:assembleDebug :composeApp:compileKotlinDesktop` | Pass |
| Kotlin editor tests | `gradlew :composeApp:desktopTest --tests "com.aus.notelikeus.ui.editor.*" :composeApp:testDebugUnitTest --tests "com.aus.notelikeus.ui.editor.*" detekt` | Pass |
| Kotlin negative control (pre-merge) | 320dp test bound → 200dp | Fails as intended, restored |
| Web typecheck / lint | `npm run typecheck`, `npm run lint` | Pass (lint: existing warnings only) |
| Web unit | `npm test` | **Pass**: 191 files, 1549 tests |
| Web editor e2e | `playwright test editor-layout-state editor-workspace editor-design --project chromium` | **Pass**: 11 |
| Web audit UI | `test:audit-ui` specs (dialog a11y, reflow, contrast, touch targets, typography) | **Pass**: 172 |
| Web negative controls | layout spec against the original code, and against main's `EditorScreen` | Both fail as intended (body remounted; title rebuilt), restored |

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

- **Windows editing still shows Markdown markers.** Main's Read mode is the mitigation. True inline
  rich text needs an editable styled-text element in Slint; revisit when Slint ships one.
- **Mixed-direction lines** follow Slint's paragraph direction from the first strong character; a
  line starting with Arabic renders right-to-left as a whole.
- On Android tablets the bottom bar spans the window while the text column centres at 720dp, so the
  tools and the text are not on one edge there.
- **EDIT-A1 (Android, landscape with the keyboard up): fixed.** On a 1080px-tall phone in landscape
  the top bar, status line and tool bar took all the height the keyboard left. Now, with the keyboard
  up and less than 340dp of window above it, the top bar and status line are hidden (a failed save
  still shows with its retry). Back stays on the system gesture and More on the tool row. Only two
  lines of the note fit at that size, which is what the window allows with the tools kept.

---

## 7. Not covered in this pass (roadmap, in priority order)

This pass was deliberately limited to the editor on the three clients. These were **not** re-audited
and should not be read as verified:

1. **Data integrity and sync scenarios** (two-device edits, offline/reconnect, delete vs pending edit,
   kill during save, account switching, malformed or duplicate backups). Existing contract and
   durability tests ran (web unit suite), but no new scenario testing was done.
2. **Security review** (key storage, RLS, Workers/R2, CSP, logging of sensitive data, dependency
   audit).
3. **Android**: split-screen, a hands-on TalkBack walkthrough of the new bottom bar (labels are
   verified, §3), process-death restoration, IME handling on screens other than the editor.
   Landscape, tablet and font scale 2.0 were checked on 2026-12-01 (§3); landscape with the keyboard
   up failed and is fixed (EDIT-A1, §6).
4. **Windows**: real-DPI rendering, Narrator on the overflow menu and grouped header, keyboard focus
   order through the header, packaging and installer.
5. **Performance** measurements (startup, typing latency, large collections) before and after.
6. **Cross-platform feature matrix** — see `docs/PLATFORM_FEATURES.md`; not re-verified here.
7. **Library, settings and dialog** polish on Android and Windows beyond earlier audits and main's
   2.8.0 work.

Production readiness: **not assessed**. The changes above are verified in the environments listed;
nothing here supports a claim that the whole product is production-ready.

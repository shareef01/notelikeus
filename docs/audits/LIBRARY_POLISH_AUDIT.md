# Notelikeus library, settings and dialog polish audit — 2026-12-01

Started from `main` at `56b73085`. This is roadmap item 7 of `PRODUCT_POLISH_AUDIT.md` §7: the
**notes library** (list and grid, filters, sort, search, multi-select, empty states, drawer and
sidebar), **settings** and **dialogs** on **Android** (Compose, `composeApp` + `androidApp`) and
**Windows** (Rust + Slint, `desktop-rust/crates/nlk-native`). The editor was covered by the product
polish audit (#519) and was left alone. Web, the legacy Kotlin desktop target and `nlk-tauri` are out
of scope; the shared Compose changes still compile and are tested on desktop.

Earlier passes (`docs/audits/2026-11-05` … `2026-11-23`, `docs/UI_UX_AUDIT_2026.md`) already covered
card typography, contrast, high-contrast themes, reflow, touch targets and the library grid. This
document records only what **this pass** found and changed, and what it did not cover (§7).

Severity: **P0** security, data loss or critical failure · **P1** major functional failure or serious
usability problem · **P2** visual inconsistency, responsive or accessibility problem · **P3** polish.

Fix PRs, all against `main` and ready for review:

| PR | Branch | Findings |
|---|---|---|
| [#541](https://github.com/shareef01/notelikeus/pull/541) | `polish/windows-library-dialogs` | LP-W01 … LP-W09 |
| [#542](https://github.com/shareef01/notelikeus/pull/542) | `polish/android-delete-counts` | LP-A01 |
| [#546](https://github.com/shareef01/notelikeus/pull/546) | `polish/android-library-back` | LP-A02, LP-A04 |
| [#547](https://github.com/shareef01/notelikeus/pull/547) | `polish/android-sort-chip` | LP-A05, LP-A06 |

---

## 1. Issue register

| ID | Sev | Platform | Component | Finding and root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| LP-W01 | **P1** | Windows | `ui/app.slint` `Dialog`, Filters sheet, conflict review | **Tab walked out of every dialog** into the library behind the scrim. Slint 1.19 has no modal focus scope, and `move_focus` visits every visible focusable item in the window. | Open Edit labels, press Tab a few times: the focus lands on the sidebar and cards under the scrim. | A 1px `TrapEdge` FocusScope before and after each dialog's content; when it gains focus it hands it back to the dialog's heading, so Tab and Shift+Tab cycle inside. | `tests/library_screens.rs` `library_dialogs_from_the_keyboard`: Tab/Shift+Tab ×N stay inside Edit labels, Filters and Note options (focused rect inside the dialog's group box). **Negative control:** with only the trap stops removed it fails ("Tab #4 in \"Edit labels\" moved the focus to \"\" … outside the dialog") | **Fixed** (#541) |
| LP-W02 | P2 | Windows | `Dialog` and sheets | Note options, Reminder, Filters, Edit labels, the conflict review and Delete account opened **without moving the focus**: it stayed on the control behind them, and Narrator announced nothing. | Open Filters from the keyboard; the focus ring stays on the Filters pill. | `DialogHeading` (a FocusScope that is not a Tab stop, `accessible-role: text`) takes the focus when the dialog opens. Dialogs whose first control already takes focus (link, sign-in, confirm, about, diagnostics) opt out with `focus-heading-on-open: false`. | `library_screens.rs` asserts the heading is focused on open. **Negative control:** against the original `app.slint` it fails ("the dialog takes the focus when it opens") | **Fixed** (#541) |
| LP-W03 | P2 | Windows | Filters, Edit labels, Settings | Closing a dialog **dropped the focus on the window root**, so a keyboard user had to Tab from the top again. | Close Filters with Esc: the next Tab starts at the sidebar. | Focus returns to the opener: the Filters pill, the sidebar's Edit labels item, or Settings' opener (sidebar item, account button, or the window for Ctrl+,). A confirmation over Edit labels hands the focus back to that dialog's heading. | `library_screens.rs`: after Esc the focus is on the pill (x > 200), on "Edit labels", on "Settings", and back on the account button | **Fixed** (#541); the rest is LP-W11 |
| LP-W04 | **P1** | Windows | `src/controller.rs` label delete | **Deleting a label was immediate**, although it edits every note that carries it and cannot be undone. Android asks first. | Edit labels → delete "Work": gone, no prompt. | `Confirm::DeleteLabel`: "Delete label?" with the count ("“Work” will be removed from 2 notes. The notes themselves are kept."); Cancel is focused. `NotesService::label_note_count` added. | `library_screens.rs` (title, count, nothing deleted before Delete, Esc keeps it); `tests/ui.rs` now confirms before asserting. Frame: `2026-12-01/windows/windows-library-delete-label-confirm-1280x900.png` | **Fixed** (#541) |
| LP-W05 | P2 | Windows | Account button, Note options colour swatches | The account button and the colour swatches were **mouse-only** (`TouchArea`, no FocusScope). | Tab through the library header: the account button is skipped. | Each is a FocusScope with a focus ring; Space or Enter activates it. | `library_screens.rs`: Tab reaches the account button, Return opens Settings and focus comes back; Tab to "Blue", Space picks it | **Fixed** (#541) |
| LP-W06 | P3 | Windows | Toast | Archive and Trash offered **Undo only as a toast button**, which is out of the Tab order and gone in a few seconds. | Trash a note from the keyboard; the toast cannot be reached in time. | Ctrl+Z triggers the toast's action while no dialog is open; listed in Settings → Keyboard shortcuts, and the toast's accessible label ends "Undo with Ctrl+Z". | `library_screens.rs`: trash, Ctrl+Z, the note is back | **Fixed** (#541) |
| LP-W07 | P2 | Windows | Trash banner, toast | The trash banner had a fixed height with unwrapped text, clipped at narrow widths; a long toast could be **wider than the window**. | 640×480, Trash view; trash a note with a long title. | Banner padded and word-wrapped with no fixed height; toast width `min(preferred, window − 48px)`, text elided. | `library_screens.rs` at 640×480: banner, Empty trash and a long toast inside the window. Frame: `windows/windows-library-trash-banner-640x480.png` | **Fixed** (#541) |
| LP-W08 | P2 | Windows | Delete account dialog | Esc **closed Delete account while the deletion was running**, hiding its progress and outcome. | Start Delete account, press Esc. | Esc is ignored while `deleting-account` is true. | Code review; the dialog's Cancel is already disabled in that state | **Fixed** (#541) |
| LP-W09 | P3 | Windows | Library header view and sort controls | Narrator read the three density buttons as **unrelated buttons with no state**, and the sort buttons with no group name. | Narrator on the header. | Density buttons are checkable with `accessible-checked`; the group is "View" (group box) and the sort group "Sort" (radio group). | `library_screens.rs` reads the checked state and the group labels | **Fixed** (#541) |
| LP-W10 | P2 | Windows | `ui/theme.slint` `Type` | **Windows text size (Settings → Accessibility → Text size) is not honoured.** Every type size is a fixed px value; only display scaling applies. | Set text size to 150%: the app's text is unchanged. | `src/text_scale.rs` reads `TextScaleFactor` at startup and every 2 s; `Type.scale` multiplies every role. Controls that had a fixed height now grow with their label; `Dialog` scrolls when taller than the window; brand, card time and reminder presets wrap or stack instead of clipping. | `tests/text_scale_screens.rs`: at 2.0, 640×480 … 2560×1440, light and dark, the essential controls of the library, settings, About, sign-in, confirm, read view, editor and reminder dialog are inside the window (and inside the dialog card). Frames: `windows/windows-text-225-*.png` | **Fixed** (#562) |
| LP-W11 | P3 | Windows | Settings sub-dialogs, confirmations from the library | After the Settings sub-dialogs (link, sign-in, diagnostics, about) and confirmations opened from the library, **focus returns to the window root**, not to the control that opened them. | Settings → About → Esc. | Not changed. Their openers are created inside `if`/`for` blocks, which Slint cannot reference from outside; each needs its own named restore function. Focus on the root still makes every shortcut work, and Tab starts at the top. | `library_screens.rs` covers the restores that were done | **Open**, by design limit |
| LP-A01 | P2 | Android | `ui/main/MainDialogs.kt` | "Delete note?" said "**These notes** will be permanently deleted." for one note; "Empty trash?" said "**All notes** in trash …" with no count — and under a search in Trash it deletes only the matches (LP-A03), so "all" was wrong there. | Trash → select one note → Delete forever. | Plurals with the count: "This note will be permanently deleted." / "These 3 notes …"; "3 notes will be permanently deleted." `trashCount` is `state.notes.size`, the same list `emptyTrash()` deletes. | `MainDialogsPermanentDeleteTest` (one, several, Empty trash) | **Fixed** (#542) |
| LP-A02 | **P1** | Android | `ui/main/MainScreen.kt` | **Back with a selection or a search left the app**, throwing the selection or search away. Esc on desktop already undid them first. | Long-press a note, press Back: the app closes. | `libraryBackFor` (`ui/main/LibraryBack.kt`) is shared by Esc and a new `PlatformBackHandler`: Back clears the selection, then the search, then leaves. | `LibraryBackTest` (3). Emulator: with a search, Back closes the keyboard, then clears the search, and the app stays; with a selection, Back clears it and the app stays | **Fixed** (#546) |
| LP-A03 | P2 | Android | `NoteActionsController.emptyTrash` | **Empty trash under a search deletes only the matches**, while Windows empties the whole trash. | Trash → search "a" → Empty trash. | Not changed: which is right is a product decision, and deleting fewer notes than expected is the safe direction. The confirmation now states the exact count (LP-A01), so the user sees what will go. | `MainDialogsPermanentDeleteTest` (count) | **Open**: decision for the owner |
| LP-A04 | P2 | Android | `ui/labels/LabelsScreen.kt` | Each label row's icon buttons announced **"Rename label" and "Delete"** with no name, so TalkBack read a column of identical buttons. Windows says "Delete label Work". | TalkBack on Edit labels with two labels. | `cd_rename_label_named` / `cd_delete_label_named`: "Rename label Work", "Delete label Work". | `LabelListItemTest` | **Fixed** (#546) |
| LP-A05 | P2 | Android | `ui/main/components/FilterSummaryRow.kt` | At 320dp the sort chip's "**Manual (drag to reorder)**" pushed the view-mode button off screen (a 13dp sliver, unlabelled in the accessibility tree) even at font scale 1.0. | `wm density 540` (320dp wide), default Manual sort. `2026-12-01/android/before-320-header-view-button-off-screen.png` | The chip uses the existing short label "Manual order" (helper moved to `sortOrderShortLabelRes`, shared with the settings sheet). The sort menu and the "Sorted by" snackbar keep the drag hint. | `FilterSummaryRowWidthTest`. Emulator: `after-320-header-fits.png`, view button at 859–927px of 1080 | **Fixed** (#547) |
| LP-A06 | P2 | Android | `ui/main/components/MainTopAppBar.kt` | At 320dp the selection bar left ~40dp for the count, so "1 selected" **wrapped and was clipped** to "1 / sele". | 320dp, long-press a note. `before-320-selection-count-clipped.png` | `SelectionCount` shows the number alone when the phrase does not fit (re-measured when the width changes); its content description is always the full phrase. | `SelectionCountTest` (2). Emulator: `after-320-selection-count.png` | **Fixed** (#547) |
| LP-A07 | P3 | Android | `ui/components/NotesEmptyState.kt` | With the keyboard up, the "No results" empty state stays centred in the full height, so its **Clear filters button sits behind the keyboard**. | 411dp, search "zzz". `search-empty-keyboard-411.png` | Not changed: the search field's own Clear (×) button stays visible above the keyboard and does the same for a text search; closing the keyboard shows the button. | Emulator | **Open**, low impact |
| LP-X01 | P3 | Both | Saved filters | Deleting a saved filter has **no confirmation** on either platform. | Filters → saved filter → delete. | Not changed: it removes only a stored query, touches no note, and is re-created in seconds. | Code review | **Open**, by choice |

Checked and found consistent (no change): the drawer at 320dp (labels, counts, 48dp rows); Settings
in dark theme at 320dp (switches, theme and accent choices labelled and checkable); Edit labels'
empty state in dark theme; the library at font scale 2.0, where the header row scrolls sideways with
edge fades (UX26-17) so the view button stays reachable; the library at tablet width (800dp: header
spans the width, grid follows the chosen view); Windows dialogs' Esc handling and destructive
confirmations (Empty trash, Delete forever, Delete account, Delete label after LP-W04).

---

## 2. Changed files

| File | Purpose | PR |
|---|---|---|
| `desktop-rust/crates/nlk-native/ui/app.slint` | `TrapEdge`, `DialogHeading`; trap, initial focus and restore for dialogs and sheets; account button and swatch FocusScopes; Ctrl+Z; banner and toast layout; Esc during Delete account; view/sort group semantics | #541 |
| `desktop-rust/crates/nlk-native/src/controller.rs` | `Confirm::DeleteLabel`, `ask_delete_label`, `delete_label_body` | #541 |
| `desktop-rust/crates/notelikeus-app/src/service.rs` | `label_note_count` (additive) | #541 |
| `desktop-rust/crates/nlk-native/tests/library_screens.rs` (new) | Keyboard-driven library and dialog test on the real `AppWindow`, frames at 640×480 | #541 |
| `desktop-rust/crates/nlk-native/tests/ui.rs` | Label deletion goes through the confirmation | #541 |
| `desktop-rust/crates/nlk-native/Cargo.toml`, `Cargo.lock` | Dev-dependency `i-slint-core = "=1.19.0"` (reads the focused item in tests) | #541 |
| `composeApp/.../ui/main/MainDialogs.kt`, `MainScreen.kt`, `strings.xml` | Counted delete and empty-trash messages | #542 |
| `composeApp/src/desktopTest/.../MainDialogsPermanentDeleteTest.kt`, `MainDialogsCloudWipeTest.kt` | Count tests; new parameter | #542 |
| `composeApp/.../ui/main/LibraryBack.kt` (new), `MainScreen.kt` | Back and Esc share `libraryBackFor` | #546 |
| `composeApp/.../ui/labels/LabelsScreen.kt`, `strings.xml` | Named rename/delete descriptions | #546 |
| `composeApp/src/commonTest/.../LibraryBackTest.kt`, `desktopTest/.../LabelListItemTest.kt` (new) | Tests | #546 |
| `composeApp/.../ui/main/components/FilterSummaryRow.kt`, `ViewModeMenu.kt`, `ProfileSheet.kt` | Short sort label on the chip | #547 |
| `composeApp/.../ui/main/components/MainTopAppBar.kt` | `SelectionCount` | #547 |
| `composeApp/src/desktopTest/.../FilterSummaryRowWidthTest.kt`, `SelectionCountTest.kt` (new) | 320dp tests | #547 |
| `desktop-rust/crates/nlk-native/src/text_scale.rs` (new), `src/controller.rs`, `ui/theme.slint`, `ui/app.slint`, `Cargo.toml` | Windows text size: read, poll and scale `Type`; layouts that grow, wrap or scroll | #562 |
| `desktop-rust/crates/nlk-native/tests/text_scale_screens.rs` (new) | Text-size test at 2.0, frames at 100–225% | #562 |
| `docs/audits/LIBRARY_POLISH_AUDIT.md`, `docs/audits/2026-12-01/` | This report and its evidence | #548 |

---

## 3. Responsive verification

| Surface | Sizes and settings | How | Result |
|---|---|---|---|
| Windows library, dialogs, settings | 640×480 … 2560×1440 (existing `screens.rs` matrix), light, dark, high contrast; Settings at 640×480 and 1280×720 | Slint software renderer on the real `AppWindow`, frames written with `NLK_SCREENSHOT_DIR` and inspected by eye | Controls inside the window at every size; banner and toast fit at 640×480. Frames in `2026-12-01/windows/` |
| Windows keyboard and focus | Tab / Shift+Tab, Esc, Return, Space, Ctrl+Z | `library_screens.rs` dispatches key events and reads the focused item and its accessible label | As in LP-W01 … LP-W09 |
| Windows text size | 100%, 150%, 200%, 225% at 640×480, 800×600, 1280×720, 1920×1080, 2560×1440, light and dark | `text_scale_screens.rs` with `NLK_SCREENSHOT_DIR`, frames inspected by eye | Honoured; nothing clips at 225% (LP-W10, #562) |
| Android library | 411dp (1080×2400 @420), 320dp (`wm density 540`), tablet 800dp (`wm size 1600x2560`, `wm density 320`) | Emulator `aus_api36` (API 36), debug build, local-only data | 320dp header and selection fixed (LP-A05, LP-A06); 411dp and tablet fine |
| Android themes | Light, dark (`cmd uimode night yes`) | Emulator | Library, drawer, Settings, Edit labels legible; no hard-coded light colours seen |
| Android font scale | 1.0 and 2.0 (`settings put system font_scale 2.0`) at 411dp and 800dp | Emulator | Header scrolls with edge fades; cards and search ellipsize; nothing clipped without a way to reach it |
| Android labels and targets | Every clickable node | `uiautomator dump` + a script flagging nodes under 48dp or without a label | Apart from nodes cut off at the screen edge mid-scroll (whose labels sit off screen), only the view button at 320dp was flagged (LP-A05); everything else labelled and ≥48dp. **TalkBack itself was not run** |
| Android Back | Search, selection, drawer | Emulator | LP-A02 verified on the #546 build |

All emulator display settings were reset afterwards (`wm size reset`, `wm density reset`,
`font_scale 1.0`, `night no`) and the emulator was stopped. Only emulator-5554 was used; no physical
device was touched. A system Google sign-in prompt from Play services appeared over the app once; it
was dismissed with Back and nothing in it was used.

---

## 4. Build and test results (this session, Windows 11)

| Check | Command | Result |
|---|---|---|
| Rust format | `cargo fmt --all -- --check` (desktop-rust) | Pass (#541) |
| Rust clippy | `cargo clippy -p nlk-native -p notelikeus-app --tests` | Pass, no warnings (#541) |
| Rust tests | `cargo test -p nlk-native -p notelikeus-app` | **Pass** (#541): nlk-native 31 unit plus `editor_screens`, `library_screens`, `live`, `screens`, `ui`; notelikeus-app 43 |
| Rust negative controls | `library_screens.rs` against the original `app.slint`; with only the trap stops removed | Both fail as intended, restored |
| Kotlin, #542 | `gradlew :composeApp:desktopTest --tests "com.aus.notelikeus.ui.main.MainDialogs*"` | Pass (5 + cloud-wipe) |
| Kotlin, #546 | `gradlew :composeApp:testDebugUnitTest --tests "…ui.main.LibraryBackTest" :composeApp:desktopTest --tests "…ui.labels.*" :composeApp:compileDebugKotlinAndroid` | Pass (3 + 1) |
| Kotlin, #547 | `gradlew :composeApp:desktopTest --tests "…ui.main.components.*" :androidApp:assembleDebug` | Pass (24 component tests, including 1 + 2 new) |
| Android debug build | `gradlew :androidApp:assembleDebug` | Pass (#546 and #547 builds, installed on the emulator) |

Not run: full workspace `cargo test`, `detekt`, the full `composeApp` test suites, Android
instrumentation tests, release builds. Each PR's CI runs the full checks.

---

## 5. Exact commands

```
# Windows (from desktop-rust/; CARGO_TARGET_DIR pointed at the main checkout's target)
cargo fmt --all -- --check
cargo clippy -p nlk-native -p notelikeus-app --tests
cargo test -p nlk-native -p notelikeus-app     # NLK_SCREENSHOT_DIR=<dir> writes the frames

# Android (repo root, PowerShell)
.\gradlew.bat :composeApp:desktopTest --tests "com.aus.notelikeus.ui.main.components.*"
.\gradlew.bat :composeApp:testDebugUnitTest --tests "com.aus.notelikeus.ui.main.LibraryBackTest"
.\gradlew.bat :androidApp:assembleDebug

# Emulator (emulator-5554 only)
adb -s emulator-5554 shell settings put secure stylus_handwriting_enabled 0
adb -s emulator-5554 install -r androidApp/build/outputs/apk/debug/androidApp-debug.apk
adb -s emulator-5554 shell wm density 540          # 320dp; reset with: wm density reset
adb -s emulator-5554 shell wm size 1600x2560       # tablet, with wm density 320; reset with: wm size reset
adb -s emulator-5554 shell settings put system font_scale 2.0
adb -s emulator-5554 shell cmd uimode night yes
adb -s emulator-5554 shell screencap -p /sdcard/x.png && adb -s emulator-5554 pull /sdcard/x.png
adb -s emulator-5554 shell uiautomator dump /sdcard/u.xml
```

---

## 6. Remaining limitations

- **LP-W10:** fixed in #562. The text-size slider itself was not moved during that work; the
  registry read and the scaling were tested separately.
- **LP-W11:** some Windows dialogs return focus to the window rather than to their opener.
- **LP-A03:** on Android, Empty trash under a search deletes only the matches; Windows deletes all.
  The count is now shown; which behaviour is right is the owner's call.
- **LP-A07**, **LP-X01**: low-impact, kept as they are.
- The first launch on the emulator showed an "isn't responding" dialog once while parallel Gradle
  builds loaded the host; it did not recur with the host idle and was not investigated further.

---

## 7. Not covered in this pass

- A **TalkBack** or **Narrator** walkthrough. Labels and roles were checked through the accessibility
  tree (uiautomator on Android, Slint accessible properties in tests on Windows), not by listening.
- Android **hardware-keyboard** focus order, landscape, split screen, and process-death restoration of
  a selection or search.
- Windows at **real DPI** (display scaling is covered only as logical window size).
- The **web** client, the legacy Kotlin desktop target and `nlk-tauri`.
- Sync, sign-in and account flows beyond their dialogs' focus and Esc behaviour. No account was signed
  in; the emulator used local-only data.

Production readiness: **not assessed**.

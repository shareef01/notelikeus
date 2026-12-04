# UI/UX audit pass of 2026-12-04: UX27-01 to UX27-44

Base: `main` at `38ee36fd`, clean working tree. This pass read the Windows (Rust/Slint), Android
(Compose) and web (React/TipTap) clients again, editor first, looking for defects the earlier passes
had not recorded. It fixed what could be fixed and proven from this machine, and lists the rest with
a fix for each. Earlier reports remain the reference for their areas and are not repeated here:

| Area | Current reference |
|---|---|
| Design system and tokens | [`../../design/DESIGN_SYSTEM.md`](../../design/DESIGN_SYSTEM.md), [`tokens.json`](../../design/tokens.json), `contracts/design/` |
| Earlier UI/UX findings | [`../../UI_UX_AUDIT_2026.md`](../../UI_UX_AUDIT_2026.md) (UX26-), [`../PRODUCT_POLISH_AUDIT.md`](../PRODUCT_POLISH_AUDIT.md) |
| Feature parity | [`../FEATURE_MATRIX.md`](../FEATURE_MATRIX.md), [`../../PLATFORM_FEATURES.md`](../../PLATFORM_FEATURES.md) |
| Performance | [`../PERFORMANCE.md`](../PERFORMANCE.md) (PERF-01 to 09) |
| Sync and data integrity | [`../SYNC_DATA_INTEGRITY_AUDIT.md`](../SYNC_DATA_INTEGRITY_AUDIT.md) |
| Open work | [`../../audit/REMAINING_WORK.md`](../../audit/REMAINING_WORK.md) |

No production data, accounts or deployments were touched.

**Environment limits.** Gradle still cannot open its loopback connection on this machine
(`Unable to establish loopback connection`, with and without `--no-daemon`), so the Kotlin changes
were **not compiled or tested here**; CI's `Android build` and instrumented jobs must confirm them. No
device, emulator or Windows screen reader was used. The design system, token contracts and feature
matrix were checked and are current, so this pass did not rewrite them.

Severity: **P0** data loss · **P1** a primary workflow fails or loses input · **P2** wrong but
recoverable, or below the design system · **P3** polish.

---

## 1. Fixed in this pass

Each fix has a test unless its Proof says code review; negative controls were run where noted.
The Android rows were not compiled here (see Environment limits).

| ID | Sev | Platform | Finding | Fix | Proof |
|---|---|---|---|---|---|
| UX27-01 | **P1** | Windows | **Typing in a checklist row during a sync was reverted.** Row edits were wired with the deferring `wire!`, so they waited for the sync to finish. The sync's end then saw a clean editor, rebuilt the rows from the stored text (new TextInputs, lost caret), and only afterwards applied the queued edit. The row on screen and the draft disagreed, and the next keystroke overwrote what was typed. `controller.rs:387`, `controller/account.rs:261` | `on_item_edited` is wired with `wire_ui!`, like the body's `on_editor_edited`: it only touches the draft and the autosave timer, so it never needs to wait. | New UI test `edits_while_a_sync_holds_the_notes` (with a test hook that holds the notes as a sync does): failed before (`"Saved on this device · 9:45 PM"` instead of `"Saving…"`), passes after |
| UX27-02 | **P1** | Windows | **The window could freeze for the length of a sync when a picture finished loading.** Thumbnail and viewer results run on the window thread and called `svc()` (the service mutex) while a sync worker held it. `controller/pictures.rs:93`, `:294` | `Controller::when_notes_free` runs a result handler now, or queues it until the sync ends. Both picture handlers use it. | Traced; the blocking path needs real threads, which the headless harness doesn't have. Existing picture UI tests still pass |
| UX27-03 | P3 | Windows | A sync error hid the number of edits still waiting ("Offline." with 2 unsynced edits). `controller/account.rs:79` | `"Offline. 2 edits waiting to sync"` | Unit test `the_status_line_says_what_matters_most`: failed before, passes after |
| UX27-04 | P3 | Windows | Escape or Cancel during "Checking code…" closed the sign-in dialog, but the verification still finished and switched the account. `ui/app.slint:2598`, `controller/account.rs:528` | Escape is ignored and Cancel is disabled while a code is being checked. Sending a code can still be cancelled. | UI test `escape_does_not_cancel_a_code_being_checked`; **negative control:** with the Slint change reverted, it fails at `ui.rs:876` |
| UX27-05 | **P1** | Web | **Back and Escape waited on the network.** `persistDraft` awaited `saveNote`, which awaited the remote upsert (no timeout) and then the picture uploads, so on a slow connection or with a large image the editor seemed stuck, and "Saving…" stayed on screen after the note was already in IndexedDB. `lib/notes/noteActions.ts:52`, `hooks/useNoteEditor.ts:243` | `saveNote(note, { cloud })` settles once the note is committed on this device (IndexedDB, then memory). The upload and picture upload continue on the editor's `CloudSaveQueue`, **one after another**, so an older version can never reach the cloud after a newer one. A failed upload stays in the existing pending queue, as before. Other callers are unchanged. | New test "with a cloud queue, a save settles on the local write and uploads stay in order"; **negative control:** against the old `noteActions.ts` it times out |
| UX27-06 | P2 | Web | **A newer version from another device threw the caret to the top** of a note being read or typed in (the body was rebuilt with `EditorState.create` and no selection). `hooks/useRichNoteEditor.ts:83` | When the body has focus, the selection is carried over, clamped to the new text. History is still reset on purpose: hydration must not enter typing history. | New test "keeps the caret where the user put it": failed before (head 1 instead of 8), passes after |
| UX27-07 | P2 | Web | Card quick actions (Archive, Delete) were invisible (`opacity-0`) but still hit-testable at `sm:` and wider, so a tap near a card's corner on a touch tablet could archive or delete a note without the user seeing a button. `components/notes/NoteCard.tsx:448` | `pointer-events-none` until hover or focus-within | `NoteCard.test.tsx` asserts the classes; mouse hover and click still work in `card-actions.spec.ts` |
| UX27-08 | P3 | Web | The filter row's "Clear" chip was announced as just "Clear" and dropped focus to `<body>` when it disappeared. `components/layout/FilterRow.tsx:191` | Accessible name "Clear all filters"; focus moves to the search field | New `TopBar.test.tsx` case |
| UX27-09 | P3 | Web | The editor's Pin and Archive buttons changed both their name and `aria-pressed` ("Unpin, toggle button, pressed"). `screens/EditorScreen.tsx:544` | Fixed names "Pin" and "Archive"; `aria-pressed` carries the state. Tooltips still say what a click does. | Checked in the browser pane |
| UX27-10 | P3 | Web | The status line showed a time with no date ("Synced • 3:04 PM" for an edit a year ago reads as today). `components/editor/EditorBottomBar.tsx:54` | Today: the time only; another day: "18 Nov, 3:59"; another year: with the year | New `EditorBottomBar.test.tsx` case; seen in the browser pane as "Saved on this device • 18 Nov, 3:59" |
| UX27-11 | P2 | Android | On an archived note the toolbar's "Archive note" button actually unarchives it, under a label and icon saying the opposite. `ui/editor/EditorScreen.kt:436` | Unarchive icon and "Unarchive note" description when the note is archived | **Not compiled here** (Gradle); CI |
| UX27-12 | P3 | Android | Checklist rows had no `key`, and ticking re-sorts the list, so focus and selection stayed with the slot and typing could go into another item. `ui/editor/components/ChecklistUI.kt:45` | `key(itemId)` around each row | **Not compiled here**; CI |
| UX27-13 | P3 | Android | A half-typed new label name was lost on rotation, though the sheet itself reopens. `EditorBottomSheet.kt:51` | `rememberSaveable` | **Not compiled here**; CI |
| UX27-27 | P2 | Windows | Every refresh (each 120 s sync, each picture that loads) rebuilt the whole grid, so a keyboard-focused card lost the focus to nothing; and every sync rebuilt an unchanged open note's checklist rows, taking the focus and caret out of the row. `controller.rs:826`, `:1209` | Each card tells the window when it gains or loses the focus (`focus-gained`/`focus-lost`). A card destroyed by a rebuild never says it lost it, so after `refresh()` the window hands the focus to the new card for the same note. Reloading the open note leaves the title, body and rows alone when the stored words equal the editor's base. Sidebar rows still rebuild (not fixed here) | New `tests/focus_screens.rs`; **negative control:** without the restore call in `refresh()` it fails ("a refresh keeps the focused card focused"). The row-reload skip is traced, not tested: it is reached only through a signed-in sync |
| UX27-29 | P2 | Windows | The sidebar's Collapse/Expand button and the Filters sheet's colour swatches were `Rectangle` + `TouchArea`: not Tab stops, no Enter or Space. `ui/app.slint:981`, `:3521` | Both are `FocusScope`s with Enter/Space and an accent focus ring, like the Options dialog's swatches; a click also gives them the focus. The sheet's saved-filter rows are still not focusable (the sidebar has them as keyboard-reachable rows) | `focus_screens.rs`: Enter on the focused Expand button and Space on a focused swatch; frames reviewed |
| UX27-34 | P3 | Windows | Closing the editor left the focus on the window rather than the card the user had opened | `close_sheet` asks for that note's card after the grid is rebuilt. The request waits for the new card to be created (the grid builds cards at the next layout) and expires after 250 ms, so a card on a later page can't take the focus when it is built later | `focus_screens.rs`: failed before (`""`), passes after |
| UX27-16 | **P1** | Android | **A new note reopened blank after process death.** The id from the first autosave was never written to `SavedStateHandle`, and the restored route (still "new note") was applied again, so the editor showed an empty draft and the saved words sat in the library as another note. The conflict copy had the same gap. `EditorViewModel.kt:211`, `:288`, `:760`, `:799` | The editor keeps the row it moved onto (first save or conflicted copy) in the handle under `adoptedNoteId` and opens it on restore. `setRouteArgs` compares with the route's own id, so the same route applied again (rotation, restore) keeps that note, while a route to another note still switches and clears it. Typing from the last second before death (the autosave debounce) is still lost | New `EditorProcessDeathTest` (3 tests: restored process, route re-applied, route to another note). **Not run here** (Gradle); CI `:composeApp:testDebugUnitTest` |
| UX27-17 | **P1** | Android | **Typing `[] ` turned the whole note into a checklist**, lossily and with no undo: every line trimmed, blank lines dropped, the trigger kept as a literal `[]` item (the old text was converted), and converting back dropped the ticks. `SmartTextProcessor.kt:61`, `EditorViewModel.kt:478`, `:1145` | The shortcut now only starts a checklist in an otherwise empty note, with one empty item and no `[]` item. In a note with words the text stays as typed; converting the whole note remains an explicit menu action | New `EditorChecklistShortcutTest` (2 tests). **Not run here**; CI |
| UX27-28 | P2 | Windows | Window size, position and maximised state were not remembered (the sidebar's collapse was) | Saved in `settings.json` on close (the restored rectangle, plus a maximised flag) and applied before the window is shown; `main.rs` pulls a window whose monitor is gone onto the nearest one, and leaves a maximised one alone | `settings::tests` (round trip, and an old or broken file opens at the default size) |
| UX27-30 | P2 | Windows | "Save and close: Ctrl Enter" worked only in the body | The title and checklist rows answer Ctrl+Enter too (in a row it no longer adds an item) | `focus_screens.rs`: Ctrl+Enter from the title and from a row closes the note; **negative control:** fails at the title with the old `app.slint` |
| UX27-31 | P2 | Windows | Closing Insert link, Reminder or Options returned the focus to the window, not the editor | Every dialog opened from the editor hands the focus back to the note's body (`return-focus`) | `focus_screens.rs`: Escape on Insert link puts the focus back on "Note" |
| UX27-32 | P2 | Windows | With the sidebar collapsed, only a fixed "Sync now" button was left: no syncing, failed or offline state | The collapsed button's tooltip carries the sync status, it is named "Syncing" while a sync runs, and a problem turns its icon red with a red dot that has the status as its accessible name | `focus_screens.rs`; frame `collapsed-sync-problem` reviewed |
| UX27-33 | P3 | Windows | Ctrl+N and Ctrl+, were ignored while a note was open | Both work from an open note (each saves it first); closing Settings puts the focus back in the note. Dialogs still block them | `focus_screens.rs`; the existing `cloud_wipe_banner_and_modal_shortcut_gating` still passes |
| UX27-35 | P2 | Web | Opening a note that wasn't loaded (stale `?note=` link, a reminder) showed an editable blank editor whose typing was never saved; and when the note did arrive, the editor never loaded it (`loadedRouteRef` started as the route even with no note) | `useNoteEditor` reports `routeStatus` (`loading`, `missing`, `ready`); the editor shows a read-only "Loading note…" or "Note not found" with Back until the note is there, then loads it | New `useNoteEditor.routeStatus.test.tsx` (3 tests); the late-arriving note failed before the `loadedRouteRef` fix |
| UX27-36 | P2 | Web | Closing the docked editor dropped the focus to `<body>` | The note's card takes it, or the search field, unless the user already moved it | New `EditorScreen.dockFocus.test.tsx` (3 tests); **negative control:** 2 fail with the effect disabled |
| UX27-37 | P2 | Web | Escape and Enter handlers didn't check IME composition | `isImeComposing` (`isComposing` or `keyCode` 229) in `useShortcuts` (every global shortcut, the editor's Escape and Ctrl+Enter included), `useFocusTrap` (every dialog's Escape), the label rename field and the Filters sheet's naming field | New cases in `useShortcuts.test.ts` and `useFocusTrap.test.ts`; **negative control:** both fail with the check disabled |
| UX27-38 | P2 | Web | Search results and "No matching notes" were not announced | `SearchResultsAnnouncer`: one always-mounted polite status region, reading the count or "No matching notes" once the query rests for 600 ms; empty without a search or while loading | New `SearchResultsAnnouncer.test.tsx` |
| UX27-39 | P3 | Web | Recent searches appeared under "No notes in trash" but not under "No matching notes" | Shown when a search emptied the list, next to Clear filters, and nowhere else | New cases in `mainEmptyState.test.ts` and `SearchResultsAnnouncer.test.tsx` |
| UX27-40 | P3 | Web | Backspace on the first or only checklist item lost the focus | The first item hands it to the one below; removing the only item makes the note text again and the body takes it | New cases in `ChecklistEditor.test.tsx` |
| UX27-41 | P3 | Web | Share and Download as Markdown silently did nothing for an empty or picture-only note | Both are disabled then, with a line saying why | New `EditorOptionsSheet.test.tsx` |
| UX27-42 | P3 | Web | The status live region announced "Saving…" then "Synced" after every typing pause | A separate hidden region speaks only Couldn't save, Offline and Couldn't sync; the label on screen still shows every state. The e2e specs find the label by `data-testid="editor-save-status"` | Rewritten case in `EditorBottomBar.test.tsx`; `ui-ux-fixes.spec.ts` passes |
| UX27-15 | P2 | Android | App lock asked again after every rotation (plain `remember` in `App.kt`) | The unlock and its initialisation live in `MainViewModel`: kept across rotation, not across process death, so a restored process still asks (`rememberSaveable` would have let it skip the lock) | New `MainViewModelTest` case. **Not run here** (Gradle); CI |
| UX27-18 | P2 | Android | The footer said "Saved" while new typing waited for the 1 s autosave | `autosavePending`: set by an edit that changes the note (not a caret move), cleared when a save takes the edits; shown as "Saving…" | New `EditorPendingEditStatusTest` (2 tests). **Not run here** (Gradle); CI |
| UX27-19 | P2 | Android | Drag-to-reorder stopped after one step and the order was not committed | The gesture is keyed on the note; the index, list size and callbacks are read through `rememberUpdatedState` | Code review only: needs a device to drag. **Not run here** (Gradle); CI |
| UX27-20 | P2 | Android | No text undo or redo in the editor; removing a checklist item could not be undone | Undo and Redo in the formatting toolbar, over the body's typing in steps (a pause of 1 s starts a new one, 100 kept), cleared when the note is loaded, replaced remotely or converted; "Item removed" with Undo puts an item back where it was | New `EditorTextUndoTest` (3 tests). **Not run here** (Gradle); CI |
| UX27-21 | P2 | Android | Two quick Back taps could pop the editor and then the library | `saveThenLeave` runs once; a second Back while it saves is swallowed, not passed on | Code review. **Not run here** (Gradle); CI |
| UX27-22 | P3 | Android | A remote refresh put the caret at 0 | The selection is carried over, clamped | New `EditorRemoteRefreshCaretTest`. **Not run here** (Gradle); CI |
| UX27-23 | P3 | Android | "Reminder removed" showed before the save completed | Shown once the save lands, as setting one is | Code review. **Not run here** (Gradle); CI |
| UX27-24 | P3 | Android | The editor's `BackHandler` disabled the predictive-back preview | `PlatformPredictiveBackHandler` (`PredictiveBackHandler` on Android): the note shrinks to 90 % as the gesture is dragged, letting go restores it, and only a committed gesture saves and leaves | Code review; needs a device. **Not run here** (Gradle); CI |
| UX27-25 | P3 | Android | `collectAsState` in the editor and `App.kt` kept collecting in the background | `collectAsStateWithLifecycle` | **Not run here** (Gradle); CI |
| UX27-26 | P3 | Android | Add item did not focus the new row; Enter added a line break instead of an item | The new row takes the focus; a typed Enter in a row with words adds an item (a pasted line break is kept) | Code review. **Not run here** (Gradle); CI |
| UX27-44 | P2 | Android | The per-field "user has edited" flags were never reset when the route moved to another note, so a reused editor merged one note's typing over the next | Reset with `removedAttachments` and the undo history in `setRouteArgs` | `EditorProcessDeathTest`'s third test now asserts the other note's title. **Not run here** (Gradle); CI |

## 2. Checked and not changed

| ID | Platform | Finding | Verdict |
|---|---|---|---|
| UX27-14 | Web | Escape does nothing in a checklist row | **Intentional.** `ChecklistEditor.test.tsx` asserts that Escape in an item must not close the editor. Kept; it differs from the title and body, which close on Escape, so a product decision is noted here |
| UX27-43 | Windows | Suspected: a remote reload of a clean open note keeps the caret's old byte offset | **Not a defect.** Slint clamps the offset to a character boundary of the new text; `focus_screens.rs` pins it (caret inside "é" after the reload, a typed character goes in whole) |
| — | All | Sync status honesty | Sound on every client: "Saved" and "Synced" come from the real write and pending queue (Windows `controller.rs:1336`; web `noteSyncStatus.ts`; Android `isSavedLocally` is set only after a write). Offline-with-pending has its own text, not colour alone |
| — | Windows | Body text overwritten by a sync while typing | Not reproducible: `on_editor_edited` uses `wire_ui!`, so the dirty hint is set at once |
| — | Android | Text, caret and scroll across rotation; edge-to-edge and IME padding; `enableOnBackInvokedCallback`; lazy keys on the grid | Fine |

## 3. Open findings

None from this pass. What still needs a person or a device: the Android rows above in CI, and on a
phone for the drag (UX27-19), predictive back (UX27-24) and the checklist's Enter (UX27-26); the
Windows window geometry across a monitor being unplugged (UX27-28).

## 4. Verification

| Check | Command | Result |
|---|---|---|
| Rust format | `cargo fmt --check` (in `desktop-rust`) | clean, before and after |
| Rust compile | `cargo check -p nlk-native` | passes |
| Native unit tests | `cargo test -p nlk-native --lib` | 35 passed |
| Native window tests | `cargo test -p nlk-native --test ui` | passed (one test function running every scenario, two new ones added) |
| Native focus tests | `cargo test -p nlk-native --test focus_screens` (new) | passed; frames written with `NLK_SCREENSHOT_DIR` and reviewed |
| All native tests | `cargo test -p nlk-native` | every binary passed (`library_screens`, `editor_screens`, `screens`, `text_scale_screens` unchanged and green) |
| Rust lint | `cargo clippy -p nlk-native --all-targets -- -D warnings` | clean |
| Web typecheck | `npm run typecheck` | clean |
| Web lint | `npm run lint` | 0 errors; the warnings were already there |
| Web unit tests | `npx vitest run` | **1,591 passed** in 198 files (1,571 before this pass) |
| Web e2e (Playwright, Chromium) | `npx playwright test ui-ux-fixes toast-undo card-actions checklist* editor* --project=chromium` | **30 passed** |
| Web audit suite (Playwright, real Chromium) | `npm run test:audit-ui` (dialog a11y, reflow 320–1440 px, palette contrast, touch targets, typography) | **172 passed** |
| Kotlin | Gradle | **not run**: loopback limit (see above). Production lines checked against detekt's 120-column limit; APIs used (`SavedStateHandle.set`/`remove`, `key`, `rememberSaveable`) checked against the versions in use |

Negative controls: UX27-01, -03, -05 and -06 tests failed before their fixes. UX27-04 and -05 were
also run with only the fix reverted, and failed.

### 4.1 Browser checks

The web dev server was opened in the desktop app's browser pane, on a local guest library that
already held one note. That note was opened and closed without editing. The status line read
"Saved on this device • 18 Nov, 3:59" (the date is new), the editor's pin button was named "Pin",
and the console had no errors.

## 5. Files changed

- Windows: `nlk-native/src/controller.rs`, `controller/background.rs`, `controller/pictures.rs`,
  `controller/account.rs`, `ui/app.slint`, `tests/ui.rs`, `tests/focus_screens.rs` (new)
- Windows (second round): `src/settings.rs`, `src/main.rs`, `src/controller.rs`, `ui/app.slint`,
  `tests/focus_screens.rs`
- Web: `lib/notes/noteActions.ts`, `hooks/useNoteEditor.ts`, `hooks/useRichNoteEditor.ts`,
  `components/notes/NoteCard.tsx`, `components/layout/FilterRow.tsx`, `components/layout/TopBar.tsx`,
  `components/editor/EditorBottomBar.tsx`, `screens/EditorScreen.tsx`, and their tests; then
  `hooks/useShortcuts.ts`, `hooks/useFocusTrap.ts`, `lib/ui/keyboard.ts` (new),
  `components/notes/SearchResultsAnnouncer.tsx` (new), `components/notes/NotesEmptyState.tsx`,
  `screens/main/mainEmptyState.ts`, `screens/MainScreen.tsx`, `screens/LabelsScreen.tsx`,
  `components/layout/FiltersSheet.tsx`, `components/editor/ChecklistEditor.tsx`,
  `components/editor/EditorOptionsSheet.tsx`, and their tests; `e2e/sync-status.spec.ts` and
  `e2e/ui-ux-fixes.spec.ts` find the save label by test id
- Android: `ui/editor/EditorViewModel.kt`, `ui/editor/EditorScreen.kt`,
  `ui/editor/components/ChecklistUI.kt`, `ui/editor/components/EditorBottomSheet.kt`,
  `composeResources/values/strings.xml`; tests `EditorProcessDeathTest.kt`,
  `EditorChecklistShortcutTest.kt` (`androidUnitTest`); then `App.kt`, `ui/main/MainViewModel.kt`,
  `ui/components/NoteStaggeredGrid.kt`, `ui/editor/components/RichTextToolbar.kt`,
  `util/PlatformPredictiveBackHandler.kt` (new, common, Android and desktop); tests
  `EditorPendingEditStatusTest.kt`, `EditorRemoteRefreshCaretTest.kt`, `EditorTextUndoTest.kt`, and
  cases in `MainViewModelTest.kt` and `EditorProcessDeathTest.kt`

## 6. What to check next

1. CI: `Android build` and `:composeApp:testDebugUnitTest` for every Android row (none compiled here).
2. On a phone: drag-to-reorder over several places, the predictive-back preview, and Enter in a
   checklist row.
3. On Windows: close maximised and on a second monitor, unplug it, start again.

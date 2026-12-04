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

Each fix has a test that failed before the change (negative control run where noted).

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

## 2. Checked and not changed

| ID | Platform | Finding | Verdict |
|---|---|---|---|
| UX27-14 | Web | Escape does nothing in a checklist row | **Intentional.** `ChecklistEditor.test.tsx` asserts that Escape in an item must not close the editor. Kept; it differs from the title and body, which close on Escape, so a product decision is noted here |
| UX27-15 | Android | App lock asks again after rotation (`App.kt:74`, plain `remember`) | **Confirmed, not fixed with the suggested `rememberSaveable`:** that state also survives process death, so a restored process would come back unlocked, bypassing the lock. The fix is to keep the unlock flag in `MainViewModel` (survives rotation, not process death) |
| — | All | Sync status honesty | Sound on every client: "Saved" and "Synced" come from the real write and pending queue (Windows `controller.rs:1336`; web `noteSyncStatus.ts`; Android `isSavedLocally` is set only after a write). Offline-with-pending has its own text, not colour alone |
| — | Windows | Body text overwritten by a sync while typing | Not reproducible: `on_editor_edited` uses `wire_ui!`, so the dirty hint is set at once |
| — | Android | Text, caret and scroll across rotation; edge-to-edge and IME padding; `enableOnBackInvokedCallback`; lazy keys on the grid | Fine |

## 3. Open findings

| ID | Sev | Platform | Finding | Suggested fix |
|---|---|---|---|---|
| UX27-18 | P2 | Android | The footer keeps saying "Saved" or "Synced" while new typing waits for the 1 s autosave: `isSavedLocally` is never cleared by an edit. `EditorViewModel.kt:1094` | A dirty flag set by every edit that maps to "Saving…". Not done here: it touches the save-fence tests, which need Gradle |
| UX27-19 | P2 | Android | Drag-to-reorder stops after one step and the order is not committed: `pointerInput(index, …)` restarts when the index changes. `NoteStaggeredGrid.kt:151` | Key the gesture on `note.id`, read the index through `rememberUpdatedState` |
| UX27-20 | P2 | Android | No text undo or redo in the editor (`BasicTextField(TextFieldValue)`); removing a checklist item has no undo | Move to `TextFieldState` (has `undoState`) or keep a snapshot stack; Undo snackbar on item removal |
| UX27-21 | P2 | Android | Two quick back taps can pop the editor and then the library, leaving an empty screen (suspected) | Guard `saveThenLeave`, or `dropUnlessResumed` |
| UX27-22 | P3 | Android | A remote refresh sets the caret to 0 (`EditorViewModel.kt:194`) | Keep the selection, clamped (as UX27-06 on the web) |
| UX27-23 | P3 | Android | "Reminder removed" shows before the save completes (`EditorScreen.kt:768`) | Await the save, as setting a reminder does |
| UX27-24 | P3 | Android | The editor's `BackHandler` disables the predictive-back preview | `PredictiveBackHandler` |
| UX27-25 | P3 | Android | `collectAsState` in the editor and `App.kt` keeps collecting in the background | `collectAsStateWithLifecycle` |
| UX27-26 | P3 | Android | Add item does not focus the new row; Enter adds a newline instead of an item (web adds an item) | Focus the new row; `ImeAction.Next` → add |
| UX27-28 | P2 | Windows | Window size, position and maximised state are not remembered (sidebar collapse is) | Geometry fields in `AppSettings`, saved on close |
| UX27-30 | P2 | Windows | "Save and close: Ctrl Enter" works only in the body, not the title or a checklist row | Handle Ctrl+Enter at the window level while the editor is open |
| UX27-31 | P2 | Windows | Closing Insert link, Reminder or Options returns focus to the window, not the editor | Refocus the body (or the opener) when the editor is open |
| UX27-32 | P2 | Windows | With the sidebar collapsed, only a fixed "Sync now" button is left: no syncing, pending, failed or offline state | Bind its label and tooltip to the status; badge on a problem |
| UX27-33 | P3 | Windows | Ctrl+N and Ctrl+, are ignored while a note is open | Exclude `editor-open` from that gate (`new_note` already saves) |
| UX27-35 | P2 | Web | Opening a note that is not loaded (stale `?note=` link, reminder) shows an editable blank editor whose typing is never saved | Read-only "Loading note…" / "Note not found" until the route has loaded |
| UX27-36 | P2 | Web | Closing a docked editor drops focus to `<body>` | Focus the note's card, falling back to search |
| UX27-37 | P2 | Web | Escape and Enter handlers don't check `isComposing` (suspected; IME and browser dependent) | Return early on `isComposing \|\| keyCode === 229` |
| UX27-38 | P2 | Web | Search results and "No matching notes" are not announced | One always-mounted `role="status"` region with the count or empty message |
| UX27-39 | P3 | Web | Recent searches appear under "No notes in trash" but not under "No matching notes" | Render them whenever a search is active |
| UX27-40 | P3 | Web | Backspace on the first or only checklist item loses focus | Focus the next item or the body |
| UX27-41 | P3 | Web | Share and Download as Markdown silently do nothing for empty or picture-only notes | Disable them, or say why |
| UX27-42 | P3 | Web | The status live region announces "Saving…" then "Synced" after every typing pause | Announce only failures and offline or sync-failed changes |
| UX27-43 | P3 | Windows | Suspected: when a remote change reloads a clean open note, the caret keeps its old byte offset | Clamp the caret, as UX27-06 |
| UX27-44 | P2 | Android | Suspected: the editor's per-field "user has edited" flags are never reset when `setRouteArgs` moves to another note, so a reused `EditorViewModel` merges a title or body typed in one note over the next one it loads. Phone routes each get their own ViewModel; this matters only where one is reused (the two-pane detail pane, if it shares a store). Found while writing `EditorProcessDeathTest` | Reset the flags (and `removedAttachments`) when the route changes; confirm on a tablet first |

## 4. Verification

| Check | Command | Result |
|---|---|---|
| Rust format | `cargo fmt --check` (in `desktop-rust`) | clean, before and after |
| Rust compile | `cargo check -p nlk-native` | passes |
| Native unit tests | `cargo test -p nlk-native --lib` | 33 passed |
| Native window tests | `cargo test -p nlk-native --test ui` | passed (one test function running every scenario, two new ones added) |
| Native focus tests | `cargo test -p nlk-native --test focus_screens` (new) | passed; frames written with `NLK_SCREENSHOT_DIR` and reviewed |
| All native tests | `cargo test -p nlk-native` | every binary passed (`library_screens`, `editor_screens`, `screens`, `text_scale_screens` unchanged and green) |
| Web typecheck | `npm run typecheck` | clean |
| Web lint | `npm run lint` | 0 errors; the warnings were already there |
| Web unit tests | `npx vitest run` | **1,575 passed** (1,571 before this pass, plus 4 new) |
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
- Web: `lib/notes/noteActions.ts`, `hooks/useNoteEditor.ts`, `hooks/useRichNoteEditor.ts`,
  `components/notes/NoteCard.tsx`, `components/layout/FilterRow.tsx`, `components/layout/TopBar.tsx`,
  `components/editor/EditorBottomBar.tsx`, `screens/EditorScreen.tsx`, and their tests
- Android: `ui/editor/EditorViewModel.kt`, `ui/editor/EditorScreen.kt`,
  `ui/editor/components/ChecklistUI.kt`, `ui/editor/components/EditorBottomSheet.kt`,
  `composeResources/values/strings.xml`; tests `EditorProcessDeathTest.kt`,
  `EditorChecklistShortcutTest.kt` (`androidUnitTest`)

## 6. Suggested order for what is open

1. Run the Android tests in CI for UX27-11 to -17, then UX27-18 and UX27-44.
2. The remaining Windows keyboard items (UX27-30, -33) and sidebar rows keeping the focus across a refresh.
3. Web UX27-35 and -38.
4. The keyboard items on Windows (UX27-29 to -31) and the remaining P3s.

# UI/UX pass — 2026-12-14 (Phase 1: onboarding and trust; web, then reminders on Android and Windows)

Branch `rust-ui-ux-polish-v2`. Scope: the **web client** (`web/`). It builds on the 2026-11-23 audit
([`docs/UI_UX_AUDIT_2026.md`](../../UI_UX_AUDIT_2026.md)) and the audits before it, which already cover
typography roles, contrast contracts, reflow, touch targets, dialog focus, autosave wording and the
Windows/Android type scales. Those findings were not repeated.

The working tree already held uncommitted work from another stream (guest adoption, Rust durability,
Worker attachment claims, Room v13). This pass did not touch any of those files. In particular,
`MainScreen.tsx`, `ToastHost.tsx`, `useNotesSync.ts` and `adoptGuestNotes.ts` were left alone.

Severity follows the 2026-11-23 scale: **P0** data loss or an unusable feature, **P1** a primary
workflow is hard to use, **P2** below the design system with real but limited impact, **P3** polish.

## A. Findings

| ID | Sev | Class | Finding | Evidence | Status |
|---|---|---|---|---|---|
| UX27-01 | P1 | Runtime-confirmed | **First launch put sign-in first.** The gate was titled "Sign in to Notelikeus", the email form and its filled "Send code" button came first, and the offline path ("Continue without an account") was an outline button below an "or" divider. The local-first, no-account path is the one that gets a person writing. | `web/src/screens/AuthScreen.tsx` (mandatory branch); `web-gate-before-1024.jpg` | **Fixed**: the gate is titled "Welcome to Notelikeus". "Continue without an account" is the first, filled button, followed by what it means (notes stay on this device, aren't backed up, and if you sign in later you choose whether to add them). Then comes "or sync across devices" and the email form, with an outline "Send code" (`EmailCodeSignIn` `sendVariant="secondary"`). Time to first note: **2 interactions** (Continue → New note; the editor focuses the body). Runtime-checked: `web-gate-after-1024.jpg` |
| UX27-02 | P2 | Source-confirmed | **Sign in / Sign up was a false choice.** The closable auth screen had a Sign in / Sign up tab switch and a "Don't have an account? Create one" link. One email-code flow does both: Supabase creates the user on first verification, as `EmailCodeSignIn`'s own doc comment says. | `AuthScreen.tsx` `COPY`, tabs, switch prompt | **Fixed**: one screen, "Sign in or create an account", which states that new addresses get an account automatically. The tabs and the switch link are gone. `AuthMode` is still accepted, so callers are unchanged. The success toast no longer claims "Account created" (the client cannot tell the two cases apart) |
| UX27-03 | P3 | Source-confirmed | The gate's guest button had no visible keyboard focus style (no `CHROME_FOCUS`), unlike every other control on the screen. | `AuthScreen.tsx` | **Fixed** as part of UX27-01 |
| UX27-04 | P2 | Source-confirmed | The feature list said "Sync notes with the Android app", leaving out Windows and the web, which also sync. | `AuthScreen.tsx` `FEATURES` | **Fixed**: "Sync notes across Android, Windows and the web" |
| UX27-05 | P1 | Source-confirmed, runtime-confirmed after the fix | **A reminder that cannot ring was reported only after the fact.** With notifications blocked, the reminder dialog took a time and closed. Only then did a toast say notifications were blocked, and the chosen time was discarded. The options sheet's quick chips behaved the same way. | `useNoteEditor.ts` `setReminderTimestamp`; `ReminderPickerDialog.tsx`; `EditorOptionsSheet.tsx` | **Fixed**: both surfaces read `notificationPermissionState()` and, when blocked, show the reason in an amber `role="alert"` **before** a time is chosen. The quick choices, the date field (options sheet) and Set are disabled and point to it with `aria-describedby`. Removing an existing reminder stays available. When the browser has not asked yet, a muted line says it will ask. Shared copy: `web/src/lib/reminders/reminderPermissionCopy.ts`. Runtime-checked with `Notification.permission` overridden to `denied`: `web-reminder-blocked-after-1024.jpg` |
| UX27-06 | P2 | Source-confirmed | **Misleading message on browsers without notifications.** `requestNotificationPermission()` returns `false` when the Notification API is missing (for example iOS Safari outside an installed web app), and the toast then said "Notifications are blocked for this site. Allow them in your browser's site settings…", pointing to a setting that does not exist. | `reminderScheduler.ts`, `useNoteEditor.ts` | **Fixed**: `'unsupported'` is its own state, with its own wording in the dialog, the sheet and the fallback toast |
| UX27-07 | P3 | Source-confirmed | The options sheet's reminder chips and "Clear reminder" had no visible keyboard focus style. | `EditorOptionsSheet.tsx` | **Fixed**: `CHROME_FOCUS` |
| UX27-08 | P2 | Runtime-confirmed (measured) | **Default-colour cards had no visible edge in the dark theme.** The card background equals the page (`rgb(27,27,27)`), and its border was the outline token at **35%** alpha, about 1.15:1 against the page. The design system specifies a 1px `outline` border (`docs/design/DESIGN_SYSTEM.md` §5: "Borders 1 px `outline`"). | `NoteCard.tsx:261`; computed styles in the running app; `web-card-dark-before.png` | **Fixed**: full `border-brand-outline`; hover `border-brand-muted/45`. `web-card-dark-after-focused.png` (focused card, so the quick actions show) |
| UX27-09 | P3 | Source-confirmed | The top bar's avatar button is named "Open settings", but it draws an account glyph (or the account's initial), its tooltip says "Account & settings", and it opens the profile sheet with account and settings. | `TopBar.tsx:284` | **Fixed** (BL-03): the accessible name and the signed-out tooltip are now "Account and settings"; signed in, the tooltip still shows the email. The 13 selectors in 10 e2e specs were updated. Two of those specs (`capture-review-screenshots`, `note-lifecycle`) already had uncommitted edits from the other work; only the selector string changed in them. Old audit records and probe scripts that quote the old name were left as written |
| UX27-10 | — | Unverified | Once, after pressing Escape on the reminder dialog, pressing the editor's Back button seemed to open a new empty note. The same sequence repeated exactly (open the note, open the reminder dialog, press Escape, press Back) closed the editor normally. | Browser pane session | **Not reproduced**, so not a defect. Possibly the automation tool reused a stale element reference. Recorded so it can be watched for |
| UX27-11 | P2 | Source-confirmed | **Android: delivery was explained only after the reminder was saved.** `ReminderDelivery` (Exact / Approximate / Blocked / WhileRunning) existed, but only the snackbar after saving used it. The picker never said, before a time was chosen, that notifications were off or that Android 12+ without `SCHEDULE_EXACT_ALARM` can fire a few minutes late. | `composeApp/.../ui/editor/EditorScreen.kt` `ReminderDialog`, `scheduleReminderIfAllowed` | **Fixed**: `ReminderDialog(delivery = …)`, read from `viewModel.reminderDelivery()` when the dialog opens, shows `reminderDeliveryNote(delivery)` above the choices (in the error colour when Blocked). The choices stay enabled. Unlike the web, Android stores a reminder with notifications off and rings it once they are allowed, so disabling them would remove a working path. New strings `reminder_delivery_note_*`. Compose UI tests: 4 new |
| UX27-12 | P2 | Source-confirmed | **Windows: "Reminder set." promised more than an in-process timer keeps.** Reminders ring only while the Rust app runs. With a tray icon, closing hides to the tray; without one, closing quits (`Controller::on_window_close_requested`). Neither the dialog nor the toast said so. The Kotlin desktop client already did (`reminder_set_confirmation_while_running`). | `desktop-rust/crates/nlk-native/src/controller.rs` `set_reminder`; `ui/app.slint` reminder `Dialog` | **Fixed**: `view::reminder_delivery_note(tray_available)` in the dialog, under the subtitle (`reminder-delivery-note` property), and `view::reminder_set_message(tray_available)` as the toast. The wording differs with and without a tray, so the tray is never offered as the way out when there is none. Unit-tested in `view.rs` |
| UX27-13 | P1 | Runtime-confirmed (measured) | **The sign-in email field had no visible edge in the dark theme.** Its border was the outline token at 50%: **1.15:1** against the surface, where WCAG 1.4.11 asks 3:1 of what identifies a field. Even the full outline token would be only about 1.35:1. The code field shares the style. | `EmailCodeSignIn.tsx` `INPUT_CLASS`; computed colours at 320px; `web-gate-320-dark-field-before.jpg` | **Fixed**: `border-brand-muted/75`. Computed from the theme variables in `globals.css`: light 3.36, dark 3.78, blue-dark 4.29, green-dark 4.35, AMOLED 4.41 / 4.49 / 4.63 :1. The outline "Send code" button uses `border-brand-muted/50` to match (its label identifies it, so it is not held to 3:1). `web-gate-430-dark-field-after.jpg`, `web-gate-320-light-after.jpg`. **Other fields in the app use the `outline` token at 40–100%**: see BL-07 |
| UX27-14 | P1 | Source-confirmed, runtime-measured | **Boxed text fields across the app were below 3:1** (BL-07). The link URL and reminder date fields used outline at 50%, the options sheet's label and date fields outline at 100%, and the delete-account and confirm-identity fields muted at 40% with no focus style of their own. Computed in the dark theme: about 1.15, 1.35 and 1.9:1. | `LinkDialog.tsx`, `ReminderPickerDialog.tsx`, `EditorOptionsSheet.tsx` (2), `DeleteAccountDialog.tsx`, `ConfirmIdentityDialog.tsx`, test login in `AuthScreen.tsx` (2) | **Fixed**: one shared `FIELD_BORDER` (`border-brand-muted/75`, raised to `/85` by BL-09) in `lib/ui/focusStyles.ts`, also used by `EmailCodeSignIn`. The two dialogs gained `INPUT_FOCUS`. `themeContrast.test.ts` asserts ≥3:1 on background, surface and surface-variant for **every theme block** in `globals.css`, and that the class matches the asserted alpha. Measured in the app: link field unfocused **3.77:1** in the dark theme (`web-link-dialog-390-dark-after.jpg`). **Not changed, on purpose:** the top-bar search pill, a filled control whose magnifier icon (≥4.5:1) and placeholder identify it, and the borderless inline fields (editor title, checklist rows, the labels screen's create and rename rows), which are identified by their position, icon and placeholder, as in Keep and Apple Notes |
| UX27-15 | P1 | Source-confirmed, computed per theme | **Android and Windows text fields were below 3:1 as well** (BL-08). Compose `OutlinedTextField` rests on `outline`, computed at **1.17–1.70:1** across the 7 contract themes on surface and surface-variant. The Slint `Field` draws `outline` at 75% over its `surface-variant` fill, **1.12–1.57:1**. | `contracts/design/theme-colors.json`; 10 `OutlinedTextField` call sites (`SignInGate.kt` ×4, `EditorScreen.kt`, `EditorBottomSheet.kt`, `ConfirmIdentityDialog.kt`, `FiltersSheet.kt`, `DeleteAccountDialog.kt`, `LabelsScreen.kt`); `nlk-native/ui/app.slint` `Field` | **Fixed**: Compose `ui/theme/FieldColors.kt` with `appOutlinedTextFieldColors()` (resting border `onSurfaceVariant` at `FIELD_BORDER_ALPHA` 0.85; focus and error stay Material's), used by all 10 fields. Windows: a `Theme.field-border` role (muted at 85%, system text colour under a contrast theme) used by `Field`. **Tests:** `FieldBorderContrastTest` covers every `ThemeBase × AccentColor × amoled × systemDark` combination on background, surface, surfaceVariant and surfaceContainerLow/Container/High (dialogs and sheets). `tests/field_contrast.rs` covers 7 theme variants × 3 surfaces. Negative controls: alpha 0.4 on Compose failed (about 1.7:1); the old `outline` at 75% on Windows failed (1.17–1.32:1). Both restored. 85% rather than the web's 75%: Compose dialogs sit on `surfaceContainerHigh`, and the light theme needs the extra margin there |
| UX27-16 | P3 | Source-confirmed | **Android's "notifications off" notice named a switch but didn't lead to it** (BL-05). After saving a reminder with notifications off, the snackbar said "Enable notifications to receive reminders", with no action. After a permanent denial Android never shows the permission dialog again, so the user had to find the setting alone. The message also didn't say the reminder *was* saved. | `EditorScreen.kt` `scheduleReminderIfAllowed`; `strings.xml` `reminder_permission_denied` | **Fixed**: the snackbar now reads "Reminder saved, but notifications are off for Notelikeus, so it won't ring". It is `Long`, dismissible, and has a **Settings** action that opens `ACTION_APP_NOTIFICATION_SETTINGS` for this package, falling back to the app details page where a vendor build lacks it (`rememberNotificationSettingsOpener`, an `expect`/`actual`; desktop returns `null`, so no action is shown there). `NotificationSettingsOpenerTest` (Robolectric, 3 tests): the intents name this package, and an application context gets `FLAG_ACTIVITY_NEW_TASK`. Negative control: without the flag, 1 of 3 failed, then restored. Not run on a device |

Checked and already sound (no change): autosave states in the editor ("Not saved yet" → "Saving…" →
"Saved on this device • time"), the editor focusing the body on a new note, the guest empty state
("Stored locally in this browser. Sign in anytime to sync across devices."), and the reminder dialog's
best-effort delivery note.

## B. Changes

| File | Change |
|---|---|
| `web/src/screens/AuthScreen.tsx` | Guest-first gate (UX27-01, -03), a single sign-in screen (UX27-02), feature copy (UX27-04) |
| `web/src/components/auth/EmailCodeSignIn.tsx` | `sendVariant` prop: outline "Send code" when it is not the primary action. The code step stays primary |
| `web/src/lib/reminders/reminderScheduler.ts` | `NotificationPermissionState`, `notificationPermissionState()` |
| `web/src/lib/reminders/reminderPermissionCopy.ts` (new) | Shared blocked, unsupported and "will ask" copy |
| `web/src/components/editor/ReminderPickerDialog.tsx` | Notice before a time is chosen; disabled set paths (UX27-05, -06) |
| `web/src/components/editor/EditorOptionsSheet.tsx` | Same as the dialog for the sheet; focus styles (UX27-05, -07) |
| `web/src/hooks/useNoteEditor.ts` | Unsupported vs blocked fallback toast (UX27-06) |
| `web/src/components/notes/NoteCard.tsx` | Default card border at the design-system outline (UX27-08) |
| `web/src/components/editor/ReminderPickerDialog.test.tsx` | Permission injected; 4 new tests (denied, unsupported, Remove still enabled, "will ask") |

Second batch (BL-02):

| File | Change |
|---|---|
| `composeApp/src/commonMain/.../ui/editor/EditorScreen.kt` | `ReminderDialog` `delivery` parameter (default `Exact`, so existing callers and tests are unchanged); `reminderDeliveryNote()`; the editor passes `viewModel.reminderDelivery()` |
| `composeApp/src/commonMain/composeResources/values/strings.xml` | `reminder_delivery_note_blocked`, `_approximate`, `_while_running` |
| `composeApp/src/desktopTest/.../ui/editor/ReminderDialogTest.kt` | 4 tests: mapping, Blocked shown with presets still working, Approximate shown, Exact shows nothing |
| `desktop-rust/crates/nlk-native/src/view.rs` | `reminder_delivery_note`, `reminder_set_message` and a unit test |
| `desktop-rust/crates/nlk-native/src/controller.rs` | Sets the note in `open_reminder`; the toast in `set_reminder` uses the new message. This file already had uncommitted changes from the other stream, in other functions; these two edits do not overlap them |
| `desktop-rust/crates/nlk-native/ui/app.slint` | `reminder-delivery-note` property and its `Text` in the reminder dialog |

Not touched: data model, persistence, sync, encryption, backup formats, the auth backend.

## C. Verification

| Check | Result |
|---|---|
| `npx tsc -b --noEmit` | Pass |
| `npx oxlint` | Exit 0. Warnings only, all `no-map-spread` in files this pass did not change |
| `npm test` (tooling + vitest) | **1561 passed** (192 files) after the first batch; **1571 passed** after BL-07 (+9 field-border cases, +1 alpha guard) |
| `themeContrast.test.ts` negative control | With the alpha set to 0.4: **9 failed as intended** (about 1.7–2.0:1), then restored |
| `ReminderPickerDialog.test.tsx` negative control | With `blocked` forced to `false`, the 2 permission tests **failed as intended**; the file was then restored from a copy |
| `AuthScreen.test.tsx` | 14 passed |
| Audit UI suite (`dialog-a11y`, `reflow`, `palette-contrast`, `touch-targets`, `typography`) | See §C.1 |
| Compose: `gradlew :composeApp:desktopTest --tests …ReminderDialogTest --tests …ReminderTimePickerPaletteTest` | **13 passed** (11 + 2), from the JUnit XML this run wrote |
| Compose negative control | With Blocked mapped to `null`: **2 of 11 failed as intended**; the file was then restored from a copy |
| `gradlew :composeApp:compileDebugKotlinAndroid` | Pass |
| `gradlew :composeApp:detekt` | **Fails, 12 issues, none in files this pass changed**: all are in the other stream's uncommitted Guest Library / epoch files (`GuestLibrary*.kt`, `DatabaseMigrations.kt`, `DatasetEpochAuthority.kt`, `DesktopPendingSyncStore.kt`). Max line length and missing final newlines |
| `cargo fmt --all -- --check` | Pass |
| `cargo test -p nlk-native` | Pass: 36 unit (incl. `reminder_copy_says_reminders_need_the_app_running`), `live` 2, `screens` 1, `ui` 1 |
| `cargo clippy -p nlk-native --all-targets` | No warnings |
| BL-08: `gradlew :composeApp:desktopTest` (full) + `compileDebugKotlinAndroid` | Android compile passes. 1106 tests, 4 skipped, **2 failed in the full run**: both in `SignInGateUiTest`, as 1-minute `UncompletedCoroutinesError` timeouts, while a parallel `cargo` build loaded the machine. Re-run alone, **2/2 passed**. Logged as load-sensitive, not caused by the colour change |
| BL-08: `cargo test -p nlk-native` | Pass: unit 36, `field_contrast` 1, `live` 2, `screens` 1, `ui` 1 |
| BL-08: `cargo fmt --check`, `cargo clippy -p nlk-native --all-targets` | Pass, no warnings |
| BL-05: `gradlew :composeApp:testDebugUnitTest --tests …NotificationSettingsOpenerTest`, `desktopTest --tests …ReminderDialogTest`, `compileKotlinDesktop` | 3/3, 11/11, compile passes. `detekt`: the same 12 pre-existing issues, none in files this pass changed |
| BL-03: `vitest run src/components/layout`; `playwright test` keyboard-scope, sort-order, backup-roundtrip, bundle-import, web-density, document-workspace (fresh e2e build) | 48 passed; **51 passed, 5 skipped** (desktop-only or mobile-only cases, skipped by the specs). Not run: `sync-status`, `note-lifecycle`, `capture-review-screenshots`, which need a local Supabase stack |
| Runtime | Vite dev server in e2e mode, browser pane at 1024×768 CSS px, dark theme, guest mode. Checked the gate, first note, autosave states, the blocked reminder dialog and the card edge |

### C.1 Audit UI suite

`dialog-a11y`, `reflow`, `palette-contrast`, `touch-targets` and `typography`, across 4 locale/viewport
projects, against a fresh `vite build --mode e2e`.

| Run | Build includes | Result |
|---|---|---|
| 1 | Machine had no Playwright browser | **Not run**: all 172 stopped at browser launch (`chromium_headless_shell-1254` missing). `npx playwright install chromium` fixed it |
| 2 | UX27-01 to UX27-12 | **172 passed** (3.8 min) |
| 3 | Plus UX27-13 and UX27-14 (field borders) | **172 passed** (3.9 min) |
| 4 | Plus UX27-09 rename and the 85% field border (BL-09) | **172 passed** (3.5 min); `npm test` 1571 passed |

### Not verified

- Gate at phone widths (BL-04, done): 320×640 and 360×740 light, 390×844 and 430×932 dark. At each
  width `scrollWidth` equals the viewport, every control is inset 24px on both sides, and the primary
  button ends at 248px, above the fold. In this pane, screenshots at device pixel ratio 2 crop the right
  edge, so layout was judged from the measured boxes, not from those images.
- The e2e specs that click "Continue without an account" were not all re-run. The button keeps its
  accessible name, so their selectors still match.
- Screen readers (NVDA, Narrator, TalkBack, VoiceOver) were not run. The new notice uses `role="alert"`
  and `aria-describedby`, checked in the DOM only.
- The new Android and Windows dialog notes were not seen on a device or in a rendered frame. They are
  asserted in the Compose test tree and by unit tests only. Not checked: a phone in landscape (the
  dialog scrolls), and Windows at 640×480.
- Android and Windows onboarding were not changed: on Android, signing in still uploads local notes
  without asking (`docs/GUEST_ADOPTION.md`, BL-01).

## D. Backlog (next, highest value first)

| ID | Sev | Platform | Item | Acceptance |
|---|---|---|---|---|
| BL-01 | P1 | Android | Guest-notes consent at sign-in (GUEST_ADOPTION contract, R-4). Already in progress in the working tree | The contract's 6 points, with the Kotlin tests listed there |
| ~~BL-02~~ | P2 | Android, Windows | Reminder delivery said at the point of creation | **Done**: UX27-11, UX27-12 |
| ~~BL-05~~ | P3 | Android | Settings action on the Blocked snackbar | **Done**: UX27-16 |
| ~~BL-06~~ | P2 | Web | Run the audit UI suite against this pass | **Done**: §C.1 |
| ~~BL-03~~ | P3 | Web | Rename the avatar button | **Done**: UX27-09 |
| ~~BL-04~~ | P2 | Web | Gate at 320–430px in both themes | **Done**: no overflow; field contrast fixed (UX27-13). Adding `web-gate-*` to the capture spec is still open |
| ~~BL-07~~ | P1 | Web | Shared field style at ≥3:1 | **Done**: UX27-14. Asserted at the token level in `themeContrast.test.ts` (all theme blocks), not in `palette-contrast.spec.ts` |
| ~~BL-08~~ | P2 | Android, Windows | Text-field boundaries at ≥3:1 | **Done**: UX27-15 |
| ~~BL-09~~ | P3 | All | One field-border value | **Done**: muted at **85%** on all three clients (the web moved from 75%). Web ratios now 4.13 (light) to 5.75:1. Rule added to `docs/design/DESIGN_SYSTEM.md` §4 "Text-field borders", naming the three implementations, their tests and the exemptions (search pill, inline fields) |

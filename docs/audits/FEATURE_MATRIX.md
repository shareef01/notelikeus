# Cross-platform feature matrix audit

> **Historical snapshot (2026-12-01).** This matrix predates v2.10, when the Kotlin Compose MSI
> was retired and the Rust client became the only Windows release; the "Still shipped" note below
> and the guest-adoption row are no longer current. See
> [`docs/PLATFORM_FEATURES.md`](../../PLATFORM_FEATURES.md) (re-verified 2026-12-20) and
> [`docs/audits/2026-12-20/`](../2026-12-20/).

Follows `PRODUCT_POLISH_AUDIT.md` §7, item 6. This pass checked every row of
[`docs/PLATFORM_FEATURES.md`](../PLATFORM_FEATURES.md) against the code of each shipped client, added
the features that exist but were not listed, and corrected the claims that were wrong. The clients:

- **Android**: `composeApp` (shared Kotlin, `commonMain` + `androidMain`) and `androidApp`.
- **Windows (Rust)**: `desktop-rust` (`notelikeus-core`, `notelikeus-app`, `nlk-native`).
- **Windows (Compose MSI)**: `composeApp` `desktopMain`. Still shipped: `desktop.yml` packages it as
  `Notelikeus-<version>.msi` and attaches it to releases (v2.6.0 to v2.7.0 carry one; v2.8.0 has none
  yet, because the run is manual). So it is included as its own column.
- **Web PWA**: `web`.

Severity, as in the other audits: **P0** data loss or corruption · **P1** major functional failure ·
**P2** wrong but recoverable behaviour, or a parity gap with no loss · **P3** polish or hardening.

No production data or accounts were touched, and nothing was installed on a device.

---

## 1. Method

1. Every row of the old table, and every feature the README, the UI and the settings screens name, was
   traced to a code path in each client: the UI entry point (Slint callback, Compose screen, React
   component), the service or repository call behind it, and the platform integration where there is
   one (manifest, service worker, tray, Keystore, DPAPI).
2. Each claim was then tied to a test that exercises it, named in §3. Where there is no test, the cell
   says **code** and names the code path. Shared behaviour (query parser, sync scenarios, backup
   fixtures, colours, theme tokens) is pinned by the vectors in `contracts/`, which all three code
   bases test.
3. Kotlin UI in `commonMain` is the same code on Android and the Compose desktop build, so a feature
   there counts for both unless a platform `actual`, `AppConfig` flag or `desktopMain` stub changes it
   (for example `AppConfig.supportsAppLock = false` and `DesktopWidgetManager`, a no-op, on desktop).
4. Release assets were read with `gh release view` to settle which Windows build users download.
5. A gap that was small and clearly a bug was fixed in its own PR with a test. Larger gaps and product
   choices are listed as findings with a recommendation.

Sign-out is described as ending this device's session only on every platform: Windows (Rust) and the
Kotlin clients call GoTrue `logout?scope=local` since SEC-01 (#526, #527), and web moves to the same
scope with SEC-07.

---

## 2. Findings

| ID | Sev | Platform | File | Root cause | Reproduction | Fix or recommendation | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| FM-01 | P2 | Windows (Rust) | `notelikeus-app/src/service.rs` (`has_pending_reminders`), `nlk-native/src/controller.rs` (`on_window_close_requested`) | **Closing the window never quit the app once any note had a past reminder.** The close handler hides to the tray while `has_pending_reminders()` is true, which counted every reminder in Notes. A reminder stays on its note after it fires (the card shows it as overdue), and one synced from another device may already be past, so after the first reminder ever fired the app stayed in the tray on every close. | Set a reminder a minute ahead, let it fire, close the window: the app keeps running in the tray, and does so on every later close. | `has_pending_reminders(now)` counts only reminders after `now`; the close handler passes the current time. | `only_a_reminder_still_to_come_keeps_the_app_in_the_tray` (`notelikeus-app`): no reminder, due later, due now, already fired, archived. **Negative control:** with the old rule (any reminder counts) the test fails at `service.rs:1926`, the first assertion on a reminder that is no longer to come. | **Fixed** ([#539](https://github.com/shareef01/notelikeus/pull/539)) |
| FM-02 | P2 | Windows | `docs/PLATFORM_FEATURES.md`, `.github/workflows/desktop.yml` | **The Windows column described the Rust client, but the Windows download is the Compose build.** Every release with a Windows asset carries `Notelikeus-<version>.msi` from `composeApp`; the Rust client has no release artefact and is built from source. The two differ (per-note windows, reminder catch-up, multi-select, manual reorder, encryption scheme). | `gh release view v2.7.0`: only the APK, AAB and the Compose MSI. | Doc now has a column for each Windows app and says which one the release ships. **Recommendation:** decide which Windows client is the product, then either release the Rust build (and retire the Compose MSI) or say on the README download link that the MSI is the Compose app. | Release assets; workflow files. | **Decided 2026-12-02: release the Rust build.** `desktop-rust.yml` has a manual `release` job that attaches the Rust zip to an existing release (first usable tag: v2.9.0); the Compose MSI still ships alongside |
| FM-03 | P3 | Windows (Rust) | `nlk-native/src/controller.rs` (`schedule_reminders`) | **Reminders missed while the app was closed are never shown.** On the first scheduling pass after launch, every reminder already due is marked as delivered without a notification. Android shows missed reminders after a reboot (`ReminderBootReceiver`), the Compose desktop build shows them at the next launch and clears them (`DesktopReminderManager.restoreScheduledReminders`), and the web worker catches up on its next wake. The Rust client does not clear a reminder after it fires, so showing past ones at launch would repeat them at every launch: a real fix needs the clear-and-sync step the Kotlin client has. | Set a reminder, quit from the tray, start the app after the time: no notification. | **Recommendation:** at launch, show one notification for reminders that came due while the app was closed and clear them through the normal edit path so the clear syncs, as `DesktopReminderManager` does. Product decision first: whether a fired reminder stays on the note (Rust, web) or is cleared (Kotlin catch-up). | Code review. | Open |
| FM-04 | P3 | Windows (Rust) | `nlk-native/ui/app.slint` (sort strip), `notelikeus-app/src/service.rs` (`SortOrder::Manual`) | **"Manual" sort is offered, but nothing on this client can change the manual order.** There is no drag, no Move up / Move down, and no service call that writes `position`. Manual order shows the positions set on other devices; every note created here takes position 0 (`Note::new`), so they sort among themselves by date. | Choose Manual: no way to move a card. | **Recommendation:** add Move up / Move down to the card menu and keyboard (as the web does for its non-list layouts), writing `position` through the normal edit path; or rename the option until then. | Code review: no `position` writer in `NotesService`. | Open |
| FM-05 | P3 | Windows (Rust) | `nlk-native` | **No multi-select.** Android, the Compose build and the web can select several notes to archive, trash or delete them in one action. | — | **Recommendation:** add selection with Ctrl/Shift-click and a selection bar, reusing the existing single-note service calls. | Code review. | Open |
| FM-06 | P3 | Windows (Rust) | `nlk-native` | **No way to share or copy a note's text.** Android uses the share sheet, the Compose build copies to the clipboard with a snackbar, and the web uses Web Share with a clipboard fallback. | — | **Recommendation:** a "Copy note" action in the editor's options, using the formatting the other clients share. | Code review. | Open |
| FM-07 | P3 | Windows (both), Android | `nlk-native/src/controller/pictures.rs`, `composeApp` editor | **Pictures can be added only through the file picker** (and on Android by sharing into the app). The web also takes a pasted or dropped picture (`EditorScreen.pasteAndDrop.test.tsx`). | — | **Recommendation:** accept clipboard images (Ctrl+V) and dropped files in both Windows editors. Low priority. | Code review. | Open |
| FM-08 | P3 | Web | `web/vite.config.ts` (manifest) | **The PWA cannot receive shares.** Android registers `SEND` for text and pictures; the web manifest has no `share_target`. | — | **Recommendation:** optional `share_target` for text, landing in a new note. Low priority, Android-only browsers support it. | Manifest. | Open |
| FM-09 | P3 | All | `docs/PLATFORM_FEATURES.md` | **The old table overstated or blurred several claims.** Sync was described as Supabase Realtime everywhere, but only the web subscribes to Realtime (`supabaseRealtimeSync.ts`); Android syncs after edits, on opening and on reconnecting, Windows (Rust) also every 2 minutes. Web reminders were listed as "Service worker" with no caveat, though a worker cannot wake at an exact time. "Rich text, checklists, labels" and "Images" hid differences listed in FM-04 to FM-08. Guest adoption, search, saved filters, smart views, sort, layouts, archive and trash, themes, diagnostics, cloud wipe, App Functions, tray and PWA install were not listed. | — | Rewritten table, grouped by area, with a row per feature and the differences in the cells. | §3. | **Doc fixed** |

Checked and found consistent with the doc (evidence in §3): offline use without an account, encrypted
local storage on all four, rich text, checklists, labels, pictures placed between paragraphs, archive
and trash, conflict copies and side-by-side review, guest adoption (Windows Rust since SDI-06),
Turnstile on sign-in codes, backups in both formats, account deletion, search operators, saved
filters, smart views, layouts, themes, diagnostics, biometric lock, widget and App Functions on
Android only. No client deletes trash automatically, so the doc says so instead of implying it.

---

## 3. Evidence matrix

**T** = test (named) · **code** = code path (named), no test found · **—** = not available (the
reason is in the doc or §2). Kotlin tests in `commonTest` cover Android and the Compose build alike;
"A" or "D" marks a test that runs on one only.

| Feature | Android | Windows (Rust) | Windows (Compose MSI) | Web |
|---|---|---|---|---|
| Offline without an account | T `LocalAccountIsolatorTest` (guest library kept) | T `ui.rs::the_native_window_end_to_end` | as Android | T `bootstrap.test.ts` |
| Encrypted local storage | code `DatabaseKeyManager` (Keystore), `AndroidAttachmentBytesProtector` | T `store.rs` tests, `one_accounts_file_does_not_open_as_another_account` | code `DesktopDatabaseKeyManager`, `Dpapi.kt`; CI `desktop.yml` Windows job | T `notesSealing.test.ts`, `notesBytesCodec.test.ts`, `attachmentBytesCodec.test.ts` |
| Rich text | T `RichTextParserTest`, `RichTextToolbarKeyboardTest` | T `ui.rs::markdown_formatting_and_safe_href_validation` | as Android | T `RichTextToolbar.test.tsx` |
| Checklists | T `ChecklistSemanticsTest` | T `ui.rs::checklists`, `dual_content_and_checklist_preserved_across_ui_edits` | as Android | T `ChecklistEditor.test.tsx` |
| Labels | T `LabelNamesTest`, `LabelOrderTest` | T `ui.rs::colours_and_labels` | as Android | T `LabelsScreen.test.tsx` |
| Archive, trash, empty trash | T `EditorArchiveTrashAccountFenceTest` | T `ui.rs::archive_trash_restore_and_empty` | as Android | T `notesStore.test.ts`; code `EmptyTrashDialog.tsx` |
| Pictures, placed in text | T `PositionedNoteBodyTest`, `AttachmentPlacementTest`, `EditorSharedImageTest` (A) | T `ui.rs::pictures_on_notes`, `pictures_between_paragraphs` | code `AttachmentImagePicker.desktop.kt` | T `attachmentPlacementSync.test.ts`, `pendingAttachmentDurability.test.ts`, `EditorScreen.pasteAndDrop.test.tsx` |
| Share / copy text | code `PlatformShare.android.kt` | — (FM-06) | code `PlatformShare.desktop.kt`, `EditorScreen.kt` snackbar | T `shareText.test.ts` |
| Receive shares | code `AndroidManifest.xml` `SEND` text and `image/*`; T `EditorSharedImageTest` | — | — | — (FM-08) |
| Multi-select | T `SelectionDeleteTest` | — (FM-05) | as Android | T `SelectionBar.test.tsx` |
| Search operators | T `QueryParserContractTest` (`contracts/query`) | T `tests/query.rs`, `search_uses_operators_and_saved_filters_survive_a_restart` | as Android | T `noteQueryParser.contract.test.ts`, `searchOperators.test.ts` |
| Saved filters, smart views | T `SavedFilterStorageTest`, `SmartViewTest` | T `ui.rs::search_views_and_saved_filters` | as Android | T `savedFilters.test.ts`, `SideDrawer.test.tsx` |
| Sort | T `MainViewModelTest` | T `ui.rs::pinned_others_sections_and_sort_orders` | as Android | T `SortSheet.test.tsx` |
| Manual reorder | T `NoteReorderSemanticsTest` | — (FM-04) | as Android | T `NoteStaggeredGrid.test.tsx` |
| Layouts | T `NoteViewModeTest`; code `ViewModeMenu.kt` (list, grid, compact) | T `ui.rs::appearance_density_sort_and_sidebar_persistence` | as Android | code `ViewModeToggle.tsx` (list, grid, compact) |
| Reminders | T `ReminderSchedulerTest` (A), `ReminderDialogTest`; code `ReminderBootReceiver` (catch-up) | T `only_a_reminder_still_to_come_keeps_the_app_in_the_tray` (FM-01); code `deliver_due_reminders` | T `DesktopReminderManagerTrayTest` (D) | T `swReminderManager.test.ts`, `ReminderPickerDialog.test.tsx` |
| Sync timing | code `CloudSyncController` (foreground, reconnect), `CloudNoteSyncCoordinator` (WorkManager) | code `controller/account.rs` (`SYNC_EVERY` 120 s, `after_change`) | code `DesktopSyncCoordinator` (backoff), `App.kt` resume; no `NetworkMonitor` on desktop, so no reconnect pull | code `supabaseRealtimeSync.ts`, `useOnlineStatus.ts` |
| Conflict review | T `ConflictReviewTest`, `ConflictReviewDialogUiTest` | T `a_conflict_review_keeps_one_version_or_both...`, `ui.rs::reviewing_a_conflicted_copy` | as Android | T `ConflictReviewDialog.test.tsx` |
| Guest adoption | T `LocalAccountIsolatorTest`, `AttachmentDeleteGuestAdoptionIdentityTest` | T `signing_in_from_guest_moves_the_guest_notes...` (SDI-06) | as Android | T `adoptGuestNotes.test.ts`, `guestAdoptionCleanup.test.ts` |
| Turnstile | code `AndroidCaptchaTokenProvider` (WebView) | code `notelikeus-core/src/captcha.rs` (loopback) | code `LoopbackCaptchaTokenProvider` | code `TurnstileWidget.tsx` |
| Sign out (this device) | T `SupabaseSignOutRevokeTest` | T `signing_out_ends_the_session_on_the_server`, `signing_out_offline_still_signs_out_here` | as Android | T `SignOutDialog.test.tsx`; scope per SEC-07 |
| Cloud wipe and re-upload | code `CloudSyncController`, `MainDialogs.kt` | T `ui.rs::cloud_wipe_banner_and_modal_shortcut_gating` | as Android | T `CloudWipeNotice.test.tsx` |
| Account deletion | T `CloudSyncControllerDeleteAccountTest` | code `service/settings.rs::delete_account`, `http.rs`; server side by `account-deletion-e2e.yml` | as Android | T `DeleteAccountDialog.test.tsx`; e2e `account-deletion-e2e.yml` |
| Backups (`.nlkbak`, `.json`) | T `NoteBackupImporterTest` (A) | T `backup.rs::v4_kotlin_and_web_bundles_import_and_round_trip`, `zip_bombs_and_malformed_v4_manifests_are_refused`, `tests/contracts.rs` | T `BackupBundleCodecTest`, `BackupBundleTransferTest` (D) | T `exportBackup.test.ts`, `importBackup.test.ts`, `backupBundle.test.ts` |
| Themes | T `ThemeTokensContractTest` | T `ui.rs::appearance_density_sort_and_sidebar_persistence`, `a_windows_contrast_theme_replaces_the_palette` | as Android | T `themeTokens.test.ts`, `ThemeApplier.test.ts` |
| Diagnostics | T `DiagnosticsReportTest` | T `ui.rs::diagnostics_dialog_and_non_leak_check` | as Android | code `DiagnosticsDialog.tsx`, `collectDiagnostics.ts` |
| Biometric app lock | code `MainActivity.showBiometricPrompt`; T `MainViewModelTest` (A) | — | — (`AppConfig.supportsAppLock = false`) | — |
| Widget | code `NoteWidget.kt` (Glance); T `WidgetThemeParityTest` | — | — (`DesktopWidgetManager` no-op) | — |
| App Functions | T `NoteAppFunctionsTest` | — | — | — |
| Tray, single instance | — | code `instance.rs`, `win_notify.rs` | code `MainWindowTray.kt`, `SingleInstance.kt` | — |
| PWA install, "New note" shortcut | — | — | — | code `vite.config.ts` manifest, `InstallPrompt.tsx` |

---

## 4. Changed files

| File | Purpose |
|---|---|
| `docs/PLATFORM_FEATURES.md` | Rewritten against the code: two Windows columns, grouped tables, the features that were missing, differences stated in the cells |
| `docs/audits/FEATURE_MATRIX.md` | This report |
| `desktop-rust/crates/notelikeus-app/src/service.rs`, `nlk-native/src/controller.rs` | FM-01, in its own PR |

## 5. Not covered

- Nothing was run on a phone or in the emulator; Android claims rest on code and JVM tests. The
  widget, App Functions and BiometricPrompt have no instrumented test here.
- The Compose MSI was not installed; its claims rest on `commonMain`/`desktopMain` code and the
  desktop JVM tests.
- iOS Safari's PWA limits (notifications only for an installed app) were not checked.

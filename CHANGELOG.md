# Changelog

All notable changes to Notelikeus are documented here.

## [Unreleased]

### Fixed

- **Android release logs name the error again.** Release builds shortened exception class names, so
  a log line that should read `SupabaseTransportException` read `ev4`. Exception names are now kept.
- **Windows app: reminders missed while it was closed are shown at the next start.** They were marked
  as delivered before the window that shows the notification existed, so they never appeared.
- **Windows app: a due reminder no longer retries a failed save without a pause.** It waits for the
  next check, up to a minute later, instead of keeping the window busy.

## [2.10.3] — 2026-12-21

### Security & Hardening

- **Web reminder ownership concurrency & opaque handoff (`P4-SEC-001-A` / `P4-SEC-001-B`):**
  - Separated authoritative cross-tab owner transitions (`SET_REMINDER_OWNER`, serialized via a
    dedicated IndexedDB `owner_state` `readwrite` transaction with strictly monotonic `generation`)
    from ordinary `SYNC_REMINDERS` (which never changes owner and rejects stale, future, or
    equal-generation conflicting-owner messages). `SwReminderManager` prunes departing-owner and
    legacy ownerless reminders *before* `fireDue`, discards delayed timer callbacks from departed
    owners, and serializes displayed-notification cleanup strictly *after* sync completion.
  - Existing-window `notificationclick` delivers `{ type: 'OPEN_NOTE', noteId, ownerKey }` via
    same-origin `postMessage` without touching the URL; cold-start navigation uses an atomic
    single-use, 2-minute TTL, opaque IndexedDB handoff token (`/?reminder=<hex>`, `get`+`delete`
    in one `readwrite` transaction with bounded expired-entry cleanup) so neither the raw Supabase
    user UUID nor the note ID appears in URLs, browser history, or edge logs.
- **Android diagnostic sanitization (`P4-SEC-002`):**
  - Eliminated all remaining 21 direct `android.util.Log.*(..., error)` throwable calls in
    `composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/` (including
    `AndroidSupabaseSessionPersistence`, `DatabaseKeyManager`, `PlaintextDatabaseMigrator`,
    `LegacyPassphraseStore`, `SqlCipherRawKey`, `PassphraseKeyStore`, `ReminderBootReceiver`,
    `ReminderReceiver`), replaced unsafe `BackupExportResult.Error` interpolation in
    `MainActivity.kt:253`, removed raw `expectedUid` logging in `SyncWorker.kt:58`, and added a
    regression invariant in `AppLogSanitizationTest` blocking direct raw-throwable `android.util.Log`
    calls in Android production sources.
- **Release metadata:** Prepared Web `2.10.3` and Android prerelease `2.10.3-beta.1` (`versionCode 27`);
  `v2.10.1` remains Latest stable and no Windows release is published.

## [2.10.2] — 2026-12-20

### Released

- **Web production 2.10.2** and **Android beta 2.10.2-beta.1** (versionCode 26). The Android build
  is published as a GitHub **pre-release**; it is not the stable Android release, and no Windows
  release is made from this version. `v2.10.1` remains the latest stable release on GitHub until a
  stable 2.10.2 tag is published.
- Android beta release notes: signed release APK + AAB with SHA-256 sidecars and build-provenance
  attestations; guest notes now prompt before adoption (Import / Keep separate / Not now); sign-out
  sweeps departing alarms and notifications; cloud failure text is localized and logcat carries
  only a bounded class chain; debug-only cleartext QA config never enters release builds.

### Changed

- **Android release hardening.**
  - The guest-adoption prompt is now actually reachable after sign-in: `MainViewModel` resolved
    `GuestAdoptionManager` through Koin while Android registers `GuestAdoptionController`, so the
    offer was silently `null` (guest notes parked/hidden, sync blocked). It now resolves the
    registered controller (P4-QA-001), with a wiring regression test.
  - After sign-out, restored guest notes appear as soon as the guest-adoption gate opens instead of
    waiting for another write or a relaunch (P4-QA-002).
  - The two pre-existing detekt findings are resolved (`ReminderDeliveryGate` parameter list and
    `GuestAdoptionCoordinator.resolveLegacyPending` length), so `:composeApp:detekt` is clean.
  - Beta/prerelease tags (`vX.Y.Z-beta.N` / `-rc.N`) now publish as GitHub pre-releases instead of
    the stable "Latest" release.
- **Phase 4 release-gate closure and hardening.**
  - The web sign-in gate now shows deleted-account cleanup status and an actionable **Retry**
    (pending/running inline status; failure inline alert with exact copy; success shown once), and
    mounts `ToastHost` on the gate so a resumed cleanup on reload is visible (QA3-03 / G-P3-03).
  - Android: the departing account's pending alarm/notification cleanup is swept at the end of
    every guest/account transition (`finishTransition`), `failureDiagnostic` logcat output is
    limited to a bounded class chain with no raw throwable/message/path/token, and the debug-only
    cleartext network security config is restricted to four local QA hosts (release/benchmark
    manifests carry neither config nor `usesCleartextTraffic`) — closes QA3-02, G-P3-02, G-P3-05.
  - Rust/Slint: the notes view reserves an 88 px FAB-safe right gutter (112 px combined inset in
    column math, including list density; bottom padding 24 px in notes) so the New note FAB no
    longer covers card timestamps/details at 640×480 and other reviewed sizes; covered by the new
    headless `fab_geometry` regression test (D-12).
  - CI: Wrangler is pinned exactly to `4.173.1` (root package/lock, `wranglerVersion` on all four
    actions, `npx --no-install` everywhere); `rust-toolchain.toml` pins Rust `1.100.0`; the Rust
    `release` job requires `test` + `audit` success, checks out the release tag, and attests the
    zip + `.sha256` + `.cdx.json`; Android tag releases generate/attest `.sha256` sidecars; the two
    app live tests run in `native-live` with a strict no-skip guard. Workflow invariants 28/28.
  - Backend rollout gap closed by rehearsal: clean 45-migration old DB, old/new Worker on old DB
    (11/11 each, one-time fallback warning), real Worker-first `migration up` to 47, old Worker
    refused on migrated DB (403/no row/R2 orphan), reversal → new-Worker fallback 11/11 + old
    Worker 11/11, recovery to 47/trusted, pgTAP 47/614 clean+dirty, OBS-6 negative controls.
  - WebKit/mobile-Safari (Playwright WebKit 27.2) and real Edge 155/mobile-edge were run in user
    space for accessibility labels + gate-notice runtime (each 18 passed/4 skipped and 17/17);
    no real Safari/iOS, system Edge channel, physical device or screen reader was used.
  - Windows runtime remains **NOT QUALIFIED/BLOCKED** (no Windows host); D-12 visual/DPI pass on
    real Windows still required. Phase 4 reports live under `docs/audits/2026-12-20-phase4/` and
    the release verdict remains **HOLD** pending owner decisions (Android release prerequisites,
    detekt disposition, backend production rollout, Windows qualification, SBOM/approval/tag
    protection, and two Low pre-existing residuals).

### Changed (earlier Phase 3 entries)
- **Android reminders and their notifications/deep links are bound to the owner that armed them.**
  A departing account's alarm/notification can no longer open another owner's note that reuses the
  same id; pending departures are recorded durably and swept before the library is exposed or on
  the next start. Unbound reminders/widgets created before this upgrade fail closed once owner
  binding is active (one-time caveat; active reminders re-arm at launch/boot; delivery/catch-up
  semantics unchanged). Cloud failure messages are now localized actionable text instead of raw
  exceptions/paths/tokens. See `docs/audits/2026-12-20-phase3/ANDROID_RUNTIME_QUALIFICATION.md`.
- **CI workflow invariants are tested, and two release guards were closed.** The required CodeQL
  `Analyze (java-kotlin)` check can no longer pass skipped when the change filter fails; Worker dev
  types in the attachments lock resolve `@types/node` 24.19.5 on Node 24; a 24-test invariant suite
  executes the workflows' own path filters/gates and is wired into the Web build. Open release
  decisions (Wrangler pin, Rust release needs/toolchain, SBOM/attestation/approval) are recorded in
  `docs/audits/2026-12-20-phase3/CI_SUPPLY_CHAIN_REVIEW.md`.
- **Android asks what to do with guest notes at sign-in.** Signing in no longer uploads the device's
  guest notes and staged pictures to whichever account signs in. The account opens with its own
  notes while the guest library is parked locally, and a dialog offers **Import guest notes**,
  **Keep separate** or **Not now** (the safe default for Back, Escape and dismissal). Import copies
  notes, labels, checklists, reminders and pictures as new account notes in one local transaction;
  Keep separate leaves them on the device only; Not now asks again next time. A decision is
  remembered per account and guest set, and interrupted park/restore/switch transitions recover
  from durable intent. See [GUEST_ADOPTION.md](docs/GUEST_ADOPTION.md).
- **The web editor's formatting toolbar sits above the note instead of covering it.** The toolbar
  is now its own row between the header and the scrolling writing area, so no line can scroll
  behind it at 320, 390, 640, 1280 or 1440 px, in light, dark, AMOLED or forced-colors themes. The
  six controls stay on one row at 320 px. Also on the web: the card preview collapses blank lines,
  the Compact view is named for what it does, Archive/Trash are named on phones, empty notes no
  longer stretch to push the checklist cue below the fold, and several small controls have 44 px
  touch targets.
- **The legacy Kotlin Windows desktop app is frozen and unsupported** (ARCH-01 recommendation;
  owner approval still required for removing its target and CI checks). The Rust client remains the
  supported Windows app. The current Compose 1.13.0 / Material3 1.12.0-alpha03 pairing is recorded
  as a known mismatch in `gradle/libs.versions.toml` and `docs/DECISIONS.md`; no version was bumped
  without cached artifacts and verification checksums.
- **Arabic and other right-to-left notes align to their content on every client.** The Windows app
  now aligns note titles, previews, checklist rows, the editor and conflict review from the text's
  first strong character, like the web and Android. Android and the web already did; Android also
  keeps per-line mixed direction, while Slint aligns each field or block as one unit.
- **Android reminder alarms follow synced notes.** A future reminder set on another device is
  armed after a download and at launch; an alarm for a note that was deleted, archived, trashed,
  cleared or postponed no longer shows a reminder. A reminder whose time passed while the app was
  stopped is not replayed by this path (delivery-state semantics remain open, AND-R2/AND-R3).
- **The Windows black theme is called "Pure black"**, matching Android and the web.
- **One sign-in row in web Settings.** "Sign in" and "Create account" opened the same email-code
  flow and promised different things; the row now says "Sign in or create an account".
- **Unpaired conflict copies say "Keep this copy"** on the web, instead of "Keep both" when only
  one version can be identified.
- **The Filters sheet keeps its Show / Save / Clear actions in view** at the smallest phone
  viewport, and phone toasts use the width their message needs instead of half the screen.
- **Creating a note from a search or filtered view clears that narrowing** so the new note is
  visible when the editor closes, and a blocking local database error hides the create and filter
  controls until Reload or Retry succeeds.
- **Selected filters, settings choices, view modes and note-colour swatches remain distinguishable
  in Windows high-contrast (forced-colors) mode.**

### Fixed

- **Web: a deleted account's saved copy is now removed fail-closed and retryably.** Cleanup is
  owner/epoch scoped, hides the deleted library immediately, keeps a durable per-owner marker,
  finishes from the startup sweep even if the deleted session was already revoked or another
  account is active, and never signs out another tab's account. A failure shows a recoverable
  Retry state instead of a spinner or raw `account_deleted` banner; a reload after a failed cleanup
  resumes it.
- **Web: switching accounts and reloading no longer shows the sign-in gate over a valid session.**
  The account-switch wipe cleared the session hint and did not restore it; it is now restored for
  the signed-in account.
- **Web: a first-visit tab now picks up a newly activated service worker.** It reloads once on
  controller change after its draft is saved (returning tabs, repeated updates, multi-tab, offline
  and failed-update recovery covered; no reload loop).
- **Web: the labels manager no longer crashes Firefox during an axe scan.** The row uses an
  `aria-label` containing both visible texts (preserving Label in Name) instead of an
  `aria-labelledby` pair on generated ids; Firefox/mobile-Firefox axe now completes with zero
  violations and accessibility coverage is retained (no waiver).
- **Android: reminder delivery and notification taps are owner-checked.** Stale/legacy unbound
  reminders cannot open a current owner's same-id note, and current-owner reminders/widgets keep
  working; departing alarms/notifications are cancelled by owner.
- **A failed Android save no longer loses the Retry/Discard prompt.** The prompt was keyed on the
  same flag that Retry/Discard cleared, so the Discard choice could disappear before it could be
  answered and Back never left the editor. Prompt handling is now event-keyed, Discard has its own
  one-time navigation guard, and a write landing from the bottom bar closes the prompt.
- **A failed Android sign-out cleanup is reported instead of crashing.** If local isolation fails
  after the session has ended, the screen still leaves the account, says cleanup is pending, hides
  the old library, and finishes from the durable marker on the next start.
- **A device that reloads after its account was deleted elsewhere now signs out and clears its
  copy immediately**, instead of showing the deleted account's notes until a tab refocus or online
  event. The raw `account_deleted:` server message is no longer shown as a sync error.
- **Attachment metadata, size and MIME type are now written only by the Worker.** The database
  finalizer rejects direct user-token calls; the Worker sends the real byte count and normalised
  content type from a service-role-only RPC, preserving the note-write/quota lock order and all
  provisional/commit/quota rules. Finalize-vs-delete and concurrent-quota races now run in CI, and
  `pull_changes` normalises null/short page limits. Worker-first rollout, service-role precondition
  and rollback order are in [DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md).
- **Enter in a note title no longer sends the first keystrokes of the body back into the title**
  (web). Focus now moves to the body synchronously; before, the first key could land in the title
  or split the text between the two fields.
- **`[] ` starts a checklist only in an empty note** (web), matching Android: the trigger is cleared
  so it does not become an item, and typing in a written note stays text. Choosing `+ Add
  checklist`, the toolbar's Checklist button, `Convert to text`, or removing the last item now
  leaves focus in the right field, so typing is not dropped.
- **`__bold__` is read as bold on the web**, as it already was on Android and Windows; it no longer
  leaves underscores in card previews or corrupts the italic text after it, and saving keeps the
  formatting.
- **Closing a nested confirmation in Note options returns focus to More options** (web), not
  `<body>`.
- **The labels manager's accessible names include each label's note count** (WCAG 2.5.3), and the
  scrollable sync diagnostics report is reachable by keyboard.
- **A save that had already started is no longer cancelled by the next keystroke, an explicit save
  or Back** (Android), which could insert a new note twice. A pause still starts a pending save.
- **Finalizing an attachment racing a note deletion can no longer leave a live attachment on a
  deleted note** (database). `finalize_note_attachment_put` now takes the per-owner note write lock
  before the quota lock, so deletion and finalization serialize; the stale row could previously
  escape both the orphan sweep and quota cleanup.

### Documentation

- Android guest adoption is now implemented (JVM/Robolectric verified; device qualification and
  exact evidence in [the Phase 2 audit](docs/audits/2026-12-20-phase2/)). The legacy Kotlin Windows
  desktop app was last released in 2.9.0 and remains unsupported; the Rust client is the supported
  Windows app; the Tauri experiment is gone. Historical audit and remediation documents now say
  they are snapshots.

### Android beta limitations (2.10.2-beta.1)

- **Unbound reminders from builds before owner binding fail closed.** Once owner binding is active, a
  reminder/notification/widget intent created by an older build without an owner key is rejected
  until the reminder is re-armed at launch/boot or recreated. This is deliberate privacy behaviour;
  delivery/catch-up semantics (AND-R2/R3) are unchanged.
- **This beta is verified on an emulator and the JVM suite, not on a physical-device/OEM matrix.**
  A clean signed release APK is built and signature-verified in CI; physical-device reminders/widgets
  and an OEM matrix remain follow-ups, alongside the known web-reminder notification binding residual.
- **Windows is not released in this version** (no Windows qualification run); the previous Windows
  release remains available.

## [2.10.1] — 2026-12-15

### Changed

- The backup settings say that exported files are not encrypted (web, Android, Windows).
- Syncing while another device is editing waits briefly before reading the cloud again, instead of retrying at once and giving up (all apps).
- The database function that cleared an account's own deletion record, without telling its other devices, can no longer be called. No released app used it; restoring a note is unaffected (database).

### Fixed

- A tab left open across an update that changed local storage now says to reload, instead of reporting a connection problem or a plain save failure, and fetches the new version (web). The unsaved text can be copied with a button, and Reload is offered; nothing is copied or reloaded for you.
- Reminders of an account signed out while the app was closed are cancelled at the next start (web).

## [2.10.0] — 2026-12-15

### Changed
- **The local database on Android is upgraded on first start, and 2.9.0 cannot open it afterwards.** Export a backup before updating if you may want to go back.
- **Signing in no longer takes guest notes with it unasked** (web): you choose whether to import them or keep them separate.
- **The web app cannot be rolled back** past this release's local database change. Already live.

### Fixed
- **Notes are no longer silently overwritten** between tabs or by a stale editor (web). Conflicting words become a copy.
- **A database key is never replaced automatically** over an encrypted database. Android shows a locked screen with an explicit "Start over" that keeps the old files.
- **A cloud wipe you have not answered keeps blocking uploads and downloads.**
- **A new note with an image now syncs** (web), including one created offline. It used to stay on that device only; notes already stuck sync after the update.
- **Very large lists no longer leave cards blank** after scrolling (web).
- **Sharing an image into the app opens a new note with it** (Android). The image was read and then dropped.

### Known issues
- The older Kotlin desktop app (built from source) does not open an existing library after this upgrade; it reports that the library needs recovery and changes nothing. A database it cannot read at all is still set aside automatically.

### Removed
- **The Windows MSI is no longer released.** The native Windows app (`NotelikeusRust-<version>-x86_64-pc-windows-msvc.zip`) is the only Windows download. To move notes from the MSI, see the 2.9.0 notes.

## [2.9.0] — 2026-12-05

### Added
- **Word count in the Windows editor**, and "2 of 5 done" for a checklist, beside the save status.
- **Tooltips on the Windows app's icon buttons**, with shortcuts where there is one (Bold, Ctrl+B).

### Changed
- **A tidier Windows note workspace.** One bar holds Back, Read, the formatting tools, Reminder, Colour and Pin; Archive and Move to trash are in a More menu, and the duplicate Add image button is gone. The title, labels, text and pictures scroll together, so a long title or a small window no longer squeezes the writing area to a few lines. Header, text and status line share one edge, body text has more line spacing, and labels wrap onto more lines. In a narrow window the formatting tools move to a second row.
- **The Android editor's formatting tools stay at the bottom of the screen**, above the keyboard, instead of scrolling away at the top of a long note. On a narrow phone they scroll sideways.

### Deprecated
- **2.9.0 is the last release with the Windows MSI** (`Notelikeus-<version>.msi`, the older Kotlin desktop app). From 2.10.0 only the native Windows app is released: `NotelikeusRust-<version>-x86_64-pc-windows-msvc.zip`, installed with its `install.ps1`. The new app keeps its own notes, so move them first. If you're signed in, install the new app, sign in and let it sync. If you use the MSI without an account, your notes are only on this PC: in the MSI's settings choose **Export backup from this device**, then in the new app's settings choose **Import** and pick that file.

### Fixed
- **Changing the editor layout on the web (Dock, Full screen, Float) keeps your place.** The cursor jumped to the start and Ctrl+Z could no longer undo what you had just typed.
- **Typing is never lost to a sync.** On Windows, checklist typing during a sync was no longer reverted, and the window no longer freezes while a sync runs and a picture loads. On Android, a new note no longer reopens blank after the app was closed in the background.
- **Back and Escape on the web close a note at once**, instead of waiting for the cloud upload.
- **An edit from another device keeps your cursor where it was**, on the web and Android.
- **Undo and redo for a note's text on Android**, Enter in a checklist row adds the next item, and a removed item can be brought back.
- **Windows keyboard use:** focus returns to where you were after closing a note or dialog; Ctrl+Enter, Ctrl+N and Ctrl+, work from an open note; the window reopens where you left it.
- **A link to a note that isn't there** shows "Note not found" on the web instead of a blank editor.

## [2.8.0] — 2026-11-25

### Added
- **Place images between paragraphs** on the web, Windows and Android. Position a picture at your cursor between text blocks, move it back to the attachment strip without deleting it, carry positions through v4 image backups, and sync them across signed-in devices.
- **Full-size image viewer with zoom and pan** on the web, Windows and Android. Pictures open fitted to the screen with 150%–400% zoom, keyboard (`+`, `-`, `0`, arrow keys) or pinch/drag panning, and previous/next navigation.
- **Full-window note workspace and Settings pages** across platforms: Windows opens notes in a focused 720px reading workspace with rich Markdown rendering (headings, code blocks, nested quotes, dividers, task lists) and a dedicated Settings view; Android opens Settings as an in-app page with system Back; the web exposes `/settings` with browser history.

### Changed
- **Neutral writing surfaces for coloured notes.** Active editors on Android, Windows and the web use the theme's writing surface with a note-colour accent so long notes keep uniform contrast, while library cards keep their tinted surfaces for scanning.
- **Smooth scrolling for very large libraries on the web.** Grid, Compact and List boards above 1,500 notes virtualize off-screen sections while preserving drag-and-drop and keyboard focus.
- **Updated privacy policy wording** to describe the native Rust Windows client's DPAPI-protected local storage separately from the legacy Kotlin desktop app, and to clarify complete image backups.

### Fixed
- **Unsaved drafts are never discarded when a local write fails** on Windows or when switching editor layouts/notes on the web.
- **Android note images keep their full frame and orientation** instead of cropping to a fixed height, with bounded preview decoding (1280px longest edge) and EXIF rotation handling.
- **Android system bar icons follow the selected in-app theme** (including dark Settings) and boot reminder scheduling no longer fails on cold launch.
- **Windows initial window fits the monitor work area at 200% display scaling.**

## [2.7.0] — 2026-11-17

### Added
- **Reminders keep working when you close the window** on Windows. While a reminder is waiting, closing the main window leaves Notelikeus in the system tray; choose Exit in the tray menu to quit. Opening Notelikeus again brings back the copy that is already running.
- **Search operators, smart views, filters and saved filters on the web**, as on Android and Windows. A search such as `label:work is:pinned` now works the same everywhere, and operators the web doesn't understand are listed under the search box.
- **Arrange notes by hand on the web.** Manual order is offered and is the default for new users, as on Android and Windows, with Move up and Move down on each note.
- **Edit labels shows how many notes use each label** and refuses a name that is already taken, on Android and Windows.

### Changed
- **Signing out no longer deletes changes that haven't synced** on Android and Windows. Edits, deletions and pictures the cloud doesn't have yet stay on the device, encrypted and kept for that account only, and upload the next time it signs in there. Another account that signs in on the device can't see them, and a sign-out with everything synced still removes the account's notes from the device. This is how the web app already worked.
- **Moving a note to Trash no longer asks first** on Android and Windows. It happens at once and offers Undo, as on the web. Deleting from Trash, which is permanent, still asks.
- **Settings open with your account first** and show the view and sort choices. The Insights section is gone.
- **Recent searches and saved filters are forgotten when you sign out or switch accounts**, on every platform. The web also no longer remembers the search you had open across a reload.
- **Note colours have the same names everywhere**, and a note without a colour shows none instead of a dark default.
- **The privacy policy mentions Cloudflare Turnstile**, which checks sign-ins, and the copy inside the apps matches the published one.

### Fixed
- **A sync conflict no longer deletes a picture from the version that is kept** on the web. If you removed a picture while another device changed the same note, the other device's version lost the picture too.
- **Typing during a slow save is no longer lost** on the web, and removing a picture no longer deletes it before the note itself is saved.
- **Moving a note to Trash from the editor while it is still saving now works** on the web. It used to close the editor and say the note was moved when it wasn't.
- **Switching accounts during a save, delete or cloud wipe can no longer act on the other account** on the web.
- **Saving a note is faster with a large library** on the web.
- **Windows stays responsive while syncing**, and the main and editor windows fit on screen at high display scaling.

## [2.6.2] — 2026-11-05

### Fixed
- **Undo after deleting a note forever brings its pictures back too.** They used to be deleted straight away, so Undo returned the note without them, on Android, Windows and the web.
- **A backup that names the same file twice is refused on every platform.** Android and Windows used to accept it and could import different pictures than the web would.
- **Importing a backup while signed in no longer loses or duplicates notes if the upload fails partway** on the web. The notes are saved on your device first and sync when the connection is back.
- **Notes you deleted offline stay deleted after you switch accounts or try guest mode** on the web. They used to come back the next time that account synced.
- **Pictures waiting to upload are never stored unencrypted** on the web. If the encryption key can't be loaded, the picture isn't added and you're told why.
- **A backup whose note labels aren't a list is refused with a clear message** on the web, instead of failing with an internal error.

## [2.6.1] — 2026-11-05

### Fixed
- **Signing out no longer silently deletes changes that haven't synced.** On Android and Windows, if edits, deletions or pictures haven't reached the cloud yet, the app tries to sync them first. If anything is still left, it tells you what and asks before signing out; you can stay signed in instead.
- **Pictures that never finished uploading are kept when another account signs in** on the web. They used to be deleted along with the previous account's other data, even though the browser held the only copy.

## [2.6.0] — 2026-11-04

### Changed
- **Deleting your account or your cloud data asks you to confirm it's you.** If you last signed in more than 10 minutes ago, Notelikeus first emails you a sign-in code to enter, on Android, Windows and the web.
- **Each account holds up to 10 000 notes and 100 MB of note text.** A save that would go past either limit is refused with a message saying which one; pictures keep their own 200 MB limit.

### Fixed
- **The backup offered before deleting your account includes your synced pictures.** It used to leave out pictures stored only in the cloud, which the deletion then removed.
- **Large backups export reliably.** Backups of a few hundred MB no longer run out of memory.
- **A picture that fails to upload no longer loses the note's other pictures** on the web.
- **If the connection drops while deleting your account,** the app now checks whether the deletion went through instead of guessing.
- **Very large accounts sync completely.** The cloud copy is read in parts, so it no longer times out.
- **The attachment storage limit can no longer be bypassed,** and wiping your cloud data can no longer race a save from another device.

## [2.5.0] — 2026-11-02

### Added
- **You can delete your account.** Settings → Delete account, on Android, Windows and the web, permanently removes your account, notes and images. You type DELETE to confirm, and it happens right away with no undo. Your other signed-in devices remove their copies the next time they sync.

### Fixed
- **An open web tab no longer misses a change from another device.** Two devices saving at the same moment could hide one of the changes until the app was reopened.
- **Attachment storage limit covers pictures still being removed.** Deleting a note frees its share of the 200 MB limit once its pictures are gone from storage, and that cleanup now runs hourly.

## [2.4.1] — 2026-10-30

### Changed
- **Label chips and note details are easier to read** on every platform: larger text, your own capitalisation and a tinted background. Notes without a title now start with their text.
- **Note pictures load faster on Android and Windows.** They load in the background and at the size the editor needs, and recently opened pictures are kept ready.

### Fixed
- **Reminders can be set with a phone in landscape.** The "Choose date & time" option could not be reached and the calendar and clock did not fit. A short window now gets typed date and time fields.
- **The reminder calendar shows every day on Android and Windows.** The last two columns, and the 30th and 31st, were cut off.
- **A reminder time in the past is explained inside the dialog** on Android and Windows, and on the web, with OK disabled until the time is in the future.
- **Rotating a phone keeps your place.** An open reminder or link dialog stays open, and a note opened in the two-pane view stays open when the phone turns to portrait.
- **Web:** recent searches stay open while Tab moves into them; the docked editor keeps its header and footer on screen and the sidebar stays in view as notes scroll; tablets and narrow windows get two columns; sort and filters are hidden in a view with no notes; conflict review shows pictures, a focus ring and a key for its highlights; Undo is kept for the notes a partly failed batch delete removed; and editor pictures are kept across opens.

## [2.4.0] — 2026-10-26

### Added
- **Deleting your cloud data now holds on every device.** A phone or computer that was offline when you deleted it can no longer quietly upload its old notes again. It tells you the cloud was cleared and uploads only if you choose "Upload this device’s notes". The notes on that device are kept either way, where before the delete could also remove them. The web app has had this since 2026-10-26; this release brings it to Android and Windows.
- **A conflicted copy can be compared with the current note** on the web, with a "Compare versions" button in the editor.
- **Space selects a note on Windows.** With a note card focused, Space adds it to the selection or removes it, so you can select several notes without a mouse.

### Changed
- **The web app has a refreshed look**: the search field, the grid and list switch, the note cards and the side menu counts. The formatting toolbar moves between its buttons with the arrow keys.
- **The web app stays fast with very large libraries.** Search, opening the app and scrolling were tuned for 10,000 notes, and pictures load as they come into view.

### Fixed
- **Undoing a delete no longer overwrites a newer edit.** If the note was changed on another device after you deleted it, the undo keeps that newer version and tells you, instead of replacing it with the older copy.

### Security
- **Internal sync helpers in the database are no longer reachable from outside it.** They were never usable to change data, but they did not need to be reachable at all.

## [2.3.2] — 2026-10-22

### Changed
- **The Windows app has the Notelikeus icon** in its window, the taskbar, the tray, the Start menu and the desktop shortcut, and on the installer. It used to show a generic picture in the window and the standard Java icon everywhere else.

### Fixed
- **A picture's spare copy is cleared as soon as it has uploaded**, on Android and Windows. Since 2.3.1 it was kept for up to an hour, using storage for nothing.

## [2.3.1] — 2026-10-22

### Fixed
- **A picture you add on Android stays on the note.** Coming back from the photo picker started a sync, and that sync could clear away the new picture before the note had saved it, so the picture vanished a moment later. It happened when you had not opened the app for half a minute or more.

### Security
- **The web app can no longer be published with a secret server key in it.** The deploy checks the built site and stops if it finds one.

## [2.3.0] — 2026-10-21

Includes the changes prepared as 2.2.1, which was never tagged or released.

### Added
- **The formatting toolbar works from the keyboard** on every device. On the web, Bold, Italic, List and Link used to respond to the mouse only, so Enter, Space and screen readers did nothing. On Android and Windows the buttons were out of the Tab order. Ctrl/⌘+B and Ctrl/⌘+I now format the note text everywhere.
- **The Undo toast stays while you need it.** It pauses while the pointer is on it or it has focus, lasts 8 seconds (error messages 7), and has a Dismiss button. On the web, Ctrl/⌘+Z undoes. On Android and Windows the Undo bar stays up longer.
- **Notes can be reordered with the arrow keys** using a card's drag handle.

### Changed
- **The note list stays fast with hundreds of notes** on the web. With 500 notes on a slow device, a search keystroke used to take 1.7 seconds to show and ticking a checkbox almost a second.
- **Deleting a note from the editor** asks in the same dialog as everywhere else, and offers Undo.
- **Enter submits** the link dialog and the new-label field.
- **When a card leaves the list** (archived, deleted, moved), focus moves to the next card instead of the top of the page. Focus rings on fields and buttons are clearer, and a card's quick-action buttons are larger.
- **Ready for Supabase's new API keys.** The apps accept the new publishable key as well as the old one. Once enough installs have this version, the project's old keys can be switched off (D31).
- **The editor's save status uses the same words on every device**: "Saved on this device", "Synced", "Waiting to sync", "Offline — changes saved here" and "Couldn't sync — saved on this device". Android and Windows used to say "Saved locally" and "Local save failed".
- **One tagline everywhere: "Capture what matters."** The Android and Windows drawer used to show just "Capture".
- **Settings no longer shows a "Premium Subscription — Coming soon" row** on Android and Windows. It did nothing.

### Fixed
- **Sign-in errors are clearer and sit under the field they are about**, on Android, Windows and the web. A wrong or expired code now says so plainly instead of showing the server's raw message.
- **Grid card titles no longer break mid-word** on narrow phones ("Grocerie / s"). The date moves above the title when the card is narrow.
- **The note's colour is marked in the options sheet in dark themes** on Android and Windows. It showed no selected colour for a note coloured in light mode.
- **Hard-to-read text is easier to read** in both themes: the selection bar, section headers, search hints, card dates, editor hints such as "Title" and "Start writing…", completed checklist items, and error and warning boxes on the web, which were pale pink on pink in the light theme.
- **The sidebar's Collapse arrow points the way the sidebar moves**, and **the reminder time picker uses the app's colours** instead of pink, on Android and Windows.
- **On the web, note text stays at the top of the editor** when you click away from it, and the search box shows one clear button instead of two.
- **Screen readers hear "Select Groceries"** for a note card's selection checkbox, rather than just the note's title, and which note colour is selected.
- **Bold and Italic format the selected text** on Android and Windows when you reach them with Shift+Tab or click them with the mouse. Moving focus to the toolbar used to drop the selection, so the formatting landed on an empty spot.
- **Error messages are announced to screen readers** without leaving an empty alert on the page, and the sync banner announces changes reliably.

### Security
- **The Windows security check before a sign-in email can't be spoiled by a stray request.** A request to the app's local listener that doesn't carry the right code is turned away, and the check keeps waiting. Before, any such request failed the check.
- **On the web, links with a URL in the query string open the app offline** instead of going to the network.

## [2.2.0] — 2026-10-17

### Added
- **A security check before the sign-in code is emailed**, on Android, Windows and the web. It stops anyone from using up the app's sign-in emails so nobody else can sign in. On the web it is a small Cloudflare box on the sign-in screen; Android shows it in a short in-app screen, and Windows opens it in your browser. It is switched on for everyone once this version has had time to reach most devices.
- **Android and Windows say when a note was deleted on another device before your changes synced**, and that your changes were kept as a copy, instead of the copy appearing without explanation.

### Security
- **Sign-in codes now expire after 10 minutes** instead of an hour.
- **Signing in with a password is turned off on the server.** The apps only ever sign in with an emailed code; this closes a way for someone to set a password on an address before its owner signed in.

## [2.1.2] — 2026-10-16

### Changed
- **Sign in with a code sent to your email instead of Google**, on Android, Windows and the web. Type your email, then the 6-digit code from the message. Signing in with the email your Google account used brings back the same notes. Google sign-in is removed.

### Added
- **Pull down on the notes list to fetch changes from the cloud**, on Android, when signed in.

### Fixed
- **Android picks up edits from other devices when the network comes back**, instead of waiting for the app to be reopened. An offline edit to the same note is still kept as a conflicted copy.
- **The editor no longer says "Synced" for an edit that hasn't uploaded yet.** It says "Sync pending", or "Offline" when there is no network.

## [2.1.1] — 2026-10-16

### Fixed
- **Notes created on Android after signing out and back in could vanish.** The sign-out wipe reset the app's note numbering, so new notes took the ids of notes deleted earlier, and the cloud's record of those deletions removed them before they ever uploaded. New notes now get ids that are never reused, the same way the web app makes them, and a sync never deletes a note the cloud has not seen.
- **An expired sign-in no longer shows as "Synced".** When the session can't be refreshed, Android and Windows now say to sign in again instead of quietly not uploading.
- **Images are retried when the attachment service is busy**, instead of failing the sync.

## [2.1.0] — 2026-10-15

### Added
- **An image note shows its first picture on its card**, on Android and the web, with a screen-reader hint that the card has an image.
- **Conflicted copies can be reviewed against their original**, on Android, Windows and the web, and are marked on the note card.
- **The web sync status tells the truth**: it says when an edit is refused by the server, and reconnecting pushes edits made offline.
- **Themes follow the operating system by default**, and every client uses one shared set of theme colours.

### Fixed
- **An open note is never saved over a newer version from another device**, and an unsynced local edit to a note changed elsewhere is kept as a conflicted copy instead of being overwritten.
- **Signing out with "delete cloud data" now also clears this browser's copy**, and a previous account's unsynced edits survive an account switch on the web.
- **Offline edits on the web are kept until the cloud confirms them**, and a web app update waits for unsaved typing before reloading.
- **Images attached to a note after its first sync are committed**, and an upload interrupted by a dropped connection is no longer lost.
- **Release builds are signed and carry the hosted backend**, so the store build installs with sign-in and sync on.
- **Backup with images (`.nlkbak`) did nothing on Android and Windows.** The note list's view model was wired with positional arguments; when a parameter was added ahead of the bundle support, the bundle support quietly fell back to a do-nothing default, so picking a `.nlkbak` file failed as unreadable JSON and exporting one was unavailable. The wiring is now by name and covered by a test that builds the view model through the real module.
- **The installed Windows app could not open its notes.** The packaged runtime left out `java.sql`, which the encrypted database driver needs, so every read failed with `NoClassDefFoundError: java/sql/Driver` while `./gradlew run` — with the whole JDK on hand — worked. The module is now bundled.
- **Reminders:** clearing a reminder now syncs, so the cloud can no longer bring a cleared reminder back.
- **Editor:** opening a note and leaving it unchanged no longer saves, re-stamps or re-uploads it.
- **Sync:** a refused attachment upload no longer blocks the note itself from syncing, and only an HTTP 401 is treated as an expired session.
- **Web on phones:** the notes screen no longer scrolls sideways, pin/archive/trash are reachable by touch, and small controls (checklist ticks, colour swatches, reminder buttons) have 44px tap targets.

## [2.0.0] — 2026-10-08

### Fixed
- **Attachment delete could leave a note pointing at a file that no longer exists.** The Worker deleted the R2 object first and then asked the database to record the deletion without checking the answer, so a refused, failing, or timed-out record still reported success. Deletion is now claimed in the database before any byte is touched, every phase is idempotent, and a delete abandoned half-way is finished by the cron sweep instead of being stranded.
- **Restoring a note brought back attachments the user had already deleted**, whose files were gone — they now stay deleted, while attachments removed only as a side effect of deleting the note still come back.
- **An unreadable answer from the database is no longer treated as a refusal.** A Worker deployed ahead of its migrations, or a malformed response, now reports a server error instead of telling the caller they are not allowed.
- **Re-uploading a deleted attachment could bring it back with no file behind it.** Deleting an attachment now retires its id for good — including when the delete lands while that same id is mid-upload — and an upload aimed at a retired id is refused instead of resurrecting it. Replacement images already use a new id, so this changes nothing about adding or replacing a picture.
- **A picture attached before signing in never arrived afterwards.** Staged image bytes are filed under the account they were staged for, and anything attached while signed out belongs to the signed-out one; the step that moves them across at sign-in existed but was never called, from either app. The upload then looked only under the new account, found nothing, and left the note pointing at a picture that could not load — a broken image no amount of re-syncing would repair. Signing in now adopts what the signed-out session staged. Signing in as a *different* account still does not: that wipes the device, and the previous session's pictures must not follow.
- **Signing out now clears cached picture bytes from memory.** Signing out already wiped notes and staged images from storage, but decrypted bytes cached for preview stayed in memory until the app was killed. They are dropped with everything else.
- **An image that could not be found is no longer kept forever as a broken one** — but only when it is genuinely gone. A store that cannot be read, as opposed to one with nothing in it, keeps the attachment and retries on the next sync, so a failing disk or a locked encrypted store cannot quietly delete a picture out of a note.
- **A cloud read that lost notes on the way could delete them everywhere.** Reconciliation reads a note missing from the cloud as deleted-elsewhere, so a snapshot truncated in transit removed the local copies, wrote tombstones, and pushed those deletions to every other device. Full snapshots now carry the server's own note count and are refused if fewer notes arrive than the server says exist. Nothing is deleted, tombstoned, or updated on a short read; the next successful sync reconciles normally.
- **Deleting your last note on another device could wedge syncing for good.** Sync refused any empty cloud while it remembered notes being there, and the memory was only updated by a sync that succeeded — so once it happened, every later sync failed the same way. An empty cloud whose missing notes are all explained by deletions is now recognised as genuinely empty, while an unexplained empty answer is still refused.
- **A network problem could take the screen away from notes stored on the device.** Failures to reach the cloud shared a channel with failures to read local storage, and that channel drives the whole screen. Notes in local storage now stay visible and editable while syncing is failing, an unreachable cloud shows a banner with a Retry above the notes rather than replacing them with an error page, and a genuinely empty library still reads as empty instead of broken.
- **Errors could appear as `[object Object]`.** Failures thrown as plain objects, which is what the database client does, are now turned into readable text wherever they reach the screen, with a plain fallback when there is nothing readable in them.
- **The notes screen could show a failure and an empty-library message at once.** It now shows exactly one thing at a time: loading, then a blocking error only when local storage itself could not be read, then the empty state, then the notes.
- **Retrying a failed load no longer reloads the page.** It re-reads local storage and restarts syncing in place, so nothing already on screen is thrown away, and a successful retry clears the error.
- **Buttons in dialogs and the note editor's bottom bar could be impossible to tap on a phone.** The page behind an overlay could still scroll — locking it missed the document element, and confirmation dialogs never locked it at all — and on a mobile browser that scrolling moves the page out from under a fixed panel, so a tap landed where the button had been rather than where it was. The editor's bottom bar had a second version of the same fault, drifting with the scroll position because its offset was measured against it.
- **Full screen editing now uses the whole window.** It previously centred a fixed-width panel with the page background showing down both sides, which at ordinary laptop widths looked narrower than the docked layout it replaced. The writing column stays a readable width.

### Changed
- **Backend:** Cloud sync and authentication now use Supabase (Auth, PostgreSQL, RPC, Realtime) instead of Firebase Auth and Firestore. Web hosting is Cloudflare Pages. Existing Firebase cloud accounts and Firestore data are **not migrated** — sign in again as a new Supabase user.
- **Attachments:** Binary objects remain on Cloudflare R2 behind a Worker that verifies the Supabase session.
- **Uploads are authorized before the file is read.** An upload aimed at a note the caller does not own is refused without the Worker buffering it first; the real size, both quotas, and the file's destination are still checked authoritatively against the bytes that actually arrived.
- **Malformed requests cost nothing upstream.** The Worker settles the route, method, and upload headers locally before it verifies a session.
- **Rate limiting is wired into the deploy.** The Worker throttles by client IP and by authenticated user through a Cloudflare rate limiter (`ATTACHMENT_RATE_LIMITER`), and the owner-operated deploy now binds it — previously the code shipped but no deployment turned it on, so it did nothing. The allowance is configurable per deploy and defaults to 120 requests a minute per key; setting it to zero leaves throttling off. Throttling stays independent of authorization in both directions: it only ever answers 429, it fails open if the limiter cannot answer, and ownership checks run regardless. WAF and per-endpoint rules remain zone configuration, outside this repository.
- **The hosted orphan sweep stays opt-in.** Its cron does nothing unless a service-role key is configured, because such a key bypasses row-level security; the deploy now supplies one only when the repository has it, and says which way it went.

## [1.0.3] — 2026-08-30

### Fixed
- **Rich text formatting toolbar:** Fixed dead Bold/Italic actions on mobile web and Android. On web, toolbar actions run on `pointerdown` to prevent blur-to-markdown-preview flip; on Android, toolbar buttons reject focus so body selection remains intact.
- **Note card headings (D15):** Notes with no title and only body content no longer render the placeholder text "Untitled" as an `<h2>` card heading.
- **Accessibility & Focus management:** Added full keyboard focus trapping, `aria-modal`, `role="dialog"`, and `Escape` dismiss handling to mobile editor overlays, full-screen labels management, and auth dialogs.
- **Nested Escape collisions:** Fixed delete confirmation dialog inside editor options sheet dismissing the entire parent sheet upon pressing `Escape`.
- **Keyboard focus rings:** Standardized visible focus rings across drawer nav buttons, editor chrome controls, filter chips, and settings rows.
- **Contrast & Theme tokens:** Fixed invisible error state retry buttons on light theme by transitioning hardcoded colors to semantic theme tokens.
- **Search & Sort harmonization (D14):** Disabled the sort chip during active search queries to reflect relevance ranking.
- **PWA Manifest:** Corrected declared icon dimensions for high-resolution PNG assets and scalable SVG favicon.

### Changed
- Project documentation ([`docs/FINDINGS.md`](docs/FINDINGS.md), [`PRIVACY_POLICY.md`](PRIVACY_POLICY.md)) updated with the audit findings F1-F45.

## [1.0.2] — 2026-08-29

### Fixed
- Native sign-out now isolates the device: local notes, tombstones, known cloud ids and the
  pending upload queue are cleared so the next Google account cannot inherit them or apply
  leftover deletes to colliding ids. The sync engine refuses to run while leftover state belongs
  to a different uid
- Web live saves compare the existing cloud document before writing. An equal server stamp
  uses the same client-timestamp tie-break as Kotlin, so a stale flush cannot overwrite a newer
  revision on another device
- Native JSON import runs in one Room transaction and only schedules cloud uploads after that
  transaction commits, so a mid-loop failure cannot leave a partial library
- Web backup import uploads before updating the in-memory store, and drops realtime snapshots
  for the duration, so a stale listener cannot wipe the import
- Web search uses the same token-prefix, diacritic folding, relevance ranking and typo
  fallback as Android and Windows, so the same query over the same notes no longer disagrees
  across clients

### Security
- Native markdown links reject `javascript:` / `data:` / other non-http(s)/mailto schemes,
  matching the web client's `toSafeHref`
- Hosting `Strict-Transport-Security` now includes `preload`, matching the live site. The repo
  CSP stays host-specific (`notelikeus.firebaseapp.com`) rather than the live wildcard

### Changed
- Firestore rules type-check `timestamp` and `reminderTimestamp` as `int` rather than the
  looser `number` — both are epoch millis written as integers by every client and read back
  as `Long`, completing the tightening that `localId` received in 1.0.1
- README documents that the web client can continue without an account
- Android CI minifies a release APK on every PR so an R8 keep-rule or resource-shrink
  break cannot wait for a `v*` tag. The AAB and GitHub Release artifacts stay tag-only
- Android notes view matches the web: List, Grid and Compact only. The filters sheet's
  Where row is Notes, Archive and Trash — `in:all` still works from search
- Historical notes live in `docs/` (decisions, findings, worklog). `:androidApp` Kotlin
  sources sit under `src/main/kotlin` rather than `java`

### Added
- A populated Room upgrade from version 1 through current: notes, labels and checklists
  survive the full chain, `searchText` arrives as null, and attachments / `cloudId` do not.
  The 9→10 test now calls the migration twice rather than issuing the ALTER itself

## [1.0.1] — 2026-08-17

### Changed
- Android opens the encrypted database on a background thread at startup. The key-manager
  decrypt (Keystore + file IO) and the first-run `sqlcipher_export` re-encryption no longer
  block the first composition — the window stays on the system splash until the database is
  ready
- Release builds are now minified with R8 (conservative keep rules; verified on-device through
  sign-in, editing, persistence and a cold restart of the encrypted database)
- Web styling migrated to Tailwind CSS v4 (CSS-first `@theme` config, `tw-animate-css`)
  with no visual changes intended; custom utilities verified in the built CSS
- `npm run deploy` (web) now gates on lint, unit tests and a successful build before touching
  Firebase
- Web CI runs oxlint (`correctness` as errors) on every PR — the repo previously had no JS/TS
  linter at all
- Firestore rules type-check `localId` as `int` rather than the looser `number`, matching every
  other numeric field — it is the note's primary key and is read back as a `Long`
- Desktop logs previously-swallowed failures (session persistence, token refresh, DPAPI
  migration) through a JUL-based `AppLog` so field issues stay diagnosable

### Refactored
- `MainViewModel` (717 lines) split into `CloudSyncController`, `NoteActionsController` and a
  pure `filterAndSortNotes`; public API unchanged
- `MainScreen` (1171 lines) split into `MainDrawerContent`, `MainDialogs` and `MainScaffold`
- `DatabaseKeyManager.kt` (four top-level types) split into one file per class

### Added
- Tests for previously-uncovered surfaces: `FirebaseSessionManager` (account mapping, debug-only
  email gate, error diagnosis), `ReminderScheduler` (exact alarm scheduling, past-timestamp
  guard, cancellation — Robolectric) and `DesktopTokenStore` (JWT claim decoding, session
  lifecycle)

### Fixed
- Android and desktop now resolve a sync conflict the way the web client already did when only one
  side carries a server-confirmed `serverUpdatedAt`: the confirmed side wins outright. A skewed
  clock or a hand-edited backup timestamp can no longer overwrite a revision the server has stamped
- A cloud download no longer rewrites every note — and deletes and re-inserts its labels and
  checklist items — when nothing has changed, and now reports the number of notes that actually
  moved rather than the size of the whole library

### Removed
- Unused deprecated `play-services-auth` dependency (Credential Manager is the sign-in path)

### Security
- Hosting adds `Strict-Transport-Security` for the first-request HTTPS upgrade
- Backup import rejects deeply nested JSON up front instead of crashing on `StackOverflowError`
- Dev-tooling npm audit is back to zero known vulnerabilities (pinned `uuid` and
  `@opentelemetry/core` overrides for `firebase-tools`)

## [1.0.0] — 2026-07-11

### Added
- Stable `cloudId` UUIDs for cross-device Firestore sync (Android + PWA)
- Android realtime Firestore listener for live multi-device updates
- Playwright smoke e2e tests and Vitest unit tests for the PWA
- Firestore security rules validation (field limits, locked-note plaintext guard)
- Firebase rules CI workflow with emulator-backed tests

### Changed
- Backup export redacts locked notes on Android and PWA; import sanitizes locked entries
- Corrupt SQLCipher databases are quarantined instead of silently deleted
- Google sign-in merges cloud data before uploading local notes
- Android cold start triggers cloud merge when already signed in
- Remote note deletions propagate using persisted known cloud IDs

### Security
- Locked notes no longer leak via reminders, backups, or realtime sync overwrites
- Firestore rules reject locked notes with non-empty title/content in cloud
- External `notelikeus://editor/{id}` links cannot skip per-note lock

### Previous beta work included in 1.0.0
- **Web PWA** — React app at `web/` with offline notes, Google sign-in, Firestore sync, backup import/export, responsive layout (mobile/tablet/desktop), and dedicated sign-in/sign-up screen
- PWA: swipe actions, undo toasts, trash lifecycle, offline/install banners, search highlights, service-worker reminders
- PWA: multi-select with bulk pin/unpin, archive, trash, restore, and delete
- PWA: manual drag reorder (list view), real-time Firestore sync when auto-sync is on
- PWA & Android: recent search history, date-grouped note sections (Today, Yesterday, etc.)
- Android: smart editor text processing (auto bullets, list continuation)
- PWA: smart editor text processing (auto bullets, `[ ]` → checklist)
- Optional Firebase cloud sync (Firestore) with Google Sign-In
- Auto-sync setting for signed-in users
- Cross-device restore with timestamp-based merge

### Changed
- PWA initial bundle split into lazy-loaded editor/auth screens and separate Firebase/React chunks for faster first load
- Locked notes are excluded from cloud sync; locking removes a note from the cloud
- Deep links no longer accept a lock-bypass flag; locked notes require biometric unlock in the editor
- Manual sync and restore require Google sign-in (no anonymous cloud uploads)
- Image attachments removed (restored on Cloudflare R2 in a later release)

## [1.0] — 2026-07-08

### Features
- Offline notes with titles, colors, labels, checklists, and rich text
- Rich text: bold, italic, links, bullet lists (WYSIWYG markdown editing)
- Archive, trash, pin, search, color/label filters, list/grid views, drag-to-reorder
- Per-note biometric lock and optional app-wide lock
- Reminders with notifications (survive reboot; cancelled on trash/archive)
- JSON backup export and import
- Home screen widget
- Undo for archive, trash, and delete actions
- True dark mode (OLED)

### Security
- SQLCipher-encrypted Room database
- Android Auto Backup excludes encrypted DB and key material

### Privacy
- No analytics or advertising SDKs
- In-app privacy policy

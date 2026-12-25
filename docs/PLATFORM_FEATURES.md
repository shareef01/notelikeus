# Features by platform

Moved out of the root README on 2026-11-18 and re-verified against the code on 2026-12-20 (earlier
matrix: [audits/FEATURE_MATRIX.md](audits/FEATURE_MATRIX.md); 2026-12-20 evidence:
[audits/2026-12-20/](audits/2026-12-20/)). The clients share one data model (see
[`contracts/`](../contracts/) and [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md)); this page is
what each one offers on top.

**There are two Windows apps.** The native Rust/Slint client (`desktop-rust`, `nlk-native`) is the
Windows client. From v2.9.0 it is attached to each GitHub release as
`NotelikeusRust-<version>-x86_64-pc-windows-msvc.zip`, with a per-user `install.ps1`. Releases up to
v2.9.0 also carry `Notelikeus-<version>.msi`, the Kotlin/Compose desktop build (`composeApp`); v2.9.0 is
the last release with it (NLK-13). Since v2.10.0 only the Rust client is released; the Kotlin desktop
app is legacy, unsupported, and v2.10.0 recorded that it cannot open an existing library after the
upgrade. Both are listed below for comparison.

✓ available · — not available · *text* how it differs

## Notes and editing

| Capability | Android | Windows (Rust) | Windows (Compose MSI) | Web PWA |
|---|:---:|:---:|:---:|:---:|
| Works offline without an account | ✓ | ✓ | ✓ | ✓ |
| Notes, pin, colours | ✓ | ✓ | ✓ | ✓ |
| Rich text (bold, italic, links, bullet lists) | ✓ | ✓ | ✓ | ✓ |
| Checklists, and converting between text and checklist | ✓ | ✓ | ✓ | ✓ |
| Labels (create, rename, delete, filter by) | ✓ | ✓ | ✓ | ✓ |
| Archive, trash, restore, delete forever, empty trash | ✓ | ✓ | ✓ | ✓ |
| Pictures (stored on the device first, uploaded later) | ✓ | ✓ | ✓ | ✓ |
| Pictures placed between paragraphs | ✓ | ✓ | ✓ | ✓ |
| Add a picture by paste or drag-and-drop | *Share to the app* | Paste from clipboard (`Ctrl+V` when clipboard holds an image only, `Ctrl+Shift+V` or `Paste image` button; PNG/JPEG/GIF/WebP & Windows DIB up to 10 MiB / 20 per note; automated tests verified, physical Windows qualification pending under DEF-06) | — | ✓ |
| Share or copy a note's text | Share sheet | Copies to the clipboard (`Copy note text` action; title + body or `- [x]` / `- [ ]` checklist, no internal metadata or attachment bytes; OS clipboard history/sync is outside Notelikeus's encryption boundary; automated tests verified, physical Windows qualification pending under DEF-06) | Copies to the clipboard | Web Share, else clipboard |
| Receive text or pictures shared from other apps | ✓ | — | — | — |
| Select several notes for one action | ✓ | ✓ *(automated tests verified; physical Windows qualification pending under DEF-06)* | ✓ | ✓ |
| Separate window per note | — | — | ✓ | — |

Trash is emptied only by the user on every client; nothing is deleted after a set number of days.

## Finding and arranging notes

| Capability | Android | Windows (Rust) | Windows (Compose MSI) | Web PWA |
|---|:---:|:---:|:---:|:---:|
| Search with operators (`label:`, `is:pinned`, `has:reminder`, `before:`) | ✓ | ✓ | ✓ | ✓ |
| Filters sheet (colour, label, status, date) and saved filters | ✓ | ✓ | ✓ | ✓ |
| Smart views: Reminders, Unfinished, Unlabelled | ✓ | ✓ | ✓ | ✓ |
| Sort: manual, newest, oldest | ✓ | ✓ | ✓ | ✓ |
| Reorder notes by hand (manual order) | Drag | Move up / down (`Alt+Up` / `Alt+Down` in unfiltered Notes view under Manual sort; automated tests verified, physical Windows qualification pending under DEF-06) | Drag | Drag, or Move up / down |
| Layouts: grid, list, compact (grid columns follow the window width) | ✓ | ✓ | ✓ | ✓ |

## Reminders

| Capability | Android | Windows (Rust) | Windows (Compose MSI) | Web PWA |
|---|:---:|:---:|:---:|:---:|
| Delivery | System alarm, exact when allowed, otherwise approximate | Tray notification while the app runs | Tray notification while the app runs | Service worker, best effort |
| Missed while the device was off or the app closed | Shown after a reboot | Shown at the next launch / resume (30-day catch-up window, generic copy; automated tests verified, physical Windows qualification pending under DEF-06) | Shown at the next launch | Shown when the worker next wakes |

Closing a Windows app's window while a reminder is still to come keeps it running in the tray. A
reminder that has already fired does not (Windows Rust: from [#539](https://github.com/shareef01/notelikeus/pull/539)). The web cannot wake itself at an exact time: a reminder
fires while the app or its service worker is running and is caught up the next time it starts.
Android's notification never shows the note's text.

## Accounts and sync

| Capability | Android | Windows (Rust) | Windows (Compose MSI) | Web PWA |
|---|:---:|:---:|:---:|:---:|
| Sync (Supabase, revision-checked) | Optional | Optional | Optional | Optional |
| When it syncs | After edits, on opening and reconnecting, and in the background (WorkManager) | After edits, at start and every 2 minutes | After edits (retried with backoff) and at start | After edits, on reconnecting, and live through Supabase Realtime |
| Conflict copies with side-by-side review | ✓ | ✓ | ✓ | ✓ |
| Guest notes at sign-in | *Asks: Import / Keep separate / Not now* | *Asks: Import / Keep separate / Not now* | *Moves into the account automatically (legacy; frozen)* | *Asks: Import / Keep separate / Not now* |
| Bot protection on sign-in codes (Turnstile) | In-app page | Browser handshake | Browser handshake | Turnstile widget |
| Sign out (this device only) | ✓ | ✓ | ✓ | ✓ |
| Delete cloud data, then re-upload or start fresh | ✓ | ✓ | ✓ | ✓ |
| Account deletion | ✓ | ✓ | ✓ | ✓ |

## Device and data

| Capability | Android | Windows (Rust) | Windows (Compose MSI) | Web PWA |
|---|:---:|:---:|:---:|:---:|
| Encrypted local storage | SQLCipher, key in Android Keystore | AES-GCM, data key protected by DPAPI | SQLCipher, key protected by DPAPI | WebCrypto AES-GCM in IndexedDB |
| Backup export and import (`.nlkbak` with pictures, `.json` notes only) | ✓ | ✓ | ✓ | ✓ |
| Themes (light, dark, system; black level; accent) | ✓ | ✓ | ✓ | ✓ |
| Diagnostics report to copy or save | ✓ | ✓ | ✓ | ✓ |
| Biometric app lock | BiometricPrompt | — | — | — |
| Home-screen widget | Glance | — | — | — |
| System assistant actions (App Functions: create, list, search, remind, archive) | ✓ | — | — | — |
| Installable app with a "New note" shortcut | — | — | — | PWA |
| Runs in the tray, one instance at a time | — | ✓ | ✓ | — |

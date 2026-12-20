# Windows (native Rust/Slint) verification checklist — Notelikeus Phase 2 (2026-12-20)

Status: **NOT VERIFIED ON WINDOWS.** No Windows host was available to this qualification pass. All
statements here are a reproducible procedure, not results. Linux headless Slint tests are **not**
Windows verification (no real window loop, Win32 tray, DPAPI, SChannel, real Arabic font fallback,
Windows IME, Narrator/UIA, or Authenticode).

Phase 1 recorded Linux/headless results only: `cargo fmt --check` exit 0,
`cargo check -p nlk-native --all-targets` exit 0, `cargo clippy -p nlk-native --all-targets` clean,
`cargo test -p nlk-native --lib` 44 passed, `tests/rtl.rs` 1 passed (software renderer + pixel
assertions), `tests/ui.rs` 1 passed. Those do not cover the rows below.

## 1. Build on a real Windows host (x64, Windows 10/11)

Prerequisites: Rust stable MSVC toolchain (`rustup default stable-x86_64-pc-windows-msvc`), Visual
Studio Build Tools with the C++ workload, Git, PowerShell 7 or Windows PowerShell 5.1. In
`desktop-rust/`:

```powershell
rustc --version; cargo --version
cargo fmt --all -- --check
cargo clippy --workspace --all-features --all-targets --locked -- -D warnings
cargo test --workspace --all-features --locked
# Phase 2 focused tests (RTL alignment + live checklist + Pure black copy):
cargo test -p nlk-native --all-features --locked --lib
cargo test -p nlk-native --all-features --locked --test rtl
cargo test -p nlk-native --all-features --locked --test ui
```

Packaging (CI parity, `desktop-rust` job `Rust release (windows)`):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File packaging/native/package.ps1
# -> target/native-packages/NotelikeusRust-<version>-x86_64-pc-windows-msvc.zip + .sha256
Get-FileHash target/native-packages/*.zip -Algorithm SHA256
```

Record: commit SHA tested, `rustc --version`, `winver`, zip SHA-256, exact cargo output counts.

## 2. Runtime checklist on a Windows host (use isolated data, never the owner's library)

Launch with a throwaway data folder and no hosted credentials:

```powershell
$env:NLK_RUST_DATA_DIR = "$env:TEMP\nlk-win-qa-$(Get-Date -Format yyyyMMddHHmmss)"
# optional live sync against an isolated stack only:
# $env:NLK_SUPABASE_URL = "http://127.0.0.1:55326"; $env:NLK_SUPABASE_KEY = "<qa2 anon key>"
.\target\release\notelikeus.exe
```

| # | Area | Check | Expected | Evidence |
|---|---|---|---|---|
| W1 | Launch / first run | Start with empty `NLK_RUST_DATA_DIR`; wait for window | Window appears promptly, no error dialog, `%NLK_RUST_DATA_DIR%` created; guest notes empty | screenshot, process start time |
| W2 | Create/edit/autosave/restart | Create note, type, wait >3 s, close, relaunch | Note persisted; no plaintext note text in the data folder (sealed AES-256-GCM; DPAPI-wrapped key) | files list + `Select-String` on sealed files, screenshot |
| W3 | **RTL (WIN-01)** | Create a note whose title/body is Arabic with embedded English, digits, a URL and emoji; view card, editor, checklist, reading view, review | Arabic runs align right; mixed runs keep content direction; numbers/URL/emoji resolve; cards and editor agree with web/Android | before/after screenshots at 100%/125% DPI, both themes |
| W4 | **Pure black copy (WIN-03)** | Settings → Appearance → Pure black; About | Copy reads "Pure black" consistently (no stale "Black"/"Pure" naming); theme applies to window, cards, editor | screenshots |
| W5 | Formatting toolbar / keyboard | Apply bold, italic, bullet, link with the toolbar and Ctrl+B / Ctrl+I; undo/redo | Markdown markers applied/removed as designed; focus stays in the editor | screenshots |
| W6 | **Live checklist row (WIN-02)** | Add a checklist, tick/untick items, edit item text, reopen after restart | Toggling updates the live row immediately; persisted; card preview shows check state | screenshots + restart |
| W7 | **DPAPI** | Copy the whole data folder to another Windows user/machine; start app there | Sealed data cannot be opened by the other user (refused, not replaced with an empty library) | error text; logs |
| W8 | Sign-in / sync (isolated stack only) | With `NLK_SUPABASE_URL`/`NLK_SUPABASE_KEY` pointing at the isolated QA stack, sign in by emailed code (read code from Mailpit at `http://127.0.0.1:55324`), create/edit/delete, Sync now, restart | Guest notes stay separate; account syncs; restart keeps the session; no production traffic | DB rows for synthetic account; screenshots |
| W9 | Conflict review / wipe recovery | Two devices (or CLI+app) on one synthetic account edit/delete the same note; trigger cloud wipe | Both versions kept / reviewed as designed; blocked-upload banner + "Re-upload local notes" after another device's wipe | screenshots + DB |
| W10 | Pictures | Add pictures, view on card/reader/trash, remove, restart | Thumbnails load; staged/uploaded as expected; removal persists | screenshots |
| W11 | Reminders / tray | Create a future reminder; close the window (with pending reminder); wait for due time; check tray icon/menu; exit with no future reminders | Tray shows; notification fires; closing hides only with pending reminders; process exits cleanly otherwise | notification screenshot, tray screenshot |
| W12 | Single instance | Launch a second `notelikeus.exe` | Second exits 0 and focuses the existing window (`instance.lock` hand-off) | window screenshot, exit code |
| W13 | Backup / restore | Export v3 JSON and v4 `.nlkbak`; import into an empty isolated data dir | Round trip preserves notes, labels, checklists, pictures, colours, pinned/archived/trash | hashes/counts, screenshots |
| W14 | Account deletion | With a synthetic account, Settings → Delete account (type DELETE, recent sign-in) | Confirms, removes cloud data, clears local sealed data, returns to guest notes | DB readback, screenshot |
| W15 | Accessibility / display | Keyboard-only pass; Narrator; 100/125/150% DPI; Windows high-contrast theme; long UI text | Controls reachable/focus-visible; UIA names announced (not independently heard in Phase 1); no clipped controls | notes + screenshots |
| W16 | IME | Type Arabic/Japanese text via Windows IME into title/body | IME composition commits correctly; direction follows content; no lost characters | screenshots |
| W17 | Packaging | Install from zip `install.ps1` into a throwaway user; run; uninstall via `uninstall.ps1`; verify notes/settings preserved | Install/Start-menu/Apps entry work; uninstall removes app but preserves `%APPDATA%\NotelikeusRust` | screenshots, file listing |

## 3. What remains unverified without Windows

- Real window loop, Win32 tray/notifications, DPAPI key sealing, SChannel HTTPS, Authenticode
  signature/attestation, real-font Arabic shaping/fallback and bidi at OS level, IME composition,
  UIA/Narrator, high-contrast OS theme, DPI scaling, installer/uninstaller.
- Known residual items from Phase 1: Win-01/02/03 verified only under Linux headless software
  renderer; Windows runtime pass required before calling Windows verified. Legacy Kotlin Compose
  Desktop is a separate, unsupported client (ARCH-01) and must not be shipped as the 2.10+ Windows
  download.

## 4. CI reference

`.github/workflows/desktop-rust.yml` runs on `windows-latest`:
- `Rust core (windows)`: `cargo fmt --all -- --check`, `cargo clippy --workspace --all-features
  --all-targets --locked -- -D warnings`, `cargo test --workspace --all-features --locked`.
- Release job: `./desktop-rust/packaging/native/package.ps1`, then attaches the ZIP, `.sha256` and
  CycloneDX SBOM with build-provenance attestation.
CI does **not** run the interactive runtime checklist above.

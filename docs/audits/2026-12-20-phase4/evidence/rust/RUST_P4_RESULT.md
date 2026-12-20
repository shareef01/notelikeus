# Rust / Windows qualification — Phase 4 result (D-12 correction, gates, live status)

**Branch:** `audit/2026-12-20-phase4`; **base HEAD:** `6ea1073e9e866a41691ea894ea7e56140d6248d3`
(Phase 3 final docs; Phase 3 code candidate `0ad1445e453a8171ca02e559c5db320ba8d6bca9`).
**Agent:** `rust-p4` (shared task `task-26`). **Status:** D-12 source fix + regression test done and
verified headlessly (pre-fix FAIL → post-fix PASS); `cargo fmt --all -- --check`, workspace clippy
`-D warnings` and the full workspace test suite **PASS** (post-reboot rerun, see §3); all three
Phase 4 live lanes **PASS** on the disposable p4bt stack (§4); **Windows runtime remains BLOCKED**
(no Windows/MSVC host); ARCH-01 untouched (no removal).

**Code SHAs:** D-12 commit **`a44e1ece8f40f999266cf4cab60dc7c4cb6d1455`**; live lanes ran with runner
header HEAD `d34fda76`; final code SHA **`632f12ed34ab5e8f3a88ac1d212d2689b47d8f82`** (differs only
in an Android test fixture: `git diff a44e1ece..632f12ed -- desktop-rust` is empty, so the Rust code
is identical across all three). `desktop-rust` working tree is clean; only
`docs/audits/2026-12-20-phase4/evidence/rust/` is untracked.

No commit, push, deploy, hosted migration, production access or owner-DB access was performed by
`rust-p4`; the lead committed the reviewed D-12 change as `a44e1ece` (see §2). The only writes are
`desktop-rust/crates/nlk-native/ui/app.slint`, `desktop-rust/crates/nlk-native/tests/fab_geometry.rs`
(new), and this `evidence/rust/` directory. Phase 3 docs/evidence were not modified.

## 1. D-12 — minimal FAB-safe right gutter in the notes view

### 1.1 What was implemented

`desktop-rust/crates/nlk-native/ui/app.slint` (+20/−5 lines; full patch in
[`patches/d12-fab-safe-gutter.diff`](patches/d12-fab-safe-gutter.diff)):

- `property <length> notes-fab-gutter: root.view == View.notes ? 88px : 24px;`
  (the notes grid's right padding; Archive/Trash keep 24 px).
- `property <length> grid-inset: 24px + root.notes-fab-gutter;` — used by **both** the
  `column-count` and `column-width` formulas (grid, compact **and** list density), so the full
  horizontal inset is 112 px while the FAB is shown (unchanged 48 px in Archive/Trash).
- `grid-wrap` uses `padding-right: root.notes-fab-gutter` and
  `padding-bottom: root.view == View.notes ? 24px : 88px` — with the FAB confined to the empty right
  gutter, the notes list no longer needs 88 px of bottom padding to stay clear of it; Archive/Trash
  keep their existing 88 px.
- No other layout, control, callback, Rust code, Cargo file or product behaviour changed. The FAB
  itself (size, position, label, overlay behaviour) is unchanged.

Why 88 px: the FAB is 56 px wide and sits 28 px from the notes area's right edge, so its left edge is
84 px from the right edge; 88 px of right padding makes every card end **4 px left of the FAB** at
every scroll position and every width. The timestamp/title row is right-aligned inside the card's
20 px inner padding, so it ends at least 24 px clear of the FAB. The FAB therefore overlays only
empty gutter.

### 1.2 Geometry — before vs after

Window minimum is 640×480; sidebar 240 px expanded (72 px collapsed); top bar + filter strip 108 px.
FAB `x = notes-area width − 84`, `y = notes-area height − 84`, 56×56, in window coordinates at
640×480: **x 556..612, y 396..452**. Grid left padding is 24 px.

Before columns are computed from the pre-fix source formulas (48 px inset, 24 px right padding;
verified at 640×480 by the pre-fix test and pixel scan). After columns are measured by the post-fix
test trace (`logs/d12-after-test.log`); FAB x-ranges are measured/derived from `x = notes-width − 84`
and match the pixel scan.

| Size | Density | Before: card layout, rightmost right edge | Before FAB x | Before gap | After: card layout, rightmost right edge | After gap |
|---|---|---|---|---|---|---|
| 640×480 | grid | 1 col 352 px; 616 | 556..612 | **−60 px (overlap)** | 1 col 288 px; 552 | **+4 px** |
| 1024×768 | grid | 2 cols 361 px; 1000 | 940..996 | −60 px | 2 cols 329 px; 936 | +4 px |
| 1280×720 | grid | 3 cols 321.3 px; 1256 | 1196..1252 | −60 px | 3 cols 300 px; 1192 | +4 px |
| 1920×1080 | grid | 4 cols 393.5 px; 1896 | 1836..1892 | −60 px | 4 slots 381.5 px (3 occupied); 1436.5 (1832 if 4 filled) | +399.5 px (+4 if 4 filled) |
| 640×480 | list | 352 px; 616 | 556..612 | −60 px | 288 px; 552 | +4 px |
| 1024×768 | list | 736 px; 1000 | 940..996 | −60 px | 672 px; 936 | +4 px |
| 1280×720 | list | 960 px; 1224 | 1196..1252 | −28 px | 928 px; 1192 | +4 px |
| 1920×1080 | list | 960 px; 1224 | 1836..1892 | +612 px | 960 px; 1224 | +612 px |
| 640×480 | compact | 1 col 352 px; 616 | 556..612 | −60 px | 1 col 288 px; 552 | +4 px |
| 1024×768 | compact | 3 cols 236 px; 1000 | 940..996 | −60 px | 2 cols 329 px; 936 | +4 px |
| 1280×720 | compact | 4 cols 237.5 px; 1256 | 1196..1252 | −60 px | 3 cols 300 px; 1192 | +4 px |
| 1920×1080 | compact | 5 cols 315.2 px; 1896 | 1836..1892 | −60 px | 5 slots 302.4 px (3 occupied); 1199.2 (1832 if 5 filled) | +636.8 px (+4 if 5 filled) |

The full trace is in `logs/d12-after-test.log` (enable with `NLK_D12_TRACE=1`). At 640×480, scroll
steps 0..18 move card top rows through the FAB's vertical band (e.g. grid: Groceries y 387..478 at
step 0, 363..454 at step 1, 339..430 at step 2; Packing list y 396..523 at step 4) while every card
keeps x 264..552, gap 4 px to the FAB at x 556..612.

Layout consequences of the recommended 112 px inset (documented trade-offs, owner decision #17):

- At 640×480 the expanded-sidebar card width is **288 px**, below the nominal 300 px minimum
  (Phase 3 recommendation's stated trade-off); collapsed sidebar gives 456 px.
- At 960×540 (1920×1080 at 200% display scaling) the grid moves from 2 × 329 px columns to
  **1 × 608 px column** (2 × 300 + 14 gap + 112 inset = 726 > 720 notes-area width).
- Compact density at 1280×720 moves from 4 columns (237.5 px) to 3 columns (300 px).
- At 1280×720 list density the single card column narrows from 960 px to 928 px (still well above
  the 200 px floor); at 640×480 list it is 288 px.
- Archive and Trash (no FAB) keep 24 px right padding, 88 px bottom padding and the old
  formulas.

### 1.3 Before evidence (immutable Phase 3 reproduction + Phase 4 pre-fix test)

- Phase 3 immutable evidence: `docs/audits/2026-12-20-phase3/evidence/rust/d12/` — frames
  `windows-light-640x480.png`, `windows-dark-640x480.png`, `windows-light-1280x720.png` and
  `d12-640x480-measurement.txt` (byte-identical copies in `d12-before/phase3/`). Phase 3 measured
  FAB bbox **(557,397)–(610,450)** and timestamp ink left of the FAB at x=548..555.
- Phase 4 pre-fix run of the new test (before `app.slint` was edited):
  `logs/d12-before-test.log` — **exit 101**, frame `d12-before/d12-grid-640x480.png`, failure:
  `D-12: "Weekend groceries" at x 264.0..616.0 reaches under the FAB at x 556.0..612.0 (grid 640x480 top); the card's timestamp/top-right row would be covered`.
  Pixel scan of that frame: FAB body bbox (557,397)–(610,450); card row ink left of the FAB at
  (549,408)–(555,435); Groceries card background (200,230,201). Details in
  `d12-before/d12-before-measurement.txt`.

### 1.4 After evidence (headless, Linux software renderer only)

- `logs/d12-after-test.log` — new regression test passes: **1 passed / 0 failed**, 35.62 s, exit 0
  (see §3). The post-fix run was made at D-12 commit `a44e1ece` (desktop-rust unchanged in the final
  SHA `632f12ed`; `git diff a44e1ece..632f12ed -- desktop-rust` empty).
- `d12-after/` — frames from the post-fix run: `d12-grid-640x480.png`,
  `d12-grid-1280x720.png`, `d12-list-640x480.png`, `d12-compact-640x480.png`, and the
  `*-640x480-fab-band.png` frames where a card's top row is in the FAB's vertical band and still
  clears it horizontally.
- Pixel scan of `d12-after/d12-grid-640x480.png`: FAB body bbox (557,397)–(610,450) (unchanged);
  Groceries timestamp ink bbox (488,413)–(530,421) — the whole "7:15 PM" is visible and ends 26 px
  left of the FAB edge; card border ends at x=551; x 552..555 is page background/gutter before the
  FAB edge. Details in `d12-after/d12-after-measurement.txt`.

**D-12 is FIXED-CODE VERIFIED headlessly on Linux, not runtime qualified on Windows.** A real
Windows 11/MSVC visual pass at 640×480 and 100/125/150% DPI is still required before D-12 is called
fixed for Windows.

## 2. Changed files and reviewability

| File | Change |
|---|---|
| `desktop-rust/crates/nlk-native/ui/app.slint` | +20/−5: FAB-safe notes gutter properties, column math and bottom padding |
| `desktop-rust/crates/nlk-native/tests/fab_geometry.rs` | new 273-line headless geometry regression test (`the_fab_never_covers_a_note_card_at_any_reviewed_size_or_scroll_position`) |
| `docs/audits/2026-12-20-phase4/evidence/rust/**` | this report, logs, before/after frames, patch, checksums |

No other tracked file is modified by this workstream; `Cargo.lock`, workflows, migrations, Android,
web, legacy Kotlin/Compose desktop and `.github/` are untouched by `rust-p4` (the CI agent's
`rust-toolchain.toml` and workflow edits are separate).

Both files were committed together by the lead as **`a44e1ece8f40f999266cf4cab60dc7c4cb6d1455`**
(`desktop: keep the New note FAB clear of card details at narrow widths`): `ui/app.slint` +20/−5 and
the new `tests/fab_geometry.rs` (273 lines). `git show --stat a44e1ece` shows only those two files;
the full patch is in `patches/d12-fab-safe-gutter.diff` (`git show --format= a44e1ece -- desktop-rust/crates/nlk-native`).
The test was written and run **before** the fix (exit 101) and passes **after**; the commit contains
both so the regression and fix are atomic. `git diff 0ad1445e..a44e1ece -- desktop-rust` shows only
these two files, so `desktop-rust` changed between Phase 3's code candidate and the final code SHA
only by this D-12 commit.

## 3. Commands, counts and results

Host: Linux 7.0.0-48-generic x86_64; rustc 1.100.0, cargo 1.100.0; `CARGO_TARGET_DIR=/mnt/dev-data/cargo-target`.
Note the host was heavily loaded during Phase 4 (Android emulator/Gradle, backend rehearsal stack,
parallel agents); `--offline` was used so cargo never reaches the network. `rust-toolchain.toml` was
added at the repo root by the CI agent (commit `81871b40`) during the session and was not edited
here; the installed 1.100.0 toolchain was used.

| Gate | Command | Result |
|---|---|---|
| D-12 pre-fix | `cargo test -p nlk-native --all-features --locked --offline --test fab_geometry` | **FAIL as intended** (exit 101); `logs/d12-before-test.log` |
| D-12 post-fix | same (`NLK_SCREENSHOT_DIR=…/d12-after NLK_D12_TRACE=1`) | **PASS** — 1 passed / 0 failed, 35.62 s, EXIT=0; `logs/d12-after-test.log` |
| fmt | `cargo fmt --all -- --check` | **PASS** — EXIT=0; `logs/fmt.log` |
| clippy | `cargo clippy --workspace --all-features --all-targets --locked --offline -- -D warnings` | **PASS** — `CLIPPY_EXIT=0`, 31.88 s, `logs/clippy.log`. Post-reboot run; cargo found all workspace targets fresh (no recompilation lines) after the first attempt was interrupted by the reboot. |
| workspace tests | `cargo test --workspace --all-features --locked --offline --no-fail-fast` | **PASS** — `TEST_EXIT=0`, **207 passed / 0 failed / 6 ignored** (26 sections), 5 m 15 s, `logs/test-workspace.log`. |
| `screens` integration test | part of workspace tests (no `NLK_SCREENSHOT_DIR` set) | **PASS** — `the_window_renders_at_every_reviewed_size_scale_and_theme ... ok`, 5.21 s. The separate post-fix `NLK_SCREENSHOT_DIR` full-matrix render was not re-run; D-12 frames come from `fab_geometry`, and the Phase 3 full matrix is cited as before evidence. |

**Host reboot and post-reboot rerun:** the first clippy attempt (started 19:23 CET) was interrupted
when the host rebooted at ~19:25 CET; its `/tmp` log and in-flight workspace-test attempt were lost
(the D-12 pre/post logs, frames, live logs and patch were already durable under this directory and
survived). Post-reboot, the gates were re-run sequentially from the clean tree at HEAD `632f12ed`
(`desktop-rust` identical to `a44e1ece`), writing logs directly to `evidence/rust/logs/`:
`START 19:21:50Z → fmt FMT_EXIT=0 19:21:51Z → clippy CLIPPY_EXIT=0 19:22:23Z → tests TEST_EXIT=0
19:27:38Z` (`logs/gates-driver.log`). Both gates therefore have an `EXIT=0` line; nothing is
reported as passed without one.

**Workspace test counts (post-reboot, `TEST_EXIT=0`, 26 test-result sections, 0 failed):**

| Crate / target | Passed | Failed | Ignored | Sections |
|---|---|---|---|---|
| `nlk-native` | 55 | 0 | 2 | 13 (44 lib + 11 integration test binaries + binary target with 0 tests) |
| `notelikeus-app` | 51 | 0 | 1 | 1 |
| `notelikeus-core` | 101 | 0 | 3 | 8 |
| `nlk-cli` | 0 | 0 | 0 | 1 |
| doctests (`nlk_native`, `notelikeus_app`, `notelikeus_core`) | 0 | 0 | 0 | 3 |
| **TOTAL** | **207** | **0** | **6** | **26** |

This is Phase 3's 206 passed / 0 failed / 6 ignored plus the new `fab_geometry` test (1 passed);
the 6 ignored tests are the same performance/subprocess tests as Phase 3 (`perf.rs` 2,
`edit_latency_versus_durability` 1, core crash child 1, core timings 2). All `nlk-native` UI/screen
tests passed in the suite: `editor_screens`, `fab_geometry`, `field_contrast`, `focus_screens`,
`library_screens`, `rtl`, `screens`, `text_scale_screens`, `ui`, plus `lib` 44 and `live.rs` 2
(the live tests self-skip without `NLK_TEST_*`; the dedicated live run is §4). `cargo fmt` passed
immediately before clippy and tests on the same tree.

## 4. Live Supabase / native recovery lanes

**All three live lanes PASSED** against the disposable Phase 4 backend-rehearsal stack
`notelikeus-p4bt` (DB `127.0.0.1:58325`, API `http://127.0.0.1:58326`, Worker
`http://127.0.0.1:8787`, mail catcher `http://127.0.0.1:58324`). Backend-p4 had reported the final
clean migrated state (47 migrations, max `20261220020000`, queue 0, trusted finalize RPC present,
`legacy7_auth=false`, pgTAP 47/614 PASS) and lead/backend opened the stable window. No owner DB
(`notelikeus` on 54325) or production system was touched; the lanes created only synthetic
users/notes/attachments. Connection values came from the mode-600
`/mnt/dev-data/archive/notelikeus-p4bt/stack.env`; keys were never echoed and logs were redacted into
[`live/`](live/) (`live/stack-identity.txt` records non-secret identity only).

- **Window:** 2026-12-20T18:20:26Z–18:22:30Z (19:20–19:22 CET), ~2 min 04 s end to end.
- **Code under test:** runner header records HEAD `d34fda76`; the final SHA `632f12ed` differs only
  in an Android test fixture. `git diff a44e1ece..632f12ed -- desktop-rust` is empty and the
  `desktop-rust` working tree was clean, so the Rust code exercised is exactly D-12 commit
  `a44e1ece` (same desktop-rust as `d34fda76`).
- **Commands** (all with `NLK_REQUIRE_LIVE=1`, `--locked --offline --test-threads=1`; logs in `live/`):

| Lane | Command | Result |
|---|---|---|
| core | `cargo test -p notelikeus-core --features http --locked --offline --test live_supabase -- --test-threads=1 --nocapture` | **6 passed / 0 failed**, 2.49 s, EXIT=0 — `live/core-live_supabase.log` |
| native window | `cargo test -p nlk-native --all-features --locked --offline --test live signing_in_syncing_and_reviewing_a_conflict_through_the_window -- --test-threads=1 --nocapture` | **1 passed / 0 failed / 1 filtered out**, 2.63 s, EXIT=0 — `live/native-window-live.log` |
| app sync/images | `cargo test -p notelikeus-app --all-features --locked --offline --lib signed_in -- --test-threads=1 --nocapture` | **3 passed / 0 failed / 49 filtered out**, 3.23 s, EXIT=0 — `live/app-live-sync-and-images.log` |

- **What ran:** bad-token/refresh; cross-account isolation; positioned-image sync with legacy-client
  edits; emailed-code sign-in through the local mail catcher; two-device convergence/conflict;
  Rust-writes read by other clients; native window sign-in → sync → conflict review → sign-out;
  signed-in notes sync between installs with guest-note separation; signed-in image upload and
  deletion through the local Worker; failed signed-in store load preserving guest notes.
- **Not run / limits:** the native lane's other live test
  (`a_large_web_image_syncs_and_restores_on_windows`, which needs the web e2e
  `NLK_TEST_WEB_RECOVERY_DIR` fixture and a >7 MB image recovery artifact) was filtered out and is
  not claimed for Phase 4; no live lost-reply/fault-injection lane exists (retry is covered by
  offline sync tests); the run was against a disposable local rehearsal stack, not hosted/production;
  backend-p4 tore the stack down after the window. Phase 3 live logs under
  `2026-12-20-phase3/evidence/rust/live/` remain historical only and are not Phase 4 evidence.

## 5. Windows assessment — BLOCKED / NO-GO

**No Windows host exists in this environment** (Phase 3 `evidence/rust/windows-host-absence.txt`:
Linux only, no MSVC toolchain/host, no `cmd.exe`/wine, Docker is Linux). Therefore Phase 4 built and
ran **no Windows artifact** and claims **no Windows runtime verification**.

Phase 4 re-check in [`windows-host-absence.txt`](windows-host-absence.txt) (2026-12-20T18:23Z): Linux
only; `cmd.exe`, PowerShell/pwsh, wine, MinGW gcc, `cl.exe` and `msbuild.exe` are all NOT FOUND; the
`x86_64-pc-windows-msvc` rustup target is installed (std only) but there is no host, MSVC linker/SDK
or Windows runtime to link/run against. A Linux cross-check would not be Windows runtime evidence.

- D-12 after-fix evidence is a **Linux headless software-renderer geometry** result. Fonts, real
  window loop, DPI scaling (100/125/150%), IME, Narrator/UIA and Windows high-contrast differ from
  this renderer.
- Still NOT RUN on Windows: real window loop, DPAPI key wrap/unwrap, SChannel HTTPS, Win32 tray and
  notifications, Windows IME, Arabic shaping/fallback, UIA/Narrator, high-contrast, DPI scaling,
  installer/uninstaller, single-instance hand-off, Authenticode, MSI/ZIP package launch, and the real
  2.9.0 library migration/upgrade.
- Recommended next Windows pass (from Phase 3 §3.2, unchanged): add a **D-12 row** — at 640×480 and
  100/125/150% DPI, scroll a multi-note library in grid/list/compact and confirm the FAB never covers
  a card's timestamp/top-right row; also check the 288 px expanded-sidebar card width and 960 px
  single-column layout are acceptable to design.
- **Windows verdict remains NO-GO / NOT QUALIFIED and is an owner decision (#6/#17).** Do not treat
  Linux/headless tests as Windows qualification.

## 6. ARCH-01

No removal or migration of the legacy Kotlin/Compose desktop was executed; no legacy desktop source,
workflow or packaging file was touched by this workstream. The D-12 change is confined to the
current Slint window (`desktop-rust/crates/nlk-native/ui/app.slint`). Phase 3 ARCH-01 facts
(`2026-12-20-phase3/evidence/rust/arch01/ARCH01_FACTS.txt`) remain valid; the freeze/removal decision
stays with the owner.

## 7. Residuals, limits and owner decisions

1. **Owner decision #17 (layout trade-off):** the recommended 88 px gutter is implemented; the
   owner/design still needs to accept the narrower 288 px cards at 640×480, the 960 px grid dropping
   to one column, and compact 1280 moving from 4 to 3 columns. The FAB position/size is unchanged.
2. **Windows visual pass:** D-12 is code-fixed and headlessly regression-tested, but remains
   **runtime-unverified / BLOCKED on Windows** until a real Windows 11/MSVC pass at 640×480 and
   100/125/150% DPI.
3. **Live lanes (PASS on disposable local stack):** 6/6 core, 1/1 native window, 3/3 app signed_in
   in the p4bt stable window (§4). Residual limits: the native lane's
   `a_large_web_image_syncs_and_restores_on_windows` test (needs web e2e recovery fixture) was
   filtered out and not run; no live lost-reply/fault-injection lane; disposable local rehearsal
   stack only (not hosted/production); stack torn down by backend-p4 after the window. Phase 3 live
   logs remain historical only.
4. **Gate limits / reboot caveat:** the first clippy attempt and in-flight test log were lost to a
   host reboot at ~19:25 CET; post-reboot, `cargo fmt --all -- --check` (EXIT=0), workspace clippy
   `-D warnings` (EXIT=0, 31.88 s, cargo found all targets fresh so the log has no recompilation
   lines) and the full workspace test suite (EXIT=0, 207 passed / 0 failed / 6 ignored) all passed
   from the clean tree at `632f12ed` (desktop-rust == `a44e1ece`); logs are in `logs/`. These were
   run on Linux only; no Windows build or runtime was attempted (§5).
5. No fault-injection/lost-reply live lane exists; retry is covered by offline sync tests. No
   Windows release, MSI/attestation, or 2.9.0 upgrade evidence is claimed.
6. Stage/working tree only: nothing was committed, pushed, tagged, deployed or dispatched by
   `rust-p4`.

## 8. Evidence manifest

See `SHA256SUMS` in this directory for every evidence file and its hash (30 files; generated with
`find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum`, verified with
`sha256sum -c SHA256SUMS` → all OK). Phase 3 originals cited above are unchanged.

# Phase 4 Windows / Rust qualification

**Owner:** Agent 4 (`rust-p4`). **Full report:** [`evidence/rust/RUST_P4_RESULT.md`](evidence/rust/RUST_P4_RESULT.md)
(+ `patches/`, `d12-before/`, `d12-after/`, `live/`, `logs/`, `SHA256SUMS`, `windows-host-absence.txt`).
**D-12 commit:** `a44e1ece8f40f999266cf4cab60dc7c4cb6d1455` (`app.slint` + new `tests/fab_geometry.rs`);
desktop-rust is identical at final code SHA `530ef2a5` (`git diff a44e1ece..530ef2a5 -- desktop-rust`
empty). **Windows runtime verdict: BLOCKED / NOT QUALIFIED** — no Windows 11/MSVC host available;
Linux/headless evidence is not Windows qualification.

## 1. D-12 — FAB covering card details (fixed, headless geometry)

Problem at 640×480 (minimum window): notes grid right padding was 24 px; cards ran x 264..616 while
the 56×56 "New note" FAB sat x 556..612, covering the right-hand timestamp/pin row of the bottom-row
"Groceries" card (Phase 3 reproduction). Fix (`+20/−5`):
- `notes-fab-gutter: root.view == View.notes ? 88px : 24px` (Archive/Trash unchanged);
- `grid-inset: 24px + notes-fab-gutter` in **both** `column-count` and `column-width` (grid, compact
  and list densities);
- `grid-wrap` `padding-right: notes-fab-gutter`; `padding-bottom: 24px` in notes, `88px` in
  Archive/Trash (FAB now overlays empty gutter only). FAB position/size/label unchanged.

Headless Slint `fab_geometry` regression test (`tests/fab_geometry.rs`, 273 lines) drives the real
`AppWindow` in the software renderer and measures the FAB and every card via the accessibility tree:
- **Pre-fix: FAILED (EXIT=101)** with `"Weekend groceries" at x 264.0..616.0 reaches under the FAB at
  x 556.0..612.0`; before frame saved (`d12-before/d12-grid-640x480.png`).
- **Post-fix: 1 passed / 0 failed, 35.62 s, EXIT=0**; frames + trace in `d12-after/`.
- 640×480 grid/list/compact: cards x 264..552, FAB 556..612, **gap 4.0 px at every scroll step 0..18**
  — the original collision condition (card top row inside the FAB vertical band) is exercised and the
  card wins by 4 px; timestamp is right-aligned inside 20 px card padding, so ≥24 px clear.
- 1024×768: cards to 936, FAB 940..996, gap 4; 1280×720: 3 cols to 1192, FAB 1196..1252, gap 4;
  1920×1080: gap ≥399 (grid/list/compact).
- `cargo fmt --all -- --check`: PASS (EXIT=0).
- **Not yet reviewed visually on Windows** at 100/125/150% DPI; headless Linux geometry is a
  regression proof, not a Windows visual/DPI qualification.

## 2. Live lanes on the disposable p4bt stack (all PASS)

Ran with `NLK_REQUIRE_LIVE=1`, `--locked --offline --test-threads=1`, mode-600 `stack.env`, no
secrets logged; stack at 47 migrations, queue 0, trusted RPC, Worker 8787, then torn down:
- core `live_supabase`: **6 passed / 0 failed** (2.49 s) — auth/refresh, cross-account isolation,
  positioned image sync/legacy edit, emailed code sign-in, two-device convergence, Rust↔clients.
- `nlk-native --test live signing_in_syncing_and_reviewing_a_conflict_through_the_window`:
  **1 passed / 1 filtered out** (2.63 s) — real Slint window sign-in/sync/conflict review.
- `notelikeus-app --lib signed_in`: **3 passed / 49 filtered out** (3.23 s) — failed signed-in store
  load preserves guest notes; signed-in notes sync between installs/apart from guest; signed-in image
  upload/delete through local Worker.
- The other `nlk-native` live test (`signing_in_with_an_emailed_code_through_the_window`) was not run
  (one lane at a time in the window); no lost-reply/fault-injection live lane exists (offline sync
  tests cover retry); local disposable stack only, not hosted/production.

## 3. Gates and NOT RUN items

| Gate | Status |
|---|---|
| D-12 pre/post regression + `fmt` | **PASS** |
| Live lanes (core/native/app) | **PASS** (10 assertions total) |
| `cargo clippy --workspace --all-features --all-targets --locked --offline -- -D warnings` | **PASS** — `CLIPPY_EXIT=0`, 31.88 s, post-reboot rerun (`logs/clippy.log`, `logs/gates-driver.log`). The first attempt started 19:23 CET was interrupted by the host reboot and its `/tmp` log was lost; the rerun reused fresh fingerprints for already-checked targets. |
| `cargo test --workspace --all-features --locked --offline --no-fail-fast` | **PASS** — `TEST_EXIT=0`, **207 passed / 0 failed / 6 ignored**, 26 test-result sections (nlk-native 55/0/2, notelikeus-app 51/0/1, notelikeus-core 101/0/3, nlk-cli 0/0/0, doctests 0/0/0); `screens.rs` passed in-suite; new `fab_geometry` included; = Phase 3's 206/0/6 + new test; ignored are the same perf/subprocess tests as Phase 3. `logs/test-workspace.log`. |
| Windows 11/MSVC runtime (window loop, DPAPI, SChannel, tray, installer) | **BLOCKED / NOT QUALIFIED** — no Windows host. |
| Real Windows visual pass at 640×480 and 100/125/150% DPI | **NOT RUN** — required before Windows release sign-off. |

No `cargo clean`; target cache under `/mnt/dev-data/cargo-target`. No ARCH-01 removal was attempted
(owner-gated). No Rust source outside `app.slint` + new test was changed.

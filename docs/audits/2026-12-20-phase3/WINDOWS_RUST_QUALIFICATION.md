# Windows / Rust qualification — Phase 3 (2026-12-20)

**Verdict in one paragraph.** The Rust desktop code and its offline gates were run on the Linux host:
`cargo fmt` and workspace `clippy -D warnings` are clean, and the full workspace test suite is green
after two lead-approved test-only fixes (details below). The Rust **live** Supabase lanes were
actually executed against the disposable `notelikeus-p3bt` stack (47 migrations, local Worker 8787):
`notelikeus-core` `live_supabase` **6/6 passed** and the `nlk-native` window live test **1/1 passed**;
the `notelikeus-app` live sync/image lane initially failed on a **stale post-guest-adoption test
expectation**, was fixed test-only (red→green) and then passed **3/3** (two live lanes + one offline
test). **Windows runtime remains BLOCKED/NOT RUN**: this host is Linux (no Windows/MSVC host, no
Windows runtime); Linux/headless Slint tests are not Windows verification. D-12 was reproduced in the
headless software renderer at the 640×480 minimum window as a geometric FAB/card-timestamp overlap
and minimal source-only options are proposed, but no desktop-rust source was changed. ARCH-01 (legacy
Kotlin/Compose desktop) was validated as a plan only: the freeze recommendation is directionally
correct, but its relocation list understates the desktopTest/UI-harness impact and misses several
CI/doc references; no target, check, test or workflow was removed. No push, tag, release, deploy,
hosted access or owner-DB access was performed.

**Code state.** Branch `audit/2026-12-20-phase3`; Phase 3 starting HEAD (and Phase 2 final)
`bcc491e233a48e2eb08773f53358685a4443f494`. `desktop-rust/` has **no committed changes** in the Phase 3 commits examined (`bcc491e2..ed5d4d96` at
the time of writing (the lead was still committing other workstreams): 0 files changed; `git diff --stat bcc491e2 HEAD -- desktop-rust` empty). The
only working-tree changes in `desktop-rust/` are the two lead-approved **test-only** fixes listed in
§2.4/§2.5 (`patches/test-only-fixes.diff`; not yet committed when this document was written — the
lead commits).

## 1. Environment and evidence

| Item | Value |
|---|---|
| Host | Linux 7.0.0-48-generic x86_64, Ubuntu 26.04.1 LTS, 16 logical cores, ~15 GiB RAM |
| Rust | `rustc 1.100.0 (0ef1bc386 2026-11-09)`, `cargo 1.100.0 (3acc79c0c 2026-11-05)` |
| Target dir | `CARGO_TARGET_DIR=/mnt/dev-data/cargo-target` (shared cache); repository `desktop-rust/target` not used |
| Windows host | **Absent**; no `cmd.exe`/wine; `rustup` has only `stable-x86_64-unknown-linux-gnu` toolchain; Docker is `linux/x86_64` (see `evidence/rust/windows-host-absence.txt`) |
| Disposable stack | `notelikeus-p3bt`: API `http://127.0.0.1:57326`, DB `57325`, Mailpit `57324`, Worker `http://127.0.0.1:8787`; project id `notelikeus-p3bt`; 47/47 migrations; keys held in mode-600 `/tmp/notelikeus-p3bt/stack.env` and never copied into evidence |
| Independent QA stack | `notelikeus-p3qa`: API `56326`, DB `56325`, Mailpit `56324`, Worker `8788`; identity and key/Worker wiring verified read-only; **not written to** by these live lanes (email budget preserved for QA) |
| Forbidden systems | Owner DB `supabase_db_notelikeus` (54325), Phase 2 stack `notelikeus-qa2`, hosted production and all cloud APIs were not started, connected to, migrated or modified |
| HEAD when written | `ed5d4d96` (`audit/2026-12-20-phase3`); desktop-rust committed diff vs `bcc491e2` empty; only approved test-only working-tree changes |

Evidence lives under [`evidence/rust/`](evidence/rust/).

## 2. D1 — Rust gates and live Supabase execution

### 2.1 Offline gates

Run from `desktop-rust/` with the shared target cache; no network (`--offline`).

| Gate | Command | Result |
|---|---|---|
| Format | `cargo fmt --all -- --check` | **PASS** (exit 0; before and after test fixes; logs `logs/fmt-offline.log`, `logs/test-offline-rerun.log`) |
| Clippy | `cargo clippy --workspace --all-features --all-targets --locked --offline -- -D warnings` | **PASS** (exit 0, 0 warnings, 4m49s; log `logs/clippy-offline.log`) |
| Workspace tests (first run) | `cargo test --workspace --all-features --locked --offline` | **FAILED once** in `nlk-native` `tests/ui.rs::the_native_window_end_to_end` — pre-existing cleanup flake (`remove_dir_all` → `DirectoryNotEmpty`, `ui.rs:874`); log `logs/test-offline.log`. The 12 `nlk-native` test binaries before it passed (53 passed, 2 ignored); cargo stopped before running the `notelikeus-app`/`notelikeus-core`/`nlk-cli` test targets. |
| Isolated UI rerun | `cargo test -p nlk-native --all-features --locked --offline --test ui -- --nocapture` | **PASS 1/1** (13.34s; log `logs/test-ui-rerun.log`) — confirms load-sensitive flake, not a product regression |
| Workspace tests (after two approved test-only fixes) | `cargo test --workspace --all-features --locked --offline --no-fail-fast` | **PASS** (exit 0; **206 passed, 0 failed, 6 ignored** across 22 test runners + 3 zero-test doc-test runs; 12 min wall-clock under host contention; log `logs/test-offline-rerun.log`, counts `logs/offline-test-counts.txt`) |

**Per-crate totals in the post-fix run:** `notelikeus-core` 101 passed / 3 ignored (lib 24, contracts
11, http_replies 14, live_supabase 6 no-op, query 10, store 16 / 2 ignored, sync_scenarios 15,
writer 5); `notelikeus-app` 51 passed / 1 ignored; `nlk-native` 54 passed / 2 ignored (lib 44,
editor_screens 1, field_contrast 1, focus_screens 1, library_screens 1, live 2 no-op, perf 0 / 2
ignored, rtl 1, screens 1, text_scale_screens 1, ui 1); `nlk-cli` 0 tests; doc-tests 0. Clippy was
run on the unmodified desktop-rust tree before the two test-only edits; it was **not re-run after the
edits** because the QA emulator needed the host (the edits are assertions and a retry-helper call in
tests only, and `fmt` + the full workspace tests pass after them). Re-run clippy in CI or after the
emulator stops for a post-edit clippy artifact.

**Offline vs live distinction.** The first/rerun workspace invocations have no `NLK_TEST_*` variables,
so every live test entry point returns early (or skips) and is still counted as “passed” by cargo:
`notelikeus-core` `tests/live_supabase.rs` (6 tests, source `#![cfg(feature = "http")]`; each calls
`live_or_skip!`), `notelikeus-app` live tests (2, each prints `skipped: set ...` and returns), and
`nlk-native` `tests/live.rs` (2; one returns early when vars are absent, the other prints a skip).
The offline suite therefore proves **compilation and offline behaviour only**; §2.3 is the actual
live execution.

### 2.2 Stack identity and safety checks before live use

Recorded in `evidence/rust/live/stack-identity.txt` and `live/p3bt-readback-after-live.txt`:

- `PROJECT_ID=notelikeus-p3bt`; Docker labels `com.docker.compose.project=notelikeus-p3bt`,
  `com.supabase.cli.project=notelikeus-p3bt`; DB/API/Mailpit/Studio ports 57325/57326/57324/57328.
- 47 migrations applied; latest `20261220000000`, `20261220010000`, `20261220020000`.
- DB catalog readback: `finalize_note_attachment_put` (6- and 7-arg overloads) ACL is
  `postgres=X/postgres,service_role=X/postgres` (authenticated EXECUTE revoked);
  `finalize_note_attachment_put_worker` exists with service_role ACL.
- Worker `8787` responds (`GET /v1/account` → 405, expected), `wrangler.toml` `SUPABASE_URL =
  http://127.0.0.1:57326`, and Worker `.dev.vars` anon/service keys hash-match `stack.env`
  (`sha256` prefixes `bf1725a8f98b` / `70541e07fd4f`; secret values never written to evidence).
- Mailpit started empty (0 messages); 2 email codes consumed by the two OTP tests; `user` sign-ups are
  not rate-limited by the `sign_in_sign_ups=1000` setting used on the QA stack.
- All tests used throwaway `*@example.test` accounts; no production or owner data; no resets/restarts.

`notelikeus-p3qa` was also inspected read-only and matched (project labels, 47 migrations, trusted
finalize ACLs, Worker 8788 wired to 56326 and key-hash-matching). It was left untouched for QA.

### 2.3 Live results

All executed against `notelikeus-p3bt` with `NLK_REQUIRE_LIVE=1` and the local stack/Worker env
(redacted logs under `evidence/rust/live/`). Stack was verified stable by `backend-p3` for this
window; no negative controls/races were running concurrently.

| Lane | Command (from `desktop-rust/`) | Tested code HEAD | Result | Log |
|---|---|---|---|---|
| Core live_supabase | `cargo test -p notelikeus-core --features http --locked --offline --test live_supabase -- --test-threads=1 --nocapture` | `426f4e73` (desktop-rust identical to `bcc491e2`) | **6 passed, 0 failed, 0 skipped** (3.59 s) | `live/core-live_supabase.log` |
| Native window live | `cargo test -p nlk-native --all-features --locked --offline --test live signing_in_syncing_and_reviewing_a_conflict_through_the_window -- --test-threads=1 --nocapture` | `a40cb509` | **1 passed, 0 failed; 1 filtered out** (2.49 s) | `live/native-window-live.log` |
| App live sync + Worker images (before fix) | `cargo test -p notelikeus-app --all-features --locked --offline --lib signed_in -- --test-threads=1 --nocapture` | `426f4e73` | **2 passed, 1 failed** (`signed_in_notes_sync...`, service.rs:2239, `left: 1, right: 2`) | `live/app-live-sync-and-images.log` |
| App live sync + Worker images (after test-only fix) | same command | `a40cb509` + working-tree test fix | **3 passed, 0 failed** (2 live + 1 offline; 3.83 s) | `live/app-live-sync-and-images-green.log` |

What each lane actually exercised:

- **Core `live_supabase` (6/6):**
  - `two_devices_on_one_account_converge_and_keep_both_versions` — two devices, concurrent edit →
    conflicted copy kept, delete-vs-edit copy kept, repeated sync is a no-op.
  - `what_the_rust_client_writes_is_what_the_other_clients_read` — `fetch_full_snapshot` sees the
    Rust-written note with server timestamp.
  - `accounts_cannot_see_or_touch_each_others_notes` — RLS hides Bob's view; Bob writing the same
    note id creates his own row and does not alter Alice's.
  - `a_bad_token_is_unauthorized_and_a_refresh_gives_a_working_one` — bad token → Unauthorized; refresh
    produces a working token.
  - `signing_in_with_an_emailed_code` — OTP request, Mailpit read, wrong-code refusal, verify, sync.
  - `positioned_image_syncs_across_devices_and_survives_legacy_client_edits` — **trusted finalization**:
    service-role call to `finalize_note_attachment_put_worker` with verified owner; positional
    attachment metadata hydrated on device B; legacy 16-arg `apply_note_change` title/body edits;
    placement clear propagating. DB readback confirmed one committed `att-*` row (`image/png`,
    `size_bytes=3`, owner-derived `object_key`).
- **Native window live (1/1):** real `AppWindow` headless with emailed-code sign-in, guest→signed-in
  separation, note creation/sync, conflict review via accessible labels, sign-out; 1 email consumed.
- **App live sync/images (3/3 after fix):**
  - `signed_in_images_upload_between_installs_and_delete_through_local_worker` — image upload through
    Worker `8787` (trusted path + R2), second install download, Worker download, remove image →
    `NotFound`, delete note. **Deletion and Worker/trusted finalization** exercised.
  - `signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes` — after the test fix:
    sign-in queues nothing and offers guest notes; only the account note uploads; second install sees
    only that note; explicit `import_guest_notes()` copies the guest note and uploads it; second
    install then sees both; restart/sign-out leave no duplicate. **Guest isolation + Import + sync.**
  - `failed_signed_in_store_load_preserves_guest_notes` — offline unit test included by the filter.
- **DB readback before reset** (`live/p3bt-readback-after-live.txt`): 7 `nlk-rust-*` users, 3
  `nlk-native-*` users, 2 `nlk-app-*` users; notes included an imported `written as a guest`; 3
  committed attachment rows; 2 Mailpit messages.

**Coverage mapping for the requested contracts**

| Asked verification | Where verified | Status |
|---|---|---|
| Positional image / trusted finalization | Core live `positioned_image_syncs...` + DB ACL/row readback; App live Worker image lane | **Executed live, passed** |
| Owner isolation | Core live `accounts_cannot_see_or_touch_each_others_notes`; App live guest-separation assertions | **Executed live, passed** |
| Deletion | Core live conflict test deletes notes; App live removes image via Worker (`NotFound`) and deletes note | **Executed live, passed** |
| Retry | Offline `sync_scenarios::a_lost_reply_is_retried_without_a_duplicate` + `repeating_a_sync_changes_nothing`; live repeated-sync no-op; Worker/DB retries covered by backend lanes | **Offline + repeated-sync live; no live fault-injection lane exists** |
| Sync contracts | Offline `contracts` / `sync_scenarios` / `http_replies` + live convergence, interop snapshot, legacy-client edits, conflict rules | **Executed (offline + live), passed** |

### 2.4 Findings and fixes from live execution

**F-R1 (P3, test-only, pre-existing): stale app live test after guest adoption.**
`notelikeus-app`'s `signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes` asserted
`laptop.account().waiting == 2` and expected the guest note on the second install. The guest-adoption
contract (`docs/GUEST_ADOPTION.md`) and Rust implementation (`service/guest.rs`) keep guest notes in
`__guest__` on sign-in and queue nothing until explicit Import; the unit test
`signing_in_offers_the_guest_notes_and_moves_nothing` enforces that. Commit `ea6a56b6` (#600) changed
the preceding assertion to `list().is_empty()` but left the later expectations stale. The failure is
**not a product defect** and **not caused by Phase 3**; it was never caught because app-level live
tests are not run by CI. Fixed test-only (lead-approved) by asserting `waiting == 0` + the
`GuestNotesOffer { notes: 1, pictures: 0 }`, syncing only the created account note, then exercising
explicit `import_guest_notes()` + sync and verifying both installs converge. Red log:
`live/app-live-sync-and-images.log`; green log: `live/app-live-sync-and-images-green.log`.

**F-R2 (P3, test-only, pre-existing): `nlk-native/tests/ui.rs` cleanup race.**
The single master UI test runs many scenarios; three end-of-scenario cleanups called
`std::fs::remove_dir_all(dir).unwrap()` while the notes writer thread could still be finishing a save,
causing `DirectoryNotEmpty` under load (`ui.rs:441/874/892`). Other scenarios already use the retrying
`remove_test_dir` helper. The first full workspace run hit the `ui.rs:874` site; isolated rerun passed.
Fixed test-only (lead-approved) by using `remove_test_dir(dir)` at those three sites (`ui.rs:441,
874,892`, where the existing helper retries `remove_dir_all` for up to 200×5 ms). After the fix the
full workspace rerun `--no-fail-fast` passed including `tests/ui.rs` 1/1 (10.38 s). No product code
changed.

**F-R3 (CI coverage gap, P3):** `.github/workflows/desktop-rust.yml` runs live tests only for
`notelikeus-core --test live_supabase` (job `live`) and `nlk-native --test live` (job `native-live`).
The `notelikeus-app` live tests (`signed_in_notes_sync...`, `signed_in_images...`) are not invoked by
any workflow, and they do not honour `NLK_REQUIRE_LIVE`; they silently skip when env is absent. That is
how F-R1 survived since #600. Recommendation: add a small `notelikeus-app` live step to the
`native-live` job (or a job using the same stack/Worker) and make the app live tests fail under
`NLK_REQUIRE_LIVE=1` when env is missing. Not implemented here (CI scope owned by `ci-p3`/lead).

### 2.5 Not run / residual gaps

- **`nlk-native --test live a_large_web_image_syncs_and_restores_on_windows`** (the >7 MB web recovery
  fixture lane) was **not run by `rust-p3`** (fixture not yet produced; p3bt email budget consumed).
  **QA later ran it independently** on p3qa at final candidate `0ad1445e`:
  **1/1 PASS** (`a_large_web_image_syncs_and_restores_on_windows`, 11.13 s; QA
  `logs/rust-native-recovery-p3qa.log`), closing the lane gap on Linux/native live stack; it is
  still not a Windows runtime run.
- No Rust live **account-deletion/cloud-wipe** E2E exists; server-side account deletion is covered by
  the backend/QA lanes. The app live image test covers attachment/note deletion through the Worker.
- No live **lost-reply/retry fault-injection** lane exists; retry is covered by offline
  `sync_scenarios` and repeated-sync live assertions.
- The p3bt stack was built from committed DB/Worker SQL at baseline; QA will rebuild stack+Worker at
  the final integrated candidate SHA and may spot-check these lanes. Live logs record the exact
  stack state, tested SHAs and counts so they can be re-associated.

## 3. D2 — Windows runtime assessment (BLOCKED) and D-12

### 3.1 Host availability — BLOCKED

No Windows host exists in this environment (`evidence/rust/windows-host-absence.txt`): Linux only, no
MSVC toolchain/host, no `cmd.exe`/wine, Docker is Linux. Therefore **no Windows artifact was built or
run**, and these areas remain **NOT RUN**: real window loop, DPAPI key wrap/unwrap, SChannel HTTPS,
Win32 tray/notifications, Windows IME, real Arabic font fallback/shaping, UIA/Narrator, Windows
high-contrast theme, DPI scaling, installer/uninstaller, single-instance hand-off on Windows,
Authenticode. Linux headless Slint tests (`rtl`, `screens`, `ui`, `editor_screens`, etc.) use the
software renderer + plaintext test key protector and are **not** Windows evidence.

### 3.2 `WINDOWS_CHECKLIST.md` review

The Phase 2 checklist (`../2026-12-20-phase2/evidence/qa/WINDOWS_CHECKLIST.md`) is an accurate
procedure: it states up front that nothing was verified on Windows; its build commands match
`.github/workflows/desktop-rust.yml` (`fmt`, full-workspace `clippy -D warnings`, full-workspace tests
on `windows-latest`); its runtime rows W1–W17 cover launch, persistence, DPAPI, RTL, Pure black copy,
toolbar/keyboard, checklists, sign-in/sync, conflict/wipe, pictures, reminders/tray, single instance,
backup/restore, deletion, accessibility/DPI, IME and packaging. The environment variable names in §2
(`NLK_RUST_DATA_DIR`, `NLK_SUPABASE_URL`, `NLK_SUPABASE_KEY`) match the code, and the packaging/CI
description (§1/§4) matches `package.ps1` (ZIP + `.sha256` + `cyclonedx` SBOM) and the release job
(install-and-launch smoke, attestation, attach).

Recommended additions when it is next run on a real host:

1. Add a **D-12 row**: at the 640×480 minimum (and at 100/125/150% DPI), scroll a multi-note library
   and confirm the FAB never covers a card's timestamp/top-right row.
2. Add a **legacy migration row**: import a real v3 JSON and v4 `.nlkbak` exported by the **2.9.0
   MSI** into Rust; and optionally sync a 2.9.0 library to the same account and pull it in Rust.
3. Note that Linux CI `live`/`native-live` jobs do not exercise the app-level live tests; the
   Windows `test` job runs workspace tests without `NLK_TEST_*` so live tests are no-ops there.
4. Clarify that the `windows-latest` jobs test compile/clippy/headless-ish unit tests only; the
   interactive checklist is manual (already stated in §4).

### 3.3 D-12 — FAB / card timestamp at 640×480

**Source facts (verified):** window minimum is `640×480` (`app.slint:2314-2315`); sidebar is 240 px
(or 72 px collapsed) and the notes area is the remaining width. The grid's cards live inside a
`ScrollView` with `padding-left/right: 24px`, `padding-bottom: 88px`, `spacing: 16px`; column count is
`floor((visible-width - 48 + 14) / (300 + 14))` (min card 300 px), so at 640 px the grid is **one
column** (width 352 px expanded / 520 px collapsed). The FAB is an **overlay** in the same rectangle:
`x = parent.width - 84`, `y = parent.height - 84`, 56×56, so its left edge is 84 px from the right
edge and it occupies the bottom 28–84 px of the viewport. Therefore the FAB overlaps the rightmost
card horizontally by 56 px at every width; any card whose top-right timestamp row lands in the FAB's
vertical band is covered while scrolling. `padding-bottom: 88px` only protects the last card at
maximum scroll; it does not stop a card's top row passing under the FAB at intermediate scroll
positions.

![D-12 headless 640x480: the FAB covers the Groceries card timestamp](evidence/rust/d12/screens/windows-light-640x480.png)

**Headless reproduction (Linux software renderer, not Windows).** To avoid another expensive cargo
build while QA needed the host for the emulator, the overlap was rendered with the **already-built
headless `screens` test binary** (`tests/screens.rs`, current source; UI source unchanged by Phase 3)
via `NLK_SCREENSHOT_DIR=.../d12/screens`. The existing four-note library at the 640×480 minimum
(`windows-light-640x480.png`, `windows-dark-640x480.png`) shows the second row's **Groceries** card
with its timestamp covered by the FAB: only the leading `4` of `4:45 PM` is visible and the rest is
behind the black `+` button. Pixel/geometry measurements (`d12/d12-640x480-measurement.txt`):

- Source geometry: notes area x=240..640 (sidebar 240), top bar + filter strip 108 px, so the notes
  rectangle is 372 px tall; FAB (56×56) at `x=parent.width-84`, `y=parent.height-84` → window
  **x=556..612, y=396..452**; grid one column x=264..616; Groceries card starts ~y=388 and its
  top-right timestamp row is ~x=548..608, y≈408..424.
- Light frame pixel scan: near-black FAB region bbox **(557,397)-(610,450)**; timestamp ink left of
  the FAB only at **x=548..555** (the leading `4`), i.e. the FAB begins at x=556 and covers the rest.
  Dark frame shows the same leading `4` at x=548..554 and the same FAB position.
- `windows-light-1280x720.png` shows the FAB at x=1196..1252 over the rightmost card's column and
  *below* the visible cards (cards end ~y=535), so the overlap occurs whenever scrolling puts a
  right-column card's top row into the bottom 28–84 px band; it is not limited to 640×480.

This is a fresh, current-source **headless** reproduction of the D-12 geometry; it is **not** Windows
runtime evidence (fonts, DPI, real window loop differ), so D-12 remains **BLOCKED/RUNTIME-UNVERIFIED
ON WINDOWS**. The earlier statement "not re-captured at HEAD" is superseded for the headless
renderer; a real Windows 11/MSVC 640×480 capture at 100/125/150% DPI is still required.

**Minimal fix options (proposals only; no source edit made):**

1. **Recommended — reserve a FAB-safe right gutter in notes view.** Add an inset property (e.g.
   `root.view == View.notes ? 88px : 24px`), use it for `grid-wrap` right padding and in both
   `column-count` and `column-width` formulas (total horizontal inset 112 px while the FAB is shown),
   and reduce `grid-wrap` bottom padding from 88 px to ~24 px (the FAB then overlays only empty
   gutter). Cards end 4 px left of the FAB at every scroll position and width. At 1280 px the current
   3-column layout still fits (column width exactly 300 px; `(1040-112+14)/314 = 3`), 1920 px stays 4
   columns, 1024 px stays 2, 640 px is 1 column (288 px wide expanded / 456 px collapsed).
   Trade-offs: rightmost-column cards lose ~60 px width (640 expanded cards are 288 px, below the
   nominal 300 px minimum); archive/trash can keep the 24 px inset (no FAB). Needs a regression test
   asserting FAB/card-timestamp non-overlap at 640×480 and 1280×720 (the current `screens.rs` only
   checks that controls are inside the window), plus a Windows visual pass.
2. **Move the FAB into layout** — a fixed bottom action strip outside the `ScrollView`, or a `+`
   button in the top command bar. Removes the overlay entirely and keeps cards wide; costs ~64–88 px
   of list height at 480 px (or crowds the top bar at 640 px), changes the desktop visual design and
   every screenshot, and still needs Windows verification. Higher design risk.
3. **Narrow-window mitigation only** — hide/reposition the FAB below a width threshold. Cheap but
   leaves the overlay overlap at wider windows and removes the visible add affordance at 640 px; not
   recommended as the only fix.
4. **Bottom-padding-only tweaks** — already present (88 px) and insufficient for intermediate scroll
   positions; not a fix.

**Recommendation:** do not blind-edit. If the owner wants a change before a Windows host pass, option 1
is the smallest source-only candidate and can be regression-tested headlessly; it still needs a
Windows screenshot pass (and 100/125/150% DPI) before D-12 is called fixed.

### 3.4 Legacy 2.9.0 → Rust migration: evidence and gaps

**Evidence for the documented path** (sync, or Export backup → Import in Rust):

- **Backup contract fixtures are byte-identical between `v2.9.0` and HEAD** (`git diff --stat v2.9.0
  HEAD -- contracts/backup` empty): `v3-kotlin-export.json`, `v3-cross-platform-rich.json`,
  `v4-kotlin-bundle.nlkbak`, `v4-positioned-image.nlkbak`, `v4-bundle-manifest.json` etc. The Kotlin
  exporter/jvm bundle code changed by only 3 lines since v2.9.0 (a `GuestAdoptionBlocking` precondition
  added; no format change), and the Rust tests import those Kotlin fixtures:
  `nlk-native/src/backup.rs::v4_kotlin_and_web_bundles_import_and_round_trip`, the positioned-image
  import test, and `notelikeus-app/src/service.rs::v3_kotlin_and_web_fixtures_match_expected_normal_form`
  (`v3-kotlin-export.json`, `v3-cross-platform-rich.json`). So Rust's backup importer is tested
  against the same format 2.9.0 wrote, including pictures/placement and rich v3 fields.
- **Sync path compatibility with DB-02:** neither the shipped 2.9.0 Kotlin client nor the shipped Rust
  client calls the legacy finalize RPC directly; their attachment uploads go through the
  attachments Worker (only the old Rust *live tests* called the direct RPC, fixed in `200ae2e0`).
  2.9.0 clients therefore remain compatible with the Worker-first DB-02 rollout (they depend on the
  new Worker; Worker-to-old-DB fallback is exercised by backend lanes).
- **Documented instructions:** `docs/DEPLOYMENT_RUNBOOK.md` §8.2, `CHANGELOG.md` 2.9.0 notes and
  `desktop-rust/README.md` ("Migration path") all say: sync the account, or export a v3/v4 backup from
  the MSI settings and Import it in Rust. Direct reading of `~/.notelikeus` is deliberately refused
  (separate sealed stores, different keys).

**Gaps / risks:**

- **No end-to-end 2.9.0 → Rust rehearsal exists** on any host: no real MSI export file has been
  generated and imported; the evidence is contract fixtures + unit/integration tests (plus no Windows
  runtime). The fixtures are small synthetic libraries, not a representative real 2.9.0 library
  (labels/checklists/reminders/dates/colours/pictures/placement).
- **The 2.9.0 sync path was not rehearsed against a hosted/local stack** from an actual 2.9.0 build:
  sign-in/CAPTCHA behaviour, attachment uploads and upload ordering on 2.9.0 against the Phase 3 Worker
  are not executed. (No production access; not run on p3bt either.)
- **Quarantine trap:** once a Kotlin desktop library is opened by a build with Room v14,
  `MIGRATION_13_14` records `legacy_library_quarantine` and `startDesktopLibrary` refuses to start;
  2.9.0 cannot open v14. The memo correctly notes quarantined libraries remain unrecoverable by the
  unsupported app; the only documented escape is sync from a still-working 2.9.0 or backup/import.
  There is no in-app recovery export for quarantined Kotlin libraries.
- **Legacy Kotlin desktop still auto-adopts guest notes** on sign-in (`LocalAccountIsolator`); it
  does not implement the guest-adoption contract (frozen/unsupported). Migration messaging should keep
  that explicit.
- `WINDOWS_CHECKLIST` currently tests Rust-exported backup round-trips (W13), not a 2.9.0-exported
  backup; add one.

## 4. D3 / ARCH-01 — validation of the freeze memo and plan (no execution)

**Validated as accurate:**

- `composeApp` has `androidTarget()` + `jvm("desktop")` (`composeApp/build.gradle.kts:208,215`).
- `jvmMain` has **9 files** and is genuinely shared: `androidMain` and `desktopMain` both
  `dependsOn(jvmMain)` (`build.gradle.kts:254-259,305-306`); Android code uses
  `AttachmentBytesCodec`/`AttachmentAtRestMigrator`/`BackupBundleTransfer`/`BlobTransportCloudAttachmentSource`
  (`androidMain/.../AndroidAttachmentBytesProtector.kt`, `androidMain/.../PlatformModule.kt`), and
  `AttachmentBytesCodecTest`/`AndroidPictureSealingTest` already live in `androidUnitTest`.
- `desktopMain` has **52 files**; `desktopTest` has **106 files / 593 `@Test` methods** (memo says 105
  classes — at Phase 2 final `4f4b2e6f` it was 104 files; two tests were added in Phase 2, below).
- `desktop.yml` defines `build` (`Desktop build (run)`), `windows-crypto (run)`, `package (run)` and a
  `required-checks` gate whose matrix names are exactly **`Desktop build`, `windows-crypto`,
  `package`** (`.github/workflows/desktop.yml:59-251`). `docs/audit/REMAINING_WORK.md:68` (2026-11-17)
  lists 12 required merge checks including those three; live GitHub branch-protection state was
  **not** verified (no hosted access).
- Last MSI release is `v2.9.0` per tags/CHANGELOG/runbook; `desktop.yml`'s `package` job builds and
  smoke-tests a distributable but **does not attach/publish an MSI** (the attach job was retired);
  the Rust release job is the only Windows publisher.
- `MIGRATION_13_14` creates `legacy_library_quarantine` and inserts a marker for any populated
  pre-existing library (`DatabaseMigrations.kt:244-267`); `startDesktopLibrary` returns `false` when
  the marker exists and `main.kt` closes the DB, warns and exits 1 with "needs recovery". 2.9.0 cannot
  open the v14 schema.
- The legacy Kotlin desktop still auto-adopts guest notes via
  `DesktopSyncManager.onSignedIn → LocalAccountIsolator.isolateIfAccountChanged` (comment at
  `LocalAccountIsolator.kt:14`: "a first-ever sign-in still uploads guest notes"); it does not use the
  guest-adoption offer/Import flow.
- `generateAppVersion` and `verifyReleaseBackendConfig` are used by Android (the AAB depends on
  `:composeApp:verifyReleaseBackendConfig` in `androidApp/build.gradle.kts:201`), so the memo is right
  to keep both. `verifyComposeLine` is desktop-only (`desktopRuntimeClasspath`, wired to `desktopTest`).

**Corrections / gaps in the freeze plan (owner should see before approving):**

1. **Desktop UI test harness is the bigger relocation problem.** 32 of the 106 `desktopTest` files are
   Compose UI tests (`androidx.compose.ui.test`/`runComposeUiTest`) covering commonMain screens,
   semantics, accessibility and layout; `androidUnitTest`/`commonTest` have **0** such tests and
   `android.yml` runs only `testDebugUnitTest` (plus instrumented tests on devices). The memo names
   `RpcSignatureContractTest` → `commonTest`, bundle tests and `BoundedAttachmentReadTest` →
   `androidUnitTest`, and says to audit remaining tests — but it does not call out the 32-file UI
   harness or how it will keep running after `jvm("desktop")`/`desktopTest`/`compose.desktop` are
   removed. Moving them to `androidUnitTest` needs a working Compose/Robolectric harness; otherwise a
   separate JVM UI-test source set (or accepting loss of UI-test coverage) is required. This is the
   main cost/risk of freeze.
2. **Two Phase 2 tests were added in `desktopTest`** (so "unchanged by Phase 2" is not exactly true):
   `ui/auth/GuestAdoptionDialogUiTest.kt` (AND-G1 dialog) and
   `ui/editor/EditorSaveFailureFlowTest.kt` (AND-S2 Retry/Discard). They verify Android-facing UI and
   are not named in the relocation list; they would stop running when desktop CI is retired.
3. **More `jvmMain` tests than named:** `BackupFileReadsTest`, `BundleExportHeapTest`,
   `BundleImportHeapTest`, `CompleteBundleExportTest`, `DesktopAttachmentCryptoTest` and
   `BackupBundleCodecTest`/`BackupBundleTransferTest` all target shared `jvmMain`/`commonMain` code
   (`java.io`/okio/javax.crypto), not desktop-only DPAPI/JDBC/tray code. They belong with the
   backup-bundle relocation set (to `androidUnitTest` or a JVM test source set), not in the
   "delete truly desktop-only" bucket.
4. **`RpcSignatureContractTest` → `commonTest` is not a straight move:** it currently uses
   `java.io.File` to walk `supabase/migrations` and lives in `desktopTest`; `commonTest` cannot use
   `java.io.File` (commonTest already has an okio-based `ContractFixtures` helper) and does not see
   `jvmMain`. It can move to `androidUnitTest` as-is, or to `commonTest` after switching file reads to
   okio. `contracts/README.md` also names its `composeApp/src/desktopTest` location and must be
   updated.
5. **CodeQL java-kotlin compiles the desktop target.** `.github/workflows/codeql.yml:114` runs
   `./gradlew :composeApp:compileKotlinDesktop :composeApp:compileDebugKotlinAndroid`; removing the
   target without editing this job breaks the required `Analyze (java-kotlin)` check. The memo's CI
   list omits this.
6. **Other stale references to update if frozen:** `docs/DEPLOYMENT_RUNBOOK.md` §3 secret table still
   lists `desktop.yml` (`VITE_*`, captcha); `docs/PLATFORM_FEATURES.md` and `README.md` still list the
   Compose MSI/desktop test commands; `.github/dependabot.yml` comments and `gradle` desktop deps;
   `docs/DECISIONS.md` has no ARCH-01 entry yet (memo sequencing asks for one). Verify `desktop.yml`
   `changes` filter's Kotlin checks vs `android.yml` coverage after deletion.
7. **Branch-protection coordination (live, not performed):** required checks `Desktop build`,
   `windows-crypto`, `package` must be removed from `main` branch protection **before or with**
   deleting/retiring `desktop.yml`; otherwise PRs wait forever on checks that never report. Because
   `desktop.yml` starts on every PR (for required-check reporting), its deletion changes required-check
   behaviour for all PRs. The owner/GitHub admin must do this; it cannot be validated from the repo.
8. **Migration/rollback impact:** freeze means no new MSI; 2.9.0 users keep their app and move via sync
   or backup/import; no automatic Room/SQLCipher migration into Rust; quarantined Kotlin desktop
   libraries remain unrecoverable by the app; source-build users lose `:composeApp:run`; Android and
   shared `jvmMain`/DB schema are unaffected; rollback (restoring the target/CI) is non-trivial once
   tests are moved/deleted and the MSI release path is retired.

**Verified commands for this section:** see `evidence/rust/arch01/ARCH01_FACTS.txt` (file counts,
`git diff --stat v2.9.0 HEAD -- contracts/backup`, grep line references, `desktop.yml` names,
`android.yml` test tasks, `codeql.yml` desktop compile).

**Owner decision:** unchanged from `OWNER_DECISIONS.md` #1 and memo: freeze is the recommended
direction, but approve the expanded relocation plan (UI harness + 32 tests + Phase 2 additions +
CodeQL/doc/runbook updates + branch protection) before any removal. No removal was executed in Phase 3.

## 5. Evidence index and reproducibility

| Path | Contents |
|---|---|
| `environment.txt` | kernel, branch/SHA, rustc/cargo, target dir |
| `windows-host-absence.txt` | proof no Windows host/toolchain/runtime |
| `logs/fmt-offline.log`, `logs/clippy-offline.log`, `logs/test-offline.log` | pre-fix offline gates and the one flake failure |
| `logs/test-ui-rerun.log` | isolated `ui` rerun after flake (pass) |
| `logs/test-offline-rerun.log`, `logs/offline-test-counts.txt` | post-fix fmt + full workspace `--no-fail-fast` run and parsed exact counts |
| `live/stack-identity.txt` | p3bt project identity, ports, migrations, ACLs, Worker wiring, email count (no keys) |
| `live/core-live_supabase.log` | 6/6 live core tests, redacted, exit 0 |
| `live/native-window-live.log` | 1/1 native window live test, 1 filtered out, exit 0 |
| `live/app-live-sync-and-images.log` | red (2 pass / 1 fail) app live lane before test fix |
| `live/app-live-sync-and-images-green.log` | green (3/3) app live lane after test fix |
| `live/p3bt-readback-after-live.txt` | DB readback of synthetic live rows before reset (p3bt was then reset/torn down by backend-p3 after the DONE message; logs preserved) |
| `d12/screens/` (all rendered frames), `d12/screens-render.log`, `d12/d12-640x480-measurement.txt` | prebuilt headless `screens` render + pixel/source geometry measurements; `windows-light/dark-640x480.png` show the overlap |
| `patches/test-only-fixes.diff` | exact approved test-only diff applied in working tree (2 files, +25/−7 lines) |
| `arch01/ARCH01_FACTS.txt` | commands/facts validating the freeze memo |
| `README.md`, `SHA256SUMS` | short evidence index and SHA-256 checksums of every file |

**Limits.** Linux host only; no Windows runtime, no Windows package or DPAPI/SChannel/tray/IME/Narrator
evidence; no hosted production access; no live retry fault-injection or Rust account-deletion E2E; the
web-recovery >7 MB native live fixture lane was not run inside this window; clippy was not re-run
after the two test-only edits; branch-protection state is unverified live; the p3qa stack/Worker may be rebuilt by independent QA at the final integrated SHA.
Nothing in this report authorizes a release, tag, deploy or migration.

# Audit pass of 2026-12-03: NLK-01 to NLK-15

Base: `main` at `49f00168`, clean working tree. This pass checked fifteen findings handed over from an
outside review (NLK-01 to NLK-15) against the code as it is now, fixed the ones that could be fixed
from this machine, and recorded the rest. It does not repeat the earlier reports, which stay the
reference for their areas:

| Area | Current reference |
|---|---|
| Sync and data integrity | [`../SYNC_DATA_INTEGRITY_AUDIT.md`](../SYNC_DATA_INTEGRITY_AUDIT.md) (SDI-01 to 06) |
| Security | [`../SECURITY_REVIEW.md`](../SECURITY_REVIEW.md) (SEC-) |
| Performance | [`../PERFORMANCE.md`](../PERFORMANCE.md) (PERF-01 to 09) |
| Feature parity | [`../FEATURE_MATRIX.md`](../FEATURE_MATRIX.md), [`../../PLATFORM_FEATURES.md`](../../PLATFORM_FEATURES.md) |
| Open work | [`../../audit/REMAINING_WORK.md`](../../audit/REMAINING_WORK.md) |

No production data, accounts, databases or deployments were touched. Nothing was pushed.

**Environment limits.** Docker was not running, so no local Supabase stack: the database tests, the
live Rust tests and the Worker tests were not run here. Gradle tests were not run (the machine's
loopback limit is recorded in `REMAINING_WORK.md` §3). No device or emulator was used. Workflow
changes are checked by parsing the YAML and by running their shell logic locally, not by a run on
GitHub.

---

## 1. Verdicts

| ID | Finding | Verdict | Evidence |
|---|---|---|---|
| NLK-01 | Staging shares production resources | **Confirmed; guarded, provisioning blocked** | `scripts/ops/setup-staging.sh` defaulted to the production Worker name (`notelikeus-attachments`) and the production bucket (`notelikeus-attachments-dev`), and accepted the production ref. See §2.1. A real staging stack needs the owner's Supabase and Cloudflare accounts (ENV-1). |
| NLK-02 | Native releases lack a migration gate | **Confirmed; fixed** | Web (`cloudflare-pages.yml`) and Worker deploys ran `require-migrations-applied.sh`; `android.yml` `release`, `desktop.yml` `msi-release` and `desktop-rust.yml` `release` did not. §2.2. |
| NLK-03 | Real multi-device concurrency under-verified | **Partially resolved** | `wipe-lock-race.test.sh` holds two real connections (CI). The Rust two-device test against a real stack existed but never ran anywhere (NLK-07); it now runs in CI. `note-write-race.test.sh` now holds two real `authenticated` sessions writing the same note on the same base revision at once: one applies, the other gets the conflict carrying the winner's version (CI, with negative controls; §2.6). Still unverified: real devices on a real network. |
| NLK-04 | Kotlin-to-Rust migration may lose data | **Partially resolved (by design)** | `desktop-rust/README.md`: the Rust app refuses to read the Kotlin SQLCipher files; the path is a Kotlin backup (`.nlkbak`/v3 JSON) imported into Rust, plus sync for signed-in notes. Imports re-mint ids and keep archived, trashed, labels, checklists and future reminders. Unsynced Kotlin edits come across only through a backup or by syncing before switching. No automatic migration; that is a product decision. |
| NLK-05 | Rust full-state persistence may not scale | **Measured; accepted** | `PERFORMANCE.md` PERF-09: a save at 10,000 notes (4.3 MiB) takes 40–54 ms, after typing stops, under the 100 ms budget. The store is atomic with `.prev` recovery (`notelikeus-core/src/store.rs`). The evidence does not justify a storage migration. |
| NLK-06 | Browser refresh token readable by JS | **Confirmed; accepted risk** | FU-6 in `REMAINING_WORK.md`: the Supabase session is in `localStorage`; the strict CSP is the mitigation. A backend-for-frontend would change every web auth path for a risk that needs XSS first. No change. |
| NLK-07 | Rust live tests pass without a backend | **Confirmed; fixed** | `notelikeus-core/tests/live_supabase.rs` returned early on missing variables, and no workflow set them: 6 tests "passed" without contacting anything. §2.3. |
| NLK-08 | Offline backups omit cloud-only pictures | **Confirmed on Windows (Rust); fixed** | Web (`bundleTransfer.ts`) and Android (`BackupBundleOperations.kt`) already download them. The Rust bundle export skipped them and only counted them. §2.4. |
| NLK-09 | Windows accessibility verification incomplete | **Externally blocked** | Automated Slint accessibility and text-scale tests exist (`nlk-native/tests`). A spoken Narrator/NVDA pass and 200% scaling on hardware need a person. |
| NLK-10 | Large-library and low-memory performance | **Partially resolved** | 1,000/10,000-note measurements on all three clients in `PERFORMANCE.md`. Still open: PERF-04 (Android typing in very long notes), PERF-06/07, and F-07 (large import on a low-memory phone). |
| NLK-11 | Privacy policy misdescribes Rust storage | **Resolved (stale)** | `PRIVACY_POLICY.md` lines 11, 12 and 54 describe the Rust app's AES-GCM store under a DPAPI-protected key, separately from the Kotlin app. |
| NLK-12 | Android and Windows releases coupled | **Resolved (stale)** | Android publishes on a `v*` tag; the MSI and the Rust zip are separate manual dispatches that attach to an existing release (#560). |
| NLK-13 | Several desktop frontends | **Confirmed; owner decision** | Slint (`nlk-native`, the Windows client per FM-02), Tauri (`nlk-tauri`, still built and driven in CI) and the Kotlin Compose MSI (still released). Retiring Tauri or the MSI is a product call; nothing was removed. |
| NLK-14 | Supported versions outdated | **Confirmed; fixed** | `SECURITY.md` listed 2.4.x while 2.8.0 is released. §2.5. |
| NLK-15 | Licensing and contribution terms unclear | **Confirmed; owner decision** | README says "All rights reserved", there is no LICENSE file, Cargo says `LicenseRef-AllRightsReserved`, and `CONTRIBUTING.md` invites pull requests without saying under what terms they are accepted. Choosing a licence or contributor terms is the owner's legal decision; no text was invented. |

---

## 2. Fixes

### 2.1 NLK-01: the staging tools refuse production

- `scripts/ops/setup-staging.sh`: new defaults `WORKER_NAME=notelikeus-attachments-staging` and
  `R2_BUCKET=notelikeus-attachments-staging`. `refuse_production_targets` exits before any network
  call when the project ref or URL is production's (`PRODUCTION_SUPABASE_PROJECT_REF`, default the
  public production ref), when the Worker name is `notelikeus-attachments`, or when the bucket is
  `notelikeus-attachments-dev`. The Worker name is written into the generated `wrangler.toml`.
- `.github/workflows/supabase.yml`: a `staging` dispatch fails when `STAGING_SUPABASE_PROJECT_REF`
  equals `SUPABASE_PROJECT_REF`. The `changes` filter and push paths include `scripts/ops/`, so the
  ops tests run when the scripts change.
- Test: `scripts/ops/setup-staging.test.sh` (`npm run test:setup-staging`, run in `supabase.yml`).
  `npx` and `curl` are stubs that log, and each refusal is checked to make no call. 9 checks pass.
  **Negative control:** against the old script, 5 fail.

### 2.2 NLK-02: every native release checks the database

`android.yml` `release`, `desktop.yml` `msi-release` and `desktop-rust.yml` `release` now link the
hosted project and pipe `supabase migration list --linked` into `require-migrations-applied.sh`
(itself covered by `require-migrations-applied.test.sh`) before publishing. They read the migrations
of the released commit, so an older tag is not blocked by newer migrations. The secrets are
repository secrets (checked by name with `gh secret list`), so the jobs can read them. The runbook's
secrets table says so. **Not run on GitHub:** the first real release will be the first run.

### 2.3 NLK-07: live tests cannot pass without the stack

- `live_supabase.rs`: with `NLK_REQUIRE_LIVE=1`, a missing variable, a missing mail catcher or an
  exhausted email limit fails the test instead of returning early.
- `desktop-rust.yml`: new job `live` (Linux; the core is platform-neutral) starts local Supabase,
  reads its URL and anon key, and runs `cargo test -p notelikeus-core --features http --test
  live_supabase` with `NLK_REQUIRE_LIVE=1`. The workflow now also starts on `supabase/migrations/**`
  and `supabase/config.toml`, so a migration that breaks the Rust client is caught.
- Checked here: without the variables the suite reports `6 passed` (the false pass); with
  `NLK_REQUIRE_LIVE=1` every test fails at the new assertion. **Not run against a stack here** (no
  Docker); the CI job is the first real run. The `nlk-native/tests/live.rs` tests follow the same
  rule and run in their own job (§4, [#568](https://github.com/shareef01/notelikeus/pull/568)).

### 2.4 NLK-08: Windows backups fetch cloud-only pictures

- `notelikeus-app/src/service.rs`: `NotesService::images_missing_locally` lists uploaded pictures with
  no readable bytes here. `ImageSource::fetch_for_backup` downloads one from the Worker and keeps it
  only when it sniffs as a picture and its size equals the note's record (when the record has one).
- `nlk-native/src/controller.rs` `export_bundle_backup`: after the file is chosen, the missing
  pictures are fetched on a background thread (not the notes worker), then the bundle is written as
  before. If the account changes meanwhile, nothing is saved. Pictures that cannot be fetched are
  counted as skipped and the toast says so.
- Tests (`notelikeus-app`): `a_cloud_only_picture_is_fetched_and_kept_for_the_backup` (before the
  fetch the bundle would skip it; after, it carries the exact bytes),
  `a_fetched_picture_that_does_not_match_the_note_is_not_kept` (wrong type, wrong size),
  `an_unreachable_worker_stops_the_fetch_for_every_picture`,
  `pending_pictures_are_never_listed_as_missing`. They use a stand-in Worker on 127.0.0.1.
- Limit: the controller path opens a file dialog and is not covered by the headless UI tests.

### 2.5 NLK-14: supported versions

`SECURITY.md` names 2.8.x and the one-version policy. The `desktop-rust.yml` version step, which
already ties the Rust version to `gradle.properties`, now also fails when `SECURITY.md` does not list
the current minor line, so the next version bump cannot leave it behind. Checked locally both ways.

### 2.6 NLK-03: two simultaneous writes of one note

`scripts/ops/note-write-race.test.sh`, in the style of `wipe-lock-race.test.sh`, opens two real
connections as `authenticated` with one owner's claims, so row-level security applies, and calls the
generation-presenting `apply_note_change` a current client calls. Session A writes on base revision
R and holds its transaction open; session B starts only once A is holding (it waits for A's
`pg_sleep` in `pg_stat_activity`) and writes the same note on R. The test requires that A applies at
a revision above R, that B returns `conflict` with A's revision and title in `current`, and that the
stored row is A's content at A's revision. B blocks on the per-owner lock until A commits, then
reads A's row and conflicts.

`supabase.yml` runs it next to the wipe race, then runs it twice more against a deliberately broken
core `apply_note_change` (restored on exit), and those runs pass only if the race checks fail:
`NOTE_RACE_CONTROL=revision-check` makes the base-revision comparison never conflict (B overwrites
A), and `NOTE_RACE_CONTROL=row-locks` removes both the per-owner advisory lock and the `FOR UPDATE`
on the note row (B reads R before A commits, then overwrites A's write). Either lock alone is
enough for one note; the advisory lock is what keeps revisions of *different* notes in commit order
(#403), which this test does not cover.

---

## 3. Commands run

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` (desktop-rust) | clean |
| `cargo clippy --workspace --all-features --all-targets --locked -- -D warnings` | clean |
| `cargo test -p notelikeus-core --features http --test live_supabase` | 6 passed (no stack: the false pass) |
| same with `NLK_REQUIRE_LIVE=1` | all 6 fail at the new assertion (intended) |
| `cargo test -p notelikeus-app --lib` (the NLK-08 tests) | 4 passed (in the workspace run) |
| `cargo test --workspace --all-features --locked` | see §3.1 |
| `npm run test:setup-staging` | 9 passed; 5 fail against the old script |
| YAML parse of `android.yml`, `desktop.yml`, `desktop-rust.yml`, `supabase.yml` | ok |
| SECURITY.md version check, current and `HEAD` versions | passes; fails on the old file |

Not run: web, Kotlin/Android, pgTAP, Worker and Playwright suites (no web or Kotlin source changed;
no Docker for the database), and any workflow on GitHub.

### 3.1 Rust workspace

`cargo test --workspace --all-features --locked` on the final tree (Windows, MSVC stable,
cargo 1.100.0): **167 passed, 0 failed, 3 ignored**, across 22 test binaries. Of the 167, the six
`live_supabase` tests and the two `nlk-native/tests/live.rs` tests returned early because there was
no local stack: they are counted by the harness as passed but exercised nothing here. That is the
NLK-07 behaviour, which CI now refuses for the core tests and, since #568, for the native ones.

The NLK-08 tests include `an_unreachable_worker_stops_the_fetch_for_every_picture`: offline or with a
refused session, the export stops fetching after the first failure instead of waiting up to 30 s
per picture.

---

## 4. Left open

- **ENV-1 / NLK-01:** create a staging Supabase project, Worker and bucket (owner accounts), set the
  `STAGING_*` secrets, then regenerate `web/.env.staging` with the script.
- **NLK-07 follow-up: done in [#568](https://github.com/shareef01/notelikeus/pull/568)** (a
  follow-up to this pass). `nlk-native/tests/live.rs` applies the `NLK_REQUIRE_LIVE=1` rule, and the
  `desktop-rust.yml` job `native-live` starts local Supabase and the Worker (`wrangler dev --local` on
  127.0.0.1:8787), produces the `NLK_TEST_WEB_RECOVERY_DIR` fixture with the web e2e test that writes
  it (`web/e2e/sync-status.spec.ts`, "a large image survives an interrupted upload…", which Web CI
  skips because it starts no Worker), then runs both tests. The job runs on Linux: Supabase is Linux
  containers, which the Windows runners' Docker cannot run, and separate jobs cannot reach each
  other's localhost. The tests use Slint's headless testing backend and the plaintext key protector,
  so no Windows-only code is on their path; the Windows `test` job still builds and tests the crate.
  Proved on GitHub: run 47004933966 passed both tests against the stack; run 47006545316, with
  `NLK_TEST_ATTACHMENTS_URL` left out on purpose, failed the recovery test. Seen in passing:
  `nlk-native/tests/ui.rs` `the_native_window_end_to_end` failed on Windows in two of three runs ("the
  pinned note is on the first page, first"): it pinned `list().last()`, and notes made in the same
  millisecond sort by random id. [#569](https://github.com/shareef01/notelikeus/pull/569) pins
  "Note 000" by title; run 47012626093, after it merged, passed every job.
- **NLK-04:** decide whether the Rust app should offer a guided "bring notes from the old Windows app"
  step (export in Kotlin, import in Rust), and say in the Kotlin app to sync or export first.
- **NLK-09, NLK-10:** device checks listed in `REMAINING_WORK.md` §3.
- **NLK-13, NLK-15:** owner decisions (retire Tauri / the MSI; licence and contributor terms).

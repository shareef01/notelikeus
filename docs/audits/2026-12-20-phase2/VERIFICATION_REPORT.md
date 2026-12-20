# Phase 2 verification report

All verification was performed on Linux (x86_64), JDK 21, Node 24, offline Gradle where noted. No
production/hosted system was touched. The owner's local Supabase DB (`supabase_db_notelikeus`,
54325) was never started or modified. QA used isolated projects/ports/volumes:
`notelikeus-qa2` (DB 55325 / API 55326) and `notelikeus-bt` (DB 54425 / API 54426, removed).

## Commits verified

Base: `4f4b2e6f` (Phase 1 final). Implementation commits: `9c15b795` (backend), `17988cb1` (CI),
`efd33351` (Android guest/AND-S1), `ef3f8564` (AND-S2), `15f7bf55` (web), `df6d8233` (web
deleted-account reload follow-up), `247cf420` (Android review fixes F1–F5), `200ae2e0` (Rust live
test, legacy authenticated DB test, Worker-first allowlist/secret fixes), followed by this audit's
docs commit.

## Backend / database — independently verified by QA on `9c15b795`

QA archived the committed backend tree into its QA workdir, reset only the isolated QA stack and
re-ran:

| Check | Result |
|---|---|
| Fresh migration replay | **47/47** migrations applied (`schema_migrations=47`), exit 0 |
| pgTAP full suite | **47 files / 611 tests PASS** (was 45/546; includes `notelikeus_attachment_worker_finalize.test.sql` and `notelikeus_pull_changes_limits.test.sql`) |
| DB-03 race script | **9/9** checks pass (finalize-vs-delete refused at ~3.0 s; quota race kept 209,715,200 bytes / 20 rows) |
| DB-03 negative controls | `note-lock`: 4 expected failures caught; `finalize-locks`: 8 expected failures caught (overshoot 220,200,960 bytes / 21 rows); both restored |
| DB-01 / wipe / note-write races | QA independent DB-01/DB-02 race + control pass; wipe-lock 2/2; note-write 5/5 |
| DB-02 abuse | authenticated 7-arg/6-arg → 403 `42501`, 0 rows; authenticated/anon worker RPC → 403/401; real Worker PUT recorded exact bytes/MIME (`70|image/png`) |
| Worker unit/typecheck/lint | **8 files / 210 tests** (was 198), typecheck 0, lint 0/0; deploy/guard tests 8/8 + 19/19 |
| Worker lifecycle E2E (trusted path, service key) | **16/16** |
| Account-deletion E2E (real `wrangler dev --local`) | **36/36** |

QA logs live under `/tmp/notelikeus-phase2-qa/logs/` (`backend-final-dbreset-pgtap.log`,
`backend-final-races.log`, `db02-abuse-final.log`, `worker-guards-final-backend.log`,
`worker-lifecycle-final.log`, `account-deletion-final.log`); selected copies are under
`evidence/qa/` and `evidence/backend/`.

After the review fixes (`200ae2e0`), QA ran the updated `notelikeus_attachment_worker_finalize.test.sql`
(plan 49, including the temporary legacy authenticated-role lanes): **file ok, 49/49**. The same
full run reported 3 failures in `notelikeus_account_deletion.test.sql` tests 26–28 because the
long-lived QA stack held 9 leftover `account_deletion_requests` rows from earlier E2E runs; that
file assumes an unambiguous request queue. **After resetting the isolated QA DB and rerunning,
full pgTAP is `Files=47, Tests=614, Result: PASS`** (`logs/backend-final-reset-pgtap-f7.log`);
the pre-E2E clean run was 47/611.

## Web — QA result on `15f7bf55` and `df6d8233`

The two-device deleted-account reload was re-verified on `df6d8233` (QA auth-flows **23/23**;
`signedOut=true, A-notes=0`, no raw `account_deleted:` sync error). The per-project matrix on
`15f7bf55` finished as follows (263 tests/project; unavailable WebKit/Edge listed below):

| Project | Passed | Failed | Skipped | Note |
|---|---:|---:|---:|---|
| chromium | 259 | 1 | 3 | `sync-status:49` "Target crashed" under memory pressure; isolated rerun passed 2/2. |
| mobile-chrome | 226 | 1 | 36 | `sort-order:89` "Target crashed"; isolated rerun passed 4/4. Skips are project-inapplicable (e.g. performance is desktop-Chromium-only). |
| firefox | 224 | 2 | 37 | D-08 0.5px tolerance (fixed test-only in `216edfe6`, recheck 10/10) + persistent axe renderer crash on the labels-manager spec (see below). |
| mobile-firefox | 215 | 2 | 46 | Same two. |
| **Total** | **924** | **6** | **122** | 1,052 tests (263 × 4 projects). |

QA also ran surfaces, SW two-build update, multi-tab, auth flows, perf and unavailable-browser
probes; exact results are in `evidence/qa/QUALIFICATION_REPORT.md` and the copied logs. The
Firefox accessibility failure is `frame.evaluate: Page crashed` inside axe's `scan(page)`; QA
isolated it on the quiet host and it persists (other axe scans pass: 16 passed/4 skipped/2 failed;
Chromium/mobile-chrome pass that spec). It is reported as a Firefox renderer/axe limitation, not a
WCAG violation; the labels-manager accessibility remains unverified on Firefox.

Other QA results on the final web tree:

| Area | Result |
|---|---|
| `ui-ux-surfaces.spec.ts` | **48/48** (12/12 each in chromium, mobile-chrome, firefox, mobile-firefox) |
| Service-worker update across two real builds | **11/11** checks (new worker waits for autosave, activates, sw update; first-visit tab does not auto-reload — pre-existing P3 observation) |
| Multi-tab concurrent edits (guest, 5 checks) | **5/5** (lost-broadcast → original + conflicted copy; delivered-broadcast → tab 2 does not silently adopt) |
| Signed-in auth/account flows on `df6d8233` | **23/23** (two accounts/two devices, isolation, attachment bytes, complete backup→restore, deletion, bystander untouched, deleted-device reload fixed) |
| Affected auth/data specs on final `216edfe6` (`note-lifecycle`, `save-failure`, `sync-status`, `account-switch`) | **44/44** (11 per project across all 4 projects) |
| Performance (baseline `ae327d80` vs final) | See `QUALIFICATION_REPORT.md` §9; dry-run on a loaded host is indicative only |

QA's back-to-back perf probe (`perf-baseline-final.log` vs `perf-final.log`, baseline `ae327d80` →
final `df6d8233`) recorded:

| Measure | Baseline | Final |
|---|---|---|
| Cold start medians (0/10/100/1000/10000 notes) | 81/82/109/175/820 ms | 98/97/124/183/724 ms |
| Editor open short / 2,000 lines | 331 / 71 ms | 329 / 80 ms |
| Typing 2,000-line p50 / p95 | 40 / 48 ms | 24 / 32 ms |
| Autosave after last key | 1071 ms | 1063 ms |
| Scroll 1,000 / 10,000 p95 | 33.3 / 49.9 ms | 33.4 / 33.3 ms (0 frames >50 ms) |
| Search 1,000 one-result median | 105 ms | 132 ms |
| Search 10,000 one-result median | 101 ms | 102 ms |

No regression is indicated; differences are within shared-host variance except the improved typing
and 10k-scroll figures. Toolbar geometry at 1280: band 68–118, scrollport 127–800, 0 text blocks
under toolbar. These are indicative on a shared host, not a formal benchmark.

Static gates run by the lead on the working tree that became `15f7bf55`:

| Check | Result |
|---|---|
| `npm run lint` | 0 errors, 39 pre-existing warnings |
| `npm run typecheck` | exit 0 |
| `npm test` (vitest) | **219 files / 1727 tests passed** (was 218/1718; +9 incl. 8 new + deleted-account test) |
| `npm run test:audit-ui` | **184 passed** |

Feature-level E2E from web-editor (fresh `vite build --mode e2e`):

| Spec | Result |
|---|---|
| `e2e/editor-toolbar-layout.spec.ts` (new, 7) | chromium **7/7**, mobile-chrome **7/7** |
| `e2e/ux-polish-p3.spec.ts` (new, 5) | chromium **5/5**, mobile-chrome **5/5** |
| Adjacent existing specs (editor-focus/formatting/layout/workspace) | stopped at 17/17 pass; QA full matrix |

Runnable projects: chromium, mobile-chrome, firefox and mobile-firefox; WebKit/mobile-Safari are
missing host dependencies (`Host system is missing dependencies to run browsers`); msedge/mobile-edge
are not installed. Unavailable projects are reported as unavailable, not renamed.

## Android — JVM/Robolectric on `efd33351` and `ef3f8564`

| Check | Result |
|---|---|
| `:composeApp:detekt` | **BUILD SUCCESSFUL**, SARIF results **0** |
| Guest coordinator + manager tests | **27/27** after review fixes (`GuestAdoptionCoordinatorTest` 23, `AndroidSyncManagerGuestAdoptionTest` 4); pre-fix 22/22 |
| `GuestAdoptionDialogUiTest` (desktop Compose UI) | **4/4** |
| `NoteBackupExporterTest` | **9/9** (includes fail-closed export while gate uninstalled) |
| Desktop targeted (`SignedOutAccountVaultDatabaseTest`, `LocalAccountIsolatorTest`, dialog, editor) | BUILD SUCCESSFUL |
| Related existing tests in same run | `MainViewModelWiringTest` 1, `AndroidSyncManagerSignOutTest` 3, `AndroidSyncManagerReminderTest` 3, `CloudNoteSyncCoordinatorTest` 8, `GuestLibraryTransitionAndroidTest` 2 |
| Compiles | `compileKotlinDesktop`, `compileDebugKotlinAndroid`, `androidApp:compileDebugKotlin` success |
| AND-S2 red (pre-fix) | `EditorSaveFailureFlowTest`: **3 tests, 2 failed** — after Dismiss, Discard prompt never appeared (10 s timeout, `backs=0`); retry lane hit harness autosave race |
| AND-S2 green (post-fix) | desktop UI **3/3**; androidUnitTest editor wildcard **24 classes / 159 tests** pass; `EditorSaveFailureRecoveryTest` 5/5 |

Review-fix commit `247cf420` also passes `:androidApp:compileDebugKotlin`, the sign-out/wiring/editor
test filter, and detekt 0 (`evidence/android/detekt.sarif`, guest/backup XMLs refreshed).

Command shapes:

```bash
./gradlew --offline --console=plain :composeApp:detekt
./gradlew --offline --console=plain :composeApp:testDebugUnitTest \
  --tests "com.aus.notelikeus.data.guest.*" \
  --tests "com.aus.notelikeus.platform.AndroidSyncManagerGuestAdoptionTest"
./gradlew --offline --console=plain :composeApp:testDebugUnitTest --tests "com.aus.notelikeus.ui.editor.*"
./gradlew --offline --console=plain :composeApp:desktopTest \
  --tests "com.aus.notelikeus.ui.editor.EditorSaveFailureFlowTest" \
  --tests "com.aus.notelikeus.ui.auth.GuestAdoptionDialogUiTest"
```

### Android runtime (emulator)

QA booted a disposable `aus_qa_api37 -read-only` emulator (API 37, no prior install) with a
QA-configured debug APK built from `15f7bf55` (Android code = `efd33351` + `ef3f8564`; the stale
on-disk APK pointed at production and was not used). The pass was **partial/time-boxed** and is a
**pre-F1/F2/F3-fix baseline**:

- **Passed in the real app:** fresh auth gate; Continue offline → empty guest library; guest note
  create + autosave; guest picture via Add image → system photo picker → `Attachment image` +
  saved status; list card `Has image`; no upload while guest (no emulator auth/notes/attachment
  rows, Worker 0 PUTs); Settings → Sign in reached.
- **Not run:** the adoption prompt and Not now/Keep separate/Import outcomes; no-upload-before-choice
  with the prompt; Import durability/no-duplicates; per-account re-ask; A↔B switch/guest restore;
  AND-S1 failure; process death/force-stop; AND-S2 Retry/Discard on device; reminder/permission/
  reboot matrix; TalkBack.
- **Blocker:** stale APK required a 6m53s QA-targeted rebuild, emulator boot ~75–114 s and 4.5 GB
  RSS under shared host load; the run had to stop at sign-in to preserve time for web final.

Full write-up: `evidence/android-runtime/ANDROID_RUNTIME_RESULT.md`; screenshots and logcat in
`evidence/android-runtime/`. **Android runtime qualification for the adoption consent flow remains
open**; desktop/JVM tests alone are not a device claim. Post-fix re-qualification on a rebuilt APK
is required (see [RELEASE_READINESS.md](RELEASE_READINESS.md)).

## CI / release guards

| Check | Result |
|---|---|
| `node --test scripts/ops/require-release-version.test.mjs` | 8/8 pass; matching tag exit 0, mismatch/malformed exit 1 |
| `bash scripts/ops/require-migrations-applied.test.sh` | 19/19 pass (incl. non-Worker-first rejection) |
| `node --test scripts/ops/attachments-worker-deploy.test.mjs` | 8/8 pass |
| PyYAML parse of 11 workflows | pass |
| `actionlint 1.7.12 -shellcheck= .github/workflows/*.yml` | exit 0 (two pre-existing shellcheck info notes unchanged) |
| `:composeApp:dependencies --configuration desktopRuntimeClasspath` / `verifyComposeLine` (before resource stop) | resolved CMP 1.13.0, Material3 1.12.0-alpha03, adaptive 1.3.0, lifecycle 2.11.0, navigation 2.10.0, skiko 0.156.1 only; `verifyComposeLine` pass |
| Rust live test compile (F6 fix) | `cargo fmt --all -- --check` clean; `cargo check -p notelikeus-core --tests --features http --offline` pass. Live test run against a local stack with service key was **not** performed. |

Not exercised live: tag push, GitHub attestation, hosted deploy/migration, branch-protection
settings.

## Independent final review

_A separate reviewer (`phase2-reviewer`) reviewed the implementation commits read-only; findings
and resolutions are recorded in [FINAL_REVIEW.md](FINAL_REVIEW.md)._

## Limits

- No Windows host: no Windows Rust or Compose MSI runtime verification.
- No hosted/production access: DB-02 rollout/rollback and CI release flows are source/test-verified
  only.
- Browser availability limited as above; no Edge/WebKit.
- Android device matrix limited to QA's disposable emulator; TalkBack/OEM Keystore/broader API
  levels remain future work.
- Performance measurements on a loaded host are indicative; QA ran baseline/final back-to-back.

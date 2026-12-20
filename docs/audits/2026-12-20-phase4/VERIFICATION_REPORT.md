# Phase 4 verification report

**Final code SHA:** `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (8 commits, `6ea1073e..530ef2a5`; parent `632f12ed` is the SHA security reviewed; `530ef2a5` adds the P4-QA-001 Koin wiring fix + regression test).
**Docs-only commit:** follows the code SHA (recorded in `GIT_HEAD.txt`/`COMMITS.txt` after commit).
**Branch:** `audit/2026-12-20-phase4`. **Baseline:** Phase 3 docs `6ea1073e`; Phase 2 `bcc491e2`;
Phase 3 code candidate `0ad1445e`.
No push, tag, release, deploy, hosted migration/workflow, production credentials, signing, owner DB
(54325), protection/settings change, destructive cleanup, legacy removal or product-semantic change
was performed.

## 1. Commit and tree verification

```
cd94c160 web: show deleted-account cleanup status and Retry on the sign-in gate
870ed898 android: close departing-alarm sweep, sanitize F12 logs and scope debug cleartext config
81871b40 ci: pin Wrangler and Rust toolchain and close release gates
3dca6918 android: dedupe sanitized diagnostics by throwable identity
a44e1ece desktop: keep the New note FAB clear of card details at narrow widths
d34fda76 test(android): build the diagnostic cause chain with constructors   (superseded fixture)
632f12ed test(android): use an IOException cause in the diagnostic chain fixture
d34fda76 → 632f12ed correction; final: 530ef2a5 android: resolve the guest adoption controller for MainViewModel
```
- 8/8 commits author+committer `shareef01`, no AI trailers; `git diff --check` clean (CRLF warnings
  only for pre-existing files); 31 files, +4,227/−210; zero edits to `supabase/`,
  `workers/attachments/src`, `androidApp/src/main`, Gradle files or Phase 1–3 evidence/docs.
- Working tree clean at `632f12ed` except Phase 4 docs/evidence and `.audit/` (preserved).
- Stage 0 re-verified Phase 3 archive: SHA-256 `2d8bd633096ddba385e8a3a08963cc07c889d0e7d79f319fa16f8c35a34ff4d2`,
  `sha256sum -c` OK, `unzip -t` no errors (`evidence/archive-baseline/phase3-archive-verification.txt`).

## 2. Owner/workstream gates (before independent QA)

| Area | Evidence | Result |
|---|---|---|
| Web unit/tooling | `evidence/web/WEB_P4_RESULT.md` | 228 files / **1,779 tests passed**; typecheck 0; lint 0 errors/39 pre-existing warnings; prod build + `verify:pages` green |
| Web runtime | `evidence/web/f11/`, `obs1/`, `obs2/` | QA3-03 gate notice/Retry 17/17 on Chromium, Playwright WebKit, Edge desktop, mobile-Edge; OBS-1 28/28; OBS-2 38/6/0 standard 4, 18/4/0 WebKit+mobile-safari, 18/4/0 Edge+mobile-edge |
| Android JVM | `evidence/android/test-xml/`, `evidence/android/` | `:composeApp:testDebugUnitTest` focused **16 classes / 140 tests, 0 failed** (GuestAdoptionCoordinator 30, FailureLog 8, FailureText 8, CloudSync* 42, NavigationIntents 29, F8 5, DeliveryGate 6, etc.); `:androidApp:testDebugUnitTest` **7/7** (MainActivity 4, DebugCleartextOverlay 3) |
| Android detekt | `evidence/android/` | `:composeApp:detekt` **FAILED on 2 pre-existing baseline findings** (`ReminderDeliveryGate.kt:26` LongParameterList; `GuestAdoptionCoordinator.kt:469` LongMethod); not introduced/suppressed — recorded honestly |
| Android APK/manifests | `/mnt/dev-data/archive/notelikeus-p4a/apk/qa-p4a-mainrepo-3dca6918-debug.apk` | 39,761,367 B; SHA-256 `907445b2f0a282c4468a443d30997bcfb00680228f8cd05d100252b8538d69de`; fresh merged debug has `networkSecurityConfig`, release+benchmark neither it nor `usesCleartextTraffic`; main-repo APK contains prod captcha page URL (unused by Test login) — QA builds clean APK without `local.properties` |
| Backend rehearsal | `evidence/backend/BACKEND_P4_RESULT.md` | 45-migration old DB; old Worker old DB 11/11; new Worker old DB 11/11 (one fallback warning); guard 15 ok/0 fail; real `migration up` 10000→20000 → 47/trusted; trusted smoke 11/11; matrix 67/67; fail-closed 10/10; abuse 9 ok; DB-01/02/03 + controls; note-write 5/5; wipe-lock 2/2; lifecycle 16/16; ACL 12/12; DB-04 boundary PASS; pgTAP 47/614; Worker 210/210; old Worker on migrated 403/no row/R2 orphan 3/3; reversal new 11/11 + old 11/11; recovery 47/trusted/pgTAP 47/614; OBS-6 dirty 47/614, scoped 2/33, both negative controls fail loudly, fingerprints identical; teardown clean, owner DB untouched |
| Account-deletion E2E | `evidence/backend/logs/lane4-account-deletion-e2e*` | **35/36** under load (only R2-CLI seed visibility); retries hit `wrangler r2 object` "Network connection lost"/read fail while all Worker-HTTP/DB assertions passed; Phase 3 unloaded 36/36; QA independent rerun in §3 |
| CI invariants/guards | `evidence/ci/CI_P4_RESULT.md` | invariants **28/28**; ops 23/23; migrations guard 19/19; retry 7+14; staging setup 9/9; actionlint exit 0; YAML 12/12; Wrangler 4.173.1 temp `npm ci`/Worker 210/dry-run/dev/R2 roundtrip; app-live guard pass/skip/3-test rejection |
| Security | `evidence/security/SECURITY_P4_RESULT.md` | **PASS** (no P0/P1/P2); P4-SEC-005 closed in `632f12ed`; secret scan 315/301 files 0 secrets; web focused 26/26; manifest isolation; authorship/boundaries checked |
| Rust D-12 | `evidence/rust/` | Pre-fix `fab_geometry` **FAIL (EXIT=101)**; post-fix **1 passed/0 failed** (gap 4.0 px all reviewed sizes/densities, scroll 0–18); fmt PASS |
| Rust live | `evidence/rust/live/` | core `live_supabase` **6/6**; native live **1/1** (1 filtered); app signed_in **3/3** (49 filtered); `NLK_REQUIRE_LIVE=1`; all EXIT=0 |
| Rust clippy/workspace | `evidence/rust/RUST_P4_RESULT.md` | **clippy PASS (EXIT=0, 31.88 s)**; **workspace 207 passed / 0 failed / 6 ignored** (`TEST_EXIT=0`); first attempt interrupted by reboot, post-reboot rerun recorded; fmt PASS |
| Performance | `evidence/perf/PERF_P4_RESULT.md` | 5 alternating pairs, **10/10** runs exit 0; no material regression; bundles e2e +2,060 B raw (+472 B gzip); DB EXPLAIN rolled back (56 statements, 0 errors, 0 residual rows) |
| Android runtime | `ANDROID_RUNTIME_QUALIFICATION.md` + `evidence/android/` | See report for exact completed/not-run lanes on `emulator-5554` / p4qa; QA independent pass in §3 |

## 3. Independent QA (Agent 7)

Full report: [`QUALIFICATION_REPORT.md`](QUALIFICATION_REPORT.md) + `evidence/qa/`. QA rebuilt/ran on
a clean worktree at `632f12ed` (web tree identical to final `530ef2a5`: `git diff 632f12ed 530ef2a5 --
web/src web/e2e` empty) and built the fixed clean QA APK from `530ef2a5`.

- **Static (clean worktree, final web tree):** lint **0 errors / 39 warnings**; typecheck 0; unit
  **228 files / 1,779 tests PASS**; production build **56 precache entries**; `verify:pages` PASS;
  bundle-secrets PASS; headers parity PASS; e2e bundle identity/hashes verified (only p4qa targets).
- **Playwright matrix (standard 4, unloaded after reboot):** chromium **260 passed / 3 skipped**;
  mobile-chrome **227 / 36**; firefox **226 / 37**; mobile-firefox **217 / 46**; **930 passed / 122
  skipped / 0 failed**, all exit 0 (matches Phase 3's 930/122/0). WebKit/mobile-safari + Edge/
  mobile-edge full matrix/axe were **NOT RUN** by QA in this window (web-p4 ran accessibility +
  gate runtime on those engines: 18/4/0 and 17/17 each); exact QA NOT RUN list in the report.
- **F11 lanes A–E incl. QA3-03 checks:** clean unloaded rerun **47/47 checks, ok=true**. First run
  under concurrent matrix load was 32/33 with lane A timeout (30 s waiting for alert on device 2)
  and lane D marker-observation failure; both logs preserved and reported as load-related, not
  counted as a pass of the first run.
- **Backend spot-check:** clean reset migrations 47/tables 8/queue 0/trusted_rpc 1 + full pgTAP
  **47/614 PASS**; OBS-6 dirty: old-tests **RED** (`Failed tests 26-28`), fixed-tests **GREEN**
  (47/614 PASS), synthetic rows preserved byte-identical; races: attachment-finalize-delete 9/0,
  note-write 5/0, wipe-lock 2/0; controls note-lock/finalize-locks caught; DB-02 abuse; DB-04
  boundary; independent of Agent 2.
- **Android (fixed clean APK `qa-candidate-530ef2a5.apk`):** pre-fix 632f12ed-era APK reproduced
  prompt-absent (P4-QA-001); fixed APK: guest note visible → Create `p4a-qa2@example.com` → **prompt
  appeared** → prompt-open counts no upload → **Not now** → no upload → sign-out restored guest rows
  after relaunch (P4-QA-002 list-refresh lag ~6 s) → re-sign-in re-asked → **Import guest notes**
  copied note locally (DB notes 3→4, no Worker PUT). **NOT RUN:** Keep separate, A↔B, F8, F1–F5,
  AND-S1/S2, process death, reminders. Details/screens in `QUALIFICATION_REPORT.md` +
  `evidence/qa/android/`.
- **Wiring test:** QA attempted `MainViewModelWiringTest` in the warm candidate worktree; Gradle
  remained in cold configuration/compilation until cleanup, so **no JVM XML result was captured**
  (`evidence/qa/android/wiring-test.log` is config-only). The fix is verified by QA's on-device
  prompt/Import run and by security's code review; the JVM regression test has not been observed
  green in a completed run — recorded as NOT RUN, not inferred. (`MainViewModelWiringTest` compiles
  in the Android unit-test source set; any future full Android JVM run must confirm it.)
- **Reboot note:** first QA attempt was interrupted at ~19:25 CET; all reported QA determinations
  were re-established on the fresh host from 20:10 CET; nothing interrupted is counted as passed.

## 4. Host incident and evidence integrity

- The host rebooted at ~19:25 CET during the first runtime pass (uptime reset; containers exited;
  `/tmp` tmpfs cleared). p4bt had already been torn down; its durable evidence is under
  `evidence/backend/`. QA's first `/tmp` scratch was lost; its surviving `/mnt` worktrees/builds/
  browsers were reused and static checks re-run. Rust's first clippy/workspace run was interrupted;
  see `evidence/rust/RUST_P4_RESULT.md` for the retry/NOT RUN status. Android's first emulator pass
  was interrupted; the post-reboot pass is the reported runtime evidence.
- No interrupted lane is counted as passed; no test result was fabricated or inferred.
- Perf pairs completed before the reboot (19:19:46) and survived under `evidence/perf/`.

## 5. Commands used for key reproducibility

```bash
# Code identity
git log --format='%H %an <%ae>' 6ea1073e..632f12ed
git diff --stat 6ea1073e..632f12ed && git diff --check 6ea1073e..632f12ed

# Web
cd web && npm run lint && npm run typecheck && npm test && npm run build && node scripts/verifyPagesArtifacts.mjs
# (e2e/matrix and browser runs: see evidence/web/scripts/README.md and QUALIFICATION_REPORT.md)

# Backend (disposable p4bt; torn down; see evidence/backend/scripts)
#   supabase start; lanes 1–6; OBS-6; pgTAP; teardown verification

# Rust
cd desktop-rust && cargo fmt --all -- --check
cargo test -p nlk-native --all-features --locked --offline --test fab_geometry -- --nocapture
# live (against disposable stack, NLK_REQUIRE_LIVE=1):
#   core: cargo test -p notelikeus-core --features http --locked --offline --test live_supabase
#   native: cargo test -p nlk-native --all-features --locked --offline --test live signing_in_syncing_and_reviewing_a_conflict_through_the_window
#   app: cargo test -p notelikeus-app --all-features --locked --offline --lib signed_in

# CI
node --test scripts/ops/ci-workflow-invariants.test.mjs
# (ops suites, actionlint, pinned-Wrangler temp verification: evidence/ci/)
```

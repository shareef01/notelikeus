# Phase 3 verification report

**Branch:** `audit/2026-12-20-phase3`
**Baseline:** Phase 2 final docs HEAD `bcc491e233a48e2eb08773f53358685a4443f494` (Phase 2 code HEAD
`216edfe6`; Phase 1/2 start `4f4b2e6f`)
**Code candidate HEAD:** `0ad1445e` (implementation/test commits; this documentation commit follows)
**Owner/date:** shareef01, 2026-12-20 (Europe/Berlin)

This report records what was actually executed and observed. It separates source/unit verification,
local rollout rehearsal, independent runtime qualification and unverified limits; a green result on
one platform is not treated as qualification of another. Phase 1/2 audit records remain immutable;
all Phase 3 checks are independent reruns on the Phase 3 candidate and disposable resources.

## 1. Safety and isolation

- No push, merge, tag, release, deploy, hosted migration, live workflow dispatch, cloud mutation,
  production access or production credential use. No GitHub setting/branch-protection change.
- Owner local DB `supabase_db_notelikeus` (54325) was never started, connected to, inspected,
  migrated, reset or modified. No broad Docker cleanup was run.
- Disposable stacks only: `notelikeus-p3bt` (DB 57325/API 57326/Worker 8787; removed and verified
  empty) and `notelikeus-p3qa` (DB 56325/API 56326/Worker 8788; QA-owned, removed by QA). QA verified
  container/volume/project identity before use. Synthetic `@example.com` accounts only.
- QA Android runtime used the disposable AVD `aus_qa_api37` (`emulator-5554`) only. A physical
  Xiaomi Mi 9T Pro (`520c1f33`) was visible on adb and was explicitly never installed on, launched,
  inspected or modified.
- No committed migration was edited. Reversal SQL for the rollback rehearsal lived only in `/tmp`
  (copied to evidence) and never entered `supabase/migrations/`.
- No Phase 3 evidence contains keys/tokens/private data: CI secret scan and Rust key scan found
  none (only public local anon JWTs in source and local-only values in ignored runtime env files).
  Historical Phase 2 evidence is untouched; three Phase 2 QA logs contain a disposed local-only
  `sb_secret_…` key (CI-P3-10, immutable historical record; not copied into the Phase 3 archive).
- Commits are authored by `shareef01` only, with no AI/co-author trailers. `.audit/` and unrelated
  work were never staged.

## 2. Candidate commits

| Commit | Area | Summary |
|---|---|---|
| `bcc491e2` | Baseline | Phase 2 final documentation HEAD |
| `426f4e73` | Backend OBS-6 | Fixture-scoped account-deletion claim helper; tests 26–28 isolated from unrelated queue rows |
| `84477c5c` | Web F11 | Owner/epoch-scoped fail-closed deleted-account cleanup, durable pending marker, visible Retry, editor/nl003/retry tests |
| `644aa0f2` | Web OBS-1 | First-visit uncontrolled tab reloads once when a waiting SW activates (drafts settled first) |
| `a40cb509` | CI | CodeQL required-check bypass fixed; CI workflow invariant tests wired; Worker `@types/node` aligned to 24.19.5 |
| `ed5d4d96` | Android F8/F12 | Owner-bound reminder alarms/notifications/deep links/widgets, durable departing-owner sweep, navigation deferral, localized sanitized cloud errors |
| `377287fa` | Rust tests | Test-only: stale guest-adoption live expectation aligned; UI temp cleanup retry helper (no product code) |
| `0ad1445e` | Web final | F11 startup sweep for pending owners even signed out/other account; shared-session guard before signOut; QA3-01 session-hint fix; OBS-2 labels accessible-name fix (Firefox axe) |

No product code changed after `0ad1445e`; Android APK was built from `ed5d4d96` and
`git diff ed5d4d96..0ad1445e -- androidApp composeApp` is empty (verified by QA).

## 3. Verification matrix (evidence under `evidence/`)

### 3.1 Web/PWA — see `WEB_QUALIFICATION.md`, `evidence/web/`, QA report

| Check | Result | Evidence |
|---|---|---|
| Focused F11/QA3-01/OBS-2 unit tests | 11 files / **60 passed** on `0ad1445e` (reviewer + lead re-run; G-P3-01 corrected) | `evidence/web/f11/f11-focused-on-0ad1445e-11-files-60-tests.log` |
| Full unit suite | 226 files / **1,767 passed** (Phase 2: 219/1,727) | `evidence/web/gates/` |
| Typecheck / lint | 0 errors; lint 39 pre-existing warnings | `evidence/web/gates/` |
| Production build + Pages verify | OK (placeholder env); `verify:pages` verified | `evidence/web/gates/` |
| Audit UI (a11y/reflow/touch/typography) | **184 passed** (4.2m) | `evidence/web/gates/` |
| OBS-1 two-build service-worker harness | **28/28** checks (returning+first-visit drafts, repeated update, multi-tab, offline, failed update/recovery, single reload); red on `84477c5c` first-visit no-reload | `evidence/web/obs1/` |
| OBS-2 firefox axe isolation | Minimal repro: LabelsScreen row; axe/Firefox renderer crash; sanitized-id attempts still crashed; final `aria-label` name+count fix: **4/4 lanes** (chromium, mobile-chrome, firefox, mobile-firefox) no crash/0 violations; labels spec 3/3; full accessibility spec 38 pass/6 skip/0 fail across 4 projects | `evidence/web/obs2/` |
| F11 QA runtime | Initial `84477c5c`: lanes A 15/15, B 5/5; lane C real gap; lane D reload → QA3-01. Final `0ad1445e`: **33/34** — A 15/15, B 5/5, C cleanup/marker/sign-out pass, D fully pass incl. B reload; only lane-C success-toast (G-P3-03 Low) | QA raw logs; `evidence/qa/` |
| QA3-01 / A→B reload | **PASS** on `0ad1445e` (`probe-ab-reload-0ad1445e.log`: after reload B signed in, hint=1, token=B; QA lane D B-reload pass) | QA raw logs |
| Auth flows (adapted QA2) | **23/23** on `0ad1445e` (two accounts/devices, Worker attachment bytes, backup/restore, deletion + bystander, revoked session) | `logs/auth-flows-0ad1445e.log` |
| Full Playwright matrix | **930 passed / 122 skipped / 0 failed** across four available projects: chromium 260/3, mobile-chrome 227/36, firefox 226/37, mobile-firefox 217/46 (11-13 min each; Phase 2: 924/6/122) | `evidence/qa/` matrix logs |
| Surfaces | **48 passed / 48 unavailable** (WebKit/mobile-Safari and Edge/msedge not installed; exact errors recorded) | `evidence/qa/` surfaces log |
| SW / multi-tab on final SHA | SW **14/14** (OBS-1 first-visit auto-reload once, no loop); multi-tab **5/5** (both conflict-copy and no-silent-loss paths) | QA logs; `evidence/qa/` |
| Perf final on quiet host | See `PERFORMANCE_REPORT.md` (QA probe on `0ad1445e`; compare Phase 2 baseline; host load caveats) | `evidence/qa/`, `evidence/perf/` |

### 3.2 Backend / DB / Worker — see `BACKEND_ROLLOUT_REHEARSAL.md`, `evidence/backend/`

| Check | Result |
|---|---|
| Clean replay / clean pgTAP | 47 migrations; **47 files / 614 tests PASS** |
| OBS-6 dirty red → green | tests 26–28 fail on old tests; fixed helper+test **33/33**; dirty full **47/614 PASS**; post-E2E dirty queue (4 rows) **47/614 PASS**; unrelated-row fingerprint unchanged; broken rotation/order controls fail loudly |
| DB-01/02/03/04 trust, quota, races, controls | Trust/quota/terminal gates verified (20 max rows at 209,715,200 B; 21st/over-quota rejected); ACL 12/12 no leakage; DB-03 race 9/9 + note-lock (4 expected failures) + finalize-locks (8 expected failures; 220,200,960 B/21 rows); DB-01/02 5 ok; note-write 5/5; wipe-lock 2/2; DB-04 boundaries verified |
| Worker unit/typecheck/lint + guards | 210/210 tests; typecheck 0; lint 0/0; migration guard 19/19; deploy config 8/8 |
| Worker HTTP/fail-closed/abuse | **67/67**; missing/anon-as-service key **10/10** (503, no rows); DB-02 abuse 0 failures |
| Lifecycle / account-deletion E2E | **16/16**; **36/36** (real `wrangler dev --test-scheduled`, local R2) |
| Independent QA backend recheck on fresh `notelikeus-p3qa` | Clean replay 47/47; pgTAP 47/614 clean + dirty; OBS-6 red 26–28 → green, unrelated rows byte-identical; DB-03 9/9 + both controls caught; DB-01/02 5/5; note-write 5/5; wipe-lock 2/2; DB-02 abuse 9 ok/0 fail; lifecycle 16/16; guards 19/19; account-deletion E2E + reversal spot-check in QA addendum | `evidence/qa/QUALIFICATION_REPORT.md` §6; `evidence/qa/backend/` |
| Compatibility / rollback | Old Worker + migrated DB intentionally refused (403, no row, R2 orphan); reversal SQL reopens legacy trust (demonstrated) and new Worker fallback **11/11**; old Worker + reversed DB **11/11**. **Gap:** clean 45-migration old-DB baseline, new Worker + clean old DB, real `migration up` Worker-first transition and live pending-state guard not run (old-DB reset failed container init). |
| Isolation/cleanup | p3bt containers/volumes/ports removed; `/tmp/notelikeus-p3bt` incl. env removed; owner DB untouched |

### 3.3 Rust/desktop + Windows — see `WINDOWS_RUST_QUALIFICATION.md`, `evidence/rust/`

| Check | Result |
|---|---|
| Local live Supabase (`notelikeus-p3bt`, 47 migrations, Worker 8787, `NLK_REQUIRE_LIVE=1`) | Core `live_supabase` **6/6 PASS**; `notelikeus-app signed_in` **3/3 PASS** after approved test-only contract update (red 2/1 first); native window live **1/1 PASS**; DB readback/trusted finalize/legacy ACL verified |
| Offline gates (Linux) | fmt PASS; clippy `--all-features --all-targets --locked -D warnings` PASS on unmodified tree (not re-run after test-only edits); full workspace `--all-features --no-fail-fast` **206 passed / 0 failed / 6 ignored**, exit 0 after test-only cleanup fix; first run hit pre-existing `ui.rs` `remove_dir_all` flake, isolated rerun passed, fixed test-only with retry helper. QA independently re-ran `nlk-native` native recovery lane on `0ad1445e` **1/1 PASS** (`a_large_web_image_syncs_and_restores_on_windows`, 11.13 s) on p3qa, closing the earlier >7 MB lane gap. |
| Windows runtime | **BLOCKED / NOT RUN** — no Windows/MSVC host. D-12 FAB/timestamp overlap reproduced headlessly at 640×480 (FAB bbox 557,397–610,450; timestamp ink only x=548..555); minimal fix options proposed, no app edit; legacy 2.9.0 backup fixtures byte-identical, gaps listed |
| ARCH-01 | Plan/memo claims validated with corrections; no removals executed |

### 3.4 Android — see `ANDROID_RUNTIME_QUALIFICATION.md`, `evidence/android/`, QA report

| Check | Result |
|---|---|
| Focused F8/F12 JVM/Robolectric | 15 classes / **130 tests passed**, 0 fail/err/skip (F8 coordinator 28 incl. 5 sweep/owner tests, ReminderOwnershipF8 5, NavigationIntents 29, CloudSyncController 42 + FailureText 8) |
| QA APK build | **BUILD SUCCESSFUL** from committed `ed5d4d96` (5m23s; includes `:androidApp:compileDebugKotlin`), APK SHA-256 `ffcdcfef51f3406f57f51f72bb47003e270dc45e1649549fee7a78b9da07856f`; QA-configured URLs verified in generated BuildConfig |
| Detekt on `ed5d4d96` / `MainActivityNoteIntentDeferralTest` | **NOT RUN** — detekt+androidApp Gradle run stalled at task-graph calculation under host/emulator load twice; JVM/focused tests and APK compile passed; MainActivity deferral behavior to be covered by QA runtime |
| Emulator runtime (QA, pure committed APK) | **PARTIAL — NOT QUALIFIED**: guest note/label/checklist/picture, zero guest uploads (DB 0/0/0/0, Worker 0 PUT/0 R2), reminder delivery + notification tap, F12 localized cleartext error **PASS**; signed-in adoption prompt/Import/Keep/Not now, A↔B, F1–F5, F8 upgrade/stale-alarm, AND-S1/S2, process death **NOT VERIFIED** (QA3-02 cleartext policy, host-memory qemu kill, timebox; overlay spinner inconclusive/needs retest) |

### 3.5 CI/supply chain — see `CI_SUPPLY_CHAIN_REVIEW.md`, `evidence/ci/`

- CI-P3-01 fixed (`codeql.yml` required-check bypass); CI-P3-02 fixed (Worker `@types/node`);
  new invariant test 24/24 wired into Web build; guards (`require-release-version` 8/8,
  migration 19/19, worker deploy 8/8, staging props 7/7), retry/setup shell tests, actionlint,
  YAML parse 12/12 verified.
- Open: CI-P3-03 Wrangler unpinned; CI-P3-04 Rust release job can publish while dispatch tests
  fail/toolchain floating; SBOM/attestation/approval gaps; ARCH-05 not actionable offline;
  Phase 2 local-secret historical note CI-P3-10; docs drift §14. Owner decisions recorded.

### 3.6 Independent review / QA

- **Independent reviewer** (`phase3-reviewer`, `FINAL_REVIEW.md`): no P0/P1/P2 code defect in the
  committed diff; 6 Low/Info findings (G-P3-01..06); verdict HOLD pending runtime evidence,
  evidence corrections and owner decisions. G-P3-01 corrected (11 focused files/60 tests re-run);
  G-P3-02..05 accepted/documented Low residuals; G-P3-06 resolved.
- **Independent QA** (`qa-p3`, `evidence/qa/QUALIFICATION_REPORT.md`): web matrix
  **930 passed / 122 skipped / 0 failed**; F11 33/34; QA3-01 fixed; OBS-2 Firefox axe 18/4/0;
  auth flows 23/23; SW 14/14; multi-tab 5/5; surfaces 48/48 available; static/build/Headers/Pages
  green; backend independently re-verified (clean/dirty pgTAP 47/614, OBS-6, races/controls,
  abuse, lifecycle 16/16, account-deletion 36/0, reversal spot-check PASS); QA native recovery
  1/1; **Android runtime PARTIAL — signed-in flows NOT VERIFIED** (QA3-02/QA3-04; pure-APK
  guest/no-upload/reminder/F12 only); Windows BLOCKED. Perf single-run no regression signal
  (`PERFORMANCE_REPORT.md`).
- Final lead verdicts: Web **GO FOR OWNER REVIEW** (4 available projects, limits explicit);
  Backend **CONDITIONAL**; Android **NOT QUALIFIED**; Rust Linux **CONDITIONAL** (Windows
  **NO-GO/NOT QUALIFIED**); legacy Kotlin **UNSUPPORTED/frozen**; CI **CONDITIONAL**. See
  `RELEASE_READINESS.md`.

## 4. Unverified and residual limits

- Windows runtime (DPI/IME/Narrator/DPAPI/tray/MSI/2.9.0 upgrade), D-12 real-device validation.
- No real iOS/Safari, WebKit, Edge/msedge or physical Android device/OEM run; no real screen reader.
- Android signed-in runtime (adoption prompt/Import/Keep/Not now, A↔B, F1–F5, F8 owner-binding,
  AND-S1/S2, process death) is NOT VERIFIED — release blocked; detekt/MainActivity test not run.
- No hosted production/staging migration, Worker/R2 deploy, Cloudflare cron, rate-limit edge,
  attestation, tag or release run.
- Backend old-DB baseline / real `migration up` Worker-first transition gap (documented in report).
- Android detekt + MainActivity deferral test not run on `ed5d4d96`; MainActivity compile and
  runtime behavior covered by QA APK/build/runtime only as reported.
- Rust >7 MB native web-recovery live lane not run; clippy not re-run after test-only edits;
  branch-protection state unverified live.
- Phase 2 evidence local-only key in historical logs; historical record untouched.

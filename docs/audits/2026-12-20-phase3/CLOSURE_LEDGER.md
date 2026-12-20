# Phase 3 closure ledger

Starting HEAD `bcc491e2` (Phase 2 code `216edfe6`); Phase 3 branch `audit/2026-12-20-phase3`.
Status vocabulary: **OPEN**, **REPRODUCED**, **FIXED/CODE VERIFIED**, **RUNTIME QUALIFIED**,
**LOCAL ROLLOUT REHEARSED**, **DEPLOY PENDING**, **BLOCKED/NOT RUN**, **DEFERRED**, **OWNER
DECISION**, **CLOSED (by reference)**. A finding can be code-fixed but runtime-unqualified.
Historical Phase 2 evidence is referenced, not treated as a Phase 3 rerun.

## 1. Phase 1/2 items carried into Phase 3

| ID | Original severity | Phase 3 status | Phase 3 action / evidence |
|---|---|---|---|
| AND-G1 Android guest adoption | P1 (P0 shared-device privacy) | **CODE VERIFIED; RUNTIME NOT VERIFIED — NOT QUALIFIED** | Phase 2 `efd33351` + review fixes `247cf420`; Phase 3 QA pure APK verified guest/no-upload, but adoption prompt/Import/Keep/Not now could not be reached on device (QA3-02 debug cleartext policy + emulator host-memory kill/timebox). JVM/desktop evidence only for consent; release blocked on signed-in runtime pass. See `ANDROID_RUNTIME_QUALIFICATION.md`. |
| AND-S1 sign-out cleanup failure | P3 | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Phase 2 `efd33351`; no on-device fault hook; QA did not verify. JVM only for failure path. |
| AND-S2 failed-save prompt | P2 | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Phase 2 `ef3f8564`; QA did not attempt AND-S2 on device (timebox); JVM/desktop only. |
| Review F1 same-UID restore with live guest rows | High | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Fixed `247cf420`; Phase 3 JVM regression green; crash/restart runtime check not run (signed-in blocked). |
| Review F2 stale worker uid | High | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Fixed `247cf420`; JVM regression green; stale-worker runtime check not run. |
| Review F3 restored sealed uploads | High | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Fixed `247cf420`; JVM regression green; sign-out/sign-in runtime check not run. |
| Review F4 pre-install fail-closed | Medium | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Fixed `247cf420`; widget/boot/receiver runtime check not run. |
| Review F5 (Android backup export gate) | Medium | **CODE VERIFIED; RUNTIME NOT VERIFIED** | Fixed `247cf420`; backup UI runtime check not run. |
| Review F6 Rust live test revoked RPC | Medium | **CLOSED (live executed)** | Phase 3: `notelikeus-core live_supabase` **6/6 PASS** (includes positional image via trusted `finalize_note_attachment_put_worker`), `notelikeus-app signed_in` **3/3 PASS** after a test-only contract update, `nlk-native --test live` **1/1 PASS** on isolated `notelikeus-p3bt`; logs under `evidence/rust/live/`. Offline full workspace `--all-features --no-fail-fast` rerun **exit 0** after test-only fixes; pre-existing `ui.rs` cleanup flake documented and fixed test-only. |
| Review F7 legacy authenticated coverage | Medium | **CLOSED** | Phase 2 clean-reset 47 files/614 tests incl. F7 49/49; Phase 3 QA reruns clean+dirty. |
| Review F8 stale departing-account alarms | Medium | **CODE FIXED; RUNTIME NOT VERIFIED** | `ed5d4d96`: owner-bound alarm/notification/deep-link/widget identity + durable `pendingAlarmCleanups` swept before gate opens/on restart; legacy unbound intents fail closed (documented one-time upgrade caveat); JVM 130/130 incl. 5 coordinator sweep/owner tests + 5 ReminderOwnershipF8 + 29 NavigationIntents. Pure-APK runtime verified current-owner guest reminder delivery/tap; owner-bound upgrade/stale/force-stop/reboot/widget paths **not verified on device** (signed-in blocked; detekt + MainActivity test not run). Residual G-P3-02/G-P3-04. |
| Review F9 Worker deploy secret/optional branch | Low | **CLOSED** | Phase 2 `200ae2e0`; Phase 3 CI review re-verifies. |
| Review F10 Worker-first allowlist | Low | **CLOSED** | Phase 2 `200ae2e0` (guard 19/19); Phase 3 backend rehearsal + CI review. |
| Review F11 deleted-account clearing failure/scope | Low (Phase 3 P1 hardening) | **FIXED; RUNTIME QUALIFIED (33/34; one Low UX residual)** | `84477c5c` + `0ad1445e`: QA on `84477c5c` found lane C (pending cleanup after revoked session sign-out left marker/rows) and lane D reload failure (pinned to pre-existing QA3-01 session-hint bug). Final `0ad1445e`: QA F11 lanes A 15/15, B 5/5, C cleanup/marker/sign-out pass, D fully passes incl. B reload; **33/34**, only the lane-C success-toast check failed (QA3-03 / G-P3-03 accepted Low UX residual: `ToastHost` is not mounted on the auth gate; gate toast says Retry without a gate Retry control; duplicate toast possible). |
| Review F12 raw Android failure text | Low | **CODE FIXED; RUNTIME PARTIAL** | `ed5d4d96`: `CloudSyncController` localized mapping; raw exception/path/token suppression tested (8 FailureText + 42 existing tests); **on-device verified** localized `Couldn't sign in. Check your connection and try again.` with raw `IOException` only in logcat (cleartext failure); other F12 variants not exercised on device. Known logcat residual G-P3-05 (raw Throwable attached to log line; UI clean). |
| QA2-01 / QA F-1 deleted-account reload | P2 | **CODE VERIFIED (Phase 2); F11 follow-up in progress** | `df6d8233`; Phase 3 auth-flow + F11 failure-mode tests. |
| DB-01 finalize/delete lock order | P2 | **CLOSED (code/Phase 2); Phase 3 re-run** | `c8000a11`; Phase 3 clean replay, pgTAP, races/controls. |
| DB-02 trusted attachment metadata | P2 | **CODE VERIFIED; LOCAL ROLLOUT REHEARSAL IN PROGRESS** | `9c15b795` + `200ae2e0`; Phase 3 compatibility matrix, Worker-first and reversal rehearsal on isolated stack; **DEPLOY PENDING** owner/service key. |
| DB-03 finalize race in CI | P3 | **CLOSED (Phase 2); Phase 3 re-run** | 9/9 + both negative controls; QA reruns. |
| DB-04 pull_changes limit | P3 | **CLOSED (Phase 2); Phase 3 re-run** | 47/614; boundary tests; QA reruns. |
| QA OBS-6 account-deletion fixture order-dependence | Test hygiene | **CLOSED** | `426f4e73`: fixture-scoped claim helper, rotation/order preserved, unrelated rows untouched; backend dirty+clean full **47/614 PASS**, negative controls (broken order/rotation) catch; QA independently reproduced dirty RED old tests → GREEN fixed tests + clean GREEN. |
| QA OBS-1 first-visit SW auto-reload | P3 | **CODE FIXED; QA PENDING** | `644aa0f2`: first-visit controllerchange reload once; two-build SW test **28/28** (returning/first-visit drafts, repeated, multi-tab, offline, failed update/recovery, single reload); QA rerun pending on final web SHA. |
| QA OBS-2 Firefox axe labels-manager crash | P3/qualification | **FIXED + RUNTIME QUALIFIED** | `0ad1445e`: row uses `aria-label` with name+count instead of generated-id `aria-labelledby`; deterministic error id. web-p3: 4/4 lanes, labels 3/3, accessibility 38 pass/6 skip; **QA independent on `0ad1445e`: Firefox accessibility spec 18 passed / 4 skipped / 0 failed incl. labels manager on firefox and mobile-firefox**; full accessibility spec 38/6. No waiver. |
| QA OBS-4 multi-tab conflict-copy behavior | Accepted design | **CLOSED (behavior retained)** | Phase 3 SW/multi-tab lanes re-verify no silent loss. |
| D-03 editor toolbar overlay | P2 | **CLOSED (Phase 2); Phase 3 revalidate** | `15f7bf55`; D-03 E2E geometry re-run on final SHA. |
| D-07 touch targets | P3 | **PARTIAL (Phase 2); Phase 3 review** | Header/format/checklist/labels widened; remaining dense controls documented. |
| D-08, D-09, D-11, D-14 | P3 | **CLOSED (Phase 2); Phase 3 revalidate** | `15f7bf55`; `216edfe6` Firefox tolerance; Phase 3 matrix. |
| D-06 / V-06 canvas/palette | P3 | **OWNER DECISION** | Phase 2 recommended keep current defaults; no change without approval. |
| D-12 Windows FAB/timestamp | P3 | **BLOCKED/NOT RUN** | No Windows host; source review only; `rust-p3` assesses options. |
| AND-R2/AND-R3 reminder delivery/catch-up | P3 | **OWNER DECISION** | Preserve current semantics (past timestamp retained; missed-while-stopped not replayed); no change. |
| V-02 equal-height rows | P3 | **DEFERRED** | No regression; not changed. |
| UX F5 caret-only editor focus | P3 | **DEFERRED (review)** | Not scored WCAG failure; low-risk review only. |
| ARCH-01 legacy Kotlin desktop | P1/P2 | **OWNER DECISION** | Freeze recommended; no target/check/tests removal executed. |
| ARCH-03 Android release guards/provenance | P2 | **CODE VERIFIED; LIVE UNVERIFIED** | Phase 2 guard 8/8 + attestation added; Phase 3 CI review validates local workflow/guard evidence; no tag/dispatch/attestation run. |
| ARCH-04 god classes/layering | P2 | **DEFERRED** | Broad refactor out of scope; narrow Phase 3 fixes only. |
| ARCH-05 CMP/Material3 pairing | P2 | **DOCUMENTED; PHASE 3 EVALUATION** | Phase 2 documented mismatch/no bump; `ci-p3` evaluates offline availability and produces exact bump/rollback proposal if not actionable. |
| ARCH-07 workflow paths/secrets | P2 | **CLOSED (Phase 2); Phase 3 review** | `17988cb1`; CI review re-verifies actionlint/guards. |
| ARCH-09/10/11 repo hygiene | P3 | **ARCH-10 CLOSED; 09/11 DEFERRED** | Node 24/`@types/node` alignment retained; no broad refactor/evidence deletion. |
| WebKit/mobile-Safari/Edge availability | Qualification limit | **BLOCKED (environment)** | `sudo -n` unavailable; msedge absent; QA reports exact errors, does not relabel. |
| Windows runtime | Qualification limit | **BLOCKED/NOT RUN** | No Windows host; Windows checklist only. |
| Rust live Supabase lanes | Qualification limit | **OPEN → Phase 3 run** | `rust-p3` executes on disposable stack; prior Phase 2 compile-only. |
| Owner local DB migration | Owner action | **OWNER DECISION** | Not started/read; separate explicit authorization + backup. |

## 2b. Phase 3 CI/supply-chain findings (from `CI_SUPPLY_CHAIN_REVIEW.md`)

| P3 ID | Severity | Finding | Status |
|---|---|---|---|
| CI-P3-01 | Medium | `Analyze (java-kotlin)` required check could pass skipped if `changes` failed. | **FIXED** `a40cb509` (`codeql.yml` `if: !cancelled()` + SKIP only on successful filter); red/green evidence `evidence/ci/codeql-required-check-red-green.txt`; invariants test 24/24. |
| CI-P3-02 | Low | Worker lock resolved `@types/node` 26.6.12 on Node 24. | **FIXED** `a40cb509`; explicit `@types/node ^24.19.5`; offline `npm ci`, tsc, oxlint, Worker 210 tests green. |
| CI-P3-03 | Medium | Wrangler unpinned (runtime npx / action default float) for production deploys. | **OPEN owner decision OC-3**; proposal in report §5/§13. |
| CI-P3-04 | Medium | Rust `release` job has no `needs` on test/audit; may publish while dispatch tests are red; toolchain floats `stable`. | **OPEN owner decision OC-4**; proposal to add needs + tag checkout + toolchain pin. |
| CI-P3-10 | Low | Three Phase 2 QA logs contain disposed local stack `sb_secret_…` key (historical evidence). | **DOCUMENTED, HISTORICAL EVIDENCE IMMUTABLE**; stack is removed/local-only; Phase 3 evidence clean; archive excludes Phase 2 raw logs; owner may sanitize history separately. |
| SBOM / attestation / approval | Owner decisions | Android SBOM absent; Rust SBOM not in attestation subject; release approval environment not set; live attestation prerequisites unverified. | **OWNER DECISIONS OC-1/OC-2/OC-6**; no live settings changed. |

## 2c. Backend rollout rehearsal (from `BACKEND_ROLLOUT_REHEARSAL.md` / `evidence/backend/`)

| Item | Result | Status / limit |
|---|---|---|
| OBS-6 dirty/clean + controls | Red 26–28 fail → green 33/33; dirty full 47/614; clean full 47/614; post-E2E dirty queue 47/614; broken rotation/order controls fail loudly; unrelated fingerprint unchanged | **CLOSED** (`426f4e73`; independent QA red→green too) |
| Trust/quota/terminal gates | Max 20 rows at 209,715,200 B; 21st rejected; quota/0/NULL/>10 MiB/bad MIME/id/key rejected; terminal/tombstone gates refuse; ACL 12/12, no leakage | **VERIFIED** on disposable migrated stack |
| Worker HTTP matrix / fail-closed / abuse | **67/67**; missing/anon-as-service key 10/10 503; DB-02 abuse 0 failures | **VERIFIED** |
| DB-01/02/03 races + controls | DB-03 9/9 + note-lock (4 expected fails) + finalize-locks (8 expected fails, 220,200,960 B/21 rows); DB-01/02 5 ok; note-write 5/5; wipe-lock 2/2 | **VERIFIED**; controls caught and restored |
| Lifecycle / account-deletion E2E | **16/16**; **36/36** (real `wrangler dev --test-scheduled`, local R2) | **VERIFIED** |
| Compatibility / reversal | Old Worker + migrated DB intentionally refused (403, no row); reversal SQL in `/tmp` restores legacy trust, reopens legacy caller-supplied size; new Worker + reversed DB fallback 11/11; old Worker + reversed DB 11/11 | **VERIFIED with gap**: clean 45-migration old-DB baseline, new Worker on clean old DB, real `migration up` Worker-first transition, live pending-state guard not run (old-DB reset failed container init); reversed-DB lanes cover finalize contract/fallback; owner runbook stop conditions in report §7 |
| OBS-6 migration/Worker code | No migration/Worker edits needed beyond test helper; p3bt stack removed; owner DB untouched | **CLEAN** |
| Independent QA backend recheck (`notelikeus-p3qa`, fresh workdir, `426f4e73`/`0ad1445e` tree) | Clean replay **47/47**, pgTAP **47/614** clean and dirty; OBS-6 dirty red→green + unrelated rows byte-identical; DB-03 **9/9** + note-lock/finalize-locks controls caught; DB-01/02 **5/5**; note-write **5/5**; wipe-lock **2/2**; DB-02 abuse **9 ok/0 fail**; lifecycle **16/16**; guards **19/19**; Worker deploy-config exit 0; account-deletion E2E + reversal spot-check recorded in QA addendum | **INDEPENDENTLY RE-VERIFIED**; same honest 45-migration old-DB baseline / real Worker-first gap remains |

## 2d. New Phase 3 runtime finding (QA3-01)

| ID | Severity | Finding | Status |
|---|---|---|---|
| QA3-01 | Medium (P2 candidate, pre-existing) | After signing out A, creating/signing in B in the same browser and reloading, the app shows the sign-in gate despite a valid stored B Supabase session. `handleAuthUser(B)` sets `notelikeus-had-session`, then the account-switch cleanup `clearLocalUserDataForAccountSwitch(A)` clears it via `clearLocalUserData()` without re-setting it; `shouldStartSupabaseAuthOnBoot(false)` skips auth startup. Reproduced on Phase 2 baseline `bcc491e2`; not introduced by F11. | **FIXED + RUNTIME QUALIFIED**: `0ad1445e` re-sets `rememberSignedIn()` after account-switch wipe when the current user matches; QA lane D on `0ad1445e` confirms tab2 reload keeps B signed in with B notes (B session untouched); unit test added. |
| QA3-02 | Low/Medium (local QA dev-tooling; pre-existing) | A debug APK built from the committed manifest cannot sign in to the local HTTP QA stack (`http://10.0.2.2:56326`): Android 9+ blocks cleartext; logcat `IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted`. QA correctly observed the localized F12 error (`Couldn't sign in…`, raw exception only in logcat). Release builds use HTTPS, so this is not a release-path regression; Phase 2 never signed in on device. | **QA overlay approved for qualification only**: QA rebuilt `ed5d4d96` + uncommitted `androidApp/src/debug/AndroidManifest.xml` (`usesCleartextTraffic=true`), labeled separately; pure APK evidence retained for guest flow/F12. Follow-up recommendation: add a debug-only manifest/network-security config for local QA. |
| QA3-03 | Low (UX notice; same issue as G-P3-03) | F11 lane C reload-resume: cleanup completes correctly but the success toast is not visible — `retryPendingDeletedAccountCleanups` writes it to `toastStore` on the sign-in gate, while `ToastHost` is mounted only in `MainScreen` and `App` renders `AuthScreen` (no host) when signed out. Unit test asserts store value with a null-render component, so it passes. | **OPEN Low residual**: functional cleanup verified green; recommendation: mount `ToastHost` on the auth gate or show the notice in the gate; suppress duplicate success toast. Documented in `FINAL_REVIEW.md` G-P3-03 / `RELEASE_READINESS.md` web condition. |
| QA3-04 | P3 / env-blocked | Android signed-in runtime (adoption/Import/Keep/Not now, A↔B, F1–F5/F8, AND-S1/S2, reminder ownership) not completed: QA3-02 cleartext, emulator killed under host memory pressure, timebox. One overlay attempt showed `Signing in…` with no request reaching Kong while the emulator degraded — inconclusive, needs retest; not claimed as product defect. | **NOT VERIFIED**: Android verdict NOT QUALIFIED pending healthy-host signed-in runtime pass (`ANDROID_RUNTIME_QUALIFICATION.md`, `evidence/qa/ANDROID_RUNTIME_RESULT.md`). |

## 2e. Phase 3 Rust/desktop findings and D-12

| ID | Severity | Finding | Status |
|---|---|---|---|
| F-R1 | Test-only | `notelikeus-app` live `signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes` still expected pre-guest-adoption auto-merge (`waiting == 2`); failed live (2 pass/1 fail) while product was correct. | **FIXED test-only** `377287fa`; red log → green 3/3; no product change. |
| F-R2 | Test-only | `nlk-native/tests/ui.rs` used raw `remove_dir_all().unwrap()` and flaked (`DirectoryNotEmpty`) during full workspace run; other sites use retrying helper. | **FIXED test-only** `377287fa` (3 sites → `remove_test_dir`); isolated rerun + full workspace **206/0/6 ignored** pass. |
| F-R3 | CI gap | App-level live tests are not run by any workflow; only core `live_supabase` and native live are. Stale app expectation survived until Phase 3. | **OPEN owner decision #15**; recommend scheduled/manual app live job; no CI change in Phase 3. |
| D-12 | P2 visual (Windows) | FAB covers the Groceries card timestamp at 640×480; **reproduced headlessly** on prebuilt `screens` harness (FAB bbox 557,397–610,450; timestamp ink only x=548..555; source geometry FAB x=556..612/y=396..452). | **OPEN owner decision #17**: recommended FAB-safe right gutter (88px right padding + column math + reduced bottom padding; 288px card width trade-off); needs real Windows visual pass; no `app.slint` edit. |
| ARCH-01 | Plan validation | Memo claims verified with corrections: 32 Compose UI tests live only in `desktopTest`; 2 Phase 2 UI tests not listed; more `jvmMain` tests need relocation; `RpcSignatureContractTest`→`commonTest` needs okio adaptation; `codeql.yml:114` compiles `compileKotlinDesktop`; runbook/contracts README/DECISIONS stale; branch-protection change required; rollback non-trivial. | **VALIDATED WITH GAPS; freeze remains owner decision #1**; no removals. |
| Windows runtime | Qualification | No Windows/MSVC host; Windows runtime, DPI/IME/Narrator/DPAPI/tray/MSI and 2.9.0 upgrade rehearsal not run. | **BLOCKED / NOT QUALIFIED**; owner decision #6/#17. |

## 2f. Independent reviewer findings and dispositions (`FINAL_REVIEW.md`)

Independent reviewer (`phase3-reviewer`, task-22) reviewed `bcc491e2..0ad1445e`, docs and QA artifacts
read-only: **no P0/P1/P2 code defect found**; verdict **HOLD** pending QA runtime on Android
(`ed5d4d96`) and web (`0ad1445e`), evidence corrections and owner decisions.

| ID | Severity | Finding | Disposition |
|---|---|---|---|
| G-P3-01 | Low (evidence) | Focused-test evidence log/counts were mislabeled (old 46-test log cited as 55); reviewer ran 11 files / 60 tests green. | **FIXED (docs/evidence only, no code SHA):** lead re-ran 11 files on `0ad1445e` → **60/60**; log replaced (`evidence/web/f11/f11-focused-on-0ad1445e-11-files-60-tests.log`); counts corrected in `WEB_QUALIFICATION.md`/`VERIFICATION_REPORT.md`. |
| G-P3-02 | Low | In-place A→B switch/recovery records `pendingAlarmCleanups(A)` after the resolve sweep; A's alarm/notification stays armed for B's session until next resolve/startup (privacy holds: delivery gate + navigation reject A before reading/opening; guest→account and sign-out cancel immediately). | **Accepted residual**; follow-up: sweep at end of `switchAccount`/recovery + test. Recorded in Android notes/release notes. |
| G-P3-03 | Low (UX) | Startup-sweep failure on sign-in gate toasts "Retry…" but gate has no Retry button (reload/re-mount retries); active deleted-account success can toast twice. Data safety unaffected. | **Accepted residual**; follow-up: gate Reload/Retry control or copy + suppress duplicate toast. |
| G-P3-04 | Low (upgrade) | Legacy unbound alarms/notifications/widget note taps are rejected once owner binding is active (pre-upgrade alarm before first reconcile suppressed, not replayed; AND-R2/R3 unchanged). | **Accepted fail-closed trade-off**; release-note acknowledgement + owner acceptance (decisions #3/#17). |
| G-P3-05 | Low (logcat only) | UI text sanitized, but `AppLog.warn` still attaches raw `Throwable` to logcat (message has class/category only). | **Documented**; Android notes wording corrected; optional follow-up to sanitize cause. |
| G-P3-06 | Low (docs) | Ledger/README/evidence index incomplete and placeholder P3 IDs at review time. | **Resolved before closure**; this ledger, README, QA/perf/verification docs and evidence index completed with real QA evidence and unique IDs. |

## 2. Phase 3 findings (new)

Assigned during Phase 3 review/QA. Each row records severity, location, reproduction, disposition
and fix SHA once available.

| P3 ID | Severity | Source | Finding | Status |
|---|---|---|---|---|
| P3-01… | — | `android-p3`, `web-p3`, `ci-p3`, reviewer, QA | To be populated from implementation/QA/review reports; initial failures must be preserved, not erased. | Pending |

## 3. Verification status summary

_Updated as Phase 3 lanes complete; see `VERIFICATION_REPORT.md` and `evidence/qa/`._

- Baseline HEAD verified `bcc491e2`; Phase 3 branch created from it; worktree initially clean except
  `.audit/` (preserved).
- Phase 3 runs use fresh isolated stacks (`notelikeus-p3bt` backend rehearsal, `notelikeus-p3qa`
  independent QA), QA-configured debug APK from the integrated committed SHA, and verified preview
  builds. Nothing hosted, pushed, tagged, released or deployed. Owner DB untouched.

# Phase 3 release readiness

**Code candidate:** `0ad1445e` (this documentation commit follows)
**Baseline:** `bcc491e2` (Phase 2 final docs)
**Date/owner:** 2026-12-20, shareef01

This is a qualification verdict, **not release authorization**. No tag, release, deploy, hosted
migration or workflow dispatch was performed. The owner decides every item in
[OWNER_DECISIONS.md](OWNER_DECISIONS.md); no decision is implied by a green check below.

## 1. Per-platform verdicts

| Platform / component | Verdict | Basis | Conditions before any release |
|---|---|---|---|
| **Web/PWA** | **GO FOR OWNER REVIEW** (qualified on available browsers; not release authority) | Code/unit on `0ad1445e`: 226 files/1,767 tests, focused 11 files/60, typecheck/lint, production build + Pages verify, audit UI 184; OBS-1 SW 28/28 (QA 14/14), OBS-2 Firefox axe fixed and independently verified (labels spec 3/3; Firefox accessibility 18 pass/4 skip/0 fail), F11 final **33/34** (only Low UX residual QA3-03/G-P3-03: success toast not mounted on auth gate), QA3-01 lane-D reload **PASS**, auth flows **23/23**, multi-tab 5/5, full Playwright matrix **930 passed / 122 skipped / 0 failed** (chromium 260/3, mobile-chrome 227/36, firefox 226/37, mobile-firefox 217/46), surfaces **48 passed / 48 unavailable** (webkit/msedge absent), perf single-round probe shows no material regression (see `PERFORMANCE_REPORT.md`). | Owner accepts documented limits (#8): 4 of 8 Playwright projects unavailable (WebKit/mobile-Safari, Edge/msedge; exact host errors), no real screen-reader run, single-round perf caveat, F11 QA3-03/G-P3-03 Low residual; Pages deploy only via existing production environment/owner approval; no Safari/Edge claim. |
| **Android** | **NOT QUALIFIED** (runtime evidence incomplete) | Code/JVM verified: 15 classes/130 tests green (F8 owner binding + durable departing sweep, F12 localized errors); QA APK from `ed5d4d96` builds (SHA-256 `ffcdcfef…`; MainActivity compiles). Pure-APK runtime: guest note/label/checklist/picture, no guest uploads, reminder delivery/tap, and F12 localized network error **PASS**. **Signed-in runtime NOT VERIFIED**: adoption prompt/Import/Keep/Not now, A↔B, F1–F5, F8 upgrade/stale-alarm, AND-S1/S2, process-death (QA `ANDROID_RUNTIME_RESULT.md`): blocked by debug-build cleartext policy (QA3-02), a host-memory qemu kill, and timebox; one overlay spinner is inconclusive/needs retest. Detekt and MainActivity deferral test also not run. | Required before any Android release: healthy high-memory host + QA debug cleartext/network-security overlay (or HTTPS stack) and full signed-in runtime pass (consent/Import/Keep/Not now + no-upload proof, A↔B, F1–F5, F8, AND-S1/S2); run detekt + MainActivity test + instrumented suites; new version bump/signing/release-gate approval (#3/#14); no OEM/physical matrix; release notes must state pre-upgrade unbound reminders fail closed (G-P3-02/04). Debug QA APK does not qualify a signed release artifact. |
| **Backend API / DB / attachments Worker** | **CONDITIONAL** (staged rollout rehearsed; deploy pending owner authorization) | Clean/dirty/post-E2E pgTAP 47/614; OBS-6 fixed and independently reproduced (backend + QA fresh stack, unrelated rows byte-identical); DB-01/02/03/04 trust/quota/races + controls; Worker 210 tests, HTTP matrix 67/67, fail-closed 10/10, abuse 9 ok/0 fail, lifecycle 16/16, deletion 36/36; ACL 12/12; QA independently re-ran clean/dirty pgTAP, races/controls, lifecycle/guards on p3qa. Rejection/reversal rehearsal shows old Worker + migrated DB fails closed (403) and new Worker + reversed DB falls back 11/11. | Owner decisions #2/#11/#12/#14/#15: confirm production `SUPABASE_SERVICE_ROLE_KEY`, exact pending migrations, Worker-first allowlist `{20261220000000,20261220010000,20261220020000}`, staging/hosted dry run, monitoring/on-call, rollback window; close old-DB 45-migration baseline/real `migration up`/live pending-state gap (rehearsal gap, not closed by reversed-DB lanes); no hosted action implied. |
| **Desktop Rust (Linux build/test)** | **CONDITIONAL** (Linux evidence verified; Windows release not qualified) | Live `notelikeus-core` 6/6, app 3/3, native window 1/1 on disposable stack; QA independently re-ran `nlk-native` native recovery lane on `0ad1445e` **1/1 PASS** (`a_large_web_image_syncs_and_restores_on_windows`, 11.13 s); offline fmt/clippy/full workspace 206 passed/0 failed/6 ignored after test-only fixes; trusted finalize/ACL readback verified; no product code change. | Test-only patches committed (`377287fa`); clippy not re-run after test-only edits; no real Windows runtime, MSI/2.9.0 migration, DPAPI/IME/Narrator evidence; owner decisions #6/#17. |
| **Windows desktop (Rust/Slint)** | **NO-GO** (and **NOT QUALIFIED**) | No Windows/MSVC host; runtime, DPI/IME/Narrator/DPAPI/tray/MSI and real 2.9.0 upgrade not run. D-12 FAB/timestamp overlap reproduced headlessly (640×480); fix options only, no app edit. | Owner decision #6/#17: real Windows 11 qualification + chosen D-12 layout fix + signed MSI/attestation reachable; do not claim Windows release from Linux tests. |
| **Legacy Kotlin/Compose desktop (ARCH-01)** | **UNSUPPORTED** (frozen; owner decision #1) | Plan validated with corrections (desktopTest-only UI tests, relocation costs, codeql desktop compile, branch-protection/rollback); no removals or workflow changes executed. | Owner freeze decision + separate removal PR + required-check/branch-protection update. |
| **CI / supply chain** | **CONDITIONAL** | CI-P3-01 CodeQL required-check bypass fixed; CI-P3-02 Worker Node types fixed; new 24-test invariant suite wired into Web build; guards/actionlint/YAML verified. Open: Wrangler unpinned (CI-P3-03), Rust release job can publish while dispatch tests fail/toolchain floats (CI-P3-04), Android SBOM absent, Rust SBOM not attested, no release approval environment, live attestation unverified, ARCH-05 offline-blocked. | Owner decisions #11–#14; hosted test run of any workflow change; no live dispatch/tag in Phase 3. |
| **iOS / Safari native** | **UNSUPPORTED / NOT QUALIFIED** | No native iOS app; PWA runs only as web. WebKit/mobile-Safari browser projects unavailable on this host (`Host system is missing dependencies to run browsers`). | Web owner decision #8 (CI/WebKit evidence) if Safari support is claimed. |

## 2. Hard gates and residual risks

1. **QA runtime is decisive for Android and final web matrix.** If QA finds a functional failure,
   the affected platform reverts to NO-GO until fixed and re-run; implementer JVM/unit results do
   not override runtime failure.
2. **Independent review** (`FINAL_REVIEW.md`) must have no unresolved release-blocking finding;
   any fix after `0ad1445e` requires affected lanes/QA re-run.
3. **Backend rollout ordering is mandatory:** deploy new Worker first, smoke old-schema fallback,
   apply the three allowlisted migrations, smoke trusted path and legacy-denial, then monitor.
   Rolling the Worker back before restoring old grants leaves uploads failing closed (safe) and
   rolling DB back while old Worker is live is invalid.
4. **Android upgrade caveat:** unbound pre-upgrade reminder alarms/notifications/widget note
   intents are rejected once owner binding is active (fail-closed); current-owner reminders armed
   after install/launch work; AND-R2/R3 delivery/catch-up semantics unchanged.
5. **OBS-1/OBS-2/F11/QA3-01** are fixed in code and locally verified; QA independently reruns them
   on `0ad1445e`.
6. **Evidence limits:** no real screen reader, no physical Android matrix, no Windows runtime, no
   hosted migration/Worker/attestation/tag; backend old-DB transition gap; Phase 2 historical
   local Secret key note (CI-P3-10).

## 3. Rollout/rollback references

- Web: existing Pages workflow (`workflow_run` push-main success, tip check, migration guard,
  rebuild with real secrets, `--deployable`, `environment: production`).
- Backend: `BACKEND_ROLLOUT_REHEARSAL.md` §7 (owner preconditions, allowlist, stop conditions,
  monitoring, rollback and legacy-trust warning).
- Android: `ANDROID_RUNTIME_QUALIFICATION.md` + `evidence/qa/QUALIFICATION_REPORT.md`; release job
  guard/provenance review in `CI_SUPPLY_CHAIN_REVIEW.md`; owner decisions #3/#14.
- Windows: `WINDOWS_RUST_QUALIFICATION.md`; owner decisions #6/#17.

No release may be tagged or deployed based on this document alone; the owner must explicitly
authorize each decision in `OWNER_DECISIONS.md` and accept the residual risks above.

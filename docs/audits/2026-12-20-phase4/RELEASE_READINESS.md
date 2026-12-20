# Phase 4 release readiness

> **Historical audit snapshot.** This verdict reflects the audit as closed before the owner
> authorized release operations later on 2026-12-20. For the executed 2.10.2 rollout, final
> versions/targets, and residual limitations, see [RELEASE_EXECUTION.md](RELEASE_EXECUTION.md).

**Final code SHA:** `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (8 commits, `6ea1073e..530ef2a5`;
parent `632f12ed` is the security-reviewed SHA; `530ef2a5` adds P4-QA-001 Koin wiring fix + test).
**Docs-only commit** follows; **baseline:** Phase 3 docs `6ea1073e` / Phase 3 code `0ad1445e`.
**Date/owner:** 2026-12-20, shareef01.

This is a qualification verdict, **not release authorization**. No tag, release, deploy, hosted
migration, live workflow, production credential, signing, owner DB or repository-settings change was
performed. The owner decides every item in [OWNER_DECISIONS.md](OWNER_DECISIONS.md).

## 1. Overall verdict: **HOLD — NOT RELEASE-READY**

Phase 4 closed the major evidence gaps (backend old-DB/Worker-first, CI pins/release gates, D-12,
web gate UX, P4-QA-001 signed-in adoption wiring) and independent security review passes the code,
but a release is not authorized. Remaining hard conditions: independent QA's post-fix Android
signed-in evidence (P4-QA-001 fix) and full matrix/backend results (see
`QUALIFICATION_REPORT.md`), Windows BLOCKED, Android release prerequisites (version/signing/
approval/detekt disposition), backend production rollout owner gate, and SBOM/approval/tag-protection
owner decisions.

## 2. Per-platform verdicts

| Platform / component | Verdict | Basis | Conditions before any release |
|---|---|---|---|
| **Web/PWA** | **GO FOR OWNER REVIEW** (qualified on available + user-space browsers; not release authority) | `cd94c160`: gate notice/Retry + ToastHost, single toast; 228 files/1,779 tests; typecheck 0; lint 0 errors/39 pre-existing warnings; production build + `verify:pages`; QA static lint/typecheck/unit/build/verify/secrets/headers PASS; QA3-03 runtime 17/17 on Chromium, Playwright WebKit, Edge desktop, mobile-Edge; OBS-2 38/6/0 standard 4, 18/4/0 WebKit+mobile-safari, 18/4/0 Edge+mobile-edge; OBS-1 28/28; perf 5 pairs no material regression (+2,060 B raw bundle); QA matrix/F11/QA3-01/auth/SW/backend results in `QUALIFICATION_REPORT.md`. | Owner accepts limits: Playwright WebKit 27.2 ≠ real Safari/iOS, extracted Edge 155 ≠ system msedge channel, no real screen reader/AT/physical devices; no material perf regression but host not quiet; full QA matrix results/any NOT RUN lanes in QA report; deploy only via owner-approved Pages workflow; F11/QA3-03 + QA3-01 results reviewed. |
| **Android** | **NO-GO / NOT QUALIFIED** (signed-in runtime partially verified; P4-QA-001 fixed and prompt verified on QA device) | QA3-02 debug cleartext fixed; G-P3-02 sweep + tests; G-P3-05 sanitized F12; JVM 16 classes/140 tests + androidApp 7/7; fresh manifests isolate debug config. Runtime pre-fix found **P4-QA-001**: adoption prompt never appeared (Koin `GuestAdoptionManager` vs `GuestAdoptionController`), guest notes parked/hidden, sync blocked; fixed in `530ef2a5` + wiring test. QA clean-APK pass on `530ef2a5` **verified the prompt on-device**: `Notes from guest mode` + Not now/Keep separate/Import; prompt-open DB/Worker/R2 unchanged (no upload before consent); Not now closed without upload; Import copied `QA guest note` locally (DB notes 3→4, no Worker PUT); sign-out restored guest rows after relaunch (P4-QA-002 list-refresh lag ~6 s). Keep separate/A↔B/F8/F1–F5/AND-S1/S2/reminders/process death were NOT RUN in QA's window; detekt still RED on 2 pre-existing findings. | Required before any Android release: QA post-fix evidence accepted; any remaining signed-in/F8/reminder/process-death lanes verified on a healthy device; version bump (not 2.10.1), signing secrets, `environment: production` approval + tag protection; detekt disposition; physical/OEM matrix; release notes with G-P3-04 caveat; debug QA APK never qualifies a signed release. |
| **Backend API / DB / attachments Worker** | **CONDITIONAL — rehearsal complete; deploy owner-gated** | p4bt: clean 45-migration old DB; old Worker old DB 11/11; new Worker old DB fallback 11/11; real Worker-first `migration up` (10000→20000 → 47/trusted); trusted smoke 11/11; old Worker on migrated DB 403/no row/R2 orphan 3/3; reversal new 11/11 + old 11/11; recovery 47/trusted/pgTAP 47/614; HTTP matrix 67/67, fail-closed 10/10, abuse 9 ok, DB-01/02/03 + controls, lifecycle 16/16, ACL 12/12, DB-04; OBS-6 dirty 47/614 + negative controls; teardown clean; QA independent spot-check in `QUALIFICATION_REPORT.md`. Account-deletion E2E 35/36 under load (R2-CLI flake; QA rerun status in report). | Owner: production `SUPABASE_SERVICE_ROLE_KEY`, exact pending set, backup/rollback window, monitoring/on-call, operator rights; deploy new Worker first, verify fallback, apply `10000`+`20000` (and `00000` if not already in old DB) via guard, verify trusted/denial, pgTAP; never roll old Worker on migrated DB without reviewed ACL reversal; staging/hosted dry run. |
| **Desktop Rust (Linux build/test)** | **CONDITIONAL — Linux evidence verified; Windows not qualified** | D-12 `fab_geometry` pre-fix FAIL → post-fix PASS (gap 4 px; 640×480 scroll 0–18; frames); fmt PASS; clippy EXIT=0 (31.88 s; post-reboot rerun); workspace **207 passed / 0 failed / 6 ignored**; live core 6/6, native 1/1, app 3/3; security reviewed. | No Windows runtime/DPI visual; `screens.rs` passed in-suite but a separate post-fix Windows screenshot matrix is not run; no real Windows D-12 visual; owner #6/#17. |
| **Windows desktop (Rust/Slint)** | **NO-GO / NOT QUALIFIED / BLOCKED** | No Windows 11/MSVC host; DPAPI/SChannel/tray/installer/IME/Narrator/DPI/2.9.0 migration not run; D-12 headless only. | Real Windows qualification + 100/125/150% DPI D-12 visual; signing/attestation hosted proof; owner #6/#17. |
| **Legacy Kotlin/Compose desktop (ARCH-01)** | **UNSUPPORTED (frozen; owner-gated)** | No removal/legacy edits; `DECISIONS.md` D33 records freeze; owner #1. | Owner freeze decision + separate removal PR + required-check/branch-protection change. |
| **CI / supply chain** | **CONDITIONAL — code/static verified; hosted unverified** | Wrangler 4.173.1 pin, `--no-install`, `wranglerVersion`; Rust `release` needs `[changes,test,audit]` + result checks + tag checkout + `rust-toolchain.toml` 1.100.0; attestation subjects zip/`.sha256`/`.cdx.json`; Android `.sha256` sidecars; app-live `native-live` strict guard; invariants 28/28; temp Wrangler verification; security found+fixed `signed_in_` filter and CRLF issues; actionlint/YAML/ops tests green. | First hosted PR/tag must verify real attestation/subjects, `wrangler-action` install path, Windows pinned-toolchain build, staging deploy; SBOM/approval env/tag protection/hosted attestation prerequisites/historical Phase 2 secret are owner decisions (#9/#14/#15); release gate excludes live/native-live (owner may add). |
| **iOS / Safari native** | **UNSUPPORTED / NOT QUALIFIED** | No native iOS app; PWA only; Playwright WebKit/mobile-safari run in user space (not real Safari/iOS). | Owner decision #8 if Safari support is claimed. |

## 3. Hard gates and residual risks

1. **QA runtime is decisive** for Android post-fix and final web matrix. Any failure reverts the
   affected platform to NO-GO until fixed/re-run. Implementer evidence never overrides QA.
2. **P4-QA-001** is fixed and security-reviewed; QA's clean-APK runtime on `530ef2a5` must be
   reviewed before Android can move off NO-GO. Pre-fix evidence is preserved (`evidence/android/`).
3. **Backend rollout order is mandatory** (new Worker first, fallback smoke, guard/apply migrations,
   trusted/denial/pgTAP, monitor). Old Worker on migrated DB fails closed (403/no row/orphan R2);
   prefer roll-forward; any reversal keeps new Worker live and reopens legacy trust briefly.
4. **Windows remains BLOCKED**; do not claim Windows release from Linux/headless evidence.
5. **Android release prerequisites** (version bump, signing, approval environment, detekt
   disposition, physical/OEM matrix, G-P3-04 caveat) are independent of code being green.
6. **Evidence limits:** host reboot at ~19:25 CET interrupted the first runtime/QA pass and Rust
   gates; post-reboot reruns and NOT RUN lanes are recorded honestly; perf host was not quiet;
   account-deletion E2E R2-CLI flake under load; no hosted deploy/attestation/tag; P4-SEC-001/002
   Low pre-existing residuals; owner decisions #1–#25.
7. **No release may be tagged/deployed from this document alone.** Owner must explicitly authorize
   each decision in `OWNER_DECISIONS.md` and accept the residual risks.

## 4. Rollout/rollback references

- Backend: `BACKEND_ROLLOUT_REHEARSAL.md`, `ROLLBACK_RUNBOOK.md` §2.
- Android: `ANDROID_RUNTIME_QUALIFICATION.md`, `QUALIFICATION_REPORT.md` §Android, `evidence/android/`.
- Web: `WEB_QUALIFICATION.md`, `ROLLBACK_RUNBOOK.md` §3, `evidence/web/`, `evidence/qa/`.
- Windows/Rust: `WINDOWS_RUST_QUALIFICATION.md`, `ROLLBACK_RUNBOOK.md` §5.
- CI/supply chain: `CI_SUPPLY_CHAIN_REVIEW.md`, `evidence/ci/P4_PROPOSALS.md`.
- Owner decisions: `OWNER_DECISIONS.md`; checklist: `RELEASE_CHECKLIST.md`.

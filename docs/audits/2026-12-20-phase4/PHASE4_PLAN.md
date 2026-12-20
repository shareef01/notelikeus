# Notelikeus Phase 4 — plan and closure ledger

**Branch:** `audit/2026-12-20-phase4` (created from verified Phase 3 final docs HEAD
`6ea1073e9e866a41691ea894ea7e56140d6248d3`; Phase 3 code candidate `0ad1445e453a8171ca02e559c5db320ba8d6bca9`).
**Baseline:** `bcc491e2` (Phase 2 final docs; Phase 2 code `216edfe6`).
**Archive verified:** `/home/shareef01/Development/Projects/Active/notelikeus-audit-reports-2026-12-20-phase3.zip`
SHA-256 `2d8bd633096ddba385e8a3a08963cc07c889d0e7d79f319fa16f8c35a34ff4d2`; `sha256sum -c` OK,
`unzip -t` OK, internal `SHA256SUMS` verified in Phase 3 close-out. Repo clean except `.audit/`.

Phase 4 is a local continuation and release-gate closure phase. No push, merge, tag, release,
deploy, hosted migration, live workflow dispatch, production access, owner DB access
(`supabase_db_notelikeus`/54325), production signing, repository settings/branch protection change,
legacy desktop removal, product-semantic change or historical evidence rewrite is authorized.

## Workstreams, owners and write scopes

| Agent | Role | Phase 4 scope | Write scope / coordination |
|---|---|---|---|
| Agent 0 | Lead / coordinator | Baseline, plan/ledger, final integration, docs, archive, final verdicts | `docs/audits/2026-12-20-phase4/`; commits; no product edits except small integration fixes if needed |
| Agent 1 (`android-p4`) | Android runtime/lifecycle | Commit debug-only cleartext/QA network config (release policy unchanged), G-P3-02 sweep, G-P3-05 sanitized log, MainActivity deferral test, detekt, JVM/instrumented tests, QA APK + signed-in emulator runtime | `androidApp/src`, `composeApp/src`, `evidence/android/`; no reminder-semantics change |
| Agent 2 (`backend-p4`) | Backend/DB/Worker | Disposable 45-migration old DB baseline, old Worker, new Worker on old DB, actual `migration up` Worker-first, migrated DB, legacy Worker refusal, reversal/recovery, ACL/trust/quota/OBS-6 | `supabase/tests` only if a real test defect is found; evidence/backend; disposable `notelikeus-p4bt` stack; no migration edits |
| Agent 3 (`web-p4`) | Web/PWA/a11y | G-P3-03/QA3-03 gate notice + actionable Retry/Reload + duplicate toast/race cleanup; OBS-1/OBS-2/QA3-01 regression; user-space WebKit/Edge attempt | `web/src`, `web/e2e`, `web/scripts`; no broad redesign |
| Agent 4 (`rust-p4`) | Rust/Slint/Windows | D-12 minimal geometry correction + regression, fmt/clippy/workspace tests, live Supabase/native recovery, Windows remains BLOCKED | `desktop-rust/crates/nlk-native/src`/tests; no ARCH-01 removal |
| Agent 5 (`ci-p4`) | CI/supply chain | CI-P3-03 exact Wrangler pin, CI-P3-04 Rust release needs/tag checkout/toolchain pin, attestation/checksum coverage if safe, app live CI, invariant tests; SBOM/approval/ARCH-05 proposals only | `.github/workflows`, `scripts/ops`, `package.json`, `rust-toolchain.toml`, Worker package/lock; no hosted run/settings change |
| Agent 6 (`security-p4`) | Independent security/data-integrity reviewer | Read-only review of integrated Phase 4 diff + re-challenge F1–F12/Phase 3 findings; new unique P4-SEC IDs, release-block verdicts | Read-only; report to lead |
| Agent 7 (`qa-p4`) | Independent QA | Fresh stack/harness, rebuild from final committed SHA, web full matrix/surfaces/F11/auth/SW/OBS/QA3-01, Android APK independent runtime, backend independent checks, Rust evidence verification; separate from implementers | Evidence under `/tmp/notelikeus-phase4-qa` + `evidence/qa/`; no product edits |
| Agent 8 (`perf-p4`) | Performance/reliability | ≥5 alternating runs web baseline `0ad1445e` vs final; bundle sizes; Android cold start if feasible; DB query timing; interpret medians/ranges | `/tmp` + `evidence/perf/`; no product edits |
| Agent 9 (lead) | Documentation/evidence/governance | Required Phase 4 deliverables, drift corrections, evidence manifests, archive/checksums | `docs/audits/2026-12-20-phase4/`, README/CHANGELOG/current docs |

## Resource and serialization plan

- Host: 16 threads, 14 GiB RAM, `/` 1.9 GiB free, `/tmp` 6 GiB, `/mnt/dev-data` 79 GiB. Bulk builds,
  worktrees and APKs go under `/mnt/dev-data/archive/notelikeus-p4*`; repo stays small.
- Only one emulator at a time; no Gradle/Rust/Playwright heavy suite while emulator runs. Backend
  rehearsal stack runs before QA/Android runtime stacks; stacks torn down after use.
- Agent 6/7/8 do not edit product code; implementation agents do not certify their own work.
- Emulator AVD `aus_qa_api37` (`emulator-5554`, `-read-only -no-snapshot -no-window -memory 2560`);
  physical phone `520c1f33` is untouchable (never install/inspect/modify).
- Owner DB `supabase_db_notelikeus` (54325) is never started, connected to, reset or modified.

## Acceptance criteria

- Android: debug-only cleartext config committed without weakening release; signed-in runtime
  qualifications (consent prompt/Import/Keep/Not now + no-upload DB/Worker/R2 proof, A↔B, F1–F5,
  F8, F12, AND-S1/S2, process death, stale alarm/cleanup) executed and evidenced; detekt +
  `MainActivityNoteIntentDeferralTest` run; G-P3-02/G-P3-05 closed or explicitly dispositioned.
- Backend: clean 45-migration old DB + old/new Worker + actual Worker-first `migration up` +
  migrated DB + legacy refusal + reversal/recovery all executed on disposable stack with logs;
  OBS-6/races/trust/ACL re-verified; stack removed.
- Web: QA3-03/G-P3-03 fixed with tests and runtime verification; OBS-1/OBS-2/QA3-01 regression
  green; WebKit/Edge status honestly documented (attempt + exact errors or user-space result).
- Rust: D-12 correction with geometry regression test; fmt/clippy/workspace/live evidence green;
  Windows remains NOT QUALIFIED without a real Windows host.
- CI: Wrangler pinned exactly and verified; Rust release gated on successful test/audit with tag
  checkout and pinned toolchain; invariant tests updated; owner-gated SBOM/approval/tag-protection
  changes documented as proposals only.
- Independent security review + independent QA rebuild/verification + ≥5-run perf comparison.
- Phase 4 docs/evidence complete; archive built, checksummed and independently verified; Phase 1/2/3
  records immutable.

## Status legend

OPEN / REPRODUCED / FIXED-CODE VERIFIED / RUNTIME QUALIFIED / LOCAL ROLLOUT REHEARSED / DEPLOY
PENDING / BLOCKED-NOT RUN / DEFERRED / OWNER DECISION / ACCEPTED RESIDUAL RISK.

# Phase 3 evidence index

Evidence from Phase 3 qualification is stored under this directory. Every directory below was
produced on the date of this audit from disposable/synthetic resources; nothing here came from
production, the owner database or real user data.

| Path | Contents |
|---|---|
| `android/` | Implementation evidence for F8/F12 (`F8_F12_IMPLEMENTATION_NOTES.md`, 15 JUnit XMLs + `test-xml/SUMMARY.txt`, focused 130-test log, interrupted-gate logs). |
| `backend/` | `obs6/` (clean, dirty red/green, full, fingerprints, controls), `probes/` (ACL/trust/DB-04/reversal), `logs/` (`phase1/` matrix/fail-closed/abuse/races/lifecycle/account-deletion/post-E2E pgTAP; `phase2/` compatibility/reversal/old-DB failure; `cleanup/`), `scripts/` (rehearsal scripts + temporary reversal SQL), `stack/` identity notes. |
| `ci/` | Workflow/guard/actionlint/invariant outputs, action pinning, secret scan, dependency/Lockfile review, CodeQL red/green, ARCH-05/ARCH-04-09-11 metrics, SBOM inventory. |
| `rust/` | `live/` (core 6/6, app 3/3, native 1/1, stack identity/readback), `logs/` (fmt/clippy/full workspace), `patches/test-only-fixes.diff`, `arch01/`, `d12/` headless renders, `windows-host-absence.txt`, `README.md` + `SHA256SUMS`. |
| `web/` | `f11/` (red-before bcc491e2, final focused 11 files/60 tests on 0ad1445e, full unit 226/1767), `obs1/` (two-build 28/28 green + red, harness, sw hashes), `obs2/` (repro/minimize, 4-lane green, real accessibility-labels logs), `gates/` (lint/typecheck/prod build/audit-ui 184). |
| `qa/` | Independent QA `QUALIFICATION_REPORT.md`, `PERFORMANCE_REPORT.md` inputs, F11/auth-flow/matrix/surfaces/two-tab/SW/OBS-2/Android runtime logs and selected screenshots, QA stack/ABI/APK/overlay identities, clean/dirty pgTAP spot-checks, unavailable-browser errors. |
| `perf/` | Final quiet-host perf probe JSON/logs on the candidate (cold/warm libraries, search, editor/board, bundle sizes) with hardware/build SHA. |

Additional indexed evidence lives in each workstream report:

- `../ANDROID_RUNTIME_QUALIFICATION.md` — QA Android artifact/device/overlay, scenario matrix, limits.
- `../BACKEND_ROLLOUT_REHEARSAL.md` §9 — backend evidence index and exact commands.
- `../WEB_QUALIFICATION.md` §Evidence index — web evidence index.
- `../WINDOWS_RUST_QUALIFICATION.md` §5 — Rust evidence index (`SHA256SUMS` validated).
- `../CI_SUPPLY_CHAIN_REVIEW.md` — `evidence/ci/README.md` index.
- `../evidence/qa/QUALIFICATION_REPORT.md` — QA verdict, raw counts, initial failures, limits.
- `../VERIFICATION_REPORT.md` — tested SHAs, commands, totals, failure/skip classification.
- `../FINAL_REVIEW.md` — independent reviewer findings and dispositions.

No production credentials, real user notes, private data or tokens are included. Local disposable
stack keys are redacted or omitted; the owner database was never accessed. Phase 2 historical logs
are not copied into this directory (CI-P3-10 notes three disposed-local keys in that immutable
history). Archive manifest/checksums record the final packaged set.

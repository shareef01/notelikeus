# Phase 4 evidence index

All evidence under this directory was produced on 2026-12-20 (CET) for the Phase 4 audit of
Notelikeus at code HEAD `632f12ed34ab5e8f3a88ac1d212d2689b47d8f82` (7 commits from
`6ea1073e9e866a41691ea894ea7e56140d6248d3`). Phase 1–3 evidence is immutable and lives under
`docs/audits/2026-12-20-phase{1,2,3}/`; it is not copied here.

| Directory | Owner / workstream | Contents |
|---|---|---|
| [`backend/`](backend/) | Agent 2 `backend-p4` | `BACKEND_P4_RESULT.md` + 127 files: stack setup, 45-migration old DB, Worker lanes, migration-up, HTTP matrix, fail-closed/abuse/races, ACL/trust probes, lifecycle/account-deletion, OBS-6 dirty/negative controls, guard/Worker tests, cleanup verification; scripts/probes under `backend/scripts`, `backend/probes`, logs under `backend/logs`, `backend/obs6`, `backend/stack`. Raw logs also retained at `/mnt/dev-data/archive/notelikeus-p4bt/`. |
| [`ci/`](ci/) | Agent 5 `ci-p4` | `CI_P4_RESULT.md`, `P4_PROPOSALS.md`, 10 logs: invariants 28/28, workflow lint/toolchain, Wrangler manifests/temp-install/CLI/dev smoke, Worker pinned verification, app-live guard, npm/action metadata. |
| [`web/`](web/) | Agent 3 `web-p4` | `WEB_P4_RESULT.md` (~1 MB dir): `f11/` QA3-03 gate runtime screenshots/JSON/logs for Chromium/WebKit/Edge; `obs1/` SW two-build; `obs2/` accessibility standard 4 + WebKit + Edge; `gates/`; `browsers/` probes; `scripts/` runnable 8-project Playwright configs + README (user-space WebKit/Edge). |
| [`rust/`](rust/) | Agent 4 `rust-p4` | `RUST_P4_RESULT.md`, `patches/d12-fab-safe-gutter.diff`, `d12-before/`, `d12-after/` frames + measurements, `live/` redacted logs + stack identity, `logs/`, `SHA256SUMS`, `windows-host-absence.txt`. |
| [`security/`](security/) | Agent 6 `security-p4` | `SECURITY_P4_RESULT.md` (final review at `632f12ed`), `baseline-rechallenge.md`, post-commit verification, Android manifest isolation/focused rerun, web focused tests, secret scan. |
| [`perf/`](perf/) | Agent 8 `perf-p4` | `PERF_P4_RESULT.md`, raw per-run JSONs, logs, scripts, identity/builds, rolled-back DB EXPLAIN transcript. |
| [`qa/`](qa/), `android/` | Agent 7 `qa-p4`, Agent 1 `android-p4` | Independent QA report/evidence and Android runtime evidence (see `QUALIFICATION_REPORT.md`, `ANDROID_RUNTIME_QUALIFICATION.md`). |

**Reference frames:** `evidence/rust/d12-before/phase3/` holds five pre-fix D-12 reference frames copied from the immutable Phase 3 evidence for the before/after comparison; they are reference inputs, not Phase 3 raw evidence, audits, or archive content.

**Durable copies vs scratch:** `/mnt/dev-data/archive/notelikeus-p4*` holds worktrees, builds, raw
logs, APKs and browser/user-space WebKit/Edge assets used during the phase. Scratch paths under
`/tmp` did not survive a host reboot at ~19:25 CET; every result claimed in the reports has its
durable copy under this evidence directory or in the reports above. No secrets, `.dev.vars`,
`stack.env` or signing material are stored here (secret scans by security/backend are recorded in
`evidence/security/` and `evidence/backend/`).

**Interrupted work:** the host reboot terminated the Android emulator runtime and QA's first
in-progress artifacts; `VERIFICATION_REPORT.md` and `QUALIFICATION_REPORT.md` explicitly list what
was completed before/after the reboot and what remains NOT RUN. Nothing interrupted is reported as
passed.

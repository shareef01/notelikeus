# Checkpoint: audit pass of 2026-12-09

Resume from here rather than restarting. Findings and evidence are in [`REPORT.md`](REPORT.md).

## State

- First pass: branch `audit/2026-12-09`, squash-merged as PR #592 (`02e89bec`). Second and third passes:
  `audit/2026-12-09-followup`, from `main` after that merge.
- Changed files:
  - `desktop-rust/crates/notelikeus-core/src/store.rs` (sync to disk, authenticate before rotation, quarantine or fail)
  - `desktop-rust/crates/notelikeus-core/src/attachments.rs` (blob writes synced)
  - `desktop-rust/crates/notelikeus-core/tests/store.rs` (3 fault tests, 1 ignored benchmark)
  - `desktop-rust/packaging/native/package.ps1` (optional Authenticode signing, CycloneDX SBOM)
  - `.github/workflows/desktop-rust.yml` (signing secrets, provenance attestation, SBOM asset, `audit` job)
  - `.github/dependabot.yml` (`cargo` entry), `desktop-rust/Cargo.lock` (`serde_json` 1.0.157)
  - `desktop-rust/crates/notelikeus-core/tests/sync_scenarios.rs` (randomized histories), `web/src/components/layout/TopBar.tsx` (placeholder ellipsis)
  - `docs/audits/2026-12-09/*`, `docs/audits/PERFORMANCE.md` (PERF-09), `docs/audit/REMAINING_WORK.md`

## Done

| Item | Status |
|---|---|
| NLK-A02, A03, A11 store durability | Fixed; reproduction failed before, passes after |
| NLK-A04 release integrity | Readiness in place; unsigned package and SBOM built locally; signing branch never executed (no certificate) |
| NLK-A12 Rust advisories | `serde_json` updated, `cargo audit` clean, CI job and Dependabot entry added |
| NLK-A09 benchmark 100 to 50,000 notes | Measured before and after |
| A01, A05, A06, A07, A08, A10 | Re-checked; verdicts in `REPORT.md` §1 |
| Second pass (§2b): database catalog audit, 400-seed randomized sync test with a negative control, contract coverage, UI screenshots and the 320 px placeholder fix | Done |
| pgTAP (520), live Rust (6), chromium e2e (194) against a local stack | Passed |
| Third pass (§2c): account-deletion e2e (36 checks), e2e on WebKit, mobile Safari, Firefox and mobile Firefox; A16 to A22 fixed; CI matrix 2 → 8 projects | Done |
| Baseline: Rust fmt/clippy/tests, web typecheck/lint/Vitest/build, Worker typecheck/lint/tests, ops script tests | Run; results in `REPORT.md` §4 |

## Not done (next actions, in order)

1. **Signing with a real certificate** (owner): add `WINDOWS_SIGNING_PFX_BASE64`,
   `WINDOWS_SIGNING_PFX_PASSWORD`, then set the repository variable `REQUIRE_WINDOWS_SIGNING=true`.
   The first signed release is the first run of that branch.
2. **Edge projects** (`edge`, `mobile-edge`): Microsoft Edge is not installed here, so their first run
   is CI on the follow-up pull request. Fix whatever it reports there.
3. **Triage Dependabot alert #29** (Guava, Gradle classpath; NLK-A13).
4. **Not reached:** the Android lifecycle matrix (§9 of the brief; needs Gradle and a device) and a
   visual pass of the Windows and Android apps (§10). The 2026-12-04 UI pass is the latest for them.

## Manual verification (needs hardware, credentials or infrastructure)

- Power-loss durability of the Rust store (VM with forced power-off during saves).
- Authenticode: install a signed package and check SmartScreen and `Get-AuthenticodeSignature`.
- `gh attestation verify` against the first release made by the new job.
- Items already listed in `REMAINING_WORK.md` §3 (Narrator, 200 % scaling, low-memory import).

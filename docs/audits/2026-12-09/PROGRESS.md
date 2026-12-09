# Checkpoint: audit pass of 2026-12-09

Resume from here rather than restarting. Findings and evidence are in [`REPORT.md`](REPORT.md).

## State

- Base `35e82ac3` on `main`. Working tree changes are uncommitted and unpushed.
- Changed files:
  - `desktop-rust/crates/notelikeus-core/src/store.rs` (sync to disk, authenticate before rotation, quarantine or fail)
  - `desktop-rust/crates/notelikeus-core/src/attachments.rs` (blob writes synced)
  - `desktop-rust/crates/notelikeus-core/tests/store.rs` (3 fault tests, 1 ignored benchmark)
  - `desktop-rust/packaging/native/package.ps1` (optional Authenticode signing, CycloneDX SBOM)
  - `.github/workflows/desktop-rust.yml` (signing secrets, provenance attestation, SBOM asset, `audit` job)
  - `.github/dependabot.yml` (`cargo` entry), `desktop-rust/Cargo.lock` (`serde_json` 1.0.157)
  - `docs/audits/2026-12-09/*`, `docs/audits/PERFORMANCE.md` (PERF-09), `docs/audit/REMAINING_WORK.md`

## Done

| Item | Status |
|---|---|
| NLK-A02, A03, A11 store durability | Fixed; reproduction failed before, passes after |
| NLK-A04 release integrity | Readiness in place; unsigned package and SBOM built locally; signing branch never executed (no certificate) |
| NLK-A12 Rust advisories | `serde_json` updated, `cargo audit` clean, CI job and Dependabot entry added |
| NLK-A09 benchmark 100 to 50,000 notes | Measured before and after |
| A01, A05, A06, A07, A08, A10 | Re-checked; verdicts in `REPORT.md` §1 |
| Baseline: Rust fmt/clippy/tests, web typecheck/lint/Vitest/build, Worker typecheck/lint/tests, ops script tests | Run; results in `REPORT.md` §4 |

## Not done (next actions, in order)

1. **Signing with a real certificate** (owner): add `WINDOWS_SIGNING_PFX_BASE64`,
   `WINDOWS_SIGNING_PFX_PASSWORD`, then set the repository variable `REQUIRE_WINDOWS_SIGNING=true`.
   The first signed release is the first run of that branch.
2. **With Docker running**: `npm run supabase:start`, `npm run supabase:test` (pgTAP), the live Rust
   tests (`NLK_REQUIRE_LIVE=1 cargo test -p notelikeus-core --features http --test live_supabase`),
   and `npm run test:e2e` in `web/`.
3. **Triage Dependabot alert #29** (Guava, Gradle classpath; NLK-A13).
4. **Areas from the brief this pass did not reach**: sync property-based tests across clients
   (§5 of the brief), a line-by-line database/RLS re-audit (§6), the Android lifecycle matrix (§9,
   needs Gradle and a device), the visual UI/UX pass with screenshots (§10), and a cross-client
   contract diff (§11). The existing reports cover each as of their dates; none was re-done here.

## Manual verification (needs hardware, credentials or infrastructure)

- Power-loss durability of the Rust store (VM with forced power-off during saves).
- Authenticode: install a signed package and check SmartScreen and `Get-AuthenticodeSignature`.
- `gh attestation verify` against the first release made by the new job.
- Items already listed in `REMAINING_WORK.md` §3 (Narrator, 200 % scaling, low-memory import).

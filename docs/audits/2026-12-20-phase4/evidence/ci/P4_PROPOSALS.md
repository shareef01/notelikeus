# Phase 4 CI / supply-chain — owner-gated proposals (not implemented)

These items are deliberately **not** implemented in the `ci-p4` change set. Each needs an owner
decision/authorization or a hosted setting/run. No secret, environment, branch/tag protection,
attestation setting, SBOM plugin, new dependency, Gradle verification-metadata regeneration or
historical evidence was changed.

| ID | Item | Owner decision / authorization needed |
|---|---|---|
| P4-CI-01 | Android CycloneDX SBOM (ARCH-05, OC-6 option A) | Approve new Gradle plugin + verification-metadata regeneration + release-asset policy |
| P4-CI-02 | Production approval environments + `v*` tag ruleset (OC-1) | Approve workflow `environment: production` on publishing jobs + GitHub settings |
| P4-CI-03 | Branch protection / required checks verification | Hosted settings access (read/verify only; no change proposed here) |
| P4-CI-04 | Hosted attestation prerequisites and first verification (OC-2) | Owner-hosted test tag/dispatch + `gh attestation verify` |
| P4-CI-05 | Historical Phase 2 local-secret evidence (CI-P3-10) | Keep immutable (recommended) or authorize targeted sanitization/rotation |
| P4-CI-06 | ARCH-05 Material3/adaptive bump (OC-7) | Network + checksum regeneration PR; unchanged in Phase 4 |
| P4-CI-07 | Docs drift (OC-5) | Approve doc patch (exact text below); Phase 4 evidence/lead docs scope |
| P4-CI-08 | Optional hardening: `NLK_REQUIRE_LIVE` inside app tests; gate release on live lanes | Approve Rust test edit (Agent 4 scope) and/or release-gate trade-off |
| P4-CI-09 | Wrangler upgrade / Dependabot coordination | Approve upgrade procedure and Dependabot handling |

---

## P4-CI-01 — Android CycloneDX SBOM (ARCH-05; was OC-6 option A)

**What is already done in Phase 4:** Android release assets now have `.sha256` sidecars and the
attestation covers `.apk`, `.aab` and `.sha256`; Rust attestation covers `.zip`, `.zip.sha256` and
`.zip.cdx.json`. Android still has **no SBOM**; `dependency-submission` remains repo-level only.

**Proposed (not applied):** add the CycloneDX Gradle plugin to the Android/desktop release graph,
generate `notelikeus-<version>.cdx.json` in the tag-only `release` job (or `build` + upload),
attach it with `dist/*`, and add `dist/*.cdx.json` to the attestation `subject-path`.

Prerequisites: owner approval for the plugin dependency and serialized SBOM output; network to
resolve the plugin and regenerate `gradle/verification-metadata.xml` (Linux + Windows, CI-only
artifacts); a hosted test tag to verify attachment/attestation; a decision whether the SBOM is
required or advisory for publishing. Do it in a separate PR, not mixed with this CI change.
Alternative options (B offline repo-level generator, C dependency-submission only, D external
scanner) are documented in Phase 3 `CI_SUPPLY_CHAIN_REVIEW.md` §10. No SBOM was generated here and
no `gradle/verification-metadata.xml` change was made.

## P4-CI-02 — Production approval environments + `v*` tag ruleset (OC-1)

Current state: tag pushes publish Android without a `production` environment approval; the Rust
`release` job is a main-only dispatch and also has no environment. Worker/Pages/Supabase deploys
already name `environment: production`. Proposed owner changes (workflow diff for owner review):

```diff
# .github/workflows/android.yml  (release job)
   release:
     name: ...
     if: startsWith(github.ref, 'refs/tags/v')
+    environment: production
     needs: [build, instrumented]
```

```diff
# .github/workflows/desktop-rust.yml  (release job)
   release:
     name: Rust package for a release
+    environment: production
     needs: [changes, test, audit]
```

Decision needed: Android signing runs in the tag-gated `build` job, not `release`. Either accept
approval at publish time (`environment` on `release` only) or split tag-only signing/build into an
environment-gated job so approval precedes signing. Also configure required reviewers on the
`production` environment and a tag ruleset restricting create/update/delete of `v*` to the owner.
Risk: misconfigured environment blocks releases; settings are live GitHub changes. Verify on one
test tag/dispatch. No live setting was read or changed here.

## P4-CI-03 — Branch protection / required checks

No settings were read or changed. The new invariant tests run inside `Web build` (the existing
`Test CI workflow invariants` step in `web.yml`), which is a required check, so the new Wrangler /
Rust gate / toolchain / checksum assertions block PRs. A hosted check should verify the twelve
required-check names still match branch protection after these workflow edits (names were not
changed). The CI-P3-01 CodeQL gate fix remains in place.

## P4-CI-04 — Hosted attestation prerequisites and first verification (OC-2)

Before the first release using these workflows, the owner should confirm:
- GitHub artifact attestations are available for the repository/plan (the steps fail closed if not).
- `vars.ANDROID_SIGNING_CERT_SHA256` and the signing/backend secrets exist; the `production`
  environment exists/approves as intended.
- Run a **non-publishing** verification or a hosted test tag/dispatch, then verify with:
  - `gh attestation verify <file>.apk --repo shareef01/notelikeus` and same for `.aab`,
    `<file>.apk.sha256`, `<file>.aab.sha256`;
  - `gh attestation verify NotelikeusRust-<v>-x86_64-pc-windows-msvc.zip --repo shareef01/notelikeus`
    and same for `.zip.sha256`, `.zip.cdx.json`;
  - `sha256sum -c <file>.sha256` from the download directory.
Attestation availability and the new multi-subject patterns were **not** exercised live; the first
hosted tag/dispatch is the live check. No attestation settings or hosted artifact were touched.

## P4-CI-05 — Historical Phase 2 local-secret evidence (CI-P3-10)

Three Phase 2 QA logs contain the local disposable Supabase CLI stack's generated `sb_secret_…`
key (not a production/owner credential; stack disposed):
`docs/audits/.../evidence/qa/` / `evidence/qa` Phase 2 logs at `qa2-supabase-start*.log:33/223`.
Phase 2 evidence was kept immutable per policy. Proposed options for owner decision:
1. **Leave immutable** and record accepted residual risk (recommended unless evidence is to be
   published more widely; local-only disposable key).
2. Authorize a separate, clearly labelled security commit that redacts those three lines/all
   matching `sb_secret_…` values in Phase 2 logs and updates the evidence manifest/checksums; this
   breaks strict historical immutability of the Phase 2 archive and must be recorded in the ledger.
No rotation is needed for production (no production key involved); if policy requires, rotate the
local stack default on next `supabase start`/reset. No evidence was edited here.

## P4-CI-06 — ARCH-05 Material3/adaptive bump (OC-7)

Unchanged from Phase 3: `compose-multiplatform = 1.13.0`, `composeMaterial3 = 1.12.0-alpha03`,
`composeAdaptive = 1.3.0`, verification metadata not regenerated, `material3:*` Dependabot ignore
retained. The exact bump/checksum/verification/rollback steps remain in Phase 3
`CI_SUPPLY_CHAIN_REVIEW.md` §9.2; requires owner approval, network, Android SDK, and a separate
PR. No Gradle file was changed in Phase 4 by this workstream.

## P4-CI-07 — Documentation drift (OC-5; exact proposed patch, not applied)

`docs/SECURITY_AUTOMATION.md` (add to the in-repo controls; suggested text):

```md
| `.github/workflows/desktop-rust.yml` | Rust fmt/clippy/test, `cargo audit`, local Supabase/native live suites (including `notelikeus-app` app live tests), pinned `rust-toolchain.toml` (1.100.0), tag-gated release gated on `test`/`audit` |
| Wrangler | pinned exactly to `4.173.1` in root `package.json`/`package-lock.json`; `wrangler-action` steps pass `wranglerVersion: "4.173.1"`; CLI calls use `npx --no-install wrangler` |
| Release provenance | Android `release` attests `.apk`, `.aab` and `.sha256`; Rust `release` attests `.zip`, `.zip.sha256` and `.zip.cdx.json`; Android has no CycloneDX SBOM yet |
```

`docs/DEPLOYMENT_RUNBOOK.md`:
- §2 line ~55: remove “Nothing enforces it for Android and Windows” (contradicts the four jobs
  listed at lines 81–84).
- §3 secrets table: `desktop.yml` now reads no secrets; `desktop-rust.yml` also reads optional
  `WINDOWS_SIGNING_PFX_BASE64` / `WINDOWS_SIGNING_PFX_PASSWORD` and `vars.REQUIRE_WINDOWS_SIGNING`;
  `android.yml` release assets now include `.sha256` sidecars; Rust attestation now covers
  `.sha256` and `.cdx.json`; Rust release is gated on `test`/`audit` and uses the tag's pinned
  toolchain; `native-live` runs the app live tests.
- §8.1: Rust release now attests zip + `.sha256` + `.cdx.json`; the parenthetical “SBOM is not yet
  in the provenance attestation subjects” becomes obsolete.
- `README.md` CI row: mention `test:ci-workflow-invariants` is run by the Web build step and that
  `npm run test:audit-ui` is not run in CI (already partly stated).
- `cloudflare/wrangler.pages.toml.example` lines 4/6: update example comments to
  `npx --no-install wrangler` after `npm ci` (docs/example only; not executed).
- Record the Wrangler 4.173.1 pin, Rust 1.100.0 pin and release-gate change in `DECISIONS.md` /
  the Phase 4 ledger as appropriate. Phase 4 evidence/lead docs own these edits.

## P4-CI-08 — Optional hardening

1. **Make the `notelikeus-app` live tests honour `NLK_REQUIRE_LIVE` directly** (Rust source, Agent 4
   scope; not edited by this workstream). In `desktop-rust/crates/notelikeus-app/src/service.rs`,
   the two live tests at :2221 and :2283 currently do:
   ```rust
   let Some(config) = live_config() else {
       eprintln!("skipped: set NLK_TEST_SUPABASE_URL and NLK_TEST_SUPABASE_KEY");
       return;
   };
   ```
   Mirror `nlk-native/tests/live.rs` / `notelikeus-core/tests/live_supabase.rs`: add
   `live_required()` (`NLK_REQUIRE_LIVE == "1"`) and `assert!(!live_required(), "…")` instead of
   silently returning when a required variable is missing (including
   `NLK_TEST_ATTACHMENTS_URL` for the images test). The CI step's fail-on-skip guard in
   `native-live` already prevents a silent green today; this change would also protect manual runs.
2. **Gate the Rust release on `live`/`native-live`** (owner decision): add those job IDs to
   `release.needs` and its `if` in `desktop-rust.yml` (and the invariant test). Not done because
   they are local-stack integration lanes and Phase 3 OC-4 recommended not gating a Windows release
   on them. Current gate: `needs: [changes, test, audit]` with explicit success checks.
3. **Root `npm ci` in the Pages `deploy-preview` job** so `wrangler-action` reuses the pinned
   install instead of installing `wrangler@4.173.1` at run time (functional today; exact version
   either way). Requires adding root `package-lock.json` to that job's `setup-node` cache path.

## P4-CI-09 — Wrangler upgrade / Dependabot process

Root `package.json`/lock now carry `wrangler` `4.173.1` and four `wrangler-action` steps carry
`wranglerVersion: "4.173.1"`. Dependabot's grouped monthly root `npm` PR may bump the manifest/lock;
the invariant test will fail until the four workflow values are updated in the same PR — this is
intentional drift protection. Proposed process for a bump: (1) update `package.json` exactly and
regenerate the lock with network; (2) update the four `wranglerVersion` inputs to the same version;
(3) run the temp-copy verification used in `CI_P4_RESULT.md` §2.3 (Worker lint/typecheck/tests,
`wrangler deploy --dry-run`, local `wrangler dev` 405, `r2 object` round trip); (4) run
`node --test scripts/ops/ci-workflow-invariants.test.mjs`; (5) a staging deploy if credentials are
available. Optionally add a Dependabot note/ignore for `wrangler` to force manual coordination, or
extend the bump PR checklist. `latest` at Phase 4 verification was 4.176.0 (not pinned/tested).

# Phase 3 CI and supply-chain review (Workstream E)

**Branch:** `audit/2026-12-20-phase3`
**Baseline:** Phase 2 final documentation HEAD `bcc491e2` (code HEAD `216edfe6`)
**Worktree tested:** `426f4e73` plus the Phase 3 `ci-p3` changes listed in
[§12](#12-narrow-changes-made-and-verification); the lead committed those CI fixes as `a40cb509`
(`ci: close CodeQL required-check bypass and align Worker Node types`) while this report/evidence
were being finalised. HEAD moved during the run as other workstreams integrated (`84477c5c`,
`426f4e73`, `a40cb509`); this file records the state tested, not a commit SHA for the final
integrated candidate.
**Evidence:** [`evidence/ci/`](evidence/ci/) (index in [`evidence/ci/README.md`](evidence/ci/README.md)).

No tag push, workflow dispatch, release, attestation, deploy, hosted migration, GitHub setting
change, hosted access or production credential use was performed. No live workflow was triggered.
The owner's local Supabase DB was not accessed. All checks are local source/static/guard runs;
public Maven Central metadata and the pinned `wrangler-action` source at its commit were read to
verify artifact/tool availability, but no GitHub/Supabase/Cloudflare account or repository
settings were accessed.

## 1. Verdict summary

| Area | Verdict | Notes |
|---|---|---|
| Android tag ↔ `versionName` guard | **Verified green (local)** | Positive/negative unit + CLI tests; guard runs in `build` before signing and again in the tag-only `release` job. `versionCode` remains a manual bump (runbook step). |
| Release trigger / permissions / signing boundary | **Verified, one owner decision open** | `build` and `release` are tag-only for signing, backend config, release uploads and provenance; PRs/main keep top-level `contents: read` and no secrets. Tag-push publishes without a `production` environment approval — owner decision OC-1. |
| Provenance attestation (Android/Rust) | **Correctly wired; live prerequisites unverified** | `actions/attest-build-provenance` pinned `4d10147…` (v4.2.2), `id-token: write` + `attestations: write` only on publishing jobs; step fails closed. Repository attestation availability and a real attestation were not exercised (no hosted run). |
| Artifact origin / substitution | **Verified by construction** | `release` downloads `release-apk`/`release-aab` by run ID from its own run; only the tag-gated `build` job uploads them; release re-runs the tag guard and migration guard; attestation binds the downloaded subjects to the workflow run/commit. |
| Rust release gate | **Gap found (CI-P3-04)** | The `release` job is dispatch-from-main, tag-pinned, version-checked, migration-gated, smoke-installed and attested, **but it does not wait for the Rust `test`/`audit` jobs, and those jobs check out `main`, not the released tag**. The release job can publish from a tag while the dispatch's Rust tests are red. Not changed. |
| Web release gate | **Verified** | Web CI has no path filter; Pages production deploy runs from `workflow_run` only for a successful `push` on `main`, with tip check, migration guard, rebuild with real secrets, `--deployable` artifact check and `environment: production`. |
| PR path filters / shared inputs | **Verified + regression test added** | 24 new invariant tests execute the workflows' own filter and gate scripts; see §7. No path-filter gap found for the shared scripts, lockfiles and fixtures listed in ARCH-07. |
| Required-check semantics | **One gap found and fixed (CI-P3-01)** | `Analyze (java-kotlin)` was skipped (and therefore satisfied) when `changes` failed. Fixed in `codeql.yml`; new test covers it. Other 11 required checks' gates verified fail-closed. |
| Secret scoping / PR safety | **Verified** | No secret is reachable by a pull-request-triggered step without a dispatch/tag/main/`workflow_run` gate; enforced by the new test. Job-level secrets in dispatch-only `supabase-auth.yml` are a low-risk tightening opportunity (CI-P3-09). |
| Action pinning | **Verified** | All 14 unique third-party action uses are full 40-hex commit SHAs; no `pull_request_target`; no `write-all`. |
| Tool pinning beyond actions | **Gap found (CI-P3-03)** | Wrangler is not in any manifest/lockfile and is fetched/selected at run time for production deploys. Rust toolchain is floating `stable`. Supabase CLI, cargo-audit, Playwright, Gradle wrapper are pinned. |
| Dependency / lockfile integrity | **Strong; one drift fixed (CI-P3-02)** | Gradle verification metadata (1908 components / 3377 artifacts, `verify-metadata=true`), wrapper SHA-256, `npm ci` from lockfiles, `Cargo.lock` + `--locked`. Worker lock still resolved `@types/node` 26.6.12 on Node 24 → fixed to 24.19.5 with a clean 2-file diff. |
| Secret scanning / evidence hygiene | **Available controls documented; local scan done** | GitHub secret scanning/push protection documented (live state unverified). Gitleaks/secretlint not installed. Local regex scan: no production/owner credentials, tokens or private keys; three Phase 2 QA logs contain a disposed local stack `sb_secret_…` key (CI-P3-10). Phase 3 `evidence/ci` is clean. |
| ARCH-05 Material3/adaptive pairing | **Not actionable offline; exact proposal documented** | No 1.13.0 / 1.4.0-alpha01 artifacts in the Gradle cache or checksums in verification metadata; Maven Central serves them (network required). No bump made. Proposal OC-7 / §9. |
| SBOM | **Android release SBOM absent; Rust SBOM present** | Rust `.zip.cdx.json` is generated/attached but not in the attestation subject; Android has no release SBOM. Options + recommendation OC-6 / §10. |
| ARCH-04/09/11 | **Deferred; metrics refreshed** | God classes (largest is now `service.rs` 3533 lines), duplicated sync managers, duplicated Phase 2 evidence and fonts measured; no broad refactor or evidence deletion. §11. |

**No release-blocking CI/supply-chain regression was found in the guarded paths.** The material
open items are owner/process items (approval gate, tag protection, Wrangler pinning, Rust release
gating, Android SBOM, Material3 bump) plus the Phase 2 evidence sanitization observation.

## 2. ARCH-03 Android tag guard, release trigger and signing boundary

### 2.1 Tag ↔ versionName guard

- `scripts/ops/require-release-version.mjs` reads `notelikeus.versionName` from `gradle.properties`
  and compares it with `v` + tag; tags must match `^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$`.
- Positive/negative evidence:
  - `node --test scripts/ops/require-release-version.test.mjs` → **8/8 pass** (matching, prerelease,
    mismatch naming both values, malformed/empty/whitespace tags, tolerant property read, missing /
    empty / duplicate property, CLI by arg and env, cwd-independent default path).
  - Manual CLI against the repository: `v2.10.1` exits 0; `v2.10.2`, `v2.10` and `v2.10.1-rc.1`
    exit 1 with `::error::` messages (`evidence/ci/release-tag-guard-cli.log`).
- Workflow enforcement: `android.yml` runs the guard in `build` **before** JDK setup/signing (so an
  unsigned or mislabelled tag never reaches signing) and again in `release` before publishing. Both
  steps are tag-gated (`startsWith(github.ref, 'refs/tags/v')` in `build`; `release` is tag-only).
- Limits: the guard checks `versionName` only; `versionCode` (currently 25 in
  `androidApp/build.gradle.kts`) remains a manual release-PR bump. A versionCode regression is not
  detectable from the tag alone without prior-release state; runbook §7 lists both.

### 2.2 Trigger, permissions and signing boundary (verified)

- `on.push.tags: ['v*']` plus `pull_request`; `changes` runs on every event and sets `run=true` for
  non-PR events. `release` needs `[build, instrumented]`.
- Top-level `permissions: contents: read`. Within `android.yml`, only two jobs widen permissions:
  - `release` (tag-only): `contents: write`, `actions: read`, `id-token: write`, `attestations: write`.
  - `dependency-submission`: `contents: write` (see CI-P3-08).
- Signing material (`ANDROID_SIGNING_KEYSTORE_BASE64`, store/key password, alias) is read only in a
  tag-gated step of `build`; the keystore is written under `$RUNNER_TEMP` with `umask 077`, removed
  by `if: always() && startsWith(github.ref, 'refs/tags/v')`, and values are never echoed.
- Backend configuration secrets are read only in the tag-gated `Build release APK and AAB with the
  hosted backend` step. `release` reads only Supabase migration-check secrets in its tag-only job.
- `Verify release signatures` requires `apksigner` to verify the APK, compares its certificate
  SHA-256 with the public repository variable `vars.ANDROID_SIGNING_CERT_SHA256`, refuses a missing
  variable, and requires the AAB to carry signing metadata. Missing signing secrets fail the tag run
  instead of publishing unsigned artifacts.
- PRs and `main` builds never reach the signing/backend/release steps; the minified
  `assembleRelease` check runs unsigned on PRs as intended.

### 2.3 Provenance and artifact origin (verified; prerequisites open)

- `actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8` (comment `v4.2.2`) is
  pinned and runs only in the tag-only `release` job after downloading `release-apk`/`release-aab
  from `$GITHUB_RUN_ID` with the run's token. `subject-path` covers `dist/*.apk` and `dist/*.aab`;
  the attestation step precedes `gh release create`, so an attestation failure blocks publishing.
- Artifact substitution is bounded by construction: only the tag-gated `build` job uploads those
  artifact names; `release` downloads them from its own run and has only `actions: read`; release
  re-runs the tag guard and migration guard. There is no cross-run download and no path where a PR
  can supply the artifacts.
- **Prerequisites not verified live (no hosted access):** repository/plan support for GitHub
  artifact attestations, the existence/approval of the `production` environment, and the signing
  secrets/variable. The workflow fails closed if attestation is unavailable, but several release
  preconditions remain owner/hosted checks.
- Defense-in-depth observations (not fixed):
  - The release job does not independently re-verify the APK certificate/AAB fingerprint; it trusts
    the same-run artifact. Acceptable for same-run integrity; an optional `apksigner verify` or
    digest comparison in `release` would harden re-runs.
  - The AAB check verifies signing metadata presence, not that the AAB certificate equals
    `vars.ANDROID_SIGNING_CERT_SHA256` (CI-P3-13).
  - Android release assets have no `.sha256` files (Rust has one); consumers must compute digests or
    verify the attestation.

### 2.4 Release approval (owner decision OC-1)

Tag pushes publish without an approval gate. The runbook and workflow comments already document
this; the `production` environment (used by Supabase/Worker/Pages/Auth) is not named by the Android
`release` job. Recommendation and exact authorization are in §13; no live setting was read or
changed.

## 3. Rust and Web release gates

### 3.1 Rust desktop (`desktop-rust.yml`)

Verified controls:

- `release` is **only** a `workflow_dispatch` from `refs/heads/main` with a non-empty `release_tag`;
  the input is validated (`^vX.Y.Z(-prerelease)?$`) and passed to steps through environment
  variables, never pasted into a PowerShell command line.
- It checks out `refs/tags/<tag>` and proves `HEAD == tag^{commit}`; it refuses a package whose
  `desktop-rust/Cargo.toml` version differs from the release; it runs the hosted-migration gate
  before building; it requires the hosted backend configuration; it packages, installs and
  launches the installed app; then it attests the zip and attaches zip + `.sha256` + `.cdx.json`
  to an **existing** release. An existing asset name is a hard stop unless
  `replace_existing_asset=true`.
- Permissions are scoped to the publishing job (`contents: write`, `id-token: write`,
  `attestations: write`); top-level is `contents: read`.
- Secret handling: release backend/signing secrets are read in the release job only; local-stack
  keys in `live`/`native-live` are masked with `::add-mask::` and are loopback values.

**Finding CI-P3-04 (open, not changed):** the `release` job has no `needs:` and runs in parallel
with `changes`, `test`, `audit`, `live` and `native-live`. A dispatch with `release_tag` set can
build, attest and attach a Windows package even if the Rust `test` job (fmt/clippy/test, version
check) or `audit` job fails in the same run. In addition, `test` checks out the default ref (`main`),
not the requested tag, so even a green `test` job does not establish that the tag commit passes.
The release job's own checks (tag commit, Cargo version, migration gate, build, install/launch) are
good but do not replace fmt/clippy/test/audit at the tag. Recommendation in §13 (OC-4).

Secondary observations:

- The Rust toolchain is installed as `stable` in all four Rust jobs; no `rust-toolchain.toml` or
  explicit version pins the compiler used for the release. `Cargo.lock` and `--locked` pin
  dependencies, not rustc. Recommendation: pin the toolchain in `desktop-rust/rust-toolchain.toml`
  (or a workflow env var) and note that bumping it is a reviewed change.
- `NLK_REQUIRE_SIGNING` is driven by `vars.REQUIRE_WINDOWS_SIGNING`; signing is optional otherwise,
  and the runbook still says "The package is not code-signed." Set `REQUIRE_WINDOWS_SIGNING=true`
  before a release intended to be signed, or explicitly accept unsigned packages; the workflow
  already verifies timestamped Authenticode when a PFX is supplied.
- The attestation subject is only the zip; `.zip.cdx.json` and `.zip.sha256` attached beside it are
  not attested (§10).
- PowerShell `-notmatch '^v…$'` treats `$` as matching before a trailing newline; the validated
  input is then used in YAML `ref:`/commands. `workflow_dispatch` inputs are maintainer-controlled,
  but `\z` (or a trimmed-length check) is tighter; low risk.

### 3.2 Web (`web.yml`, `cloudflare-pages.yml`)

- `web.yml` runs on every push/PR/dispatch with no path filter and is the `Web build` + `Web e2e`
  required checks. The `e2e` gate has `if: always()` and fails unless the matrix result is
  `success`; `e2e_projects` has no dependency on a filter.
- `cloudflare-pages.yml` production `deploy` runs only from `workflow_run` when Web CI concluded
  `success`, the triggering event was `push`, and `head_branch == main`; it checks out the passed
  `head_sha`, skips if `main` has moved on, requires secrets, runs the migrations-applied gate,
  rebuilds the bundle with real secrets, runs `verifyPagesArtifacts.mjs --deployable`, and names
  `environment: production`. The PR/push `verify` job builds only with placeholders and never
  deploys those artifacts. `deploy-preview` is `workflow_dispatch` on `main` only.
- Observations (not changed):
  - The Pages production bundle is rebuilt in `deploy` and is not attested and has no SBOM; only
    source-commit gating and the `verifyPagesArtifacts`/header checks guard it. If release-grade
    web provenance is wanted, attest the built `dist` hash or record a deploy manifest (owner
    decision, not part of current ARCH-03 scope).
  - `cloudflare-pages.yml` concurrency is per `github.ref` + `event_name` with
    `cancel-in-progress: true`; two `workflow_run` deploys for main cancel the older one. That is
    consistent with "approve the newest" (older commits should not replace newer ones), but a
    deploy running `wrangler pages deploy` can be cancelled mid-upload (Cloudflare Pages deployments
    are atomic, so low risk). `attachments-worker.yml` and `supabase.yml` deliberately disable
    cancel for dispatches; review whether Pages production should do the same (CI-P3-14).
  - `cloudflare-pages.yml` push/PR `verify` is not a required check and does not include root
    `package*.json`/`scripts/ops`; its own work only needs `web/**` and `cloudflare/**`. The deploy
    path that uses root scripts is triggered by Web CI (no filter), so no path-filter gap exists.

## 4. Least privilege, secret scoping and dispatch/PR safety

The new invariant test enforces: no `pull_request_target`; all actions pinned; top-level
`contents: read`; no `write-all`; any job/step that reads `secrets.*` on a PR-triggered workflow
must be gated to `workflow_dispatch`, a `v*` tag, `workflow_run`, or `refs/heads/main`; and only
known publishing jobs may receive `contents: write` / attestation permissions. All checks pass.

| Workflow | Secret-bearing path | Gate observed |
|---|---|---|
| `android.yml` | signing + backend build in `build`; migration check in `release` | Steps gated `startsWith(github.ref, 'refs/tags/v')`; `release` job tag-only |
| `desktop-rust.yml` | `release` job only (backend, signing, migration) | `workflow_dispatch` + `refs/heads/main` + non-empty `release_tag` |
| `attachments-worker.yml` | `deploy` job only | `workflow_dispatch` + `refs/heads/main` + `environment: production`; PR `verify` has no secrets |
| `cloudflare-pages.yml` | `deploy-preview` and `deploy` | `workflow_dispatch` + main; `workflow_run` push-main-success + `environment: production`; PR `verify` has no secrets |
| `supabase.yml` | `preflight` steps; `deploy` job | Secret steps gated `github.event_name == 'workflow_dispatch'`; `deploy` dispatch + main + `environment: production`/`staging` |
| `supabase-auth.yml` | `apply` job env (all secrets) | `workflow_dispatch` only, `refs/heads/main`, `environment: production` (no untrusted code runs) — CI-P3-09 low |
| Other workflows (`web`, `desktop`, `codeql`, `dependency-review`, `account-deletion-e2e`) | none | No repository secrets |

Dispatch safety verified: every operator input that reaches a shell is passed through `env` and
quoted/validated (`confirm_project_ref`, `confirm_worker_name`, `release_tag`,
`allow_pending_migrations`, rate-limit integers, `allowed_origins`; `wrangler.toml` is generated by
a Node script with `JSON.stringify`). `setup-staging.sh` refuses the production project/Worker/
bucket (tested by `setup-staging.test.sh`), and the staging `supabase.yml` dispatch refuses a
staging project ref equal to production.

Low-risk observations:

- **CI-P3-09:** `supabase-auth.yml` puts all secrets in job-level `env`; the job only runs from a
  main dispatch under `environment: production` and runs no repository code, so exposure is
  limited to pinned actions and the shell steps. Moving secrets to step scope (as `supabase.yml`
  does) would match the tighter pattern.
- `scripts/ops/deploy-staging-pages.mjs` (manual, not in CI) validates the publishable client key
  but not that `VITE_SUPABASE_URL` is non-production; ENV-1 already notes `web/.env.staging` still
  points at production. `setup-staging.sh` and staging `supabase.yml` do refuse production.
- `CODEOWNERS` is `* @shareef01`; branch protection/required-check live configuration cannot be
  verified without hosted access. The repo documents twelve required checks; the required-check
  names in workflows were re-verified and are covered by the new test.

## 5. Action pinning and tool pinning

- **Actions:** 14 unique `uses:` targets, all full 40-hex SHAs (checkout v7.0.1, setup-node v7.2.0,
  setup-java v6.3.0, cache v6.1.0, upload-artifact v7.0.2, attest-build-provenance v4.2.2,
  codeql-action v4.39.5, dependency-review v5.0.1, wrangler-action v4.1.3,
  android-emulator-runner v2.38.0, gradle setup-gradle/dependency-submission v6.4.1). No unpinned
  action refs; no `pull_request_target`. Dependabot's `github-actions` ecosystem is configured.
- **Gradle:** wrapper 9.9.3 with `distributionSha256Sum` and `validateDistributionUrl=true`;
  dependency verification metadata with `verify-metadata=true`, `verify-signatures=false` (Gradle's
  strict default when metadata exists). `gradle.properties` does not set a lenient verification
  mode. Verification metadata has **1908 components / 3377 artifacts**.
- **Node:** `.nvmrc` 24; every `actions/setup-node` uses `node-version: 24`. Web and worker locks now
  resolve `@types/node` 24.19.5; root lock has no `@types/node`.
- **Supabase CLI:** root `devDependencies: { "supabase": "^3.5.0" }`, lock resolves 3.5.0; every CI
  job runs root `npm ci` before `npx supabase`.
- **Playwright:** web lock pins `@playwright/test` 1.65.2; browser binaries are installed at run
  time by version-pinned Playwright (`playwright install`), which is the normal model.
- **cargo-audit:** installed as `cargo install cargo-audit --locked --version 0.23.0`; pinned.
- **Finding CI-P3-03: Wrangler is not pinned anywhere.** No `package.json`/lock contains `wrangler`.
  `account-deletion-e2e.yml` and `desktop-rust.yml` (`native-live`) run `nohup npx wrangler dev`;
  `scripts/ops/setup-staging.sh` and `web/package.json` use `npx wrangler`; all four
  `cloudflare/wrangler-action` uses (Worker deploy ×2, Pages staging ×1, Pages production ×1) omit
  `wranglerVersion`. The action's own README at the pinned SHA says it defaults to Wrangler v4 and,
  if Wrangler is not installed, installs a default version. Those commands run with production
  Cloudflare tokens and (for the Worker) `SUPABASE_SERVICE_ROLE_KEY`; a floating deploy tool is not
  covered by Dependabot or a lockfile. Proposal in §13 (OC-3). Not changed.
- **Finding (part of CI-P3-04): Rust toolchain floating `stable`.** No `rust-toolchain.toml`; four
  jobs run `rustup toolchain install stable`. Windows release reproducibility depends on whatever
  stable is at dispatch time.

## 6. Dependency and lockfile integrity

- `gradle/verification-metadata.xml` hashes 1908 components / 3377 artifacts; `verify-metadata=true`
  covers POM/module metadata as well as artifacts; `verify-signatures=false` is documented in
  `docs/SECURITY_AUTOMATION.md` (many Android artifacts are not signed in a way Gradle's keyring
  expects).
- `gradle/wrapper/gradle-wrapper.properties` pins the wrapper zip SHA-256.
- npm: `npm ci` from lockfiles in root, `web/`, `workers/attachments/`; no lock drift found. The
  worker's `node_modules` in this working copy is stale (vitest 5.1.0 vs lock 5.1.2); CI installs
  from the lock. Verification was done in a fresh temp copy (`evidence/ci/worker-types-node24.txt`).
- Cargo: `Cargo.lock` committed; CI jobs use `--locked`; `cargo audit` runs on Rust changes.
- Dependabot covers npm root/web/worker, cargo `desktop-rust`, gradle root and github-actions. AGP
  and `org.jetbrains.compose.material3:*` are intentionally ignored with reasons; no Docker/Python/
  Go manifests exist.
- **CI-P3-02 (fixed):** `workers/attachments/package-lock.json` resolved `@types/node` 26.6.12
  (transitively via `@types/ws` / vitest optional peer) while CI runs Node 24 and web is on 24.19.5.
  Fixed by declaring `"@types/node": "^24.19.5"` in `workers/attachments/package.json` and
  regenerating the lock offline; diff is 2 files, +9/−7, `@types/node` 24.19.5 + `undici-types`
  7.24.6. Fresh temp `npm ci --offline`, `tsc --noEmit`, `oxlint` (0 warnings/errors) and Vitest
  (8 files, 210 tests) all pass. No unrelated churn; `--package-lock-only --offline` is idempotent.
- **ARCH-10 status:** Node 24 / `@types/node` 24 alignment is now true for both Node packages;
  `.nvmrc` and all workflows use Node 24. `@types/node` 26 remains only in the stale untracked
  `workers/attachments/node_modules` until the next `npm ci`; it is not locked.

## 7. Path filters, required checks and the new invariant test

### 7.1 New test (`scripts/ops/ci-workflow-invariants.test.mjs`, 24 tests)

Added and wired into `web.yml` (`Web build` required check) plus root npm script
`test:ci-workflow-invariants`. It executes the workflows' own `changes` scripts with a fake `git`
and the gate scripts with GitHub Actions' default `bash -eo pipefail` flags. Coverage:

- All actions full-SHA pinned; no `pull_request_target`; every workflow has top-level read
  permissions and no `write-all`.
- Android/Desktop/CodeQL PR filters: docs, markdown, web, worker, Supabase, screenshots and other
  workflows skip; shared `scripts/ops/**`, `gradle.properties`, `gradle/libs.versions.toml`,
  `package-lock.json`, `contracts/**`, `settings.gradle.kts`, Kotlin sources, `.github/dependabot.yml`
  and the workflow's own file run. Own workflow change overrides the exclusion.
- Supabase filter covers migrations, all `scripts/ops/**`, root manifests/lock and its own workflow.
- Worker filter covers `workers/**`, the deploy-config test, every script the deploy runs, root
  manifests/lock and its own workflow; unrelated scripts/web/Supabase/docs skip.
- Account-deletion e2e filter covers its script, Supabase, the Worker, the start helper, root
  manifests/lock and its workflow.
- Rust filter separates `rust` (desktop-rust/contracts/Supabase/scripts/ops/manifests/gradle/
  SECURITY/workflow) from `native` (adds Worker + web fixture inputs); push with no usable base
  fails open and runs both; non-PR events always run.
- Required-check gates for Android, Desktop, Supabase, Worker, Account deletion and Web e2e:
  `if: always()`, fail on failed/cancelled work, pass only on success or correct `run=false` skip;
  failed/cancelled `changes` and missing `run` output fail closed.
- Required names for all twelve checks and their gate job names match the documented list.
- CodeQL `Analyze (java-kotlin)` cannot be skipped by a failed `changes` job (CI-P3-01).
- Android guard placement, tag-only signing/secrets/uploads, release `needs`, provenance
  permissions/action/subjects/downloads; Rust release gate/permissions/version/migration/attestation;
  only publishing jobs get write/attestation permissions and are gated; PR secret isolation.

The test was run against the worktree **24/24 pass**; the CodeQL assertion was red against
`bcc491e2` (`evidence/ci/codeql-required-check-red-green.txt`). The gate tests caught a harness
issue (GitHub's `-e` default) rather than a workflow defect; running with `bash -eo pipefail`
proved the gates fail closed as designed.

### 7.2 Path-filter review conclusions

No missing shared input was found for the filters listed in ARCH-07:

- Rust top-level and `changes` filters include `scripts/ops/**`, package locks, `gradle.properties`,
  `SECURITY.md`, Worker and the web fixture inputs (`web/src`, `e2e`, `scripts`, `public`, `patches`,
  config files, `.env.e2e`).
- Worker filter includes the deploy-config test, `retry-on-connect.sh`,
  `require-migrations-applied.sh` and root manifests/lock.
- Account-deletion e2e includes the start helper and root lock; its `retry-supabase-start.sh` does
  not call `retry-on-connect.sh`, so the narrower scripts list is correct.
- Supabase includes all of `scripts/ops/**`; Android/Desktop/CodeQL use the exclusion filter, so any
  new shared script/lock/contract triggers them.
- `desktop-rust.yml` top-level `paths` is a superset of both sets, so `changes` can only narrow
  after the workflow has started.
- `cloudflare-pages.yml` `verify` paths are sufficient for what `verify` runs; root-script changes
  reach production `deploy` through the unfiltered Web CI `workflow_run`.
- `scripts/ops/fixtures/backup.rehearsal.example.json` is not referenced by any workflow or script
  (the live rehearsal file is gitignored); `scripts/ops/attachment-commitment-migration.test.sh` is a
  historical one-off targeting `20260910000000` and is not wired into CI/package scripts. Neither is
  a path-filter gap; recorded as hygiene (CI-P3-12).

### 7.3 Required-check semantics

- Android (`Android build`, `instrumented (30)`, `instrumented (36)`), Desktop (`Desktop build`,
  `windows-crypto`, `package`), Supabase (`database-tests`), Worker (`Worker verify`), Account
  deletion (`Account deletion e2e`), Web (`Web build`, `Web e2e`), and CodeQL
  (`Analyze (java-kotlin)`) = the documented twelve required checks.
- **CI-P3-01 (fixed):** `codeql.yml`'s `analyze` job had `needs: changes` with the default
  `success()` condition, so a failed `changes` job skipped both matrix legs. Because a skipped job
  satisfies a required check (AUD-G04), `Analyze (java-kotlin)` would pass without analysis. Fixed:
  `if: ${{ !cancelled() }}` on the job and `SKIP` only when `needs.changes.result == 'success' &&
  needs.changes.outputs.run != 'true'`, so a failed filter runs the analysis; actionlint accepts the
  expressions; regression test added. The old comment claiming a failed `changes` leaves the check
  pending was corrected.
- **CI-P3-08 (open observation, not changed):**
  - `dependency-submission` runs on PRs with `contents: write`, because Gradle dependency
    submission needs that scope. For fork and Dependabot PRs the token is read-only, so the job may
    fail red on those PRs (and no snapshot is uploaded); for same-repo branches it has write scope
    while running repository Gradle code. Consider scoping submission to non-PR events or
    documenting the fork/Dependabot behaviour; needs a hosted run to confirm.
  - `dependency-review.yml` uses `retry-on-snapshot-warnings-timeout: 600`. PRs where
    `dependency-submission` is skipped (web/docs-only) may wait up to 10 minutes for a snapshot
    warning before finishing; unverified live. No security impact; possible CI latency.
- `Web build` has no gate (job itself is required); `Web e2e` gating verified.
- `CodeQL` `Analyze (javascript-typescript)` is not required and previously also skipped if
  `changes` failed; the fix runs it too.

## 8. Secret scanning and sensitive logs/binaries

- Available controls: GitHub secret scanning and push protection are documented as enabled in
  `docs/SECURITY_AUTOMATION.md` (live setting not readable here); Dependabot alerts/security updates
  and dependency graph are documented. `gitleaks` and `secretlint` are not installed on this host.
- Local targeted regex scan (`evidence/ci/secret-scan.txt`): 2240 files (2212 tracked + 28 untracked
  Phase 3/evidence/ops files at capture time) for private-key blocks, GitHub/AWS/Slack/Google/npm
  tokens, `sb_secret_` keys and JWT-like strings. Pre-existing untracked `.audit/` was outside the
  scan.
  - No private keys, GitHub/AWS/Slack/Google/npm tokens.
  - Four source/config hits are the public Supabase **local-development anon JWT** (`iss=supabase-demo`,
    `role=anon`, `exp=1983812996`): `web/src/lib/supabase/constants.ts`,
    `composeApp/.../SupabaseBackendSelection.kt`, `web/.env.e2e`, `web/.env.example`; a fifth is the
    same value inside a detekt baseline finding ID. Not secrets.
  - **CI-P3-10:** three Phase 2 QA logs (`qa2-supabase-start-emulator.log:33`,
    `qa2-supabase-start-final.log:33`, `qa2-supabase-start.log:223`) contain the local CLI stack's
    generated `sb_secret_…` key (41 chars) printed by `supabase start`, alongside the local
    publishable key. They are local disposable-stack values, not production/owner credentials, and
    the stack is disposed. Phase 2 historical evidence was left immutable (evidence policy); Phase 3
    evidence redacts/omits local keys and `evidence/ci` is clean. Consider whether future evidence
    sanitization should redact local stack secrets too; no production secret is involved.
- No external secrets were printed in this review; the workflow security inventory records secret
  names only. No binary or large artifact was added by this workstream (evidence files are text
  logs/JSON; test outputs are kept under `/tmp`). Other workstreams' uncommitted/untracked files
  were not modified; the repo-root `evidence/` directory created by another workstream was left
  untouched and flagged to the lead.
- `.gitignore` covers `.env`, `.env.staging`, `signing.properties`, `*.jks`, `*.keystore`, `*.pem`,
  `*.p12`, `*.pfx`, `local.properties`, `workers/attachments/wrangler.toml`; only placeholder
  `web/.env.e2e` and examples are tracked. `signing.properties.example` is a template.

## 9. ARCH-05: Material3 / adaptive evaluation and exact proposal

### 9.1 Evaluation (offline cache, verification metadata, Maven Central)

- Catalog today: `compose-multiplatform = 1.13.0`, `composeMaterial3 = 1.12.0-alpha03`,
  `composeAdaptive = 1.3.0`, lifecycle 2.11.0, navigation 2.10.0. Phase 2's resolved-graph evidence
  (CMP core 1.13.0, Material3 1.12.0-alpha03 lifted via window-size-class, adaptive 1.3.0, skiko
  0.156.1, `verifyComposeLine` pass) is consistent with the catalog comments.
- Offline Gradle cache contains only Material3 `1.9.0` / `1.12.0-alpha03` and adaptive `1.3.0`;
  `material3/1.13.0`, `material3-window-size-class/1.13.0` and
  `adaptive{,-layout,-navigation}/1.4.0-alpha01` are **absent** from `~/.gradle/caches` and
  `~/.m2`.
- `gradle/verification-metadata.xml` contains no `org.jetbrains.compose.material3` 1.13.0 and no
  `1.4.0-alpha01` entries. With `verify-metadata=true`, a bump without regenerated checksums fails
  dependency verification by design; with no network/cache, the build cannot resolve the new
  artifacts.
- Maven Central returns HTTP 200 for the target POM/module files (network is available), so this is
  a **network + checksum-regeneration change**, not an offline one. No bump was made.
- Target dependency differences (Maven Central POMs, hashes in
  `evidence/ci/arch05-material3-adaptive.txt`):
  - Material3 1.13.0 lifts its Compose dependencies from 1.12.0-beta01 to 1.13.0 (matching CMP
    1.13.0) and adds `org.jetbrains.compose.material3:material3-ripple:1.13.0`;
    `material-ripple` / `ui-backhandler` / `ui-text` / `ui-util` move to 1.13.0.
  - Adaptive 1.4.0-alpha01's POM dependency set is unchanged from 1.3.0 (still Compose 1.10.0 /
    window-core 1.5.0 floors); only its own modules move.
  - `material3-window-size-class` 1.13.0 adds an `androidx.lifecycle:lifecycle-runtime:2.10.0`
    dependency (the graph already resolves lifecycle 2.11.0 elsewhere; Gradle will choose).
- Risk: Material3 1.13.0 is a new minor line and adaptive 1.4.0-alpha01 is an alpha; both can
  change Compose UI behavior/ABI. `verifyComposeLine` deliberately does **not** compare Material3 or
  adaptive (they have separate trains), so it would not catch a wrong pairing. A device/emulator
  visual/behaviour pass would remain advisable even after green JVM tests.

### 9.2 Exact bump / checksum / verification / rollback proposal (not applied)

Prerequisites: owner approval (OC-7), network access to Maven Central/Google, a host with the
Android SDK + JDK 21/17, and enough disk for new Gradle artifacts. Do this in its own PR; do not mix
with other work.

1. Change only the catalog:
   - `composeMaterial3 = "1.13.0"`
   - `composeAdaptive = "1.4.0-alpha01"`
   - Keep `compose-multiplatform = "1.13.0"`; verify the resolved pairing before anything else.
2. Resolve the target graph normally (network required) and inspect before writing checksums:
   ```bash
   ./gradlew --no-configuration-cache :composeApp:dependencies --configuration desktopRuntimeClasspath
   ./gradlew --no-configuration-cache :composeApp:dependencies --configuration testDebugUnitTestRuntimeClasspath
   ./gradlew --no-configuration-cache :androidApp:dependencies --configuration releaseRuntimeClasspath
   ```
   Expect Material3 1.13.0 (and `material3-ripple` 1.13.0), adaptive 1.4.0-alpha01, Compose core
   1.13.0 only, one skiko version; check for new `ui-text-jvmstubs` on desktop (must be none). Note
   any other transitive version movement and account for it in the PR.
3. Regenerate checksums using the repository's documented tasks, on Linux (and, if available,
   Windows) so CI-only artifacts are included:
   ```bash
   ./gradlew --no-configuration-cache --write-verification-metadata sha256 \
     :composeApp:compileDebugKotlinAndroid :composeApp:compileKotlinDesktop \
     :composeApp:desktopTest :composeApp:testDebugUnitTest \
     :androidApp:assembleDebug :androidApp:assembleRelease help
   ```
   Then manually add any CI-only platform artifacts missing from a Windows run (`aapt2` Linux/OSX,
   `skiko-awt-runtime-linux-*`, `desktop-jvm-linux-*`) per `docs/SECURITY_AUTOMATION.md`; if a Linux
   host generates it, diff the file to ensure no unrelated removals and that old version pins needed
   for rollback stay sensible. Expect new components for `material3`/`material3-window-size-class`/
   `material3-ripple` and the adaptive modules (desktop/android), plus moved Compose 1.13.0
   metadata only if not already present.
4. Run the required verification:
   ```bash
   ./gradlew --offline :composeApp:desktopTest :composeApp:verifyComposeLine \
     :composeApp:testDebugUnitTest :androidApp:testDebugUnitTest \
     :androidApp:assembleDebug :androidApp:assembleRelease detekt
   ```
   `verifyComposeLine` runs with `desktopTest`; also resolve the Android graph after the change
   (step 2) and run the Android instrumented suite on the emulator before claiming parity. Material3
   API changes can require source edits; keep them in this PR.
5. Update `docs/DECISIONS.md` (ARCH-05 update), catalog comments, and
   `.github/dependabot.yml` (the `org.jetbrains.compose.material3:*` ignore becomes a decision: keep
   it with a "move together with compose-multiplatform" note or remove it once the pairing policy is
   verified). The Gradle cache key already hashes `libs.versions.toml`, so CI will create a fresh
   cache entry and fetch the new artifacts; commit verification metadata in the same PR.
6. Rollback: revert the bump commit (or restore the two catalog values and the previous
   `verification-metadata.xml`; both old versions remain in the cache/checksum set), then rerun the
   offline verification above. No data/schema change is involved; no release is affected until a
   tag is cut, and no package has been built in this evaluation. If a tag was cut with the bump,
   follow the Android rollback in the runbook (mark/delete release, ship a fixed version); do not
   revert `web` local DB version (unrelated).

If the owner prefers to stay on the current 1.12.x pair, no code change is needed; document that
the CMP 1.13.0 release-notes pair is intentionally not adopted and keep the arch-05 note/ignore.

## 10. SBOM options and proposal

Current state:

- **Rust Windows package:** already produces a CycloneDX 1.5 `sbom.cdx.json` from `cargo metadata`
  (external crates; Cargo.lock has 616 external / 4 workspace packages), ships it inside the zip and
  beside it as `NotelikeusRust-*.zip.cdx.json`, uploads/attaches it, but the provenance attestation
  covers only the zip. Low-risk follow-up: add the `.cdx.json` (and optionally `.sha256`) to
  `subject-path` so the SBOM is attested with the package.
- **Android release:** no SBOM; `android.yml` attests APK/AAB only. The `dependency-submission` job
  submits the resolved Gradle graph to the repository dependency graph (repo-level; not a release
  asset, no licenses/hashes for consumers).
- **Web:** no release SBOM; build uses the committed `web/package-lock.json`.
- Repository inventories for an offline generator: root lock 15 packages, web 594, worker 188,
  Cargo.lock 620, Gradle verification metadata 1908 components / 3377 artifacts (a superset of
  resolved build/test/plugin artifacts, not the release runtime graph).

Options:

| Option | What it gives | Prerequisites / cost | Assessment |
|---|---|---|---|
| **A. CycloneDX Gradle plugin in `composeApp`/`androidApp`** (recommended for Android release) | Authoritative CycloneDX for the Android/desktop release runtime graph; can run as a release job task, attach `.cdx.json`, and attest it | Add pinned plugin to `libs.versions.toml`; network once to fetch plugin + regenerate `verification-metadata.xml`; run on Linux/Windows and check tasks/config cache; owner approval for new dependency/release asset; decide whether SBOM is per-APK/AAB or app-wide | Best fit for ARCH-03 "release SBOM"; needs a focused dependency bump PR, cannot be done offline |
| **B. stdlib-only local generator over lockfiles + Cargo.lock + verification metadata** | Deterministic repo aggregate CycloneDX 1.5 JSON with package URLs + hashes (npm 797, Cargo 616, Gradle metadata); no new dependency/network; easy unit tests | ~150-line Node script + tests under `scripts/ops/`; run in CI/archive; does **not** represent the resolved Android release graph (verification metadata includes build tooling) | Useful as a repo/compliance artifact or starting point, **not** a substitute for a release SBOM; not implemented because it risks being mistaken for the authoritative Android SBOM |
| **C. GitHub dependency submission only** | Repo dependency graph / Dependabot visibility | Already implemented (Gradle job + npm/Cargo Dependabot) | Not a release SBOM; keep as-is |
| **D. External scanner (Syft/Trivy/ORT) over built APK/AAB in CI** | Artifact-level inventory independent of Gradle | New third-party action/tool pinned by digest; APK/AAB unpacking; licenses; time and policy | Heavier; consider if option A is rejected |

Recommendation: **Option A** for the Android release SBOM (plus adding `.cdx.json` to attestation,
and extending Rust attestation subjects); keep dependency submission as the repo-level control. A
minimal offline generator (Option B) is feasible and cleanly scoped if the owner wants an immediate
repo-level SBOM before the plugin work, but it should be labelled repo-level, not release-level.

Decision text for the owner (OC-6): approve one of A/B/C/D and the release-asset policy (attach
SBOM beside APK/AAB, attest it, signature/checksum requirements). Prerequisites: owner approval,
network for plugin/checksums (for A), a decision on whether the SBOM is required to publish or
advisory, and a hosted test tag to verify attestation/SBOM upload. Nothing live was changed; no SBOM
was generated for Android in Phase 3.

## 11. E3: ARCH-04 / ARCH-09 / ARCH-11 assessment

Metrics captured in `evidence/ci/arch-04-09-11-metrics.txt`.

### ARCH-04 god classes and layering

Oversized modules (lines, worktree at capture):

| File | Lines |
|---|---:|
| `desktop-rust/crates/notelikeus-app/src/service.rs` | 3533 |
| `desktop-rust/crates/nlk-native/src/controller.rs` | 2468 |
| `composeApp/src/commonMain/kotlin/com/aus/notelikeus/data/sync/NoteSyncEngine.kt` | 2424 |
| `composeApp/src/commonMain/kotlin/com/aus/notelikeus/ui/editor/EditorViewModel.kt` | 1529 |
| `composeApp/src/commonMain/kotlin/com/aus/notelikeus/data/guest/GuestAdoptionCoordinator.kt` | 1583 (grew in Phase 2/3) |
| `composeApp/src/commonMain/kotlin/com/aus/notelikeus/ui/editor/EditorScreen.kt` | 1243 |
| `composeApp/src/commonMain/kotlin/com/aus/notelikeus/data/attachments/AttachmentSyncService.kt` | 1093 |
| `web/src/lib/local/notesLocalRepository.ts` | 1129 |
| `workers/attachments/src/index.ts` | 856 |

`service.rs` is larger than the Phase 1 list's `controller.rs` and should be included in any
follow-up split. `NoteSyncEngineTest.kt` (1527) is nearly as large as its subject.

Layering: production code outside `ui.main` imports `com.aus.notelikeus.ui.main` types in:
`domain/repository/SyncManager.kt` (imports `CloudSyncStatus`, `CloudSyncEvent`, `CloudAccount`) and
`data/sync/TimedSyncRunner.kt` (imports `CloudSyncStatus`, `CloudSyncEvent`), plus normal UI
cross-imports (`App.kt`, `Koin.kt`, editor/navigation files). Moving those sync state/event types
out of `ui.main` into a domain/sync package is the smallest structural fix; it is a broad Kotlin
refactor with many tests, so **deferred** in Phase 3. No code was changed.

### ARCH-09 duplicated sync managers

`AndroidSyncManager.kt` (415 lines) and `DesktopSyncManager.kt` (264 lines) implement the same
`SyncManager` interface and duplicate the account/wipe/delete/sync scaffolding: both define
`captureAccount`, `refreshAccount`, `onSignedIn`, `endDeletedAccountSession`, `runSync`,
`clearPendingEvent`, `allowUploadAfterCloudWipe` and `unsyncedWorkBeforeSignOut` (verified by
signature count). Android additionally owns guest adoption and platform scheduling; desktop wraps
the same engine/session/isolator/wipe/account-deletion collaborators. A shared coordinator/delegate
in common code would remove the duplicated lifecycle/account/wipe logic while keeping platform
dispatchers and guest-adoption wiring; the existing per-platform test suites
(`AndroidSyncManagerGuestAdoptionTest`, `AndroidSyncManagerReminderTest`,
`AndroidSyncManagerSignOutTest`; `DesktopSyncManagerSignOutTest`,
`DesktopSyncManagerAccountDeletionTest`) provide a regression net. **Deferred**; no change made. The
same review found no behavioural divergence beyond the platform-specific guest/sign-out/cleanup
paths already covered by the Phase 2/3 tests.

### ARCH-11 repository/evidence bloat

- Tracked files at capture: 2211; total **66.93 MB**, of which `docs` is 51.23 MB and
  `docs/audits` is 36.75 MB (456 files). Phase 2 evidence duplicates a large Android runtime
  directory under both `evidence/android-runtime/` and `evidence/qa/android/` (including identical
  6.16 MB `logcat-runtime.txt` files and screenshots); 27 byte-identical groups ≥50 KB total
  **11.02 MB** redundant, excluding small duplicates. No audit evidence was deleted (policy).
- Fonts: 8 Inter TTF files, 3.18 MB, duplicated as identical sets in
  `composeApp/src/commonMain/composeResources/font/` and
  `desktop-rust/crates/nlk-native/ui/fonts/` (4 pairs, ~1.6 MB redundant). Deduplicating needs
  packaging/build wiring changes (Compose resources vs Rust packaging); low priority, deferred.
- Phase 3 evidence is being kept under `docs/audits/2026-12-20-phase3/`; the workstream's files are
  text only and small (see `evidence/ci/`). Another workstream created repo-root `evidence/` during
  this run; it was left untouched and flagged to the lead to relocate under the Phase 3 directory.
- Hygiene: `scripts/ops/attachment-commitment-migration.test.sh` (CRLF in this local worktree,
  LF in the committed blob; unreferenced historical one-off) and
  `scripts/ops/fixtures/backup.rehearsal.example.json` (unreferenced) are candidates for a future
  cleanup/decision; no change made.

No broad refactor, evidence deletion, or source move was attempted in Phase 3.

## 12. Narrow changes made and verification

Changes (CI fixes committed in `a40cb509`; this report and `evidence/ci/` are the uncommitted docs
deliverables for the lead's documentation commit):

| File | Change | Why |
|---|---|---|
| `.github/workflows/codeql.yml` | `analyze` job `if: ${{ !cancelled() }}`; `SKIP` requires `needs.changes.result == 'success'`; corrected comment | CI-P3-01: required check could pass skipped when `changes` failed |
| `.github/workflows/web.yml` | New `Test CI workflow invariants` step in `Web build` | Runs the new regression test in a required check on every PR/push |
| `scripts/ops/ci-workflow-invariants.test.mjs` | New 24-test stdlib-only regression test | Path filters, required-check gate semantics, action pinning, release/attestation invariants, PR secret isolation, CodeQL gate |
| `package.json` | Added `test:ci-workflow-invariants` script | Local entry point for the new test |
| `workers/attachments/package.json` | Added `"@types/node": "^24.19.5"` devDependency | CI-P3-02: align with Node 24 / web |
| `workers/attachments/package-lock.json` | Regenerated offline; `@types/node` 26.6.12 → 24.19.5, `undici-types` 8.9.0 → 7.24.6 (root devDependencies entry plus the two resolved package entries; +9/−7) | Same; no unrelated churn; idempotent with `--package-lock-only --offline` |
| `docs/audits/2026-12-20-phase3/CI_SUPPLY_CHAIN_REVIEW.md` | This report (uncommitted; lead commits) | — |
| `docs/audits/2026-12-20-phase3/evidence/ci/*` | Text evidence logs/inventory (uncommitted; lead commits) | — |

Not changed (documented proposals/decisions): Wrangler pinning, Rust release gating/toolchain pin,
approval/tag-protection settings, Android SBOM, Material3/adaptive bump, runbook/README drift, E3
refactors, Phase 2 evidence sanitization, `supabase-auth` secret scoping.

Verification commands and results (full logs in `evidence/ci/`):

| Check | Result |
|---|---|
| `node --test scripts/ops/require-release-version.test.mjs` | 8/8 pass |
| `node --test scripts/ops/attachments-worker-deploy.test.mjs` | 8/8 pass |
| `node --test scripts/ops/write-kotlin-staging-properties.test.mjs` | 7/7 pass |
| `node --test scripts/ops/ci-workflow-invariants.test.mjs` | 24/24 pass |
| `bash scripts/ops/require-migrations-applied.test.sh` | 19/19 ok, exit 0 |
| `bash scripts/ops/retry-on-connect.test.sh` | 14 ok, exit 0 |
| `bash scripts/ops/retry-supabase-start.test.sh` | 7 ok, exit 0 |
| `bash scripts/ops/setup-staging.test.sh` | 9 ok, exit 0 |
| `/tmp/actionlint -shellcheck= .github/workflows/*.yml` (1.7.12) | exit 0 |
| `/tmp/actionlint .github/workflows/*.yml` | exit 1, only two pre-existing shellcheck info notes: `android.yml:267` SC2012 (`ls` APK selection), `attachments-worker.yml:278` SC2016 (intentional single-quoted inline Node) |
| PyYAML `safe_load` of `.github/**/*.yml` | 12/12 parse |
| `node --check scripts/ops/*.mjs`; committed `bash -n scripts/ops/*.sh` | pass |
| `shellcheck -S warning` on committed `scripts/ops/*.sh` | one pre-existing warning: `note-write-race.test.sh:148` SC2034 (`final_content` unused) |
| Release guard CLI positive/negative | matching exit 0; mismatch/malformed exit 1 (`release-tag-guard-cli.log`) |
| Worker temp copy: `npm ci --offline`, `tsc --noEmit`, `oxlint`, `vitest run` | exit 0; @types/node 24.19.5, vitest 5.1.2, vite 8.4.0; 8 files / 210 tests pass; lint 0 warnings/errors |
| Local secret regex scan (2240 files) | no production/owner secrets, tokens or private keys; 8 hits classified in §8 |
| YAML/actionlint/etc. after edits | re-run green (see `workflow-lint-and-syntax.txt`) |

Final test and lint runs were repeated after the lead committed the CI fixes as `a40cb509`; the
same results (all guards green, new test 24/24, actionlint `-shellcheck=` exit 0, YAML 12/12) were
obtained on that committed state plus this report/evidence (`evidence/ci/environment-and-diff.txt`).

Limits / not exercised:

- No hosted CI run, tag push, workflow dispatch, attestation, release, deploy, migration or GitHub
  settings read/write. `Analyze (java-kotlin)` fix, path filters and gates are source/static/test
  verified only; live behaviour (including branch protection and environment reviewer rules) needs
  the first hosted PR/tag run.
- No Windows host; Rust release/signing/attestation/release-asset flow is source-verified only.
- No Gradle build or Android/desktop test run was performed in this workstream (unchanged pins; no
  Gradle files modified). The working tree has other workstreams' uncommitted code/Gradle changes;
  this review's checks are independent of product behaviour. Phase 2's resolved-graph evidence is
  cited for the current pairing; it was not re-run here.
- `actionlint` was available at `/tmp/actionlint` (v1.7.12); `gitleaks`/`secretlint` were not
  installed. Shellcheck on the old `attachment-commitment-migration.test.sh` locally hits CRLF in
  the working-tree copy only; committed blobs are LF and were what was linted.
- Evidence captures the worktree HEAD at each command (`bcc491e2` → `84477c5c` → `426f4e73` plus
  uncommitted changes; CI fixes later committed as `a40cb509`); the final integrated SHA is
  recorded by the lead.

## 13. Owner decisions required (none executed)

These correspond to and expand `OWNER_DECISIONS.md` (especially #9, plus #1/#10). No live GitHub
setting, environment, branch protection, tag rule, release or dependency was changed.

- **OC-1 — Release approval gate + tag protection (recommended).** Add a required reviewer to the
  `production` environment (if not already present) and name it on the publishing jobs:
  `android.yml` `release` and `desktop-rust.yml` `release` (`environment: production`). Because
  Android signing happens in the tag-gated `build` job, decide whether approval must precede signing
  (split the tag-only signing/build into an environment-gated job) or only publishing (current
  `release` job). Add a tag ruleset restricting creation/update/deletion of `v*` to the owner.
  Alternatives: keep tag-push auto-publish with tag protection as the sole control and record the
  accepted risk. Risk/impact: release waits for a human; misconfigured environment blocks releases;
  rule changes are live GitHub settings. Prerequisites: owner access; confirm current environment
  reviewers; verify on one test tag/dispatch. Exact authorization: approve workflow changes and
  GitHub settings changes; Phase 3 does not perform them.
- **OC-2 — Attestation prerequisites & verification (verify before first release).** Confirm the
  repository supports artifact attestations (public repos / plan), that `vars.ANDROID_SIGNING_CERT_SHA256`
  and signing/backend secrets exist, and run a non-publishing verification of `gh attestation verify`
  on a test artifact or dispatch (hosted). Optionally add `.zip.cdx.json` (and `.sha256`) to the
  Rust attestation subjects and attach `.sha256` sums for the Android APK/AAB (CI-P3-13). Exact
  authorization: owner-owned hosted verification/settings; no code change required for the
  prerequisite itself.
- **OC-3 — Pin Wrangler (recommended; CI-P3-03).** Choose an exact Wrangler v4 version compatible
  with the Worker and Pages projects; add it to the root and `workers/attachments` npm
  devDependencies + lockfiles (or at minimum pass the exact `wranglerVersion` to all four
  `wrangler-action` steps and install locally for `npx wrangler` commands), then verify
  `npx wrangler --version`, a local `wrangler deploy --dry-run`/dev smoke, and a staging deploy.
  Prerequisites: network + lockfile update; decide single vs dual manifest pinning; staging
  credentials for full verification. Exact authorization: approve dependency/lockfile change and
  staging deploy test. Not done: floating tool with production credentials.
- **OC-4 — Close the Rust release gate (recommended; CI-P3-04).** Make the `release` job depend on
  Rust quality gates run against the released tag (e.g., inside `release` after checkout: `cargo
  fmt --check`, `cargo clippy --workspace --all-features --all-targets --locked -- -D warnings`,
  `cargo test --workspace --all-features --locked`; or have `test`/`audit` check out
  `inputs.release_tag` when set and set `needs: [test, audit]` on `release`). Pin the Rust toolchain
  (`desktop-rust/rust-toolchain.toml` or env) and decide whether `REQUIRE_WINDOWS_SIGNING=true`
  becomes the release default. Prerequisites: Windows runner time, trusted toolchain, owner
  decision on gating live/native-live (recommended not to gate release on local-live jobs); hosted
  test dispatch. Exact authorization: approve workflow/toolchain changes and Windows release run.
- **OC-5 — Tag/release process documentation alignment.** Update `docs/DEPLOYMENT_RUNBOOK.md` and
  `README.md` for the drifts in §14 (secret table, Android/Windows migration enforcement statement,
  Rust package contents/signing, Android SBOM/approval wording, Rust SBOM, CI coverage claim).
  Exact authorization: owner approves doc patch; no live setting change.
- **OC-6 — SBOM policy (§10).** Approve Option A (CycloneDX Gradle plugin for Android release),
  Option B (minimal offline repo-level generator, labelled non-authoritative), Option C (accept
  dependency-submission only), or Option D (external scanner); define whether SBOM is required or
  advisory for release; approve extending Rust attestation subjects. Prerequisites: network +
  checksum regeneration (A), new dependency approval, hosted test tag.
- **OC-7 — ARCH-05 Material3/adaptive move (§9).** Approve the network/checksum bump PR with the
  exact steps above (recommend separate PR + full Android/desktop verification and a device pass),
  or defer and keep the current 1.12.0-alpha03/1.3.0 pair documented. Decide the Dependabot ignore
  policy after the move.
- **OC-8 — ARCH-01 / ARCH-04 / ARCH-09 / ARCH-11.** No change here; freeze/maintenance, god-class
  extraction, shared sync coordinator and evidence/font dedup remain owner/phase decisions
  (`OWNER_DECISIONS.md` #1/#10). No audit evidence was deleted.

## 14. Documentation drift found (out of this workstream's write scope)

Reported for the owner/lead to patch; not edited here because scope was `.github`, `scripts/ops`,
dependency manifests, and Phase 3 docs:

- `docs/DEPLOYMENT_RUNBOOK.md` §2 (line 55) says "Nothing enforces it for Android and Windows: check
  it before tagging", contradicting §3 (lines 81–84) and §7/§8: the Android `release` job and Rust
  `release` job both run `require-migrations-applied.sh`.
- §3 secrets table (line 77) lists `desktop.yml` as reading `VITE_SUPABASE_*`, but `desktop.yml`
  currently reads no secrets (the MSI/release job is retired); line 78 for `desktop-rust.yml` omits
  `WINDOWS_SIGNING_PFX_BASE64` / `WINDOWS_SIGNING_PFX_PASSWORD` and the `vars.REQUIRE_WINDOWS_SIGNING`
  toggle.
- §8.1 (lines 310–318) says the Rust release attaches the zip and `.sha256` and "The package is not
  code-signed": it also attaches `.cdx.json`, and signing is opt-in via the Windows signing secrets
  / `REQUIRE_WINDOWS_SIGNING` (currently default off).
- §7 lines 280–287 are accurate (guard, attestation, no Android SBOM, no release environment); if
  OC-1/OC-6 are approved, update those lines.
- `README.md` line 113 ("CI runs all of these") includes the `npm run test:audit-ui` accessibility/
  reflow matrix row, which is not currently run in any workflow (and lists no new
  `test:ci-workflow-invariants`; the web build runs it as a direct `node --test` step).
- `docs/SECURITY_AUTOMATION.md` is accurate on the in-repo controls; if the Wrangler/Rust toolchain
  pins are adopted, add them there.
- Phase 3 `CLOSURE_LEDGER.md` / `RELEASE_READINESS.md` / `OWNER_DECISIONS.md` remain lead-owned; this
  report's status contributions are: ARCH-03 reviewed/live-unverified, ARCH-07 verified + CodeQL
  gate fixed + new test, ARCH-10 worker alignment fixed, ARCH-05 evaluated/pending, SBOM proposal,
  ARCH-04/09/11 deferred with refreshed metrics.

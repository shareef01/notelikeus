# Phase 4 CI / supply-chain result (Agent 5, `ci-p4`)

**Branch:** `audit/2026-12-20-phase4` (baseline Phase 3 docs HEAD `6ea1073e`; worktree moved to
`870ed898` as other Phase 4 agents committed while this work ran; the CI changes below are
uncommitted and sit on top of `870ed898`).
**Scope:** `.github/workflows`, `scripts/ops`, root `package.json`/`package-lock.json`,
`web/package.json`, new root `rust-toolchain.toml`, and this evidence directory.
**Evidence index:** logs in this directory (`invariants-and-guards.log`,
`workflow-lint-and-toolchain.log`, `wrangler-*.log/txt`, `app-live-guard.log`).

No commit, push, tag, workflow dispatch, release, deploy, hosted migration, GitHub setting/branch
protection/environment/secret change, hosted access or owner DB access was performed. No hosted
workflow was triggered. All checks are local source/static/test plus an isolated temp-copy install
under `/mnt/dev-data/archive/notelikeus-p4-ci` (removed at cleanup). Network was used only to read
public npm metadata and the pinned `wrangler-action` source at its commit SHA.

## 1. Verdict summary

| Item | Status | Notes |
|---|---|---|
| **CI-P3-03** exact Wrangler pin | **FIXED-CODE VERIFIED (local)** | Wrangler `4.173.1` pinned exactly in root `package.json`/lock, four `wrangler-action` steps pass `wranglerVersion: "4.173.1"`, every `npx wrangler` CLI call uses `--no-install` against the root install, and `web/package.json` `deploy:pages` does the same. Verified with a clean temp `npm ci`, Worker lint/typecheck/tests (210), `wrangler deploy --dry-run`, and local `wrangler dev` (405 on `GET /v1/account`). No hosted/staging deploy. |
| **CI-P3-04** Rust release gate + toolchain pin | **FIXED-CODE VERIFIED (static/local)** | `release` now `needs: [changes, test, audit]` and its `if` requires `needs.test.result == 'success'` and `needs.audit.result == 'success'`; `test`/`audit`/`live`/`native-live` check out `refs/tags/<release_tag>` when a dispatch supplies one (empty tag keeps default ref); root `rust-toolchain.toml` pins `1.100.0` and every Rust job installs the active toolchain from it. No hosted Windows run. |
| **Supply chain — Rust provenance subjects** | **FIXED-CODE** | The Rust attestation now covers the zip **and** the `.zip.sha256` and `.zip.cdx.json` it already produces/attaches (upload artifact list, attach list and release upload already included all three). |
| **Supply chain — Android `.sha256` parity** | **FIXED-CODE** | The Android tag-only `release` job computes `.sha256` sidecars from the downloaded APK/AAB before attesting and attaching them; `dist/*.sha256` is in the attestation subjects and `gh release create … dist/*` uploads the sidecars. Low-risk, revertible; no Gradle/plugin/dependency change. |
| **F-R3 — `notelikeus-app` live tests in CI** | **FIXED-CODE (job-level)** | `native-live` now runs the two app live tests in `service.rs` against the local stack + Worker with `NLK_REQUIRE_LIVE=1`, and fails if either skipped (the tests currently skip silently instead of reading the variable). Rust source was not edited (see proposal P4-CI-08 for making the tests honour `NLK_REQUIRE_LIVE` directly). |
| Owner-gated items (Android CycloneDX SBOM, approval environments, tag/branch protection, hosted attestation prerequisites, ARCH-05, historical Phase 2 local-secret evidence, docs drift) | **NOT IMPLEMENTED — proposals only** | See [`P4_PROPOSALS.md`](P4_PROPOSALS.md). |

## 2. CI-P3-03 — exact Wrangler pin

### 2.1 Version choice and provenance

- Pinned version: **`4.173.1`**. This is the version that actually resolved and ran in Phase 3
  evidence (`docs/audits/2026-12-20-phase3/evidence/backend/logs/phase2/worker-new-reversed.log`
  line 2: `⛅️ wrangler 4.173.1 (update available 4.176.0)`), so the pin is to the version exercised
  with the Worker and account-deletion lifecycle, not an untested bump.
- npm metadata verified on 2026-12-20 (`wrangler-npm-metadata-and-action.txt`):
  - `wrangler@4.173.1` exists, not deprecated; `engines.node >= 22.19.0` (CI runs Node 24).
  - `dist.integrity` = `sha512-WwpS4hocm3HRYjjDPGlJ7ZXy5yot+jbcZ+9KFMpCORPEdWo/0ptqdcDaHffHn3kxewMA80NAq1tqCBbhN2w1/A==`
  - `dist.shasum` = `1e4c1a1a31f7506a5b549447c14d49a548a6a05b`
  - `latest` at verification time was `4.176.0`; it is **not** pinned or claimed as tested. A bump
    is a reviewed change (update root manifest/lock + the four `wranglerVersion` inputs; the
    invariant test then enforces consistency).
- `wrangler-action` `v4.1.3` at the already-pinned SHA
  `953926a2e2182532811c01a25e53647d93bf07c0`: its `action.yml` accepts a `wranglerVersion` input
  (no default); `src/index.ts` defaults to `"4"` when omitted; `src/wranglerAction.ts` checks
  `npx --no-install wrangler --version` in `workingDirectory`, reuses the install only when the
  exact version matches, and otherwise runs `npm i wrangler@<wranglerVersion>`. Passing
  `wranglerVersion: "4.173.1"` therefore either uses the repo-pinned install or installs exactly
  `4.173.1` — never a floating v4 (source excerpt in
  `wrangler-npm-metadata-and-action.txt`).

### 2.2 Mechanism (smallest safe: one root pin + action pins + fail-closed CLI)

| Location | Change |
|---|---|
| `package.json` | `devDependencies.wrangler: "4.173.1"` (exact, no range) |
| `package-lock.json` | Regenerated with npm 11.19.1: root `packages[""]` + `node_modules/wrangler` 4.173.1 integrity-pinned, plus 136 transitive packages (2250 insertions / 112 deletions; semantic diff of old vs new lock: **0** existing packages changed or removed, 15 → 151 packages). The deleted lines are relocated existing entries from the lock re-sort, not version churn. |
| `workers/attachments/package.json` + lock | **Unchanged.** The Worker's `npx --no-install wrangler` runs from `workers/attachments` and resolves the root install through npx's parent-directory lookup; this was verified in the temp copy (`4.173.1`). Keeping one pin avoids two locks drifting (the invariant test still requires any future Worker `wrangler` declaration to equal the root pin). |
| `.github/workflows/attachments-worker.yml` (2 steps), `cloudflare-pages.yml` (2 steps) | `wranglerVersion: "4.173.1"` on all four `cloudflare/wrangler-action` uses. |
| `.github/workflows/account-deletion-e2e.yml`, `desktop-rust.yml` (`native-live`) | `npx wrangler dev` → `npx --no-install wrangler dev`; both jobs already run root `npm ci` first. |
| `scripts/ops/setup-staging.sh` | `npx --no-install wrangler` for `whoami`, `r2 bucket create`, `secret put`, `deploy`; explicit preflight that fails with “Run `npm ci` at the repository root first” instead of downloading a floating latest. |
| `scripts/ops/account-deletion-e2e.mjs` | spawns `npx --no-install wrangler r2 object …` in `workers/attachments`; root install is present in the e2e job. |
| `scripts/ops/deploy-staging-pages.mjs` | `npx --no-install wrangler pages deploy …`. |
| `web/package.json` | `deploy:pages` uses `npx --no-install wrangler pages deploy …`; root install resolves from `web/` (verified with `npx --no-install` ancestor resolution). |
| `scripts/ops/ci-workflow-invariants.test.mjs` | New `wrangler` test asserts the exact pin in manifest/lock, all four `wranglerVersion` inputs, rejects floating `npx wrangler`/`wrangler@latest|4`/`npm i wrangler` in workflows and the scripts above, and checks root `npm ci` precedes the `--no-install` calls. |

Why `--no-install`: without it, a missing local install makes `npx wrangler` fetch the latest
release with production credentials. With it, a missing local install fails closed instead. The
reviewed `wrangler-action` path cannot be forced to `--no-install` for its install fallback (it
must be able to install), so it is pinned by `wranglerVersion`.

### 2.3 Compatibility and verification (temp copy under `/mnt/dev-data`, repo untouched)

A clean copy of root + `workers/attachments` manifests/lock/source was installed with `npm ci` at
the root and `npm ci --prefix workers/attachments` (npm cache redirected to `/mnt`; repo
`node_modules` was not modified):

| Check | Result | Log |
|---|---|---|
| root `npm ci` | exit 0, 88 packages | `wrangler-temp-install.log` |
| worker `npm ci` | exit 0, 69 packages | `wrangler-temp-install.log` |
| `npx --no-install wrangler --version` from root, `workers/attachments`, and `web/` | **4.173.1** in all three (root lock entry 4.173.1) | `wrangler-cli.log` |
| `wrangler r2 object --help` commands (`get`/`put`/`delete`) | present (`account-deletion-e2e.mjs` CLI shape) | `wrangler-cli.log` |
| `wrangler pages deploy --help` | present (`web`/staging deploy shape) | `wrangler-cli.log` |
| Worker `npm run lint` (oxlint 1.96.0) | 0 warnings, 0 errors on 18 files | `worker-pinned-verify.log` |
| Worker `npm run typecheck` (tsc) | exit 0 | `worker-pinned-verify.log` |
| Worker `npm test` (vitest) | 8 files / **210 tests passed** | `worker-pinned-verify.log` |
| `wrangler deploy --dry-run` (generated config from `wrangler.toml.example`) | exit 0, `Total Upload: 40.96 KiB / gzip: 9.46 KiB`, no upload | `worker-pinned-verify.log` / job output |
| local `wrangler dev --local --ip 127.0.0.1 --port 8799` on the Worker | `⛅️ wrangler 4.173.1`, `Ready on http://127.0.0.1:8799`, `GET /v1/account → 405 Method Not Allowed` (the Worker's readiness probe) | `wrangler-dev-smoke.log` |
| `wrangler r2 object put/get --local` round trip (`account-deletion-e2e.mjs` CLI shape) | both exit 0; downloaded bytes identical (`R2_ROUNDTRIP=ok`); local emulated R2 only | `worker-pinned-verify.log` |

Note: the first temp lint run failed only because the temp copy lacked `.gitignore` (oxlint then
walked `node_modules`); copying the repo `.gitignore` gave the clean 0/0 result above. The repo's
own `npm run lint` behaviour is unchanged (no worker package/lock edit).

Not exercised: a real staging/production `wrangler deploy` or `pages deploy` (needs Cloudflare
credentials; prohibited here), the hosted `wrangler-action` install path, and the full account
deletion e2e against a live Supabase stack (Phase 3 backend evidence already ran the Worker with
4.173.1; the `r2 object` CLI shape is verified locally above).

### 2.4 Rollback

Revert this change set (root `package.json`/lock, four workflow `wranglerVersion` inputs, the
`--no-install` edits in workflows/scripts, `web/package.json`, invariant test). No schema, data,
release asset or deployed artifact is affected; existing releases are untouched. If a deployment
with 4.173.1 fails, revert and re-deploy the previous workflow; an operator can still run
`npm ci` + `npx wrangler` on the previous lock. `wrangler-action` can be pointed at another exact
version by changing the four inputs and the root pin together (the invariant test enforces this).

## 3. CI-P3-04 — Rust release gate and toolchain pin

### 3.1 Release cannot publish while the tag's Rust gates are red

- `release` now has `needs: [changes, test, audit]` and:
  ```yaml
  if: >-
    github.event_name == 'workflow_dispatch' &&
    github.ref == 'refs/heads/main' &&
    inputs.release_tag != '' &&
    needs.test.result == 'success' &&
    needs.audit.result == 'success'
  ```
  The explicit result checks make a failed **or skipped** gate a hard stop (a skipped job would
  otherwise satisfy the implicit `success()`), and `changes` is included so a failed
  dispatch-time filter cannot leave the gates skipped. The job keeps its `contents: write`,
  `id-token: write`, `attestations: write` and dispatch-from-main gate.
- `live`/`native-live` are deliberately **not** release dependencies: they are local-stack
  integration lanes (Supabase containers + local Worker) and were recommended in Phase 3 OC-4 not
  to gate a Windows release. If the owner wants them to gate, add `live`/`native-live` to `needs`
  and the `if` (proposal P4-CI-08). The `release` job's own tag/version/migration/install/launch
  checks remain.
- On a release dispatch (`inputs.release_tag` non-empty) `test`, `audit`, `live` and `native-live`
  all check out `refs/tags/<release_tag>`:
  `ref: ${{ inputs.release_tag != '' && format('refs/tags/{0}', inputs.release_tag) || '' }}`.
  Empty `release_tag` (test-only dispatch, push, PR) yields `ref: ''`, i.e. checkout's default ref,
  so non-release runs are unchanged. A malformed/nonexistent tag makes the checkout fail → gate
  red → release skipped. The release job still validates tag syntax and proves `HEAD == tag^{commit}`.
- On dispatch, `changes` sets both `rust=true` and `native=true`, so the gated jobs actually run.

### 3.2 Exact toolchain pin

New root `rust-toolchain.toml`:

```toml
[toolchain]
channel = "1.100.0"
profile = "minimal"
components = ["clippy", "rustfmt"]
```

- `1.100.0` is the locally installed/verified toolchain: `cargo 1.100.0 (3acc79c0c 2026-11-05)`,
  `rustc 1.100.0 (0ef1bc386 2026-11-09)`, `clippy 0.1.100`, `rustfmt 1.11.0-stable`.
- rustup discovers the file from `desktop-rust/` (parent search). All five Rust jobs
  (`test`, `audit`, `live`, `native-live`, `release`) replace
  `rustup toolchain install stable` / `rustup default stable` with
  `rustup toolchain install [--profile minimal]` (no toolchain argument → the active toolchain from
  `rust-toolchain.toml`; `test` also passes `--component clippy,rustfmt`) followed by
  `cargo --version`. No workflow hardcodes a floating channel or duplicates the version.
- Path filters: `rust-toolchain.toml` added to top-level `on.push.paths` and
  `on.pull_request.paths` and to both `rust_paths` and `native_paths` in the `changes` job, so a pin
  change triggers Rust CI.
- Release builds from the released tag, so the tag's own `rust-toolchain.toml` pins the compiler.
  A tag cut before this change falls back to the runner's default toolchain (documented in the
  workflow comment); the current release candidate tags will carry the pin.

### 3.3 Verification and limits

- Static: `actionlint -shellcheck=` exit 0; PyYAML 12/12; new invariant tests (see §5).
- Toolchain metadata: `RUSTUP_AUTO_INSTALL=0 rustup show active-toolchain` from `desktop-rust`
  reports `1.100.0-x86_64-unknown-linux-gnu (overridden by …/rust-toolchain.toml)`; cargo/rustc/
  clippy/rustfmt report 1.100.0 / 1.11.0 without any download
  (`workflow-lint-and-toolchain.log`).
- **Host disk note:** the root filesystem had ~1.6 GB free; a real `1.100.0` toolchain download is
  ~1.7 GB. To avoid filling the disk or disturbing other agents' Rust builds, this host resolves
  `1.100.0-x86_64-unknown-linux-gnu` through a local symlink to the already-installed, identical
  `stable` toolchain (`~/.rustup/toolchains/1.100.0-x86_64-unknown-linux-gnu -> stable-…`). That
  symlink is host-local, not repo content; on a normal machine rustup installs `1.100.0` from the
  file. It was validated before adding the file (a mistaken probe downloaded a partial `1.99.0`
  toolchain; it was removed and `.rustup/downloads`/`tmp` cleaned before continuing).
- Not exercised: a hosted Windows run of any Rust job or the release dispatch, the rustup install
  path on GitHub runners, or `cargo test` under the new pin (Rust source was not changed by this
  workstream; other Phase 4 agents run Rust tests; the installed/active compiler is the same
  1.100.0).

### 3.4 Rollback

Revert the workflow/toolchain changes. `rust-toolchain.toml` removal restores floating `stable`
behaviour; the release gate returns to the previous parallel dispatch. No release was published.

## 4. Supply-chain controls implemented (safe, local-verifiable)

### 4.1 Rust provenance subjects (`.sha256` + `.cdx.json`)

`package.ps1` already produces `NotelikeusRust-*.zip`, `*.zip.sha256` and `*.zip.cdx.json`; the
upload-artifact list and release attach list already included all three. The only gap was that the
attestation `subject-path` covered the zip only. It now lists all three globs, so every asset
attached to the release is covered by the SLSA build-provenance attestation
(`actions/attest-build-provenance@4d1014…` v4.2.2, unchanged). Behaviour change: `gh attestation
verify` can now verify the SBOM and checksum sidecar as well as the zip; the attestation step still
precedes `gh release upload` and fails closed. Rollback: restore the single-line subject path.

### 4.2 Android `.sha256` parity

In the tag-only Android `release` job (after downloading `release-apk`/`release-aab` and before
attestation), a step runs `sha256sum -- "$file" > "$file.sha256"` for each `*.apk`/`*.aab` and
prints them. `dist/*.sha256` is added to the attestation `subject-path`; the existing
`gh release create … dist/*` uploads them. Output format is `<hex>  <filename>` — the same shape
as the Rust sidecar (`package.ps1` writes `{hash}  {Leaf}`) — so `sha256sum -c <file>.sha256` works
from the download directory. No Gradle plugin, new dependency, verification-metadata regeneration
or signing change. Rollback: remove the step and the `dist/*.sha256` subject line; existing release
assets are unaffected.

### 4.3 `notelikeus-app` live tests in `native-live` (F-R3)

`native-live` now has an "App live tests (notelikeus-app)" step after the `nlk-native` live tests
and before teardown, running:

```
cargo test -p notelikeus-app --locked --lib -- --test-threads=1 --nocapture between_installs
```

The two live unit tests in `desktop-rust/crates/notelikeus-app/src/service.rs` are
`signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes` and
`signed_in_images_upload_between_installs_and_delete_through_local_worker`. The original proposal
(`signed_in_` filter) also matched the offline `failed_signed_in_store_load_preserves_guest_notes`
(:2620); security review caught this before commit and the filter is now `between_installs`, which
matches exactly the two live tests. Because those tests currently `eprintln!("skipped: …")` and do
not read `NLK_REQUIRE_LIVE`, the step enforces the semantics itself: `NLK_REQUIRE_LIVE=1` is set,
the job fails if `skipped:` appears, requires both test names to appear as `... ok`, and requires
`test result: ok. 2 passed; 0 failed`. The guard was simulated against pass/skip/old-3-test outputs
(`app-live-guard.log`). The Rust test sources were not edited (Agent 4 owns `desktop-rust/crates`);
making the tests read `NLK_REQUIRE_LIVE` directly is proposal P4-CI-08.

## 5. Tests added to `scripts/ops/ci-workflow-invariants.test.mjs`

The suite grew **24 → 28** tests (all pass):

1. `desktop-rust.yml: release is gated on test and audit, and the gates check out the released tag`
   — `needs`, explicit result conditions, no `live`/`native-live` gate, tag checkout on the four
   gate jobs (empty-tag default preserved), release tag checkout, dispatch outputs.
2. `desktop-rust.yml: native-live runs the notelikeus-app live tests and fails on a skip` — filter,
   both test names, `NLK_REQUIRE_LIVE`, no-skip guard, 2-passed assertion, placement before teardown.
3. `rust toolchain: rust-toolchain.toml pins an exact toolchain and every Rust job installs it` —
   exact channel, profile/components, no floating `stable`, active-toolchain install in all five
   jobs, no duplicated version, pin in push/PR paths and both change filters.
4. `wrangler: one exact version is pinned in manifests, locks and every action/CLI invocation` —
   exact root pin + integrity lock, all four `wranglerVersion` inputs, no floating CLI patterns,
   `--no-install`/spawn/pages assertions, root `npm ci` precedes CLI use, action jobs install deps.

Existing tests updated for the changed release conditions/subjects:
- `desktop-rust.yml: the publishing job …` now asserts the new `if`, `needs`, tag-gated attestation
  covering zip + `.sha256` + `.cdx.json`.
- `android.yml: the tag-only release job …` now asserts `.sha256` generation precedes attestation
  and `dist/*.sha256` is a subject.
- `desktop-rust.yml: rust and native-live inputs …` gained the `rust-toolchain.toml` case.

## 6. Verification results

| Check | Result | Log |
|---|---|---|
| `node --test scripts/ops/ci-workflow-invariants.test.mjs` | **28/28 pass**, 0 fail (initial baseline was 24/24 against HEAD) | `invariants-and-guards.log` |
| `node --test scripts/ops/require-release-version.test.mjs scripts/ops/attachments-worker-deploy.test.mjs scripts/ops/write-kotlin-staging-properties.test.mjs` | **23/23 pass** (8 + 8 + 7) | `invariants-and-guards.log` |
| `bash scripts/ops/require-migrations-applied.test.sh` | **19/19 ok**, exit 0 | `invariants-and-guards.log` |
| `bash scripts/ops/retry-supabase-start.test.sh` | 7 ok, exit 0 | `invariants-and-guards.log` |
| `bash scripts/ops/retry-on-connect.test.sh` | 14 ok, exit 0 | `invariants-and-guards.log` |
| `bash scripts/ops/setup-staging.test.sh` | 9/9 ok, exit 0 (includes the new wrangler preflight, stubbed npx) | `invariants-and-guards.log` |
| `/tmp/actionlint -shellcheck= .github/workflows/*.yml` (v1.7.12) | exit 0 | `workflow-lint-and-toolchain.log` |
| `/tmp/actionlint .github/workflows/*.yml` | exit 1, only the two pre-existing shellcheck info notes: `android.yml:267` SC2012, `attachments-worker.yml:278` SC2016 | `workflow-lint-and-toolchain.log` |
| PyYAML `safe_load` of `.github/**/*.yml` | 12/12 parse | `workflow-lint-and-toolchain.log` |
| `node --check scripts/ops/*.mjs` | all pass | `workflow-lint-and-toolchain.log` |
| `bash -n scripts/ops/*.sh` | all pass except pre-existing CRLF in working copy `attachment-commitment-migration.test.sh` (committed blob is LF; untouched) | `workflow-lint-and-toolchain.log` |
| `rust-toolchain.toml` parse + active toolchain resolution | channel 1.100.0, profile minimal, components clippy/rustfmt; resolves to 1.100.0 locally with no download | `workflow-lint-and-toolchain.log` |
| app-live guard simulation (pass / skip / old 3-test output) | pass → 0; skip → 1; 3 passed → 1 | `app-live-guard.log` |
| Pinned Wrangler temp install + Worker suite + dry-run + dev smoke | see §2.3 | `wrangler-*.log`, `worker-pinned-verify.log` |

Initial failures preserved: the earlier invariant run failed on the new wrangler test because
`deploy-staging-pages.mjs` is CRLF in this working copy (fixed by normalizing CRLF in the test, not
by rewriting the file); the first temp-copy `npm run lint` failed because the temp copy lacked
`.gitignore` (re-run with the repo `.gitignore`: 0 warnings/0 errors); security review's early
catch of the `signed_in_` filter matching the offline test is recorded in §4.3. None of these were
product/code regressions.

## 7. Owner-gated items (not implemented)

See [`P4_PROPOSALS.md`](P4_PROPOSALS.md) for exact text/diffs/authorization requests:

- P4-CI-01 Android CycloneDX SBOM (ARCH-05 / OC-6) — new Gradle plugin, checksum regen, hosted run.
- P4-CI-02 Production approval environments + `v*` tag ruleset (OC-1) — GitHub settings/workflow
  `environment: production` on publishing jobs.
- P4-CI-03 Branch protection / required-check verification — hosted settings, not readable here.
- P4-CI-04 Hosted attestation prerequisites and first real verification (OC-2), including the new
  Rust/Android subjects and `gh attestation verify`.
- P4-CI-05 Historical Phase 2 local-secret evidence (CI-P3-10) — immutable evidence policy; optional
  targeted sanitization/rotation needs owner authorization.
- P4-CI-06 ARCH-05 Material3/adaptive bump (OC-7) — network + verification metadata, unchanged.
- P4-CI-07 Documentation drift (OC-5) — runbook/SECURITY_AUTOMATION/README patches prepared, not
  applied (lead/owner docs scope).
- P4-CI-08 Optional release-gate/`NLK_REQUIRE_LIVE` hardening and P4-CI-09 Wrangler upgrade policy.

No secrets/credentials, environments, branch protection, tag protection, hosted attestation
settings, SBOM plugin/new dependency, Gradle verification metadata or historical evidence were
touched.

## 8. Files changed

| File | Change |
|---|---|
| `package.json` | exact `wrangler: "4.173.1"` devDependency |
| `package-lock.json` | wrangler 4.173.1 + transitive lock (semantic diff: only additions) |
| `.github/workflows/attachments-worker.yml` | `wranglerVersion: "4.173.1"` on both deploy steps + comment |
| `.github/workflows/cloudflare-pages.yml` | `wranglerVersion: "4.173.1"` on staging + production deploy steps |
| `.github/workflows/account-deletion-e2e.yml` | `npx --no-install wrangler dev` + comment |
| `.github/workflows/desktop-rust.yml` | release `needs`/`if`, tag checkout on 4 jobs, pinned toolchain installs, `rust-toolchain.toml` paths/filters, app live tests step, `--no-install` wrangler, attestation subjects (zip + `.sha256` + `.cdx.json`) |
| `.github/workflows/android.yml` | `.sha256` generation step, `.sha256` attestation subject, updated comment |
| `scripts/ops/ci-workflow-invariants.test.mjs` | 4 new tests + updates (28 total) |
| `scripts/ops/setup-staging.sh` | `--no-install` wrangler + preflight |
| `scripts/ops/account-deletion-e2e.mjs` | `--no-install` wrangler spawn |
| `scripts/ops/deploy-staging-pages.mjs` | `--no-install` wrangler |
| `web/package.json` | `deploy:pages` uses `npx --no-install wrangler` |
| `rust-toolchain.toml` | new: channel `1.100.0`, minimal, clippy + rustfmt |
| `docs/audits/2026-12-20-phase4/evidence/ci/*` | this report, `P4_PROPOSALS.md`, logs |

Not changed: `workers/attachments/package.json`/lock (root pin suffices; verified),
`workers/attachments` source/tests, Rust sources, Gradle files, any docs outside this evidence
directory, `.audit/`, other agents' uncommitted files.

## 9. Limits, residual risks and cleanup

- **No hosted verification** of any workflow change, the `wrangler-action` install path, the Windows
  Rust release, or the real attestation/checksum attachment. Source/static/local-test verified only;
  the first hosted PR/tag/dispatch run remains the live check.
- **Wrangler**: pinned to 4.173.1, which is older than `latest` 4.176.0; a bump is a reviewed change
  (root pin + four `wranglerVersion` inputs; invariant test catches drift). Dependabot's grouped root
  npm PR will bump the manifest/lock and fail the invariant test until the workflows are updated —
  intentional, but document it for the owner (P4-CI-09). The Pages `deploy-preview` job has no root
  `npm ci`, so the action installs `wrangler@4.173.1` at run time (exact, ephemeral); adding root
  `npm ci` there would let it reuse the lock install (optional).
- **Rust gate**: gating on `test`(fmt/clippy/test/version) + `audit` closes CI-P3-04; `live` and
  `native-live` remain non-gating by design. A release dispatch now takes at least as long as the
  Windows `test` job. Tags cut before `rust-toolchain.toml` fall back to the runner's active
  toolchain; Windows/signing/attestation remain unverified here.
- **App live tests**: job-level skip guard only; the test functions still silently skip when run
  manually without variables (proposal P4-CI-08 to add `NLK_REQUIRE_LIVE` to `service.rs`). The test
  run adds time to `native-live` and requires the local Supabase stack + Worker it already starts.
- **Android `.sha256`**: generated in the tag-only release job from the downloaded artifacts; the
  build job does not produce checksums at build time, so the checksum binds the artifact as
  downloaded from the same run (same trust boundary as the existing attestation). No hosted run has
  attached them yet.
- **Host/toolchain**: local rustup symlink described in §3.3; remove it with
  `rm ~/.rustup/toolchains/1.100.0-x86_64-unknown-linux-gnu` only if the real toolchain will be
  installed (on this 1.6 GB-free host, removing it would make cargo attempt a ~1.7 GB download).
- **Cleanup**: temp verification tree `/mnt/dev-data/archive/notelikeus-p4-ci` (~1 GB) and
  `/tmp/nlk-ci-p4` scratch are removed after evidence is copied; no wrangler/workerd process from
  this workstream is left (port 8799 smoke was stopped; another agent's `wrangler dev` on 8787 was
  not touched); repo `node_modules` was not modified; no file under `.audit/` or other agents'
  uncommitted paths was changed.

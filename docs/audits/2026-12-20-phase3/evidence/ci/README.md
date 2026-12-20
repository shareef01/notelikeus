# CI / supply-chain evidence (Phase 3 Workstream E)

Read-only local evidence for
[`../../CI_SUPPLY_CHAIN_REVIEW.md`](../../CI_SUPPLY_CHAIN_REVIEW.md). All files are text (logs,
inventories, diff/shape evidence); no binaries, credentials or secret values are stored here.

**Worktree tested:** Phase 2 final documentation HEAD `bcc491e2`, then integrated HEADs `84477c5c`
and `426f4e73` plus the `ci-p3` changes listed in the review (`codeql.yml`, `web.yml`,
`package.json`, `workers/attachments/package*.json`, `scripts/ops/ci-workflow-invariants.test.mjs`,
the review, and this directory). The lead committed the six CI-fix files as `a40cb509` (`ci: close
CodeQL required-check bypass and align Worker Node types`); the review and this evidence directory
are the uncommitted docs deliverables. Each log records the HEAD at the time of its run; the final
integrated SHA is recorded in `VERIFICATION_REPORT.md`. No live workflow, tag, dispatch, deploy,
attestation or hosted setting was touched.

| File | Contents |
|---|---|
| `environment-and-diff.txt` | Host/tool versions, narrow diff stat, untracked file list, worktree HEAD at capture |
| `guard-deploy-tests.log` | All local guard/deploy/CI-invariant test runs with per-command exit codes |
| `release-tag-guard-cli.log` | Manual positive/negative `require-release-version.mjs` runs against `gradle.properties` |
| `workflow-lint-and-syntax.txt` | actionlint 1.7.12 (`-shellcheck=` and default), PyYAML 12/12, `node --check`, `bash -n`, shellcheck on committed scripts |
| `workflow-security-inventory.txt` | Triggers, permissions, secret names (no values), gating, action pins, Dependabot coverage |
| `codeql-required-check-red-green.txt` | Before/after evidence for CI-P3-01 (`Analyze (java-kotlin)` skip-on-`changes`-failure) |
| `arch05-material3-adaptive.txt` | Offline cache, verification metadata, Maven Central probes, POM dependency deltas, conclusion |
| `worker-types-node24.txt` | Before/after worker lock, diff, fresh temp `npm ci --offline`/typecheck/lint/test, lock idempotence |
| `wrangler-pinning.txt` | Evidence that Wrangler is absent from all manifests/locks and wrangler-action inputs (CI-P3-03) |
| `sbom-inventory.txt` | Current SBOM/provenance assets, dependency counts, Rust SBOM excerpt, Android attestation step, generator feasibility |
| `arch-04-09-11-metrics.txt` | Oversized modules, layering imports, duplicated sync-manager methods, tracked sizes, duplicate payloads, fonts |
| `secret-scan.txt` | Targeted local regex scan (no values printed) and classification of the 8 hits |

## Reproduce

From the repository root (`/home/shareef01/Development/Projects/Active/Notelikeus`):

```bash
# Guards, deploy scripts, staging guards and the new workflow invariant test
node --test scripts/ops/require-release-version.test.mjs
node --test scripts/ops/attachments-worker-deploy.test.mjs
node --test scripts/ops/write-kotlin-staging-properties.test.mjs
node --test scripts/ops/ci-workflow-invariants.test.mjs
bash scripts/ops/require-migrations-applied.test.sh
bash scripts/ops/retry-on-connect.test.sh
bash scripts/ops/retry-supabase-start.test.sh
bash scripts/ops/setup-staging.test.sh

# Workflow syntax/lint (actionlint v1.7.12 was at /tmp/actionlint from Phase 2)
/tmp/actionlint -shellcheck= .github/workflows/*.yml
/tmp/actionlint .github/workflows/*.yml   # 2 pre-existing shellcheck info notes
python3 -c 'import glob,yaml; [yaml.safe_load(open(f)) for f in glob.glob(".github/**/*.yml",recursive=True)]'

# Worker @types/node alignment (fresh temp copy; do not disturb shared node_modules)
node --test scripts/ops/ci-workflow-invariants.test.mjs
# full temp procedure/output: worker-types-node24.txt
```

Limits: no live GitHub Actions run, tag push, attestation, deploy, hosted migration or GitHub
settings read/write; no Windows host; no Gradle build or Android/desktop test run in this workstream;
`gitleaks`/`secretlint` were not installed (GitHub secret scanning/push protection are documented as
enabled in `docs/SECURITY_AUTOMATION.md`, live state unverified). Repo-root `evidence/` was created
by another workstream and was not touched or used by `ci-p3`.

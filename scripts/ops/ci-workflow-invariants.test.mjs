// Regression tests for the CI workflow's own controls (ARCH-03/ARCH-07): the PR path filters,
// the required-check gate jobs, action pinning, release guards/attestation permissions and the
// rule that pull requests never reach repository secrets.
//
// The path filters live inside workflow `run:` blocks, so this executes the workflows' own
// scripts with a fake `git` rather than re-implementing their patterns. Required-check gate
// scripts are executed the same way with each possible result combination.
//
// Run: node --test scripts/ops/ci-workflow-invariants.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflowsDir = path.join(repoRoot, '.github', 'workflows');
const workflowNames = readdirSync(workflowsDir)
  .filter((name) => name.endsWith('.yml'))
  .sort();

const readWorkflow = (name) => readFileSync(path.join(workflowsDir, name), 'utf8').replace(/\r\n/g, '\n');

function jobBlock(workflow, jobId) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${jobId}:`);
  assert.notEqual(start, -1, `workflow must define job ${jobId}`);
  const block = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(line) || /^\S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function jobIf(job) {
  const lines = job.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^    if: (.*)$/.exec(lines[index]);
    if (!match) continue;
    let value = match[1].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts = [];
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        if (lines[cursor].trim() === '') continue;
        if (lines[cursor].search(/\S/) <= 4) break;
        parts.push(lines[cursor].trim());
      }
      value = parts.join(' ');
    }
    return value;
  }
  return '';
}

/** Job IDs are the 2-space keys inside the top-level `jobs:` block. */
function jobIds(workflow) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === 'jobs:');
  assert.notEqual(start, -1, 'workflow must define jobs');
  const ids = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\S/.test(lines[index])) break;
    const match = /^  ([A-Za-z0-9_-]+):\s*$/.exec(lines[index]);
    if (match) ids.push(match[1]);
  }
  return ids;
}

/** Extracts every block-style (`run: |`) script in a job, dedented. */
function runScripts(job) {
  const lines = job.split('\n');
  const scripts = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s+)run: \|\s*$/.exec(lines[index]);
    if (!match) continue;
    const baseIndent = match[1].length;
    const body = [];
    let cursor = index + 1;
    for (; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (line.search(/\S/) <= baseIndent) break;
      body.push(line);
    }
    const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
    scripts.push(body.map((l) => (l.trim() ? l.slice(indent) : '')).join('\n').trimEnd());
    index = cursor - 1;
  }
  return scripts;
}

function singleRunScript(job, context) {
  const scripts = runScripts(job);
  assert.equal(scripts.length, 1, `${context}: expected exactly one run script in the job, found ${scripts.length}`);
  return scripts[0];
}

/** Runs a workflow's `changes` filter script against a controlled changed-file list. */
function runChangeFilter(workflowName, jobId, options = {}) {
  const {
    event = 'pull_request',
    files = [],
    pushBefore = '1111111111111111111111111111111111111111',
    pushAfter = '2222222222222222222222222222222222222222',
    pushBasePresent = true,
  } = options;
  const script = singleRunScript(jobBlock(readWorkflow(workflowName), jobId), `${workflowName} ${jobId}`);
  const dir = mkdtempSync(path.join(tmpdir(), 'nlk-ci-filter-'));
  try {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const outFile = path.join(dir, 'github-output.txt');
    const summaryFile = path.join(dir, 'summary.md');
    writeFileSync(outFile, '');
    writeFileSync(summaryFile, '');
    writeFileSync(
      path.join(bin, 'git'),
      '#!/usr/bin/env bash\n' +
        'if [ "$1" = "diff" ]; then printf \'%s\\n\' "$FAKE_CHANGED_FILES"; exit 0; fi\n' +
        'if [ "$1" = "cat-file" ]; then exit "${FAKE_CAT_FILE_STATUS:-0}"; fi\n' +
        'echo "fake git: unexpected arguments: $*" >&2; exit 2\n',
    );
    chmodSync(path.join(bin, 'git'), 0o755);
    // GitHub Actions' default bash shell is `bash --noprofile --norc -eo pipefail {0}`; use the
    // same flags so a failing `test` inside a gate script fails the step as it does in CI.
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: event,
        BASE_SHA: 'base-sha',
        HEAD_SHA: 'head-sha',
        PUSH_BEFORE: pushBefore,
        PUSH_AFTER: pushAfter,
        FAKE_CHANGED_FILES: files.join('\n'),
        FAKE_CAT_FILE_STATUS: pushBasePresent ? '0' : '1',
        GITHUB_OUTPUT: outFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    });
    assert.equal(result.status, 0, `${workflowName} ${jobId} filter failed:\n${result.stderr}\n${result.stdout}`);
    const outputs = {};
    for (const line of readFileSync(outFile, 'utf8').split('\n')) {
      const separator = line.indexOf('=');
      if (separator > 0) outputs[line.slice(0, separator)] = line.slice(separator + 1);
    }
    return outputs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runGate(script, env, workflowName) {
  const result = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  assert.ok(result.status === 0 || result.status === 1, `${workflowName}: unexpected exit ${result.status}\n${result.stderr}`);
  return result.status === 0;
}

// ---------------------------------------------------------------------------------------------
// Action pinning and trigger safety
// ---------------------------------------------------------------------------------------------

test('every third-party action is pinned to a full commit SHA and no workflow uses pull_request_target', () => {
  assert.ok(workflowNames.length >= 11, 'workflow discovery found too few workflows');
  for (const name of workflowNames) {
    const workflow = readWorkflow(name);
    assert.doesNotMatch(workflow, /^\s*pull_request_target:/m, `${name} must not use pull_request_target`);
    for (const match of workflow.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)) {
      const ref = match[1];
      if (ref.startsWith('./')) continue;
      assert.match(ref, /^[^@]+@[0-9a-f]{40}$/, `${name}: ${ref} must be pinned to a 40-character commit SHA`);
    }
  }
});

test('every workflow scopes its top-level token to read (or narrower) and never write-all', () => {
  for (const name of workflowNames) {
    const workflow = readWorkflow(name);
    assert.match(workflow, /^permissions:\s*\n/m, `${name} must declare top-level permissions`);
    assert.doesNotMatch(workflow, /^permissions:\s*write-all\s*$/m, `${name} must not request write-all`);
    assert.match(workflow, /^  contents: read\s*$/m, `${name} must default contents to read`);
  }
});

// ---------------------------------------------------------------------------------------------
// PR path filters (ARCH-07)
// ---------------------------------------------------------------------------------------------

const importKotlinWorkflows = [
  ['android.yml', '.github/workflows/android.yml'],
  ['desktop.yml', '.github/workflows/desktop.yml'],
  ['codeql.yml', '.github/workflows/codeql.yml'],
];

for (const [workflowName, self] of importKotlinWorkflows) {
  test(`${workflowName}: the Kotlin-input filter runs on shared scripts, locks, contracts and its own workflow`, () => {
    const cases = [
      [['docs/audits/report.md'], false],
      [['README.md'], false],
      [['web/src/App.tsx'], false],
      [['web/package-lock.json'], false],
      [['workers/attachments/src/index.ts'], false],
      [['supabase/migrations/20261220010000_x.sql'], false],
      [['.github/workflows/web.yml'], false],
      [['screenshots/web-notes.png'], false],
      [['scripts/ops/require-release-version.mjs'], true],
      [['scripts/ops/unreferenced-kotlin.baseline.json'], true],
      [['gradle/libs.versions.toml'], true],
      [['gradle.properties'], true],
      [['package-lock.json'], true],
      [['contracts/schema/note-row.json'], true],
      [['settings.gradle.kts'], true],
      [['composeApp/src/commonMain/Example.kt'], true],
      [['.github/dependabot.yml'], true],
      [[self], true],
    ];
    for (const [files, expected] of cases) {
      const output = runChangeFilter(workflowName, 'changes', { files });
      assert.equal(output.run, String(expected), `${workflowName}: ${files.join(', ')} should set run=${expected}`);
    }
  });
}

test('supabase.yml: the database filter covers migrations, every ops script and the root lockfile', () => {
  const cases = [
    [['supabase/migrations/20261220010000_x.sql'], true],
    [['supabase/tests/database/example.test.sql'], true],
    [['scripts/ops/require-migrations-applied.sh'], true],
    [['scripts/ops/note-write-race.test.sh'], true],
    [['package.json'], true],
    [['package-lock.json'], true],
    [['.github/workflows/supabase.yml'], true],
    [['.github/workflows/android.yml'], false],
    [['web/src/App.tsx'], false],
    [['workers/attachments/src/index.ts'], false],
    [['docs/audits/report.md'], false],
    [['README.md'], false],
  ];
  for (const [files, expected] of cases) {
    assert.equal(runChangeFilter('supabase.yml', 'changes', { files }).run, String(expected), files.join(', '));
  }
});

test('attachments-worker.yml: the Worker filter covers the Worker, its deploy test and every script the deploy runs', () => {
  const cases = [
    [['workers/attachments/src/index.ts'], true],
    [['workers/attachments/lifecycle.e2e.mjs'], true],
    [['scripts/ops/attachments-worker-deploy.test.mjs'], true],
    [['scripts/ops/retry-on-connect.sh'], true],
    [['scripts/ops/require-migrations-applied.sh'], true],
    [['package.json'], true],
    [['package-lock.json'], true],
    [['.github/workflows/attachments-worker.yml'], true],
    [['scripts/ops/require-release-version.mjs'], false],
    [['scripts/ops/setup-staging.sh'], false],
    [['web/src/App.tsx'], false],
    [['supabase/migrations/20261220010000_x.sql'], false],
    [['docs/audits/report.md'], false],
  ];
  for (const [files, expected] of cases) {
    assert.equal(runChangeFilter('attachments-worker.yml', 'changes', { files }).run, String(expected), files.join(', '));
  }
});

test('account-deletion-e2e.yml: the e2e filter covers the e2e script, Supabase, the Worker and the start helper', () => {
  const cases = [
    [['scripts/ops/account-deletion-e2e.mjs'], true],
    [['scripts/ops/retry-supabase-start.sh'], true],
    [['workers/attachments/lifecycle.e2e.mjs'], true],
    [['supabase/migrations/20261220010000_x.sql'], true],
    [['package-lock.json'], true],
    [['.github/workflows/account-deletion-e2e.yml'], true],
    [['scripts/ops/require-migrations-applied.sh'], false],
    [['web/src/App.tsx'], false],
    [['docs/audits/report.md'], false],
  ];
  for (const [files, expected] of cases) {
    assert.equal(runChangeFilter('account-deletion-e2e.yml', 'changes', { files }).run, String(expected), files.join(', '));
  }
});

test('desktop-rust.yml: rust and native-live inputs are selected separately on PRs', () => {
  const cases = [
    [['web/src/App.tsx'], { rust: 'false', native: 'true' }],
    [['web/e2e/sync-status.spec.ts'], { rust: 'false', native: 'true' }],
    [['web/playwright.config.ts'], { rust: 'false', native: 'true' }],
    [['web/.env.e2e'], { rust: 'false', native: 'true' }],
    [['web/README.md'], { rust: 'false', native: 'false' }],
    [['workers/attachments/src/index.ts'], { rust: 'false', native: 'true' }],
    [['desktop-rust/Cargo.toml'], { rust: 'true', native: 'true' }],
    [['rust-toolchain.toml'], { rust: 'true', native: 'true' }],
    [['contracts/note-row.json'], { rust: 'true', native: 'true' }],
    [['supabase/migrations/20261220010000_x.sql'], { rust: 'true', native: 'true' }],
    [['scripts/ops/retry-on-connect.sh'], { rust: 'true', native: 'true' }],
    [['package-lock.json'], { rust: 'true', native: 'true' }],
    [['gradle.properties'], { rust: 'true', native: 'false' }],
    [['SECURITY.md'], { rust: 'true', native: 'false' }],
    [['.github/workflows/desktop-rust.yml'], { rust: 'true', native: 'true' }],
    [['docs/audits/report.md'], { rust: 'false', native: 'false' }],
    [['README.md'], { rust: 'false', native: 'false' }],
  ];
  for (const [files, expected] of cases) {
    const output = runChangeFilter('desktop-rust.yml', 'changes', { files });
    assert.deepEqual({ rust: output.rust, native: output.native }, expected, files.join(', '));
  }
});

test('desktop-rust.yml: pushes with no usable base commit fail open and run every Rust job', () => {
  const zero = '0000000000000000000000000000000000000000';
  for (const options of [
    { event: 'push', files: ['docs/README.md'], pushBefore: zero, pushBasePresent: true },
    { event: 'push', files: ['docs/README.md'], pushBasePresent: false },
  ]) {
    const output = runChangeFilter('desktop-rust.yml', 'changes', options);
    assert.equal(output.rust, 'true');
    assert.equal(output.native, 'true');
  }
});

test('non-pull-request events always run the path-filtered workflows', () => {
  for (const [workflowName, jobId] of [
    ['android.yml', 'changes'],
    ['desktop.yml', 'changes'],
    ['codeql.yml', 'changes'],
    ['supabase.yml', 'changes'],
    ['attachments-worker.yml', 'changes'],
    ['account-deletion-e2e.yml', 'changes'],
  ]) {
    for (const event of ['push', 'workflow_dispatch']) {
      const output = runChangeFilter(workflowName, jobId, { event, files: ['docs/README.md'] });
      assert.equal(output.run, 'true', `${workflowName} on ${event} must run`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Required-check gate semantics (AUD-G04)
// ---------------------------------------------------------------------------------------------

const gateJobs = [
  ['android.yml', 'required-checks'],
  ['desktop.yml', 'required-checks'],
  ['supabase.yml', 'database-tests-gate'],
  ['attachments-worker.yml', 'verify-gate'],
  ['account-deletion-e2e.yml', 'e2e-gate'],
];

for (const [workflowName, jobId] of gateJobs) {
  test(`${workflowName}: ${jobId} fails closed unless changes succeeded and the work passed or was skipped for run=false`, () => {
    const job = jobBlock(readWorkflow(workflowName), jobId);
    assert.equal(jobIf(job), 'always()', `${workflowName} ${jobId} must always run`);
    const script = singleRunScript(job, `${workflowName} ${jobId}`);
    const cases = [
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'true', CHECK_RESULT: 'success' }, true, 'normal pass'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'true', CHECK_RESULT: 'failure' }, false, 'failed work'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'true', CHECK_RESULT: 'cancelled' }, false, 'cancelled work'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'false', CHECK_RESULT: 'skipped' }, true, 'correctly skipped'],
      [{ CHANGES_RESULT: 'failure', SHOULD_RUN: '', CHECK_RESULT: 'skipped' }, false, 'changes failed, work skipped'],
      [{ CHANGES_RESULT: 'cancelled', SHOULD_RUN: '', CHECK_RESULT: 'skipped' }, false, 'changes cancelled'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'false', CHECK_RESULT: 'success' }, false, 'run=false but work ran'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: '', CHECK_RESULT: 'skipped' }, false, 'missing run output'],
      [{ CHANGES_RESULT: 'success', SHOULD_RUN: 'true', CHECK_RESULT: 'skipped' }, false, 'run=true but work skipped'],
    ];
    for (const [env, expected, label] of cases) {
      assert.equal(runGate(script, env, `${workflowName} ${jobId}`), expected, `${workflowName} ${jobId}: ${label}`);
    }
  });
}

test('required-check names are provided by gate jobs that always run, and the gate names match branch protection', () => {
  const webBuild = jobBlock(readWorkflow('web.yml'), 'build');
  assert.match(webBuild, /^    name: Web build$/m);

  const android = jobBlock(readWorkflow('android.yml'), 'required-checks');
  for (const line of [
    '          - check: Android build',
    '          - check: instrumented (30)',
    '          - check: instrumented (36)',
  ]) {
    assert.ok(android.includes(`${line}\n`), `required-check gate must list ${line.trim()}`);
  }
  assert.match(android, /^    name: \$\{\{ matrix\.check \}\}$/m);

  const desktop = jobBlock(readWorkflow('desktop.yml'), 'required-checks');
  for (const check of ['Desktop build', 'windows-crypto', 'package']) {
    assert.match(desktop, new RegExp(`^          - check: ${check}$`, 'm'));
  }
  assert.match(desktop, /^    name: \$\{\{ matrix\.check \}\}$/m);

  for (const [workflowName, jobId, name] of [
    ['supabase.yml', 'database-tests-gate', 'database-tests'],
    ['attachments-worker.yml', 'verify-gate', 'Worker verify'],
    ['account-deletion-e2e.yml', 'e2e-gate', 'Account deletion e2e'],
    ['web.yml', 'e2e', 'Web e2e'],
  ]) {
    const job = jobBlock(readWorkflow(workflowName), jobId);
    assert.equal(jobIf(job), 'always()', `${workflowName} ${jobId} must always run`);
    assert.match(job, new RegExp(`^    name: ${name}$`, 'm'));
  }

  const webE2e = jobBlock(readWorkflow('web.yml'), 'e2e');
  const webScript = singleRunScript(webE2e, 'web e2e');
  assert.equal(runGate(webScript, { E2E_RESULT: 'success' }, 'web e2e'), true);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.equal(runGate(webScript, { E2E_RESULT: result }, 'web e2e'), false, `web e2e ${result}`);
  }
});

test('codeql: the required java-kotlin check cannot be skipped by a failed changes job', () => {
  const workflow = readWorkflow('codeql.yml');
  const analyze = jobBlock(workflow, 'analyze');
  assert.match(analyze, /^    name: Analyze \(\$\{\{ matrix\.language \}\}\)$/m);
  assert.match(jobIf(analyze), /!cancelled\(\)/, 'analyze must run when `changes` fails');
  assert.match(
    analyze,
    /SKIP: \$\{\{ matrix\.language == 'java-kotlin' && needs\.changes\.result == 'success' && needs\.changes\.outputs\.run != 'true' \}\}/,
    'java-kotlin may only be skipped when changes succeeded and said run=false',
  );
});

// ---------------------------------------------------------------------------------------------
// Release guards, signing boundary and attestation (ARCH-03)
// ---------------------------------------------------------------------------------------------

test('android.yml: tag guard runs before signing/build and again in the release job', () => {
  const workflow = readWorkflow('android.yml');
  const build = jobBlock(workflow, 'build');
  const release = jobBlock(workflow, 'release');
  assert.match(build, /- name: Require the tag to match the Android version\n\s+if: startsWith\(github\.ref, 'refs\/tags\/v'\)\n\s+env:\n\s+RELEASE_TAG: \$\{\{ github\.ref_name \}\}\n\s+run: node scripts\/ops\/require-release-version\.mjs/);
  assert.match(release, /- name: Require the tag to match the Android version\n\s+env:\n\s+RELEASE_TAG: \$\{\{ github\.ref_name \}\}\n\s+run: node scripts\/ops\/require-release-version\.mjs/);
});

test('android.yml: signing material, backend secrets and release uploads are tag-only', () => {
  const workflow = readWorkflow('android.yml');
  const build = jobBlock(workflow, 'build');
  const release = jobBlock(workflow, 'release');
  assert.match(build, /- name: Materialize release signing credentials\n\s+id: signing\n\s+if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(build, /- name: Build release APK and AAB with the hosted backend\n\s+if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(build, /- name: Verify release signatures\n\s+id: verify-signing\n\s+if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(build, /- name: Remove materialized signing credentials\n\s+if: always\(\) && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(build, /vars\.ANDROID_SIGNING_CERT_SHA256/);
  assert.match(release, /^    if: startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
  assert.match(release, /^    needs: \[build, instrumented\]$/m);
});

test('android.yml: the tag-only release job has the provenance permissions and attests the APK and AAB', () => {
  const workflow = readWorkflow('android.yml');
  const release = jobBlock(workflow, 'release');
  for (const line of ['contents: write', 'actions: read', 'id-token: write', 'attestations: write']) {
    assert.ok(release.includes(`      ${line}\n`), `release job must declare ${line}`);
  }
  assert.match(release, /uses: actions\/attest-build-provenance@[0-9a-f]{40}/);
  assert.match(release, /subject-path: \|\n\s+dist\/\*\.apk\n\s+dist\/\*\.aab\n\s+dist\/\*\.sha256/);
  // CI-P3-13: checksums are computed from the downloaded artifacts and precede the attestation and
  // `gh release create dist/*`, so the .sha256 sidecars are attested and attached with the APK/AAB.
  const checksumAt = release.indexOf('Generate SHA-256 checksums for the release artifacts');
  const attestAt = release.indexOf("Attest the release artifacts' build provenance");
  assert.ok(checksumAt !== -1 && attestAt !== -1 && checksumAt < attestAt, 'checksums must be generated before attestation');
  assert.match(release, /sha256sum -- "\$file" > "\$file\.sha256"/);
  assert.match(release, /gh release create "\$GITHUB_REF_NAME"[\s\S]*dist\/\*/);
  assert.match(release, /gh run download "\$GITHUB_RUN_ID" -R "\$GITHUB_REPOSITORY" -n release-apk -D dist/);
  assert.match(release, /gh run download "\$GITHUB_RUN_ID" -R "\$GITHUB_REPOSITORY" -n release-aab -D dist/);
  assert.match(release, /gh release create "\$GITHUB_REF_NAME"/);
  assert.match(release, /require-migrations-applied\.sh/);
  // Beta tags must publish as GitHub prereleases, never as the stable "Latest" release.
  assert.match(release, /prerelease=\(--prerelease\)/);
  assert.match(release, /case "\$GITHUB_REF_NAME" in\n\s+\*-\*\)/);
  assert.match(release, /--title "\$title" \\\n\s+"\$\{prerelease\[@\]\}" \\/);
  assert.match(release, /notes_file="docs\/releases\/\$\{GITHUB_REF_NAME#v\}\.md"/);
  assert.match(release, /--notes-file "\$notes_file"/);
  assert.match(release, /"\$\{notes_args\[@\]\}" \\/);
});

test('desktop-rust.yml: the publishing job is dispatch-from-main only with pinned version, migration guard, attestation and write scope', () => {
  const workflow = readWorkflow('desktop-rust.yml');
  const release = jobBlock(workflow, 'release');
  assert.equal(
    jobIf(release),
    "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.release_tag != '' && needs.test.result == 'success' && needs.audit.result == 'success'",
  );
  assert.match(release, /^    needs: \[changes, test, audit\]$/m);
  for (const line of ['contents: write', 'id-token: write', 'attestations: write']) {
    assert.match(release, new RegExp(`^      ${line}$`, 'm'));
  }
  assert.doesNotMatch(release, /^      actions: write$/m);
  assert.match(release, /ref: refs\/tags\/\${{ env\.RELEASE_TAG_INPUT }}/);
  assert.match(release, /Prove the checkout is the tag's commit/);
  assert.match(release, /Require every migration to be applied to the hosted database/);
  assert.match(release, /The package version is the release's/);
  assert.match(release, /NLK_REQUIRE_SIGNING: \$\{\{ vars\.REQUIRE_WINDOWS_SIGNING == 'true' && '1' \|\| '0' \}\}/);
  assert.match(release, /uses: actions\/attest-build-provenance@[0-9a-f]{40}/);
  // Never publish unless the tag's Rust gates passed; test/audit check out the requested tag.
  assert.match(release, /needs\.test\.result == 'success'/);
  assert.match(release, /needs\.audit\.result == 'success'/);
  // The attestation covers every attached asset: zip, SHA-256 sidecar and CycloneDX SBOM.
  assert.match(
    release,
    /subject-path: \|\n\s+desktop-rust\/target\/native-packages\/NotelikeusRust-\*\.zip\n\s+desktop-rust\/target\/native-packages\/NotelikeusRust-\*\.zip\.sha256\n\s+desktop-rust\/target\/native-packages\/NotelikeusRust-\*\.zip\.cdx\.json/,
  );
  assert.match(release, /gh release upload \$tag @files/);
});

test('desktop-rust.yml: a package must open its window on pull requests and before it is published', () => {
  const workflow = readWorkflow('desktop-rust.yml');
  const smoke = jobBlock(workflow, 'package-smoke');
  assert.equal(jobIf(smoke), "needs.changes.outputs.rust == 'true' && inputs.release_tag == ''");
  assert.match(smoke, /smoke-test\.ps1 -ZipPath \$zip\.FullName -Install/);
  assert.doesNotMatch(smoke, /secrets\./);
  assert.doesNotMatch(smoke, /continue-on-error/);
  const release = jobBlock(workflow, 'release');
  const tested = release.search(/smoke-test\.ps1 -ZipPath \$zip\.FullName -Install/);
  assert.ok(tested !== -1 && tested < release.indexOf('gh release upload'), 'release must smoke-test before it uploads');
});

test('only publishing jobs receive id-token/attestations or contents write, and those jobs are gated', () => {
  const allowedWriteJobs = new Map([
    ['android.yml', new Set(['release', 'dependency-submission'])],
    ['desktop-rust.yml', new Set(['release'])],
  ]);
  for (const name of workflowNames) {
    const workflow = readWorkflow(name);
    for (const jobId of jobIds(workflow)) {
      let job;
      try {
        job = jobBlock(workflow, jobId);
      } catch {
        continue;
      }
      const isPinned = /attest-build-provenance|attestations: write|id-token: write|contents: write/.test(job);
      if (!isPinned) continue;
      const allowed = allowedWriteJobs.get(name);
      assert.ok(allowed && allowed.has(jobId), `${name} ${jobId}: unexpected write/attestation permission`);
      if (jobId === 'dependency-submission') continue;
      assert.notEqual(jobIf(job), '', `${name} ${jobId}: publishing job must be gated by if`);
      assert.match(jobIf(job), /startsWith\(github\.ref, 'refs\/tags\/v'\)|github\.event_name == 'workflow_dispatch'/);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Rust release gate, tag checkout and pinned toolchain (CI-P3-04)
// ---------------------------------------------------------------------------------------------

test('desktop-rust.yml: release is gated on test and audit, and the gates check out the released tag', () => {
  const workflow = readWorkflow('desktop-rust.yml');
  const release = jobBlock(workflow, 'release');
  assert.match(release, /^    needs: \[changes, test, audit\]$/m);
  const condition = jobIf(release);
  for (const required of [
    "github.event_name == 'workflow_dispatch'",
    "github.ref == 'refs/heads/main'",
    "inputs.release_tag != ''",
    "needs.test.result == 'success'",
    "needs.audit.result == 'success'",
  ]) {
    assert.ok(condition.includes(required), `release if must require ${required}`);
  }
  // Local-stack integration lanes are deliberately not release gates (flaky local Docker/stack);
  // the required Windows Rust gates are. Changing that is an owner decision.
  assert.doesNotMatch(release, /^    needs: \[[^\]]*\b(?:live|native-live)\b/m);

  // On a release dispatch (release_tag set) every Rust gate checks out that tag; an empty
  // release_tag keeps the default ref so test-only dispatches, pushes and PRs still work.
  const tagCheckout = /ref: \$\{\{ inputs\.release_tag != '' && format\('refs\/tags\/\{0\}', inputs\.release_tag\) \|\| '' \}\}/;
  for (const jobId of ['test', 'audit', 'live', 'native-live']) {
    const job = jobBlock(workflow, jobId);
    assert.match(job, tagCheckout, `${jobId} must check out the released tag when release_tag is set`);
    assert.doesNotMatch(job, /ref: refs\/heads\/main/, `${jobId} must not pin main during a release dispatch`);
  }
  const releaseCheckout = jobBlock(workflow, 'release');
  assert.match(releaseCheckout, /ref: refs\/tags\/\$\{\{ env\.RELEASE_TAG_INPUT \}\}/);

  // A dispatch must set both change outputs true, so the gated jobs actually run rather than skip
  // into a satisfied release dependency.
  const changes = jobBlock(workflow, 'changes');
  assert.match(changes, /if \[ "\$GITHUB_EVENT_NAME" = "workflow_dispatch" \]; then\n\s+echo "rust=true" >> "\$GITHUB_OUTPUT"\n\s+echo "native=true" >> "\$GITHUB_OUTPUT"/);
});

test('desktop-rust.yml: native-live runs the notelikeus-app live tests and fails on a skip', () => {
  const nativeLive = jobBlock(readWorkflow('desktop-rust.yml'), 'native-live');
  assert.match(nativeLive, /- name: App live tests \(notelikeus-app\)/);
  // `signed_in_` would also match the offline failed_signed_in_store_load_preserves_guest_notes;
  // `between_installs` matches exactly the two live tests, which are named explicitly below.
  assert.match(nativeLive, /cargo test -p notelikeus-app --locked --lib -- --test-threads=1 --nocapture between_installs/);
  assert.doesNotMatch(nativeLive, /--nocapture signed_in_/);
  for (const name of [
    'signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes',
    'signed_in_images_upload_between_installs_and_delete_through_local_worker',
  ]) {
    assert.ok(nativeLive.includes(name), `the app live step must require the ${name} test to run and pass`);
  }
  assert.match(nativeLive, /NLK_REQUIRE_LIVE: '1'/);
  assert.match(nativeLive, /NLK_TEST_ATTACHMENTS_URL: http:\/\/127\.0\.0\.1:8787/);
  // The app live tests currently skip with eprintln instead of reading NLK_REQUIRE_LIVE, so the
  // step must reject a skip and require both tests to have run and passed.
  assert.match(nativeLive, /grep -q 'skipped:'/);
  assert.match(nativeLive, /test result: ok\\\. 2 passed; 0 failed/);
  const liveAt = nativeLive.indexOf('- name: Live tests');
  const appAt = nativeLive.indexOf('- name: App live tests');
  const stopAt = nativeLive.indexOf('- name: Stop local Supabase stack');
  assert.ok(liveAt !== -1 && appAt > liveAt && stopAt > appAt, 'app live tests must run after the native live tests and before teardown');
});

test('rust toolchain: rust-toolchain.toml pins an exact toolchain and every Rust job installs it', () => {
  const toolchainPath = path.join(repoRoot, 'rust-toolchain.toml');
  const toolchain = readFileSync(toolchainPath, 'utf8');
  const channel = /^channel = "([^"]+)"$/m.exec(toolchain)?.[1];
  assert.match(channel ?? '', /^\d+\.\d+\.\d+$/, 'rust-toolchain.toml must pin one exact stable version (not stable/beta/nightly or a range)');
  assert.match(toolchain, /^profile = "minimal"$/m);
  for (const component of ['clippy', 'rustfmt']) {
    assert.match(toolchain, new RegExp(`^components = \\[[^\\]]*"${component}"`, 'm'), `rust-toolchain.toml must include ${component}`);
  }

  const workflow = readWorkflow('desktop-rust.yml');
  assert.doesNotMatch(workflow, /rustup toolchain install (?:stable|beta|nightly)/, 'Rust jobs must not install a floating channel');
  assert.doesNotMatch(workflow, /rustup default stable/, 'Rust jobs must not set a floating default toolchain');
  assert.doesNotMatch(workflow, /rustup toolchain install \d+\.\d+\.\d+/, 'the workflow must install the active toolchain from rust-toolchain.toml, not duplicate the pin');
  for (const jobId of ['test', 'audit', 'live', 'native-live', 'release']) {
    const job = jobBlock(workflow, jobId);
    assert.match(job, /rustup toolchain install --profile minimal/, `${jobId} must install the pinned toolchain from rust-toolchain.toml`);
    assert.match(job, /cargo --version/, `${jobId} must print the installed cargo version for the run log`);
  }
  assert.match(jobBlock(workflow, 'test'), /rustup toolchain install --profile minimal --component clippy,rustfmt/, 'the test job needs clippy and rustfmt');

  // Changing the pin must trigger Rust CI: it is in the top-level push/PR paths and both filters.
  assert.equal((workflow.match(/^      - 'rust-toolchain\.toml'$/gm) ?? []).length, 2, 'rust-toolchain.toml must be in the push and pull_request paths');
  const changes = jobBlock(workflow, 'changes');
  assert.match(changes, /rust_paths='[^\n]*rust-toolchain\\\.toml\$/, 'the rust filter must include rust-toolchain.toml');
  assert.match(changes, /native_paths='[^\n]*rust-toolchain\\\.toml\$/, 'the native filter must include rust-toolchain.toml');
});

// ---------------------------------------------------------------------------------------------
// Wrangler exact pin (CI-P3-03)
// ---------------------------------------------------------------------------------------------

test('wrangler: one exact version is pinned in manifests, locks and every action/CLI invocation', () => {
  const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const rootLock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  const workerManifest = JSON.parse(readFileSync(path.join(repoRoot, 'workers/attachments/package.json'), 'utf8'));
  const workerLock = JSON.parse(readFileSync(path.join(repoRoot, 'workers/attachments/package-lock.json'), 'utf8'));
  const pin = rootManifest.devDependencies?.wrangler;
  assert.match(pin ?? '', /^\d+\.\d+\.\d+$/, 'root package.json must pin an exact wrangler version (no range)');
  assert.equal(rootLock.packages[''].devDependencies.wrangler, pin, 'the root lockfile must record the exact devDependency');
  assert.equal(rootLock.packages['node_modules/wrangler']?.version, pin, 'the root lockfile must resolve the pinned wrangler');
  assert.match(rootLock.packages['node_modules/wrangler']?.integrity ?? '', /^sha512-/, 'the pinned wrangler must be integrity-pinned in the lockfile');
  // The Worker CLI invocations resolve the root install via npx's parent-directory lookup. If the
  // Worker manifest ever declares its own wrangler it must be the same exact pin, never a range.
  if (workerManifest.devDependencies?.wrangler !== undefined) {
    assert.equal(workerManifest.devDependencies.wrangler, pin);
    assert.equal(workerLock.packages['']?.devDependencies?.wrangler, pin);
    assert.equal(workerLock.packages['node_modules/wrangler']?.version, pin);
  }

  const actionSteps = [];
  for (const name of workflowNames) {
    const workflow = readWorkflow(name);
    const versions = [...workflow.matchAll(/^\s*wranglerVersion:\s*(.+?)\s*$/gm)].map((match) => match[1]);
    for (const version of versions) assert.equal(version, `"${pin}"`, `${name}: wranglerVersion must be the exact pinned version`);
    for (const jobId of jobIds(workflow)) {
      const job = jobBlock(workflow, jobId);
      for (const step of splitSteps(job).steps) {
        if (!/uses: cloudflare\/wrangler-action@[0-9a-f]{40}/.test(step)) continue;
        const version = /^          wranglerVersion: "([^"]+)"$/m.exec(step)?.[1];
        assert.equal(version, pin, `${name} ${jobId}: every wrangler-action step must pass the exact wranglerVersion`);
        actionSteps.push(`${name} ${jobId}`);
      }
    }
  }
  assert.equal(actionSteps.length, 4, 'expected all four wrangler-action uses (Worker x2, Pages staging/production) to be pinned');
  assert.deepEqual([...new Set(actionSteps)].sort(), [
    'attachments-worker.yml deploy',
    'cloudflare-pages.yml deploy',
    'cloudflare-pages.yml deploy-preview',
  ]);

  // Every CLI invocation must use the repo-pinned install (--no-install) or an exact version; a
  // floating `npx wrangler` could fetch a new release with production credentials.
  const executableFiles = [
    ...workflowNames.map((name) => `.github/workflows/${name}`),
    'scripts/ops/setup-staging.sh',
    'scripts/ops/account-deletion-e2e.mjs',
    'scripts/ops/deploy-staging-pages.mjs',
    'web/package.json',
  ];
  for (const rel of executableFiles) {
    const text = readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
    const code = text.split('\n').filter((line) => !/^\s*(#|\/\/)/.test(line)).join('\n');
    assert.doesNotMatch(code, /npx\s+(?:--yes\s+)?wrangler(?![@\w.-])/, `${rel}: use npx --no-install wrangler or an exact wrangler@ version`);
    assert.doesNotMatch(code, /wrangler@(?:latest|4)(?=["'\s]|$)/, `${rel}: floating wrangler version specifier`);
    assert.doesNotMatch(code, /npm\s+(?:i|install)\s+wrangler(?![@\w.-])/, `${rel}: must not install a floating wrangler`);
  }
  const deletionScript = readFileSync(path.join(repoRoot, 'scripts/ops/account-deletion-e2e.mjs'), 'utf8');
  assert.match(deletionScript, /spawn\('npx', \['--no-install', 'wrangler', 'r2', 'object'/);
  const stagingPages = readFileSync(path.join(repoRoot, 'scripts/ops/deploy-staging-pages.mjs'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(stagingPages, /'--no-install',\n\s+'wrangler',/);
  assert.match(readFileSync(path.join(repoRoot, 'web/package.json'), 'utf8'), /npx --no-install wrangler pages deploy/);

  // Workflows that run `npx --no-install wrangler` must install the root lockfile first: that
  // install is what makes the pinned CLI resolvable from the Worker directory.
  for (const [name, jobId] of [
    ['account-deletion-e2e.yml', 'e2e'],
    ['desktop-rust.yml', 'native-live'],
  ]) {
    const job = jobBlock(readWorkflow(name), jobId);
    const npmCiAt = job.search(/npm ci\b/);
    const wranglerAt = job.indexOf('npx --no-install wrangler');
    assert.ok(npmCiAt !== -1 && wranglerAt !== -1 && npmCiAt < wranglerAt, `${name} ${jobId}: root npm ci must precede the pinned wrangler invocation`);
  }
  // Every wrangler-action deploy job that exists must either have a root npm ci before the action
  // (so the action finds the pinned install) or let the action install the exact wranglerVersion.
  for (const [name, jobId] of [
    ['attachments-worker.yml', 'deploy'],
    ['cloudflare-pages.yml', 'deploy'],
  ]) {
    const job = jobBlock(readWorkflow(name), jobId);
    assert.match(job, /npm ci\b/, `${name} ${jobId}: root npm ci should make the pinned Wrangler available to the action`);
  }
});

// ---------------------------------------------------------------------------------------------
// Pull-request secret isolation
// ---------------------------------------------------------------------------------------------

const safeJobIf =
  /github\.event_name == 'workflow_dispatch'|github\.event_name == 'workflow_run'|github\.ref == 'refs\/heads\/main'|startsWith\(github\.ref, 'refs\/tags\/v'\)/;
const safeStepIf = /github\.event_name == 'workflow_dispatch'|github\.event_name == 'workflow_run'|startsWith\(github\.ref, 'refs\/tags\/v'\)/;

function splitSteps(job) {
  const lines = job.split('\n');
  const stepsStart = lines.findIndex((line) => line === '    steps:');
  if (stepsStart === -1) return { preamble: job, steps: [] };
  const preamble = lines.slice(0, stepsStart).join('\n');
  const steps = [];
  let current = null;
  for (let index = stepsStart + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^      - /.test(line)) {
      if (current) steps.push(current.join('\n'));
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) steps.push(current.join('\n'));
  return { preamble, steps };
}

test('no pull-request-triggered job can read repository secrets without a dispatch/tag/main/workflow_run gate', () => {
  let checkedWorkflows = 0;
  for (const name of workflowNames) {
    const workflow = readWorkflow(name);
    if (!/^\s{2}pull_request:/m.test(workflow)) continue;
    checkedWorkflows += 1;
    for (const jobId of jobIds(workflow)) {
      let job;
      try {
        job = jobBlock(workflow, jobId);
      } catch {
        continue;
      }
      if (!/secrets\.[A-Za-z0-9_]+/.test(job)) continue;
      const block = jobIf(job);
      if (block && safeJobIf.test(block)) continue;
      const { preamble, steps } = splitSteps(job);
      assert.doesNotMatch(preamble, /secrets\.[A-Za-z0-9_]+/, `${name} ${jobId}: job-level secret on an ungated PR-reachable job`);
      for (const step of steps) {
        if (!/secrets\.[A-Za-z0-9_]+/.test(step)) continue;
        const stepIf = /^        if: (.+)$/m.exec(step)?.[1] ?? '';
        assert.match(stepIf, safeStepIf, `${name} ${jobId}: ungated step reads a secret on a PR-reachable job`);
      }
    }
  }
  assert.ok(checkedWorkflows >= 8, `expected at least 8 PR-triggered workflows, saw ${checkedWorkflows}`);
});

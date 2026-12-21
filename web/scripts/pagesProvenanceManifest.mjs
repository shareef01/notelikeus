import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA1_HEX_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Core Cloudflare Pages deployment artifacts that must always be present in `web/dist`
 * before a provenance manifest can be generated or verified.
 */
export const REQUIRED_PAGES_FILES = Object.freeze([
  '_headers',
  '_redirects',
  'captcha.html',
  'index.html',
  'manifest.webmanifest',
  'sw.js',
]);

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function validateRelativeArtifactPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new Error('Artifact path must be a non-empty string');
  }
  if (relPath.includes('\0') || relPath.includes('\\')) {
    throw new Error(`Unsafe artifact path characters: ${relPath}`);
  }
  if (relPath.startsWith('/') || relPath.endsWith('/')) {
    throw new Error(`Artifact path must be relative without leading/trailing slash: ${relPath}`);
  }
  const segments = relPath.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`Unsafe artifact path segment in: ${relPath}`);
    }
  }
  return relPath;
}

export function sha256File(filePath) {
  const buf = readFileSync(filePath);
  const digest = createHash('sha256').update(buf).digest('hex');
  return { sha256: digest, bytes: buf.length };
}

/**
 * Recursively collects every regular file in `distDir` as deterministically sorted POSIX
 * relative paths. Rejects symlinks and unsafe path segments (fail-closed).
 */
export function collectDistFiles(distDir) {
  const root = resolve(distDir);
  const stat = lstatSync(root);
  if (!stat.isDirectory()) {
    throw new Error(`Build output path is not a directory: ${distDir}`);
  }

  const results = [];
  function walk(absDir, relPrefix) {
    const entries = readdirSync(absDir).sort(compareCodeUnits);
    for (const name of entries) {
      const absPath = join(absDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      validateRelativeArtifactPath(relPath);
      const entryStat = lstatSync(absPath);
      if (entryStat.isSymbolicLink()) {
        throw new Error(`Symlinks are not permitted in deployment artifacts: ${relPath}`);
      }
      if (entryStat.isDirectory()) {
        walk(absPath, relPath);
      } else if (entryStat.isFile()) {
        results.push(relPath);
      } else {
        throw new Error(`Unsupported file type in deployment artifacts: ${relPath}`);
      }
    }
  }

  walk(root, '');
  results.sort(compareCodeUnits);
  return results;
}

function assertRequiredArtifactsPresent(filePaths) {
  const set = new Set(filePaths);
  for (const required of REQUIRED_PAGES_FILES) {
    if (!set.has(required)) {
      throw new Error(`Missing required deployment artifact: ${required}`);
    }
  }
  const hasJsAsset = filePaths.some((p) => p.startsWith('assets/') && p.endsWith('.js'));
  const hasCssAsset = filePaths.some((p) => p.startsWith('assets/') && p.endsWith('.css'));
  if (!hasJsAsset) {
    throw new Error('Missing required JavaScript bundle asset under assets/*.js');
  }
  if (!hasCssAsset) {
    throw new Error('Missing required CSS bundle asset under assets/*.css');
  }
}

function isPathInside(candidatePath, parentDir) {
  const resolvedCandidate = resolve(candidatePath);
  const resolvedParent = resolve(parentDir);
  return (
    resolvedCandidate === resolvedParent ||
    resolvedCandidate.startsWith(`${resolvedParent}/`) ||
    resolvedCandidate.startsWith(`${resolvedParent}\\`)
  );
}

/**
 * Generates deterministic `SHA256SUMS.txt` and `provenance-manifest.json` for `distDir`.
 * Refuses to write inside `distDir` so CI provenance metadata is never publicly deployed.
 */
export function generatePagesProvenanceManifest({
  distDir,
  outputDir,
  commitSha,
  treeSha,
  webVersion,
  runId = 'local',
  runAttempt = '1',
  environment = 'verify',
}) {
  if (!outputDir) {
    throw new Error('outputDir is required');
  }
  if (isPathInside(outputDir, distDir)) {
    throw new Error('Provenance outputDir must be outside distDir so CI metadata is never deployed');
  }
  if (!SHA1_HEX_PATTERN.test(commitSha)) {
    throw new Error(`Invalid commitSha (expected 40-char lowercase hex): ${commitSha}`);
  }
  if (!SHA1_HEX_PATTERN.test(treeSha)) {
    throw new Error(`Invalid treeSha (expected 40-char lowercase hex): ${treeSha}`);
  }
  if (typeof webVersion !== 'string' || webVersion.trim().length === 0) {
    throw new Error('webVersion must be a non-empty string');
  }

  const relPaths = collectDistFiles(distDir);
  assertRequiredArtifactsPresent(relPaths);

  const files = relPaths.map((relPath) => {
    const { sha256, bytes } = sha256File(join(distDir, relPath));
    return { path: relPath, sha256, bytes };
  });

  const manifest = {
    schemaVersion: 1,
    source: {
      commitSha,
      treeSha,
    },
    webVersion: webVersion.trim(),
    ci: {
      runId: String(runId),
      runAttempt: String(runAttempt),
      environment: String(environment),
    },
    fileCount: files.length,
    files,
  };

  const sha256SumsContent = `${files.map((f) => `${f.sha256}  ${f.path}`).join('\n')}\n`;
  const manifestJsonContent = `${JSON.stringify(manifest, null, 2)}\n`;

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'SHA256SUMS.txt'), sha256SumsContent, 'utf8');
  writeFileSync(join(outputDir, 'provenance-manifest.json'), manifestJsonContent, 'utf8');

  return {
    manifest,
    sha256SumsPath: join(outputDir, 'SHA256SUMS.txt'),
    manifestJsonPath: join(outputDir, 'provenance-manifest.json'),
  };
}

function parseSha256Sums(content) {
  const lines = content
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  const parsed = [];
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      throw new Error(`Malformed SHA256SUMS.txt line: ${line}`);
    }
    const [, sha256, relPath] = match;
    validateRelativeArtifactPath(relPath);
    parsed.push({ path: relPath, sha256 });
  }
  return parsed;
}

/**
 * Verifies that `distDir` matches `provenance-manifest.json` and `SHA256SUMS.txt` byte-for-byte
 * with zero missing, modified, or unexpected files. Fails closed on any discrepancy.
 */
export function verifyPagesProvenanceManifest({
  distDir,
  manifestDir,
  expectedCommitSha,
  expectedTreeSha,
}) {
  const manifestRaw = readFileSync(join(manifestDir, 'provenance-manifest.json'), 'utf8');
  const sumsRaw = readFileSync(join(manifestDir, 'SHA256SUMS.txt'), 'utf8');

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch (err) {
    throw new Error(
      `Invalid provenance-manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) {
    throw new Error('Unsupported or malformed provenance manifest schema');
  }
  if (typeof manifest.webVersion !== 'string' || manifest.webVersion.trim().length === 0) {
    throw new Error('Manifest has invalid webVersion');
  }
  if (!SHA1_HEX_PATTERN.test(manifest.source?.commitSha ?? '')) {
    throw new Error('Manifest has invalid source.commitSha');
  }
  if (!SHA1_HEX_PATTERN.test(manifest.source?.treeSha ?? '')) {
    throw new Error('Manifest has invalid source.treeSha');
  }
  if (expectedCommitSha && manifest.source.commitSha !== expectedCommitSha) {
    throw new Error(
      `Commit SHA mismatch: manifest=${manifest.source.commitSha} expected=${expectedCommitSha}`,
    );
  }
  if (expectedTreeSha && manifest.source.treeSha !== expectedTreeSha) {
    throw new Error(
      `Tree SHA mismatch: manifest=${manifest.source.treeSha} expected=${expectedTreeSha}`,
    );
  }
  if (manifest.fileCount !== manifest.files.length) {
    throw new Error(`Manifest fileCount (${manifest.fileCount}) != files.length (${manifest.files.length})`);
  }

  const sumsEntries = parseSha256Sums(sumsRaw);
  if (sumsEntries.length !== manifest.files.length) {
    throw new Error(
      `SHA256SUMS.txt entry count (${sumsEntries.length}) != manifest files (${manifest.files.length})`,
    );
  }

  const expectedByPath = new Map();
  let previousPath = null;
  for (let i = 0; i < manifest.files.length; i += 1) {
    const entry = manifest.files[i];
    const sumEntry = sumsEntries[i];
    validateRelativeArtifactPath(entry.path);
    if (!SHA256_HEX_PATTERN.test(entry.sha256)) {
      throw new Error(`Invalid SHA-256 digest in manifest for ${entry.path}`);
    }
    if (typeof entry.bytes !== 'number' || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
      throw new Error(`Invalid byte length in manifest for ${entry.path}`);
    }
    if (previousPath !== null && compareCodeUnits(previousPath, entry.path) >= 0) {
      throw new Error(`Manifest entries are not strictly deterministically sorted at ${entry.path}`);
    }
    if (sumEntry.path !== entry.path || sumEntry.sha256 !== entry.sha256) {
      throw new Error(`SHA256SUMS.txt disagrees with provenance-manifest.json at ${entry.path}`);
    }
    previousPath = entry.path;
    expectedByPath.set(entry.path, entry);
  }

  const actualPaths = collectDistFiles(distDir);
  assertRequiredArtifactsPresent(actualPaths);

  const actualSet = new Set(actualPaths);
  const missing = [];
  for (const pathKey of expectedByPath.keys()) {
    if (!actualSet.has(pathKey)) {
      missing.push(pathKey);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing deployment artifacts listed in manifest: ${missing.join(', ')}`);
  }

  const unexpected = [];
  for (const actualPath of actualPaths) {
    if (!expectedByPath.has(actualPath)) {
      unexpected.push(actualPath);
    }
  }
  if (unexpected.length > 0) {
    throw new Error(`Unexpected deployment artifacts not listed in manifest: ${unexpected.join(', ')}`);
  }

  for (const [relPath, expected] of expectedByPath.entries()) {
    const actual = sha256File(join(distDir, relPath));
    if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) {
      throw new Error(
        `Artifact integrity mismatch for ${relPath}: expected=${expected.sha256} (${expected.bytes}B), actual=${actual.sha256} (${actual.bytes}B)`,
      );
    }
  }

  return {
    verifiedCount: actualPaths.length,
    commitSha: manifest.source.commitSha,
    treeSha: manifest.source.treeSha,
    webVersion: manifest.webVersion,
  };
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function gitRevParse(repoRoot, rev) {
  return execFileSync('git', ['rev-parse', rev], { cwd: repoRoot, encoding: 'utf8' }).trim();
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const [command, ...rest] = process.argv.slice(2);
  const distDir = resolve(repoRoot, getArg(rest, '--dist') ?? 'web/dist');

  try {
    if (command === 'generate') {
      const outputDir = resolve(repoRoot, getArg(rest, '--out') ?? 'provenance');
      const pkg = JSON.parse(readFileSync(join(repoRoot, 'web', 'package.json'), 'utf8'));
      const commitSha = getArg(rest, '--commit') ?? gitRevParse(repoRoot, 'HEAD');
      const treeSha = getArg(rest, '--tree') ?? gitRevParse(repoRoot, 'HEAD^{tree}');
      const runId = getArg(rest, '--run-id') ?? process.env.GITHUB_RUN_ID ?? 'local';
      const runAttempt = getArg(rest, '--run-attempt') ?? process.env.GITHUB_RUN_ATTEMPT ?? '1';
      const environment = getArg(rest, '--env') ?? 'verify';

      const result = generatePagesProvenanceManifest({
        distDir,
        outputDir,
        commitSha,
        treeSha,
        webVersion: pkg.version,
        runId,
        runAttempt,
        environment,
      });
      console.log(
        `Generated Cloudflare Pages provenance manifest: ${result.manifest.fileCount} files (commit=${commitSha}, version=${pkg.version})`,
      );
    } else if (command === 'verify') {
      const manifestDir = resolve(repoRoot, getArg(rest, '--in') ?? 'provenance');
      const expectedCommitSha = getArg(rest, '--commit');
      const expectedTreeSha = getArg(rest, '--tree');

      const result = verifyPagesProvenanceManifest({
        distDir,
        manifestDir,
        expectedCommitSha,
        expectedTreeSha,
      });
      console.log(
        `Verified Cloudflare Pages provenance manifest: ${result.verifiedCount} files match byte-for-byte (commit=${result.commitSha}, version=${result.webVersion})`,
      );
    } else {
      console.error('Usage: node web/scripts/pagesProvenanceManifest.mjs <generate|verify> [options]');
      process.exit(1);
    }
  } catch (err) {
    console.error(`[pagesProvenanceManifest] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

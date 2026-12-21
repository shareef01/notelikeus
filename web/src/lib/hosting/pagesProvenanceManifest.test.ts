import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generatePagesProvenanceManifest,
  validateRelativeArtifactPath,
  verifyPagesProvenanceManifest,
} from '../../../scripts/pagesProvenanceManifest.mjs';

const COMMIT_SHA = '94b03bc165a80df485a7be5acc101867c3f97d9a';
const TREE_SHA = 'b2df15b3ca7ac5088b04f5908b2c70aadf36c983';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function seedValidDist(distDir: string): void {
  mkdirSync(join(distDir, 'assets'), { recursive: true });
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><script src="/assets/main-ABC.js"></script>');
  writeFileSync(join(distDir, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  writeFileSync(join(distDir, 'manifest.webmanifest'), '{"name":"Notelikeus"}');
  writeFileSync(join(distDir, 'captcha.html'), '<!doctype html><div>captcha</div>');
  writeFileSync(join(distDir, '_headers'), '/*\n  X-Content-Type-Options: nosniff\n');
  writeFileSync(join(distDir, '_redirects'), '/* /index.html 200\n');
  writeFileSync(join(distDir, 'assets', 'main-ABC.js'), 'console.log("notelikeus");');
  writeFileSync(join(distDir, 'assets', 'main-ABC.css'), 'body{margin:0}');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Cloudflare Pages artifact provenance manifest (DEF-04)', () => {
  it('generates deterministic SHA256SUMS.txt and provenance-manifest.json and verifies byte-for-byte', () => {
    const root = makeTempDir('nlk-prov-');
    const distDir = join(root, 'dist');
    const out1 = join(root, 'prov1');
    const out2 = join(root, 'prov2');
    seedValidDist(distDir);

    const gen1 = generatePagesProvenanceManifest({
      distDir,
      outputDir: out1,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
      runId: '50857019185',
      runAttempt: '1',
      environment: 'production',
    });
    const gen2 = generatePagesProvenanceManifest({
      distDir,
      outputDir: out2,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
      runId: '50857019185',
      runAttempt: '1',
      environment: 'production',
    });

    // Deterministic output across repeated runs
    expect(readFileSync(gen1.sha256SumsPath, 'utf8')).toBe(readFileSync(gen2.sha256SumsPath, 'utf8'));
    expect(readFileSync(gen1.manifestJsonPath, 'utf8')).toBe(readFileSync(gen2.manifestJsonPath, 'utf8'));
    expect(gen1.manifest.fileCount).toBe(8);

    const verified = verifyPagesProvenanceManifest({
      distDir,
      manifestDir: out1,
      expectedCommitSha: COMMIT_SHA,
      expectedTreeSha: TREE_SHA,
    });
    expect(verified).toEqual({
      verifiedCount: 8,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });
  });

  it('fails closed when a deployed artifact is modified after manifest generation', () => {
    const root = makeTempDir('nlk-prov-mod-');
    const distDir = join(root, 'dist');
    const provDir = join(root, 'prov');
    seedValidDist(distDir);

    generatePagesProvenanceManifest({
      distDir,
      outputDir: provDir,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });

    // Tamper with sw.js
    writeFileSync(join(distDir, 'sw.js'), 'self.addEventListener("fetch", () => { /* tampered */ });');

    expect(() =>
      verifyPagesProvenanceManifest({
        distDir,
        manifestDir: provDir,
        expectedCommitSha: COMMIT_SHA,
        expectedTreeSha: TREE_SHA,
      }),
    ).toThrow(/Artifact integrity mismatch for sw\.js/);
  });

  it('fails closed when a manifest-listed artifact is missing from distDir', () => {
    const root = makeTempDir('nlk-prov-miss-');
    const distDir = join(root, 'dist');
    const provDir = join(root, 'prov');
    seedValidDist(distDir);

    generatePagesProvenanceManifest({
      distDir,
      outputDir: provDir,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });

    unlinkSync(join(distDir, 'assets', 'main-ABC.js'));

    expect(() =>
      verifyPagesProvenanceManifest({ distDir, manifestDir: provDir }),
    ).toThrow(/Missing required deployment artifact|Missing required JavaScript bundle asset/);
  });

  it('fails closed when an unexpected extra file appears in distDir', () => {
    const root = makeTempDir('nlk-prov-extra-');
    const distDir = join(root, 'dist');
    const provDir = join(root, 'prov');
    seedValidDist(distDir);

    generatePagesProvenanceManifest({
      distDir,
      outputDir: provDir,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });

    writeFileSync(join(distDir, 'unexpected.js'), 'alert(1)');

    expect(() =>
      verifyPagesProvenanceManifest({ distDir, manifestDir: provDir }),
    ).toThrow(/Unexpected deployment artifacts not listed in manifest: unexpected\.js/);
  });

  it('rejects writing provenance inside distDir, commit/tree mismatches, symlinks, and unsafe paths', () => {
    const root = makeTempDir('nlk-prov-sec-');
    const distDir = join(root, 'dist');
    const provDir = join(root, 'prov');
    seedValidDist(distDir);

    // Refuses to write provenance metadata inside publicly deployed distDir
    expect(() =>
      generatePagesProvenanceManifest({
        distDir,
        outputDir: join(distDir, 'provenance'),
        commitSha: COMMIT_SHA,
        treeSha: TREE_SHA,
        webVersion: '2.10.3',
      }),
    ).toThrow(/must be outside distDir/);

    generatePagesProvenanceManifest({
      distDir,
      outputDir: provDir,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });

    // Commit SHA mismatch fails closed
    expect(() =>
      verifyPagesProvenanceManifest({
        distDir,
        manifestDir: provDir,
        expectedCommitSha: '0000000000000000000000000000000000000000',
      }),
    ).toThrow(/Commit SHA mismatch/);

    // Symlink in distDir fails closed
    symlinkSync(join(distDir, 'index.html'), join(distDir, 'link.html'));
    expect(() =>
      generatePagesProvenanceManifest({
        distDir,
        outputDir: provDir,
        commitSha: COMMIT_SHA,
        treeSha: TREE_SHA,
        webVersion: '2.10.3',
      }),
    ).toThrow(/Symlinks are not permitted/);

    // Unsafe path validation
    expect(() => validateRelativeArtifactPath('../secret')).toThrow(/Unsafe artifact path/);
    expect(() => validateRelativeArtifactPath('/etc/passwd')).toThrow(/relative/);
    expect(() => validateRelativeArtifactPath('assets\\bad.js')).toThrow(/Unsafe artifact path/);
  });

  it('fails closed on duplicate manifest entries and malformed manifest JSON', () => {
    const root = makeTempDir('nlk-prov-dup-');
    const distDir = join(root, 'dist');
    const provDir = join(root, 'prov');
    seedValidDist(distDir);

    const { manifest, manifestJsonPath, sha256SumsPath } = generatePagesProvenanceManifest({
      distDir,
      outputDir: provDir,
      commitSha: COMMIT_SHA,
      treeSha: TREE_SHA,
      webVersion: '2.10.3',
    });

    // Inject duplicate entry into both JSON and SHA256SUMS.txt
    const dupFiles = [manifest.files[0], manifest.files[0], ...manifest.files.slice(1)];
    writeFileSync(
      manifestJsonPath,
      `${JSON.stringify({ ...manifest, fileCount: dupFiles.length, files: dupFiles }, null, 2)}\n`,
    );
    writeFileSync(
      sha256SumsPath,
      `${dupFiles.map((f) => `${f.sha256}  ${f.path}`).join('\n')}\n`,
    );

    expect(() => verifyPagesProvenanceManifest({ distDir, manifestDir: provDir })).toThrow(
      /not strictly deterministically sorted/,
    );

    // Malformed JSON fails closed
    writeFileSync(manifestJsonPath, '{broken json');
    expect(() => verifyPagesProvenanceManifest({ distDir, manifestDir: provDir })).toThrow(
      /Invalid provenance-manifest\.json/,
    );
  });
});

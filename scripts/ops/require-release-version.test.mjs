import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  VERSION_PROPERTY,
  androidVersionNameFromProperties,
  versionFromTag,
  versionNameFromProperties,
  verifyReleaseVersion,
} from './require-release-version.mjs';

const script = fileURLToPath(new URL('./require-release-version.mjs', import.meta.url));

function properties(version) {
  return (
    '# Project-wide Gradle settings.\n' +
    'org.gradle.jvmargs=-Xmx2048m\n' +
    `notelikeus.versionName=${version}\n`
  );
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('accepts a matching tag and versionName', () => {
  assert.deepEqual(
    verifyReleaseVersion({ tag: 'v2.10.1', propertiesText: properties('2.10.1') }),
    { tag: 'v2.10.1', version: '2.10.1' },
  );
  assert.deepEqual(
    verifyReleaseVersion({
      tag: 'v2.11.0-rc.1',
      propertiesText: properties('2.11.0-rc.1'),
    }),
    { tag: 'v2.11.0-rc.1', version: '2.11.0-rc.1' },
  );
});

test('rejects a tag that names a different version, naming both values', () => {
  assert.throws(
    () => verifyReleaseVersion({ tag: 'v2.10.2', propertiesText: properties('2.10.1') }),
    (error) =>
      /tag v2\.10\.2 names version 2\.10\.2/.test(error.message) &&
      /notelikeus\.versionName in gradle\.properties is 2\.10\.1/.test(error.message),
  );
});

test('rejects malformed, empty and whitespace-padded tags', () => {
  for (const tag of ['', '2.10.1', 'v2.10', 'v2.10.1.0', 'v2.10.1+build', 'v2.10.1-', 'v2.10.1 ', ' v2.10.1', 'v2.10.1\n', 'release-2.10.1']) {
    assert.throws(() => versionFromTag(tag), /release tag/, `expected ${JSON.stringify(tag)} to be rejected`);
  }
  assert.equal(versionFromTag('v2.10.1-beta2'), '2.10.1-beta2');
});

test('reads the property tolerantly but fails loudly when it is missing, empty or repeated', () => {
  assert.equal(versionNameFromProperties('notelikeus.versionName = 2.10.1\r\n'), '2.10.1');
  assert.equal(versionNameFromProperties('  notelikeus.versionName=2.10.1  \n'), '2.10.1');
  assert.throws(() => versionNameFromProperties('notelikeus.versionCode=25\n'), /no notelikeus\.versionName/);
  assert.throws(() => versionNameFromProperties('notelikeus.versionName=\n'), /is empty/);
  assert.throws(
    () => versionNameFromProperties('notelikeus.versionName=2.10.1\nnotelikeus.versionName=2.10.2\n'),
    /defines notelikeus\.versionName 2 times/,
  );
  // A commented-out line does not count as the property.
  assert.equal(versionNameFromProperties('# notelikeus.versionName=1.0.0\nnotelikeus.versionName=2.10.1\n'), '2.10.1');
});

test('the repository gradle.properties carries a tag-compatible versionName', () => {
  const text = readFileSync(new URL('../../gradle.properties', import.meta.url), 'utf8');
  const version = androidVersionNameFromProperties(text, 'gradle.properties');
  assert.equal(verifyReleaseVersion({ tag: `v${version}`, propertiesText: text }).version, version);
});

test('an Android beta override changes the tag version while the release line stays numeric', () => {
  const text = properties('2.10.2') + 'notelikeus.androidVersionName=2.10.2-beta.1\n';
  assert.equal(versionNameFromProperties(text), '2.10.2');
  assert.equal(androidVersionNameFromProperties(text), '2.10.2-beta.1');
  assert.deepEqual(
    verifyReleaseVersion({ tag: 'v2.10.2-beta.1', propertiesText: text }),
    { tag: 'v2.10.2-beta.1', version: '2.10.2-beta.1' },
  );
  assert.throws(
    () => verifyReleaseVersion({ tag: 'v2.10.2', propertiesText: text }),
    (error) => /notelikeus\.androidVersionName in .* is 2\.10\.2-beta\.1/.test(error.message),
  );
  // An empty override falls back to the numeric release line.
  assert.equal(
    androidVersionNameFromProperties(properties('2.10.2') + 'notelikeus.androidVersionName=\n'),
    '2.10.2',
  );
});

test('CLI exits 0 for a matching tag supplied by argument or environment', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notelikeus-release-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gradle.properties');
  writeFileSync(file, properties('2.10.1'));

  const fromArg = runCli(['--tag', 'v2.10.1', '--properties', file]);
  assert.equal(fromArg.status, 0, fromArg.stderr);
  assert.match(fromArg.stdout, /Release tag v2\.10\.1 matches notelikeus\.versionName=2\.10\.1/);

  const fromEnv = runCli(['--properties', file], { RELEASE_TAG: 'v2.10.1' });
  assert.equal(fromEnv.status, 0, fromEnv.stderr);
});

test('CLI exits non-zero for a mismatched or malformed tag and reports the error', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notelikeus-release-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gradle.properties');
  writeFileSync(file, properties('2.10.1'));

  const mismatch = runCli(['--tag', 'v2.11.0', '--properties', file]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /::error::tag v2\.11\.0 names version 2\.11\.0/);
  assert.match(mismatch.stderr, /notelikeus\.versionName in .* is 2\.10\.1/);

  const malformed = runCli(['--tag', 'v2.10', '--properties', file]);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /::error::release tag "v2\.10" is not a vMAJOR\.MINOR\.PATCH tag/);

  const missing = runCli(['--properties', file], { RELEASE_TAG: '' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /::error::release tag is empty/);
});

test('CLI reads the default gradle.properties from the repository root regardless of cwd', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notelikeus-release-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoProperties = readFileSync(new URL('../../gradle.properties', import.meta.url), 'utf8');
  const version = androidVersionNameFromProperties(repoProperties);
  const result = spawnSync(process.execPath, [script, '--tag', `v${version}`], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(`notelikeus\\.(?:androidVersionName|versionName)=${version.replaceAll('.', '\\.')}`),
  );
});

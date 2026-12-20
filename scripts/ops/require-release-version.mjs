#!/usr/bin/env node
// Release-tag guard for Android (ARCH-03): a `v*` tag must name the version the APK/AAB carries.
//
// `androidApp/build.gradle.kts` sets `versionName` from `notelikeus.androidVersionName` in
// `gradle.properties` (falling back to `notelikeus.versionName`), and `composeApp` compiles that
// same value into `AppConfig.versionName` on Android. `notelikeus.versionName` stays the numeric
// release line shared with the web and Rust apps; the Android channel may carry a beta/rc suffix.
// Before this guard, pushing any `v*` tag published a release even if the tag and the version
// stamped on the artifact disagreed (e.g. a tag cut from main before the version bump merged).
// Rust already has the equivalent check in `desktop-rust.yml`; this is the Android counterpart and
// runs both in the build job (before signing) and in the release job (before publishing).
//
// Usage:
//   RELEASE_TAG=v2.10.1 node scripts/ops/require-release-version.mjs
//   node scripts/ops/require-release-version.mjs --tag v2.10.1 [--properties path/to/gradle.properties]
//
// Exit status 0 only when the tag is a well-formed release tag and its version equals
// `notelikeus.versionName`. The tag is read from the environment or `--tag`, never interpolated
// into a shell script.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..', '..');
const defaultPropertiesPath = path.join(repoRoot, 'gradle.properties');

export const VERSION_PROPERTY = 'notelikeus.versionName';
export const ANDROID_VERSION_PROPERTY = 'notelikeus.androidVersionName';

// Same shape `desktop-rust.yml` accepts for a release tag: anchored at both ends, so a suffix
// after the patch version is only allowed as a SemVer prerelease (`-rc.1`, `-beta2`, ...).
export const RELEASE_TAG_PATTERN = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** Returns the version a release tag names (the tag without its leading `v`). Throws on bad input. */
export function versionFromTag(tag) {
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('release tag is empty');
  }
  if (tag !== tag.trim()) {
    throw new Error(`release tag "${tag}" contains leading or trailing whitespace`);
  }
  if (!RELEASE_TAG_PATTERN.test(tag)) {
    throw new Error(
      `release tag "${tag}" is not a vMAJOR.MINOR.PATCH tag (optional -prerelease suffix only)`,
    );
  }
  return tag.slice(1);
}

/** Reads `notelikeus.versionName` from gradle.properties text. Throws when missing, empty or repeated. */
export function versionNameFromProperties(propertiesText, source = 'gradle.properties') {
  if (typeof propertiesText !== 'string') {
    throw new Error(`${source} could not be read as text`);
  }
  const values = propertiesText
    .split(/\r?\n/)
    .map((line) => {
      const match = /^\s*notelikeus\.versionName\s*=\s*(.*?)\s*$/.exec(line);
      return match ? match[1] : null;
    })
    .filter((value) => value !== null);
  if (values.length === 0) {
    throw new Error(`no ${VERSION_PROPERTY} in ${source}`);
  }
  if (values.length > 1) {
    throw new Error(`${source} defines ${VERSION_PROPERTY} ${values.length} times`);
  }
  if (values[0] === '') {
    throw new Error(`${VERSION_PROPERTY} in ${source} is empty`);
  }
  return values[0];
}

/**
 * Reads the Android channel version: `notelikeus.androidVersionName` when present, otherwise the
 * numeric release line in `notelikeus.versionName`. A beta release sets the former to e.g.
 * `2.10.2-beta.1` while web and Rust stay on `2.10.2`.
 */
export function androidVersionNameFromProperties(propertiesText, source = 'gradle.properties') {
  const values = (propertiesText ?? '')
    .split(/\r?\n/)
    .map((line) => {
      const match = /^\s*notelikeus\.androidVersionName\s*=\s*(.*?)\s*$/.exec(line);
      return match ? match[1] : null;
    })
    .filter((value) => value !== null);
  if (values.length > 1) {
    throw new Error(`${source} defines ${ANDROID_VERSION_PROPERTY} ${values.length} times`);
  }
  if (values.length === 1 && values[0] !== '') return values[0];
  return versionNameFromProperties(propertiesText, source);
}

/** Verifies that `tag` names the version in `propertiesText`; returns { tag, version } on success. */
export function verifyReleaseVersion({ tag, propertiesText, source = 'gradle.properties' }) {
  const expected = versionFromTag(tag);
  const hasAndroidOverride = (propertiesText ?? '')
    .split(/\r?\n/)
    .some((line) => /^\s*notelikeus\.androidVersionName\s*=/.test(line));
  const actual = androidVersionNameFromProperties(propertiesText, source);
  if (actual !== expected) {
    const property = hasAndroidOverride ? ANDROID_VERSION_PROPERTY : VERSION_PROPERTY;
    throw new Error(
      `tag ${tag} names version ${expected}, but ${property} in ${source} is ${actual}. ` +
        'Bump the Android version (notelikeus.androidVersionName or notelikeus.versionName) and ' +
        'versionCode before tagging, or tag the release commit.',
    );
  }
  return { tag, version: actual };
}

function parseArgs(argv) {
  let tag = process.env.RELEASE_TAG ?? '';
  let propertiesPath = process.env.GRADLE_PROPERTIES ?? defaultPropertiesPath;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--tag') {
      tag = argv[index + 1] ?? '';
      index += 1;
    } else if (argument === '--properties') {
      propertiesPath = argv[index + 1] ?? '';
      index += 1;
    } else if (argument === '--help' || argument === '-h') {
      console.log(
        'Usage: node scripts/ops/require-release-version.mjs --tag vX.Y.Z [--properties gradle.properties]\n' +
          '       RELEASE_TAG=vX.Y.Z node scripts/ops/require-release-version.mjs',
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return { tag, propertiesPath: path.resolve(process.cwd(), propertiesPath) };
}

function main() {
  try {
    const { tag, propertiesPath } = parseArgs(process.argv.slice(2));
    const propertiesText = readFileSync(propertiesPath, 'utf8');
    const source = path.relative(process.cwd(), propertiesPath) || propertiesPath;
    const { version } = verifyReleaseVersion({ tag, propertiesText, source });
    const hasAndroidOverride = propertiesText
      .split(/\r?\n/)
      .some((line) => /^\s*notelikeus\.androidVersionName\s*=/.test(line));
    const property = hasAndroidOverride ? ANDROID_VERSION_PROPERTY : VERSION_PROPERTY;
    console.log(`Release tag ${tag} matches ${property}=${version} (${source}).`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`::error::${message}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main();
}

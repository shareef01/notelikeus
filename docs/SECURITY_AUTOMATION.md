# Security automation notes

Repository workflows can pin Actions and scan code. Some protections are account- or org-level
and cannot be expressed as source in this tree.

## In-repo

| Workflow | What it does |
|---|---|
| `.github/workflows/codeql.yml` | CodeQL `security-extended` for JavaScript/TypeScript and Java/Kotlin |
| `.github/workflows/dependency-review.yml` | PR dependency review; fails on high+ severity advisories |
| `gradle/verification-metadata.xml` | sha256 pins for the Android/Desktop Gradle graph (see below) |
| Existing CI (`web.yml`, `android.yml`, `desktop.yml`, `supabase.yml`, …) | Lint, unit, build, pgTAP, Playwright; Desktop also runs `windows-crypto` (`desktopTest` on `windows-latest` for real DPAPI) |

Actions are pinned to immutable commit SHAs, consistent with the rest of this repository.

**Pinned tools and release gates (Phase 4, `docs/audits/2026-12-20-phase4/CI_SUPPLY_CHAIN_REVIEW.md`):**

- Wrangler is pinned exactly to `4.173.1` in root `package.json`/`package-lock.json`; the four
  `wrangler-action` steps pass `wranglerVersion: "4.173.1"`; every CLI call uses
  `npx --no-install` and CI runs `npm ci` first. Bump the pin, lock, workflows and invariant tests
  together.
- `rust-toolchain.toml` pins Rust `1.100.0` (clippy + rustfmt); every Rust CI job installs the
  active pinned toolchain. `desktop-rust.yml`'s `release` job `needs: [changes, test, audit]`,
  requires both results to be `success`, and checks out `refs/tags/<release_tag>` on a release
  dispatch.
- Provenance: Rust attestation covers the zip, `.sha256` and `.cdx.json`; Android tag releases
  generate `.sha256` sidecars from the downloaded APK/AAB and attest them. The two `notelikeus-app`
  live tests run in `native-live` with `NLK_REQUIRE_LIVE=1` and a strict no-skip/name/count guard.
- Not yet implemented (owner-gated): Android CycloneDX SBOM, production approval environments,
  tag/branch protection, hosted attestation verification, and historical Phase 2 local-secret
  handling. No hosted workflow was run in Phase 4; the first dispatch must prove the above.

## Account / repo settings

Open [Code security and analysis](https://github.com/shareef01/notelikeus/settings/security_analysis):

- **Dependency graph** — required for dependency-review (enabled; the compare API is live)
- **Dependabot alerts** / security updates — optional companion to PR review
- **Secret scanning** and push protection — enabled on this repository as of 2026-09

## Deferred

- Zone-level Worker abuse controls (F50) — not expressible as source; operator checklist in
  [`CLOUDFLARE_ZONE_CONTROLS.md`](CLOUDFLARE_ZONE_CONTROLS.md).

## Gradle dependency verification

`gradle/verification-metadata.xml` pins **sha256** checksums for artifacts resolved by the
Android/Desktop Gradle graph. Once this file is present, Gradle verifies every download.

**Regenerate after dependency / AGP / KGP bumps** (merge the updated file in the same PR):

```bat
gradlew.bat --no-configuration-cache --write-verification-metadata sha256 ^
  :composeApp:compileDebugKotlinAndroid :composeApp:compileKotlinDesktop ^
  :composeApp:desktopTest :composeApp:testDebugUnitTest ^
  :androidApp:assembleDebug :androidApp:assembleRelease help
```

Then fill any **CI-only platform artifacts** (Linux `aapt2`, `skiko-awt-runtime-linux-*`,
`desktop-jvm-linux-*`, and usually macOS `aapt2-osx`) by downloading from Google/Maven Central
and adding `<sha256>` entries — Windows generation alone will not pin them.

Signatures (`verify-signatures`) stay off for now — many Android artifacts are not signed in a
way Gradle's keyring expects; checksum pinning is the control we want.

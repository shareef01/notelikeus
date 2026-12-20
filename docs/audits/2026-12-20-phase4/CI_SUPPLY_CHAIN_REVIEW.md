# Phase 4 CI, provenance and supply-chain review

**Owner:** Agent 5 (`ci-p4`). **Full evidence:** [`evidence/ci/CI_P4_RESULT.md`](evidence/ci/CI_P4_RESULT.md)
and [`evidence/ci/P4_PROPOSALS.md`](evidence/ci/P4_PROPOSALS.md) + 10 selected logs.
**Commit:** `81871b4070b789595c463b1a9c58cdb437fea7fd` (13 modified + 1 new; only CI/scripts/root+web
package tooling/`rust-toolchain.toml`; no Worker source, migrations, app code or Phase 1–3 docs).
No hosted workflow dispatch, tag, release, deploy, attestation or GitHub setting/secret/branch
protection change was performed.

## 1. Verdict summary

| Item | Result |
|---|---|
| **CI-P3-03 exact Wrangler pin** | **FIXED-CODE VERIFIED (local)** — `wrangler: "4.173.1"` exact in root `package.json`/`package-lock.json` (Phase-3-tested version; `dist.shasum 1e4c1a1a31f7506a5b549447c14d49a548a6a05b`, engines node >=22.19.0; latest 4.176.0 not tested/pinned); all four `wrangler-action` uses pass `wranglerVersion: "4.173.1"`; every `npx wrangler` CLI call uses `--no-install` against the root install (`account-deletion-e2e.yml`, `desktop-rust.yml`, `setup-staging.sh`, `account-deletion-e2e.mjs`, `deploy-staging-pages.mjs`, `web/package.json`). Worker package/lock unchanged. |
| **CI-P3-04 Rust release gate + toolchain pin** | **FIXED-CODE VERIFIED (static/local)** — `release` `needs: [changes, test, audit]`; `if` requires dispatch on `main`, non-empty `release_tag`, `needs.test.result == 'success'` and `needs.audit.result == 'success'`; `test`/`audit`/`live`/`native-live` check out `refs/tags/<release_tag>` when supplied (empty tag keeps default ref); root `rust-toolchain.toml` pins exact `1.100.0` (minimal, clippy+rustfmt); every Rust job installs the active pinned toolchain; `rust-toolchain.toml` added to paths/filters. No hosted Windows run. |
| **Rust provenance subjects** | **FIXED-CODE** — attestation covers `.zip`, `.zip.sha256` and `.zip.cdx.json` (artifact/attach/upload lists already included all three). |
| **Android `.sha256` parity** | **FIXED-CODE** — tag-only `release` job computes `.sha256` sidecars from downloaded APK/AAB before attesting/attaching; `dist/*.sha256` in attestation subjects; `gh release create … dist/*`. |
| **F-R3 app live tests in CI** | **FIXED-CODE (job level)** — `native-live` runs the two `notelikeus-app` live tests with `NLK_REQUIRE_LIVE=1`; filter is `between_installs` (the earlier `signed_in_` filter also matched an offline test; caught by security and fixed); step requires both names, no `skipped:`, and `test result: ok. 2 passed; 0 failed`. Rust source unchanged (manual runs without env still skip silently; CI guard prevents green — proposal P4-CI-08). |
| Owner-gated items | **NOT IMPLEMENTED — proposals only**: Android CycloneDX SBOM; production approval environments; `v*`/branch protection; hosted attestation prerequisites; historical Phase 2 local-secret evidence; ARCH-05 dependency bump; docs drift (except current Phase 4 documentation). |

## 2. Verification (all local; no hosted run)

- `scripts/ops/ci-workflow-invariants.test.mjs`: **28/28 pass** (was 24/24; covers Wrangler pin,
  Rust release gate/tag checkout/toolchain pin, app-live tests, attestation/checksum subjects;
  security caught and ci-p4 fixed the `signed_in_` filter and CRLF-normalisation issues).
- Other ops node tests **23/23**; `require-migrations-applied.test.sh` **19/19**; retry tests
  **7 + 14 ok**; `setup-staging.test.sh` **9/9** (incl. new Wrangler preflight).
- `actionlint -shellcheck=` exit 0; with shellcheck only 2 pre-existing info notes
  (`android.yml:267` SC2012, `attachments-worker.yml:278` SC2016); PyYAML 12/12; `node --check`
  all `scripts/ops/*.mjs`; `bash -n` all except a pre-existing CRLF-in-worktree file (committed LF,
  untouched).
- Pinned Wrangler temp-copy verification (`/mnt` copy, removed after): root/worker `npm ci` exit 0;
  `npx --no-install wrangler --version` = **4.173.1** from root, worker, web; Worker oxlint 0/0,
  tsc exit 0, vitest **8 files / 210 tests**; `wrangler deploy --dry-run` exit 0 (40.96 KiB, no
  upload); local `wrangler dev` Ready + `GET /v1/account → 405`; `r2 object put/get --local`
  round-trip byte-identical; `pages deploy` help present.
- App-live guard simulation: pass → 0, skip → 1, old 3-test output → 1.
- Toolchain: `cargo 1.100.0`, `rustc 1.100.0`, clippy 0.1.100, rustfmt 1.11.0-stable; active
  toolchain resolves to 1.100.0 in `desktop-rust` with no download. (Host-local symlink for
  `~/.rustup/toolchains/1.100.0` avoided a 1.7 GB download on the 1.6 GB-free root; repo pins
  `1.100.0`.)

## 3. Owner-gated proposals (see `evidence/ci/P4_PROPOSALS.md`)

Android CycloneDX SBOM plugin + checksum regeneration (or approved alternative), production release
approval environments + tag protection, hosted attestation-support verification and tag-move TOCTOU
review, historical Phase 2 local-secret handling, ARCH-05 Material3/adaptive bump, docs drift
(OC-5), and optional app-live `NLK_REQUIRE_LIVE` source support. None implemented silently.

## 4. Residual / unverified

- No hosted workflow run: first PR/tag/dispatch must verify real attestation + new subjects,
  `wrangler-action` runtime install path (source-verified at pinned SHA), Windows release with
  pinned toolchain, and a real staging deploy.
- Release gate deliberately excludes local-stack `live`/`native-live` lanes from `needs`; owner may
  add them.
- Older tags cut before `rust-toolchain.toml` fall back to the runner's active toolchain.
- Local `npm ci` at repo root is now required before any `npx --no-install wrangler` command; CI
  jobs do this explicitly (root `node_modules` in the working copy was left untouched by ci-p4).

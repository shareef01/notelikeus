# Notelikeus 2.10.2 release execution record

**Date:** 2026-12-20 (CET) · **PR:** [#613](https://github.com/shareef01/notelikeus/pull/613) ·
**Merge commit:** `759144141a413ff627cdead081a9810c5ddc9bbb` ·
**Owner authorization:** explicit authorization for commit, push, PR, CI fixes, merge, Web production
deploy, Android BETA publication, and the rehearsed backend rollout. Windows and Android stable were
**not** released.

## 1. Versions and commit identity

| Item | Value |
|---|---|
| Web production | `2.10.2` |
| Android beta | `2.10.2-beta.1` (versionCode `26`, GitHub prerelease) |
| Rust/desktop release line | `2.10.2` (checks only; **no Windows release**) |
| Branch HEAD (all CI green, merged) | `ac84e59c` |
| Merge commit on `main` | `759144141a413ff627cdead081a9810c5ddc9bbb` |
| Android tag | `v2.10.2-beta.1` (annotated `ce3a5136`, tag object → `75914414`) |
| Phase 4 audited code equivalent | original `530ef2a5` → rewritten `5f133e60` |
| Phase 4 docs equivalent | original `b5e63f31` → rewritten `83481666` |
| Release commits | `f2a02638`, `9722a389`, `86ce3c52`, `ff771305`, `3e09c799`, `a5e99882`, `1d0c9473`, `40a7f923`, `ac84e59c` |

### History redaction (CI-P3-10)

GitHub push protection rejected the release branch because three Phase 2 QA log lines in history
contained the disposed local disposable-stack `sb_secret_` key. Those three lines were redacted to
`sb_secret_<redacted-local-stack-key>`; every commit, message, author and file was otherwise preserved
(22 commits rewritten; `4f97490b` → `453ec7e9` and descendants). The diff between the originally
audited code (`530ef2a5`) and its rewritten equivalent (`5f133e60`) is exactly those three redacted
lines. `docs/audits/2026-12-20-phase4/SHA_MAPPING.txt` records the full mapping. The backup branch
`backup/pre-secret-redaction` was never pushed.

## 2. Release-blocking fixes made during closure

- **P4-QA-002** (`86ce3c52`): after signing out, restored guest notes appeared only after a relaunch.
  Note flows now re-map when `GuestAdoptionBlocking` state changes; verified on device: guest note
  visible within 0.8 s of sign-out, no relaunch.
- **Detekt/CI gates** (`86ce3c52`, `1d0c9473`, `40a7f923`, `ac84e59c`): removed the unreferenced
  `ParkedGuestSnapshot.attachmentsByNote`; fixed `NotelikeusApp` catch structure and
  `GuestAdoptionCoordinator` complexity; aligned stale `MainViewModelTest` email-code expectations
  with the localized error mapping; built the reminder activity intent imperatively so CodeQL sees
  it as explicit; scoped CodeQL away from non-shipped `docs/audits/**` harness evidence and removed
  dynamic regex construction from an invariant test.
- **Versioning** (`ff771305`): `notelikeus.versionName=2.10.2` is the numeric release line shared by
  Web/Rust/MSI/version guards; `notelikeus.androidVersionName=2.10.2-beta.1` carries the Android
  beta label, so Cargo/Web stay `2.10.2` while the Android tag guard matches the beta tag.
- **Prerelease publishing** (`9722a389`): SemVer-suffixed tags publish as GitHub pre-releases with
  `docs/releases/<version>.md`; stable tags keep normal `--generate-notes` behaviour.

## 3. Hosted CI

- **PR #613:** 54/54 checks passed at `ac84e59c`; merged without bypassing protections
  (`mergeStateStatus: CLEAN`). Required checks included Web build + 16-project e2e matrix, Android
  build + instrumented API 30/36, Desktop/Rust core/native-live/windows-crypto, Supabase
  database-tests, Worker verify, account deletion e2e, CodeQL, Cloudflare Pages verify, dependency
  review.
- **CodeQL:** final run [50679719642](https://github.com/shareef01/notelikeus/actions/runs/50679719642)
  passed both languages; only the 3 pre-existing medium `js/file-access-to-http` alerts in
  `web/src/lib/attachments/r2AttachmentBlobStore.ts` (present on `main`) remain open. The 21
  high/medium alerts from audit harness scripts and the new implicit-PendingIntent high alert were
  eliminated (evidence paths ignored; production intent made explicit).
- **Post-merge `main` push:** Web CI
  [50681588428](https://github.com/shareef01/notelikeus/actions/runs/50681588428) succeeded
  (including the 8-project / 16-shard e2e matrix). Tag-triggered Desktop CI
  [50684105745](https://github.com/shareef01/notelikeus/actions/runs/50684105745) succeeded with no
  release job run (Windows not published).
- Note: duplicate push-main verification runs and unrelated Dependabot PR runs were cancelled to free
  hosted-runner capacity for the production rollout; they are not release gates.

## 4. Backend rollout (production)

Project `notelikeus` (`ddxmubeaeeomureolvbu`, West EU Ireland). **Exact pending set at rollout:**
`20261220000000` (attachment finalize note write lock), `20261220010000` (trusted Worker finalize),
`20261220020000` (`pull_changes` effective limit). Local 47 migrations; remote 44 through
`20261215000000`.

1. **Worker first** — dispatch
   [50681600873](https://github.com/shareef01/notelikeus/actions/runs/50681600873) on `main` with
   `allow_pending_migrations=20261220000000,20261220010000,20261220020000`; guard acknowledged exactly
   those three; production environment approved; deploy succeeded.
   - Final live version: **`b1221e6b-ae61-48bf-825b-58043e26bc98`** (secrets uploaded, redeployed).
   - Rollback target (previous): **`49d83456-643d-4ea0-baed-7f67e4d9ed78`** (2026-12-14).
   - Health: `GET /v1/account` → 405; unauthenticated `PUT /v2/attachments/1/1` → 401.
   - The Worker's old-schema fallback was verified in the Phase 4 local rehearsal before migration
     (11/11 checks); an authenticated production fallback upload was **not** exercised because doing
     so would require creating a production test account. This is a residual verification limitation,
     not a failure.
2. **Migrations** — dispatch
   [50683397677](https://github.com/shareef01/notelikeus/actions/runs/50683397677) on `main`
   (`target=production`, `confirm_project_ref=ddxmubeaeeomureolvbu`); preflight and database-tests
   passed; production environment approved; deploy succeeded.
   - Verified after: `supabase migration list --linked` shows `20261220000000`, `20261220010000`,
     `20261220020000` applied; `supabase db push --linked --dry-run` reports **"Remote database is up
     to date."**
3. **Backups/recovery:** project has WALG backups enabled; PITR is off and no physical backup snapshot
   was listed at rollout time. The three migrations are additive/authorization-tightening; the
   runbook's forward-fix and rollback instructions are unchanged. See `ROLLBACK_RUNBOOK.md` and §7.

## 5. Web production deployment

1. **Staging/preview first** — dispatch
   [50684063416](https://github.com/shareef01/notelikeus/actions/runs/50684063416) deployed
   `https://67c9a34c.notelikeus-dev.pages.dev`; smoke: HTTP 200, production CSP (production Supabase
   and Worker origins, no placeholder), `main-Dq9iCl7l.js` 200 containing version `2.10.2`
   (sha256 `0e58673d9acd67dd2282445aed8533e7182d9084e31757272194e931dff09327`), `sw.js` 200 (sha256
   `714b0b19ca55027e32839cf8274077718d6bc381d371badb7ee73fec1c583e0a`), `/captcha` 200.
2. **Production** — automatic `workflow_run` deploy
   [50682842569](https://github.com/shareef01/notelikeus/actions/runs/50682842569): the first attempt
   failed **closed** at the migration guard (`Not applied ... 20261220000000 20261220010000
   20261220020000`) before migrations; after migrations were applied the failed job was re-run and
   approved, and succeeded.
   - Live deployment: **`c714826f-506e-4618-851a-72bf85ef5742`** (`https://c714826f.notelikeus.pages.dev`),
     branch `main`, source `7591441`; production alias **https://notelikeus.pages.dev**.
   - Verified live: HTTP 200; production CSP; `main-Dq9iCl7l.js` and `sw.js` byte-identical to staging
     (same hashes above); bundle reports `2.10.2`; Playwright at 390×844 rendered the current
     welcome/auth gate ("Welcome to Notelikeus", Continue without an account, email OTP + Turnstile)
     with the service worker active; screenshot in
     `/mnt/dev-data/archive/notelikeus-release/qa/screens/live-production.png`.
   - **Rollback target:** previous production deployment
     **`df8cca30-5365-4e6b-b2b8-b4acbfc408d3`** (source `f46b3232`, `https://df8cca30.notelikeus.pages.dev`),
     with older `43f659bb-00b3-4842-b06e-27259899125f` and `f1e26250-6882-448e-940b-c93cd2d9d768`
     available.

## 6. Android beta publication

Tag `v2.10.2-beta.1` pushed at `main` merge commit `75914414`; workflow run
[50684105760](https://github.com/shareef01/notelikeus/actions/runs/50684105760) succeeded end to end
(changes, Android build, instrumented API 30, instrumented API 36, release).

- **Release:** [v2.10.2-beta.1](https://github.com/shareef01/notelikeus/releases/tag/v2.10.2-beta.1),
  title `Notelikeus 2.10.2-beta.1 (prerelease)`, **isPrerelease = true**, published
  `2026-12-20T21:57:43Z`. `v2.10.1` remains **Latest** (`releases/latest` → `v2.10.1`).
- **Assets:** `androidApp-release.apk` (13,149,106 bytes; sha256
  `cca8b89a12d5c02e65338a533bcdf066d72b1a63e6aa35976731eacda42e355e`), `androidApp-release.aab`
  (14,754,105 bytes; sha256 `fc8ba79993c66d1f0369191f6d51c55e969235f05781e6326e510547257a2d6d`),
  and matching `.sha256` sidecars. Downloaded assets match the sidecars byte-for-byte.
- **Identity/signing:** APK `versionCode=26`, `versionName=2.10.2-beta.1`; APK Signature Scheme V2
  certificate SHA-256 `b1fd1a24ce9f4bf2ee8308f585d322fe0cc4dce468778ff063af30ceb9b697de` — identical to
  the `ANDROID_SIGNING_CERT_SHA256` repository variable and the v2.10.1 release certificate; the
  workflow's `Verify release signatures` step passed before publishing.
- **Provenance:** `actions/attest-build-provenance` created build-provenance attestations for all four
  subjects (APK, AAB, both sidecars), signed via Sigstore/Rekor and uploaded:
  [attestation 84302513](https://github.com/shareef01/notelikeus/attestations/84302513). (`gh` 2.46 in
  this environment has no `gh attestation` subcommand; verified from the release job log and the
  public attestation URL returning HTTP 200.)
- **Upgrade + runtime on the signed release binary:** emulator API 37 was loaded with the stable
  v2.10.1 release APK (versionCode 25), and a guest note `Upgrade baseline` / `created on 2.10.1` was
  created. The signed beta APK was installed over it (versionCode 26, same signing certificate):
  the note survived, opened with identical content, and Settings displays `Version 2.10.2-beta.1`.
  Screenshots: `qa/screens/40-upgraded-beta-list.png`, `41-upgraded-beta-note.png`.
- **Windows:** `desktop.yml` tag checks passed ([50684105745](https://github.com/shareef01/notelikeus/actions/runs/50684105745));
  no Windows packaging/release ran and `desktop-rust` was not dispatched.

## 7. Rollback readiness

- **Web:** Cloudflare Pages retains previous production deployments; roll back by promoting
  `df8cca30-5365-4e6b-b2b8-b4acbfc408d3` (or redeploy `f46b3232`). The new build is a static-asset
  rollout; no database dependency was added beyond the applied migrations.
- **Worker:** previous version `49d83456-643d-4ea0-baed-7f67e4d9ed78` is the rollback target. **Do
  not roll the Worker back after migration `20261220010000`** without also reverting the database
  grant: the trusted-finalize migration revokes the user-token finalize grant, so the old Worker would
  fail on old RPC authorization. The supported rollback after migration is a forward fix (or the
  Worker's own old-schema fallback only applies *before* the migration lands). This is the key
  operational constraint of the Worker-first sequence.
- **Database:** WALG backups enabled; PITR off; no physical snapshot listed at rollout. Migrations are
  additive; prefer forward-fix over reverse DDL. Re-run `supabase db push --dry-run` to confirm state.
- **Android:** v2.10.1 stable remains Latest and installable; beta can be superseded by a later beta
  (same signing key `b1fd1a24ce9f4bf2ee8308f585d322fe0cc4dce468778ff063af30ceb9b697de`) or users can
  uninstall the beta / reinstall v2.10.1; guest/signed-in data upgrade compatibility verified (see
  §6).

## 8. Verification limits and outstanding items

- No production test account was created: authenticated production Worker upload/finalize (fallback
  before migration and trusted path after migration) was not exercised against production. Trusted
  finalize and preview upload were verified on the local 47-migration stack (valid 96×96 PNG: DB
  `size_bytes=304`, MIME `image/png`, owner key path, Worker PUT 200, R2 object, preview rendered).
- The 3 pre-existing medium CodeQL alerts in `web/src/lib/attachments/r2AttachmentBlobStore.ts` remain
  open (present on `main`; not introduced by this release).
- Windows desktop and Android stable were intentionally not released. Rust/desktop received tag
  checks only (no `desktop-rust` release dispatch).
- Local runtime QA used a debug build of commit `f2a02638` (identical code to the released branch for
  the verified behaviour, including P4-QA-002) with a LAN-backed local stack; the signed release
  binary was built separately by CI and verified for signing, version, upgrade and smoke.
- The debug-only "Test login" password path for an existing account failed with invalid credentials
  during QA; production email-OTP (verified end-to-end on device) and account creation via the debug
  tool worked. This does not affect production sign-in.
- Dependabot PRs #614–#616 remain open (unrelated dependency bumps; their CI was cancelled to prioritize
  rollout).

## 9. Cleanup and preservation

- Disposable p4qa stack stopped (`supabase stop --workdir ... --no-backup --yes`, exit 0); local QA
  Worker on :8796 stopped; QA emulator `emulator-5554` stopped; Gradle daemons stopped; QA worktree
  removed. No release process remains running on this host.
- Owner database container `supabase_db_notelikeus` was never started or modified by this release;
  all local database work used the separate disposable p4qa stack.
- Physical devices `31071FDH2007WT` (visible in adb) and `520c1f33` were never targeted; all adb
  commands used `-s emulator-5554`.
- `.audit/` remains untracked and preserved. `backup/pre-secret-redaction` remains local-only.
- The release branch history is preserved through merge commit `75914414` on `main`; the remote
  `audit/2026-12-20-phase4` branch was auto-deleted by the merge setting (local branch and archives
  remain).
- One superseded duplicate Supabase dispatch run (`50682933142`, created during the GitHub scheduling
  delay) remains queued without ever starting; it was not approved and applied nothing. It can be
  ignored/cancelled once GitHub lets the API cancel it.
- Working tree is clean on `main` (apart from untracked `.audit/`) after this documentation PR merged.

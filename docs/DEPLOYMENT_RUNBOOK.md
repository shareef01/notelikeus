# Deployment runbook

How a change on `main` reaches users: what deploys by itself, what needs a manual run, the order
that keeps clients and backend compatible, and how to undo each step.

Rewritten on 2026-11-10 from the workflows in `.github/workflows/` as they stand. It describes the
process, not one release: the earlier version of this file was the plan for the October 2026 audit
release, and is in the git history if those specifics are ever needed. If a workflow and this file
disagree, the workflow is right and this file needs fixing.

---

## 1. What deploys, and how

| Piece | Source | How it ships | Approval |
|---|---|---|---|
| Database migrations | `supabase/migrations/` | Manual run of `supabase.yml` from `main` | Type the project ref; `production` environment |
| Attachments Worker | `workers/attachments/` | Manual run of `attachments-worker.yml` from `main` | Type the Worker name and bucket; `production` environment |
| Web app | `web/` | Automatic after `Web CI` passes on a push to `main` (`cloudflare-pages.yml`) | `production` environment |
| Android | `androidApp/`, `composeApp/` | Push a `v*` tag (`android.yml`) | None beyond the tag |
| Windows (Rust) | `desktop-rust/` | Manual run of `desktop-rust.yml` from `main`, naming an existing release tag | None beyond the dispatch |
| Windows (Compose MSI) | `composeApp/` | Retired: v2.9.0 was the last release with an MSI (NLK-13, §8.2) | — |
| Sign-in emails, CAPTCHA | `supabase/templates/` | Manual run of `supabase-auth.yml` | Type the project ref; `production` environment |

The `production` environment has one required reviewer, so each job that names it waits in GitHub
Actions until it is approved.

Merging a pull request therefore ships **only the web app**. A merged migration or Worker change is
not live until its workflow is run by hand: a push to `main` runs their tests and skips their
`deploy` job.

Android is distributed only as the APK and AAB attached to the GitHub release. The app is not on
Google Play.

---

## 2. Order, and why

1. **Migrations**
2. **Attachments Worker**
3. **Web** (follows `main` once approved)
4. **Android**, then **Windows**

**Migrations first.** A client or Worker that calls a database function the hosted project does not
have yet fails for every user. The reverse is safe as long as a migration keeps the signatures that
released clients call, which is the rule migrations in this repository follow.

One deliberate exception is a **Worker-first contract migration**: when a migration revokes a grant
the old Worker still uses, the Worker that stops using it (and falls back while the migration is
pending) must be deployed first. `20261220010000` (DB-02, trusted attachment finalization) is that
case; section 5 has the exact sequence and the `allow_pending_migrations` acknowledgement. Phase 4
rehearsed this on a disposable stack (`docs/audits/2026-12-20-phase4/BACKEND_ROLLOUT_REHEARSAL.md`):
a 45-migration old DB (latest `20261220000000`) has the real pending pair
`{20261220010000, 20261220020000}`; the new Worker on the old DB worked 11/11 with the one-time
fallback warning, the Worker-first `migration up` upgraded to 47, and the **old Worker on the
migrated DB failed closed (403, no row, R2 orphan bytes)**. Do not roll the Worker back on a migrated
DB; see §11 and the Phase 4 rollback runbook.

Four jobs enforce this themselves. The Worker deploy, the web deploy, the Android `release` job and
the Rust `release` job run `scripts/ops/require-migrations-applied.sh` and stop if any committed
migration is missing from the hosted project. Deploy migrations before tagging anyway
(§7/§8 below).

**Android before Windows.** The Android tag creates the GitHub release. The Windows job attaches its
installer to a release that already exists and fails if there is none. The two Windows jobs are
independent of each other and can run in either order.

---

## 3. Before starting

**`main` is green.** Twelve checks block a merge, including the database tests, the Worker's
checks and the account-deletion end-to-end test, so a merged commit has passed them.

**Secrets.** Each deploy job fails early with a message naming a missing value, so a missing secret
costs seconds, not a half-applied deploy.

| Workflow | Secrets it reads |
|---|---|
| `supabase.yml` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF` (and the `STAGING_` pair for a staging run) |
| `attachments-worker.yml` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF` |
| `cloudflare-pages.yml` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_ATTACHMENTS_WORKER_URL`, `VITE_TURNSTILE_SITE_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF` (and `STAGING_VITE_*` for previews) |
| `android.yml` | `ANDROID_SIGNING_KEYSTORE_BASE64`, `ANDROID_SIGNING_STORE_PASSWORD`, `ANDROID_SIGNING_KEY_ALIAS`, `ANDROID_SIGNING_KEY_PASSWORD`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_ATTACHMENTS_WORKER_URL`, `NOTELIKEUS_CAPTCHA_PAGE_URL`; the `release` job also `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF` |
| `desktop.yml` (retired legacy Compose MSI; no release job consumes secrets) | — |
| `desktop-rust.yml` | `release` only: the `VITE_*` and captcha values above, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF`, and optional `WINDOWS_SIGNING_PFX_BASE64` / `WINDOWS_SIGNING_PFX_PASSWORD` (mandatory when repository variable `REQUIRE_WINDOWS_SIGNING=true`) |
| `supabase-auth.yml` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `TURNSTILE_SECRET_KEY`, and the `SMTP_*` set |

**Every release checks the database first.** The Android `release` job and the Rust `release` job
each link the hosted project and refuse to publish while a migration committed at the
released tag is not applied (`scripts/ops/require-migrations-applied.sh`), as the web and Worker
deploys already did. Deploy migrations before tagging.

**Pinned tooling (Phase 4).** Root `npm ci` installs the exact pinned Wrangler (`4.173.1`); every
CLI invocation uses `npx --no-install` and all four `wrangler-action` steps pass
`wranglerVersion: "4.173.1"` — run `npm ci` at the repository root before any deploy/staging script.
Rust jobs read root `rust-toolchain.toml` (`1.100.0`, clippy+rustfmt) and install that active
toolchain; the Rust `release` job now `needs: [changes, test, audit]`, requires both results to be
`success`, and checks out `refs/tags/<release_tag>` when supplied. Rust attestation covers the zip,
its `.sha256` and `.cdx.json`; Android tag releases generate and attest `.sha256` sidecars. The
hosted install/attestation path is verified only on the first real dispatch (Phase 4 did not run
any hosted workflow).

**There is no separate staging backend yet.** The web settings named staging reach the production
project (`docs/audit/REMAINING_WORK.md`, ENV-1). Production is the first real run of every migration,
which is why the steps below lean on the local test suites. The tools now refuse to pretend
otherwise: `scripts/ops/setup-staging.sh` exits before any network call when given the production
project ref, the production Worker name or the production bucket, and a `staging` dispatch of
`supabase.yml` fails when its staging ref is the production one. Creating the staging project,
Worker and bucket needs the owner's Supabase and Cloudflare accounts.

---

## 4. Migrations

Run `supabase.yml` from `main` (Actions → *Supabase CI* → *Run workflow*) with:

- `confirm_project_ref`: the project ref, typed out. A mismatch applies nothing. The typing is what
  makes this a decision and not a misclick; do not remove it.
- `target`: `production`.

A run from any other branch runs the tests and stops before `deploy`.

What the run does, in order:

- `preflight` checks the secrets and that the database password authenticates.
- `database-tests` resets a local database from the committed migrations and runs the pgTAP suite,
  so what is about to be pushed is what just passed.
- `deploy` prints `migration list --linked`, runs `db push --linked --yes`, and prints the list
  again. Supabase CLI 3 refuses a hosted push without `--yes` (or `SUPABASE_YES` exported in the
  shell); in CI the typed `confirm_project_ref` is the confirmation. Leave `--yes` off a manual
  push so the CLI still shows the pending list and asks.

**Verify:** in the second list, every migration has a remote entry.

---

## 5. Attachments Worker

Run `attachments-worker.yml` from `main` (Actions → *Attachments Worker CI* → *Run workflow*) with:

- `confirm_worker_name`: `notelikeus-attachments`, typed out.
- `r2_bucket`: the production bucket name, typed out.
- `allowed_origins`: only for a custom domain. `localhost` and the `notelikeus` Pages projects are
  always allowed.
- `rate_limit_requests` / `rate_limit_period`: leave the defaults (600 per 60 seconds) unless
  changing the limit on purpose. `0` removes Worker-level throttling.
- `allow_pending_migrations`: only for the Worker-first DB-02 rollout below. Type the exact pending
  migration version(s), comma-separated; leave empty for a normal migration-first deploy. Only the
  Worker-first-compatible versions (`20261220000000`, `20261220010000`, `20261220020000`) may be
  acknowledged; any other pending migration must be applied first.

The job refuses to deploy if a committed migration is not applied. It then writes `wrangler.toml`
(gitignored: it carries the account id and bucket), deploys, and uploads `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` as Worker secrets.

`SUPABASE_SERVICE_ROLE_KEY` is required and the deploy job now fails early when it is absent:
without it account deletion answers 503, deleted attachments never release their quota, the sweeps
do nothing, and uploads fail closed after `20261220010000`.

**Verify:** upload an image to a note, open the note on a second device, then delete the note and
confirm the image is gone after the next sweep.

### Attachment content-identity rollout (`20261211000000`, `20261214000000`)

`20261214000000_attachment_content_claims_prune` follows the claims migration: the per-note cap
counts only claims whose picture is not deleted for good, and a purged attachment row drops its
claim. Apply both together; both are additive and safe before the new Worker.

1. Rehearse on local Supabase from the committed migrations, then run `npm run supabase:test`
   and `npm --prefix workers/attachments test`. Hosted staging is not isolated today (§3); provision
   a separate project, Worker and bucket before doing any hosted R2 rehearsal.
2. Apply the additive migration while the previous Worker is still serving requests. Check the
   migration history **and** that PostgREST resolves `claim_note_attachment_content` under an
   authenticated test account in the isolated environment. The previous Worker does not call it.
3. Use the existing migration-gated Worker workflow. Do not set `ALLOW_LEGACY_ATTACHMENT_UPLOADS`
   in production. Without the RPC the new Worker returns a retryable 503 before writing or
   finalizing an upload; it does not silently bypass arbitration. A missing RPC in the isolated
   legacy rehearsal can only be bypassed by explicitly setting that variable to `true`.
4. On the isolated bucket, verify same bytes retry successfully, different bytes for the same ID
   return 409, a fresh download hashes to the original bytes, and deletion still works. Check
   logs for schema-out-of-date responses and object/claim disagreement. Exercise a legacy client
   without the optional hash header too.
5. Existing objects are not rewritten in bulk. A committed object without hash metadata is hashed
   on PUT retry and bound to the bytes already in storage; GET remains compatible with untagged
   objects. Investigate disagreements and missing objects without force-rebinding a claim.
6. If the Worker needs rollback, keep the additive migration and the claims. A version predating
   claims does **not** enforce them: keep uploads paused if that is the only rollback candidate,
   or roll forward to a compatible fix. Never delete claims to make a retry pass. Re-run the
   isolated integrity checks before reopening writes.

### Attachment trusted-finalization rollout (`20261220010000`, DB-02)

`finalize_note_attachment_put_worker` is granted to `service_role` only. The migration revokes
EXECUTE on the old seven- and six-argument `finalize_note_attachment_put` from PUBLIC, anon and
authenticated, so the Worker must be live before the migration is applied. The new Worker calls the
trusted RPC when it exists and falls back to the old user-token RPC only when PostgREST reports it
missing (an old database), which makes this one Worker-first sequence safe.

1. Rehearse locally: `npm run supabase:reset`, `npm run supabase:test`,
   `npm --prefix workers/attachments test`, and
   `bash scripts/ops/attachment-finalize-delete-race.test.sh`. Confirm the two negative-control
   runs (`ATTACHMENT_RACE_CONTROL=note-lock` and `finalize-locks`) exit 0 because their checks fail.
2. Confirm the Worker's `SUPABASE_SERVICE_ROLE_KEY` secret is configured. The deploy job refuses to
   run without it; this is a release precondition, because after the migration an upload without it
   fails closed.
3. Run `attachments-worker.yml` from `main` with `allow_pending_migrations` set to the exact pending
   version(s) — for this migration, `20261220010000`. The deploy job still fails on any other
   pending migration or a mismatched list. The new Worker is now running against the old schema and
   uses the legacy finalize fallback.
4. Smoke an upload and download through the Worker while the migration is still pending (old-DB
   fallback path), and verify the Worker log does not report a schema error on normal finalization.
5. Run `supabase.yml` (`target: production`, typed project ref) to apply `20261220010000` (and any
   other pending migrations; on a DB that has not yet applied `20261220020000`, include it in the
   pending set — Phase 4's 45-migration baseline had exactly `{20261220010000, 20261220020000}`).
   Verify `migration list --linked` shows it applied. The migration guard, not the operator, must
   compute/verify the exact pending set; never widen the allowlist ad hoc.
6. Smoke an upload, retry, and delete on a throwaway note: the new Worker now uses the service-role
   `finalize_note_attachment_put_worker`, the row's `size_bytes`/`mime_type` match the bytes stored,
   and a direct `POST /rest/v1/rpc/finalize_note_attachment_put` as an authenticated user answers
   403/`42501`. Confirm `finalize_note_attachment_put_worker` answers 403/`42501` for that user too.
7. **Rollback order:** first apply a reversal migration that restores `GRANT EXECUTE` on both old
   finalize overloads to `authenticated` and drops the trusted RPC/core; then roll the Worker back
   with `wrangler rollback` (or the previous commit). The new Worker keeps working after the
   reversal because it falls back when the trusted RPC is absent; rolling the Worker back first
   while the grant is still revoked would make every upload fail. Phase 4 rehearsed the full
   reversal: new Worker on reversed DB 11/11 (fallback warning once), old Worker 11/11, then clean
   recovery to 47/trusted. Reopened legacy trust accepts caller-supplied size/MIME — keep the
   window short and monitored; prefer roll-forward.

---

## 6. Web

Nothing to run. After `Web CI` passes on a push to `main`, `cloudflare-pages.yml` starts a `deploy`
job that waits for approval on the `production` environment. Once approved it:

- skips if `main` has moved on since, so an older commit never replaces a newer deploy;
- stops if a committed migration is not applied;
- builds, checks the build output, and deploys to the `notelikeus` Pages project.

Several merges in a row queue several deploys. Approving the newest is enough; the older ones skip
themselves.

**Verify:** close every tab of the site, then open it. The service worker keeps serving the previous
build until then. Do not hard-reload with other tabs open for a release that raises the local database
version (below).

### 6.1 Web local database version

Notes on a device live in IndexedDB, at `NOTES_DB_VERSION` (`web/src/lib/local/constants.ts`).
Version 3 shuts out builds that write a whole note without comparing it first. A build that asks for
a lower version than the browser holds cannot open the notes at all.

So once a build with version 3 has been live:

- **Never roll the web app back to a build older than the first one with version 3.** Its users would
  see their notes as unavailable until a newer build replaced it. Nothing is deleted.
- **Fix forward.** Revert the faulty change in a new commit that keeps everything below:
  - the database version at 3 or higher;
  - compare-and-write (`writeNotesAtomically`), deletion markers and `removedImages`.
  Keeping the number alone is not enough: a build that opens version 3 and writes without these can
  overwrite notes again.
- A later, incompatible change to how notes are written needs a higher version.

Before the release that first raises it, and after any change to the version or to the update flow:

```bash
cd web && npm run check:mixed-version
```

It runs the last version 2 build beside the working tree's build in one Chromium profile. It needs
full git history and is not part of CI. A release tab left open through a hard reload cannot save:
its draft stays on screen to be copied, and if the new service worker takes over at that moment,
typing still inside the one-second autosave delay is lost.

---

## 7. Android

1. Open a release pull request that bumps the version in all of these, as `chore(release): X.Y.Z`:
   - `gradle.properties`: `notelikeus.versionName` is the numeric release line shared by web and
     Rust (`X.Y.Z`); `notelikeus.androidVersionName` is the Android channel version and may carry
     a beta suffix (`X.Y.Z-beta.N`). The tag must equal `v` + the Android version; a stable release
     can omit the override (it defaults to `versionName`).
   - `desktop-rust/Cargo.toml` (`[workspace.package] version`, the stable release line) and
     `desktop-rust/Cargo.lock` (`cargo update --workspace --offline`). `desktop-rust.yml` fails
     when the two versions differ. Do **not** run the Rust release (§8.1) for a beta tag: a
     prerelease tag has no Windows package.
   - `androidApp/build.gradle.kts` (`versionCode`, plus one — `26` for 2.10.2-beta.1)
   - `web/package.json` and `web/package-lock.json` (web production version, e.g. `2.10.2`)
   - `CHANGELOG.md` and any dated release notes in `docs/releases/`
   - `SECURITY.md` (the supported `X.Y.x` line). `desktop-rust.yml` fails when it is missing.
2. Merge it, then confirm migrations and the Worker are deployed (§4, §5) **before** tagging: the
   release job refuses to publish while a migration committed at the tag is not applied.
3. Tag the merged commit and push the tag:

   ```bash
   git tag vX.Y.Z            # stable
   git tag vX.Y.Z-beta.1     # Android beta / prerelease
   ```

   ```bash
   git push origin vX.Y.Z    # or vX.Y.Z-beta.1
   ```

`android.yml` builds the signed APK and AAB, runs the unit and instrumented tests, and creates the
GitHub release `vX.Y.Z` with both files and generated notes. A tag with a SemVer suffix
(`v2.10.2-beta.1`, `-rc.1`) is published with `--prerelease` and does **not** become the stable
"Latest" release; when `docs/releases/<version>.md` exists it is used as the release notes. Stable
`vX.Y.Z` tags keep `--generate-notes`. Only tag a beta when the Android beta is intended; do not
tag stable `v2.10.2` until a stable Android/Windows release is approved.

Both the build and release jobs run `scripts/ops/require-release-version.mjs`; the tag must equal
`v` + `notelikeus.versionName`, so bump `versionName` and `versionCode` together before tagging.
The tag-only release job now also writes a GitHub build-provenance attestation for the APK/AAB
(requires repository attestation support; the step fails closed if unavailable). Verify a download
with `gh attestation verify <file>.apk --repo shareef01/notelikeus`. No SBOM is attached to the
Android release yet; dependency submission remains repo-level. The release job still has no
`environment: production` reviewer gate — tag protection is the control unless the owner adds one.
The legacy Kotlin Compose MSI is not released (§8.2).

**Verify:** the release exists with an `.apk` and an `.aab`; install the APK over the previous
version on a device and confirm notes are still there and a sync completes.

---

## 8. Windows

Each stable release carries one Windows package, the native Rust app (§8.1). The Compose MSI was
released up to v2.9.0 (§8.2). Android beta/prerelease tags do not include a Windows package and do
not trigger `desktop-rust.yml`; the previous stable Windows release remains available.

### 8.1 Rust package

After the Android release exists, run `desktop-rust.yml` from `main` (Actions → *Rust desktop* →
*Run workflow*) with:

- `release_tag`: the tag just released, for example `vX.Y.Z`. Left empty, the run only tests.
- `replace_existing_asset`: leave unticked. Tick it only to replace a package already attached to that
  release; without it, an existing package of the same name stops the job.

The job checks out the tag and refuses it if its `desktop-rust` version is not the release's (every
tag up to v2.8.0 still carries 0.1.0). It compiles the hosted backend in from the same secrets the
MSI used, and refuses to build without them. Then it runs `desktop-rust/packaging/native/package.ps1`,
installs the zip on the runner and starts the installed app against a throwaway data folder, failing
unless its window opens and stays open (`smoke-test.ps1`, which pull requests also run on a package
they build). Only after that does it attach `NotelikeusRust-X.Y.Z-x86_64-pc-windows-msvc.zip`, its `.sha256` and its
CycloneDX `.cdx.json` SBOM to the release; since Phase 4 all three are provenance-attestation
subjects (`docs/audits/2026-12-20-phase4/CI_SUPPLY_CHAIN_REVIEW.md`). The job now requires the
tag's Rust `test` and `audit` jobs to succeed first, and builds with the pinned `1.100.0` toolchain.

The zip holds `install.ps1`, a per-user install (no administrator rights) into
`%LOCALAPPDATA%\Programs\NotelikeusRust` with a Start menu entry and an Installed apps entry. Notes
live in `%APPDATA%\NotelikeusRust`, apart from the Compose app's data, so both can be installed side
by side. Nothing is copied from one to the other. **Authenticode signing is opt-in:** it turns on
when `WINDOWS_SIGNING_PFX_BASE64` / `WINDOWS_SIGNING_PFX_PASSWORD` are configured, and
`REQUIRE_WINDOWS_SIGNING=true` makes them mandatory and fails the build without them. The current
default release workflow runs unsigned unless those secrets/vars are set (Phase 3 owner decision
#14; see `docs/audits/2026-12-20-phase3/CI_SUPPLY_CHAIN_REVIEW.md`).

**Verify:** download the zip, check it against the `.sha256`, run `install.ps1`, sign in, and confirm
a sync completes and the window stays responsive while it runs. To only check that a package that is
already published installs and opens, run the workflow with `smoke_release_tag` set to its tag and
`release_tag` empty; that publishes nothing.

### 8.2 Compose MSI (retired)

v2.9.0 was the last release with `Notelikeus-<version>.msi` (NLK-13), and `desktop.yml` no longer
has the job that attached it. The Rust app keeps its own notes, so MSI users move theirs by signing in
and syncing, or by choosing **Export backup from this device** in the MSI's settings and **Import** in
the Rust app's settings.

---

## 9. Sign-in emails and CAPTCHA

Only when the email templates in `supabase/templates/`, the SMTP settings or the CAPTCHA setting
need to change. Run `supabase-auth.yml` with `confirm_project_ref` typed out.

Leave `enable_captcha` unticked on a routine run. Unticked, the run leaves the hosted CAPTCHA
setting and the hourly email limit as they are. Ticked, it turns CAPTCHA on for code requests,
which refuses requests from any installed Android or Windows build older than the CAPTCHA release.

`supabase config push` is deliberately not used: it would push the local stack's auth settings,
including local redirect URLs, over production's.

---

## 10. After a deploy

Use a throwaway account, and two clients signed into it where a check says so.

1. **Sync:** create a note on one client; it appears on the other.
2. **Attachments:** add an image on one client; it loads on the other.
3. **Cloud wipe:** delete all cloud data on one client. The other must say the cloud data was
   deleted, upload nothing and keep its local notes.
4. **Restore fence:** delete a note on one client, edit it on the other, then restore it on the
   first. The restore must be refused and the edit kept.
5. **Account deletion:** delete the throwaway account. Signing in again must not bring the notes
   back.

---

## 11. Rollback

| Piece | How to undo |
|---|---|
| Migrations | There are no down migrations. Write a new migration that reverses the specific change and deploy it the same way. Reverting the code alone leaves the schema ahead of the clients. |
| Attachments Worker | `wrangler rollback` to the previous version, or check out the previous commit and deploy that. **Exception:** on a migrated DB (47 migrations) the old Worker fails closed (403, no row, orphan R2 bytes — Phase 4 lane 5); restore the old ACLs with a reviewed reversal migration first while the new Worker stays live (fallback), then roll back, then restore migrated state. Prefer roll-forward. |
| Web | Roll the Pages project back to the previous deployment in the Cloudflare dashboard, then revert the commit on `main` so the next deploy does not bring it back. **Not across a local database version** (§6.1): fix forward instead. |
| Android | Mark the GitHub release as a pre-release or delete it so it is no longer the latest, and release a fixed version. Devices that already installed it keep it. |
| Windows | Remove the Rust zip and its `.sha256` from the release, or replace them with `replace_existing_asset` ticked. |

Before a migration that drops or changes something released clients call, search the clients for
the name first, and do not deploy if anything still calls it:

```bash
git grep -n "name_of_function" -- web/src composeApp/src workers
```

---

## 12. Backups and disaster recovery

No workflow or script in this repository backs up production. Whether the Supabase project has
platform backups depends on its plan: check the dashboard. R2 has no copy of the attachment bucket
unless the operator makes one. Until both are arranged, losing the database or the bucket loses the
cloud copy. Devices keep their local notes, and portable backups (`.nlkbak`) are per user.

**Database.** With the CLI linked to the project, export the data (it includes `auth.users`, which
every row's `owner_id` references):

```bash
supabase db dump --linked --data-only --use-copy -f "notelikeus-data-$(date +%F).sql"
```

The file holds every user's notes and email address in plain text: encrypt it, restrict it, and
never commit it. The schema is not needed in the backup, because `supabase/migrations/` recreates it.

**Attachments.** Copy the bucket (the one the Worker binds, see §5) with any S3-compatible tool and
an R2 read-only token. Take the database dump first, then the objects: an object without a row is
harmless, while a row without its object is a lost picture.

**Restore**, into a new project:

1. Apply the migrations (§4).
2. Load the data with triggers off, so revision and ownership guards do not rewrite or refuse rows:
   `psql "$DB_URL" --single-transaction -v ON_ERROR_STOP=1 -c 'SET session_replication_role = replica' -f notelikeus-data-<date>.sql`
3. Move the revision sequence past anything a device may already have seen, or changes made after
   the restore can sit below a device's cursor and never reach it:
   `SELECT setval('public.sync_revision_seq', (SELECT last_value FROM public.sync_revision_seq) + 1000000000);`
4. Copy the objects back, then run the checks in §10.

Notes created or edited after the dump exist only on devices. **This procedure has not been
rehearsed**: try it on a throwaway project before depending on it.

---

## 13. What this file does not establish

- **That the secrets exist and are valid.** The names are read from the workflows; each job fails
  with the missing name if one is absent.
- **The current state of production.** For what is deployed right now, read the latest runs of each
  workflow and `docs/audit/REMAINING_WORK.md`.
- **That a deploy worked.** A green job means it ran. The checks in §10 are what show the behaviour
  is live.

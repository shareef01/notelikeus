# Notelikeus — Remaining Work After the Audit

> **Historical snapshot — do not read as current status.** The table below reflects 2026-11-17
> (with rows appended through the 2026-12-09 audit). Releases, deploys, checks and open items have
> moved on: v2.10.1 is the latest release, the Rust client replaced the Kotlin MSI, Tauri was removed,
> and the 2026-12-20 audit has its own deliverables. See
> [`docs/audits/2026-12-20/RELEASE_READINESS.md`](../audits/2026-12-20/RELEASE_READINESS.md) and
> [`CHANGELOG.md`](../../CHANGELOG.md).

State as of 2026-11-17 (deploy, release, alert and required-check rows re-checked against GitHub that day; the F-/FU- rows as of 2026-11-02). Findings F-/FU- are defined in `AUDIT_REPORT.md`; the later audits have their own reports under [`docs/audits/`](../audits/). Items are ordered by what blocks users first.

## Where things stand

| Area | State |
|---|---|
| F-01 to F-12, FU-1, FU-2 | Fixed, merged in [#316](https://github.com/shareef01/notelikeus/pull/316) |
| Cloud-wipe gap (web kept its local copy after "Delete cloud data") | Fixed, merged in [#317](https://github.com/shareef01/notelikeus/pull/317) on 2026-10-15 |
| Cloud wipe and other devices | Fixed, merged in [#370](https://github.com/shareef01/notelikeus/pull/370) on 2026-10-26: a server-side wipe generation every write must present, so a stale device cannot upload its copy back |
| F-14 (restore overwrote newer edits), FU-4, FU-7, FU-8 | Fixed. F-14, FU-4 and FU-8 in #370; FU-7 (`dependency-submission` in `android.yml`) earlier |
| FU-5 | Already implemented; the finding was corrected in `AUDIT_REPORT.md` |
| Desktop frontends (NLK-13) | Settled: Tauri was removed on 2026-12-05 ([#574](https://github.com/shareef01/notelikeus/pull/574)), and [v2.9.0](https://github.com/shareef01/notelikeus/releases/tag/v2.9.0) was the Kotlin MSI's last release; `desktop.yml` no longer has the job that attached it. The native Rust app is the only Windows client released |
| Licence and contributor terms (NLK-15) | Decided on 2026-12-05: the project is licensed under `AGPL-3.0-only` (`LICENSE`, the README, the Rust workspace), and `CONTRIBUTING.md` says contributions come in under the same licence |
| Revision order and stored-byte quota (audit of 2026-11-02) | Fixed, merged in [#403](https://github.com/shareef01/notelikeus/pull/403): revisions are ordered per owner, and quota counts bytes still in storage |
| No way to delete an account | Fixed, merged in [#404](https://github.com/shareef01/notelikeus/pull/404) on web, Android and Windows. [#405](https://github.com/shareef01/notelikeus/pull/405) runs it end to end in CI (`account-deletion-e2e.yml`) against local Auth, Postgres and R2 |
| Expanded repository audit of 2026-11-05 (AUD-E01 to E13) | Its report records all thirteen as fixed, and the fixes are on `main` (`e9e85932`, `9c3dcc33`); not re-checked item by item here. See [`docs/audits/2026-11-05/REPORT.md`](../audits/2026-11-05/REPORT.md) |
| UI/UX audit of 2026-11-11 (NL-01 to NL-12) | Fixed, merged in #463 to #473. Its unfinished verification is listed in [`docs/audits/2026-11-11/FIXES.md`](../audits/2026-11-11/FIXES.md) |
| Code audit of 2026-11-17 (AUD-G01 to G04) | Fixed, merged in [#486](https://github.com/shareef01/notelikeus/pull/486); see [`docs/audits/2026-11-17/FIXES.md`](../audits/2026-11-17/FIXES.md) |
| Audit and polish pass of 2026-11-18 (AUD-H01 to H05) | Fixed, merged in [#494](https://github.com/shareef01/notelikeus/pull/494) on 2026-11-18: a sync fix (an unconfirmed local note could overwrite a confirmed cloud edit), guest mode remembered across reloads, a lighter filter row and a new README. Live on the web since 2026-11-18 (run 44240381450). See [`docs/audits/2026-11-18/REPORT.md`](../audits/2026-11-18/REPORT.md) |
| Audit pass of 2026-11-21 (AUD-I01) and Rust experiment | On branch `audit/2026-11-21`, **not merged**: a web fix (an unsynced edit was dropped when a pull learned of the note's deletion elsewhere before the push) and an experimental Rust core under `desktop-rust/`. See [`docs/audits/2026-11-21/REPORT.md`](../audits/2026-11-21/REPORT.md) |
| Supabase migrations | **Deployed** through `20261115000000` (manual run 43678236436 from `50eb484f`, 2026-11-15; its `deploy` job succeeded). No migration has merged since. A push to `main` only tests migrations; deploying is a manual dispatch of `supabase.yml` |
| Attachments Worker | **Deployed** from `8000a368` (manual run 44207720652, 2026-11-18), which includes [#433](https://github.com/shareef01/notelikeus/pull/433) and [#492](https://github.com/shareef01/notelikeus/pull/492). Nothing is waiting. Pushes to `main` only run the Worker's `verify` job; deploying is a manual dispatch of `attachments-worker.yml`, and since 2026-11-18 its `deploy` job waits for approval on the `production` environment. The run confirmed every migration is applied, uploaded the service-role secret and enabled the orphan sweep. Account deletion through the live Worker was proven afterwards (§1.4). The bucket it binds is named `notelikeus-attachments-dev`, as in every deploy since 2026-10-21: that is where production attachments are, despite the name |
| Web app (Cloudflare Pages) | **Deployed** from `4f4e340f` (run 44441603153, 2026-11-19); #494 went live on 2026-11-18. Nothing is waiting. The deploy of each later commit on `main` waits for production approval |
| Android / Windows | Latest release **[v2.7.0](https://github.com/shareef01/notelikeus/releases/tag/v2.7.0)** (2026-11-17), from `8ca83383` ([#489](https://github.com/shareef01/notelikeus/pull/489)), with the signed APK and AAB and the Windows MSI. First release built with Kotlin 2.4 and Compose Multiplatform 1.12, and the first to migrate the local database to schema 12. Upgrade from 2.6.2 **checked on an Android emulator** (local data only); a signed-in upgrade on a Pixel 7 **syncs** afterwards (2026-11-19); the Windows MSI over 2.6.2 **keeps the notes and syncs** (2026-11-19): see §1.3 |
| Audit pass of 2026-12-03 (NLK-01 to NLK-15) | Fixed, merged in [#567](https://github.com/shareef01/notelikeus/pull/567) (which carried the audit branch, [#566](https://github.com/shareef01/notelikeus/pull/566)) and [#568](https://github.com/shareef01/notelikeus/pull/568) on 2026-12-03: native releases now check migrations (NLK-02), the Rust live tests (the core, and the native window with the Worker and the web recovery fixture in [#568](https://github.com/shareef01/notelikeus/pull/568)) run in CI and cannot pass without the stack (NLK-07), Windows backups fetch cloud-only pictures (NLK-08), `SECURITY.md` versions with a CI check (NLK-14), and the staging tools refuse production targets (NLK-01). See [`docs/audits/2026-12-03/REPORT.md`](../audits/2026-12-03/REPORT.md) |
| UI/UX pass of 2026-12-04 (UX27-01 to UX27-44) | Fixed, merged in [#571](https://github.com/shareef01/notelikeus/pull/571) and [#572](https://github.com/shareef01/notelikeus/pull/572) on 2026-12-04: forty-two findings, including five P1s: two on Windows (checklist typing reverted by a sync; the window blocked on a sync when a picture loaded), one on the web (Back and Escape waited on the network) and two on Android (a new note reopened blank after process death; `[] ` converted the whole note). Two were checked and kept as they are (UX27-14, -43); none open. The Android fixes compile and their tests pass in CI (they were not run locally, Gradle loopback); drag, predictive back and checklist Enter still want a phone. See [`docs/audits/2026-12-04/REPORT.md`](../audits/2026-12-04/REPORT.md) |
| Audit pass of 2026-12-09 (NLK-A01 to NLK-A22) | **First pass (A01 to A13) merged in [#592](https://github.com/shareef01/notelikeus/pull/592); the second and third passes (A14 to A22) are on `audit/2026-12-09-followup`, not merged.** The Rust store now syncs each save to disk and never rotates an unreadable file over its `.prev` backup (NLK-A02/A03, with a failing reproduction first); pending pictures are synced (NLK-A11). The Rust release attests build provenance, ships a CycloneDX SBOM, and signs with Authenticode once `WINDOWS_SIGNING_PFX_BASE64`/`_PASSWORD` exist (NLK-A04; no certificate yet). `serde_json` advisories closed and `cargo audit` in CI (NLK-A12); a 400-seed randomized sync test (NLK-A14). The e2e suite now runs on WebKit, Firefox and Edge as well (eight projects); the WebKit run found and fixed focus, scroll-anchoring, touch-target and reminder defects (NLK-A16 to A21), and Firefox a sync that hung after a dropped connection (NLK-A22). See [`docs/audits/2026-12-09/REPORT.md`](../audits/2026-12-09/REPORT.md) |
| Dependabot alerts | None open (re-checked 2026-11-17). The 11 build-classpath alerts were dismissed on 2026-10-31 (not used in shipped apps; the Kotlin Gradle plugin one as tolerable risk) |

---

## 1. Decisions and actions only you can take

### 1.1 Approve web deploys as they queue
Each push to `main` queues a Pages deploy that waits for manual production approval in GitHub Actions. After one goes live, the service worker keeps serving the previous build until a reload.

### 1.2 Deploy the Attachments Worker
Done on 2026-11-17 and again on 2026-11-18 for #492 (see the table). For the next one: dispatch `attachments-worker.yml` from `main` and type the bucket the previous deploy used. A different bucket name leaves the existing attachments behind.

### 1.3 Release Android and Windows
v2.7.0 was released on 2026-11-17 (see the table).

**Checked on 2026-11-17 on an Android 16 emulator** (`google_apis` x86_64, fresh data): the released v2.6.2 APK was installed and used signed out to create two notes, one green with a gallery picture and a new label, one pinned checklist with one item ticked. The released v2.7.0 APK, signed with the same certificate, was installed over it without clearing data. After the upgrade both notes, their order, pin, colour, checklist ticks and label were unchanged, the picture loaded in the editor from the encrypted on-device copy, an edit saved by 2.7.0 survived a force-stop and relaunch, and the log showed no crash or database error. This exercises the local database migration to schema 12.

**Checked on 2026-11-19 on a Pixel 7** (real data, signed in): v2.7.0 had been installed over the earlier release on 2026-11-18 without clearing data (first install 2026-11-05). The installed APK is byte-identical to the release APK (versionCode 21). The account was still signed in, the notes were all present, and a manual **Sync to cloud** finished "Up to date" with the account row showing "Up to date · 7 notes". Which release it upgraded from is not recorded on the device.

**Checked on 2026-11-19 on Windows 11** (real data, signed in): the release `Notelikeus-2.7.0.msi` (SHA-256 matching the release asset's digest) was installed over the installed 2.6.2 with `msiexec /i … /passive`. Windows Installer reported success (status 0) and its `RemoveExistingProducts` step removed 2.6.2, so only 2.7.0 is registered afterwards: an in-place upgrade, not a second install. After launching 2.7.0 the notes were all present and a sync completed.

Nothing is left from the runbook for v2.7.0.

For the next release, Android: push a `v*` tag; the APK and AAB are attached to the GitHub release, which is the only distribution channel (the app is not on Google Play). Windows: dispatch `desktop.yml` from `main`. Devices older than v2.5.0 do not know the `NL003` "account deleted" answer: after their account is deleted elsewhere their syncs fail and the local copy stays until they update.

### 1.4 First deletion in production
**Done on the web on 2026-11-18, after a fix.** The first attempt deleted the throwaway account's notes but not its sign-in user: signing in again with the same address landed in the deleted account, which refused to sync. The web app reports a finished and a pending deletion the same way, so only that second sign-in showed it. Cause: the Worker sent its `sb_secret_` key as `Authorization: Bearer` as well as `apikey`. PostgREST accepted that, so the request and the purge ran, but Supabase Auth verifies a bearer token as a JWT and refused the admin delete, and the sweep's retries failed the same way. Every in-app deletion since the key changed on 2026-10-21 would have ended like this. [#492](https://github.com/shareef01/notelikeus/pull/492) sends a non-JWT key on `apikey` only and logs which step leaves a deletion pending. After deploying it, deleting the same account again removed the sign-in user: signing in with the address created a new, empty account whose note synced.

Left: the same check from Android and Windows, each with a throwaway address, and deleting the fresh test account the web check created. Production sign-in has a Turnstile check, which only a person can complete.

### 1.5 Required checks
Done on 2026-11-10. Twelve checks block a merge: `Web build`, `Web e2e`, `Android build`, `instrumented (30)`, `instrumented (36)`, `Desktop build`, `package`, `windows-crypto`, `Analyze (java-kotlin)`, `database-tests`, `Worker verify` and `Account deletion e2e`. The last three come from workflows that now start on every pull request and skip their work when nothing under their paths changed ([#451](https://github.com/shareef01/notelikeus/pull/451)). Since [#486](https://github.com/shareef01/notelikeus/pull/486) those three names belong to gate jobs that always run and fail if the `changes` job failed; the jobs that do the work are named `… (run)`.

### 1.6 `docs/DEPLOYMENT_RUNBOOK.md`
Done on 2026-11-10: rewritten from the current workflows as a description of the process, no longer the plan for one release.

---

## 2. Open findings (P3: not release blockers)

| ID | Platform | Issue | Suggested fix | Size |
|---|---|---|---|---|
| FU-6 | Web | The Supabase refresh token is in `localStorage` | No change unless the CSP is ever loosened | none |
| ENV-1 | Ops | There is no staging environment. Since 2026-12-03 (NLK-01) `setup-staging.sh` and a `staging` dispatch of `supabase.yml` refuse the production project, Worker and bucket, so they no longer reach production by default; the existing `web/.env.staging` still points at production | A second Supabase project, Worker and bucket (owner accounts), then rerun `npm run setup:staging` | medium |

---

## 3. Verification never done (needs a device, emulator or real data)

- **Screen reader and font scaling** on Windows (Narrator, 200% scale).
- **Performance with a large library**: thousands of notes, recomposition counts.
- **F-07 on a real device**: import a large backup (hundreds of MB of images) on a low-memory Android device. The streaming path is unit-tested only.
- **Concurrent writers** against the per-owner lock of #403: two devices saving the same account at once. Two real database sessions writing one note at once are covered by `scripts/ops/note-write-race.test.sh` in CI (one applies, the other conflicts; NLK-03). Not covered: real devices over a network, and revision order across different notes, which pgTAP checks in one session.
- **Account deletion edge cases**: the request row being forgotten two hours after the auth user goes, and an upload racing the deletion. The e2e places a late object directly in R2.
- **The required-check gates' skipped path** (#486): so far the gates have only run with their tests executing. The first pull request that touches nothing under `supabase/` or `workers/` should still show `database-tests`, `Worker verify` and `Account deletion e2e` green. The case they exist for, a failing `changes` job, has not been forced.
- **The 2026-11-11 UI/UX audit's open checks**: Windows reminder banner while hidden, 200% scaling, multiple monitors, contrast themes and screen readers. See `docs/audits/2026-11-11/FIXES.md`.
- **Parts of `2864aabc..59ef4fed` the 2026-11-17 audit did not read**: web UI components, the query parser and saved filters, native UI files, `NoteAppFunctions`, and the Kotlin and Compose upgrades. See the Coverage section of its report.
- **Local test runs on this machine**: Gradle cannot open a loopback connection here and Docker was not running, so the Kotlin and database tests only run in CI.

`AUDIT_REPORT.md` records what the third pass did verify on a Pixel 7 and an emulator (cold start, persistence, large font, the instrumented suites).

---

## 4. Suggested order

1. Delete a throwaway account from Android and Windows (§1.4); the web is done. No Worker or web deploy is waiting.
2. Device verification (§3) as scheduled work.

The v2.7.0 upgrade checks are done (§1.3): the local migration on an Android emulator, a signed-in upgrade and sync on a Pixel 7, and the MSI over 2.6.2 on Windows.

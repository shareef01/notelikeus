# Release checklist (reconciled 2026-12-15)

## Web `0f95355f` — RELEASED
Deployed 2026-12-14T22:49Z (run 49411399098, approved by shareef01; Pages `bb34789e`).
- [x] Migration gate and artifact check passed.
- [x] `/sw.js` `no-cache`, no `immutable` (NEW-01).
- [x] Guest smoke test on production: service worker, IndexedDB 3, offline edit/reopen, two tabs, no cloud writes.
- [x] Backup: **deferred by owner** (no platform backup exists; risk accepted). No dump taken.
- [x] Upgrade a999e15b → 0f95355f, local (below).
- [x] Signed-in sync, attachments, labels, reminders data, delete, isolation: **local only** (below).
- [ ] Live signed-in check (owner): two devices, image add/remove, reminder actually fires.
- [ ] Live upgrade check (owner): a browser that ran the old build, all tabs closed, notes present.
- Recovery: **fix forward only** (DB >= 3, compare-and-write, deletion markers, `removedImages`; runbook §6.1).

## Local qualification (local Supabase + wrangler dev; scripts in `.audit/qualify/`)
- `upgrade.mjs` PASS: persistent profile, old build IndexedDB 2 with guest + account notes, labels, reminders, pending
  pushes, staged images, offline delete; ordinary service-worker update, offline restart, reconnect. Stored rows,
  crypto key databases, staged bytes and sync metadata unchanged by migration; pending edit and delete reached server.
- `clients.mjs`: two clients, 8 sync checks PASS (both directions, offline reconnect, simultaneous edits keep both,
  image add, image removal stays removed, reminder+label, permanent delete) and second account sees nothing.
  Its account-switch step failed on the script's own click; rerun as `switch.mjs`: PASS.
- Wipe fencing: not re-run (no wipes this phase); existing evidence: Kotlin `CloudWipeGenerationFenceTest`, web tests, pgTAP.
- Not covered: reminder delivery, iOS/Safari upgrade, live infrastructure.

## NEW-30 and blank cards — RELEASED 2026-12-15
shareef01/notelikeus#605 squash = `c6200a5e` (tree equals PR head `14555e95`). Also fixes blank cards on boards over
1,500 notes and an e2e race.
- [x] Local: both NEW-30 cases sync with image; stuck notes sync after update.
- [x] PR merged.
- [x] Main Web CI green; owner approved; deploy run 49432752528 succeeded (Pages `e17f0068`).
- [x] Live guest check, clean Chromium: service worker, offline reload, IndexedDB 3, no non-read requests, no errors.
  (The Claude built-in browser could not register the worker: "error occurred when fetching the script"; not reproduced in Chromium.)
- [ ] After deploy (owner): paste an image into a new note, check it on a second device.
- [ ] Android analogue not verified.
- [x] `chore/release-2.10.0` = `8a986898`: main merged in, changelog moved to "Fixed" (local, not pushed).

## Test-only branch (local)
`test/in-flight-typing-on-main` = `f984ef7a` on origin/main, one file, passes. `659004b0` and its branch preserved.

## Android 2.10.0 — MERGED, not tagged (2026-12-15)
shareef01/notelikeus#606 merged as `a40425cd`; head `0e1c4dc8` had 49 checks passing, 0 failing, 10 skipped.
CHANGELOG dated 2026-12-15. No test-only HTTP allowance or signing material in the release diff; versionCode 24.
Triggers: `v*` tag builds, verifies the cert and publishes (no approval gate); Rust zip only by manual dispatch from main.
main `a40425cd`: all CI green, production web deploy succeeded; live site serves 2.10.0 and reloads offline.
PUBLISHED: tag `v2.10.0`, APK+AAB (cert matches), Windows zip + SBOM + sha256 (checksum OK; not run on Windows).
Pixel 7 updated in place 2.9.0 -> 2.10.0, launches. Open: owner check of sync, photo share, reminder on device.

### Pre-merge qualification
Owner accepts losing existing data (only user, pre-production): backup, upgrade rehearsal and physical upgrade test are optional.
Qualified at `7fb9582a` (contains `c6200a5e`). versionName 2.10.0, versionCode 24.

- [x] NEW-30 analogue, Android: offline new note + image + reminder synced; image committed 1/1; web peer showed it.
- [x] NEW-30 analogue, Rust: correct by code (uploads new notes' images after creating them). Not run against a server.
- [x] NEW-32 fixed `7fb9582a`: images shared into the app were dropped (also in 2.9.0). Device test fails without, passes with.
- [x] Gates: detekt, lint, 2,087 Kotlin unit/desktop tests, minified release build; detekt/lint/app tests rerun after the fix.
- [x] Instrumented: 15 app + 28 shared tests pass (API 35 emulator).
- [x] Rust fmt, clippy, 201 tests (6 ignored). One-off teardown failure in the native UI test; 4 later passes.
- [x] Emulator, minified build: fresh install, email-code sign-in, offline create/restart, DB encrypted (no SQLite
  header, no plaintext), sync both ways, reminder notification, second account sees nothing.
- [x] Backend current: Worker and Supabase deployed from `3f54376e`, their latest change.
- [x] Signing secrets and `ANDROID_SIGNING_CERT_SHA256` present; tag run refuses a wrong key.
- Test build differed from shipped: throwaway key, temporary local-HTTP allowance (reverted, not committed).
- Not verified: real-key signature, hosted backend + CAPTCHA sign-in on Android, API 37 flows (emulator crashed),
  Windows package, share from a real gallery app.
- Observation: without exact-alarm permission a 1-hour reminder has a ~45-minute delivery window (existing behaviour).

### Publication (each step needs authorization)
1. Push the branch, open the PR, CI green.
2. Set the CHANGELOG date (replace "unreleased") in that PR; merge. Merging redeploys web 2.10.0 (`production` approval).
3. Tag `v2.10.0` on main. Android CI builds, verifies the signature and **publishes with no approval gate**.
4. Run "desktop-rust" workflow from main with `release_tag=v2.10.0` to attach the Windows zip.
5. Install the APK over 2.9.0 (uninstall first only if the signature differs; data loss accepted). Sign in, share a photo, set a reminder.

## Desktop
Rust package: version bump only. Compose desktop: MSI retired, so no release carries its fixes; v2.9.0 MSI installs keep
old behaviour. From source, an existing library now refuses to open ("needs recovery", no in-app recovery; NEW-31,
deliberate fail-closed from #602).

## Notes
- Squash message of `0f95355f` overstates desktop (NEW-15). History not rewritten.
- Main CI had one retry: mobile-safari `rich-text.spec.ts` "toolbar Enter and Space preserve the selected words".
- Local test accounts created by the scripts remain in the local Supabase database.

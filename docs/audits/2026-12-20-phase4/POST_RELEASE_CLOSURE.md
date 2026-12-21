# Notelikeus 2.10.2 Post-Release Audit, Repository Reconciliation, CI Recovery and Closure

**Date:** 2026-12-21 (CET) · **Scope:** Independent verification, CI recovery, PR reconciliation, branch cleanup, residual security remediation, and production/release integrity verification following the 2.10.2 / 2.10.2-beta.1 release cycle.
**Historical release record preserved:** [`RELEASE_EXECUTION.md`](RELEASE_EXECUTION.md), [`SHA_MAPPING.txt`](SHA_MAPPING.txt), [`CLOSURE_LEDGER.md`](CLOSURE_LEDGER.md).

---

## 1. Initial vs. Final Repository State

### Initial state at handover (2026-12-21 10:57 CET)
- **Local & remote `main` HEAD:** `f3bac587e40e43cc924731482b31e94f99ae5f85` (Merge PR #617 `docs/release-2.10.2-execution`).
- **Release merge commit:** `759144141a413ff627cdead081a9810c5ddc9bbb` (Merge PR #613, tag `v2.10.2-beta.1`).
- **Working tree:** clean except preserved untracked `.audit/`.
- **Local branches (10):** `main`, `audit/2026-12-20-comprehensive`, `audit/2026-12-20-phase2`, `audit/2026-12-20-phase3`, `audit/2026-12-20-phase4`, `audit/android-reliability`, `backup/pre-secret-redaction`, `docs/release-2.10.2-execution`, `test/board-threshold-scroll`, `ux/design-refinement`.
- **Open PRs (3):** Dependabot PRs #614, #615, #616 (all CI cancelled on 2026-12-20T21:25Z).
- **`main` push CI on `f3bac587`:** `Web CI`, `Android CI`, `Desktop CI`, and `CodeQL` were all `cancelled` (causing their `if: always()` required-check aggregators to report `failure`), and `Cloudflare Pages CI` (`workflow_run`) was `skipped`.
- **Duplicate Supabase dispatch `50682933142`:** No longer queued; completed `success` (`deploy` ran 2026-12-21T09:13:27Z–09:14:01Z, idempotent no-op on up-to-date schema).
- **Security alerts:** 3 open medium CodeQL alerts (#16, #17, #18 in `web/src/lib/attachments/r2AttachmentBlobStore.ts`); 1 open high Dependabot alert (#29 `com.google.guava:guava` GHSA-xxph-c9ww-hj94 / CVE-2026-102554); 0 secret scanning alerts.

### Final state after reconciliation (code `main` at `9fe39350`, prior to this docs PR)
- **Code `main` HEAD:** `9fe3935006513e1ce4d7a85cc24564704d69daba` (PRs #615, #618, #614, #619 all merged cleanly through protected-branch CI without bypassing branch protection).
- **Open PRs:** 0 code/dependency PRs remaining (only this closure documentation PR).
- **Remote branches:** `origin/main` only (all merged PR branches deleted).
- **Local branches (4):** `main`, `backup/pre-secret-redaction` (local-only, never pushed), `test/board-threshold-scroll` (1 unique owner commit), `ux/design-refinement` (7 unique owner commits).
- **Working tree:** clean apart from intentionally preserved untracked `.audit/`.
- **Production release state:** unchanged (`Web 2.10.2`, `Android 2.10.2-beta.1` prerelease, `v2.10.1` latest stable; no unintended production deployments or releases).

---

## 2. Phase 4 Audit Reconciliation Register

Verified that the history redaction diff (`530ef2a5..5f133e60`) touched only the 3 Phase 2 QA log lines (`docs/audits/2026-12-20-phase2/evidence/qa/logs/qa2-supabase-start*.log`, 3 insertions / 3 deletions), and that all Phase 4 fixes survived into `main`.

| Item | Classification | Evidence / Disposition |
|---|---|---|
| `P4-QA-001` (Android Koin guest-adoption wiring) | **Verified closed** | Fixed in `5f133e60`, regression `MainViewModelWiringTest` in `main`, runtime verified. |
| `P4-QA-002` (Android guest restore refresh after sign-out) | **Verified closed** | Fixed in `86ce3c52`, verified on device (0.8 s restore without relaunch). |
| `P4-012` (Android detekt 2 baseline findings) | **Verified closed** | Fixed in `86ce3c52` / `1d0c9473`; `:composeApp:detekt` and `:androidApp:detekt` green. |
| `CI-P3-10` (historical local key in Phase 2 logs) | **Verified closed** | Redacted in `453ec7e9` (`SHA_MAPPING.txt`); `git grep sb_secret_ HEAD` confirms zero real keys in `main`; `backup/pre-secret-redaction` remains local-only; 0 secret-scanning alerts. |
| `P4-SEC-001` (Web reminder owner-binding) | **Resolved in PR #618** | Owner-bound `SwReminder`/`showNotification`/`notificationclick`/`?note=&owner=`/`OPEN_NOTE` + departing notification sweep + unit tests. |
| `P4-SEC-002` (Non-F12 Android raw logcat throwables) | **Resolved in PR #618** | Centralized `formatFailureDiagnostic` in `AppLog.kt`; sanitized `AppLog.android.kt`, `AppLog.desktop.kt`, `BackupDocumentIo.kt`, `MainActivity.kt`, `NotelikeusApp.kt` + `AppLogSanitizationTest`. |
| CodeQL #16–#18 (`js/file-access-to-http`) | **Verified false positives + hardened in PR #618** | First-party authenticated attachment upload/download/delete to CSP-pinned `VITE_ATTACHMENTS_WORKER_URL`; hardened `attachmentWorkerPath` / `attachmentDeferredWorkerPath` with segment regex validation. |
| Dependabot #29 (`com.google.guava:guava`) | **Runtime remediated in PR #618; build-time residual documented** | Android APK runtime upgraded `32.0.1-android` → `33.7.2-jre` (`33.7.2-android` variant) + R8 JSR-305 rules. Remaining `= 33.4.0-jre` entry is Gradle build-time plugin classpath only (not shipped in APK). |
| `G-P3-04` (Pre-upgrade unbound Android reminders fail closed) | **Intentionally deferred / documented caveat** | Documented in `docs/releases/2.10.2-beta.1.md`; fail-closed by design. |
| Windows 11/MSVC qualification & release | **Intentionally deferred** | No Windows 11/MSVC host; `v2.10.1` remains latest Windows release. |
| Physical Android OEM matrix & TalkBack | **Intentionally deferred** | Physical devices `31071FDH2007WT` and `520c1f33` excluded by safety boundary; emulator API 30/36/37 verified. |

---

## 3. Root Causes of Discovered CI Failures and Implemented Fixes

1. **Cancelled post-merge `main` push runs on `f3bac587`:**
   - **Root cause:** Previous session cancelled `push` runs (`Web CI`, `Android CI`, `Desktop CI`, `CodeQL`) on `f3bac587`, causing `if: always()` required-check aggregators to conclude `failure` and leaving `f3bac587` without a Gradle `dependency-submission` snapshot.
   - **Fix:** Restored normal post-merge CI execution via PRs #615, #618, #614, and #619 (including `Android CI` `dependency-submission` on `main`).
2. **PR #614 Wrangler pin drift (`ci-workflow-invariants.test.mjs`):**
   - **Root cause:** Dependabot bumped root `package.json` `wrangler` from `4.173.1` to `4.176.0` without updating the 4 `wranglerVersion` pins in `.github/workflows/attachments-worker.yml` and `.github/workflows/cloudflare-pages.yml`.
   - **Fix:** Commit `38dd7dbc` aligned all 4 `wranglerVersion` pins to `"4.176.0"` (28/28 CI invariants pass).
3. **PR #619 `oxlint 1.98` error in `supabaseRemoteNotesDataSource.ts`:**
   - **Root cause:** `oxlint` bump (`1.96.0` → `1.98.0`) flagged unused `let changes = 0;` counter (incremented 5 times, never read) in `web/src/lib/supabase/supabaseRemoteNotesDataSource.ts:517`.
   - **Fix:** Commit `f4b23b6d` removed the dead counter.
4. **PR #618 R8 missing JSR-305 annotations after Guava 33.7.2 upgrade:**
   - **Root cause:** Guava 33.7.2 migrated from JSR-305 to JSpecify, so `com.google.crypto.tink` (from `androidx.security:security-crypto`) lost transitive `javax.annotation.Nullable` and `javax.annotation.concurrent.GuardedBy`, failing `:androidApp:minifyReleaseWithR8`.
   - **Fix:** Commit `ee895f28` added `-dontwarn javax.annotation.Nullable` and `-dontwarn javax.annotation.concurrent.GuardedBy` to `androidApp/proguard-rules.pro`.
5. **PR #618 `dependency-review` 0→1 snapshot mismatch:**
   - **Root cause:** Because `f3bac587`'s `Android CI` (`dependency-submission`) was cancelled, base `main` had 0 Gradle snapshots, making `dependency-review` treat the entire existing Gradle graph (including pre-existing `bcprov-jdk18on@1.80.2`) as newly added.
   - **Fix:** Rebased PR #618 onto `main` (`52b4f119`) after `Android CI` `dependency-submission` succeeded; `dependency-review` passed.
6. **Transient hosted runner infrastructure flakes (no code defects):**
   - `packages.microsoft.com/ubuntu/26.04/prod/dists/resolute/InRelease` HTTP 403 during `playwright install --with-deps` (already documented in `web.yml`) on PR #614 (`mobile-firefox 1/2`) and initial PR #618 run.
   - Gradle Plugin Portal transient lookup failure for `foojay-resolver-convention:1.0.0` on initial PR #618 `Desktop build`.
   - Docker host port collision `0.0.0.0:54324/tcp` on `supabase_inbucket_notelikeus` on PR #619 (`firefox 2/2`).
   - All resolved cleanly on targeted rerun / rebase with 0 code failures.

---

## 4. Pull Request Reconciliation

| PR | Title | Disposition | Merge Commit |
|---|---|---|---|
| [#615](https://github.com/shareef01/notelikeus/pull/615) | `chore(deps-dev): bump the dependencies group across 1 directory with 5 updates` (`/workers/attachments`) | **MERGED** (all checks green, `CLEAN`) | `52b4f1193499c07a0289036e5367418c764be150` |
| [#618](https://github.com/shareef01/notelikeus/pull/618) | `security: bind web reminders to owner, sanitize Android logcat throwables, and constrain Guava to 33.7.2` | **MERGED** (all checks green, `CLEAN`) | `ef90a13829fa3140f1778ea3bbf8ccdda1e060dc` |
| [#614](https://github.com/shareef01/notelikeus/pull/614) | `chore(deps-dev): bump the dependencies group with 2 updates` (root `supabase` + `wrangler` 4.176.0 + workflow pins) | **MERGED** (all checks green, `CLEAN`) | `ff9ea35b33742c5d929f5a3aed0e1789abc1d742` |
| [#616](https://github.com/shareef01/notelikeus/pull/616) | `chore(deps): bump the dependencies group in /web with 13 updates` | **CLOSED** by Dependabot (superseded by #619) | — |
| [#619](https://github.com/shareef01/notelikeus/pull/619) | `chore(deps): bump the dependencies group across 1 directory with 14 updates` (`/web` + `oxlint 1.98` fix) | **MERGED** (all checks green, `CLEAN`) | `9fe3935006513e1ce4d7a85cc24564704d69daba` |

---

## 5. Branch Reconciliation

### Deleted obsolete local branches (6)
- `audit/2026-12-20-comprehensive` (`4f4b2e6f`) — ancestor of `main`, 0 unmerged patches.
- `audit/2026-12-20-phase4` (`ac84e59c`) — merged via PR #613, 0 unmerged patches.
- `audit/android-reliability` (`ae327d80`) — ancestor of `main`, 0 unmerged patches.
- `docs/release-2.10.2-execution` (`9ba0152d`) — merged via PR #617, 0 unmerged patches.
- `audit/2026-12-20-phase2` (`bcc491e2`) — pre-redaction ancestor of `backup/pre-secret-redaction`; rewritten equivalents on `main`.
- `audit/2026-12-20-phase3` (`6ea1073e`) — pre-redaction ancestor of `backup/pre-secret-redaction`; rewritten equivalents on `main`.

### Preserved local branches (4)
- `main` — synchronized with `origin/main`.
- `backup/pre-secret-redaction` (`42dc4ea2`) — preserved locally only; never pushed.
- `test/board-threshold-scroll` (`3c86726a`) — owner branch with 1 unique commit (`e2e: the reader keeps their place when the board crosses 1,500 notes`).
- `ux/design-refinement` (`a3192a13`) — owner branch with 7 unique commits.

### Preserved non-branch artifacts
- Untracked `.audit/` directory, 5 detached archive worktrees under `/mnt/dev-data/archive/`, `/mnt/dev-data/archive/notelikeus-release/`, and all release tags (`v2.10.1`, `v2.10.2-beta.1`, etc.).

---

## 6. Local Validation and Hosted CI Evidence

### Local validation run during this session
- `node --test scripts/ops/ci-workflow-invariants.test.mjs`: **28/28 passed** (both on baseline `main` and after PR #614 Wrangler 4.176.0 pin alignment).
- Web (`security/post-release-hardening`): `npm run lint` (0 errors), `npm run typecheck` (0 errors), `npm test` (**229/229 test files passed**, including new `reminderOwnership.test.ts`), `npm run build` + `verifyPagesArtifacts.mjs` + `verify-headers-parity.mjs` passed.
- Android (`security/post-release-hardening`): `./gradlew :composeApp:detekt :androidApp:detekt :composeApp:testDebugUnitTest --tests com.aus.notelikeus.util.AppLogSanitizationTest --tests com.aus.notelikeus.ui.main.CloudSyncControllerFailureLogTest :androidApp:testDebugUnitTest --no-daemon` passed (`BUILD SUCCESSFUL`).
- Guava resolution: `./gradlew :androidApp:dependencyInsight --dependency com.google.guava:guava --configuration debugRuntimeClasspath --no-daemon` confirmed `com.google.guava:guava:33.7.2-jre` (`androidRuntimeElements` variant `33.7.2-android`) selected over `32.0.1-android`, passing `gradle/verification-metadata.xml`.

### Hosted CI evidence
- **PR #615** (`6c09f557`): all required checks passed (`CLEAN`).
- **PR #618** (`ee895f28`): all required checks passed (`CLEAN`), including CodeQL ([50781890384](https://github.com/shareef01/notelikeus/actions/runs/50781890384)), Android build + R8 + instrumented API 30/36, Desktop build + windows-crypto + package, Web build + 16-shard e2e, Supabase database-tests, Worker verify, Account deletion e2e, Dependency review, and Rust desktop.
- **PR #614** (`38dd7dbc`): all required checks passed (`CLEAN`), including 28/28 CI workflow invariants in `Web build` and full 16-shard Web e2e ([50778393471](https://github.com/shareef01/notelikeus/actions/runs/50778393471)).
- **PR #619** (`f4b23b6d`): all required checks passed (`CLEAN`), including `oxlint 1.98`, `Web build`, `Cloudflare Pages CI`, and full 16-shard Web e2e ([50780902396](https://github.com/shareef01/notelikeus/actions/runs/50780902396)).

---

## 7. Security Closure

- **CodeQL #16, #17, #18 (`js/file-access-to-http` in `web/src/lib/attachments/r2AttachmentBlobStore.ts` lines 65, 92, 105):**
  - Source-to-sink analysis confirms all three are **false positives**: line 65 (`upload`) intentionally uploads a user-selected attachment `Blob` via `PUT` to the first-party Attachments Worker (`VITE_ATTACHMENTS_WORKER_URL`, enforced by production CSP `connect-src`) with Supabase Bearer JWT and `expectedOwnerId` binding; lines 92 (`download`) and 105 (`delete`) send `noteId`/`attachmentId` to the same authenticated Worker. PR #618 additionally hardened `attachmentWorkerPath` and `attachmentDeferredWorkerPath` to enforce `^[A-Za-z0-9._-]{1,128}$` (preventing path traversal even on malformed imported IDs). Alerts were not blindly dismissed; owner may dismiss as false positive citing this evidence.
- **Dependabot Alert #29 (`com.google.guava:guava`, GHSA-xxph-c9ww-hj94 / CVE-2026-102554):**
  - Shipped Android APK runtime upgraded from `32.0.1-android` to `33.7.2-jre` (`33.7.2-android` variant) in PR #618. The remaining `= 33.4.0-jre` reference reported against `settings.gradle.kts` is a Gradle build-time plugin classpath dependency (not shipped in the APK/AAB and not exposed to untrusted `ObjectInputStream` deserialization).
- **P4-SEC-001 (Web reminder owner-binding):** **Remediated** in PR #618 with unit test coverage (`web/src/lib/reminders/reminderOwnership.test.ts`).
- **P4-SEC-002 (Non-F12 Android raw logcat throwables):** **Remediated** in PR #618 across `AppLog` and `androidApp` (`AppLogSanitizationTest.kt`).
- **CI-P3-10 (Previously leaked local-stack key):** Redaction verified (`530ef2a5..5f133e60` diff is strictly 3 log lines; 0 real `sb_secret_` keys in `HEAD`; 0 secret-scanning alerts; `backup/pre-secret-redaction` never pushed). The disposed key belonged to a torn-down disposable local Supabase stack; no production credential was exposed.

---

## 8. Runtime QA and Debug "Test Login" Investigation

- **Runtime QA baseline:** Reused the verified Phase 4 / release-branch QA evidence (`QA_FACTS.md` and `docs/audits/2026-12-20-phase4/QUALIFICATION_REPORT.md`) for unchanged auth, guest adoption, A↔B isolation, attachment upload/finalization, and upgrade flows, supplemented by new automated unit/regression tests and full hosted CI (including Android API 30/36 instrumented tests, Web 16-shard Playwright E2E, Account deletion E2E, and Supabase pgTAP) on all post-release changes.
- **Debug-only "Test login" invalid-credentials limitation:** Inspected `SignInGate.kt:364`, `SupabaseSessionManager.kt:37–39`, and `SupabaseAuthApi.kt:71`. The debug `TestLoginForm` calls `/auth/v1/token?grant_type=password` for "Sign in" and `/auth/v1/signup` for "Create". Accounts created via production email-OTP (`/auth/v1/otp`) have no password hash set in GoTrue, so attempting password sign-in against an OTP-created account expectedly returns `Invalid login credentials`. This is expected GoTrue behavior for passwordless OTP accounts, not a defect in production authentication.

---

## 9. Production and Release Integrity Verification (Read-Only)

Verified live on 2026-12-21 with zero production modifications:
- **Web (`https://notelikeus.pages.dev`):** HTTP/2 200; exact production CSP (`connect-src 'self' https://ddxmubeaeeomureolvbu.supabase.co wss://ddxmubeaeeomureolvbu.supabase.co https://notelikeus-attachments.notelikeus.workers.dev`), HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`; `/captcha` HTTP 200; `main-Dq9iCl7l.js` sha256 `0e58673d9acd67dd2282445aed8533e7182d9084e31757272194e931dff09327` and `sw.js` sha256 `714b0b19ca55027e32839cf8274077718d6bc381d371badb7ee73fec1c583e0a` — **byte-identical** to `RELEASE_EXECUTION.md` (`2.10.2`).
- **Attachments Worker (`https://notelikeus-attachments.notelikeus.workers.dev`):** `GET /v1/account` → `405`; unauthenticated `PUT /v2/attachments/1/1` → `415` (rejects before auth/upload).
- **Supabase migrations:** Run `50682933142` completed `success` on 2026-12-21T09:14Z; no queued or pending Supabase dispatch runs remain.
- **Android prerelease & stable releases:**
  - `v2.10.2-beta.1` (`isPrerelease: true`, published `2026-12-20T21:57:43Z`, tag → `759144141a413ff627cdead081a9810c5ddc9bbb`): `androidApp-release.apk` (13,149,106 bytes), `androidApp-release.aab` (14,754,105 bytes), `.sha256` sidecars, and attestation [84302513](https://github.com/shareef01/notelikeus/attestations/84302513) (HTTP 200) all intact.
  - `v2.10.1` remains Latest stable (`releases/latest` → `v2.10.1`).
  - No Windows or Android stable release was published.

---

## 10. Remaining Risks, Untested Scenarios, Rollback Considerations, and Owner Actions

- **Rollback constraint preserved:** Do **not** roll the production Attachments Worker back to `49d83456-643d-4ea0-baed-7f67e4d9ed78` after migration `20261220010000` without reverting the database grant; use forward fixes per `ROLLBACK_RUNBOOK.md`.
- **Untested scenarios (unchanged from 2.10.2 release):**
  - Authenticated production attachment upload/finalization (no production test account created per safety boundary).
  - Real Windows 11/MSVC visual/runtime qualification.
  - Physical Android OEM device matrix and TalkBack accessibility pass.
- **Owner actions (optional / approval-gated):**
  1. **Production deployment of post-release fixes:** PR #618 (web reminder owner-binding, attachment path validation, Android logcat sanitization, Guava 33.7.2) and PR #619 (web dependency updates) are merged to `main` but **not** deployed to production. Approve a `Cloudflare Pages CI` production deploy (or schedule a `2.10.3` / `2.10.2-beta.2` release) when ready.
  2. **CodeQL alerts #16–#18:** Optionally dismiss as false positive in GitHub Security citing §7 above.
  3. **Owner branches:** Decide disposition of `test/board-threshold-scroll` and `ux/design-refinement`.

---

## 11. Final Environment and Cleanup Status

- Owner database container `supabase_db_notelikeus` was never started, modified, reset, or deleted.
- Physical Android devices `31071FDH2007WT` and `520c1f33` were never targeted.
- No temporary background processes, emulators, or Docker containers were left running by this session.
- Working tree is clean on `main` (apart from preserved untracked `.audit/`).

---

## 12. Phase 4 Final Verification & Security Remediation Addendum (2026-12-21)

Following the initial closure commit (`78e3ddbb762f7a7b927646919ae6e71c58e52dbe`), an independent
read-only verification and targeted security review established the following updates:

- **Historical production deployment of `78e3ddbb`:** Cloudflare Pages CI `#947`
  ([50793773375](https://github.com/shareef01/notelikeus/actions/runs/50793773375)) was explicitly
  approved by `shareef01` for `environment: production` and deployed `78e3ddbb` (`main-De2Ky6Hl.js`
  sha256 `a0fc09040772dd9c5cf12fe1095e66a5a1927a4a3e58a1ec51c18a2de2881238`, `sw.js` sha256
  `81251cd1471bbe9e8c5b464d8aad2a68abdef9d70f24144b0ecbcf3bbdeea95e`) to `https://notelikeus.pages.dev`
  on 2026-12-21T12:15Z. Cloudflare Pages CI `#946` (`50791600885`) on `9fe39350` was skipped cleanly.
- **Automatic CodeQL resolution of alerts #16–#18:** PR #618's `assertValidAttachmentSegment`
  validation in `web/src/lib/attachments/attachmentObjectKey.ts` resolved CodeQL alerts #16, #17,
  and #18 automatically on `main` (`state: fixed`, `0` open CodeQL alerts).
- **Newly discovered and remediated residual security defects (this remediation PR):**
  - **`P4-SEC-001-A`:** Separated authoritative cross-tab owner transitions (`SET_REMINDER_OWNER`,
    serialized via IndexedDB `notelikeus-reminder-coord` `owner_state` `readwrite` transactions with
    monotonic `generation`) from ordinary `SYNC_REMINDERS` (which never changes owner and rejects
    stale, future, or equal-generation conflicting-owner messages). `SwReminderManager` refreshes
    from IndexedDB, prunes departing-owner and legacy ownerless reminders *before* `fireDue`,
    enforces `ownerEpoch`, and runs `onDismissOtherOwners` strictly *after* sync inside `runExclusive`;
    `authStore.enterGuestMode` commits an authoritative transition to `'guest'`.
  - **`P4-SEC-001-B`:** Removed raw Supabase user UUIDs and note IDs from notification URLs; existing
    windows use validated `postMessage`, and cold starts use an atomic single-use, 2-minute TTL,
    128-bit opaque IndexedDB handoff (`reminderHandoff.ts`, `/?reminder=<32-hex>`, `get`+`delete`
    in one `readwrite` transaction committed before returning, with bounded expired-entry cleanup).
  - **`P4-SEC-002`:** Remediated all 21 remaining direct `android.util.Log.*(..., error)` sites in
    `composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/`, eliminated unsafe
    `BackupExportResult.Error` interpolation in `MainActivity.kt:253`, removed raw `expectedUid`
    logging in `SyncWorker.kt:58`, and added a source-scanning regression test in
    `AppLogSanitizationTest.kt`.
- **Remaining build-time Guava risk (Dependabot Alert #29):** Android `releaseRuntimeClasspath`
  resolves patched `com.google.guava:guava:33.7.2-jre` (`33.7.2-android` variant). The remaining
  `33.4.0-jre` entry originates strictly from AGP `9.4.1` build-time plugins (`com.android.tools:common:32.4.1`,
  `crash:32.4.1`, `lint`); exploitation requires untrusted `ObjectInputStream.readObject()` input and
  is not reachable at build time or shipped in APK/AAB. Tracked for upstream AGP upgrade.
- **Pending owner authorization (not executed):**
  - Merging this remediation PR, approving production Web `2.10.3` deployment, and tagging/publishing
    Android prerelease `v2.10.3-beta.1` (`versionCode 27`).
  - Controlled authenticated production attachment smoke test with dedicated synthetic accounts.
  - Deferred Windows 11/MSVC and physical Android OEM/TalkBack qualification.

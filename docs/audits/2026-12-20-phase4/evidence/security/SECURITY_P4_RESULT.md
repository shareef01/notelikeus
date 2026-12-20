# Phase 4 independent security, privacy and data-integrity review (Agent 6 / task-28)

**Reviewer:** `security-p4` (independent, read-only on product code and docs).
**Branch:** `audit/2026-12-20-phase4` (baseline `6ea1073e`, Phase 3 candidate code `0ad1445e`; earlier
baseline `bcc491e2`). **Status of this document:** FINAL — **post-review final code SHA
`530ef2a5`** (`cd94c160` web, `870ed898` + `3dca6918` + `d34fda76` + `632f12ed` + `530ef2a5`
Android, `81871b40` CI, `a44e1ece` Rust D-12; 8 commits, 32 files). Post-commit re-review is in
§11; the targeted security/data-integrity review of post-review product fix `530ef2a5`
(P4-QA-001) is appended in §12.
**Write scope:** only `docs/audits/2026-12-20-phase4/evidence/security/`. No product file was edited,
committed, reverted, deleted or built by this reviewer; no push/tag/deploy/hosted access; no owner DB
(`supabase_db_notelikeus`/54325) or production credentials; no emulator/stack/DB mutation. Local
read-only commands and light synthetic checks only (CI invariant/guard tests, source review, local
secret scans, reading fresh build/test/evidence logs written by the implementing agents).

Companion evidence: [`baseline-rechallenge.md`](baseline-rechallenge.md) (baseline F1–F12 and Phase 3
re-challenge detail, commands, working notes).

---

## 1. Executive summary

**New P0/P1/P2 security or data-integrity defect found in the Phase 4 code diff: none.**
Final code SHA reviewed: **`530ef2a5`** (`cd94c160` web, `870ed898` + `3dca6918` + `d34fda76` +
`632f12ed` + `530ef2a5` Android, `81871b40` CI, `a44e1ece` Rust D-12; `530ef2a5` is the
post-review P4-QA-001 guest-adoption wiring fix reviewed in §12). The Phase 4 changes make targeted
security/privacy/release-integrity improvements and, once the findings below were corrected, did
not weaken the Phase 3 guards:

- **Android G-P3-02 (departing alarm residue):** fixed with a shared `finishTransition` sweep at every
  owner-transition return (`switchAccount`, recovery paths, sign-out) plus end-to-end JVM tests that
  cancel alarm+notification immediately and preserve the current owner's same-id reminder.
- **Android G-P3-05 (raw Throwable in logcat, F12 paths):** F12 sign-in/adoption/sign-out/resume logs
  now emit a bounded class-name chain only (`failureDiagnostic`) and never attach the raw Throwable;
  new JVM tests capture the exact `java.util.logging` records that reach logcat. Follow-up
  `3dca6918` de-duplicates the chain by Throwable identity (cycle-safe, still bounded to 4 class
  names, no messages) and was reviewed after commit.
- **QA3-02 (debug cleartext tooling):** a debug-source-set-only manifest + network security config
  (base deny, exact local hosts only) was added; release source set and main manifest are untouched;
  fresh merged manifests (19:17 CET) confirm debug carries `networkSecurityConfig`, release carries
  neither `networkSecurityConfig` nor `usesCleartextTraffic`, benchmark carries neither, and
  `androidApp/src/main`/`build.gradle.kts` are unchanged (`android-manifest-release-isolation.txt`).
- **G-P3-03 / QA3-03 (gate notice/Retry/duplicate toast):** `ToastHost` is mounted on the auth gate;
  pending/failed cleanup is shown inline with a working Retry; success is toasted once; cleanup stays
  owner/epoch-scoped and B's data/session/screen remain untouched.
- **CI-P3-03 (Wrangler unpinned):** exact `4.173.1` pinned in root `package.json`, integrity-pinned
  in root `package-lock.json` (+136 packages, no existing package removed/changed), passed as
  `wranglerVersion` to all four `wrangler-action` uses, and every CLI invocation now uses
  `npx --no-install wrangler` (or exact version) with root `npm ci` ordering; new invariant tests pin
  it.
- **CI-P3-04 (Rust release gate/toolchain):** `release` now `needs: [changes, test, audit]` with
  explicit `needs.*.result == 'success'` conditions; test/audit/live/native-live check out the released
  tag on a release dispatch; `rust-toolchain.toml` pins exact `1.100.0` (verified active locally);
  all five Rust jobs install that toolchain from the file.
- **Release artefact integrity:** Android release now generates `.sha256` sidecars from the downloaded
  APK/AAB and attests + attaches them; Rust release attests and attaches the zip, `.sha256` and
  `.cdx.json`. `native-live` now runs the previously-unrun `notelikeus-app` live tests with skip
  detection.
- **Backend rollout rehearsal (evidence inspected):** real 45-migration old DB, old Worker on old DB
  (11/11), new Worker on old DB fallback (11/11, one fallback warning), real Worker-first
  `migration up` (2 migrations), new Worker on migrated DB (11/11), ACL state after migration
  (`old7_auth=false`, `worker_rpc` service-role only), real pending-state guard rehearsal 0 failures.
  No migration/Worker product source was edited. First `lane5_6` run hit a harness `run_env` bug
  (`EXPECT=...` executed as a command, exit 127); `backend-p4` fixed the harness and re-ran
  successfully: old Worker on migrated DB refused (403/no row/R2 orphan), new Worker on reversed DB
  11/11 (fallback warning 1), old Worker on reversed DB 11/11, recovery clean with final pgTAP 47/614
  (§5, §11).

**Release-block verdict (security/data-integrity scope):** **no security/data-integrity code block
on final SHA `530ef2a5`** (including the §12 post-review P4-QA-001 fix). Phase 4 remains **not release-ready overall** for non-security
reasons (Android signed-in runtime, QA, Windows BLOCKED, deploy pending) and because release
governance owner decisions remain open (production approval environment, tag protection, Android
release SBOM, DB-02 rollout preconditions). Remaining security residuals are **Low/pre-existing**
(P4-SEC-001 web stale notification owner binding; P4-SEC-002 non-F12 logcat Throwables); Android
JVM focused gate is green (`632f12ed`, 140/140) after the test-only P4-SEC-005 fix; **detekt is red
on two pre-existing findings** (present at baseline `6ea1073e`, not introduced by Phase 4 — see §11),
and a full post-`632f12ed` APK/QA rerun remains Agent 1/7 scope.

---

## 2. Findings table

| ID | Severity | Component | Location | Finding / status | Release-blocking? |
|---|---|---|---|---|---|
| **P4-SEC-001** | Low (pre-existing) | Web/PWA reminders | `web/src/sw.ts:67-78,139-169`; `web/src/lib/reminders/reminderScheduler.ts:42-45`; `web/src/App.tsx:58-82` | Reminder notification/`?note=` click carries only a local `noteId` (no owner binding) and posted notifications are not dismissed on sign-out/account switch. A stale A notification clicked while B is signed in opens B's same-id note (device-local note ids collide). No A data is exposed. **Open residual** (not introduced by Phase 4; not fixed in Phase 4). | No (Low; pending owner accept/follow-up) |
| **P4-SEC-002** | Low (pre-existing residual) | Android logging | `composeApp/src/commonMain/.../GuestAdoptionCoordinator.kt:314,393,460,1361,1391,1515,1589`; `.../AndroidSyncManager.kt:291`; `.../ReminderDeliveryGate.kt:50`; `.../AndroidAttachmentBytesProtector.kt:77,142`; others | F12 paths are sanitized (verified), but other diagnostic `AppLog.warn(..., throwable)` sites still attach raw Throwables (messages/paths/stack) to logcat. Logcat only; no UI leak. **Partially closed / residual**. | No (Low) |
| **P4-SEC-003** | Low (CI/release-integrity; found pre-commit, **fixed in `81871b40`**) | CI Rust `native-live` | `.github/workflows/desktop-rust.yml:405-441` (before fix `signed_in_` filter + `2 passed`); `scripts/ops/ci-workflow-invariants.test.mjs` | New app-live step filtered `signed_in_`, which matches 3 tests (incl. offline `failed_signed_in_store_load_preserves_guest_notes`), while requiring `2 passed`; the job would fail every run. **Fixed before commit** to filter `between_installs` (matches exactly the two live tests), no-`skipped:` check, both test names `... ok`, `2 passed`; invariants updated. Verified by reviewer: filter matches exactly 2 fns; invariants 28/28 pass; `81871b40` commit clean; `ci-p4` simulated pass/skip/old-3-test output correctly. | No after fix (hosted run still unverified) |
| **P4-SEC-004** | Info (CI test portability; found pre-commit, **fixed in `81871b40`**) | CI invariant test | `scripts/ops/ci-workflow-invariants.test.mjs` (wrangler test `stagingPages` match) | CRLF working copies made the new invariant test fail locally on `deploy-staging-pages.mjs`; **fixed before commit** by normalizing CRLF. Invariants 28/28 locally. | No |
| **P4-SEC-005** | Low (test-gate/release-integrity; found in post-commit run; intermediate `d34fda76` did not compile; **FIXED in `632f12ed`**) | Android JVM test (`CloudSyncControllerFailureLogTest`) | `composeApp/src/androidUnitTest/.../CloudSyncControllerFailureLogTest.kt:135-138` (as committed in `870ed898`) | New `failureDiagnostic` test built `IllegalStateException("top", FileNotFoundException("middle"))` then `.apply { initCause(...) }`; `Throwable.initCause` throws when a cause already exists, so the test failed (`Can't overwrite cause`). Focused run at `a44e1ece`: 46 tests, 1 failed (CoordinatorTest 30/30, FailureText 8/8, FailureLog 7/8). `d34fda76` replaced it with `FileNotFoundException("middle", RuntimeException("inner"))`, but `FileNotFoundException` has no cause constructor → `compileDebugUnitTestKotlinAndroid FAILED` at `:138`. **`632f12ed`** uses `IOException("middle", RuntimeException("inner"))` + updated expected chain; focused rerun **16 classes / 140 tests / 0 failures** incl. FailureLog 8/8; product code untouched. | No after `632f12ed` (closed) |

No P0/P1/P2 findings. Two pre-commit findings (P4-SEC-003/004) were reported to `ci-p4`, fixed, and
re-verified by the reviewer; one post-commit test-only defect (P4-SEC-005) was found in the Android
JVM run and fixed in `d34fda76`. One earlier candidate (guest-reminder owner binding at sign-out) was
**withdrawn as a false positive** after `android-p4` correctly pointed out `persistState` updates
`liveOwner` — see §3.5.

---

## 3. Detailed findings

### P4-SEC-001 — Web reminder notification / note deep link lacks owner binding (Low, pre-existing, open)

- **Component / locations:** `web/src/sw.ts:67-78` (`fireReminder`: `data: { noteId }`),
  `web/src/sw.ts:139-169` (`notificationclick` navigates to `/?note=<noteId>` or posts
  `OPEN_NOTE { noteId }`), `web/src/lib/reminders/reminderScheduler.ts:42-45` (payload only
  `noteId`, `fireAt`; fixed generic title/body), `web/src/App.tsx:58-82` (`?note=` and `OPEN_NOTE`
  validate only `/^\d+$/`, then `openNote(noteId)`), `web/src/lib/reminders/swReminderPayload.ts`
  (`SwReminder` has no owner field).
- **Reproduction / evidence (verified by source trace; not runtime-reproduced by this reviewer):**
  1. Account A (owner namespace A) has a note whose local id is `5` with a reminder; the SW fires a
     notification (`tag: notelikeus-reminder-5`, `data: { noteId: "5" }`). Notification title/body
     are fixed strings, so no note text is exposed.
  2. A signs out (or the account is deleted); `handleAuthUser` clears local state and the notes-store
     subscription calls `rescheduleAllReminders([])`, which clears A's pending SW timers/cache. The
     **already-posted OS notification is not closed** (no `getNotifications()` / close call anywhere
     in `web/src`; only `event.notification.close()` on click).
  3. B signs in on the same browser. Web note ids are device-local numeric ids reused per owner, so
     B can also have note `5`.
  4. Clicking A's lingering notification opens `/?note=5` (or posts `OPEN_NOTE`), and
     `App.tsx`'s effect opens B's current-owner note `5`. No A-owned data is read (IndexedDB rows
     are owner-scoped and A's session is gone); the action is a stale A-bound notification driving
     navigation in B's account.
- **Root cause:** owner identity is absent from web reminder notifications, `?note=` and the
  `OPEN_NOTE` message; posted notifications are neither owner-tagged nor dismissed at owner
  boundaries. This is the web analogue of Android F8 (which fixed the same class with owner-bound
  PendingIntent/notification tags). Phase 3's F8/G-P3-02 remediation was Android-only; Phase 3's
  `NEW-09` only covered the SW schedule for a session revoked while the app was closed.
- **Impact:** low. No cross-account confidentiality breach (the current owner's own note opens, or
  nothing if the id is absent); user-visible wrong-context jump/wrong-note opening and a stale
  cross-account notification residue. Privacy/ownership of data holds.
- **Minimal recommended correction:** include the owner key (or a per-owner notification tag) in the
  notification `data` and in the `?note=`/`OPEN_NOTE` payload; on click/deep link, ignore it unless
  the owner matches the current live owner; optionally close posted reminder notifications on
  sign-out/account switch (`registration.getNotifications()` filter by tag/owner). Add a SW/e2e test:
  A notification clicked while B is active must not open B's note; current-owner click still opens
  the note.
- **Verification requirement:** unit test on payload/click validation + browser/SW two-account
  runtime check (or QA lane); then update this residual/ledger.
- **Release-blocking verdict:** **No** — Low, pre-existing, fail-safe regarding data isolation; record
  as accepted residual/follow-up if not fixed in Phase 4.

### P4-SEC-002 — Raw Throwable remains attached to logcat at non-F12 diagnostic sites (Low, pre-existing residual; F12 subset fixed)

- **Component / locations (examples):** `GuestAdoptionCoordinator.kt:314` (`Could not establish
  guest library readiness`), `:393` (sign-out cleanup failed), `:460` (resolution failed closed),
  `:1361`, `:1391`, `:1515`, `:1589` (`bestEffort`); `AndroidSyncManager.kt:291` (cleanup after
  deletion) and other sync/cleanup catches; `ReminderDeliveryGate.kt:50` (note read failure);
  `AndroidAttachmentBytesProtector.kt:77,142`. `AppLog.warn(tag, msg, error)` forwards the Throwable
  to `java.util.logging` (`AppLog.android.kt:12-14`), which reaches logcat with message/stack.
- **Evidence / reproduction:** source trace of `AppLog.warn` call sites (grep in §10 of
  `baseline-rechallenge.md`); baseline G-P3-05; the new
  `CloudSyncControllerFailureLogTest` proves F12 paths no longer attach the Throwable, while the
  sites above still pass `error`/`failure`.
- **Root cause:** G-P3-05 remediation was deliberately scoped to the F12 user-facing failure paths
  (`CloudSyncController` sign-in/adoption/sign-out/resume); general diagnostic logging still uses the
  raw-Throwable overload. `failureDiagnostic` is local to `CloudSyncController`.
- **Impact:** low. Logcat only; no UI/notification leak; may include exception messages with paths or
  transport details in bug reports/logcat. Requires adb/bug-report access.
- **Minimal recommended correction:** either route remaining diagnostic sites through a shared
  class-chain helper (or gate raw Throwable logging to debug builds via `AppConfig.isDebug`), or
  explicitly record the accepted residual in Android notes/ledger. Do not weaken diagnostics needed
  to debug key/attachment failures.
- **Verification requirement:** extend the `java.util.logging` capture test to representative sites
  if sanitized, or record the acceptance; re-run focused JVM tests.
- **Release-blocking verdict:** **No** — Low, pre-existing; G-P3-05 F12 acceptance criterion is met.

### P4-SEC-003 — CI app-live test filter/count defect (Low CI/release-integrity; found pre-commit, fixed)

- **Component / location:** `.github/workflows/desktop-rust.yml:405-441` (`native-live` new
  "App live tests (notelikeus-app)" step) and `scripts/ops/ci-workflow-invariants.test.mjs:580-586`
  (pre-fix).
- **Finding / reproduction (as observed in the working tree at 19:00 CET):** the step ran
  `cargo test -p notelikeus-app --locked --lib -- --test-threads=1 --nocapture signed_in_` and
  required `test result: ok. 2 passed; 0 failed`. `signed_in_` is a substring filter that matches
  **three** tests in `desktop-rust/crates/notelikeus-app/src/service.rs`:
  `signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes` (:2221),
  `signed_in_images_upload_between_installs_and_delete_through_local_worker` (:2283), and the offline
  `failed_signed_in_store_load_preserves_guest_notes` (:2620). Phase 3's own log
  (`evidence/rust/live/app-live-sync-and-images-green.log:12-17`) confirms filter `signed_in` yields
  `3 passed` (2 live + 1 offline). The new step would therefore observe `3 passed` and fail its own
  `2 passed` grep on every Rust/native-live run.
- **Root cause:** overly broad substring filter with an exact count assertion; the invariant test
  encoded the same mistake.
- **Impact:** Low in security terms (fail-closed: the job goes red rather than passing without
  tests), but the newly added R-FR3 app-live coverage would be unusable and block PRs/rehearsals; a
  red CI gate can also mask real failures.
- **Minimal fix (implemented by `ci-p4` before commit):** filter `between_installs` (matches exactly
  the two live tests), retain `no 'skipped:'`, require each live test name to appear as `... ok`,
  retain `2 passed; 0 failed`; invariant test updated to pin the filter and reject `--nocapture
  signed_in_`.
- **Reviewer verification:** grep confirms `between_installs` matches exactly those two test
  functions; `node --test scripts/ops/ci-workflow-invariants.test.mjs` → **28/28 pass** (19:00 CET);
  `ci-p4` reports `actionlint -shellcheck=` exit 0. No hosted workflow run is possible locally
  (owner-gated).
- **Release-blocking verdict:** **No after fix.** Hosted `native-live` execution remains unverified
  (owner-dispatched CI).

### P4-SEC-004 — CI invariant test CRLF portability defect (Info; found pre-commit, fixed)

- **Component / location:** `scripts/ops/ci-workflow-invariants.test.mjs` new wrangler test
  (`stagingPages` regex on `scripts/ops/deploy-staging-pages.mjs`).
- **Finding:** on this Windows-origin working tree the file is CRLF; the test matched a literal
  `'--no-install',\n` pattern and failed locally even though the content was correct. (The same test
  already normalized CRLF for its `executableFiles` loop; the new `stagingPages` read missed it.)
- **Impact:** Info — test portability/red local test only; no product behaviour.
- **Fix (implemented by `ci-p4` before commit):** normalize CRLF before matching; re-verified by
  reviewer (28/28 pass). **Release-blocking:** No.

### P4-SEC-005 — Android JVM test constructed an invalid cause chain (Low test-gate/release-integrity; found post-commit; **FIXED in `632f12ed`**)

- **Component / location:** `composeApp/src/androidUnitTest/kotlin/com/aus/notelikeus/ui/main/CloudSyncControllerFailureLogTest.kt:135-138`
  (as committed in `870ed898`; not touched by `3dca6918`).
- **Finding / reproduction:** Android agent's focused JVM run at 19:16
  (`:composeApp:testDebugUnitTest --tests GuestAdoptionCoordinatorTest --tests CloudSyncControllerFailureLogTest
  --tests CloudSyncControllerFailureTextTest`) reported **46 tests, 1 failed**:
  `CloudSyncControllerFailureLogTest > failureDiagnostic reports class chain only and stays bounded FAILED`
  with `java.lang.IllegalStateException: Can't overwrite cause with java.lang.RuntimeException:
  inner token=sk-live-secret` at `Throwable.initCause` (test line 137). The test built
  `IllegalStateException("top...", FileNotFoundException("middle..."))` (which already has a cause) and
  then called `.apply { initCause(RuntimeException("inner...")) }`.
- **Root cause:** test-only misuse of `Throwable.initCause`; the product `failureDiagnostic` function
  is correct. XMLs from that run: `GuestAdoptionCoordinatorTest` **30/30 pass**,
  `CloudSyncControllerFailureTextTest` **8/8 pass**, `CloudSyncControllerFailureLogTest` **7/8**
  (only this test failed). So the G-P3-02 coordinator tests and the other seven F12 log tests passed.
- **Impact:** low in product terms (test-only; no product behaviour), but the Android JVM gate was
  RED at `a44e1ece`, so the Phase 4 "Android JVM tests green" claim could not be certified until
  fixed and re-run.
- **First fix attempt (`d34fda76`) still RED — compile failure:** it replaced the `initCause`
  overwrite with `FileNotFoundException("middle /data/secret", RuntimeException("inner..."))`, but
  `java.io.FileNotFoundException` has only `()` and `(String)` constructors — no cause constructor.
  Android agent's run (`gates-main-2.log:268-277`) shows `e: .../CloudSyncControllerFailureLogTest.kt:138:13
  None of the following candidates is applicable ... Too many arguments for 'constructor(p0: String!):
  FileNotFoundException'` and `> Task :composeApp:compileDebugUnitTestKotlinAndroid FAILED`. So
  `d34fda76` was not a valid fix.
- **Final fix (`632f12ed`, "test(android): use an IOException cause in the diagnostic chain
  fixture"):** `IOException("middle /data/secret", RuntimeException("inner token=..."))` and expected
  `IllegalStateException<-IOException<-RuntimeException` (`+3/-2`, plus `java.io.IOException` import;
  one test file only; parent `d34fda76`; author/committer shareef01; no AI trailers). Product
  `failureDiagnostic` unchanged.
- **Verification (reviewer-checked):** Android agent's focused rerun at `632f12ed` content
  (`focused-tests-2.log`, 19:20–19:21): **BUILD SUCCESSFUL in 37s, FOCUSED_EXIT=0**, **16 test
  classes / 140 tests, 0 failures/errors**, including `CloudSyncControllerFailureLogTest` **8/8**,
  `GuestAdoptionCoordinatorTest` 30/30, `FailureTextTest` 8/8, `ReminderOwnershipF8Test` 5/5,
  `ReminderDeliveryGateTest` 6/6, `NavigationIntentsTest` 29/29, `CloudSyncController*` and
  `AndroidSyncManager*` suites; `androidApp` tests `DebugCleartextOverlayTest` 3/3 and
  `MainActivityNoteIntentDeferralTest` 4/4. XMLs copied to `evidence/android/test-xml/` (FailureLog
  XML `tests="8" failures="0" errors="0"`); reviewer summary in
  `evidence/security/android-focused-rerun-140-tests.txt`.
- **Release-blocking verdict:** **No — CLOSED** as a test-only defect fixed in `632f12ed` with green
  focused evidence; product security unaffected. `detekt` red on two pre-existing findings remains a
  separate non-security gate item (§11).

### 3.5 Withdrawn observation (transparency): guest-reminder owner binding at sign-out

An earlier interim note to the lead/android agent claimed restored guest reminders after sign-out were
armed under the departing account key because `finishTransition` ran before `completeSignOut` assigned
`liveOwner = Guest`. **This was a false positive**: `persistState`
(`GuestAdoptionCoordinator.kt:1572-1577`) sets `liveOwner = state.owner` and `intentPending =
state.intent != null`; every `finishTransition` call site persists `next`/`after` immediately before.
`restoreOnSignOut` therefore already had `liveOwner = Guest`, `intentPending = false` before
`reconcileReminders(Guest)` in HEAD. `android-p4` correctly flagged this and I re-checked all call
sites. No wrong-binding window existed in HEAD.

What was genuinely weak: the pre-existing test `sign-out binds guest reminders to guest ...` only
asserted `scheduled.any { noteId == 1L }`, and `RecordingReminderManager` did not record
`GuestAdoptionBlocking.currentOwnerKey()` at arming time — the invariant was implicit. Phase 4 now
makes it explicit (`liveOwner = owner` at the top of `finishTransition`) and adds `scheduledOwnerKeys`
assertions for guest sign-out, A→B switch, and switch recovery. Recorded as a **verified strength /
test-coverage improvement**, not a defect. Committed in `870ed898` (Android) with the G-P3-02 sweep
and F12 log sanitization; the follow-up `3dca6918` only makes `failureDiagnostic` de-duplicate by
Throwable identity (still class names only, depth ≤4, cycle-safe) and does not change F12 privacy.

---

## 4. Re-challenge of F1–F12 and Phase 3 security findings at the Phase 4 head

(Full baseline detail and commands in [`baseline-rechallenge.md`](baseline-rechallenge.md).)

| ID | Guard at Phase 4 head | Phase 4 change | Re-challenge result |
|---|---|---|---|
| F1 same-UID restore with live guest rows | `cancelRestoreWithLiveSession` re-parks guest rows, keeps seal, never discards (`GuestAdoptionCoordinator.kt:998-1040`) | none to this path; transition wrappers now also sweep/reconcile | Guard intact; no weakening. JVM/device runtime not rerun by reviewer |
| F2 stale caller uid | `ensureReadyForSession` compares `sessionUidProvider()` before mutation (`:293-320`); `syncAllowed` repeats; commit-generation fences | none | Guard intact |
| F3 restored sealed uploads | deferred upload flush after settle (`resolve`/`ensureReadyForSession`/`onSignedIn`) | none | Guard intact |
| F4 pre-install fail-closed | `GuestAdoptionBlocking.requireInstall()` + fail-closed `isBlocking()` | none | Guard intact; known cold-process-before-coordinator window unchanged |
| F5 backup export gate | `NoteBackupExporter:23` `requireSettled("Backup export")` | none | Guard intact |
| F6 Rust live test | Phase 3 closed; release gate now requires test/audit and checks out tag | CI gating improved | Source/evidence inspected; not rerun by reviewer |
| F7 legacy authenticated coverage | pgTAP plan 49; Phase 4 backend ACL/trust lanes pending completion | no migration/Worker edits | Baseline evidence reviewed; Phase 4 lanes inspect below |
| F8 stale departing alarms | Owner-bound PendingIntent/notification/deep link + delivery/navigation gates + durable sweep | **G-P3-02 fixed:** `finishTransition` sweeps at end of `switchAccount`, sign-out, recovery paths (`GuestAdoptionCoordinator.kt:1431-1444`; call sites `:785,832,858,943,974,1035,1074,1098,1133`); tests `GuestAdoptionCoordinatorTest.kt:1206,1283` and cancel-attempt assertion `:1054-1077`; binding captured by `RecordingReminderManager.scheduledOwnerKeys` (`GuestAdoptionTestSupport.kt:157-170`) | Mechanism sound; no current-owner same-id cancellation (owner-scoped PendingIntent/tag); failed cancels stay durable; tests reviewed (run evidence pending §11) |
| F9 deploy secret branch | Phase 3 closed | none | Verified via baseline review |
| F10 Worker-first allowlist | `scripts/ops/require-migrations-applied.sh:130` exact allowlist; guard tests 19/19 | none (rehearsed on real pending state) | Real pending guard rehearsal 0 failures (backend evidence) |
| F11 deleted-account cleanup | Owner/epoch fail-closed cleanup + durable marker + shared-session guard + editor flush fence | **G-P3-03/QA3-03 fixed:** gate ToastHost, inline pending/failed notice + Retry, single success toast; hook single-flight; cleanup semantics unchanged (`notesSyncService.ts:258-330`, `usePendingDeletedAccountCleanup.ts`, `AuthScreen.tsx:149-186`, `App.tsx:126-141`); tests `App.deletedAccountGate.test.tsx`, `AuthScreen.deletedAccountCleanup.test.tsx`, updated hook/service tests | No weakening: owner scope, fail-closed hide, marker durability, B-untouched, shared-session guard all intact; one success toast; B rows/session untouched; raw `account_deleted` absent. Verified in code + unit/runtime evidence |
| F12 raw Android failure text | `CloudSyncController` localized mappings; `EmailCodeException` uses authored messages (`describeEmailCodeFailure`) | **G-P3-05 fixed for F12:** `failureDiagnostic` class-chain only (`CloudSyncController.kt:52-70`, call sites `:199,316,320,340,434,571`), no Throwable attached; `CloudSyncControllerFailureLogTest` captures JUL records | UI clean; F12 logcat sanitized; non-F12 raw Throwables remain (P4-SEC-002) |
| **G-P3-01** evidence counts | Fixed in Phase 3 | none | No Phase 4 regression found in this review |
| **G-P3-02** A→B alarm residue | Baseline confirmed gap | fixed (`finishTransition` sweep) | Reviewed; tests; **verified strength** (run evidence §11) |
| **G-P3-03 / QA3-03** gate UX | Baseline confirmed | fixed (gate ToastHost + inline notice + Retry + dedupe) | Reviewed; runtime evidence `evidence/web/f11/gate-notice-chromium.json` shows resume/failure/retry checks pass; B-untouched unit test |
| **G-P3-04** legacy unbound reminders fail closed | `alarmOwnerAllowed` / navigation owner checks; caveat documented | no semantic change | Residual accepted; release-note acknowledgement + owner decision still required |
| **G-P3-05** raw Throwable logcat | F12 calls sanitized | F12 fixed; broader diagnostic sites remain (P4-SEC-002) | Partial closure; Low residual |
| **QA3-02** debug cleartext | Baseline confirmed gap; debug APK could not reach local HTTP | debug-only manifest + restricted network security config (`androidApp/src/debug/AndroidManifest.xml`, `androidApp/src/debug/res/xml/network_security_config.xml`), static test `DebugCleartextOverlayTest`; release main untouched (`870ed898`) | Fresh merged manifests verified independently: debug (19:17) has `networkSecurityConfig`; release (19:17) has neither `networkSecurityConfig` nor `usesCleartextTraffic`; benchmark cached no attrs; `androidApp/src/main`/`build.gradle.kts` unchanged; base cleartext denied; exact hosts only (AOSP `includeSubdomains` default `false`) |
| **QA3-01** A→B reload session hint | Phase 3 fixed/qualified | none | No regression (untouched) |
| **QA3-04** Android signed-in runtime | Not verified in Phase 3 | Phase 4 Agent 1/QA attempt; not verified by reviewer | Open non-security release gate |
| **CI-P3-01/02** CodeQL bypass / @types/node | Phase 3 fixed; invariants 24→28 pass | none | Verified by rerun 28/28 |
| **CI-P3-03** Wrangler unpinned | Baseline open | exact 4.173.1 root manifest+lock, 4 `wranglerVersion`, CLI `--no-install`, invariant test (`81871b40`) | Verified by source/lock/invariants + `ci-p4` clean temp `npm ci`/wrangler 4.173.1 resolution/Worker 210/dry-run/dev smoke/R2 round trip; hosted deploy unverified (see §6) |
| **CI-P3-04** Rust release gate/toolchain | Baseline open | `needs: [changes,test,audit]` + explicit result checks; tag checkout; `rust-toolchain.toml` 1.100.0; all jobs install active toolchain (`81871b40`) | Verified by source/invariants; 1.100.0 active locally; hosted run unverified; residual tag-move TOCTOU & pre-pin old-tag fallback (§7) |
| **CI-P3-10** historical local key | Phase 2 logs immutable; Phase 3 clean | Phase 4 materials scanned at final: **no `sb_secret_`, service-role keys, private keys or cloud tokens**; only 2 benign public local demo anon JWTs (`secret-scan-final-632f12ed.txt`) | No new exposure found |
| **Backend old-DB/Worker-first gap** | Phase 3 PARTIAL | real 45-migration old DB, old Worker old DB 11/11, new Worker old DB fallback 11/11, real `migration up` (2 applied), new Worker migrated 11/11, ACL post-state, real pending guard 0 failures; no migration/Worker edits | Evidence inspected; ACL/trust/OBS-6/races/guard confirmed; old-Worker-on-migrated refusal + reversed-DB lanes re-run after a harness bug and recorded §11 |
| **DB-02 fallback / legacy ACL** | Phase 3 verified via reversed DB | now also real old-DB + fallback lane; migration files unchanged | Trust/ACL design re-verified by review; rollout window residual noted (§7) |
| **Historical Phase 2 local-only key** | disposed local stack | No new exposure in Phase 4 evidence; archive must exclude Phase 2 logs | Residual owner decision |

---

## 5. Verified strengths (checked against source/logs, not summaries)

**Android / privacy**
- **G-P3-02 sweep:** `finishTransition` sets `liveOwner`, sweeps `pendingAlarmCleanups` (owner-scoped
  `cancelReminder(ownerKey, noteId)` / notification tag `ownerKey:noteId`), then re-arms the new
  owner; current owner's same-id alarm/notification is not cancelled; failed cancels persist for
  retry. Applied on every transition return where a departing id could be recorded, including
  recovery paths that previously returned without sweep/reconcile. New tests:
  `GuestAdoptionCoordinatorTest.kt:1206` (A→B immediate alarm+notification cancel, B same-id kept and
  re-armed as `bob`), `:1283` (switch recovery), `:1054` (`cancelAttempts` proves attempt despite
  failure), plus sign-out binding assertions.
- **G-P3-05 (F12):** `failureDiagnostic` collects simple class names up to depth 4, cycle-safe
  (`CloudSyncController.kt:52-70`); F12 log sites use it or enum category; raw Throwable removed;
  tests capture `java.util.logging` records and assert `record.thrown == null` and absence of
  messages/paths/tokens/emails. UI mapping unchanged and authored.
- **QA3-02 debug overlay:** only `androidApp/src/debug/` is added; `src/main` manifest unchanged; no
  `usesCleartextTraffic` anywhere in source; network security config has `base-config
  cleartextTrafficPermitted="false"` + one exact-host `domain-config` (`10.0.2.2`, `127.0.0.1`,
  `localhost`, `192.168.2.174`), no wildcard (`includeSubdomains` omitted → AOSP default `false`,
  confirmed against AOSP `XmlConfigSource.parseDomain`); static guard test verifies source layout.
  Release/benchmark source sets carry neither attribute nor file.
  **Fresh merged-manifest evidence (independent inspect 19:17 CET, `android-manifest-release-isolation.txt`):**
  `merged_manifest/debug/processDebugMainManifest` (mtime 19:17:09, sha256 `737457e7…`) has
  `android:debuggable="true"` + `android:networkSecurityConfig="@xml/network_security_config"`;
  `merged_manifest/release/processReleaseMainManifest` (mtime 19:17:09, sha256 `46ed822c…`) has
  **none** of `networkSecurityConfig`/`usesCleartextTraffic`/`debuggable`; full
  `merged_manifests/{debug,release}` match the same hashes; benchmark manifest (cached, inputs
  unchanged since 18 Dec) has none; `network_security_config.xml` absent from `src/main/res/xml`;
  `git diff 6ea1073e..HEAD -- androidApp/src/main androidApp/build.gradle.kts composeApp/build.gradle.kts`
  = 0 files. The stale Dec-15 intermediates with old `usesCleartextTraffic="true"` were superseded
  and are not cited as evidence.
- **Android test evidence (19:16–19:21):** pre-fix run gave `GuestAdoptionCoordinatorTest` **30/30**,
  `CloudSyncControllerFailureTextTest` **8/8**, `CloudSyncControllerFailureLogTest` **7/8**
  (P4-SEC-005). After the compiling test-only fix (`632f12ed` content), the focused rerun was
  **16 classes / 140 tests, 0 failures/errors** (`focused-tests-2.log`, `FOCUSED_EXIT=0`), including
  `FailureLogTest` **8/8**, Coordinator 30/30, F8 5/5, ReminderDeliveryGate 6/6, NavigationIntents
  29/29, CloudSyncController*/AndroidSyncManager* suites; `androidApp` tests
  `DebugCleartextOverlayTest` **3/3** and `MainActivityNoteIntentDeferralTest` **4/4**. XMLs under
  `evidence/android/test-xml/`; merged manifests/evidence copied there match the independently
  inspected hashes (`737457e7…` debug, `46ed822c…` release). **Detekt caveat:** `:composeApp:detekt`
  at 19:17 reports **2 findings, both pre-existing at baseline `6ea1073e` and not introduced by
  Phase 4**: `ReminderDeliveryGate.kt:26` `reminderStillApplies` (6 params, threshold 6; F8 Phase 3
  code) and `GuestAdoptionCoordinator.kt:469` `resolveLegacyPending` (60 lines, max 60; body
  unchanged in Phase 4). This is a carried Phase 3 detekt-gate gap (Phase 3 did not run detekt on
  `ed5d4d96`); it needs a fix/suppression or explicit owner acceptance and is not a security defect.

**Web / F11 gate**
- `ToastHost` mounted only on the mandatory gate branch (`App.tsx:126-141`), no double mount with
  MainScreen; notice shows pending status (`role=status`) with Retry, or persistent error alert
  (`role=alert`) with Retry; Retry disabled only while busy; `onRetry` wired to hook's `retry`.
- `usePendingDeletedAccountCleanup` single-flights passes (`inFlightRef`), keeps `pending` derived from
  durable markers, sets `failed` only from cleanup outcomes, passes `notifyFailure:false` so the gate
  shows failures inline instead of duplicate toasts; cleanup itself remains owner/epoch scoped
  (`clearDeletedAccount`, `endDeletedAccountSessionSupabase` shared-session check, fail-closed hide,
  editor flush fence).
- Success toast emitted only from `runEndSessionOfDeletedAccount` when `currentOwner === null`
  (`notesSyncService.ts:258-275`); no duplicate on startup sweep or active cleanup; B's screen /
  session / rows untouched (unit + runtime evidence).
- Raw `account_deleted:` never surfaces; failure copy remains actionable.

**CI / supply chain**
- Wrangler 4.173.1: root `package.json` exact; root lock resolves 4.173.1 with `sha512-` integrity and
  only adds the wrangler dependency tree (verified: 136 added package entries, 0 existing entries
  removed/changed except root; 3 install-script packages esbuild/fsevents/workerd all integrity-
  pinned); all four `wrangler-action` uses pass `wranglerVersion: "4.173.1"`; all CLI calls
  (`setup-staging.sh`, `account-deletion-e2e.mjs`, `deploy-staging-pages.mjs`, `web/package.json`,
  workflow `npx`) use `--no-install`; `npm ci` precedes each CLI invocation where checked; invariant
  tests assert manifests, lock, action sites and CLI forms; no floating `npx wrangler` remains.
  `ci-p4` evidence (`evidence/ci/wrangler-*.log`, `worker-pinned-verify.log`) adds: clean temp root
  `npm ci` exit 0, `npx --no-install wrangler --version` = **4.173.1** from root, `workers/attachments`
  and `web/`, Worker lint/typecheck/210 tests pass, `wrangler deploy --dry-run` clean, local
  `wrangler dev` smoke on 4.173.1, and an `r2 object put/get --local` round trip.
- Rust gate: `release` `needs: [changes, test, audit]`, `if` requires dispatch-from-main + non-empty
  tag + `needs.test.result == 'success' && needs.audit.result == 'success'`; all four gate jobs check
  out `refs/tags/<release_tag>` when set; changes job sets `rust=true/native=true` for dispatch so
  gated jobs run; `rust-toolchain.toml` exact 1.100.0 + clippy/rustfmt; all five jobs install active
  toolchain (verified `rustup toolchain install` without arg installs active toolchain from file;
  1.100.0 active locally); `rust-toolchain.toml` in push/PR paths and both filter regexes.
- `native-live` now also runs the two `notelikeus-app` live tests with `between_installs`, rejects
  skips/partial runs; invariant tests cover filter and reject `signed_in_`. `ci-p4`'s guard simulation
  (`evidence/ci/app-live-guard.log`) accepts the real 2-live-test output, rejects a skip and rejects
  the old 3-test `signed_in_` output; the fix is committed in `81871b40`.
- Release evidence: Android checksum step runs after download, before attestation and `gh release
  create dist/*`; attestation subject covers `.apk`, `.aab`, `.sha256`; Rust attestation covers zip,
  `.sha256`, `.cdx.json` and all are uploaded; invariant tests pin order/coverage.
- Secret scan of all changed/untracked Phase 4 files (including evidence written by 19:00): no
  `sb_secret_`, private keys, cloud tokens, or non-demo JWTs.

**Backend (evidence inspected, 18:57–19:09; lane 4 security lanes confirmed)**
- `old-db-baseline.txt`: migrations=45 max=20261220000000, worker_rpc=0/core=0, old7_auth=true,
  users/notes/attachments/queue=0.
- `lane1-old-worker-old-db-smoke.log`: old Worker + old DB 11/11 incl. cross-owner 404, retry 409,
  re-upload 409.
- `lane2-new-worker-old-db-smoke.log`: new Worker + old DB 11/11 with exactly one fallback warning
  `Trusted attachment finalization RPC unavailable; using the legacy user-token finalize`.
- `lane3-migration-up.log`: real `supabase migration up` applied `20261220010000` and
  `20261220020000`; `after-migration-up-state.txt`: migrations=47, worker_rpc=1/core=1,
  `old7_auth=false old6_auth=false`, `worker_rpc_auth=false worker_rpc_anon=false worker_rpc_svc=true`.
- `lane4-new-worker-migrated-smoke.log`: 11/11 on migrated DB.
- `guard-rehearsal-real.txt`: real pending set `[20261220010000 20261220020000]`; normal deploy denied;
  exact allowlist accepted; subset/extra/non-compatible/empty/malformed/duplicate/unknown rejected;
  **0 failures**.
- `lane4-pgtap-clean.log`: 47 files / **614 tests PASS**; dirty full + OBS-6: `obs6-pre-reset.log` /
  archive `obs6-dirty-full.log` 47/614 PASS with synthetic unrelated rows preserved (12-row
  fingerprint before/after).
- `lane4-acl-audit.log`: Worker RPC, internal core and both legacy finalizers have ACL
  `{postgres, service_role}` only; `anon_exec=f`, `auth_exec=f`; `notelikeus_internal` has no anon
  USAGE; account-deletion RPCs (`request_account_deletion*`, `list_pending_account_deletions`,
  `mark_account_auth_user_deleted`, `complete_account_deletion`) are service_role-only; public
  EXECUTE on trust-boundary functions = none (only postgres/service_role). (One audit-script SQL
  quoting error for lock-order text; lock order independently exercised by DB-01/DB-02 races.)
- `lane4-acl-role-probe.log`: 0 failures (authenticated cannot execute Worker RPC directly; temporary
  grant + current_user gate refuses; core refuses cross-owner; service_role accepted).
- `lane4-db01-db02-race.log` + controls: forward/delete and reverse/finalize races all pass; negative
  control reproduced the original live-attachment-on-tombstone bug; note-lock/finalize-locks
  controls caught (4 and 8 expected failures) and restored; stored bytes at 200 MB boundary; finalize
  metadata `10|image/png`, live rows 0.
- `lane4-race-note-write.log`, `lane4-race-wipe-lock.log`: conflict wait/version, wipe lock ordering.
- `lane4-http-matrix.log`: **67/67**; `lane4-key-failclosed.log`: **10/10** 503 fail-closed;
  `lane4-lifecycle-e2e.log`: **16/16**; `lane4-db02-abuse.log`: **0 failures** (direct 7/6-arg and
  worker RPC as authenticated/anon refused; Worker PUT stores real bytes/MIME); `lane4-db04-boundary-probe`
  rerun.
- `lane4-account-deletion-e2e*.log`: 35/36 product/DB checks passed on attempt 1; the one failure
  (`seed: uploaded object visible in R2`) and retries that stopped in the harness's separate
  `wrangler r2 object put --local` call (`Network connection lost`) are R2-CLI/host-load failures,
  not Worker HTTP/DB assertions (Worker log shows normal 200/401/delete traffic). Recorded honestly;
  QA to re-run unloaded.
- No Phase 4 edits to `supabase/migrations` or `workers/attachments/src`; guard allowlist unchanged.
  Lane 5/6 (old Worker on migrated DB refusal + reversed-DB fallback/rollback): first `lane5_6.sh`
  run had a harness `run_env EXPECT=...` bug (exit 127, smokes not executed); reversal apply/verify
  itself ran (`worker_rpc_count=0`, `core_count=0`, legacy ACLs auth=t/svc=f, reopened trust stored
  `size_bytes=1` for 6/7-arg, migration history 47). `backend-p4` fixed the harness (`env "$@"`) and
  re-ran (`lane5_6b.out`, copied to `evidence/backend/logs/`):
  - **Lane 5 rerun (old Worker on migrated DB 47):** PUT → **HTTP 403 Forbidden**, DB row count=0,
    R2 object present=true (orphaned bytes, as documented), 3/3 refusal checks; DB live/all rows 0;
    cleanup account 200. Fail-closed confirmed on a real migrated DB.
  - **Lane 6 rerun (reversal → new Worker fallback → old Worker rollback):** reversal applied and
    verified (`worker_rpc_count=0`, `core_count=0`; legacy ACLs `auth=t`, `svc=f`, `anon=f`);
    reopened-trust demo stored caller-supplied `size_bytes=1` for both 6-arg and 7-arg (expected
    pre-DB-02 trust hole only while reversed); **new Worker on reversed DB 11/11** with fallback
    warning count **1**; **old Worker on reversed DB 11/11** (rollback completes).
  - **Recovery:** clean reset back to migrated state: migrations=47, `queue=0`, `users=0`,
    `trusted_rpc=1`, `core=1`, `legacy7_auth=false`, `legacy7_svc=true`, `legacy7_anon=false`,
    `legacy6_auth=false`, `worker_rpc_svc=true`, `worker_rpc_auth=false`; final pgTAP **47/614 PASS**.
  - **Account-deletion E2E:** attempts under host load were R2-CLI/host-flaky (attempt 1: 35/36 with
    all HTTP/DB product checks passing, only `seed: uploaded object visible in R2` failed; attempts
    2/3 aborted in the harness's `wrangler r2 object put --local` with `Network connection lost`).
    Backend-p4 records this honestly and does not claim 36/36 on p4bt; QA to re-run unloaded.

---

## 6. What I could not verify / limits of this review

- **Committed final SHA and post-commit re-review:** final code SHA `632f12ed` (7 commits:
  `cd94c160`, `870ed898`, `81871b40`, `3dca6918`, `a44e1ece`, `d34fda76`, `632f12ed`) was reviewed
  and verified; §11 records the final SHA/tree, `git diff --check`, authorship/attribution, scope
  boundaries and re-run results. The intermediate `d34fda76` was compile-RED for Android unit tests;
  `632f12ed` (test-only `IOException` fixture) closed P4-SEC-005 with a green 140-test focused run.
- **Hosted CI/attestation/approval/tag-protection:** no hosted access by charter; workflows were
  verified statically + local invariant/actionlint runs only. Attestation prerequisites, environment
  approval, tag rulesets and real release runs remain unverified.
- **Wrangler clean-install & version resolution:** root lock integrity and invariant tests verified,
  and `npx --no-install` ancestor-resolution verified by this reviewer with a synthetic fixture
  (`/tmp/npx-resolve-test`); `ci-p4` additionally ran a clean temp `npm ci` and confirmed
  `wrangler 4.173.1` from root/`workers/attachments`/`web/`, Worker 210 tests, dry-run and dev smoke
  (`evidence/ci/`). I did not rerun the temp `npm ci` myself.
- **Android runtime:** signed-in consent/Import/Keep/Not now, A↔B, F1–F5, F8 owner-bound upgrade/stale
  alarm, AND-S1/S2, process death, debug overlay APK runtime — owned by Agent 1/Agent 7; not run by
  this reviewer (read-only, no emulator mutations). JVM focused tests for G-P3-02/G-P3-05 reviewed in
  source; execution evidence is agent/QA-owned (recorded §11).
- **Fresh merged Android manifests:** verified independently at 19:17 CET (fresh debug + release +
  full manifests; cached benchmark) — see §5 and `android-manifest-release-isolation.txt`. The
  Dec-15 stale intermediates (including the old uncommitted cleartext release manifest) were
  superseded and are not used as evidence.
- **Android JVM/detekt/APK:** focused JVM evidence after `632f12ed` is green (16 classes/140 tests;
  `androidApp` 3/3 + 4/4) and XML/manifest evidence is in `evidence/android/`. A full APK build
  against the final SHA and the full `:composeApp:testDebugUnitTest` suite remain Agent 1/7 scope; I
  reviewed the focused XML/log evidence rather than rerunning Gradle. `detekt` is red on two
  pre-existing findings (§5).
- **Backend DB/ACL/OBS-6/old-Worker-refusal/reversal:** I inspected evidence logs; I did not connect
  to any DB/stack. Lane 5/6 refusal/reversal smokes were re-run successfully after the harness bug
  and copied to `evidence/backend/logs/` (see §5). Account-deletion E2E did not reach a clean 36/36
  on the loaded host (R2-CLI flakiness); QA to re-run.
- **Rust/Windows:** no Windows host; DPAPI/SChannel/signing/installer/Windows runtime not verified.
  Rust release wiring verified statically; local focused tests run by agents/QA, not rerun here.
- **Web full suite/browsers/perf:** Playwright matrix, WebKit/Edge attempts, OBS-1/OBS-2 re-runs and
  perf are Agent 3/7/8 scope; I read `evidence/web` logs/JS for gate runtime and did not rerun the
  full matrix. Real Safari/iOS/Edge/screen-reader remain unavailable-unless-QA-runs limits.
- **Session history/archive:** Phase 2 historical local stack keys (CI-P3-10) remain in immutable
  Phase 2 logs; Phase 4 archive exclusion/sanitization is lead/owner scope; my scan of Phase 4
  materials was clean at the time of writing.

---

## 7. Residual risks, accepted caveats and owner decisions (not new code findings)

1. **Release governance (owner decisions, carried):** Android tag-push publish and Rust release still
   have no GitHub `production` environment approval gate; tag protection/rulesets unverified; Android
   release has no per-release SBOM (dependency-submission is repo-level); Rust SBOM/checksum are now
   attested/attached. These remain **release conditions** until the owner decides (OC-1/OC-2/OC-6).
2. **Release tag race / TOCTOU:** gates and release each check out the requested tag; `release` proves
   `HEAD == tag`, but does not pin the same tag commit SHA tested by `test`/`audit` if a tag is moved
   between jobs. Requires tag write access (trusted maintainer; tag protection would mitigate).
   Low/defense-in-depth; not blocking.
3. **Pre-pin release tags:** a tag cut before `rust-toolchain.toml` existed falls back to the runner's
   active toolchain in the release job (documented in the workflow); future tags carry the pin. Do
   not release pre-pin tags without an explicit toolchain pin.
4. **DB-02 Worker-first window:** between deploying the new Worker and applying
   `20261220010000`/`20261220020000`, the new Worker falls back to the legacy user-token finalizer on
   the old DB, where caller-supplied size/MIME remains possible (the pre-existing trust hole). The
   exact allowlist guard and runbook stop conditions bound the window; owner must apply migrations
   promptly after Worker deploy. No code regression.
5. **G-P3-04 legacy unbound reminders fail closed:** unchanged; pre-upgrade unbound alarms/notifications/
   widget intents are rejected once owner binding is active (documented one-time upgrade caveat).
   Must stay in Android release notes/owner acceptance.
6. **P4-SEC-001 / P4-SEC-002:** Low residuals described above.
7. **Debug cleartext config:** debug-only; exact hosts incl. hardcoded audit laptop LAN `192.168.2.174`.
   Harmless for release; consider limiting to emulator/loopback or parameterizing for future QA
   hygiene.
8. **Wrangler root devDependency surface:** +136 packages (3 with install scripts) in every root
   `npm ci`; exact pin + integrity + no PR-reachable secrets mitigate; standard npm supply-chain
   exposure. Rust toolchain bump is now a reviewed change (good).
9. **Web cross-tab gate notice:** hook does not subscribe to `storage`; a pending marker created/
   cleared in another tab while this tab sits on the gate is reflected on Reload/Retry or user change,
   not live. Low UX, no security effect.
10. **Phase 2 historical local stack key (CI-P3-10):** unchanged immutable historical evidence; Phase 4
    scan clean; owner may sanitize history separately; Phase 4 archive must not copy Phase 2 raw logs.
11. **Non-security release gates:** Android signed-in runtime (QA3-04), per-platform QA, Windows BLOCKED,
    backend deploy pending, browser limits, owner decisions. P4-SEC-005 test-only fix is closed in
    `632f12ed`; `:composeApp:detekt` remains red on 2 pre-existing findings (needs fix/suppression or
    owner acceptance); full post-`632f12ed` APK/QA runtime pending.

---

## 8. Release-block verdict (security/data-integrity scope)

**Code-diff security verdict: PASS (product/security code) — no P0/P1/P2 security or data-integrity
defect found in the Phase 4 code diff at final SHA `632f12ed`; Phase 4 fixes are sound and address the targeted
G-P3-02, G-P3-05 (F12), QA3-02, G-P3-03/QA3-03, CI-P3-03 and CI-P3-04 gaps without weakening F1–F12
or Phase 3 guards.** Fresh merged manifests confirm debug-only cleartext isolation; the Rust D-12
change is layout-only with a passing red→green headless regression; backend old-DB/Worker-first lanes
are executed end-to-end with honest account-deletion E2E flakiness recorded.

**Test/release-gate status (not a product security defect):** P4-SEC-005 is **CLOSED**: the
`d34fda76` test-only fix did not compile (`FileNotFoundException` has no cause constructor), but
`632f12ed` switched the fixture to `IOException("middle", RuntimeException("inner"))` and the
focused JVM rerun is green — **16 classes / 140 tests, 0 failures/errors** (incl.
`CloudSyncControllerFailureLogTest` 8/8, `GuestAdoptionCoordinatorTest` 30/30), plus `androidApp`
`DebugCleartextOverlayTest` 3/3 and `MainActivityNoteIntentDeferralTest` 4/4. `:composeApp:detekt`
is red on **2 pre-existing findings** (both present at baseline `6ea1073e`: `ReminderDeliveryGate.kt:26`
LongParameterList, `GuestAdoptionCoordinator.kt:469` LongMethod), which need fix/suppression or owner
acceptance; they are not introduced by Phase 4 and not security defects.

**Release readiness: HOLD.** Not because of a security code defect, but because:
- Android signed-in runtime remains unqualified (QA3-04), Windows is BLOCKED, backend deploy is
  owner-gated, and independent QA/perf results are pending;
- the detekt disposition (2 pre-existing findings), full post-`632f12ed` APK/QA rerun and Android
  signed-in runtime are pending;
- release governance owner decisions remain open (production approval gate, tag protection, Android
  release SBOM, DB-02 rollout preconditions, G-P3-04 upgrade acknowledgement);
- two Low pre-existing residuals (P4-SEC-001 web stale notification owner binding; P4-SEC-002 non-F12
  logcat Throwables) should be accepted explicitly or scheduled as follow-ups.

No release is authorized by this review.

---

## 9. Reviewer commands / evidence trail

| Check | Command / source | Result |
|---|---|---|
| Baseline invariant tests | `node --test scripts/ops/ci-workflow-invariants.test.mjs` (`6ea1073e`) | 24/24 pass |
| Migration guard tests | `bash scripts/ops/require-migrations-applied.test.sh` | all 19 cases ok |
| Worker deploy config tests | `node --test scripts/ops/attachments-worker-deploy.test.mjs` | 8/8 pass |
| Updated invariant tests | `node --test scripts/ops/ci-workflow-invariants.test.mjs` (Phase 4 working tree) | 28/28 pass |
| Toolchain resolution | `rustup show active-toolchain` / `rustc --version` | `1.100.0` active via repo `rust-toolchain.toml`; `rustup toolchain install` no-arg installs active toolchain |
| npx ancestor resolution | synthetic `/tmp/npx-resolve-test` | `npx --no-install` from subdir resolves root `node_modules/.bin`; `npm run` includes ancestor bin |
| Lockfile delta | node diff of HEAD vs working `package-lock.json` | 136 added packages, 0 removed, 1 changed (root); wrangler 4.173.1 integrity present; all added entries integrity-pinned |
| App-live filter | `grep -rn "fn .*between_installs"` in `notelikeus-app/src` | exactly 2 test fns; `signed_in_` matches 3 (evidence `app-live-sync-and-images-green.log:12-17`) |
| Secret scan (Phase 4 files) | regex scan of `docs/audits/2026-12-20-phase4/**` + changed/untracked files | 0 hits at 18:58/19:00/19:03; re-scan in §11 |
| Independent web focused tests | `npx vitest run` on `App.deletedAccountGate.test.tsx`, `AuthScreen.deletedAccountCleanup.test.tsx`, `usePendingDeletedAccountCleanup.test.tsx`, `notesSyncService.deletedAccount.test.ts` at `cd94c160` | **4 files / 26 tests pass** (`web-focused-tests.txt`) |
| Post-commit verification | `evidence/security/post-commit-verification-81871b40.txt`, `post-commit-guards-81871b40.txt` | `git diff --check` 0; 4 commits author/committer shareef01, no AI trailers; boundaries clean; invariants 28/28; migration guard ok; worker deploy 8/8 |
| Source review | `git diff 6ea1073e..HEAD` / reviewed working tree files listed in §10 | reviewed |
| Evidence review | `evidence/backend/**`, `evidence/ci/**`, `evidence/web/f11/gate-notice-chromium.json`, `evidence/web/obs1/*` | reviewed |

## 10. Reviewed file set (committed in `cd94c160`, `870ed898`, `81871b40`, `3dca6918`, `a44e1ece`, `d34fda76`, `632f12ed`; final SHA in §11)

`androidApp/src/debug/AndroidManifest.xml` (new), `androidApp/src/debug/res/xml/network_security_config.xml`
(new), `androidApp/src/test/kotlin/com/aus/notelikeus/DebugCleartextOverlayTest.kt` (new),
`composeApp/src/commonMain/.../GuestAdoptionCoordinator.kt`,
`composeApp/src/commonMain/.../CloudSyncController.kt`,
`composeApp/src/androidUnitTest/.../GuestAdoptionCoordinatorTest.kt`,
`composeApp/src/androidUnitTest/.../GuestAdoptionTestSupport.kt`,
`composeApp/src/androidUnitTest/.../CloudSyncControllerFailureLogTest.kt` (new),
`web/src/App.tsx`, `web/src/screens/AuthScreen.tsx`,
`web/src/hooks/usePendingDeletedAccountCleanup.ts`, `web/src/lib/notes/notesSyncService.ts`,
web tests (`usePendingDeletedAccountCleanup.test.tsx`, `notesSyncService.deletedAccount.test.ts`,
`App.deletedAccountGate.test.tsx` new, `AuthScreen.deletedAccountCleanup.test.tsx` new),
`.github/workflows/{android,attachments-worker,cloudflare-pages,desktop-rust,account-deletion-e2e}.yml`,
`rust-toolchain.toml` (new), `package.json`, `package-lock.json`, `web/package.json`,
`scripts/ops/{ci-workflow-invariants.test.mjs,setup-staging.sh,account-deletion-e2e.mjs,deploy-staging-pages.mjs}`,
`desktop-rust/crates/nlk-native/tests/fab_geometry.rs` (new; D-12 agent), Phase 4 evidence/logs as
written (temporary web validation configs were removed from the product tree; copies are under
`evidence/web/scripts/`).

---

## 11. Final commit re-review

**Reviewed final code SHA:** `632f12ed34ab5e8f3a88ac1d212d2689b47d8f82` (tree
`a9fc9ea1ae2b6be415c6073ec09f507fef80883e`), parent `d34fda76`, 2026-12-20 19:21 CET.
`632f12ed` changes only `CloudSyncControllerFailureLogTest.kt` (+3/−2, import + `IOException` fixture
+ expected chain) relative to `d34fda76`; product source is unchanged since `d34fda76` (and the last
product-source commit is `a44e1ece`). Working tree at verification: clean except untracked
`docs/audits/2026-12-20-phase4/` and `.audit/`.

### 11.1 Commits, tree and attribution

| Commit | Tree | Author / committer | Summary |
|---|---|---|---|
| `cd94c160` | `33cd28bf…` | shareef01 / shareef01 | web: show deleted-account cleanup status and Retry on the sign-in gate |
| `870ed898` | `38e07d2a…` | shareef01 / shareef01 | android: close departing-alarm sweep, sanitize F12 logs and scope debug cleartext config |
| `81871b40` | `a0a5f188…` | shareef01 / shareef01 | ci: pin Wrangler and Rust toolchain and close release gates |
| `3dca6918` | `b4506c10…` | shareef01 / shareef01 | android: dedupe sanitized diagnostics by throwable identity |
| `a44e1ece` | `1e2d8250…` | shareef01 / shareef01 | desktop: keep the New note FAB clear of card details at narrow widths |
| `d34fda76` | `7323557c…` | shareef01 / shareef01 | test(android): build the diagnostic cause chain with constructors |
| `632f12ed` | `a9fc9ea1…` | shareef01 / shareef01 | test(android): use an IOException cause in the diagnostic chain fixture |

`git log 6ea1073e..HEAD`: **7 commits, 31 files changed, +4227/−210**. No `Co-Authored-By`,
Codex/Claude/DeepSeek or "generated" trailers in any commit; author and committer are `shareef01
<shareef.q13@gmail.com>` for all seven. `d34fda76` and `632f12ed` are test-only commits for
P4-SEC-005; `632f12ed` is the final code SHA.

### 11.2 Scope boundaries and hygiene

- `git diff --check 6ea1073e..HEAD`: **exit 0** (clean).
- Phase 1–3 audit docs (`docs/audits/2026-12-20*`, `2026-12-20-phase2`, `2026-12-20-phase3`): **0
  files touched**. Non-audit `docs/`: **0 files touched**.
- `supabase/migrations`, `workers/attachments/src`: **0 files touched**; guard allowlist unchanged.
- `androidApp/src/main`, `androidApp/build.gradle.kts`, `composeApp/build.gradle.kts`: **0 files
  touched**; debug overlay only in `androidApp/src/debug/`; unchanged main/HTTPS-only release policy.
- `.audit/` and `docs/audits/2026-12-20-phase4/` untracked as expected (docs/evidence commit pending
  lead). Temporary `web/scripts` validation configs were removed from the product tree (copies under
  `evidence/web/scripts/`).
- Secret scan (final, 315 files: all Phase 4 docs/evidence + all 31 changed files): **0 secrets**;
  only JWT hits are the already-tracked public local demo anon key (`iss=supabase-demo`, `role=anon`)
  in `evidence/android/BuildConfig-debug.java` and `evidence/perf/scripts/build-candidate.sh` —
  not secrets (`secret-scan-final-632f12ed.txt`). No `sb_secret_`, private keys, cloud tokens,
  service-role keys, or non-demo JWTs.

### 11.3 Verification re-runs / evidence checked (final pass)

| Check | Result |
|---|---|
| Commits/attribution | 7/7 author+committer shareef01, no AI/trailer text (`post-commit-verification-632f12ed.txt`) |
| Scope boundaries | Phase 1–3 docs 0, migrations/Worker src 0, non-audit docs 0, androidApp/src/main+build.gradle 0 |
| CI invariants | `node --test scripts/ops/ci-workflow-invariants.test.mjs` → **28/28 pass** |
| Migration guard | `bash scripts/ops/require-migrations-applied.test.sh` → 19 `ok` cases incl. non-Worker-first refusal |
| Worker deploy config | `node --test scripts/ops/attachments-worker-deploy.test.mjs` → **8/8 pass** |
| Secret scan | 315 files → 0 secrets (2 benign demo-anon hits only) |
| Web focused tests | independent `npx vitest run` on `cd94c160`: 4 files / **26 tests pass** (`web-focused-tests.txt`); web agent: 228 files/1779 unit, typecheck/lint/build green |
| Web runtime | `gate-notice-chromium.json` and `gate-notice-webkit.json` **17/17 each**; OBS-1 28/28 (attempt 2); OBS-2 accessibility 4 projects 38/6/0, WebKit/mobile-safari 18/4/0, user-space Edge 18/4/0 |
| Android merged manifests | fresh debug (sha256 `737457e7…`) has `networkSecurityConfig`; fresh release (`46ed822c…`) and cached benchmark have neither `networkSecurityConfig` nor `usesCleartextTraffic`; copies in `evidence/android/` hash-match; `src/main`/Gradle unchanged (`android-manifest-release-isolation.txt`) |
| Android focused JVM (green after fix) | `focused-tests-2.log` (19:20–19:21): **BUILD SUCCESSFUL 37s, FOCUSED_EXIT=0**; **16 classes / 140 tests, 0 failures/errors** incl. `FailureLogTest` **8/8**, Coordinator 30/30, FailureText 8/8, F8 5/5, ReminderDeliveryGate 6/6, NavigationIntents 29/29, CloudSyncController*/AndroidSyncManager*; XMLs in `evidence/android/test-xml/`; `androidApp`: `DebugCleartextOverlayTest` **3/3**, `MainActivityNoteIntentDeferralTest` **4/4** |
| Android pre-fix failure preserved | `evidence/android/iter1-compose-tests-FAILED-test-construction.log`; `gates-main-2.log` compile failure at `d34fda76`; P4-SEC-005 history recorded |
| Android detekt | **RED** on 2 findings, both present at baseline `6ea1073e` (not introduced by Phase 4): `ReminderDeliveryGate.kt:26` LongParameterList (6 params/threshold 6); `GuestAdoptionCoordinator.kt:469` LongMethod (60/max 60) — needs fix/suppression or owner acceptance |
| Rust D-12 | `a44e1ece` only `app.slint` (+20/−5) + `tests/fab_geometry.rs`; pre-fix red exit 101 (60 px overlap reproduced); post-fix **1 passed** (35.62s), every gap +4.0 px at 640/1024/1280/1920, grid/list/compact, scroll 0–18; Windows still BLOCKED |
| CI evidence | `evidence/ci/CI_P4_RESULT.md`: clean temp `npm ci`; wrangler **4.173.1** from root/workers/web; Worker 210 tests; dry-run; dev smoke; R2 round trip; `actionlint -shellcheck=` exit 0 (2 pre-existing shellcheck info notes); app-live guard pass/skip/3-test correct; toolchain 1.100.0 active |
| Backend lanes | old DB 45; old Worker+old DB 11/11; new Worker+old DB 11/11 fallback=1; real `migration up`; new Worker migrated 11/11; **old Worker on migrated DB 403/no row/R2 orphan 3/3**; reversed DB new Worker **11/11 fallback=1**, old Worker **11/11**; recovery migrations=47/queue=0/users=0/trusted RPC svc-only; final pgTAP **47/614 PASS**; clean+dirty pgTAP 47/614; OBS-6 preserved; race+controls; ACL/role 0 failures; HTTP 67/67; fail-closed 10/10; lifecycle 16/16; DB-02 abuse 0 failures; guard rehearsal 0 failures; account-deletion E2E 35/36 + R2-CLI flakiness documented (all 3 attempt logs preserved; QA rerun). `BACKEND_P4_RESULT.md` records the lane5_6 harness `run_env` bug + first attempt; p4bt stack torn down 19:23 CET, no notelikeus/p4 containers running (reviewer read-only `docker ps`), post-copy secret rescan clean |
| Boundaries of independence | I did not rerun Gradle/Rust/Playwright/DB lanes myself (agent/QA evidence inspected); no DB/hosted/emulator mutations by this reviewer |

### 11.4 Final finding status

| ID | Severity | Status at `632f12ed` | Release-blocking? |
|---|---|---|---|
| P4-SEC-001 | Low, pre-existing | **OPEN residual** — web reminder notification/`?note=` lacks owner binding; stale posted notification can open current owner's same-id note (no A data disclosed) | No (accept/follow-up) |
| P4-SEC-002 | Low, pre-existing | **OPEN residual** — raw Throwable still attached at non-F12 diagnostic logcat sites; F12 paths clean | No (accept/follow-up) |
| P4-SEC-003 | Low, CI/release-integrity | **FIXED in `81871b40`** — app-live filter `between_installs`, 2 passed, no-skip + both names; invariants 28/28; guard simulation; hosted `native-live` run unverified | No after fix |
| P4-SEC-004 | Info, CI test portability | **FIXED in `81871b40`** — CRLF normalized; invariants 28/28 locally | No |
| P4-SEC-005 | Low, test-gate/release-integrity | **FIXED in `632f12ed`** — `d34fda76` compile-RED; `IOException` fixture compiles; focused 140/140 green; product code unaffected | No after fix (closed) |
| Detekt (non-security gate) | — | **OPEN caveat** — 2 findings pre-existing at baseline `6ea1073e`; not introduced by Phase 4 | No security block; owner/agent disposition required |
| P4-SEC-001-withdrawn | — | Guest-reminder owner binding at sign-out: **false positive** (persistState sets liveOwner); test coverage/hardening improved | — |

### 11.5 Final release-block verdict (security/data-integrity scope)

**Product security/data-integrity: PASS** — no P0/P1/P2 security/data-integrity defect in the Phase 4
code diff at final SHA `632f12ed` (`cd94c160`, `870ed898`, `81871b40`, `3dca6918`, `a44e1ece`,
`d34fda76`, `632f12ed`). Phase 3 guards (F1–F12) re-challenged and intact; targeted G-P3-02, G-P3-05
(F12), QA3-02, G-P3-03/QA3-03, CI-P3-03, CI-P3-04 closed or materially improved; backend
old-DB/Worker-first gap now executed end-to-end with honest account-deletion E2E flakiness recorded;
fresh merged manifests confirm debug-only cleartext isolation; Rust D-12 layout-only with red→green
headless regression; secret scan clean; release-artefact attestation/checksum coverage improved;
authorship/attribution and scope boundaries clean.

**Release readiness: HOLD** (non-security gates): Android signed-in runtime (QA3-04), full
post-`632f12ed` APK/QA/perf runs, Windows BLOCKED, backend deploy owner-gated, detekt disposition,
release-governance owner decisions (production approval environment, tag protection, Android release
SBOM, DB-02 rollout preconditions, G-P3-04 upgrade acknowledgement), and explicit acceptance or
follow-up for P4-SEC-001/P4-SEC-002 Low residuals. No release is authorized by this review.


---

## 12. Post-review addendum — P4-QA-001 / final code SHA `530ef2a5`

**Commit:** `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (parent `632f12ed`; author/committer
`shareef01 <shareef.q13@gmail.com>`; no AI/trailer text; `git diff --check` clean). **Files (2):**
`composeApp/src/commonMain/kotlin/com/aus/notelikeus/di/Koin.kt` (+7/−1) and
`composeApp/src/androidUnitTest/kotlin/com/aus/notelikeus/di/MainViewModelWiringTest.kt` (+34/−1).
No other product/doc/migration/Worker file changed vs `632f12ed`; Phase 1–3 docs, migrations,
Worker source, `androidApp/src/main` and Gradle files remain untouched across `6ea1073e..530ef2a5`.
Secret scan of the diff: no credentials/JWT/keys.

### 12.1 What the change is

- **Bug (P4-QA-001, found by Android runtime at `632f12ed` content):** `sharedModule` built
  `MainViewModel` with `guestAdoption = getOrNull()` where the constructor parameter type is
  `GuestAdoptionManager?`. Koin indexes a definition by its declared type; Android's `PlatformModule`
  registers `single<GuestAdoptionController>` (a sub-interface, `GuestAdoption.kt:107`), so the
  untyped/supertype lookup returned **null**. `MainViewModel`/`CloudSyncController` therefore
  received no manager: `CloudSyncController.observe()` never subscribed to `offer`, the adoption
  dialog never appeared, guest notes were parked and account sync stayed silently blocked
  (runtime evidence: `evidence/android/RUNTIME_RESULT.md` — prompt not shown on two account
  creations; guest notes hidden, DB/Worker/R2 0; logs show owner=account, no decision recorded).
- **Fix:** `guestAdoption = getOrNull<GuestAdoptionController>()` (`Koin.kt:58`), so the existing
  Android singleton coordinator is handed to `MainViewModel` as its `GuestAdoptionManager` (the
  controller extends the manager interface; only manager methods are exposed through
  `MainViewModel`/`CloudSyncController`). Regression test
  `MainViewModelWiringTest "the module hands MainViewModel the platform guest adoption controller"`
  registers `single<GuestAdoptionController>` and asserts `viewModel.state.value.guestAdoptionOffer`
  equals the offer.

### 12.2 Security / privacy / data-integrity review of enabling the prompt

| Question | Review result |
|---|---|
| Does the fix change ownership/tenant logic or bypass fail-closed gates? | **No.** Only the `MainViewModel` lookup type changed. `GuestAdoptionBlocking.requireInstall()` (`NotelikeusApp.kt:127`) and the coordinator's `GuestAdoptionBlocking.install` (`GuestAdoptionCoordinator.kt:140`) are unchanged; the coordinator singleton registered as `single<GuestAdoptionController>` is the same instance already used by `accountSyncGate`, `SyncWorker`/`ReconciliationSyncWorker`, diagnostics and `NotelikeusApp` startup recovery. Owner binding, fail-closed transitions, `pendingAlarmCleanups` and reminder/navigation gates are untouched. |
| Does sign-in now upload guest notes automatically? | **No.** The coordinator still parks guest rows on sign-in and publishes `offer`; `syncAllowed` stays false while `_offer != null`. Upload only happens after the user explicitly presses **Import guest notes**, which runs `GuestAdoptionCoordinator.importGuestNotes()` with owner/fingerprint/commit-gate checks (`GuestAdoptionCoordinator.kt:201+`). No auto-import or auto-decision path exists. |
| What do **Not now / Back / Escape / outside-tap** do? | `GuestAdoptionDialog` puts **Not now** first in focus order and routes Back/Escape/outside-tap and `onDismissRequest` to it; `MainViewModel.dismissGuestAdoptionOffer()` → `CloudSyncController` calls the coordinator's `dismissGuestAdoptionOffer()` (records an in-memory per-process dismissal and clears `_offer`; **no decision stored, no import**) and then `resumeSyncAfterGuestDecision()` → `syncManager.downloadNotes()`, which is download-only. Parked guest rows are never uploaded. |
| What does **Keep separate** do? | Records the account+fingerprint decision (`store.recordDecision`), leaves guest rows parked and never uploaded, clears the offer, then downloads account notes. Failure to save the decision surfaces localized `DECISION_NOT_SAVED`, and the offer remains; no upload. |
| What does **Import** do? | Explicit only; re-checks current account/owner/fingerprint (`requireOwner`, snapshot fingerprint, `sessionUidProvider`, `liveOwner`, `LocalCommitGate`), copies prepared guest attachments into the account namespace atomically, then resumes sync. Same verified Phase 2/F1–F5 design; no new path introduced by the DI fix. |
| Does the fix expose lifecycle methods or widen the API? | **No.** `MainViewModel`/`CloudSyncController` types the dependency as `GuestAdoptionManager?`; the cast happens only inside Koin lookup of the concrete registration. UI gets only `offer`, `importGuestNotes`, `keepGuestNotesSeparate`, `dismissGuestAdoptionOffer`. |
| Desktop/other platforms? | No `GuestAdoptionController`/`GuestAdoptionManager` binding exists in desktop/other platform modules, so `getOrNull<GuestAdoptionController>()` still returns null there exactly as before (the parameter is nullable and documented "null where the platform has no explicit adoption"). No desktop regression. |
| Dialog exposure | `App.kt:304-312` shows `GuestAdoptionDialog` only when `state.guestAdoptionOffer != null` and the app is unlocked; offer is populated only by the coordinator when parked guest rows for the current account are undecided. |
| Any new secret/log/UI leak? | No new logging, strings, URLs or secrets. Test uses a mock controller and existing synthetic offer values only. |

**Conclusion:** the P4-QA-001 fix is a **minimal, correct wiring repair** that makes the already-designed
explicit consent flow reachable on Android. It **does not weaken** F1–F5/F8 fail-closed or
owner-binding guarantees; "Not now"/"Keep separate" never upload guest notes; Import remains the
only affirmative consent path with its existing guards. No new security/data-integrity finding.

### 12.3 Verification and open evidence

- **Commit hygiene:** `git diff --check 6ea1073e..530ef2a5` exit 0; 8/8 commits author+committer
  shareef01, no AI/trailer text; only the 2 expected files changed vs `632f12ed`; boundaries clean
  (`phase1-3 docs 0, non-audit docs 0, migrations/worker-src 0, androidApp/src/main+build.gradle 0`);
  working tree product files clean (lead's pending docs edits are outside the code SHA). Evidence:
  `post-530ef2a5-verification.txt`.
- **Regression test:** `MainViewModelWiringTest` adds the wiring assertion; its focused execution was
  still compiling at 20:30 CET (`/mnt/dev-data/archive/notelikeus-p4a/logs/wiring-test.log` — Gradle
  daemon cold start after host reboot) and is not yet represented by XML at this addendum. The test
  logic is sound (mock `GuestAdoptionController` registered under the concrete type; asserts the
  offer reaches `MainViewModel.state`), and QA is rebuilding the clean APK from `530ef2a5` for the
  decisive signed-in runtime pass (consent prompt/Import/Keep/Not now + no-upload DB/Worker/R2 proof).
- **Pre-fix runtime evidence:** `evidence/android/RUNTIME_RESULT.md` (prompt not shown twice; guest
  notes parked/hidden; no upload; F12 localized+sanitized logcat verified on device; LAN cleartext
  from committed debug config verified). Post-fix QA runtime results supersede the prompt-not-shown
  lane when delivered.
- **Residual gate status:** unchanged from §8/§11 — P4-QA-001 is closed at code level pending the
  QA signed-in runtime pass; P4-SEC-001/002 Low residuals remain; detekt 2 pre-existing findings,
  Android signed-in runtime, full post-`530ef2a5` QA/perf, Windows, deploy and owner decisions remain
  non-security release conditions.

### 12.4 Post-530ef2a5 verdict

**Security/data-integrity: PASS** — `530ef2a5` is a sound, minimal fix; enabling the guest-adoption
prompt restores the intended consent flow without weakening owner binding, fail-closed gates,
no-upload-on-Not-now/Keep-separate, or data isolation. **Release readiness remains HOLD** on the
non-security gates above (decisive signed-in Android runtime from `530ef2a5`, QA/perf, Windows,
deploy, detekt disposition, owner decisions, Low residuals).

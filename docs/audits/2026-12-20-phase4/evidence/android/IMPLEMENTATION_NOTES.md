# Phase 4 Android implementation notes (Agent 1 `android-p4`)

Commits (branch `audit/2026-12-20-phase4`):

| Commit | Contents |
|---|---|
| `870ed898ac9ae2c7e9a4a48b2c3e267287a76acc` | debug-only cleartext overlay + tests; G-P3-02 transition-end sweep; G-P3-05 sanitized F12 logging; binding-aware reminder test support |
| `3dca6918` | `failureDiagnostic` dedupes cause chain by Throwable identity (bounded, cycle-safe) |
| `d34fda76` | test-only fixture: cause chain built with constructors — **compile-RED** (FileNotFoundException has no cause constructor); superseded |
| `632f12ed` | test-only fixture fix: `IOException` middle cause (focused rerun green) |

Runtime evidence and scenario results are in `RUNTIME_RESULT.md` (same directory). The signed-in
runtime pass used the shared disposable `notelikeus-p4qa` stack (no `notelikeus-p4a` stack was
started) and the disposable emulator `aus_qa_api37` / `emulator-5554` only; the physical phone
`520c1f33` was never installed on, launched, inspected or modified.

## 1. QA3-02 — debug-only cleartext/QA network configuration

**Problem:** debug APKs built from the committed tree could not sign in to a local HTTP QA stack
(Android 9+ cleartext default). Phase 3 QA needed an uncommitted `usesCleartextTraffic=true` overlay.

**Change (debug source set only):**

- `androidApp/src/debug/AndroidManifest.xml` — sets `android:networkSecurityConfig="@xml/network_security_config"`
  on `<application>`. It does **not** set `usesCleartextTraffic=true`.
- `androidApp/src/debug/res/xml/network_security_config.xml` — `base-config cleartextTrafficPermitted="false"`;
  one `domain-config cleartextTrafficPermitted="true"` with exact hosts `10.0.2.2`, `127.0.0.1`,
  `localhost`, `192.168.2.174` (no subdomain wildcards).
- `androidApp/src/test/kotlin/com/aus/notelikeus/DebugCleartextOverlayTest.kt` (3 tests) — pins the
  debug overlay scope, asserts the base config denies cleartext, the allow-list is exactly those four
  hosts, and `src/main` keeps no `networkSecurityConfig`/`usesCleartextTraffic`/cleartext resource and no
  `src/release` override exists.

`androidApp/src/main/AndroidManifest.xml` and both `build.gradle.kts` files are unchanged from
`6ea1073e` (`git diff 6ea1073e 632f12ed -- androidApp/src/main androidApp/build.gradle.kts composeApp/build.gradle.kts`
is empty), so release policy (platform HTTPS-only default) is unchanged.

**Fresh merged manifests (regenerated 2026-12-20, current tree; stale Dec-15 intermediates discarded):**

| Variant | Path | Generated | SHA-256 | `networkSecurityConfig` | `usesCleartextTraffic` |
|---|---|---|---|---|---|
| debug | `androidApp/build/intermediates/merged_manifest/debug/processDebugMainManifest/AndroidManifest.xml` (+ packaged `merged_manifests/debug/processDebugManifest/…`) | 19:17:09 | `737457e7a78b3d6c0a04cfd8f4d3df003ff9c21efe06d3ccbe74161d11cf10c6` | `@xml/network_security_config` | absent |
| release | `…/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml` (+ packaged `merged_manifests/release/processReleaseManifest/…`) | 19:17:09 | `46ed822ca278d555e782833d01779a10a03aefdeba048285bc8a6afe41e8f002` | absent | absent |
| benchmark | `…/merged_manifest/benchmark/processBenchmarkMainManifest/AndroidManifest.xml` (+ packaged `merged_manifests/benchmark/processBenchmarkManifest/…`) | 19:20:14 (forced rerun) | `72f2c70ca7cec2863f255e04eda73f5703a33ca84d2435db9198a16e02b802a6` | absent | absent |

Copies: `merged-manifest-{debug,release,benchmark}-*.xml` in this directory. On-device aapt2 check of
the debug APK: `android:networkSecurityConfig=@0x7f120003` in `AndroidManifest.xml`, and
`res/xml/network_security_config.xml` is packaged in the APK.

**Note on IP-literal `<domain>` matching:** Android's network-security-config host matching of IP
literals is not guaranteed across API levels, so the runtime pass first probed HTTP connectivity from
the emulator and signed in with the LAN endpoint (`192.168.2.174:62326`, Worker `:8796`); see
`RUNTIME_RESULT.md` for what actually worked and whether the debug-only fallback (`usesCleartextTraffic`
in `src/debug` only) was needed.

## 2. G-P3-02 — departing-owner alarm/notification sweep before transitions return

**Review trace and correction:** the Phase 3 review claimed an in-place A→B switch left A's alarm and
notification armed until the next resolve/startup because `pendingAlarmCleanups(A)` was recorded after
`resolve()`'s sweep point. On inspection, `resolve()` already swept at `GuestAdoptionCoordinator.kt:426`
**after** `resolveOwner()` returned and **before** re-arming/revealing the library, so a healthy cancel
happened in-place before `ensureReadyForSession` returned. The reviewer's repro pointed at the existing
test `"a failed departing alarm cancellation is retained and retried on restart"`, which sets
`reminder.failCancels = true`; that is why `cancelled` was empty and the pending record was retained
(failures are intentionally kept durable for retry). To make that explicit the test now also asserts
`cancelAttempts` contains the id immediately (the sweep was attempted on the switch; only the failure
is deferred).

**Hardening (still closes the finding structurally):** every owner transition now ends through
`finishTransition(state, owner)`, which cancels pending departing-owner alarms/notifications **and**
re-arms the new owner's reminders before the transition returns, even if a future caller reaches the
transition outside `resolve()`:

- `parkGuestFor`, `switchAccount`, `restoreOnSignOut`, `finishParkSignedOut`,
  `finishParkForOtherAccount`, `cancelRestoreWithLiveSession`, `finishRestoreForOtherAccount` (both
  branches), `recoverSwitch` (incomplete branch) and the `finishRestore` paths now call
  `finishTransition`. `resolve()` keeps its central sweep as the recovery/safety net.
- `finishTransition` sets `liveOwner = owner` explicitly before sweeping/reconciling (defense in depth;
  `persistState(next)` already did this before `settled=true` in every call site).

**Privacy/fail-closed invariants preserved:** cancellation is owner-scoped (owner key + note id identity);
a failed cancel stays durable in `pendingAlarmCleanups` for the next sweep/startup; a departing owner
that is live again has its pending record dropped without cancelling; the delivery gate and navigation
owner checks are unchanged. No reminder delivery/catch-up policy changed (AND-R2/R3 untouched).

**Tests (`GuestAdoptionCoordinatorTest`, now 30):**

- New: `in-place A to B switch cancels A alarm and notification immediately and keeps B same-id reminder`
  — B has a sealed note id 5 with an active reminder, A is live with note id 5 + reminder; after
  `ensureReadyForSession("bob")`: A's alarm **and** notification cancelled (`cancelledByOwner`,
  `cancelledNotificationsByOwner`), B's same-id alarm/notification **not** cancelled, B's restored
  reminder re-armed under owner key `"bob"` (binding-aware fake), pending cleanups empty, B's note live.
- New: `switch recovery cancels departing A alarm and notification and keeps B same-id reminder` — crash
  after rows/epoch commit before settled owner marker, restart as B: same assertions.
- Existing `a failed departing alarm cancellation is retained and retried on restart` now asserts
  `cancelAttempts` contains 5 (immediate attempt; failure retained and retried on restart).
- Existing `sign-out binds guest reminders to guest and cancels alice's departing reminders` now asserts
  the restored guest reminder was **armed under `"guest"`** (`scheduledOwnerKeys`), not `"alice"`.
  This pins the invariant behind the reviewer's withdrawn P4-SEC-001 (a false positive: `persistState`
  already set `liveOwner=Guest` before `settled=true`/`finishTransition`; recorded as withdrawn).
- `RecordingReminderManager` (`GuestAdoptionTestSupport.kt`) gained `scheduledOwnerKeys` which records
  `GuestAdoptionBlocking.currentOwnerKey()` at `scheduleReminder` time.

## 3. G-P3-05 — sanitize CloudSyncController failure logging

`CloudSyncController` previously passed the raw `Throwable` to `AppLog.warn`, so `java.util.logging`
attached the exception message and stack trace (paths/tokens possible) to logcat. `AppLog` itself is
unchanged; instead every F12 site now logs a sanitized label and passes **no** Throwable:

- New `internal fun failureDiagnostic(error: Throwable): String` — up to 4 cause-chain exception
  **simple class names** joined with `<-`, cycle-safe (visited Throwable identity). No messages, causes'
  text, paths, tokens, emails or stack frames.
- Sites updated: `signInFailure` (class chain; `GuestAdoptionException` logs `failure` category only),
  `passwordSignInFailure`, `signOutFailure`, `allowUploadAfterCloudWipe`, `guestAdoptionError`.
- UI strings unchanged (`cloud_sign_in_local_failed`, `cloud_sign_in_auth_failed`,
  `cloud_sign_out_failed`/`_delete_failed`/`_cleanup_pending`, `cloud_sync_upload_resume_failed`,
  `guest_adoption_*`); recovery semantics unchanged.
- Tests: new `CloudSyncControllerFailureLogTest` (8) attaches a `java.util.logging.Handler` to
  `CloudSyncController` and asserts for every F12 path (code sign-in, request-code, guest-adoption
  block, debug password sign-in, sign-out ordinary/delete, resume uploads, adoption dialog import/keep)
  that the captured `LogRecord.thrown` is **null**, the message keeps the class/category chain or
  failure enum, and no raw message/path/token/email appears. `failureDiagnostic` itself is unit-tested
  for chain order, bounded depth and cause cycles.

## 4. Gates and counts (reproducible commands)

Run from `/home/shareef01/Development/Projects/Active/Notelikeus` at commit `632f12ed` (Android paths
clean; product code in the APK was `3dca6918`, identical Android sources to `632f12ed`):

```
NOTELIKEUS_SUPABASE_URL=http://192.168.2.174:62326 \
NOTELIKEUS_SUPABASE_ANON_KEY=<local demo anon key> \
NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://192.168.2.174:8796 \
NOTELIKEUS_CAPTCHA_PAGE_URL="" \
./gradlew --offline --console=plain \
  :androidApp:processDebugMainManifest :androidApp:processReleaseMainManifest :androidApp:processBenchmarkMainManifest \
  :composeApp:testDebugUnitTest --tests "com.aus.notelikeus.data.guest.*" \
    --tests "com.aus.notelikeus.data.remote.ReminderOwnershipF8Test" \
    --tests "com.aus.notelikeus.data.remote.ReminderDeliveryGateTest" \
    --tests "com.aus.notelikeus.data.ReminderSchedulerTest" \
    --tests "com.aus.notelikeus.data.ReminderAlarmReconcilerTest" \
    --tests "com.aus.notelikeus.platform.AndroidSyncManager*Test" \
    --tests "com.aus.notelikeus.ui.navigation.NavigationIntentsTest" \
    --tests "com.aus.notelikeus.ui.main.CloudSyncController*Test" \
  :androidApp:testDebugUnitTest \
    --tests "com.aus.notelikeus.MainActivityNoteIntentDeferralTest" \
    --tests "com.aus.notelikeus.DebugCleartextOverlayTest"
```

| Gate | Result |
|---|---|
| `:composeApp:testDebugUnitTest` (focused) | **16 classes / 140 tests / 0 failed / 0 errors / 0 skipped** (37 s; log `focused-tests-2.log`, XMLs `test-xml/`) |
| `:androidApp:testDebugUnitTest` | **2 classes / 7 tests / 0 failed** — MainActivityNoteIntentDeferralTest 4/4, DebugCleartextOverlayTest 3/3 (`test-xml/`) |
| `:composeApp:detekt` | **FAILED — 2 pre-existing baseline findings**, not introduced and not suppressed: `androidMain/.../ReminderDeliveryGate.kt:26` `LongParameterList` (6 params, threshold 6) and `commonMain/.../GuestAdoptionCoordinator.kt:469` `resolveLegacyPending` `LongMethod` (60 vs max 60). Both exist at `6ea1073e`. Log `gates-main-2.log`. |
| `:androidApp:assembleDebug` | **BUILD SUCCESSFUL** (QA debug configuration, LAN endpoints) |
| Fresh merged manifests | debug has `networkSecurityConfig`; release + benchmark have neither attribute (§1) |

**Initial failure preserved:** `iter1-compose-tests-FAILED-test-construction.log` — first run was
46 tests / 1 failed: `CloudSyncControllerFailureLogTest > failureDiagnostic reports class chain only
and stays bounded` failed because the test tried to overwrite an existing cause; product code was fine.
`d34fda76` then fixed it with `FileNotFoundException(msg, cause)` which does not exist (compile-RED,
`gates-main-2.log`); `632f12ed` fixed the fixture with `IOException(msg, cause)` and the focused rerun
is green. Coordinator/F12/F8 tests passed in the first run too (30/30, 8/8, 7/8 respectively).

## 5. APK identity (runtime pass artifact)

| Item | Value |
|---|---|
| Artifact (archive) | `/mnt/dev-data/archive/notelikeus-p4a/apk/qa-p4a-mainrepo-3dca6918-debug.apk` |
| SHA-256 / size | `907445b2f0a282c4468a443d30997bcfb00680228f8cd05d100252b8538d69de` / 39,761,367 bytes |
| Built | 2026-12-20 19:18:48 +0100, `:androidApp:assembleDebug`, main repo at `3dca6918` (Android paths clean) |
| Version | versionCode 25, versionName 2.10.1; debug build |
| BuildConfig (debug) | `NOTELIKEUS_SUPABASE_URL=http://192.168.2.174:62326`, `NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://192.168.2.174:8796`, anon key = standard local demo key, `NOTELIKEUS_CAPTCHA_PAGE_URL=https://notelikeus.pages.dev/captcha.html` |
| aapt2 | manifest `android:networkSecurityConfig=@0x7f120003`; `res/xml/network_security_config.xml` packaged |

**Captcha caveat (documented, accepted by lead):** the main repo has a gitignored `local.properties`
with the production captcha page; `localOrEnv` treats an empty env var as unset and falls back to it, so
this QA debug APK carries the production captcha URL even though `NOTELIKEUS_CAPTCHA_PAGE_URL=""` was
exported. It is **unused** by the debug Test login / email+password path used in this runtime pass; no
production Supabase URL/key is present (verified in dex). QA's independent APK is built from the clean
worktree (no `local.properties`) and has an empty captcha URL. A clean worktree at `632f12ed` exists at
`/mnt/dev-data/archive/notelikeus-p4a/worktree` for reproduction.

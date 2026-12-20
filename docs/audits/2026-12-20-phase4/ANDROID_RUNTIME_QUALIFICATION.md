# Phase 4 Android runtime qualification

**Owner:** Agent 1 (`android-p4`); independent runtime pass by Agent 7 (`qa-p4`).
**Final code SHA:** `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (adds P4-QA-001 fix; parent
`632f12ed`). **Device:** disposable AVD `aus_qa_api37` (API 37, x86_64), serial `emulator-5554`
only; the physical phone `520c1f33` was never attached/used. **Stack:** disposable `notelikeus-p4qa`
(API `192.168.2.174:62326`, Worker `:8796`, local R2); no owner DB (54325)/production access.

**Verdict: NOT QUALIFIED / release HOLD.** Agent 1's post-reboot runtime found a real signed-in
blocker (P4-QA-001): the guest-adoption prompt never appeared, so guest notes were parked/hidden
and sync stayed silently blocked; consent actions, A↔B, F1–F5, F8 and AND-S1/S2 could not be
exercised. The blocker was root-caused to Koin type resolution and fixed in `530ef2a5` with a
regression test. QA's independent clean-APK pass on `530ef2a5` is recorded in
[`QUALIFICATION_REPORT.md`](QUALIFICATION_REPORT.md) and §4 below; any lane not run there remains
**NOT VERIFIED**.

## 1. Fixed code/gates (final `530ef2a5`)

- **QA3-02 debug cleartext:** debug-only `androidApp/src/debug/AndroidManifest.xml` +
  `res/xml/network_security_config.xml` (base deny; cleartext for exact hosts `10.0.2.2`,
  `127.0.0.1`, `localhost`, `192.168.2.174`, no subdomains). Fresh merged manifests: debug
  `737457e7…` has `networkSecurityConfig`; release `46ed822c…` and benchmark `72f2c70c…` have
  neither it nor `usesCleartextTraffic`; `main`/Gradle untouched. On emulator, LAN HTTP
  `192.168.2.174:62326` worked (account creation succeeded); IP-literal `<domain>` matching worked;
  no `usesCleartextTraffic` fallback needed. `DebugCleartextOverlayTest` 3/3.
- **G-P3-02:** all owner transitions end via `finishTransition` (owner-scoped pending-alarm sweep +
  reconcile; explicit `liveOwner = owner`); tests prove A's alarm/notification cancelled immediately
  while B's same-id alarm/notification survives (`GuestAdoptionCoordinatorTest` 30/30).
- **G-P3-05:** `failureDiagnostic` bounded class chain; `AppLog.warn(TAG, msg)` no raw throwable;
  8/8 `CloudSyncControllerFailureLogTest`; on-device logcat:
  `W CloudSyncController: Password sign-in failed (SupabaseTransportException); showing localized
  message` with UI `Couldn't sign in. Check your connection and try again.` (no raw throwable/URL/
  path/token).
- **JVM:** `:composeApp:testDebugUnitTest` focused **16 classes / 140 tests, 0 failed**;
  `:androidApp:testDebugUnitTest` **7/7** (MainActivity 4, overlay 3); Koin wiring regression added
  in `530ef2a5` (`MainViewModelWiringTest` — see §2/§4).
- **detekt:** **FAILED** on 2 pre-existing baseline findings (`ReminderDeliveryGate.kt:26`
  LongParameterList; `GuestAdoptionCoordinator.kt:469` LongMethod) — not introduced, not suppressed.
- **APK (pre-fix, Agent 1):** `qa-p4a-mainrepo-3dca6918-debug.apk`, 39,761,367 B, SHA-256
  `907445b2f0a282c4468a443d30997bcfb00680228f8cd05d100252b8538d69de`; LAN URLs in dex; captcha page
  URL = production pages URL from gitignored `local.properties` fallback (unused; only Test
  login/password used; no prod Supabase URL/key). Debug QA APK is not a signed release artifact.

## 2. P4-QA-001 — adoption prompt missing (P1 functional, fixed in `530ef2a5`)

**Observed (pre-fix `632f12ed` APK, emulator-5554, 20:13–20:27 CET):**
- Fresh guest flow PASS: create guest note (`P4 guest note`, saved on device), note listed; guest
  no-upload receipts: users=0, notes=0, Worker PUT/GET/DELETE=0, R2=0.
- Two successful Test-login **Create** accounts (`p4a-a-2021@example.com` 20:20;
  `p4a-a3-2021@example.com` 20:24): account library empty, guest notes hidden/parked
  (`guest_adoption_state.xml`: owner=account, intent=null, pendingAlarmCleanups=[], no decision),
  **no adoption dialog** in UI dump/screenshots, sync silently blocked (DB notes=0, Worker 0, R2 0).
- Sign-out returned guest notes (observed after list refresh); a password `Sign in` for an existing
  account failed with localized/sanitized transport error (root cause not pursued; Create worked).
- Hence Not now / Keep separate / Import, no-upload-with-prompt, A↔B, F1–F5, F8, AND-S1/S2,
  reminders, process death: **NOT VERIFIED / NOT RUN** in Agent 1's pass.

**Root cause (confirmed by QA source review and lead):** `Koin.kt` built `MainViewModel` with
`guestAdoption = getOrNull()` where the parameter is `GuestAdoptionManager?`; Android's
`PlatformModule` registers only `single<GuestAdoptionController>` (sub-interface) without `bind`.
Koin resolves by exact requested type unless bound, so `getOrNull<GuestAdoptionManager>()` returned
null: `CloudSyncController` never subscribed to `offer`, `MainState.guestAdoptionOffer` stayed null
and `GuestAdoptionDialog` never rendered, while `AndroidSyncManager` resolved the controller
explicitly and parked guest rows/blocked sync. Pre-existing from `efd33351` (Phase 3); desktop/JVM
tests inject the manager directly, so unit tests missed it. No upload/data leak occurred.

**Fix (`530ef2a5`):** `Koin.kt` now resolves `getOrNull<GuestAdoptionController>()` (comment records
why) and `MainViewModelWiringTest` gains `the module hands MainViewModel the platform guest adoption
controller`, asserting a registered controller's offer reaches `MainViewModel.state.guestAdoptionOffer`.
Security reviewed the commit (owner binding/fail-closed/consent unchanged; no upload before Import;
Not now default) and passed it.

**Runtime verification of the fix (QA clean APK `qa-candidate-530ef2a5.apk`, SHA-256 recorded in
`evidence/qa/`; emulator-5554, 20:40–20:45 CET):** on a fresh install, signed OUT created
`QA guest note` and saw it in the guest list; signed in via Test login **Create** with new
`p4a-qa2@example.com` → **prompt appeared**: `Notes from guest mode`, "This device has 1 guest
note…", `Not now` / `Keep separate` / `Import guest notes`. Prompt-open receipts: users=3,
notes=3 (only pre-existing synthetic rows; no guest upload), Worker PUT=1/GET=0/R2=1 (unchanged
from pre-Create baseline), prefs owner=account. **Not now** closed the prompt; account library
empty; no upload. Sign out restored prefs owner=guest; guest list was empty for ~6 s and showed
`QA guest note` again after force-stop/relaunch (P4-QA-002, below). Re-sign-in with existing
`p4a-qa2` re-asked the prompt (`fix-09`); **Import guest notes** copied `QA guest note` +
`guest body before sign in` into the local account library (DB notes 3→4; no Worker PUT; upload
pending sync). Screenshots/dumps/counts: `evidence/qa/android/fix-*.png`, `counts-fixed-*.txt`.
**Not run/verified in QA's pass:** Keep separate, A↔B, F8, F1–F5, AND-S1/S2, process death,
reminders (see `QUALIFICATION_REPORT.md`; no unrun lane is claimed).

## 3. Agent 1 evidence index

`evidence/android/`: `IMPLEMENTATION_NOTES.md`, `RUNTIME_RESULT.md`, screenshots (`screens/p4a-01…
p4a-07-signed-in-empty-no-prompt.png`; p4a-07's actual content is the empty signed-in library, not
a prompt), `counts-01-baseline.txt`, `counts-02-after-second-signin.txt`, `final-host-snapshot.txt`,
`BuildConfig-debug.java`, `apk-hash.txt`, merged manifests (debug/release/benchmark),
`focused-tests-2.log`, `gates-main-2.log`, `iter1-compose-tests-FAILED-test-construction.log`,
`test-xml/`. Raw APK at `/mnt/dev-data/archive/notelikeus-p4a/apk/`.

## 3b. P4-QA-002 — guest list refresh after sign-out (Low/Medium UX residual, open)

After sign-out, `guest_adoption_state.xml` returned to `owner=guest` and guest rows were present
(relaunch showed `QA guest note`), but the list stayed empty for ~6 s (`fix-06`/`fix-07`) and did
not refresh until force-stop/relaunch (`fix-08`). No data loss or cross-owner exposure; guard
state is correct. Not fixed in Phase 4 (no product code changes after `530ef2a5`); follow-up: refresh
the notes list when the restored guest library becomes available. Owner may accept or schedule.

## 4. Remaining release conditions

- QA post-fix runtime: prompt/Not now/Keep separate/Import, no-upload proof, A↔B, F8 key checks and
  clean-build APK evidence (QA report); remaining F1–F5/AND-S1/S2/reminders/process-death lanes
  require a further device pass if not covered.
- Physical/OEM device matrix (not done; emulator only).
- Version bump (not 2.10.1), signing material, `environment: production` approval + tag protection.
- detekt disposition (2 pre-existing findings).
- G-P3-04 release-note caveat acknowledgement (unbound pre-upgrade reminders fail closed).
- Fresh release merged manifest verification after any further Android change.

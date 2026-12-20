# Android runtime qualification — Phase 3

**Candidate:** `ed5d4d96` (Android paths identical through `0ad1445e`; `git diff ed5d4d96..0ad1445e -- androidApp composeApp` empty)
**Runtime QA owner:** `qa-p3` (independent; full result `evidence/qa/ANDROID_RUNTIME_RESULT.md`)
**JVM/static implementation evidence:** `android-p3`
**Host/device:** Linux 7.0.0-48-generic x86_64; disposable AVD `aus_qa_api37` (API 37, x86_64),
`-read-only -no-snapshot -no-boot-anim -no-window -gpu swiftshader_indirect -memory 2560 -cores 4
-no-audio`, serial `emulator-5554`, 1080×2400 @420 dpi. A physical Xiaomi Mi 9T Pro (`520c1f33`) was
present on adb and was never installed on, launched, inspected or modified.
**Isolated stack:** `notelikeus-p3qa` (DB 56325, API 56326, Worker 8788), identity/keys verified
against the QA env and reset clean (0 users/notes/attachments/queue, R2 cleared); synthetic
`@example.com` accounts only. No owner DB or production access.

## Verdict

**PARTIAL — NOT QUALIFIED for release.** The pure committed APK passed guest
create/edit/label/checklist/picture, reminder delivery + notification tap and F12 localized-error
checks, with zero guest uploads. **Signed-in runtime was not verified**: guest-adoption prompt,
Import / Keep separate / Not now, A↔B isolation, F1–F5, F8 owner-bound upgrade/stale-alarm
behaviour, AND-S1/S2 and process-death rows are **NOT VERIFIED** on device. JVM/static evidence is
green but does not substitute for runtime qualification. Release remains blocked on an Android
runtime pass (see `RELEASE_READINESS.md`).

## 1. Artifacts

| Artifact | Source | SHA-256 / notes |
|---|---|---|
| Pure QA APK | committed `ed5d4d96`, QA-configured BuildConfig (`http://10.0.2.2:56326`, Worker `:8788`, captcha empty) | `ffcdcfef51f3406f57f51f72bb47003e270dc45e1649549fee7a78b9da07856f` (38,618,680 bytes; BUILD SUCCESSFUL 5m23s incl. `:androidApp:compileDebugKotlin`) |
| QA debug overlay APK (10.0.2.2) | `ed5d4d96` + uncommitted `androidApp/src/debug/AndroidManifest.xml` (`usesCleartextTraffic=true`); overlay preserved at `evidence/qa/qa-only-debug-manifest.xml` | `82d0c001a705687e46b6f47d287c7642992d2e84bb396f42634baedf0e9d474f` |
| QA debug overlay APK (LAN-IP) | same overlay + BuildConfig `http://192.168.2.174:56326` / `:8788` | `b65828d9ec47da80c1ad0de6cf2ef291a8ee5c977fffc8374d783384762bbc4c` |

The committed debug manifest has no cleartext policy (Android 9+ default), so the pure APK cannot
sign in to a local `http://10.0.2.2` stack. That is local QA tooling, not a release path (release
uses HTTPS): finding **QA3-02**. On the pure APK, sign-in correctly showed the localized F12 message
while logcat held the raw `IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted` — **F12
on-device evidence**. QA then used debug-only cleartext overlays solely to try signed-in flows;
pure-APK evidence is retained separately.

Signed-in was **not** completed: the first overlay attempt coincided with the emulator dying under
host memory pressure (available memory fell to ~0.87 GiB; `earlyoom` killed qemu, not an app
crash); the LAN-IP overlay on a fresh emulator reached boot/install and `Create` was interrupted by
the UI automation leaving the app, after which the QA timebox expired. The earlier overlay
"Signing in…" spinner with no request reaching Kong and no timeout is recorded as
**inconclusive/needs retest**, not as a product defect.

## 2. Verified runtime (pure committed APK, `emulator-5554`)

| # | Check | Result | Evidence |
|---|---|---|---|
| A0–A1 | Fresh install → auth gate; `Continue offline` → empty guest list | **PASS** | `p3-01`, `p3-02` |
| A2 | Guest note create + autosave (`Guest note one`, body, `Saved on this device`) | **PASS** | `p3-03`, `p3-04` |
| A3 | Guest label `work` created and shown | **PASS** | `p3-05`, `p3-06` |
| A4 | Guest checklist item created/checked | **PASS** (adb first-char artefact in text) | `p3-06`, `p3-07` |
| A5 | Reminder permission prompt → Allow → date/time → `Reminder Dec 20, 2026 5:05 PM`; single `RTC_WAKEUP` `ReminderReceiver` alarm (windowed, no exact-alarm permission by design) | **PASS** | `p3-08`–`p3-14`; `dumpsys alarm` |
| A6 | Reminder fires: `Reminder • now / You have a note reminder`, channel `note_reminders`, `contentIntent`; tap keeps/opens the guest note | **PASS (delivery + contentIntent; background-tap partial because editor was already foreground)** | `p3-15b`, `p3-16`, `p3-17`; `dumpsys notification` |
| A7 | Guest picture attached via system picker, rendered in note, `Has image` on card | **PASS** | `p3-19`–`p3-23` |
| A8 | **No remote writes while guest**: DB `users=0, notes=0, attachments=0, queue=0`; Worker 0 PUT/0 GET; local R2 0 blobs | **PASS** | QA session notes/DB/Worker queries |
| A9 | F12 localized network failure on pure APK: UI `Couldn't sign in. Check your connection and try again.`; raw `IOException` only in logcat | **PASS** | `p3-26`/`p3-28`; logcat lines |

## 3. NOT VERIFIED / blocked runtime rows

| Area | Status |
|---|---|
| Adoption prompt + `Not now` / `Keep separate` / `Import guest notes`; no-upload with prompt open; Import copy/upload/clear order and no duplicates | **NOT VERIFIED** — blocked by QA3-02 cleartext on pure APK; overlay/LAN sign-in not completed |
| Per-account/fingerprint re-ask; A↔B switch isolation; parked guest restore on sign-out | **NOT VERIFIED** |
| F1 same-UID restore; F2 stale worker; F3 restored sealed uploads; F4 pre-install fail-closed; F5 backup export gate | **NOT VERIFIED on device** — JVM regression tests pass |
| F8 owner-bound reminder upgrade / stale-alarm ownership / deleted-archived-postponed / force-stop-reboot re-arm / non-replay / duplicates; widget/boot receiver | **NOT VERIFIED on device** — current-owner guest reminder delivery verified; owner-binding and upgrade paths JVM-tested only |
| F12 remaining variants (adoption/storage/sign-out/delete/cleanup) | **PARTIAL** — network-failure localized message verified; others JVM-tested only |
| AND-S1 sign-out cleanup failure; AND-S2 failed-save Retry/Discard; process death during prompt/import/editor | **NOT VERIFIED** — no on-device AND-S1 fault hook; AND-S2 not attempted in timebox; JVM/desktop only |
| TalkBack/focus, share intent, widget, boot receiver, instrumented suites (`connectedDebugAndroidTest`) | **NOT RUN** |

## 4. JVM/static evidence (not a runtime substitute)

- Focused `:composeApp:testDebugUnitTest`: **15 classes / 130 tests / 0 fail/err/skip** (4m36s):
  GuestAdoptionCoordinator 28 (5 new sweep/owner tests), ReminderOwnershipF8 5, ReminderDeliveryGate
  6, ReminderScheduler 7, ReminderAlarmReconciler 3, NavigationIntents 29 (3 new),
  AndroidSyncManager 10, CloudSyncController 42 + FailureText 8; `evidence/android/`.
- QA APK build compiled `:androidApp:compileDebugKotlin` (MainActivity compiles). **Detekt on
  `ed5d4d96` and `MainActivityNoteIntentDeferralTest` were NOT run** — detekt/androidApp Gradle
  runs stalled at configuration/task graph twice under host/emulator load and were killed; the
  SARIF in `composeApp/build/reports/detekt` is the pre-fix tree; no exemptions were added.
- QA3-02 local HTTP dev-tooling gap: recommended follow-up is a debug-only network security config
  or checked-in debug manifest overlay allowing loopback/`10.0.2.2`, or an HTTPS staging stack.

## 5. F8 upgrade caveat and known residual

Unbound reminder alarms/notifications/widget note intents created before this upgrade are rejected
once owner binding is active (fail-closed). A pre-upgrade reminder whose alarm fires before the
first post-upgrade reconcile is suppressed and not replayed (AND-R2/R3 semantics unchanged); old
notifications stay visible until dismissed/swept and their taps are rejected; unrefreshed pre-upgrade
widget taps are rejected until refresh. Future active reminders re-arm at launch/boot.
Known residual **G-P3-02**: an in-place A→B switch records departing alarms after the resolve sweep,
so A's notification/alarm can remain until the next resolve/startup; delivery and navigation gates
reject A-owned items in the meantime (privacy holds; guest→account and sign-out cancel immediately).

## 6. Required re-run before Android release qualification

1. Healthy host with ≥8 GiB free during emulator run; no concurrent Gradle/Rust/Playwright builds.
2. Either a checked-in QA debug cleartext/network-security overlay (or HTTPS disposable stack), so
   Test login/Create and email-code sign-in reach the isolated stack; verify BuildConfig/keys.
3. Run the full consent matrix on a fresh install with synthetic guest notes, pictures, labels,
   checklists and reminders: prompt + delay/background sync/restart; `Not now`/`Keep separate`/
   `Import`; DB/Worker/R2 proof of no upload before consent and correct ownership after Import;
   A↔B; F1/F2/F3; F8 owner-bound stale/legacy/current reminders; AND-S1/S2; process death.
4. Run `:composeApp:detekt`, `:androidApp:testDebugUnitTest` (incl. `MainActivityNoteIntentDeferralTest`)
   and instrumented suites in a quiet window.
5. Only then may a new signed Android version be built/tagged under owner decisions #3/#14. A debug
   QA APK does not qualify a signed release artifact.

## 7. Evidence

- QA: `evidence/qa/ANDROID_RUNTIME_RESULT.md`, `evidence/qa/android/` (screenshots `p3-*`, session
  notes, overlay manifest, hashes, DB/Worker receipts, logcat excerpts) and
  `evidence/qa/QUALIFICATION_REPORT.md`.
- Implementation JVM/static: `evidence/android/` (`F8_F12_IMPLEMENTATION_NOTES.md`,
  `composeApp-testDebugUnitTest-f8-f12.log`, `test-xml/SUMMARY.txt` + 15 XMLs, interrupted-gate logs).
- Environmental: `/tmp/notelikeus-phase3-qa/logs/emulator*.log` (QA raw; selected excerpts copied to
  QA evidence), host memory/earlyoom note; physical device `520c1f33` never used.
*** End Patch

# Android runtime qualification — Phase 3 (independent QA)

Status: **PARTIAL — guest/no-upload/reminder/F12 verified on a real disposable emulator; signed-in
guest-adoption (Import / Keep separate / Not now), A↔B isolation, F1/F2/F3/F4/F5/F8 and AND-S1/S2
runtime lanes are NOT VERIFIED (blocked by debug-build cleartext policy + emulator instability and
the QA timebox).** This is not a device/emulator qualification of the signed-in product.

Owner: `qa-p3` (task-21). No product source was edited. All artifacts/evidence live under
`/tmp/notelikeus-phase3-qa/` (+ `evidence/android/` copied into the QA evidence directory).

## 1. Artifacts, identities and devices

| Item | Value |
|---|---|
| Candidate Android commit | `ed5d4d96efb023f279725840978f999e377c2808` ("android: bind reminders to their owner and localize cloud failure text") |
| Final candidate HEAD | `0ad1445e453a8171ca02e559c5db320ba8d6bca9`; `git diff ed5d4d96 0ad1445e -- androidApp composeApp` = **empty** (no Android source changes after the APK commit) |
| Worktree used for build | clean detached worktree of `ed5d4d96` under `/mnt/dev-data/archive/notelikeus-p3qa/candidate-worktree` (tree `f585ecdb495832177eb851a0f48323e1d586a2e4`) |
| Build command | `./gradlew --offline --console=plain :androidApp:assembleDebug` with `NOTELIKEUS_SUPABASE_URL=http://10.0.2.2:56326`, `NOTELIKEUS_SUPABASE_ANON_KEY=<p3qa anon>`, `NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://10.0.2.2:8788`, `NOTELIKEUS_CAPTCHA_PAGE_URL=""`; no `local.properties` in the worktree |
| **Pure committed APK** | `qa-candidate-ed5d4d96.apk`, 38,618,680 bytes, sha256 `ffcdcfef51f3406f57f51f72bb47003e270dc45e1649549fee7a78b9da07856f`; versionName 2.10.1 (25); BuildConfig verified (`10.0.2.2:56326` / `10.0.2.2:8788`, captcha empty, local anon key) |
| **QA debug-overlay APK (10.0.2.2)** | `qa-candidate-ed5d4d96-cleartext-overlay.apk`, 38,622,639 bytes, sha256 `82d0c001a705687e46b6f47d287c7642992d2e84bb396f42634baedf0e9d474f`; pure APK + uncommitted `androidApp/src/debug/AndroidManifest.xml` overlay adding `android:usesCleartextTraffic="true"` (module merged manifest verified `usesCleartextTraffic="true"`); tracked tree byte-identical |
| **QA debug-overlay APK (LAN)** | `qa-candidate-ed5d4d96-cleartext-lan-overlay.apk`, sha256 `b65828d9ec47da80c1ad0de6cf2ef291a8ee5c977fffc8374d783384762bbc4c`; same overlay + BuildConfig `http://192.168.2.174:56326` / `:8788` |
| Emulator | `aus_qa_api37` AVD, `-read-only -no-snapshot -no-boot-anim -no-window -gpu swiftshader_indirect -memory 2560 -cores 4 -no-audio`; serial **`emulator-5554`**; Android 17 / API 37, `sdk_gphone64_x86_64`, 1080×2400 @420 dpi; KVM; boot 112 s. A second physical device (`520c1f33`, Xiaomi Mi 9T Pro) was attached to adb throughout and was **never used or touched** (all commands used `-s emulator-5554`). |
| Backend | isolated `notelikeus-p3qa` stack (API 56326, DB 56325, Mailpit 56324, project id `notelikeus-p3qa`) + local Worker 8788 (trusted finalize + service key); QA DB was reset clean before the Android pass (0 users / 0 notes / 0 attachments / 0 queue; R2 cleared) |
| Host | Linux 7.0.0-48 x86_64, 16 threads, 14 GiB RAM. Host memory was tight during the pass (available fell to ~0.9 GiB while the emulator reached ~4.3–4.8 GiB RSS); `earlyoom` is active (`-m 8,4`). |

## 2. Pure committed APK — verified on emulator (`emulator-5554`)

Evidence screenshots: `/tmp/notelikeus-phase3-qa/evidence/android/p3-01…p3-30*.png` (copied to the QA
evidence directory). All checks below were observed in the running app via `uiautomator` dumps and
`adb`/DB/Worker inspection, with `-s emulator-5554` only.

| # | Check | Result | Evidence |
|---|---|---|---|
| A0 | Fresh install → auth gate (`Sign in to continue`, Email code, `Continue offline`, `Test login (debug)`) | **PASS** | p3-01/p3-26 screenshots + UI dumps |
| A1 | `Continue offline` → empty guest list (`Notes you add appear here`, `Add note`) | **PASS** | p3-02 |
| A2 | Guest note create + autosave: title `Guest note one`, body `guest body words before sign in`; status `Saved on this device • 5:00 PM` | **PASS** | p3-03/p3-04 |
| A3 | Guest label: opened `More options` → created label `work`; chip shown on the note | **PASS** | p3-05/p3-06 |
| A4 | Guest checklist: `What matters` style checklist via `More options` → `Checklist`; converted body into a checklist item, added `buy milk` (typed as `bbuy milk` — adb first-char artefact), exists on note | **PASS** (item text has adb artefact; first item rendered/checked) | p3-06/p3-07 |
| A5 | Guest reminder: `Set reminder` → notification permission prompt (`Allow Notelikeus to send you notifications?`) → Allow → date/time picker → `Reminder Dec 20, 2026 5:05 PM` saved; single `RTC_WAKEUP` `com.aus.notelikeus/.data.remote.ReminderReceiver` alarm scheduled (windowed; no exact-alarm permission by design) | **PASS** | p3-08…p3-14; `dumpsys alarm` |
| A6 | Reminder delivery: at ~17:05 the notification fired — `NotificationRecord pkg=com.aus.notelikeus id=1 tag=guest:… importance=4 channel=note_reminders`; shade shows `Reminder • now` / `You have a note reminder` with a `contentIntent`; tapping it kept/opened the guest note editor (`Guest note one`, `Reminder Dec 20, 2026 5:05 PM`). Caveat: the editor was already foreground when the notification fired, so "tap navigates from background" is only partially demonstrated. | **PASS (delivery + contentIntent; background-tap partial)** | p3-15b/p3-16/p3-17 |
| A7 | Guest picture: second note `Guest photo note`; formatting toolbar scrolled to reveal `Add image`; system photo picker → selected `qa-photo.png` (`/sdcard/Pictures`) → `Done` → `Attachment image` rendered; status `Saved on this device • 5:07 PM`; list card `Guest photo note, Has image` | **PASS** | p3-19…p3-23 |
| A8 | **No remote writes while guest**: after note + label + checklist + reminder + picture, QA DB `auth.users=0, notes=0, note_attachments=0, account_deletion_requests=0`; Worker log **0 PUT / 0 GET** attachment requests; local R2 **0 object blobs** | **PASS** | count outputs recorded in `android-session-notes.md`; DB/Worker queries in §6 |
| A9 | F12 localized error (network failure): with the pure build, Test-login create with the local stack hit Android's cleartext block; logcat showed `W CloudSyncController: Password sign-in failed (IOException); showing localized message` + `java.io.IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted`; UI showed `Couldn't sign in. Check your connection and try again.` (no raw exception/URL). | **PASS (F12 localized failure, observed)** | p3-26/p3-28 screenshots; logcat lines captured in session notes (buffer not saved before reinstall) |

Not exercised on the pure APK (blocked by cleartext policy for the local HTTP stack): any signed-in
flow, the guest-adoption prompt, Import / Keep separate / Not now, A↔B, F8 owner-bound reminders,
AND-S1/S2.

## 3. QA cleartext-overlay debug build — sign-in attempt (blocked / not qualified)

The committed debug manifest has no `usesCleartextTraffic`/network-security config, so Android 9+
blocks all HTTP to the local stack. Lead approved a QA-only, uncommitted debug-manifest overlay
(`androidApp/src/debug/AndroidManifest.xml`, `android:usesCleartextTraffic="true"`; tracked sources
byte-identical to `ed5d4d96`; overlay preserved at
`evidence/qa/qa-only-debug-manifest.xml`; original pure APK kept separately).

| Attempt | Result |
|---|---|
| Overlay (10.0.2.2) on first emulator boot | Installed; guest data persisted across reinstall; Test-login `Create`/`Sign in` showed the `Signing in…` progress state, but **no HTTP request reached Kong** (`docker logs` empty for the request) and no error was logged while the emulator was degrading; the emulator was then **killed under host memory pressure** (`emulator.log`: `Wait for emulator … to shutdown gracefully before kill`, following available-memory drop to ~0.87 GiB; `earlyoom` active). Host-side `nc` from the emulator to both `10.0.2.2:56326` and `192.168.2.174:56326` returned HTTP 200. |
| Overlay (LAN `192.168.2.174`) on a fresh, healthy emulator | Rebuilt and installed; emulator boot 91 s; `nc` to `192.168.2.174:56326` → HTTP 200. Test-login fill sequence was interrupted by the UI automation (the second `KEYCODE_BACK` left the app to the launcher before `Create` was tapped), and the QA timebox expired. No signed-in result was obtained. |

**Conclusion:** signed-in Android runtime (guest adoption prompt / Import / Keep separate / Not now,
no-upload-before-choice, A↔B, F1/F2/F3/F4/F5, F8, AND-S1/S2, reminder ownership on account switch,
process-death) is **NOT VERIFIED / NOT QUALIFIED**. Root blockers:
1. **QA3-02 (local QA/dev-tooling gap, not a release-path regression):** the committed debug build
   cannot reach a local HTTP Supabase/Worker stack because the manifest has no cleartext policy;
   Phase 2 never signed in on device, so this was not previously hit. Release builds use HTTPS.
2. **Emulator instability / timebox:** host memory pressure killed qemu once (environment, not the
   app); the post-restart LAN-overlay sign-in attempt was cut off by the timebox before any result.
3. **Unresolved observation (not claimed as a product defect):** in the first overlay attempt the
   `Signing in…` spinner persisted with no request reaching Kong and no timeout log while the
   emulator was degrading. A clean re-test on a healthy emulator was not completed, so it is
   reportable only as **inconclusive/needs retest**.
4. **AND-S1** (durable isolation marker write failure) requires fault injection that only exists in
   JVM/Robolectric tests; no on-device hook was available. **Not verified**.
5. **AND-S2** (failed-save Retry/Discard) was not attempted on device within the timebox (JVM/desktop
   evidence only from the implementers); **not verified**.
6. **F1/F2/F3/F4/F5/F8** runtime paths: F8's install/owner-binding needs a signed-in flow or a
   legacy-intent probe; **not verified on device**. The pure APK's guest reminder delivery above
   shows the current-owner reminder fires; owner-bound upgrade rejection is JVM-tested only.

## 4. Environment findings (independent)

- **QA3-02 (P3, dev/QA tooling):** debug APK built from committed tree blocks cleartext HTTP to
  `10.0.2.2`/`127.0.0.1`/LAN; no `networkSecurityConfig`/`usesCleartextTraffic` debug override exists.
  Suggested follow-up: a debug-only network security config allowing loopback/`10.0.2.2` (or a debug
  manifest overlay checked in) so local-stack Android QA can sign in without ad-hoc overlays. Release
  builds (HTTPS only) are unaffected.
- **Emulator memory:** `aus_qa_api37` reached ~4.3–4.8 GiB host RSS with `-memory 2560`; with host
  available memory under ~1 GiB `earlyoom` terminated qemu (`/tmp/notelikeus-phase3-qa/logs/emulator.log`).
  Run the emulator only with a quiet host and after Gradle/Rust builds finish.
- Physical phone `520c1f33` was attached to adb; never used.

## 5. Blocked / NOT RUN checklist rows (explicit)

- Adoption prompt + `Not now` / `Keep separate` / `Import guest notes` outcomes (all three).
- No-upload proof with the prompt open; Import copy/upload/clear order and no duplicates.
- Per-account/fingerprint re-ask; A↔B switch isolation; parked guest restore on sign-out.
- F1 restore recovery, F2 stale worker, F3 restore-upload, F4/F5 fences.
- F8 owner-bound reminder upgrade / stale-alarm ownership; reminder deleted/archived/postponed
  alarms; force-stop/reboot re-arm; missed-while-stopped non-replay; duplicates after sync/boot.
- F12 remaining messages (adoption/storage/auth variants beyond the network failure above).
- AND-S1 failure path; AND-S2 Retry/Discard; process death during prompt/import/editor.
- TalkBack / focus pass (no accessibility-service run on the emulator).
- Share intent, widget, boot receiver.

## 6. Session command evidence (captured outputs)

Guest no-upload counts (before signing in, after note/label/checklist/reminder/picture):

```
users=0
notes=0
attachments=0
queue=0
worker PUT /v2/attachments = 0
worker GET /v1/attachments = 0
R2 object blobs = 0
```

Reminder scheduling (`dumpsys alarm`):
```
RTC_WAKEUP #4: Alarm{… type 0 origWhen 1797782700000 … com.aus.notelikeus}
  tag=*walarm*:com.aus.notelikeus/.data.remote.ReminderReceiver
  type=RTC_WAKEUP origWhen=2026-12-20 17:05:00.000 window=+40s832ms
```
Delivery (`dumpsys notification --noredact`):
```
NotificationRecord(… pkg=com.aus.notelikeus … id=1 tag=guest:1797782452168472 importance=4 …
  Notification(channel=note_reminders … flags=AUTO_CANCEL …))
```
Pure-build F12 cleartext failure (logcat, captured):
```
W CloudSyncController: Password sign-in failed (IOException); showing localized message
W CloudSyncController: java.io.IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted
```
UI: `Couldn't sign in. Check your connection and try again.`

Cleanup: emulator killed with `adb -s emulator-5554 emu kill`; qemu process gone; no owner DB/hosted
access at any point.

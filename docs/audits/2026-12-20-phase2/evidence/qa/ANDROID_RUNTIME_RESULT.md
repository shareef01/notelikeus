# Android runtime result — qa2, disposable emulator (pre-fix `efd33351`/`ef3f8564`)

Status: **PARTIAL — time-boxed stop.** Guest-side adoption prerequisites and local-only behaviour
were exercised in the real app on a disposable emulator; the sign-in adoption prompt / Import /
Keep separate / Not now outcomes and the reminder/permission/process-death matrix were **not
completed** before the stop. This is a **pre-fix baseline** run: independent review found Android
issues F1/F2/F3 whose fixes are in progress in another working tree; **final Android requires
re-qualification after those fixes**.

## Artifact and device

| Item | Value |
|---|---|
| Emulator | `aus_qa_api37 -read-only -no-snapshot -no-boot-anim -no-window -gpu swiftshader_indirect -memory 2560 -cores 4 -no-audio`; booted in ~75–114 s; Android 17 / API 37, x86_64 `sdk_gphone64_x86_64`, 1080×2400 @420 dpi; `/dev/kvm`; stopped with `adb emu kill` after the run; no physical device, no owner data |
| APK | Built from HEAD `15f7bf55` (Android code identical to `efd33351` + `ef3f8564`), `:androidApp:assembleDebug` with `NOTELIKEUS_SUPABASE_URL=http://10.0.2.2:55326`, QA anon key, `NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://10.0.2.2:8787`; sha256 `dc1eb8ce22233d9ce4df1cdd44392f33c7a2f2d475273bd4706f3fd1b439f6b0`, 38,830,428 bytes, versionName 2.10.1 (25). The stale APK on disk (Dec 18) pointed at the **production** URL and was not used. Debug test-login (email/password) bypassed OTP/captcha. Note: `NOTELIKEUS_CAPTCHA_PAGE_URL` fell back to the production captcha page in BuildConfig (env cannot blank a local.properties value); never exercised. |
| Backend | Isolated QA stack (API 55326) + local Worker (8787, `--ip 0.0.0.0`); emulator reached them via `10.0.2.2` (verified with `nc`); Wi-Fi needed `adb shell cmd wifi connect-network AndroidWifi open` after boot (AVD boots with Wi-Fi not connected). |
| Evidence | `/tmp/notelikeus-phase2-qa/evidence/android/` — screenshots `01…17*.png`, `logcat-runtime.txt`, `logcat-notelikeus.txt`; build log `logs/android-apk-build.log`; `ANDROID_RUNTIME_CHECKLIST.md`. |

## Passed (observed in the running app)

| # | Check | Result / evidence |
|---|---|---|
| A0 | Fresh install → auth gate | **PASS** — gate offers email-code sign-in, debug `Test login (debug)` and `Continue offline` (`05-fresh-auth-gate.png`, `02-auth-gate.png`) |
| A1 | Continue offline → empty guest library | **PASS** — "Notes you add appear here", Add note FAB (`06-guest-empty.png`) |
| A2 | Guest note create + autosave | **PASS** — "Guest note one" saved; status "Saved on this device • 3:05 PM" (`07`/`08-guest-note-editor.png`); app list shows it after Back/Settings (`16-guest-list.png`) |
| A3 | Guest picture attach | **PASS** — toolbar "Add image" (revealed by horizontal scroll) opened the system photo picker; selected an image (delivered via MediaStore from `/sdcard/Pictures`), confirmed with Done; editor shows `Attachment image` and "Saved on this device • 3:09 PM" (`12-toolbar-scrolled.png`, `13-photo-picker.png`, `14-photo-added.png`, `15-after-picker-confirm.png`); list card reads `uest photo note, Has image` (`16-guest-list.png`) |
| A4 | No upload while guest / before sign-in | **PASS (observed)** — QA DB `auth.users` unchanged (2 pre-existing synthetic users from earlier backend tests: `qa2-flow-b…`, `bystander-…`; no emulator account), no new `notes`/`note_attachments` rows for any emulator user, local Worker log has **0 PUT** requests; guest note/picture stayed local. (The DB's 2 notes / 1 attachment are pre-existing rows from the web auth-flow dry-run and account-deletion bystander, not the emulator.) |
| A5 | Sign-in entry reachable from guest | **PASS** — Menu → Settings → "Sign in" opened the sign-in gate with the debug test-login fields (`17-signin-gate.png`); this is where the time-box stopped. |
| — | Toolbar/toolbar scrolling, editor, Settings, Back, list card `Has image` | Exercised incidentally in the steps above; no crash (`logcat-notelikeus.txt`, 202 lines, no FATAL) |

One automation artefact: the first character of a note title typed via `adb input text` was dropped
in one note (`uest photo note`); this is an adb/focus-input artefact, not an app failure (the same
flow typed "Guest note one" correctly).

## Not run / unverified (blocked by the time-box, not by an observed failure)

- **Adoption prompt itself**: after a completed sign-in, the "Notes from guest mode" dialog (counts
  including "and 1 picture", default focus on "Not now"), and the three outcomes:
  **Not now**, **Keep separate**, **Import guest notes**.
- **No upload before the choice** with the prompt open; **Import** copy/upload/clear order and
  **no duplicates** on retry / repeated sign-in; **decision remembered per account/fingerprint**
  (Keep separate / Not now not re-asked; a second account asked again).
- **Account switch A↔B** isolation (notes, pictures, labels, reminders, pending work), parked guest
  namespace restore on sign-out; **sign-out failure path (AND-S1)**.
- **Autosave on pause / in-flight save** (AND-01/NAT-03) on device; **process death** during prompt /
  import / editing; **force-stop**; **no duplicate alarms/notifications**.
- **AND-S2 Retry/Discard** UI flow (needs a real write failure; covered only by the desktop/JVM
  Compose tests in the commits).
- **Reminders**: future delivery, permission denial (`POST_NOTIFICATIONS`), deleted/archived/
  postponed note alarms, force-stop/reboot re-arm, missed-while-stopped non-replay (AND-R3).
- **TalkBack** (not installed/enabled; no screen-reader pass), default dial focus via accessibility.

## Time / environment blockers encountered

1. The only debug APK on disk was stale (Dec 18) and compiled against **production**; a QA-targeted
   rebuild was required. `:androidApp:assembleDebug` took **6 m 53 s** (cold Gradle daemon, initial
   RAM/swap pressure while the emulator was up; emulator was paused mid-build to let it finish).
2. Emulator boot ~75–114 s; Wi-Fi required manual `cmd wifi connect-network AndroidWifi open`;
   `cmd media scan` is absent on API 37 (MediaStore still indexed the pushed pictures).
3. Host RAM was shared with other builds/runs (qemu RSS ~4.5 GB with `-memory 2560`).

## Recommendation

- Treat Android runtime as **not qualified** for release. Guest-local behaviour (note, picture, no
  upload) is confirmed in the real app; the guest-adoption consent flow and reminder/AND-S1/AND-S2
  runtime matrix still need a full pass on the **post-F1/F2/F3 fixed** build (a rerun with the same
  checklist, extending past sign-in).
- The reusable procedure and exact adb/uiautomator commands are in `ANDROID_RUNTIME_CHECKLIST.md`;
  the helper `scripts/android_ui.py` drives the UI. Reserve ~25–30 min on an idle host, build the QA
  APK first, and start the stack/worker before booting the emulator.

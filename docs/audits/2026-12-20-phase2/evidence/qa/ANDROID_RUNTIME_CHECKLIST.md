# Android runtime qualification checklist — Notelikeus Phase 2 (2026-12-20)

Status: **NOT RUN** (no emulator booted, no device attached, no APK built at the time of checking).
This is the prepared runtime checklist for the emulator owner (lead / android agent) or CI.

## 1. Why it was not run here

- `adb devices` empty; no emulator/qemu process; `ANDROID_SDK_ROOT` + emulator + adb present.
- KVM available (`/dev/kvm`, group `kvm`); AVDs in `/mnt/dev-data/android-avds/`: `audit_api37`,
  `aus_qa_api37`, `audit_api31_disposable`, `audit_p7`, `tabakpp_api35`; system images android-31,
  35, 37.0 exist. AVDs are x86_64, 4 cores, 2400x1080 @420 dpi, 10 GB data.
- No APK in `androidApp/build` / `composeApp/build` at check time; android-guest and
  android-lifecycle were still editing the tree.
- Lead directed: **do not boot an emulator yet**; one emulator owner once APK/unit work lands.
  Memory was also tight (~3–4 GiB available while Gradle daemons and other agents ran; a
  Supabase stack + emulator + Gradle at once does not fit comfortably on this 15 GiB host).

The runtime checks below are therefore **unverified**; do not claim device/emulator coverage from
the JVM unit/detekt runs or from this document.

## 2. Build at the final SHA (no owner data)

```bash
cd /home/shareef01/Development/Projects/Active/Notelikeus
git rev-parse HEAD                      # record SHA here: ____________________
git status --short                      # must be clean except untracked .audit/
./gradlew --continue --stacktrace detekt \
  :composeApp:testDebugUnitTest :androidApp:testDebugUnitTest \
  :composeApp:compileDebugAndroidTestSources :androidApp:compileDebugAndroidTestSources \
  :androidApp:lintDebug :androidApp:assembleDebug
```

`androidApp/build/outputs/apk/debug/androidApp-debug.apk` is the artifact for the runtime pass.
For signed-in flows against the **isolated** QA stack (not production, not the owner's DB), start
the QA stack (API 55325/55326) and the Worker (`wrangler dev --local --ip 0.0.0.0 --port 8787`
from a temp copy of `workers/attachments` pointed at the QA stack). Build the debug APK with
compile-time env (never edit the owner's `local.properties`):

```bash
NOTELIKEUS_SUPABASE_URL=http://10.0.2.2:55326 \
NOTELIKEUS_SUPABASE_ANON_KEY=<qa2 ANON_KEY> \
NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://10.0.2.2:8787 \
./gradlew :androidApp:assembleDebug
```

`verifyReleaseBackendConfig` only applies to release/packaging; debug accepts loopback HTTP. If the
debug build rejects a plain-HTTP URL, run guest-only checks on the default build and signed-in
checks on the isolated stack via `adb reverse tcp:55326 tcp:55326` + `http://127.0.0.1:55326`.

## 3. Boot a disposable emulator (single owner only)

Use a read-only AVD so shared AVD state is never modified:

```bash
export ANDROID_AVD_HOME=/mnt/dev-data/android-avds
$ANDROID_HOME/emulator/emulator -avd aus_qa_api37 -read-only -no-snapshot -no-boot-anim \
  -no-window -gpu swiftshader_indirect -memory 3072 -cores 4 > /tmp/notelikeus-phase2-qa/logs/emulator.log 2>&1 &
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb install -r androidApp/build/outputs/apk/debug/androidApp-debug.apk
adb shell am start -n com.aus.notelikeus/.MainActivity
adb logcat -c && adb logcat > /tmp/notelikeus-phase2-qa/logs/android-runtime.log &
```

For offline cases: `adb shell cmd connectivity airplane-mode enable` (or `svc wifi disable` +
`svc data disable`). For the isolated stack, the emulator reaches the host as `10.0.2.2`.
Capture screenshots with `adb exec-out screencap -p > <name>.png` at each evidence point. Stop with
`adb emu kill`.

## 4. Runtime checklist — guest adoption / reliability (Phase 2 scope)

Each row: steps → expected → evidence. All **NOT RUN — blocked** on host/coordination.

| # | Case | Steps | Expected | Evidence |
|---|---|---|---|---|
| A1 | Guest create/edit/persist | Install fresh → "Continue without an account" → create note, type, press Home/back, relaunch | Note and text persist; no sign-in prompt on guest-only use | screen + logcat |
| A2 | Autosave on pause (AND-01/NAT-03) | Open note, type continuously, press Home inside the 1 s autosave window; also press Home while a save is in flight; return | Last typed text is stored; no stale write overwrites newer text; no crash | logcat + reopen note |
| A3 | Save failure → Retry (AND-S2) | Force a local write failure (e.g. fill storage `adb shell dd if=/dev/zero of=/sdcard/fill bs=1M count=...` or test hook if exposed), edit, press Back | Editor stays open with text intact; failure snackbar with Retry/Discard; Retry after space freed saves and closes | screen recording/screens + logcat |
| A4 | Save failure → Discard (AND-S2) | Same failure, choose Discard | Discard closes without claiming success; no snackbar reappears/cancels navigation; no lingering pending save; relaunch does not resurrect discarded draft | screens + logcat |
| B1 | Guest pictures stay local | As guest, attach 2 photos; verify they render after relaunch; with QA stack up, confirm no `note_attachments`/R2 objects for any account | Pictures local only; nothing uploaded before consent | QA DB + Worker log; screens |
| C1 | Guest sign-in: prompt and **Keep separate** | Guest with notes + pictures → sign in as fresh synthetic account A → choose "Keep separate" | Account A opens with only A's notes; guest notes/pictures untouched locally; no note rows/objects created in A's cloud; sign out → guest notes visible again | DB query `select count(*) from notes where owner_id='<A>'`; R2; screens |
| C2 | Guest sign-in: **Import** | Fresh account B (or A after new guest notes) → sign in → choose "Import" | Notes + pictures copied to the account and sync; guest copies cleared only after durable copy; sign out/in does not duplicate; picture uploads appear once in R2/`note_attachments` | DB + R2 counts; screens |
| C3 | "Not now"/dismiss | Choose Not now | Nothing moved/uploaded; asked again next sign-in for the same set; different account on the same device decides for itself | screens + DB |
| C4 | Import retry / no duplicates | Interrupt import (airplane mode / kill app mid-import) then retry; sign in/out repeatedly | No duplicate notes or pictures; failed import leaves guest namespace intact and retryable; once imported it is not offered again | DB counts; screens |
| C5 | New guest notes after a decision | After a Keep separate/Import decision, write more guest notes; sign in again | New set is offered again; already-decided set is not re-asked | screens |
| D1 | Account switch isolation | A: note X → sign out; B: note Y → sign out; sign in A again; check notes, labels, reminders, pictures, pending uploads | A sees only X; B sees only Y; no cross-account cache/reminder leak; guest vault preserved | screens + DB |
| D2 | Sign-out failure path (AND-S1) | If the durable isolation marker fails (test hook / fault injection), sign out | Explicit error; does not report success or cross-account data; next launch still isolated | logcat + screens |
| E1 | Reminder delivery (foreground/background) | Create a reminder 1–2 min ahead; grant POST_NOTIFICATIONS; keep app foreground, then background | Notification fires (best effort; may be late); tapping opens the note; no duplicate notification | `adb shell dumpsys notification`; screen |
| E2 | Reminder permission denial | Deny POST_NOTIFICATIONS on first prompt, then create a reminder | No crash; clear in-app state; reminder does not fire silently; granting later + relaunch re-arms future reminders | screens + logcat |
| E3 | Force-stop and reboot (AND-R2/R3) | Create future reminder → `adb shell am force-stop com.aus.notelikeus` → wait past due → launch; separately reboot and wait for a future reminder | Future reminders re-arm after launch/reboot; a reminder missed while force-stopped is **not** replayed (documented AND-R3), no crash; no duplicate alarms/notifications | `adb shell dumpsys alarm | grep -i notelikeus`; logcat |
| F1 | Process death while editing | Open note, type, `adb shell am kill com.aus.notelikeus` (and separately force-stop), relaunch | Content survives (saved autosave), editor state sane, no duplicate note | screens + DB |
| G1 | Duplicate guard | After C2/C4/D1, count notes/pictures/alarms by id | No duplicate notes, attachments, reminders, or alarms | DB + `dumpsys alarm` |
| H1 | Share intent / regression spot-check | Share text/image to Notelikeus from another app | Creates note/image without crash | screens + logcat |

If the emulator is booted, also run the instrumented suites and record exact counts:

```bash
./gradlew :composeApp:connectedDebugAndroidTest :androidApp:connectedDebugAndroidTest --stacktrace
```

## 5. CI fallback (not a substitute for the above)

`.github/workflows/android.yml` runs (when triggered on the branch/PR):
`detekt`, `:composeApp:testDebugUnitTest`, `:androidApp:testDebugUnitTest`,
`:composeApp:compileDebugAndroidTestSources`, `:androidApp:compileDebugAndroidTestSources`,
`:androidApp:lintDebug`, `:androidApp:assembleDebug`, and instrumented tests on API 30 and 36
(emulator-runner, x86_64). It does **not** perform the manual guest-adoption/reminder/force-stop
scenarios above; those remain a manual/device gate before release.

## 6. Observation seams useful on a device

- `adb logcat -s Notelikeus:*` (app logs) and `adb shell dumpsys alarm | grep -i notelikeus`.
- QA Supabase DB container: `docker exec supabase_db_notelikeus-qa2 psql -U postgres -d postgres -c "..."`.
- QA Worker local R2: `wrangler r2 object get <bucket>/owners/<uid>/notes/<n>/<att> --local` from the
  temp worker dir.
- Never point the build at production for these tests; use synthetic accounts on the isolated stack.

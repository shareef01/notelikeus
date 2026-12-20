# Independent Android runtime pass — plan (qa-p4, post-reboot, 632f12ed)

Device: disposable `aus_qa_api37` (`emulator-5554`) only; physical 520c1f33 never touched.
APK: independently built from clean `candidate-worktree` at 632f12ed (`qa-candidate-632f12ed.apk`),
BuildConfig LAN `http://192.168.2.174:62326` / `:8796`, empty captcha. Stack p4qa + Worker 8796.
No DB reset during android-p4 window; my pass uses unique synthetic emails + before/after deltas
(DB users/notes/attachments, worker PUT/GET counts, R2 blob count).

## Identity (before/after)
- APK sha256/size; BuildConfig (LAN URLs, captcha empty, local anon key).
- merged debug manifest: `networkSecurityConfig=@xml/network_security_config`; release: absent.
- aapt2 dump xmltree APK AndroidManifest: networkSecurityConfig present; network config XML inside APK.
- commit 632f12ed; worktree clean; debug files committed; release `src/main` untouched.

## Lanes (priority order, timeboxed)
1. Fresh install → auth gate; `Continue offline` → empty list.
2. Guest note `QA guest note` / body `guest body before sign in`; snapshot counts (users/notes/att/R2/worker).
3. `Open settings` → `Sign in` → gate → Test login (debug) → Email/Password → `Create` (A).
4. Adoption prompt (`Notes from guest mode`, `Not now`, `Keep separate`, `Import guest notes`) appears.
   - Screenshot + dump + counts: users=+1, notes unchanged (0 new), worker/R2 unchanged → no upload before consent.
5. `Not now`: prompt closes; note still not uploaded (delta 0); sign out → guest note returns. Sign in A again → prompt re-asks (Not now decides nothing).
6. `Keep separate`: prompt closes; delta 0; sign out → sign in A → no prompt (decision persisted); account list empty (guest parked).
7. Add another guest note (fingerprint changes) → sign in A → prompt re-appears → `Import guest notes` → DB notes for A = 2 (titles QA guest note, QA guest note 2), guest cleared, toast `Imported 2 guest notes` (or similar).
8. A↔B: sign out A; sign in/create B (new email) → B list empty (no A notes); DB B notes=0. (Optionally B note.) Sign out B → sign in A → A notes present; B's absent.
9. F8 (time permitting): A note with reminder → `dumpsys alarm` shows ReminderReceiver; sign out/switch to B → departing alarm swept (count 0 for A); unbound legacy broadcast via `run-as ... am broadcast` rejected (no notification); current-owner tag `<uid>:<noteId>`.
10. F12: wrong-password sign-in on gate → localized message; logcat shows `Password sign-in failed (<Class>); showing localized message` with no raw exception/message/URL/path.
11. Process death: editor open → `am force-stop` → relaunch → note text persisted.

## Evidence
Screenshots/Dumps: `/tmp/notelikeus-phase4-qa/evidence/android/` → copied to `docs/.../evidence/qa/android/`.
Counts: `counts.txt`. Logcat: filtered `logcat-*.txt` (no credentials/tokens).

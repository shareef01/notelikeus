# Android runtime pass — Phase 4 (Agent 1 `android-p4`)

**Verdict: PARTIAL — signed-in consent/adoption lane BLOCKED by an observed prompt-not-shown
behaviour; most signed-in lanes are NOT VERIFIED / NOT RUN.** Guest/no-upload, cleartext LAN
reachability and F12 localized+sanitized failure were observed on the emulator. The adoption prompt
did not appear on two account creations, so Not now / Keep separate / Import, A↔B, F1–F5, F8,
AND-S1/S2, reminders and process-death lanes could not be executed before the hard timebox.

- **Device:** disposable AVD `aus_qa_api37` (API 37, x86_64), serial **`emulator-5554`**, booted
  2026-12-20 20:13:40 CET with `-read-only -no-snapshot -no-boot-anim -no-window -gpu
  swiftshader_indirect -memory 2560 -cores 4 -no-audio`. The physical phone `520c1f33` was not
  attached and was never used; all adb commands targeted `-s emulator-5554`.
- **Host:** rebooted ~19:25 CET; fresh boot with ~10 GB free; emulator window 20:13–20:27.
- **Stack:** shared disposable `notelikeus-p4qa` (owned/started by qa-p4, not by this pass): API
  `http://192.168.2.174:62326` / DB 62325, Worker `:8796`, local R2. Post-reboot the stack came up
  with **0 public tables** (`public.notes` missing); after qa-p4's `supabase db reset` (47
  migrations, 8 public tables, API 200, Worker 405) signed-in testing proceeded. No owner DB
  (`supabase_db_notelikeus`/54325) or production access.
- **Artifact:** `/mnt/dev-data/archive/notelikeus-p4a/apk/qa-p4a-mainrepo-3dca6918-debug.apk`
  (also `apk-hash.txt` here), SHA-256 `907445b2f0a282c4468a443d30997bcfb00680228f8cd05d100252b8538d69de`,
  39,761,367 bytes, built 19:18:48 from `3dca6918` (= final `632f12ed` Android product code).
  BuildConfig: `SUPABASE_URL=http://192.168.2.174:62326`, `WORKER_URL=http://192.168.2.174:8796`,
  local demo anon key (sha256 prefix `bf1725a8f98bea37`, matches p4qa), **captcha URL = production
  pages URL** (known `local.properties` fallback caveat; unused — only Test login/password was
  used, never the captcha page). No production Supabase URL/key in the APK.
- **Accounts (synthetic `@example.com` only):** `p4a-a-2021@example.com` (created 20:20) and
  `p4a-a3-2021@example.com` (created 20:24); password `e2e-password-123`.

## Observed lanes

| # | Lane | Result | Evidence |
|---|---|---|---|
| 1 | Fresh install → auth gate (`Sign in to continue`, `Send code`, `Continue offline`, `Test login (debug)`) | **PASS** | `screens/p4a-01-auth-gate.png` |
| 2 | `Continue offline` → empty guest list; create guest note `P4 guest note` (title + `guest body before sign in`, `Saved on this device • 8:16 PM`) → note shown in list | **PASS** | `screens/p4a-02-guest-note-editor.png`, `p4a-03-guest-list.png` |
| 3 | Guest has no remote writes: DB users=0 / notes=0, Worker PUT=0 GET=0 DELETE=0, R2 blobs=0 | **PASS** | `counts-01-baseline.txt` (taken after guest note; users line from pre-reset DB before schema error note — see caveat), `final-host-snapshot.txt` |
| 4 | Emulator → LAN reachability + committed debug cleartext config: TCP connect to `192.168.2.174:62326` and `10.0.2.2:62326` succeeded from emulator shell (`nc -w 3` exit 0); **account creation over `http://192.168.2.174:62326` succeeded** (GoTrue user row created), so the committed `<domain>` IP-literal network-security-config **allowed LAN cleartext**; no `usesCleartextTraffic` fallback was needed. | **PASS (LAN, from app)** | user rows in `final-host-snapshot.txt`; `BuildConfig-debug.java`; merged debug manifest |
| 5 | `Test login (debug)` → `Create` → account `p4a-a-2021@example.com` created and signed in; **adoption prompt did not appear**; account list empty; no upload (DB notes=0, Worker 0, R2 0); guest notes hidden | **FAIL (observed behaviour) / prompt NOT SHOWN** | `screens/p4a-04-after-create.png`, `p4a-05-settings-signed-in.png`, `counts-02-after-second-signin.txt` |
| 6 | Sign out (Settings → Sign out → confirm) → guest mode; guest notes were initially not visible in the list immediately after sign-out, then were present again when a note was added (`P4 guest note` + `P4 guest note two`; lead's `Groceries` was also present) | **PARTIAL (restore observed; immediate list refresh not observed)** | transcript; no clean screenshot before concurrent taps |
| 7 | `Test login (debug)` → `Sign in` with existing `p4a-a-2021@example.com` failed: UI showed localized **`Couldn't sign in. Check your connection and try again.`**; logcat showed **`W/CloudSyncController: Password sign-in failed (SupabaseTransportException); showing localized message`** — class/category only, **no raw Throwable/message/path/URL** (F12 + G-P3-05 on-device confirmation) | **PASS (F12 localized + sanitized logcat); underlying transport failure not root-caused** | `screens/p4a-07-signed-in-empty-no-prompt.png` (overwritten later; logcat excerpt below) |
| 8 | `Test login (debug)` → `Create` → account `p4a-a3-2021@example.com` created and signed in; **adoption prompt again did NOT appear**; account list empty; prefs `owner=account(98c496f0-74d8-4bbf-91dd-af84b6f1856e), intent=null, pendingAlarmCleanups=[]`, no recorded decision; DB users=2, notes=0, attachments=0, Worker 0/0/0, R2=0 | **FAIL (observed behaviour) / prompt NOT SHOWN** | `screens/p4a-07-signed-in-empty-no-prompt.png` (actual content: empty signed-in library), prefs + `final-host-snapshot.txt` |

**F12 logcat excerpt (captured 20:23:52):**
```
12-20 20:23:52.823  4043  4043 W CloudSyncController: Password sign-in failed (SupabaseTransportException); showing localized message
```
No raw exception line or throwable followed (compare Phase 3: raw `java.io.IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted` was logged). UI at the same time: `Couldn't sign in. Check your connection and try again.`

## Prompt-not-shown observation (key finding; NOT root-caused)

Reproduced twice (new account created 20:20 and new account created 20:24; a third `Sign in` attempt
failed at transport before reaching the adoption logic). In both successful sign-ins:

- guest notes were live immediately before sign-in; after sign-in the account library was empty and
  the guest notes were no longer listed;
- `guest_adoption_state.xml` showed `owner=account`, `intent=null`, `pendingAlarmCleanups=[]` and no
  decision recorded — i.e. the guest library was parked and the offer should have been shown;
- no `GuestAdoptionDialog` text appeared in `uiautomator dump --all` and no dialog is visible in the
  screenshots; sync stayed blocked silently (no upload, no sync-failure snackbar);
- after sign-out, guest notes returned to the guest library (observed after list refresh).

**Unconfirmed hypothesis (needs ~2 minutes of QA/lead verification, not proven in this pass):**
`MainViewModel` is constructed in common Koin with `guestAdoption = getOrNull()` where the parameter
type is `GuestAdoptionManager`, while Android's `PlatformModule` registers `single<GuestAdoptionController>`
(a sub-interface of `GuestAdoptionManager`). If this Koin version does not resolve the request by
supertype, `MainViewModel`/`CloudSyncController` receive `guestAdoption = null`: `CloudSyncController.observe()`
then never subscribes to `offer`, so the dialog is never rendered and Not now/Import/Keep are
unreachable, while `AndroidSyncManager` (which resolves `GuestAdoptionController` explicitly) still
parks the guest rows and blocks sync via `ensureReadyForSession` — exactly the observed state.
A Koin resolution unit test or a `single<GuestAdoptionManager>` binding check should confirm or
refute this quickly; this pass ran out of its hard timebox before confirming.

## NOT VERIFIED / NOT RUN (blocked by the above or the timebox)

| Lane | Status |
|---|---|
| Adoption prompt visible; `Not now`; `Keep separate`; `Import guest notes`; per-account/fingerprint re-ask; no-upload-while-prompt-open proof | **NOT VERIFIED — prompt never appeared** (no upload did occur while signed in: notes=0/Worker 0/R2 0, consistent with the offer gating sync, but consent actions could not be exercised) |
| A↔B switch / B↔A isolation, same-account restore, per-owner DB rows | **NOT RUN** (timebox + prompt blocker; only one account could be created after the first transport failure) |
| F1 same-UID restore, F2 stale worker, F3 restored sealed uploads, F4 pre-install fail-closed, F5 backup export gate | **NOT VERIFIED on device** (JVM tests green) |
| F8 owner-bound reminders: current-owner delivery/tap, stale/unbound rejection, reminder cleanup after switch, notification tags, widget, boot re-arm, AND-R2/R3 | **NOT RUN on device** (JVM tests green; 140 tests incl. new G-P3-02 sweep/same-id tests) |
| AND-S1 sign-out cleanup failure; AND-S2 failed-save Retry/Discard; process death during prompt/import/editor | **NOT VERIFIED / NOT RUN** (no on-device fault hook; editor/force-stop not attempted before hard end) |
| POST_NOTIFICATIONS prompt / reminder scheduling / force-stop / reboot | **NOT RUN** this pass (Phase 3 pure-APK pass covered guest reminder delivery/tap) |
| F12 other variants (adoption/storage/sign-out/delete/cleanup) | **NOT VERIFIED on device**; one password-sign-in transport failure was verified localized+sanitized; 8 JVM log-sanitization tests + 8 failure-text tests green |

## Handover state (emulator left running for QA at lead's instruction; no DB reset by this pass)

- `emulator-5554` running; app signed in as `p4a-a3-2021@example.com`
  (uid `98c496f0-74d8-4bbf-91dd-af84b6f1856e`), empty account library; guest notes parked
  (`P4 guest note` — body was overwritten with login text by concurrent taps at ~20:22,
  `P4 guest note two`, `Groceries`/`milk and eggs`).
- p4qa DB: users=2, notes=0, note_attachments=0, account_deletion_requests=0; Worker PUT/GET/DELETE=0;
  R2 blobs=0. Stack left up; no `notelikeus-p4a` stack was started; no emulator kill/reset by this pass.
- QA should confirm the Koin/adoption-prompt hypothesis first (e.g. unit-test `getOrNull<GuestAdoptionManager>()`
  against the module, or check logcat/state on their pass) because it blocks all consent lanes and
  any A↔B/Import runtime qualification.

## Evidence files (this directory)

- `screens/p4a-01-auth-gate.png`, `p4a-02-guest-note-editor.png`, `p4a-03-guest-list.png` — guest flow.
- `screens/p4a-04-after-create.png` — signed in as `p4a-a-2021`, empty list, **no prompt**.
- `screens/p4a-05-settings-signed-in.png` — settings shows `p4a-a-2021@example.com / Signed in · 0 notes`.
- `screens/p4a-06-after-signin-2.png` — note editor after concurrent taps typed credentials into the
  note body (not a prompt; session artefact).
- `screens/p4a-07-signed-in-empty-no-prompt.png` — **actual content: empty signed-in library after
  second Create (`p4a-a3-2021`), no adoption prompt** (file was originally named
  `p4a-07-adoption-prompt.png`, renamed to avoid mislabelling).
- `counts-01-baseline.txt`, `counts-02-after-second-signin.txt`, `final-host-snapshot.txt` — DB /
  Worker / R2 receipts.
- `logs/emulator-start.log` — boot log (fresh AVD, 20:13:40).
- `BuildConfig-debug.java`, `apk-hash.txt`, `merged-manifest-{debug,release,benchmark}-*.xml`,
  `IMPLEMENTATION_NOTES.md`, `focused-tests-2.log`, `gates-main-2.log`,
  `iter1-compose-tests-FAILED-test-construction.log`, `test-xml/` — code/gate evidence for the same
  artifact (see `IMPLEMENTATION_NOTES.md`).

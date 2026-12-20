# Phase 3 independent final review (workstream G)

**Reviewer:** `phase3-reviewer` (independent subagent, read-only)
**Baseline:** `bcc491e2` · **Candidate code HEAD:** `0ad1445e`
**Reviewed:** full committed diff (`bcc491e2..0ad1445e`) + all untracked Phase 3 docs/evidence + relevant
`/tmp/notelikeus-phase3-qa` artifacts, read-only. No product/doc edits, no commits, no DB/stack/emulator
actions.
**Verdict:** **No release-blocking (P0/P1) code defect found in the committed diff; fixes are sound and
substantively well-tested. Phase 3 is NOT release-ready/closed yet** — see release-block verdict below.

## 1. Findings (unique IDs)

| ID | Severity | Location / commit | Finding, reproduction/evidence | Disposition |
|---|---|---|---|---|
| **G-P3-01** | Low (evidence integrity, must fix before closure) | `WEB_QUALIFICATION.md` (:108, :134, :267, :305), `VERIFICATION_REPORT.md` (:57); `evidence/web/f11/f11-green-focused-55-tests.log`; `0ad1445e` docs only | Docs claimed focused F11/QA3-01/OBS-2 = "9 files / 55/55" citing `f11-green-focused-55-tests.log`. That file actually contains **9 files / 46 tests, run 16:25:12**, i.e. pre-`0ad1445e` (16:58:48): it lacks `usePendingDeletedAccountCleanup.test.tsx` (4) and `useNotesSync.accountSwitch.test.tsx` (1), and has `notesSyncService.deletedAccount.test.ts` with 6 tests vs current 10. The 55-test list is actually 10 files (10+7+10+5+3+4+1+1+10+4=55; LabelsScreen 5 more = 60/11). | **Fixed docs/evidence only (no code SHA):** re-ran 11 focused files on `0ad1445e` → **60/60 pass**; corrected counts to 11 files / 60 (or 10 files / 55 excluding LabelsScreen); focused log replaced; full-unit log at 16:53 covers all 10 files (226 files/1767 passed). |
| **G-P3-02** | Low | `GuestAdoptionCoordinator.kt:806` (`switchAccount`; :1060–1143 recovery paths; sweep only at :426 and :862); test `GuestAdoptionCoordinatorTest.kt:1066`; `ed5d4d96` | In-place A→B switch / recovery records `pendingAlarmCleanups(A, departingIds)` **after** `resolve()`'s sweep; no sweep at end of `switchAccount`/recovery transitions. Repro: A owns note 5 with active reminder; `ensureReadyForSession("bob")` → `pendingAlarmCleanups=[A:5]`, `reminder.cancelled` empty (new test itself asserts `cancelled.isEmpty()`). A's posted notification stays in the shade and its alarm stays armed for the remainder of B's session. **Privacy holds:** delivery gate rejects A-owned/unbound alarms before reading (`ReminderDeliveryGate.kt:38–46`), navigation rejects A-bound intents (`NavigationIntents.android.kt:72–78`); next resolve/startup sweeps. Guest→account and sign-out paths cancel immediately (`reconcileReminders`/`restoreOnSignOut`). | **Accepted as known residual (non-blocking)**: no code change after QA APK/runtime started. Privacy/ownership fail closed; stale alarm/notification residue is cleared on next resolve/startup; record in release notes/ledger. Recommended follow-up: sweep at end of `switchAccount`/recovery + test. |
| **G-P3-03** | Low (UX/claim) | `notesSyncService.ts:240–301`; `deletedAccountCleanup.ts:22–24`; `usePendingDeletedAccountCleanup.ts:18`; `MainScreen.tsx` Retry only at :590/:627; `84477c5c`/`0ad1445e` | (a) On the sign-in gate, a failed startup sweep shows toast `…Retry to finish removing it`, but the gate has no Retry control — only reload/re-mount/sign-in retries. (b) For an active deleted account, success can toast twice (`runEndSessionOfDeletedAccount:268` and `retryPendingDeletedAccountCleanups:300`). | **Accepted as known residual (non-blocking)**: data safety unaffected (owner-scoped rows remain unreadable to others); record in ledger/WEB_QUALIFICATION limits; follow-up: gate Reload/Retry copy or button + suppress duplicate toast. |
| **G-P3-04** | Low (upgrade trade-off; release-note acknowledgement) | `F8_F12_IMPLEMENTATION_NOTES.md:69–82`; `ReminderDeliveryGate.kt:38–46`; `NavigationIntents.android.kt:72–78`; `ed5d4d96` | Deliberate fail-closed upgrade caveat: once owner binding is active, unbound pre-upgrade alarms/notifications/widget note intents are rejected. A pre-upgrade reminder whose alarm fires before the first post-upgrade reconcile is suppressed and not replayed (AND-R2/R3 semantics); old notifications stay visible until dismissed/swept (taps rejected); unrefreshed pre-upgrade widget taps rejected until refresh. Future active reminders are re-armed at launch and boot; `ReminderBootReceiver` catch-up resolves the current owner. | **Accepted fail-closed trade-off; document in Android release notes** and owner acceptance (OWNER_DECISIONS #3/#17). |
| **G-P3-05** | Info/Low (wording/logcat) | `CloudSyncController.kt:292–323`, `AppLog.android.kt:12–14`; F8/F12 notes | UI text is genuinely sanitized (only authored `EmailCodeException`/config messages; tests assert raw text absent), but `AppLog.warn(..., error)` logs raw `Throwable` (message + stack, possibly paths) to logcat. Logcat only; no UI leak. | **Documented**; wording corrected in Android notes; optional follow-up to log class name/sanitized cause only. |
| **G-P3-06** | Low (documentation completeness) | `CLOSURE_LEDGER.md`, `README.md`, `evidence/README.md`, missing QA/perf evidence/`ANDROID_RUNTIME_QUALIFICATION.md` at review time | Ledger still listed F8/F11/F12/OBS-2/QA3-01 as in progress/pending and had placeholder `P3-01…`; referenced QA/perf/Android runtime files not yet present. | **In progress at review time; resolved by lead before closure** — ledger/report/evidence index completed with real QA evidence and unique IDs; final docs commit records it. |

No P0/P1/P2 code defects found in the committed diff.

## 2. Release-block verdict (explicit)

**HOLD — not release-ready yet as a Phase 3 closure/release; code diff itself is not release-blocked.**

Blocking conditions before any release/closure claim:
1. **Android runtime qualification (QA):** at review time APK from `ed5d4d96` built successfully and
   emulator booted, but only smoke screenshots existed — no F8/F12/AND-G1/reminder/process-death/
   upgrade-caveat runtime report. (Lead note: QA runtime was in progress during this review; final
   disposition is recorded in `ANDROID_RUNTIME_QUALIFICATION.md` and
   `evidence/qa/QUALIFICATION_REPORT.md`.)
2. **Web QA re-run on final SHA `0ad1445e`:** F11 lanes A/B and C/D reproductions were on `84477c5c`;
   `0ad1445e` fixes are code+unit verified only. Full matrix, two-tab, SW, OBS-2 in matrix, auth flows
   and perf pending. (Lead note: final QA results recorded in QA report.)
3. **Evidence/doc corrections (G-P3-01, G-P3-06):** replace mislabeled focused log/counts; complete
   ledger/report/evidence index with actual QA artifacts and unique IDs.
4. **Android gate hygiene:** `MainActivityNoteIntentDeferralTest` unexecuted (compiles via QA APK
   build); detekt not run on `ed5d4d96` (pre-fix SARIF only). Run both or explicitly accept with QA
   runtime covering deferral behavior.
5. **Owner decisions required:** CI-P3-03 (Wrangler unpinned), CI-P3-04 (Rust release job has no
   `needs` on tests/audit; toolchain floats `stable`), DB-02 production rollout preconditions,
   Android release signing/version/approval gate, Windows/D-12, ARCH-01 freeze, browser/device limits.

## 3. Re-challenge of prior findings

- **F1–F5:** No Phase 3 diff removed or weakened guards (`GuestAdoptionCoordinator` transition/restore/
  seal logic, `AndroidSyncManager` cleanup). Regression tests pass in the 130-test JVM set: same-UID
  restore crash with live guest rows (F1), stale worker uid (F2), restored sealed uploads (F3), plus
  sign-out/local-cleanup and failed-seal tests. Remaining risk is runtime-only; QA pending.
- **F8:** Fixed in `ed5d4d96`. PendingIntent identity is owner+note (requestCode + URI + `EXTRA_OWNER_KEY`),
  notifications owner-tagged, delivery checks owner before reading the note, navigation checks
  `EXTRA_OWNER_BINDING`, widget create-note stays unbound, MainActivity defers internal note taps
  until `AppStartup.isReady` and re-handles once ready, current-owner cancel removes scoped and legacy
  bare notification tag. Residuals: G-P3-02, G-P3-04. Pre-existing (not introduced): `NotelikeusApp.onCreate`
  calls `requireInstall()` while coordinator is created asynchronously; a cold-process broadcast before
  coordinator creation is suppressed (same gate existed in Phase 2).
- **F11:** Resolved at code level in `84477c5c` + `0ad1445e`: owner/epoch-scoped `clearDeletedAccount`,
  fail-closed hide before clearing, durable per-owner marker outside `USER_DATA_*` keys (owner
  ids/timestamps only), startup sweep from `App.tsx` even signed out/other account/guest, `getSession()`
  shared-session check before `signOut({scope:'local'})`, editor flush fence, Retry via `retryNotesLoad`,
  truthful delete-dialog error, QA3-01 hint restored in the only `clearLocalUserDataForAccountSwitch`
  caller. Residuals: G-P3-03; stale tab whose local auth store still holds A while shared session is
  already empty returns without local reset (normally auth listener fires on other tab's sign-out) —
  low risk; last-tick A→B race acknowledged in `WEB_QUALIFICATION.md`.
- **F12:** Fixed; mapping exhaustive over known failure types; tests cover raw storage/request-code/
  password/resume/uploads/sign-out/adoption paths (8 tests). Residual wording G-P3-05.
- **DB-02 fallback / legacy ACL:** Evidence honest. Old Worker + migrated DB intentionally refused
  (403, no row); reversal SQL restores legacy `authenticated` EXECUTE and revokes `service_role`
  (`reversal-verify.txt`: `auth_exec=t, svc_exec=f`), re-opening caller-supplied size; new Worker
  fallback 11/11 and old Worker + reversed DB 11/11. Explicit gap (reported, not hidden): clean
  45-migration old-DB baseline, new Worker + clean old DB, real `migration up` Worker-first transition
  and live pending-state guard NOT RUN (old-DB reset failed container init). Production deploy remains
  owner-gated.

## 4. Verified strengths (checked against evidence, not summaries)

- **OBS-6 (`426f4e73`):** Sound; no production ordering test weakened. Helper calls real
  `list_pending_account_deletions(1)` one row at a time (rotation/order exercised exactly as in
  production); rejects empty/null owner list, empty/non-array, malformed claim; cap `2*N+2` fails loudly
  on broken rotation; caller transaction rolls back. Dirty RED old tests → fixed GREEN 33/33; broken
  rotation cap error at 26; broken order fails test 27; unrelated-row fingerprint identical before/
  after; 47/614 clean and dirty. No migration/Worker edit required.
- **Backend rehearsal:** Trust/quota/terminal, ACL 12/12 no leakage, Worker HTTP 67/67, fail-closed
  10/10, DB-01/02/03 races+controls, lifecycle 16/16, deletion 36/36 documented with concrete logs;
  rehearsal gaps stated explicitly.
- **OBS-1 (`644aa0f2`):** Logic reviewed: first-visit detected before registration; single
  `controllerchange` listener only for first-visit; `reloadOnce` single-flight per page load and both
  callbacks routed through it after `whenEditorSavesSettled()`; reloaded page is controlled so no loop.
  Evidence 28/28 incl. red-before on `84477c5c`; drafts survived all lanes. Limits: Chromium only,
  guest mode, static server flip.
- **OBS-2 (`0ad1445e`):** Deterministic `labels-error` is the only such id in `web/src` (no duplicate
  risk with a single LabelsScreen route); row `aria-label={`${label.name} ${noteCountText(...)}`}`
  matches visible text (WCAG 2.5.3 preserved; axe passes). Root cause isolated to Firefox/axe
  generated-id `aria-labelledby`; fix removes fragile pattern without waiving coverage. Real spec
  evidence: labels 3/3; full accessibility 38 passed/6 skipped/0 failed across chromium, mobile-chrome,
  firefox, mobile-firefox. Root mechanism not root-caused upstream (honestly stated).
- **CI (`a40cb509`):** CodeQL `analyze` now `if: ${{ !cancelled() }}` and `SKIP` requires
  `needs.changes.result == 'success' && run != 'true'`; failed `changes` runs both legs instead of
  passing a skipped required check; cancelled runs still don't pass. New invariant test executes
  workflows' own filter/gate scripts with fake `git`/results — reviewer independently ran **24/24
  pass**. Worker `@types/node` locked 24.19.5. Open CI-P3-03/04 accurately reported unfixed.
- **Rust (`377287fa`):** Test-only verified: `nlk-native/tests/ui.rs` uses existing 200×5 ms retry
  helper; `notelikeus-app/src/service.rs` changes are inside `mod tests` and correct outdated
  expectation to intended explicit-Import guest-adoption contract. No product code.
- **Cross-cutting:** 7 commits all author/committer `shareef01`, no AI trailers; no migrations touched;
  no Phase 1/2 docs modified; no uncommitted product code (only `.audit/` and Phase 3 docs);
  `git diff --check` clean; Phase 3 evidence has no live secrets (only references to three historical
  disposed-local Phase 2 logs, CI-P3-10, left immutable).
- **Windows/D-12/ARCH-01:** D-12 genuinely reproduced headlessly at 640×480 (FAB bbox 557,397–610,450
  vs timestamp ink x=548..555); two minimal source options proposed; no app edit; Windows runtime
  BLOCKED/NOT RUN; ARCH-01 freeze memo validated with corrected counts and no removals.

## 5. What the reviewer could not verify independently

- Android runtime (F8/F12, AND-G1, reminders/permissions/process death, upgrade caveat) — QA in
  progress at review time; no runtime evidence integrated then.
- Android JVM/Robolectric suite (130 tests) not rerun (XML/log/test sources reviewed; QA APK compile
  covered MainActivity); `MainActivityNoteIntentDeferralTest` never executed; detekt not run on
  `ed5d4d96`.
- QA web runtime on `0ad1445e` (F11 C/D, QA3-01, full matrix, SW cross-project, OBS-2 in matrix, perf);
  OBS-1/OBS-2 Playwright lanes reviewed via logs/code, not rerun.
- Full web unit suite — reviewer ran 11 focused files (60/60 green).
- Backend rehearsal/pgTAP/races/DB-02 reversal — reviewed scripts/logs/docs; did not connect to DB.
- Rust live/offline gates and Windows runtime; WebKit/mobile-Safari/Edge; real screen reader; physical
  Android/OEM devices.
- F1–F5 and DB-02 code re-derivation at diff/test/evidence level, not independent reproduction.

## 6. Lead dispositions (post-review)

| Finding | Disposition |
|---|---|
| G-P3-01 | **FIXED (docs/evidence only)**: focused suite re-run on `0ad1445e` (11 files/60 tests incl. LabelsScreen) and evidence log/counts corrected in `WEB_QUALIFICATION.md`/`VERIFICATION_REPORT.md`; no code change. |
| G-P3-02 | **Accepted residual** (Low, privacy holds via delivery/navigation gates; stale alarm/notification swept at next resolve/startup; guest→account/sign-out cancel immediately). Recorded in ledger and Android notes; follow-up proposed. |
| G-P3-03 | **Accepted residual** (Low UX; data safety unaffected). QA identified the precise cause (QA3-03): `ToastHost` is mounted only in `MainScreen`, so the gate notice written by `retryPendingDeletedAccountCleanups` is not visible; functional cleanup is green. Recorded in ledger/WEB_QUALIFICATION limits; follow-up proposed. |
| G-P3-04 | **Accepted upgrade caveat**, documented in Android release notes/owner decisions. |
| G-P3-05 | **Documented**; Android notes wording corrected; optional follow-up. |
| G-P3-06 | **Resolved before closure** via completed ledger, README, QA/perf/verification docs and evidence index. |

## 7. Post-review QA outcome and final disposition

Independent QA (`evidence/qa/QUALIFICATION_REPORT.md`) ran on the committed candidate after this
review:

- **Web (`0ad1445e`) — qualified on the four runnable browser projects.** Matrix **930 passed / 122
  skipped / 0 failed**; surfaces 48/48 available (WebKit/msedge unavailable); F11 **33/34** (only
  QA3-03/G-P3-03 notice); QA3-01 reload pass; OBS-2 Firefox axe **18/4/0**; auth flows 23/23; SW
  14/14; multi-tab 5/5; static build/Pages/audit-UI green; perf no regression signal. Reviewer's
  web hold is satisfied subject to owner accepting browser/perf limits (#8) and QA3-03 Low residual.
- **Backend — independently re-verified** (clean/dirty pgTAP 47/614, OBS-6, races/controls, abuse,
  lifecycle 16/16, account-deletion 36/0, reversal spot-check PASS); same honest 45-migration
  old-DB/real `migration up` gap; deploy remains owner-gated.
- **Rust desktop — verified on Linux/live** (core 6/6, app 3/3, native 1/1, QA native recovery 1/1,
  offline full workspace pass); Windows remains **BLOCKED / NOT QUALIFIED**.
- **Android — NOT QUALIFIED.** Pure APK guest/no-upload/reminder/F12 pass; signed-in adoption
  prompt/Import/Keep/Not now, A↔B, F1–F5/F8, AND-S1/S2 and reminder-ownership runtime are **NOT
  VERIFIED** (QA3-02 cleartext tooling gap, emulator host-memory death, timebox; QA3-04). Detekt
  and `MainActivityNoteIntentDeferralTest` also not run. Reviewer's Android hold remains open.
- **G-P3-01** fixed (11 files/60, fresh log); **G-P3-06** resolved with QA evidence and this report.

Final lead disposition: **Web — GO FOR OWNER REVIEW** (qualified on available browsers, limits
explicit); **Backend — CONDITIONAL** (rehearsed, deploy pending owner preconditions); **Android —
NOT QUALIFIED** (signed-in runtime absent); **Rust Linux — CONDITIONAL** (Windows NO-GO/NOT
QUALIFIED); **legacy Kotlin — UNSUPPORTED/frozen**; **CI — CONDITIONAL** (owner decisions #11–#14).
No release is authorized; the owner must accept each decision/limit in `OWNER_DECISIONS.md`.

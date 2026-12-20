# Phase 4 final review (independent reviews + lead synthesis)

**Reviewers:** Agent 6 `security-p4` (independent, read-only on product code) and Agent 7 `qa-p4`
(independent rebuild/runtime). The lead (Agent 0/9) integrated commits and synthesizes here; no
separate "final-reviewer" subagent was launched because the eight-subagent capacity was used by the
six workstreams + security + QA + perf (Agent 9 docs combined with lead). Security and QA are
independent of the implementers.

**Reviewed code:** `632f12ed34ab5e8f3a88ac1d212d2689b47d8f82` (7 commits) by security; **final code
SHA `530ef2a5a6a898998f72f766e3b2bbdca386be5f`** (adds P4-QA-001 fix + wiring test) reviewed by
security in a targeted addendum and built/run by QA. **Verdict: HOLD** (not release-ready);
product security/data-integrity PASS.

## 1. Independent findings and dispositions

| ID | Reviewer | Severity | Finding | Disposition |
|---|---|---|---|---|
| P4-SEC-001 | security | Low (pre-existing) | Web reminder notification/`?note=` lacks owner binding; stale A notification opened while B active can open B's same-id note (no A data disclosure). | **Open Low residual**; owner accept/follow-up (OWNER_DECISIONS #21); non-blocking. |
| P4-SEC-002 | security | Low (pre-existing) | Raw `Throwable` remains at non-F12 logcat diagnostic sites (F12 clean). | **Open Low residual** (#22); optional follow-up. |
| P4-SEC-003 | security | Low (CI gate) | New app-live step filtered `signed_in_`, also matching an offline test while expecting 2 passed. | **Fixed** in `81871b40` (`between_installs` + exact names/count/no-skip guard; invariant test). |
| P4-SEC-004 | security | Low (CI test) | Invariant test failed on CRLF fixture handling. | **Fixed** in `81871b40`; invariants 28/28. |
| P4-SEC-005 | security | Low (test gate) | Android `CloudSyncControllerFailureLogTest` failed at `870ed898` (`initCause` overwrite), and `d34fda76` was compile-RED (`FileNotFoundException` has no cause constructor); product code fine. | **Closed in `632f12ed`** (IOException fixture): focused 16 classes/140 tests + androidApp 7/7; security verified. |
| P4-QA-001 | QA + android runtime + lead | **P1 functional** (Android signed-in) | Adoption prompt never appeared: `Koin.kt` requested `GuestAdoptionManager` while `PlatformModule` registers `single<GuestAdoptionController>`; `getOrNull()` null → no offer/dialog; guest notes parked/hidden, sync blocked; pre-existing from `efd33351`, missed by JVM tests that inject the manager. Runtime: 2 accounts created, users=2, notes=0, Worker 0, R2 0, prefs owner=account/intent=null. | **Fixed in `530ef2a5`**: `getOrNull<GuestAdoptionController>()` + `MainViewModelWiringTest` regression; security reviewed (owner binding/fail-closed/consent/no-upload-before-Import intact); QA clean-APK runtime on `530ef2a5` in `QUALIFICATION_REPORT.md`. |
| P4-QA-002 | QA | Low/Medium UX | After sign-out, guest rows were restored (prefs owner=guest; relaunch shows the note) but the list stayed empty for ~6 s until force-stop/relaunch. No data loss/leak; guards correct. | **Open Low/Medium residual**; follow-up list refresh on restore; not fixed in Phase 4 (no product code after `530ef2a5`); owner accept/schedule. |
| P4-QA-003 | lead/QA | Medium process | Host rebooted ~19:25 CET mid-runtime; first QA scratch lost, p4bt already down, emulator/Rust gates interrupted. | **Contained**: durable `/mnt` + docs evidence preserved; p4qa/Android/QA restarted 20:10+; post-reboot results and NOT RUN lanes recorded; no interrupted lane counted as passed. |
| detekt / pre-existing debt | security/QA | Low | `:composeApp:detekt` RED on `ReminderDeliveryGate.kt:26` LongParameterList and `GuestAdoptionCoordinator.kt:469` LongMethod, both present at `6ea1073e`. | **Recorded honestly**; not fixed/suppressed in Phase 4; owner disposition #20. |
| Rust gates | QA | Medium evidence | First clippy/workspace attempt interrupted by reboot; report temporarily had placeholders. | **Resolved**: post-reboot fmt PASS, clippy EXIT=0 (31.88 s), workspace 207/0/6; report placeholder-free, SHA256SUMS verified; D-12 headless + live pass. |
| Account-deletion E2E | backend/security/QA | Low environment | p4bt 35/36 under load (R2-CLI `wrangler r2 object` flake) while all Worker-HTTP/DB product assertions passed; Phase 3 unloaded 36/36. | **Documented**; QA independent backend/spot-check results in `QUALIFICATION_REPORT.md`; unloaded rerun owner/QA follow-up if required. |
| P4-SEC-001 draft (guest sign-out binding) | security | — | Suspected wrong guest reminder binding on sign-out. | **Withdrawn**: `persistState` sets `liveOwner`/`intentPending` before `finishTransition`; Phase 4's explicit `liveOwner=owner` + binding-aware tests are hardening. |

## 2. Re-challenge of prior findings

- **F1–F12:** security re-challenged against committed code/evidence; guards intact (guest
  coordinator restore/seal/fail-closed, AndroidSyncManager cleanup, ReminderDeliveryGate/
  NavigationIntents owner binding, web F11 owner/epoch cleanup + shared-session guard, SW cache
  scope, CSP connect-src, CI invariants). **P4-QA-001** showed why runtime was required: F8/owner
  checks held (fail-closed/no upload), but the prompt UI was unreachable — fixed in `530ef2a5`.
- **Backend DB-02:** old-DB 45 and Worker-first transition now executed on p4bt, including old
  Worker refusal on migrated DB (403/no row/R2 orphan) and reversal/fallback/rollback; security
  independently reviewed evidence and lane 5/6 rerun.
- **CI-P3-03/04:** security verified pins/gates/invariants and caught two issues that were fixed
  before commit (`signed_in_` filter, CRLF invariant).
- **D-12:** security reviewed `a44e1ece` (app.slint + fab_geometry only; pre-fix fail/post-fix pass;
  gap 4.0 px) and fresh manifests (debug cleartext only).
- **Web QA3-03:** security reviewed gate notice/Retry/ToastHost and independently ran 4 focused web
  files on `cd94c160` → 26/26; QA runtime results in `QUALIFICATION_REPORT.md`.

## 3. Release-block verdict (explicit)

**HOLD.** Code is reviewable/approvable; no P0/P1/P2 security defect; P4-QA-001 is fixed with a
regression test and security reviewed. Release is blocked on non-code/remaining-evidence gates:

1. **Android:** QA post-fix signed-in pass on `530ef2a5` accepted; any unverified lanes
   (F1–F5/AND-S1/S2/reminders/process death/A↔B/F8) completed or explicitly scoped; version
   bump/signing/approval environment/tag protection; detekt disposition; physical/OEM matrix;
   G-P3-04 upgrade caveat.
2. **Backend production rollout:** owner preconditions (service key, exact pending set, backup,
   monitoring/on-call, operator rights); no hosted run.
3. **Windows:** real Windows 11/MSVC qualification + D-12 visual/DPI pass; BLOCKED.
4. **CI/supply chain:** first hosted PR/tag proves attestation/subjects, Wrangler action install,
   pinned-toolchain Windows build, staging deploy; SBOM/approval/tag protection decisions.
5. **QA/evidence:** review QA matrix/F11/QA3-01/auth/SW/backend sections and NOT RUN lanes in
   `QUALIFICATION_REPORT.md`; account-deletion E2E unloaded rerun if required.
6. **Owner decisions #1–#25** (`OWNER_DECISIONS.md`); no release is authorized by this document.

No further code changes were made after `530ef2a5`; any future fix requires its own review and
re-run of affected lanes. Evidence/archive integrity is recorded in the final response and
`evidence/README.md`.

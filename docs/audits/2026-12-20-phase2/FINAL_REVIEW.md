# Independent final review and resolution

An independent reviewer (`phase2-reviewer`) reviewed commits `9c15b795`, `17988cb1`, `efd33351`,
`ef3f8564` and `15f7bf55` read-only from HEAD `15f7bf55`, including affected source/tests, Android
JUnit XML and QA evidence. Its initial verdict was **do not ship as-is**: Android guest-adoption
findings F1–F3 were release-blocking, and DB-02 had a CI test issue and weaker legacy-path coverage.
This file records every finding and its resolution; the final verdict follows the resolutions.

## Resolution status

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| F1 | High (blocker) | Same-UID RESTORE recovery with guest rows already live fell through `cancelRestoreWithLiveSession` to discard A's armed seal and set owner Account(uid) with guest rows live — silent adoption and lost sealed work. | **Fixed** in `android-fix`: guest rows live are re-parked, the account seal is preserved, owner settles Account(uid), A's sealed work restores and the guest set is offered; tests cover complete and incomplete crash states with `recoverOnStartup("alice")`. |
| F2 | High (blocker) | `ensureReadyForSession(uid)` trusted a caller-supplied uid; a stale `SyncWorker` for B could switch ownership to B while A was signed in and expose B's rows under A. | **Fixed**: refresh/ensure refuses before any mutation when the supplied uid disagrees with the actual session; test covers stale worker caller while alice is signed in. |
| F3 | High | Sealed-vault restore ran while the sync gate was closed, so restored unsynced notes were not queued for upload; deterministic for sign-out→sign-in restore. | **Fixed**: restore is split from scheduling; restored note ids/token are scheduled once the transition settles and gate opens (import path already fenced); tests cover a gated coordinator; normal download still re-derives uploads as a backstop. |
| F4 | Medium | `GuestAdoptionBlocking` failed open before the coordinator installed its check, so widget/boot/reminder receivers in a fresh process could read live rows before recovery. | **Fixed**: Android startup requires fail-closed until the coordinator installs; pre-install blocking test added; desktop/tests without the requirement keep old default. |
| F5 | Medium | Backup export/transfer used unfenced `getAllNotesForBackup()` while the adoption gate was closed; raw rows could be exported under a failed-closed recovery. | **Fixed**: user-facing backup export/transfer refuse while the adoption gate is closed; internal vault reads stay unfenced; diagnostics/other callers reviewed. |
| F6 | Medium | Rust `live_supabase` positional-image test still called the old authenticated finalize RPC, which DB-02 revokes; local-stack `live` CI would fail. | **Fixed**: test now calls `finalize_note_attachment_put_worker` with a service-role key and verified owner (matching the Worker); workflow passes `NLK_TEST_SUPABASE_SERVICE_ROLE_KEY`; `cargo fmt --check` and `cargo check -p notelikeus-core --tests --features http --offline` pass. Live run against a stack not performed. |
| F7 | Medium | Mass replacement of direct finalize calls with a `SECURITY DEFINER` test helper meant the legacy 7/6-arg bodies were never exercised as `authenticated`/RLS after DB-02. | **Fixed**: new test in `notelikeus_attachment_worker_finalize.test.sql` temporarily restores the legacy grants inside its transaction, exercises both old arities as `authenticated` (RLS active), asserts rows, then revokes; plan 49. QA confirmed the file is **ok (49/49)** on the QA stack; the full run's 3 failures were pre-existing E2E leftover rows in `account_deletion_requests` affecting `notelikeus_account_deletion.test.sql`, not F7 (clean-reset rerun scheduled). |
| F8 | Low | Crash between settled owner write and `cancelAlarms` can leave departing account alarms/notifications armed (narrow window; stale notification may open a same-id note). | **Deferred / documented residual**. Not fixed in this pass; startup sweep/persisted departing ids is the recommended follow-up. |
| F9 | Low | `attachments-worker.yml` put the service key in job-level env and kept an unreachable optional/no-op sweep branch plus stale test. | **Fixed**: service key removed from job env, both anon + service secrets uploaded in the single redeploy step, unreachable sweep branch removed, deploy-config test updated and passing (8/8); workflow YAML valid. |
| F10 | Low | `--allow` could acknowledge any exact pending set, not only Worker-first-compatible migrations. | **Fixed**: guard now allows only `20261220000000`, `20261220010000`, `20261220020000`; guard tests 19/19 (new non-compatible test); runbook updated. |
| F11 | Low | Deleted-account reload fix: `endSessionOfDeletedAccount` swallows clearing errors and leaves loading; `clearOwner` not owner-scope guarded. | **Accepted residual**: normal path verified; clearing errors are logged and remain retryable on next trigger. Documented. |
| F12 | Low | Some Android sign-in/adoption failure texts can surface raw exception messages. | **Partially fixed**: guest/adoption and sign-out cleanup failures map to user strings; generic storage/resolve failures should be mapped in a follow-up. |

## Review-verified strengths

- DB-02 trust boundary: service-role-only RPC with `current_user` defence-in-depth, correct ACL revokes,
  shared core preserving lock order/validation/quota/provisional semantics, Worker derives owner from
  verified bearer, measures real bytes, normalises MIME, fallback only on missing RPC, fail-closed
  without key, no service-key leak.
- DB-03 race script uses real sessions, deterministic barriers and real negative controls that restore
  the patched function; DB-04 limit semantics and tests sound.
- Web D-03 is a real flow-band restructure (not an overlay/paint trick); P3 changes are covered;
  deleted-account fix is race-safe against account switches.
- AND-S2 event-keyed prompt, one-navigation guards and in-flight-discard suppression are sound with
  both red-control and green evidence.
- Android AND-G1 import copying, attachment ownership, per-account decisions, A/B isolation, sync
  gates, legacy classification and most crash recovery were verified careful outside F1–F5.

## Final reviewer verdict

The initial review blocked on F1/F2/F3. Those three, plus F4/F5/F6/F7/F9/F10, are addressed in
follow-up commits (`247cf420`, `200ae2e0`). The Android fix commit passes its focused
JVM/Robolectric suite (guest 27/27, backup exporter 9/9, targeted desktop vault/isolator/dialog/
editor) and detekt (0), and QA confirmed the F7 database test file. F8/F11/F12 residuals are
documented and non-blocking for the qualified scenarios.

**Remaining qualification gaps:** the Android consent/Import/Not now flow has still not been
exercised on a device or emulator on the post-fix build, and QA must confirm a clean-reset full
pgTAP pass (expected 47 files / 614 tests) after resetting its isolated stack. The pre-fix emulator
pass is baseline evidence only. The reviewer's release verdict is therefore lifted for code
correctness at the reviewed commits, **conditional on** those two qualification runs; Android
should not be claimed device-qualified until the emulator/device checklist passes.

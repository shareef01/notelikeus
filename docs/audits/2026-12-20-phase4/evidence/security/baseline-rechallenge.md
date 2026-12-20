# Phase 4 security review — baseline re-challenge (pre-Phase 4 code, `6ea1073e`) and working notes

Reviewer: `security-p4` (Agent 6, task-28). Read-only on product code and docs; writes only under
`docs/audits/2026-12-20-phase4/evidence/security/`. No emulator, stack, Docker, owner-DB, hosted or
production access was used by this reviewer. All checks below are static source review plus
read-only local guard/test runs with synthetic inputs (no product edits, no commits).

- Phase 3 candidate code reviewed as baseline: `0ad1445e` (Android paths identical to `ed5d4d96`;
  backend candidate `426f4e73`; Rust `377287fa`) = Phase 3 final docs HEAD `6ea1073e`.
- Earlier baselines referenced: `bcc491e2` (Phase 2 final docs; review F1–F12 origin).
- Phase 4 product edits were in progress in the shared working tree during this review; committed
  state and final SHA are recorded in `SECURITY_P4_RESULT.md`.

## 1. Commands run independently (baseline, read-only)

| Command | Result |
|---|---|
| `node --test scripts/ops/ci-workflow-invariants.test.mjs` | **24/24 pass** (`6ea1073e`) |
| `bash scripts/ops/require-migrations-applied.test.sh` | all `ok` (19 cases incl. non-Worker-first refusal) |
| `node --test scripts/ops/attachments-worker-deploy.test.mjs` | **8/8 pass** |
| `git diff --name-only bcc491e2..6ea1073e` review | Phase 3 changed files inspected (Android F8/F12, web F11/OBS-1/OBS-2/QA3-01, CI, tests) |
| `find docs/audits/2026-12-20-phase3/evidence/qa` review | Phase 3 QA report and evidence claimed by Phase 3 review exist; counts consistent with `FINAL_REVIEW.md` §7 |

No heavy Gradle/Playwright/Rust build was started at baseline while Android/QA/backend workers were
booting emulators/stacks; heavy lanes are covered by Agent 7 (QA) and implementers' evidence, and
were only inspected/verified statically by this reviewer. Where a claim rests only on evidence
produced by others, it is marked as such in `SECURITY_P4_RESULT.md`.

## 2. Re-challenge of F1–F12 (Phase 2 review findings) at baseline

| ID | Original claim | Independent check at baseline | Result |
|---|---|---|---|
| F1 | same-UID RESTORE with live guest rows re-parks guest rows, keeps account seal, settles `Account(uid)` and offers guest set | `GuestAdoptionCoordinator.cancelRestoreWithLiveSession` (`:998–1010`) detects `guestRowsAreLive` via `parked.noteCount == 0 && guestNoteCount > 0 && rows.hasLiveRows()` and delegates to `parkGuestFor`, never `vault.discard`; test evidence in Phase 3 JVM 130/130 (not rerun here) | Guard present; JVM/device re-run not repeated by this reviewer |
| F2 | stale caller uid cannot move ownership | `ensureReadyForSession` (`:293–319`) compares `sessionUidProvider()` with caller `uid` before any resolve/mutation and refuses mismatch; `syncAllowed` repeats check; `LocalCommitGate` generation/token fences at `:218–281` | Guard present and fail-closed |
| F3 | sealed-vault restore not uploaded because sync gate closed | `restoreSealedWork`/`deferredRestoredUploads` flushed by wrappers after settle (`resolve` sets `deferredRestoredUploads`, `ensureReadyForSession`/`onSignedIn` flush after `transitionInFlight` clear) | Guard present (code); runtime not rerun |
| F4 | pre-install fail-closed | `GuestAdoptionBlocking.requireInstall()` in `NotelikeusApp.onCreate`; `isBlocking()` = `check?.invoke() ?: required`, errors fail closed; boot/widget/reminder receivers call gate | Guard present; known cold-process-before-coordinator window remains same as Phase 2/3 |
| F5 | backup export/transfer fenced by adoption gate | `NoteBackupExporter:23` `GuestAdoptionBlocking.requireSettled("Backup export")`; internal vault/DAO reads remain unfenced by design | Guard present |
| F6 | Rust live test called revoked legacy finalize | Closed in Phase 3; Rust `live_supabase` evidence 6/6 + native 1/1; not rerun by this reviewer (no stack use) | Phase 3 evidence inspected; not independently rerun |
| F7 | legacy authenticated coverage | pgTAP plan 49 test exists; Phase 3 clean/dirty 47/614 evidence; not rerun by this reviewer | Evidence inspected; not independently rerun |
| F8 | stale departing-account alarms/notifications | Owner binding: `ReminderScheduler` builds `PendingIntent` identity from `ownerKey` + `noteId` (`requestCode`, data URI, `EXTRA_OWNER_KEY`) and notification tag `ownerKey:noteId`; `ReminderDeliveryGate` rejects mismatched/unbound before reading the note; `NavigationIntents` checks token + owner binding; durable `pendingAlarmCleanups` swept in `resolve` and sign-out; `MainActivity` defers internal note intents until `AppStartup.isReady` (`MainActivity:415–425`, `:547–557`); legacy unbound fail-closed caveat documented | Mechanism verified in code; see new residual P4-SEC-001 (guest reminder binding at sign-out) and Android verification of G-P3-02 fix |
| F9 | Worker deploy secret placement | Phase 3 CI review + workflow: secrets only in `deploy` job after `wrangler.toml` generation; invariant tests pass at baseline | Verified via workflow/invariants |
| F10 | Worker-first allowlist | `scripts/ops/require-migrations-applied.sh:130` allowlist exactly `20261220000000 20261220010000 20261220020000`; guard test passes; Phase 3 rehearsal gap for real 45-migration old DB was open and is Phase 4 Agent 2 scope | Guard verified; Phase 4 rehearsal pending |
| F11 | deleted-account cleanup swallowed failure / scope | `deletedAccountCleanup.ts` owner-keyed durable marker (ids/timestamps only, no content); `deletedAccountVisibility.hideDeletedAccountLocally` fail-closed hide; `accountAuth.clearDeletedAccount` owner/epoch scoped (`captureOwnerScope`, `ownerIsActive`), clears notes + pending attachments under owner, only ends session while owner active, marker cleared only on complete success; `endSessionOfDeletedAccount` dedupes per owner (`deletedCleanupInFlight`), shared-session guard via `getSession()` before `signOut({scope:'local'})`; editor flush fence checks pending marker | Mechanism verified in code; web F11 runtime evidence from Phase 3 QA; Phase 4 gate UX changes reviewed separately |
| F12 | raw Android failure text in UI | `CloudSyncController` maps known failures to localized `StringResource`s; `FailureText` tests; baseline still attached raw `Throwable` to logcat (`AppLog.warn(..., error)`), G-P3-05; Phase 4 sanitizes | Baseline residual confirmed; Phase 4 fix reviewed separately |

## 3. Re-challenge of Phase 3 security-relevant findings (baseline)

| Finding | Baseline verification | Status entering Phase 4 |
|---|---|---|
| G-P3-02 (A→B departing alarm residue) | Confirmed at baseline: `switchAccount` recorded `pendingAlarmCleanups(fromUid)` after `resolve()`'s sweep and had no sweep at its end; `resolve`/`recoverRestore`/`finishRestoreForOtherAccount` returns lacked sweep/reconcile. Delivery/navigation gates still fail closed. | Open; Phase 4 Agent 1 added `finishTransition` (reviewed in `SECURITY_P4_RESULT.md`) |
| G-P3-03 / QA3-03 (gate notice invisible; no gate Retry; duplicate toast) | Confirmed at baseline: `ToastHost` mounted only in `MainScreen`; `retryPendingDeletedAccountCleanups` showed toast and `runEndSessionOfDeletedAccount` showed the success toast too (duplicate possible); gate had no notice/Retry | Open; Phase 4 Agent 3 changes reviewed in `SECURITY_P4_RESULT.md` |
| G-P3-04 (legacy unbound reminders fail closed) | Mechanism confirmed: `alarmOwnerAllowed` rejects null/mismatched owner once binding active; `ReminderReceiver` catch shows local notification only when allowed; `NavigationIntents` rejects unbound; upgrade caveat documented. No Phase 4 change to semantics authorized. | Residual; must stay documented in release notes/owner decision |
| G-P3-05 (raw Throwable in logcat) | Confirmed at baseline for `CloudSyncController` F12 paths (`error` attached to `AppLog.warn`; `AppLog` forwards `java.util.logging` with throwable). Other diagnostic paths (reminder gate read failure, attachment key recovery, sync manager) also attach raw throwables; not F12 UI paths. | Addressed for F12 in Phase 4 (reviewed) |
| QA3-02 (debug cleartext tooling) | Confirmed: no debug source set/network security config at baseline; debug APK cannot reach local HTTP stack; release uses HTTPS. | Addressed in Phase 4 `androidApp/src/debug/` (reviewed) |
| CI-P3-03 (Wrangler unpinned) | Confirmed at baseline: no wrangler in manifests/locks; 4 `wrangler-action` uses without `wranglerVersion`; `npx wrangler` in workflows/scripts; action default pins a default Wrangler version only by its own default. | Open; Phase 4 Agent 5 changes reviewed |
| CI-P3-04 (Rust release not gated; toolchain floats) | Confirmed at baseline: `desktop-rust.yml` `release` has no `needs`; `test`/`audit` check out default ref; all four Rust jobs install floating `stable`; no `rust-toolchain.toml`. | Open; Phase 4 Agent 5 changes reviewed |
| CI-P3-10 (Phase 2 historical local stack key in logs) | Confirmed historical files remain in Phase 2 evidence; Phase 3 evidence clean. Phase 4 must not copy/reprint them or add new local stack secrets to evidence. | Scan performed on Phase 4 materials (see `SECURITY_P4_RESULT.md`) |
| Backend old-DB/Worker-first gap | Phase 3 evidence honest: clean 45-migration old DB + real `migration up` Worker-first not run; DB-02 ACL/trust verified via reversed-DB lanes; migration files 20261220000000/010000/020000 reviewed as additive and comments match ACL/trust design; allowlist exact. | Phase 4 Agent 2 rehearsal; security review of evidence/claims when delivered |
| Historical Phase 2 local-only key | Disposed local stack; no production credential; Phase 2 logs immutable. | No new exposure found in Phase 4 at time of writing; scan recorded |

## 4. Cross-cutting checks (baseline)

- **Tenant isolation / RLS:** DB-02 migrations reviewed: Worker RPC/service-role only (`current_user` gate), trusted RPC delegates to `notelikeus_internal` core with `SECURITY INVOKER`, `search_path=public`, authenticated may only finalize own `auth.uid()`, lock order `note_sync_write` then `note_attachment_quota`, terminal/tombstone gates; `pull_changes` owner-filtered + NL003 fence; ACL evidence in Phase 3 (authenticated/anon EXECUTE revoked). Not rerun against a DB by this reviewer.
- **Attachment authorization:** Worker resolves user from Supabase `/auth/v1/user` bearer token; object key constructed from verified `userId`; DB precheck/claim/terminal gates; CORS allowlists localhost, Pages project hosts and staged origins only; no cross-owner object path possible (`isAttachmentObjectKeyForOwner`). Not rerun.
- **Secret handling:** baseline workflows pin actions; no `pull_request_target`; invariant test 24/24; `.gitignore` covers `.env`, keystores, wrangler.toml; only public local demo anon key and placeholders tracked. Secret scan of Phase 4 evidence recorded separately.
- **Web SW caches:** `sw.ts` precaches app shell/fonts only; runtime caches are fonts and reminder schedule (note ids/fireAt; notification title/body are fixed strings — no note content in notification payloads); no API/response caching; hydration loads from IndexedDB; CSP/`verifyPagesArtifacts` pin connect-src to configured Supabase/Worker hosts. Owner-scoped IndexedDB namespaces; pending deleted-account marker stores ids/timestamps only.
- **Web deep link / notification cross-account:** `notificationclick` navigates to `/?note=<noteId>` and the App `?note=` effect calls `openNote(noteId)` with no owner binding; posted notifications are not dismissed on sign-out/account switch. Reported as P4-SEC-002 (pre-existing, Low).
- **Android at-rest crypto:** SQLCipher passphrase in AES-GCM file with AndroidKeyStore key (`DatabaseKeyManager`, `PassphraseKeyStore`); session in AES-GCM Keystore file (`AndroidSupabaseSessionPersistence`); backup/transfer rules exclude database, attachments, passphrase, sync state (and `allowBackup=false` already disables backup); fail-closed start-over preserves old files; attachment key ring; reviewed, no Phase 4 changes expected. Full device tests not run by this reviewer.
- **Rust at-rest crypto:** AES-256-GCM with per-install data key wrapped by Windows DPAPI current user (`CryptProtectData`/`CryptUnprotectData`, `CRYPTPROTECT_UI_FORBIDDEN`), owner AAD binding, nonce random 12 bytes, key/plaintext wiped on drop; `PlaintextKeyProtectorForTests` test-only. Windows DPAPI path not runtime-verified by this reviewer (Linux host; Windows remains BLOCKED).
- **Debug/release isolation (baseline):** main manifest has no cleartext/network-security config; no debug source set existed. Phase 4 adds `androidApp/src/debug/`.

## 5. Candidate findings from baseline review (confirmed/refined against Phase 4 tree)

1. **P4-SEC-001 (candidate, pre-existing F8-adjacent):** restored guest reminders armed after sign-out while `liveOwner` still names the departing account, so the delivery gate rejects them until the next reconcile/launch; existing `sign-out binds guest reminders to guest...` test does not capture owner binding. Detailed in `SECURITY_P4_RESULT.md`.
2. **P4-SEC-002 (candidate, pre-existing):** web reminder notification click carries only `noteId`, no owner binding; stale posted notifications survive sign-out/account switch and clicking opens the current owner's same-id note. Detailed in `SECURITY_P4_RESULT.md`.

(Details, severity and verdicts are finalized in `SECURITY_P4_RESULT.md` after the Phase 4 diff review.)

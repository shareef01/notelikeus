# Audit ledger

MERGED: `0f95355f` on main (tree = approved `ee1ef3d9`), PR #604. Main CI green (1 flaky, mobile-safari rich-text). Web DEPLOYED 2026-12-14T22:49Z (Pages `bb34789e`, IndexedDB 3, roll forward only). Released without a backup by owner decision. Guest smoke test passed on production; upgrade and signed-in tests open (RELEASE_CHECKLIST.md).
IDs `NLK-nn` here are this audit's backlog, not the NLK ids of docs/audits/2026-12-03. `NEW-nn` were found on the way.

## Fixed (VERIFIED = a test or check fails without the fix, or shows the behaviour)

| ID | Sev | Status | Defect → fix | Where |
|---|---|---|---|---|
| NEW-02 | P0 | VERIFIED | Kotlin: with a wipe unanswered, the next download reconciled the emptied cloud over the kept notes (deletes them once the cloud holds any note) → blocked stays blocked | `data/sync/NoteSyncEngine.kt` `observeWipeGeneration`; `CloudWipeGenerationFenceTest` |
| NEW-03 | P1 | VERIFIED | Kotlin: `uploadNote`, `uploadAllNotes`, `reconcileUploads` read the new wipe generation then wrote with it → `requireNoUnansweredWipe` | same |
| NEW-04 | P1 | VERIFIED | Web: a pull moved base revisions before the store showed the rows; a failure or an edit in between overwrote the other device → publish the applied page first | `supabaseSyncEngine.ts`, `supabaseRemoteNotesDataSource.ts`; `pullPublishesPage.test.ts` |
| NEW-05 | P1 | VERIFIED | Web: a second tab wrote its stale copy over newer words → BroadcastChannel refresh (ids only) + tombstone rehydrate | `lib/local/crossTabNotes.ts`; `e2e/two-tabs.spec.ts` |
| NLK-06 (Android) | P0 | VERIFIED (unit + emulator API 37) | Decrypt errors, a missing alias, a missing passphrase file or an unopenable DB could replace key material or set the DB aside on their own → the DB stays locked, nothing changes; only a confirmed "Start over" renames the old files. The 3-launch/60 s reset of the first pass is gone | `DatabaseKeyManager.kt`, `PlaintextDatabaseMigrator.kt`, `DatabaseLockedScreen.kt`; `DatabaseKeyManagerRecoveryTest`, `…DeviceTest`, `PlaintextDatabaseMigratorTest` |
| NEW-10 | P0 | VERIFIED | Desktop JVM: missing key file over an encrypted DB minted a new key → refused | `DesktopDatabaseKeyManager.kt`; `DesktopDatabaseKeyManagerTest` |
| NEW-11 | P0 | VERIFIED | Kotlin: wipe generation was persisted before the block; a death between them lost the block → block first | `NoteSyncEngine.kt`; `CloudWipeGenerationFenceTest` |
| NEW-12 | P1 | VERIFIED | Web: two tabs, same note: editor forked only on a newer server stamp; pin/colour/label wrote the in-memory copy → both compare with IndexedDB | `editorConflict.ts`, `rebaseOnStored.ts`; `crossTabNotes.test.ts`, `e2e/two-tabs.spec.ts` |
| NEW-14 | P0 | VERIFIED | Web: two tabs writing one note between read and write lost one side (16 of 18 forced-interleaving cases failed) → compare-and-write in one `readwrite` transaction; conflicting words become a copy; deletions leave a marker | `writeNotesAtomically`, `rebaseOnStored.ts`; `concurrentWrites.test.ts` |
| NEW-18 | P0 | VERIFIED | Web: a newer cloud copy on screen could overwrite or delete another tab's unsent words; an older snapshot mirror replaced a newer row; import/adoption could overwrite a taken id; conflict copies used unreserved ids | `syncWriteSafety.test.ts`, `pendingPushes.conflictRemoval.test.ts` |
| NEW-19 | P0 | VERIFIED (unit + emulator) | Android: an interrupted or partly failed "Start over" separated the DB from its -wal → intent marker resumed at launch; moves are all-or-none | `DatabaseKeyManager.kt`; `…RecoveryTest`, `…DeviceTest` |
| NEW-20 | P1 | VERIFIED | Desktop JVM: a DB that was only locked was renamed aside; DB moved before its -wal → passing errors leave it; all-or-none | `DesktopPlaintextDatabaseMigrator.kt`; `DesktopDatabaseKeyManagerTest` |
| NEW-21 | P0 | VERIFIED (Chromium, real HEAD build) | A tab on the released build overwrote newer words → IndexedDB version 3 shuts it out; its draft stays on screen. Rollback must keep 3 | `constants.ts`, `idb.ts`; `idb.releasedClient.test.ts` |
| NEW-22 | P1 | VERIFIED | A stale pin/colour/label write restored a removed image → durable `meta.removedImages` | `rebaseOnStored.ts`, `attachmentSyncService.ts`; `removedImages.test.ts` |
| NEW-23 | P1 | VERIFIED | Retried conflict made a second copy → identical copy reused | `findConflictedCopy` |
| NEW-24 | P2 | VERIFIED | Refused stale delete blamed the connection → says what changed | `runNoteAction.ts`; `staleDeleteNotice.test.ts` |
| NEW-25 | P0 | VERIFIED (unit + emulator) | Android: a surviving "Start over" marker made the next launch overwrite the preserved database; truncated name acted on; failed rollback forgotten | `DatabaseKeyManager.completeStartOver` |
| NEW-26 | P1 | VERIFIED | Web: a removal recorded mid-save was undone and its record erased | `ifUnchanged`; `removedImages.test.ts` |
| NEW-27 | P1 | VERIFIED | Web: a listing older than a commit recorded a live image as removed | `recordUnlisted`; `removedImages.test.ts` |
| NEW-28 | — | DISPROVED (normal flow) | Candidate update reloading a released dirty tab; exceptional hard-reload case documented | `check:mixed-version`; runbook §6.1 |
| NEW-29 | P2 | VERIFIED (found by PR CI) | A stale editor that only pinned forked a copy of its old words → merged, editor shows the newer words (commit ee1ef3d9) | `editorConflict.ts`; `editorConflict.test.ts`, `e2e/two-tabs.spec.ts` |
| NEW-13 | P2 | VERIFIED | Web: update reload treated a failed save as settled → stays pending | `useNoteEditor.ts`; `…pendingSaves.test.tsx` |
| NEW-08 | P3 | VERIFIED | Web: a blocked IDB open leaked its later connection → closed | `idb.ts`; `idb.blockedOpen.test.ts` |
| NEW-06 | P2 | VERIFIED | Kotlin: a marked recommit pushed old content on a newer base → `safeToRecommit` | `NoteSyncEngine.kt`; `DeferredUploadCommitTest` |
| NLK-16 | P1 | VERIFIED (Chromium) | New service worker never activated while a tab was open (`autoUpdate` + injectManifest) → `prompt` + `onNeedReload` | `web/vite.config.ts`, `main.tsx` |
| NLK-13 | P2 | VERIFIED | A sync message to a restarted worker dropped overdue reminders → load and fire first | `swReminderManager.ts` |
| NLK-11 | P1 | VERIFIED | Divergence was NEW-02/03/04/06. Rust checked: keeps refusing while blocked (`sync.rs` `sync`, `push_only`, `pull`) | - |
| NLK-18 | P2 | FIXED (docs), unrehearsed | No DB/R2 backup or restore procedure → `docs/DEPLOYMENT_RUNBOOK.md` §12 | - |
| NEW-01 | P3 | FIXED, check after deploy | Live `/sw.js` sent `immutable, no-cache` → detach in `web/public/_headers` (syntax per Cloudflare docs) | - |

## Closed without change

| ID | Status | Reason (evidence in REVIEW_PACKET) |
|---|---|---|
| NLK-01 | FALSE_POSITIVE (disproven) | Every revision allocator takes the per-owner lock first (checked in the live local schema) |
| NLK-02 | FALSE_POSITIVE | Payload text is generic (`swReminderPayload.ts`) |
| NLK-03 | ACCEPTED TRADEOFF | Limiter fails open by design; production binding not verifiable from here |
| NLK-07 | ACCEPTED TRADEOFF | Size, ownership and hash are enforced; image content is not sniffed |
| NLK-12 | FALSE_POSITIVE | Playwright projects for four engines; physical iOS uncovered |
| NLK-14 | FALSE_POSITIVE | SHA-pinned actions, gated production deploys |
| NLK-15 | FALSE_POSITIVE | Bearer auth, no credentialed CORS (SEC-08) |

## Open (P3, not changed)

- NLK-04: `PRIVACY_POLICY.md` readable-fields list omits labels, reminder times, filters, recent searches. Owner's text to approve.
- NLK-05: export screens do not say the file is unencrypted (privacy dialog does).
- NLK-08: an upload losing to a note delete or quota leaves an unreferenced R2 object; sweep only reports it.
- NLK-09: tombstones never pruned; pruning needs a minimum-cursor protocol.
- NLK-10: snapshot paging retries 3 times with no backoff (all clients).
- NEW-07: `clear_note_tombstone` takes no lock, emits no revision, callable by any signed-in user for own rows; no client caller found. Revoking could break old clients.
- NEW-15: desktop JVM still renames aside, without asking, a DB that reports not-a-database or corrupt under a readable key.
- NEW-16: reminder delivery is at-most-once: a rejected or interrupted `showNotification` is not retried (tested design).
- NEW-17: an old tab whose DB a newer build upgraded cannot save until reloaded; chunk cleanup can affect tabs not yet reloaded.
- NEW-09: after a session is revoked while closed, the old account's generic reminders still fire.

## Post-production qualification (2026-12-15)

| ID | Sev | Status | Item |
|---|---|---|---|
| NEW-30 | P1 | DEPLOYED `c6200a5e`; live signed-in check pending | Web: note with an image before first push never synced → created first, then upload. `c21bab71` on `fix/new-note-image-sync`; `pendingPushes.newNoteImage.test.ts`; `qualify/newnote-image.mjs`, `rescue.mjs` (stuck notes sync after update) |
| NEW-31 | P2 | OBSERVED (code), deliberate | Compose desktop (source only): schema 13→14 marks existing libraries; startup refuses, no recovery UI |
| — | P3 | FLAKY | mobile-safari `rich-text.spec.ts` toolbar Enter/Space, passed on retry |

## Android 2.10.0 qualification (2026-12-15)

| ID | Sev | Status | Item |
|---|---|---|---|
| NEW-32 | P1 | FIXED `7fb9582a`, merged `a40425cd` (#606) | Android: an image shared into the app was read and dropped; no note opened (since at least 2.9.0) |
| — | P3 | OBSERVED | Inexact reminder fallback can be up to ~45 min late for a 1-hour reminder |
| — | P3 | FLAKY | `nlk-native` UI test: temp-dir cleanup failed once |

Owner: existing data loss is an accepted release risk (no destructive recovery added). Verdict **GO**; details in RELEASE_CHECKLIST.md.

#606: head `0e1c4dc8` 49/49 run checks passed; merged by owner 2026-12-15. One earlier Desktop build failure was a
Gradle plugin download error that passed on retry. Not tagged or published.

## Tests

Upgrade and two-client checks passed locally (RELEASE_CHECKLIST.md). Outstanding: live signed-in checks, physical devices, iOS.

## Next

1. Owner: live signed-in check of a new note with an image on two devices.
2. Owner: live signed-in and upgrade checks; review local branches `test/in-flight-typing-on-main`, `chore/release-2.10.0`.
3. Android: check the NEW-30 analogue, then the physical upgrade test; only then tag.
4. Backlog: P1 NEW-07, NEW-15. P2 NLK-18 (backups deferred by owner), NLK-08, NLK-05, NEW-09, NEW-31. P3 unchanged.

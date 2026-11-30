# Sync and data integrity audit

Follows `PRODUCT_POLISH_AUDIT.md` §7, which listed sync and data integrity as the top unaddressed item.
This pass checked the twelve scenarios below against the code of the three primary clients: Windows
(Rust: `notelikeus-core`, `notelikeus-app`, `nlk-native`), Android (Kotlin/Compose: `composeApp`) and
the web PWA (`web/src/lib/{sync,local,supabase}`, `useNoteEditor.ts`). Where practical it reproduced
them with tests. It builds on the existing durability and contract suites and does not duplicate them.

Severity: **P0** data loss or corruption · **P1** major functional failure · **P2** wrong but
recoverable behaviour, or a parity gap with no loss · **P3** polish or hardening.

No production data or accounts were touched. Every test uses temp directories, in-memory transports or
fakes. Local Supabase was not available (Docker Desktop's engine was not running), so the end-to-end
suite was **not run**; see §4.

---

## 1. Findings

| ID | Sev | Platform | File | Root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| SDI-01 | **P0** | Windows | `notelikeus-app/src/service.rs` (`update`, `update_checklist_note`), `nlk-native/src/controller.rs` (`save_editor`) | **A sync that landed while the editor held an unsaved draft let the next autosave write the draft over another device's edit.** The editor keeps its words in the window and autosaves 400 ms after typing stops. Sync runs on a worker, and `pull` can replace the stored note (another device's edit, `accept_cloud`) or delete it (`apply_inbound_tombstone`). `save_editor` then called `update(id, title, body)`, which knows nothing of the version the draft was typed on. It overwrote the newer words and queued them against the **newer** revision, so the server's revision check passed and the other device's edit was gone without a conflicted copy. If the note had been deleted, the save failed with "That note no longer exists." and the words existed only in the window. Web (`lib/notes/editorConflict.ts`, `decideEditorSave`) and Android (`EditorViewModel`, the `authoredContentEqual` check before saving) already guard this; Windows did not. | Note synced at revision 1 and open in the editor. Type a line. Before the autosave fires, a sync pulls revision 2 from another device. The autosave writes the draft over revision 2 and pushes it with base 2. | The editor records the words its draft was built on (`Editing.base`, set on open, reload, save and checklist/text conversion). `NotesService::save_draft(id, base, draft, is_checklist)` compares the stored note's words (title, body, checklist) against the base. If they are unchanged, or already equal to the draft, it saves normally. If they changed, or the note is gone, the draft is saved as a new `(conflicted copy)` (via `conflict::conflicted_copy_of`, the same rule sync uses) and the editor moves onto the copy with a toast. A note deleted elsewhere with nothing typed since closes the editor (`DraftSaved::Gone`), so the delete is not undone. Colour, pin and label changes from the pull are not words, so they do not fork. | `notelikeus-app` unit tests `a_draft_typed_before_a_pull_keeps_both_versions`, `a_draft_on_an_unchanged_note_is_an_ordinary_save`, `a_draft_of_a_note_deleted_elsewhere_survives_as_a_copy` and `a_checklist_draft_follows_the_same_rule`. The changes arrive through a real `sync::pull_only` over a fake transport. **Negative controls in the tests:** the old `update` path overwrites revision 2 and queues base 2, and refuses the deleted note. The UI test `a_sync_under_an_open_draft_keeps_both_versions` (`nlk-native/tests/ui.rs`) drives the window's autosave. **UI negative control:** with the controller passing the stored words as the base (the old behaviour), it fails at `ui.rs:381` (no conflict toast; the draft overwrote the other version). | **Fixed** |
| SDI-02 | P2 | Windows | `nlk-native/src/controller/account.rs` (`synced`) | An autosave that came due while a sync held the notes was refused ("Sync is finishing…"). Its single-shot timer did not retry, and `synced` only reloaded clean editors. So a draft could stay unsaved after the sync until the next keystroke or close. Killing the app in that window lost the last burst of typing. | Type, stop typing while a slow sync runs, then kill the process after the sync finishes. | `synced` saves a dirty draft as soon as the sync releases the notes. This is safe because of SDI-01: if the sync changed or deleted the note, the draft becomes a copy. | Code review. The headless test harness runs jobs inline, so a sync never visibly holds the notes. The save path itself is covered by the SDI-01 tests. | **Fixed** |
| SDI-03 | P2 | All three | Rust `notelikeus-core/src/sync.rs` (`push_one`, `apply_inbound_note`); Kotlin `NoteSyncEngine` download resolution; web `lib/supabase/pendingPushes.ts` (`flushOne`) | **Flag changes made on two devices were not merged.** No client recorded the version it and the cloud last agreed on, so a conflict could not tell which side changed what. The result depended on the client. Rust and Kotlin accepted the cloud's version whenever the words matched, so a pin, colour, archive, trash or reminder change made here was dropped. The web compared flags as well as words (`notesUserContentEqual`), so the same conflict produced a **conflicted copy**. On every client, a flag changed on one device and an edit made on another also produced a copy, holding the old words. | Device A pins a note while device B archives it, both offline; A syncs second. Before: A's pin was lost (Rust, Kotlin), or A got a copy (web). Pin on A plus an edit on B: a copy on every client. | Each client now records a **synced base**: the digest of the words (the existing cyrb53 `authoredContentDigest`) and the five flags, for the version this device and the cloud last agreed on. Rust: `LocalState.synced_bases`, `#[serde(default)]`. Kotlin: `NoteSyncStateStore.syncedBaseById`, kept beside `syncedTimestampById` in SharedPreferences, the desktop DataStore and the sign-out vault, with no Room change. Web: on the pending-push marker (`PendingPush.base`), taken from the stored row when the first unconfirmed edit is made. On a conflict, `mergeWithCloud` (the same rule in all three) takes the words from whichever side changed them and forks only when both changed them differently. It takes each flag from the side that changed it, and this device's value when both did. A merge is written over the cloud's revision and uploaded. Without a base (state from an older build) the old rule stands. Additive only: older state, markers and vaults load unchanged. | Six new cases in `contracts/sync/scenarios.json` (new change kinds `pin`, `archive`, `color`; flags printed after the checklist only when set, so existing cases are unchanged), run by Rust (both orders), web (both orders) and Kotlin. **Negative controls:** against the unchanged engines, the same four cases fail on all three clients: pin + archive, flag + edit elsewhere, edit + flag elsewhere, and both changed a colour. Unit tests: Rust `conflict::merge_tests` and `store.rs::state_written_before_synced_bases_still_opens`; web `lib/notes/flagMerge.test.ts` (rule and marker base); Kotlin `FlagMergeTest` (rule, base encoding, old vault) and `DesktopNoteSyncStateStoreTest` (bases survive a reload). Suites: Rust core, app and native 150 passed; web 1567 passed (type check and lint clean); Android unit 826 and desktop 1088 passed. | **Fixed** |
| SDI-04 | P3 | Windows | `notelikeus-app/src/service.rs` `save_draft` | A copy made by the editor (SDI-01) carried no pictures; they stayed on the original. The copy looked incomplete, and deleting the original later took the pictures with it. Web's editor fork carries the pictures (`withPendingAttachments`), and a sync fork on Windows clones them (`clone_forked_conflict_images`). | Add a picture to a note, then trigger SDI-01. | The picture-cloning loop is now a per-note helper, `copy_images_onto`, used by both sync forks and editor forks. The copy gets its own staged copy of each picture this device still holds the bytes of, under a fresh attachment id; ids are immutable and never shared. It uploads with the copy. A placed picture keeps its position: the placement is rebased from the draft's base text (or the stored text) onto the copy's text, and stays unplaced if it no longer fits. If the copy's save fails, its freshly staged bytes are removed. The original's pictures are untouched. Limit: when the original was deleted elsewhere and the same sync already pruned its pictures, the copy has only the words, because no bytes are left on this device. | `an_editor_copy_keeps_the_pictures_with_their_place_in_the_text` (new id, pending, bytes readable after a restart, offset 8 → 9 when a line is added after it, original unchanged) and `an_editor_copy_of_a_note_deleted_elsewhere_keeps_the_pictures_still_here`. **Negative control:** with the copy step disabled in `save_draft`, both fail ("the copy has the picture too", left: 0). The existing sync-fork behaviour is unchanged, and the `notelikeus-app` tests pass. | **Fixed** |
| SDI-05 | P3 | Windows | `notelikeus-app/src/service.rs` `sync_now` | If a sync's push succeeded partly, the token was then refused, and the refresh failed with a **network** error, the run returned through `?` before its final save. Any other early return after progress did the same, for example an attachments client that could not be built. The confirmed progress (revisions, cleared queue entries) stayed only in memory until the next save. If the process died, the next sync re-pushed those edits. The server answers each with a conflict holding the same words, so this converged without loss or duplicates, but wasted work and left the queue wrong on disk. | A local fake Supabase: the first push is applied, the second gets 401, and the token refresh drops the connection. Reload the store from disk. | `sync_now` is now a wrapper around `sync_once`: when the run fails it saves the open account's state before returning the run's own error. After an ended session has signed out, the open store is the guest's and that save is harmless. | `a_refresh_that_fails_mid_sync_keeps_the_confirmed_pushes_on_disk` (`notelikeus-app`; HTTP fake on 127.0.0.1): after reopening, the first note has revision 7 and is not queued, and the second is still queued. **Negative control:** without the new save, it fails ("the cloud's revision is on disk", left: None). | **Fixed** |
| SDI-06 | P3 | Windows | `notelikeus-app/src/service.rs` `signed_in` | Signing in on Windows does not adopt guest notes into the account; web (`adoptGuestNotes.ts`) and Android do. Guest notes stay intact under `__guest__` and come back on sign-out, so nothing is lost or leaked. | Sign in with guest notes present. | Not changed: a parity feature, not an integrity defect. | `service.rs` test asserting "guest notes are not merged into the account" | By design (parity gap) |

Checked and found sound (code review; tests named in §3):

- **Windows store** (`notelikeus-core/src/store.rs`). Each save writes a sealed temp file, rotates the
  current file to `.prev` and renames into place. On load, a damaged current file is quarantined
  (`.corrupt-<ms>`) and `.prev` is used. The store never falls back to an empty library while an
  unreadable file exists. A failed save restores the in-memory state (`commit`), and the editor keeps
  its draft ("Not saved: …").
- **Windows backup import**. The whole document is validated (size, depth, version, arrays, limits)
  before the store is touched. It is committed once and rolled back on failure. Imports are additive
  with new ids, so a duplicate import is two copies by design, as documented in `BACKEND_ARCHITECTURE.md`.
- **Account isolation on Windows**. Sync, sign-in, sign-out and account deletion all run on the
  single notes worker (`with_notes_in_background`), so they cannot interleave. `sync_now` refuses a
  state whose owner differs from the session. A refresh that returns a different user signs out
  instead of continuing.
- **Web**. `decideEditorSave` (draft vs. pulled edit). `flushOne` turns a tombstoned row that holds an
  unsynced edit into a copy (`keepBothVersions`). The PWA update waits for editor saves to settle
  (`whenEditorSavesSettled` in `main.tsx`) before it reloads.

---

## 2. Changed files

| File | Purpose |
|---|---|
| `desktop-rust/crates/notelikeus-app/src/service.rs` | `DraftBase`, `DraftSaved`, `NotesService::save_draft`, `copy_images_onto` (shared by sync and editor forks, SDI-04), and the SDI-01 and SDI-04 unit tests (fake pull transport) |
| `desktop-rust/crates/notelikeus-app/src/lib.rs` | Re-exports `DraftBase` and `DraftSaved` |
| `desktop-rust/crates/nlk-native/src/controller.rs` | `Editing.base`. `save_editor` goes through `save_draft` and handles a fork or a note that is gone. `with_service_for_tests` |
| `desktop-rust/crates/nlk-native/src/controller/account.rs` | `synced` saves a dirty draft (SDI-02) |
| `desktop-rust/crates/nlk-native/tests/ui.rs` | `a_sync_under_an_open_draft_keeps_both_versions` |

There are no data-format, schema or protocol changes, so no migration is needed. Copies are ordinary
new notes.

---

## 3. Scenario matrix

**V** = verified in this pass (test named) · **C** = covered by existing tests (named) · **U** =
unverified · **B** = blocked.

| Scenario | Windows (Rust) | Android | Web |
|---|---|---|---|
| Two devices edit the same note (revisions, conflict copies) | **V** `contracts/sync/scenarios.json` flag cases (SDI-03), **V** SDI-01 tests (draft vs. pulled edit); **C** `sync_scenarios.rs::concurrent_edits_keep_both_versions_on_both_devices`, `shared_sync_scenarios_reach_their_end_states_in_both_orders` | **V** `SyncScenariosContractTest` flag cases, `FlagMergeTest` (SDI-03); **C** `ConcurrentEditPreservationTest`, `SyncScenariosContractTest`, `EditorViewModelTest` (conflicted-copy save) | **V** `syncScenarios.contract.test.ts` flag cases, `flagMerge.test.ts` (SDI-03); **C** `multiClientConflictScenarios.test.ts`, `syncScenarios.contract.test.ts`, `editorConflict` via `useNoteEditor` (no dedicated `decideEditorSave` unit test found) |
| Offline edits, then reconnect | **C** `a_note_created_offline_uploads_on_reconnect`, `repeating_a_sync_changes_nothing` | **C** `UnsyncedWorkTest`, `NoteSyncEngineTest` | **C** `offlineEditDurability.test.ts` |
| Deleted on one device, pending edits on another (no resurrection) | **V** `a_draft_of_a_note_deleted_elsewhere_survives_as_a_copy` (tombstone stays); **C** `an_offline_edit_of_a_note_deleted_elsewhere_survives_as_a_copy`, `a_pulled_tombstone_does_not_drop_a_pending_edit`, `a_delete_loses_to_a_newer_edit_made_elsewhere` | **C** `VerifiedDeleteTest`, `SyncInvariantTest`, `RestoreRevisionFenceTest` | **C** `offlineDeletionDurability.test.ts`, `supabaseDeleteConflictConvergence.test.ts`, `supabaseDeleteRevisionAuthority.test.ts` |
| App killed during a pending save | **C** `store.rs::a_damaged_current_file_falls_back_to_the_previous_version`, `corrupt_current_file_is_quarantined_before_fallback`; SDI-02 (code review) | **C** `EditorLocalSaveTest`, `SyncInvariantTest` (chaos harness) | **C** `pendingEditorSaves.test.ts`, `useNoteEditor.pendingSaves.test.tsx` |
| Network drops mid-sync | **C** `a_lost_reply_is_retried_without_a_duplicate`, `a_push_never_moves_the_pull_cursor`; **V** `a_refresh_that_fails_mid_sync_keeps_the_confirmed_pushes_on_disk` (SDI-05) | **C** `SyncInvariantTest` (chaos harness), `TruncatedCloudSnapshotTest` | **C** `pagedSnapshot.test.ts` (inconsistent pages re-read), `offlineEditDurability.test.ts`; a failure injected mid-push is **U** |
| Auth expires; account switch while a request is pending (no leakage) | **C** single notes worker plus owner check (code review); `store.rs::one_accounts_file_does_not_open_as_another_account`; `live_supabase.rs` needs local Supabase (**B**) | **C** `SupabaseSessionRefreshIsolationTest`, `CloudSyncControllerIdentityCheckTest`, `NoteSyncEngineRemoteIdentityF1Test`, `LocalAccountIsolatorTest` | **C** `ownerSession.test.ts`, `supabaseSubscribeGeneration.test.ts`, `ownerClearAtomicity.test.ts`, `supabaseRevisionConflictPrivacy.test.ts` |
| Picture uploaded, then note deleted (ownership, cleanup) | **V** SDI-04 tests (pictures follow an editor copy); **C** `attachments.rs` unit tests, `attachment_blobs_reject_traversal_segments`; server sweep is **B** (local Supabase) | **C** `AttachmentDeletionMatrixTest`, `AttachmentOrphanIsolationFenceTest`, `AttachmentDeleteRemoteIdentityFenceTest` | **C** `removedAttachmentCleanup.test.ts`, `pendingAttachmentDurability.test.ts`, `pendingPushes.attachments.test.ts` |
| Backup restore into a clean install; duplicate imports; malformed backups | **C** `tests/contracts.rs` (v3/v4 vectors), `service/backup.rs` validation (code review) | **C** `NoteBackupImporterTest`, `BackupBundleCodecTest`, `BackupBundleTransferTest`, `BundleImportHeapTest` | **C** `importBackup.test.ts`, `jsonNesting.test.ts`, `backupBundle.test.ts`, `commitImportedNotes.test.ts`; e2e `backup-import.spec.ts` **B** |
| Storage exhaustion; corrupt local state | **C** `ui.rs::failed_local_write_keeps_the_note_open_until_it_can_be_saved`, `store.rs` corruption tests | **U** (no SQLCipher corruption or disk-full test found; `DatabaseMigrationsTest` covers schema upgrades only) | **C** `idbRecovery.test.ts`, `unreadableNotePartialLoad.test.ts`; quota error **U** |
| Clock skew between devices | **C** `tests/contracts.rs` (`inbound-resolution.json`: exact baseline, server stamps outrank client clocks) | **C** `NoteSyncEngineTest` skew cases | **C** `shouldUploadOverRemote.test.ts`, `mergeRemoteNotes.test.ts` |
| App updates during active editing | **U** (installer replaces the binary; window close saves first) | **U** (Play update kills the process; covered by the save path) | **C** `whenEditorSavesSettled` gate, `pendingEditorSaves.test.ts` |
| Guest-to-account migration; sign-out with unsynced changes | **C** guest kept separate (SDI-06); sign-out keeps the sealed account store (`service.rs` sign-out tests) | **C** `AttachmentDeleteGuestAdoptionIdentityTest`, `CloudSyncControllerSignOutTest`, `AndroidSyncManagerSignOutTest` | **C** `adoptGuestNotes.test.ts`, `guestAdoptionCleanup.test.ts`, `useGuestLocalNotesBootstrap.test.ts` |

Android was not exercised on a device in this pass: the change is Windows-only. The user's Pixel 7
was not touched.

---

## 4. Test runs

| Suite | Result |
|---|---|
| `cargo test --workspace` (`desktop-rust`) | Passed: 142 tests, 0 failures; after SDI-04, `-p notelikeus-core -p notelikeus-app -p nlk-native` passed again (34 app tests) (`live_supabase.rs` needs a local stack and asserts nothing without one) |
| `./gradlew :composeApp:testDebugUnitTest --rerun` | Passed: 105 test classes, 820 tests, 0 failures (no Android code changed) |
| `npm test` (`web`) | 191 files, 1549 tests passed |
| `npm run test:e2e` | **Blocked**: local Supabase unavailable (the Docker Desktop engine pipe is missing), so it was not run |
| `cargo fmt --check` | Clean |

Gradle under Git Bash failed with "Unable to establish loopback connection" (an environment problem).
It was run through `gradlew.bat` in PowerShell instead.

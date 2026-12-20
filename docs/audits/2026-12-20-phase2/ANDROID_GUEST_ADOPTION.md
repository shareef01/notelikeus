# AND-G1 / AND-S1: Android guest adoption and sign-out cleanup

Commit `efd33351` implements the `docs/GUEST_ADOPTION.md` contract on Android and makes a failed
post-session sign-out cleanup explicit. This document records the state machine, failure/recovery
boundaries, test evidence and limits. Device runtime results are summarised in §7.

## Why the old path was unsafe

`AndroidSyncManager.onSignedIn` called `LocalAccountIsolator.isolateIfAccountChanged`, whose
first-sign-in branch kept the live rows and called `adoptGuestStagedAttachments(uid)`. Immediately
afterwards `CloudSyncController` called `downloadNotes`, and `NoteSyncEngine.downloadAllNotes`
enqueues every local note not in the cloud. Guest notes and staged pictures were therefore uploaded
to whichever account signed in first, with no choice. On a shared device this is the P0 privacy
exposure recorded as AND-G1.

## Durable state

The production coordinator is `composeApp/src/commonMain/kotlin/com/aus/notelikeus/data/guest/`:

- `GuestAdoptionStore` / `AndroidGuestAdoptionStore` (SharedPreferences, atomic commit, fail-closed
  on write failure): `liveOwner` (`Unknown | Guest | Account(uid)`), a crash-recoverable
  `intent` (`Park(uid) | Restore(uid, parkedCount, keepWork) | Switch(from, to)`), and per-account
  `decision` fingerprints. State survives `NoteSyncStateStore.clear()` and sign-out.
- `GuestAdoptionRows` uses the existing Room `parked_guest_*` tables,
  `notes`/`labels`/`checklist`/`note_label_cross_ref`, and `GuestLibraryDao`; no schema bump.
- `GuestAdoptionCoordinator` owns the transition, offer and import logic. The older
  `GuestLibraryStore` / `GuestLibraryTransitionCoordinator` / `LibraryReadinessFence` remain
  test-only and are not mixed into the legacy epoch protocol.
- The fingerprint is a stable FNV-1a 64 hash over canonical parked note ids + timestamps + sorted
  picture ids. New guest notes or edits change it and trigger a new offer.

## State machine

`liveOwner` identifies the library in the live Room tables; parked rows are always the guest library
while an account is active.

1. **Startup recovery** (`NotelikeusApp.openDatabase`, before `AppStartup.markReady`, and lazily
   before any account sync): resolve its durable intent first, then finish legacy incomplete
   isolation / `signOutPending`, then classify the live owner, restore the signed-in account's
   sealed vault, compute the offer, reconcile reminders and refresh the widget. Until this
   completes, `GuestAdoptionBlocking` closes the commit quarantine and all sync/read/reminder/widget
   fences.
2. **Sign-in** (`AndroidSyncManager.onSignedIn`): auth only, then the coordinator resolves:
   - Guest rows live while signed in as `U` are **parked** in one Room transaction (rotate epoch,
     clear guest pending/sync state and caches, cancel guest alarms) before any account download.
   - The account's armed sealed vault is restored, if any.
   - If parked guest notes exist and `U` has no decision for this fingerprint, an offer is exposed.
     No account sync is allowed while the offer is pending.
   - If authentication fails after parking starts, the coordinator fails closed; the durable intent
     is recovered on the next launch. The sign-in result is reported as failure and the session is
     ended.
3. **Offer dialog** (`GuestAdoptionDialog`): note and picture counts; default focus **Not now**;
   Back, Escape and outside-dismiss call **Not now** (never Import); busy disables all actions;
   error text is shown inline. It is rendered over the unlocked signed-in app.
4. **Import** (affirmative action only): re-check the fingerprint and ownership; copy guest pending
   bytes into the account owner namespace (`noteId=null`, same attachment ids); in one Room
   transaction map labels by normalised name (create missing), allocate **new** note ids, copy all
   note fields (title, body, timestamp, colour, pinned/archived/trashed, position, lock, reminder,
   checklist, labels, attachments/placements), clear the parked copy; then bind staging metadata
   best-effort, release the guest staging bytes only after commit, record the decision best-effort,
   open the gate, cancel old guest alarms, arm imported reminders, queue uploads with a fenced
   `finalizeImportedNotes(ids, token)`, refresh the widget. A failure before commit leaves guest
   rows and bytes intact and retryable; a crash after commit leaves the imported notes durable and
   a later download/reconcile uploads them.
5. **Keep separate**: record `U + fingerprint`; parked rows and `__guest__` bytes stay local; open
   the gate and pull account data. On sign-out guest rows are restored. Another account decides
   for itself; new guest notes change the fingerprint and ask again.
6. **Not now**: record nothing. The dialog closes for this session, the gate opens and account sync
   proceeds. The same set is offered again on the next sign-in or process start.
7. **Sign-out / delete account**: `prepareSignOut` seals the departing account (unless deleting
   cloud data), sets `signOutPending`, then records a durable Restore intent before the session
   ends. After the session ends, `completeSignOut` wipes the account rows, restores parked guest
   rows, clears pending/sync state and caches, arms vault copies, completes the epoch and re-arms
   guest reminders. A collapsed/absent intent is reconstructed from the parked count.
8. **A → B switch**: switch seals A (only when A's rows are still live), wipes A, never restores
   parked guest rows, records `Account(B)`, restores B's sealed work, and offers the parked guest
   library to B. B cannot see A's rows or guest rows as B's own.

## Sync and non-Room fences

Account cloud work is allowed only when `liveOwner == Account(uid)`, the transition is settled,
there is no pending intent/failure, the session still matches, and no undecided offer is open.
The gate is enforced at:

- `AndroidSyncManager` (`prepareAccountSync`; auth/download/upload/cloud-wipe resume);
- `CloudNoteSyncCoordinator` (`scheduleCurrentDatasetSync`, `flushPendingChanges`, dispatch);
- `SyncWorker` / `ScheduledSyncDispatcher` / `ReconciliationSyncWorker`;
- `NoteSyncEngine` entry validation;
- local commit quarantine (`LocalCommitGate` also checks `GuestAdoptionBlocking`);
- repository read fences, reminder delivery/reconciler/boot receiver, and widget loader.

`settled` is deliberately separate from `transitionInFlight`: once rows/owner/epoch agree, the
coordinator must be able to perform its own sealed-vault restore through the commit gate; external
writes remain blocked until then, and the gate is already closed to sync via `transitionInFlight`.

## Failure and recovery matrix

| Boundary | Failure / crash point | Result on next start |
|---|---|---|
| Park (sign-in) | Before marker write | Guest rows still live; recovery re-parks, no upload. |
| Park | After rows parked, before epoch completion | Intent Park; recovery finishes park, guest stays parked. |
| Park | After epoch complete, before owner persist | `settled=false`/intent Park; recovery sees parked rows and no live rows, completes without duplicating. |
| Switch | After rows wiped + epoch complete, before owner persist | Recovery must not call `vault.seal(from)` on an empty live library; `switchAccount` skips sealing when no live rows, preserving A's armed vault. Tested: A gets its offline note back when A signs in again; B gets only B's data. |
| Switch | After intent, before rows wipe | A's first seal already exists; recovery wipes and arms it; A restorable. |
| Sign-out | After intent, before isolation | Session ends; recovery restores guest and seals A's live work. |
| Sign-out | After epoch complete, before intent clear | Recovery restores guest once, keeps A's seal; no duplicates. |
| Sign-out | Session refuses to end | `abortSignOut` clears seal/intent; account library remains live and usable. |
| Sign-out cleanup failure | `completeSignOut` throws after session end | `AndroidSyncManager` returns `SignOutLocalCleanupPendingException` (mapped to `cloud_sign_out_cleanup_pending`), refreshes account state (signed out, old library hidden), keeps gate closed; durable signOutPending/intent recovers next start. |
| Import | Unreadable guest bytes / unexpected `r2:` | Fail before Room change; guest rows and offer unchanged; retryable. |
| Import | Room commit fails | Prepared account staging copies released; guest intact; offer unchanged; retryable. |
| Import | Crash after Room commit, before bind/release/queue | Restart: no re-offer, imported notes and account staging bytes survive; metadata noteId may be null but upload/resume uses the note id; later download/reconcile uploads the notes. |
| Import | Queue scheduling fails | Notes remain durable in account; later download/reconcile pushes them. |
| Read/policy store | Adoption state write fails | State remains fail-closed; transition blocked and recoverable; tests cover marker write failure. |

## Attachment ownership

- Guest pending bytes live under `GUEST_STAGING_OWNER` (`__guest__`) and are never adopted at login.
- Keep separate / Not now leave bytes in the guest namespace; account reconciliation only touches
  the account owner namespace.
- Import copies pending bytes under the account owner using the same attachment id and binds the new
  note id; the original guest bytes are released only after the Room commit. `file:` paths are
  shared and reused; unexpected `r2:` guest attachments fail closed.
- `adoptGuestStagedAttachments` is removed from the Android production sign-in path.

## Legacy database classification

All 2.10.1 databases are `Unknown` to the production coordinator (the test scaffolding's
`guest_library` row is unused). Classification uses:

- `L = lastMergedUserId`; account evidence `E` = `L != null`, known cloud ids/synced timestamps or
  bases/revisions/deleted tombstones, or any live note's `serverUpdatedAt`.
- Signed in as `U`:
  1. `L != null && L != U` → **Switch(L → U)** first; never expose L's rows as U.
  2. `L == U` → **Account(U)**.
  3. `L == null && !E` → guest rows; **Park(U)** and offer.
  4. `L == null && E` → Account(U) only with strong ownership evidence: parked empty,
     `knownCloudIds` non-empty and every live note id in it, and no incomplete legacy isolation;
     otherwise archive fail-closed then open an empty Account(U).
- Signed out: `L != null` → seal L's unsynced work, isolate, restore guest; `L == null && !E` →
  Guest; `L == null && E` → archive fail-closed, wipe, restore guest.

The archive is a `sealed_accounts` row with reserved `ownerUid='legacy-unattributed'`, `armed=false`.
It is never offered, restored (restore requires an exact session uid), or uploaded. The adoption
state records the count/time, `AppLog` records it and diagnostics exposes
`sync.quarantinedLegacyNoteCount`. Recovery requires preserving the encrypted DB + key and using an
export/recovery build to decode the `SealedLibrary` JSON payload and re-import through the backup
path.

## Tests and static gates

Run on `efd33351` and, after the independent-review fixes in `247cf420` (offline, sequential):

| Gate | Result |
|---|---|
| `:composeApp:detekt` | BUILD SUCCESSFUL, 0 findings (`evidence/android/detekt.sarif`) |
| `:composeApp:testDebugUnitTest --tests "com.aus.notelikeus.data.guest.*" --tests "com.aus.notelikeus.platform.AndroidSyncManagerGuestAdoptionTest"` | **27/27**: `GuestAdoptionCoordinatorTest` 23/23 (18 + 5 review-fix lanes), `AndroidSyncManagerGuestAdoptionTest` 4/4 |
| `:composeApp:testDebugUnitTest --tests "com.aus.notelikeus.data.backup.NoteBackupExporterTest"` | 9/9 (includes backup export fail-closed while adoption gate uninstalled) |
| `:composeApp:desktopTest` targeted (`SignedOutAccountVaultDatabaseTest`, `LocalAccountIsolatorTest`, `GuestAdoptionDialogUiTest`, `EditorSaveFailureFlowTest`) | BUILD SUCCESSFUL (`GuestAdoptionDialogUiTest` 4/4, AND-S2 3/3) |
| Related Android tests (`AndroidSyncManagerSignOutTest`, editor wildcard, `MainViewModelWiringTest`) + `:androidApp:compileDebugKotlin` | BUILD SUCCESSFUL (editor 159 tests in the earlier full wildcard run) |
| Related existing tests in same run | `MainViewModelWiringTest` 1, `AndroidSyncManagerSignOutTest` 3, `AndroidSyncManagerReminderTest` 3, `CloudNoteSyncCoordinatorTest` 8, `GuestLibraryTransitionAndroidTest` 2 |
| Compiles | `compileKotlinDesktop`, `compileDebugKotlinAndroid`, `androidApp:compileDebugKotlin` all green |
| Editor (AND-S2) | 159/159 android unit editor suite; 3/3 desktop Compose UI (`ef3f8564`) |

Coordinator tests cover auth-only no upload, Import full copy and queue-after-commit, Keep separate
per-account/new-set behaviour, Not now/repeat, sign-out/sandbox restore, A/B switch, park/switch/
sign-out crash boundaries (including switch-complete-before-persist preserving A's seal), legacy
classification and quarantine, import failures before/after commit, state-write failure, sync gate
and resume, AND-S1 cleanup failure/session-refusal, and reminder cancellation/arming.
The five `247cf420` lanes cover the independent-review blockers: same-uid RESTORE crash with guest
rows live (complete and incomplete) re-parks and restores A's seal; a stale worker uid cannot switch
the live library; restored sealed work queues uploads once settled; and it waits for the offer
choice before uploading. F4/F5 are covered by the pre-install blocking assertion and backup export
refusal test.

## §7 Device runtime qualification

The JVM/Robolectric suite does not prove SQLCipher, Keystore, AlarmManager, WorkManager, widget,
notification or TalkBack behaviour on a real Android runtime. qa2 ran the checklist on a
disposable emulator (`aus_qa_api37 -read-only`, API 37) against a QA-configured debug APK built from
`15f7bf55` (Android code identical to `efd33351` + `ef3f8564`; the stale APK on disk pointed at
production and was not used). The full report is
`evidence/android-runtime/ANDROID_RUNTIME_RESULT.md`; screenshots and logcat are in the same
directory.

**Result: PARTIAL (time-boxed) on the pre-F1/F2/F3-fix baseline.** Observed in the real app:

- Fresh install → auth gate; Continue offline → empty guest library.
- Guest note create + autosave; guest picture via toolbar Add image → system photo picker →
  `Attachment image` + saved status; list card shows `Has image`.
- No upload while guest: no emulator auth user/rows created, Worker log 0 PUTs.
- Sign-in entry reachable from guest; the run stopped at the sign-in gate.

**Not run / unverified:** the adoption prompt itself and Not now / Keep separate / Import outcomes;
no-upload-before-choice with the prompt open; Import copy/upload/clear/no-duplicates; per-account
fingerprint re-ask; A↔B switch and guest restore; AND-S1 failure; process death/force-stop; AND-S2
Retry/Discard UI on device; reminders (future/permission/deleted/archived/postponed/force-stop/
reboot/no duplicates); TalkBack. The emulator was stopped and the QA stack reused for the web pass.

**Consequence:** desktop/JVM/Robolectric evidence verifies the logic, and the pre-fix emulator run
confirms the guest-local/no-upload baseline, but **the consent/Import/Keep/Not now flow has not been
observed on a real Android runtime**. Android release remains conditional on a post-fix emulator or
device pass of the adoption and reminder checklist; this audit does not claim device qualification
from JVM tests alone.

## Residual risks / limits

- Real-device/emulator evidence is limited to the checklist in §7; broader device matrix (API
  levels, OEM Keystore, TalkBack, process-death injection) remains future work.
- The weak-evidence legacy archive preserves data but has no in-app export/restore UI; recovery is
  manual and documented above.
- No success snackbar after Import/Keep separate; errors and busy state are covered.
- `SyncWorker` retries a closed gate at most 3 times then drops the work; reconciliation/download
  after the decision re-derives and uploads it.
- Import preserves guest `position` values, so account ordering can interleave if positions collide
  (no data loss).
- Desktop Kotlin remains legacy/unsupported and still auto-adopts on first sign-in; no desktop
  runtime was exercised.

# Phase 3 Android F8 / F12 implementation notes

Commit: `ed5d4d96efb023f279725840978f999e377c2808` (`android: bind reminders to their owner and localize
cloud failure text`) on `audit/2026-12-20-phase3`. This note records the implementation, the JVM/Robolectric
evidence obtained so far, the gates that did **not** complete, the legacy/upgrade caveat and what remains
runtime-only. No emulator was booted and no APK was built by this workstream.
QA built the QA-configured APK from `ed5d4d96` (build reported by lead: BUILD SUCCESSFUL 5m23s,
including `:androidApp:compileDebugKotlin`) and owns the emulator/runtime qualification; this
workstream did not inspect or drive the emulator.

## F8 — owner-bound reminders, durable departing-owner cleanup

### Problem
A reminder alarm carries only a note id and outlives the owner transition that made the note
unreachable. A crash between the settled owner write and `cancelAlarms` (or any failed cancellation)
could leave a departing account's alarm or posted notification armed. When it fired/tapped it could
match a current owner's note that reused the same id, and a stale notification's deep link opened that
note.

### Design
1. **Owner binding key** (`GuestAdoption.kt:164-186`). `GuestAdoptionBlocking` now installs a settled
   live-owner provider alongside the fail-closed gate. `currentOwnerKey()` is `"guest"`, the account
   uid, or `null` while ownership is unsettled/blocked; `ownerBindingActive()` is true when Android
   startup requires it or a coordinator installed the provider. `GuestAdoptionCoordinator` installs
   both in `init` (`GuestAdoptionCoordinator.kt:140`) and, in `resolve`, updates `liveOwner` and
   `intentPending` from the recovered state before the sweep/gate opens (`:412-426`), so a cleared
   intent never leaves the owner key null while `reconcileReminders` arms reminders.
2. **Owner-bound alarm identity** (`ReminderScheduler.kt:30-142`). Alarm `PendingIntent` data/request
   code include the owner key (`notelikeus://reminder/<owner>/<noteId>`, owner+note request code) and
   the intent carries `ReminderReceiver.EXTRA_OWNER_KEY`. Different owners' alarms for the same note
   id are distinct PendingIntents, so cancelling a departing owner cannot cancel a current/returning
   owner's alarm. While owner binding is active and no owner is settled, arming/cancelling is refused
   (reconcile re-arms once settled).
3. **Owner-bound delivery** (`ReminderDeliveryGate.kt:26-66`, `ReminderReceiver.kt:24-62`). Once
   owner binding is active, `reminderStillApplies` rejects an alarm whose owner key is missing
   (pre-upgrade unbound alarm) or != the live owner, before reading the note. The receiver's
   failure fallback also fails closed when binding is active unless the alarm provably matches the
   live owner; legacy/unbound wiring keeps the old show-anyway behaviour. Note-state checks
   (deleted/archived/trashed/postponed/read-failure) are unchanged.
4. **Owner-bound notifications and navigation** (`ReminderReceiver.kt:79-125`,
   `NavigationIntents.kt:14-22`, `NavigationIntents.android.kt:43-98,155-222`,
   `MainActivity.kt:69,134-147,361-364,410-432,539-559`). Notification tags are owner-scoped
   (`<owner>:<noteId>`; bare note-id tag kept only for unbound legacy wiring); the notification's
   content intent carries `EXTRA_OWNER_BINDING`. `extractEditorNoteId` requires the bound owner to
   equal the live owner once binding is active, so stale/unbound reminder or widget intents are
   rejected rather than opening another owner's same-id note. `widgetMainActivityIntent` stamps the
   current owner for note ids (create-note stays unbound); widget loader/refresh semantics are
   otherwise unchanged. `MainActivity` holds an internal note tap that arrives before
   `AppStartup.isReady`/recovery settles and re-handles it once ready, so a current-owner reminder
   tap on cold start still opens while a stale/unbound one is rejected; shares and create-note are
   never deferred.
5. **Durable, idempotent departing-owner cleanup** (`GuestAdoptionStore.kt:80-96`,
   `GuestAdoptionCoordinator.kt:1446-1528` and transitions `:497,695,727,770,812,854,862,948,964,1060,1092,1123`).
   `GuestAdoptionState.pendingAlarmCleanups` (serialized, defaulted empty; existing SharedPreferences
   keys/schema unchanged) records `(departingOwner, noteIds)` **before** rows/owner move, together with
   the transition intent (park/switch/restore/quarantine/recovery), so a crash after the rows are
   wiped still knows what to cancel. `sweepPendingAlarmCleanups` runs before the gate opens in
   `resolve` and after `completeSignOut`; it cancels `(departingOwner, noteId)` alarm + notification
   per id, clears succeeded ids, keeps failed ids durable for the next resolve/startup, and drops an
   entry whose departing owner is live again without cancelling (its alarms/notifications now belong
   to the current owner). `ReminderManager` gained owner-aware `cancelReminder(ownerKey, noteId)` /
   `cancelReminderNotification(ownerKey, noteId)` defaults; only Android implements owner-scoped
   identity/tag. `reconcileReminders` cancels parked guest reminders under the guest owner key.
6. **Delivery/catch-up policy is unchanged (AND-R2/R3).** `ReminderAlarmReconciler` still arms only
   future active reminders; `ReminderBootReceiver` still re-arms future reminders and posts
   missed-while-off catch-ups with the same clear-timestamp behaviour; past reminders are not
   replayed. There is no new catch-up path.

### Upgrade / legacy caveat (fail-closed choice)
Once owner binding is active, **unbound items from a pre-upgrade build are rejected**: an old alarm
that fires before startup reconcile, an old notification tap, and an old widget note intent (which has
no owner binding) do not open a note. Future active reminders are re-armed with owner binding at the
next launch (`NotelikeusApp.openDatabase` -> `ReminderAlarmReconciler`) and at boot
(`ReminderBootReceiver`); a legacy alarm firing in the short window before that reconcile is suppressed
and is not replayed (same AND-R2/R3 policy). Old notifications remain in the shade until dismissed or
replaced, but their taps are rejected. Widgets are refreshed at startup/transitions; an unrefreshed
pre-upgrade widget tap is rejected until then. This is a deliberate one-time upgrade trade-off to avoid
silently letting another owner's item match a current owner's same-id note.

## F12 — localized sign-in / sign-out / adoption failure text

`CloudSyncController.kt` no longer returns raw `Throwable.message` to the UI:
- `signInFailure` (`:292`) keeps only `EmailCodeException` messages (authored user-safe by
  `describeEmailCodeFailure`) and maps `GuestAdoptionException` by enum (`guest_adoption_offer_changed`,
  `guest_adoption_not_ready`, `cloud_sign_in_local_failed`); every other error becomes
  `cloud_sign_in_local_failed`.
- `passwordSignInFailure` (`:317`, debug-only path) maps raw auth errors to `cloud_sign_in_auth_failed`.
- `signOutFailure` (`:410`) keeps `SignOutLocalCleanupPendingException` -> `cloud_sign_out_cleanup_pending`,
  delete-cloud-data failures -> `cloud_sign_out_delete_failed`, other sign-out failures ->
  `cloud_sign_out_failed`.
- `guestAdoptionError` (`:168`) maps `OFFER_CHANGED`, `NOT_READY`/`NOT_SIGNED_IN`, import/keep
  failures and unknown exceptions to existing/new localized strings (never the exception text).
- `allowUploadAfterCloudWipe` maps failures to `cloud_sync_upload_resume_failed`.
- Failure categories/class simple names are recorded via `AppLog.warn`; the log line message has no
  email/code/secret, **but the raw `Throwable` (message/stack, possibly paths) is still passed to
  `java.util.logging` for logcat** (logging-side residual G-P3-05; no UI leak). UI strings are app resources in
  `composeApp/src/commonMain/composeResources/values/strings.xml` (single locale directory exists):
  `cloud_sign_in_local_failed`, `cloud_sign_in_auth_failed`, `cloud_sign_out_failed`,
  `cloud_sync_upload_resume_failed`, `guest_adoption_not_ready` (plus reused existing strings).
- Recovery semantics unchanged: still signed in on sign-out failure, cleanup-pending guidance preserved,
  adoption failure dialogs keep the offer/retry path.

## Tests and evidence

Command (exact):
```
./gradlew :composeApp:testDebugUnitTest --console=plain --offline \
  --tests "com.aus.notelikeus.data.remote.ReminderOwnershipF8Test" \
  --tests "com.aus.notelikeus.data.remote.ReminderDeliveryGateTest" \
  --tests "com.aus.notelikeus.data.ReminderSchedulerTest" \
  --tests "com.aus.notelikeus.data.ReminderAlarmReconcilerTest" \
  --tests "com.aus.notelikeus.data.guest.*" \
  --tests "com.aus.notelikeus.platform.AndroidSyncManager*Test" \
  --tests "com.aus.notelikeus.ui.navigation.NavigationIntentsTest" \
  --tests "com.aus.notelikeus.ui.main.CloudSyncController*Test"
```
Result: **BUILD SUCCESSFUL** in 4m36s (log `composeApp-testDebugUnitTest-f8-f12.log`;
per-class XML + `SUMMARY.txt` in `test-xml/`): **15 classes, 130 tests, 0 failures, 0 errors, 0 skipped**.

F8 targeted coverage:
- `ReminderOwnershipF8Test` (5): current-owner notification opens its note and a stale A notification
  does not open B's same-id note after A->B; alarm PendingIntents are owner-bound and distinct, cancelling
  departing A leaves B's alarm, current-owner cancel still removes it; unsettled binding refuses to arm;
  delivery rejects mismatched and unbound alarms and accepts the live owner; current-owner widget intent
  opens, stale/unbound are rejected.
- `GuestAdoptionCoordinatorTest` (28; 5 new): switch crash before owner settlement cancels departing
  alarms on restart; failed cancellation is retained in durable state and retried/cleared on restart;
  returning owner's pending record is dropped without cancelling current alarms while another owner's
  record is cancelled; sign-out binds guest reminders to `guest` and cancels alice's; account recovery
  with cleared intent binds reminders to the account owner.
- `ReminderDeliveryGateTest` (6), `ReminderSchedulerTest` (7), `ReminderAlarmReconcilerTest` (3),
  `NavigationIntentsTest` (29; 3 new owner-binding/legacy/create-note lanes), `AndroidSyncManager*`
  (10) all green; existing reminder tests unchanged.

F12 targeted coverage:
- `CloudSyncControllerFailureTextTest` (8): raw storage/path/token exception on code sign-in,
  request-code, debug password sign-in, resume-uploads, sign-out (ordinary/delete/cleanup-pending) and
  guest adoption import/keep all map to localized resources with empty raw message; authored email-code
  message preserved; `GuestAdoptionException` enum mapping; dialog error mapping.
- `CloudSyncControllerEmailCodeTest` (6) updated to use the production `EmailCodeException` type for
  user-safe auth messages; `CloudSyncController*` suites (42 total) green.

### Red-first note (honest)
Production edits were already in place before the F8 red run could be isolated in this session; the
pre-fix behaviour is pinned by the tests' assertions (e.g. no owner extra/identity or stale notification
extraction before the fix, and no durable pending record before the fix). No separate red log was
captured; the green log/XML above is the recorded evidence.

## Gates not completed (time-boxed / host + emulator contention)
- **QA/lead-built APK from `ed5d4d96`: BUILD SUCCESSFUL 5m23s, including `:androidApp:compileDebugKotlin`.**
  This verifies the committed `MainActivity.kt` changes compile (including the deferral helper), even
  though this workstream's own androidApp Gradle invocations never got past configuration.
- `:composeApp:detekt` — **NOT RUN on `ed5d4d96`**. Three attempts (combined detekt+androidApp run,
  then androidApp compile/test, then detekt+androidApp test) stalled at Gradle configuration/task
  graph under host/emulator contention and were killed/stopped; the SARIF in
  `composeApp/build/reports/detekt` is still the pre-fix 15:23 tree. Existing baselines have no new
  exemptions for the changed files; a detekt-only run on a quiet host is still required before
  claiming detekt 0 for `ed5d4d96`. Interrupted logs:
  `detekt-and-androidApp-run-interrupted.log`, `androidApp-compile-run-interrupted.log`,
  `final-gates-run-interrupted.log`.
- `:androidApp:testDebugUnitTest --tests "com.aus.notelikeus.MainActivityNoteIntentDeferralTest"` —
  **NOT RUN** (written but never compiled/executed; the androidApp test source set was not compiled by
  the QA APK build). The deferral decision predicate is covered by that test on the next quiet window;
  QA runtime is expected to cover the actual cold-start reminder-tap behaviour on the emulator.
  `:composeApp` main+test compilation is verified by the green test run above.
- `:composeApp:desktopTest` (e.g. `GuestAdoptionDialogUiTest`, vault/isolator/editor suites) was not
  run by this workstream; the existing desktop suites are unchanged.
- **Runtime qualification is QA-owned and pending** as of this note; no emulator was booted or driven
  by this workstream, and no runtime result is claimed here.

## Runtime-only scenarios for QA (JVM/Robolectric cannot prove)
1. Real AlarmManager/NotificationManager: schedule A reminder, sign out or A->B switch, advance alarm
   time / `adb shell am broadcast` the PendingIntent, confirm A's stale alarm does not post a
   notification for B's same-id note; current owner's reminder posts and opens its note, including from
   cold start (deferred tap after startup ready).
2. Posted-notification tap after A->B: post A notification, switch to B, tap; must not open B's note;
   B's own notification must open B's note. Check notification tag/owner behaviour.
3. Crash injection around owner settle/cancel: e.g. force-stop after sign-out/switch, or after
   scheduling/arming with a departing id; on restart verify departing alarm/notification is cancelled
   (including after a failed cancel), current owner's same-id alarm survives, and the pending record is
   cleared. (JVM covers the durable state machine; real AlarmManager cross-process persistence needs a
   device.)
4. Boot (`ReminderBootReceiver`) / force-stop re-arm behaviour and permission states; reminder
   permission denied / exact-alarm settings unchanged.
5. Legacy upgrade caveat: on a device with alarms/notifications/widget from a pre-fix build, verify
   unbound alerts are rejected once owner binding is active and that future reminders are re-armed at
   launch/boot (one-time caveat).
6. F12 on-device: force storage/adoption errors where feasible and confirm localized strings appear with
   no paths/SQL/tokens in gate, dialog, snackbar; verify sign-out failure stays signed in and cleanup
   pending guidance survives restart.
7. Widget navigation after switch/restart (current owner opens; stale pre-switch widget rejected).

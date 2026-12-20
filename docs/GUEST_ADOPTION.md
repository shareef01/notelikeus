# Guest notes at sign-in: the cross-client contract

Notes written without an account ("guest mode") live in a separate local namespace (`__guest__`).
This document is the behaviour every client must implement when a guest signs in. It was written
for audit finding AUD-11 (the three clients behaved three different ways).

## Contract

1. **Signing in moves and uploads nothing by itself.** The account opens with its own notes. Guest
   notes are not copied, queued or uploaded as a side effect of authentication.
2. **The user is asked, explicitly**, when guest notes exist that this account has not decided about:
   - **Import guest notes**: copy them (and their pictures) into the account as new notes. They are
     queued for upload like any new note, because the user chose that.
   - **Keep separate**: leave them in the guest namespace, on this device only, never uploaded. They
     are visible again after signing out.
   - **Not now** (dismiss): decide nothing; ask again at the next sign-in.
3. **Guest data is preserved until the import is durable.** The account's copy is written and
   confirmed on disk first; only then are the guest copies removed. Any failure before that point
   leaves the guest namespace untouched and the import can be retried.
4. **No duplicates.** A retried or repeated import does not create a second copy. If removing the
   guest copies fails after a successful import, the account records that it already imported this
   set, so it is not offered (or imported) again.
5. **Asked once per set of notes, per account.** A decision is remembered against a fingerprint of the
   guest notes (ids and edit times, plus picture ids). Guest notes written later are offered again.
   Another account signing in on the same device decides for itself.
6. **Privacy.** Guest notes another person left on a shared device are never adopted without the
   signed-in user choosing Import on a dialog that states how many notes there are.

## Status by client

| Client | Status | Where |
|---|---|---|
| Native Rust (Windows) | **Implements the contract** | `desktop-rust/crates/notelikeus-app/src/service/guest.rs`; dialog in `nlk-native/src/controller.rs` (`offer_guest_notes`); tests `service::tests::{signing_in_offers_the_guest_notes_and_moves_nothing, importing_copies_durably_then_clears_the_guest_store_once, keeping_separate_leaves_guest_notes_local_and_asks_again_only_for_new_ones, a_failed_import_keeps_the_guest_notes_and_can_be_retried_without_duplicates}` |
| Web (PWA) | **Explicit choice verified** in desktop and mobile Chromium against local Supabase. An offer is rechecked against the source snapshot before writes. The existing copier preserves differing same-ID notes in the guest namespace rather than overwriting account data; full legacy collision/crash qualification remains open. | `web/src/lib/local/guestAdoptionOffer.ts`, `web/src/components/auth/GuestAdoptionDialog.tsx`, `web/e2e/account-switch.spec.ts` |
| Android | **Implements the contract** (2026-12-20, AND-G1). Sign-in parks guest rows out of the live library before any account sync; the dialog offers Import / Keep separate / Not now, defaults to Not now, and treats Back, Escape and outside-dismiss as Not now. Import copies notes, labels, checklists, reminders and pictures as new account notes in one local transaction; Keep separate leaves guest bytes under `__guest__`; Not now records nothing and asks again. Per-account decisions are stored outside sync-state clears, and crash-recoverable intents cover park/restore/switch. Verified by JVM/Robolectric tests (`GuestAdoptionCoordinatorTest` 23, `AndroidSyncManagerGuestAdoptionTest` 4, `GuestAdoptionDialogUiTest` 4, `NoteBackupExporterTest` 9, plus coordinator/worker/engine gates); device runtime is recorded in [`audits/2026-12-20-phase2/ANDROID_GUEST_ADOPTION.md`](audits/2026-12-20-phase2/ANDROID_GUEST_ADOPTION.md) (partial: adoption consent flow still needs a post-fix device pass). | `composeApp/src/commonMain/kotlin/com/aus/notelikeus/data/guest/` (`GuestAdoptionCoordinator.kt`, `GuestAdoptionRows.kt`, `GuestAdoptionStore.kt`), `composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/guest/AndroidGuestAdoptionStore.kt`, `composeApp/src/commonMain/kotlin/com/aus/notelikeus/ui/auth/GuestAdoptionDialog.kt`, `AndroidSyncManager.kt` |
| Legacy Kotlin desktop (Compose MSI) | **Does not; frozen/unsupported.** Still moves the device's notes into the account automatically. Last released in 2.9.0; the Rust client is the supported Windows app. | `composeApp/.../data/sync/LocalAccountIsolator.kt`; see ARCH-01 in [`audits/2026-12-20/IMPLEMENTATION_PLAN.md`](audits/2026-12-20/IMPLEMENTATION_PLAN.md) |

Android's production coordinator uses the existing Room parked-guest tables (`parked_guest_*`) with
the legacy epoch/isolation protocol and sealed-account vault; it does not use the older
`GuestLibraryStore` / `GuestLibraryTransitionCoordinator` / `LibraryReadinessFence` test scaffolding
(which remain test-only). `MIGRATION_13_14`'s `legacy_library_quarantine` marker is handled by the
classifier: existing account libraries are kept for that account, guest libraries are parked and
offered, and an ambiguous library with account evidence but no provable owner is archived fail-closed
under the reserved `legacy-unattributed` row in `sealed_accounts` (never restored, offered or
uploaded automatically; diagnostics reports the quarantined count; recovery requires the preserved
encrypted database and key with a recovery build/export tool).

This is a release-noted change to the shipped Android sign-in flow. Device runtime qualification and
exact test evidence are in [`audits/2026-12-20-phase2/`](audits/2026-12-20-phase2/).

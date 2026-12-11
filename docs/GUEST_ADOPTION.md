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
| Web (PWA) | **Partly**: rules 3, 4 and 6 hold; rule 2 does not. Import happens automatically when the sign-in was started from guest mode (intent signal), with no Keep separate choice. | `web/src/lib/local/adoptGuestNotes.ts`, `web/src/hooks/useNotesSync.ts` |
| Android / Kotlin desktop | **Does not**: the device's notes upload on the first sign-in on that device, with no choice. | `composeApp/.../data/sync/LocalAccountIsolator.kt` |

Bringing web and Kotlin in line is tracked as open work in `REMEDIATION_PLAN.md` (R-4). It changes
the user-facing sign-in flow of shipped clients, so each needs its own UI review and release note.

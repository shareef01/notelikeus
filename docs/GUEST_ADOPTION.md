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
| Android / Kotlin desktop | **Does not (P1 open; re-verified 2026-12-20)**: the device's live notes upload to whichever account first signs in on that device, with no choice; staged pictures are adopted into that account too. On a shared device, guest notes left by another person therefore upload to the signer's cloud. | `composeApp/.../data/sync/LocalAccountIsolator.kt` (`isolateIfAccountChanged`, first-sign-in branch), `AndroidSyncManager.onSignedIn` → `CloudSyncController.signInWithEmailCode` → `downloadAllNotes` / `toPushBack` |

Android has test-only scaffolding for a durable guest/account transition — Room v13/v14 tables
(`guest_library`, `parked_guest_notes`, `legacy_library_quarantine`), `GuestLibraryStore`,
`GuestLibraryTransitionCoordinator` and `LibraryReadinessFence` — but no production auth, sync,
repository, attachment or UI path constructs or consults it, and `MIGRATION_13_14`'s quarantine
marker has no Android reader. There is no consent/decision store, no per-account fingerprint, no
"Keep separate" namespace and no copy/confirm/clear importer. Wiring this safely also has to fence
non-Room state (staged attachment bytes, pending operations, tombstones, learned revisions, caches
and reminders) and preserve the existing sign-out vault/account-isolation behaviour; it is a
reviewed, release-noted change, not a partial hook. The 2026-12-20 audit records the exact open
pieces and acceptance criteria in [`audits/2026-12-20/AUDIT_REPORT.md`](audits/2026-12-20/AUDIT_REPORT.md)
and treats it as a release blocker for Android.

This remains the R-4 parity gap; the web and native Rust clients implement the explicit choice.
This changes the user-facing sign-in flow of the shipped Android client and needs a release note.

# Audit ledger (compact; history in archive/)

2.10.0 RELEASED 2026-12-15: main `a40425cd`, tag `v2.10.0`; web deployed; APK, AAB, Windows Rust zip published.
Fixed before it (detail in archive): NEW-02..06, 08, 10..14, 18..27, 29, 30, 32; NLK-06/11/13/16.
Owner: only user, existing data disposable, backups deferred. IndexedDB 3, roll forward only.

## Maintenance (local branch `maint/2.10.1`; version bump `fcf426f5`, doc fix `d47f88f0`; nothing pushed by this session)

| ID | Status | Result | Branch / commit |
|---|---|---|---|
| NEW-33 P2 (recovery UX `76205db8`; copy-confirmation fix `f0986f7e`) | EXPLAINED + gap FIXED | Raw Firefox VersionError: only pre-IDB-3 bundles pass it through (`a999e15b`); they cannot be changed, a reload after the new worker activates fixes it. Not reproduced live. Gap in current build: the reload message was replaced by "check your connection" / generic save failure → shown, and the newer worker fetched; dirty editors never reloaded | `fix/outdated-tab-recovery` |
| — | DONE | In-flight typing regression (fails without the `draftRevision` guard) | `test/in-flight-typing` |
| NEW-07 P2 (was P1) | FIXED | `clear_note_tombstone` execution revoked. Tested pre-migration on a local schema: a user's call did delete their own tombstone (direct DELETE refused 42501); own account only, no released caller, so P2 not P1 | `fix/tombstone-clear`, migration `20261215000000` |
| NLK-05 P2 | FIXED | Export-not-encrypted warning: web, Kotlin, Rust | `fix/r2-orphans-export-warning` |
| NLK-10 P2 | FIXED | Snapshot re-reads wait 500 ms, 2 s (TS, Kotlin, Rust); still 3 attempts | `fix/snapshot-retry-backoff` |
| NEW-09 P2 | FIXED (web) | Session ended while closed left reminders armed. Only a definite end cancels; offline keeps them. A device never reopened still fires (no push) | `fix/reminder-delivery` |
| NLK-04 P3 | FIXED, owner APPROVED wording (`bb395a01`, `dc554bc5`) | Privacy: what stays readable in the browser; exports unencrypted | `docs/privacy-accuracy` |

## Closed without change
- NLK-08: orphan R2 objects are only counted (random-start sample, logged `truncated`); deleting after an ambiguous finalize could destroy a live image. Accepted.
- NEW-16: at-most-once notification delivery is the tested design; a retry would re-fire on every wake after revoked permission. Accepted.
- NEW-15, NEW-31: Compose desktop only; MSI retired. Deferred.
- NLK-17: no further concrete drift found in the areas touched (not a full docs pass).
- Phase 4: no measured bottleneck or leak found in the code touched; nothing optimised.

## Open
- NLK-09 tombstone pruning (needs min-cursor protocol). NEW-17 old-tab chunk cleanup.
- P3: inexact Android reminder up to ~45 min late; flaky mobile-safari rich-text and `nlk-native` teardown.
- Unverified in production: signed-in new note with image on two devices; photo share and reminder on the Pixel;
  Windows zip never run; iOS; live cloud wipe; restore rehearsal.

## Next (READY TO MERGE: PR #607 head `f0986f7e`, CI 52 pass / 7 skipped / 0 fail)
0. Pages/Android/Rust gates require the migration applied; Supabase deploy runs only by dispatch from `main`, so merge precedes migration (RELEASE_CHECKLIST).
1. Owner: review `maint/2.10.1` (REVIEW_PACKET.md), approve privacy text, push/PR. Migration applied before the tag.
2. Changelog: `[2.10.1] — not yet released`; set the date at publication. Empty `[Unreleased]` kept above it.

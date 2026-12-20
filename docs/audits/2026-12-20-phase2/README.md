# Notelikeus Phase 2 continuation audit — 2026-12-20

Phase 2 continues the 2026-12-20 audit from its verified Phase 1 HEAD `4f4b2e6f`. The Phase 1
report and evidence remain in [`../2026-12-20/`](../2026-12-20/) as the historical snapshot; this
directory records what changed, what was independently verified, and what remains open.

## Scope

Phase 2 closed or narrowed the Phase 1 release blockers that could be implemented and qualified on
this Linux host without production access:

- **AND-G1** — Android guest adoption (Import / Keep separate / Not now) and **AND-S1** sign-out
  cleanup failure (commit `efd33351`).
- **AND-S2** — Android failed-save Retry/Discard prompt (commit `ef3f8564`).
- **DB-02 / DB-03 / DB-04** — Worker-authoritative attachment metadata, committed race tests and
  `pull_changes` page-limit normalisation (commit `9c15b795`).
- **D-03 and P3 web UX** — toolbar band above the note, D-07/08/09/11/14, plus a new fix for a
  deleted-account reload discovered by independent QA (commit `15f7bf55`).
- **ARCH-03 / ARCH-05 / ARCH-07 / ARCH-10** — release-tag guard and provenance, workflow trigger
  and secret scoping, resolved Compose pairing and version drift, plus an ARCH-01 freeze memo
  (commit `17988cb1`).

No production database, hosted migration, deployment, release, tag, push or merge was performed.
The owner's local Supabase database (`supabase_db_notelikeus`, port 54325) was not started, reset
or modified.

## Deliverables

| Document | Contents |
|---|---|
| [CLOSURE_LEDGER.md](CLOSURE_LEDGER.md) | Every Phase 1/2 finding ID, status, evidence and remaining owner action |
| [ANDROID_GUEST_ADOPTION.md](ANDROID_GUEST_ADOPTION.md) | AND-G1 state machine, failure/recovery matrix, attachment ownership, AND-S1, tests and runtime result |
| [BACKEND_TRUST_AND_MIGRATION.md](BACKEND_TRUST_AND_MIGRATION.md) | DB-02 trust model, DB-03/04, rollout/rollback, local DB repair plan, owner preconditions |
| [UX_REVIEW.md](UX_REVIEW.md) | D-03 before/after measurements, P3 changes, remaining D/V/F items and design recommendations |
| [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md) | Exact commands, counts, independent QA results and unavailable platforms |
| [RELEASE_READINESS.md](RELEASE_READINESS.md) | Per-platform verdicts, release blockers, owner decisions and sequences |
| `evidence/` | Before/after screenshots, measurements, test XML, detekt SARIF and QA logs copied from this run |

## Commit sequence

| Commit | Contents |
|---|---|
| `4f4b2e6f` | Starting HEAD (Phase 1 final; docs and 2026-12-20 audit deliverables) |
| `9c15b795` | DB-02 trusted Worker finalization, DB-03 race CI, DB-04 pull limit, backend docs |
| `17988cb1` | CI release tag guard/attestation, workflow triggers/secrets, pairing/drift docs |
| `efd33351` | Android guest adoption, AND-S1, reminder/widget/repository fences |
| `ef3f8564` | Android AND-S2 failed-save prompt state machine |
| `15f7bf55` | Web D-03 toolbar band, P3 polish, deleted-account reload fix |
| `df6d8233` | Web: also clear a deleted account when the realtime baseline answers NL003 (reload path) |
| `247cf420` | Android: independent-review fixes F1–F5 (restore recovery, stale worker, upload scheduling, fail-closed gate, backup export) |
| `200ae2e0` | CI/backend: Rust live test uses trusted finalizer; legacy authenticated DB test; Worker-first allowlist and secret handling |
| `216edfe6` | Web test: allow Firefox half-leading tolerance in the D-08 preview assertion (test-only) — **final code HEAD** |
| docs commit | This directory plus current-status docs and changelog (final commit on the branch) |

## Headline verdict

- **Android is the only platform whose release-blocking Phase 1 finding (AND-G1) was a privacy
  blocker.** The implementation and JVM/Robolectric tests pass; the emulator run verified guest
  local note/picture/no-upload baseline but stopped before the consent flow, and independent review
  found F1–F5 (fixed in a follow-up commit). **Android runtime qualification for adoption remains
  open**; see [ANDROID_GUEST_ADOPTION.md](ANDROID_GUEST_ADOPTION.md). Android 2.10.1 must not ship
  as the fix; a new release build with a post-fix device pass is required.
- **Backend DB-02 is fixed in the branch but not deployed.** Deploying requires the Worker-first
  sequence and a confirmed `SUPABASE_SERVICE_ROLE_KEY`; this audit did not deploy or migrate any
  hosted project.
- **Web D-03, the P3 items and the deleted-account reload fix are fixed and qualified on the
  available browser projects.** QA confirmed the two-device deleted-account reload on `df6d8233`;
  chromium/mobile-chrome matrix crashes were rechecked green, and the D-08 test's Firefox
  half-leading tolerance was relaxed as a test-only fix (`216edfe6`). WebKit/mobile-Safari and Edge
  were unavailable on this host; exact final numbers are in the verification report.
- **Windows runtime was not exercised** (no Windows host). The Rust desktop source was not part of
  Phase 2's change set; D-12, ARCH-01 implementation and the legacy Kotlin freeze remain owner
  decisions.

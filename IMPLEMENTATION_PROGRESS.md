# Implementation progress

> **Historical checkpoint.** This file records the 2026-12-14–15 audit work (branch
> `rust-ui-ux-polish-v2`), which shipped in #602. It is not the current status: the guest-adoption,
> durability, Worker and Kotlin work described here has since been merged, and further work is in
> `docs/audits/2026-12-20/`. See [`CHANGELOG.md`](CHANGELOG.md) for current releases.

## Phase 3 resumption

Current state supersedes the older resume point below: `rust-ui-ux-polish-v2` at `47db8147`.
Phase 2 was already committed. Recovered unstaged Rust backup/durability, Worker/SQL attachment
claim, and React explicit-adoption work. No staged changes were present; `gradlew` remains untouched.
See `HERMES_CHECKPOINT.md` for current test runs and next steps.

- Web: `guestAdoptionOffer`, `adoptGuestNotes`, `useNotesSync`, `GuestAdoptionDialog` and the adoption
  store bind consent to the source snapshot and account, and show the prompt after initial hydration.
  `ToastHost` defers notices behind the mobile adoption prompt. Unit and authenticated E2E regressions
  cover the stale offer, choice persistence, cloud visibility from a second browser, and toast overlap.
- Worker: `auth.ts` and `index.ts` require claims by default, with a regression verifying a missing
  RPC cannot write to object storage or finalize attachment metadata. Rollout is in the deployment runbook.
- Rust: after attachment-list hydration, `notelikeus-app/src/service.rs` waits for a successful
  durable save before pruning cached images. Added a loopback interrupted-save regression.
- Kotlin: added Room v13 migration and a transaction that parks/restores exact guest rows and writes
  a dataset transition marker. Populated legacy libraries stay unclassified. The coordinator can
  recover the row move across the Room and epoch-store boundary. An opt-in readiness fence verifies
  owner, epoch and generation for local access. Production auth/sync wiring, non-Room
  attachment/tombstone ownership, and the consent flow remain open.

Resume point for future sessions. Nothing has been committed; all changes are in the working tree of
`rust-ui-ux-polish-v2` on top of `daac2fbc`. The pre-existing `gradlew` modification is not ours.

## Phase status
| Phase | Status |
|---|---|
| A Discovery | Done (architecture map in AUDIT.md §1) |
| B Baseline | Done for Rust (Linux), web, worker; Kotlin desktop see VERIFICATION_REPORT.md; pgTAP/Windows/E2E not run (environmental) |
| C/D/E/F/G Audit | Targeted: preliminary findings 1–12, persistence durability, worker authz, DB RLS/definer static check, CI pinning |
| H–O | Partial (see AUDIT.md §6 for what was not reviewed) |
| Fixes | Phase 1: AUD-01, 02, 04, 05, 07. Phase 2: AUD-03, 06, 08 (Rust), 11 (Rust), 14, 18, 19, 20 |

## Changed files and why
| File | Why |
|---|---|
| `desktop-rust/crates/notelikeus-core/src/store.rs` | AUD-01 `sync_all` in `write_temp` and for the `.prev` copy (write handle, for Windows); AUD-02 `EnvelopeRef` replaces `state.clone()` |
| `desktop-rust/crates/notelikeus-core/src/attachments.rs` | AUD-01 `sync_all` for sealed image blobs |
| `desktop-rust/crates/notelikeus-core/tests/store.rs` | Regression test for `.prev` rotation/fallback; `#[ignore]` benchmark `save_and_load_timings` |
| `workers/attachments/src/index.ts` | AUD-04 `parseAttachmentAuthz` |
| `workers/attachments/src/index.test.ts` | 8 tests for AUD-04 |
| `workers/attachments/src/rateLimit.ts` | AUD-05 missing-binding warning (once per isolate, proxied requests only) |
| `workers/attachments/src/rateLimit.test.ts` | 2 tests for AUD-05 |
| `docs/BACKEND_ARCHITECTURE.md` | AUD-07 accurate guest adoption per client; Rust storage row |
| `AUDIT.md`, `REMEDIATION_PLAN.md`, `IMPLEMENTATION_PROGRESS.md`, `VERIFICATION_REPORT.md` | This audit's records |

Note: `tests/store.rs` was checked out with CRLF; the appended lines were converted to CRLF to keep the
file uniform. `.gitattributes` (`* text=auto`) normalizes it to LF on commit.

## Phase 2 changed files and why
| File | Why |
|---|---|
| `desktop-rust/crates/notelikeus-core/src/durable.rs` (new) | AUD-18 synced temp writes, write-through replace, transient-lock retry, parent fsync, stale-temp cleanup, test-only fault injection |
| `notelikeus-core/src/store.rs` | AUD-18 rename-based rotation, non-file refusal, stale-temp cleanup on open, 7 crash tests; `Store: Clone`; `guest_notes_settled` field (defaulted, older files load) |
| `notelikeus-core/src/attachments.rs` | Blob writes through `durable` |
| `notelikeus-core/src/writer.rs` (new), `tests/writer.rs` (new) | AUD-03 background `StateWriter` and its tests |
| `notelikeus-core/src/http.rs`, `tests/http_replies.rs` | AUD-20 download hash check and test |
| `notelikeus-core/Cargo.toml` | `windows-sys` feature `Win32_Storage_FileSystem` |
| `notelikeus-app/src/service.rs`, `service/{backup,settings,diagnostics}.rs` | `Arc<LocalState>` + writer; flush before switch/sign-out/delete; `persist_durably`; complete-backup plan; tests and benchmark |
| `notelikeus-app/src/service/guest.rs` (new) | AUD-11 explicit guest import / keep separate |
| `notelikeus-app/Cargo.toml`, `desktop-rust/Cargo.lock` | `sha2` (already in the lockfile) for the guest fingerprint |
| `nlk-native/src/{controller.rs,controller/account.rs,main.rs,backup.rs}`, `ui/app.slint` | Saving status and errors, flush on leave/quit, complete backup with progress/cancel/verification, guest dialog |
| `nlk-native/tests/{ui,screens}.rs` | Flush before reading disk; rendered dialog and toast |
| `supabase/migrations/20261211000000_attachment_content_claims.sql` (new), `supabase/tests/database/notelikeus_attachment_content_claims.test.sql` (new) | AUD-06 content claims and 14 pgTAP tests |
| `workers/attachments/src/{index.ts,cors.ts,index.test.ts}` | AUD-06/19 hash, claim, conditional write, hash header, 9 tests |
| `web/package.json`, `web/package-lock.json` | AUD-14 dependency fixes |
| `docs/GUEST_ADOPTION.md` (new), `docs/BACKEND_ARCHITECTURE.md` | Guest contract and Rust behaviour |
| `docs/audits/2026-12-phase2-ui/` (new) | Screenshots |
| `.claude/launch.json` (untracked, local) | Added a Linux dev-server entry beside the Windows one |

Local Supabase was started for pgTAP (`npx supabase start -x …`) and stopped afterwards (`npx supabase stop`;
data volumes kept).

## Next steps (in order)
1. Run Windows CI on this change (V-1); review any failure in `durable.rs`'s Windows branch first.
2. Deploy order: database migration, then Worker.
3. AUD-11 for web and Kotlin (product decision + UI review), per `docs/GUEST_ADOPTION.md`.
4. R-1 option B (per-note storage) if 50k-note libraries matter; R-5 `nlk-tauri`; AUD-13 service split.

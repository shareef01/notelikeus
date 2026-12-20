# Remediation plan

> **Historical plan (superseded).** This records the 2026-12-09–14 audit response. Since then the
> web and native Rust guest-adoption choices shipped, Rust became the only Windows client, the Tauri
> experiment was removed (#574), and the licence is AGPL-3.0-only. Android guest adoption (R-4) is
> still open; see [`docs/GUEST_ADOPTION.md`](docs/GUEST_ADOPTION.md) and
> [`docs/audits/2026-12-20/RELEASE_READINESS.md`](docs/audits/2026-12-20/RELEASE_READINESS.md).
> Rows marked "open" below may therefore be stale.

Ordered by risk. IDs refer to `AUDIT.md`. "Done" items are in `IMPLEMENTATION_PROGRESS.md`.

## Phase 3 release gates (supersede Phase 1 status below)

- **P0:** run Windows persistence, DPAPI, sharing-violation, and shutdown tests on Windows; cross-target
  compilation alone is not sufficient. Finish backup restoration and writer crash qualification.
- **P0:** rehearse attachment rollout and rollback on isolated R2 + Supabase. Worker now rejects PUT
  before R2 writes by default if the claim RPC is missing; the migration-first sequence is documented.
- **P1:** React consent UI and authenticated desktop/mobile adoption flow verified. Kotlin still needs a
  durable guest/account boundary and explicit choice. Do not ship first-sign-in auto-upload as parity.
- **P1:** close full web E2E failures, Android runtime verification, editor round-trips and Compose
  coverage gaps before any production-readiness claim.

## Done this session
| ID | Change | Files |
|---|---|---|
| AUD-01 | `sync_all` for state temp file, `.prev` copy and image blobs | `desktop-rust/crates/notelikeus-core/src/store.rs`, `src/attachments.rs` |
| AUD-02 | Borrowed envelope: no deep clone of the library per save | `store.rs` |
| AUD-04 | Runtime validation of attachment RPC answers | `workers/attachments/src/index.ts` |
| AUD-05 | Log once per isolate when the rate-limiter binding is missing | `workers/attachments/src/rateLimit.ts` |
| AUD-07 | Correct guest-adoption and storage documentation | `docs/BACKEND_ARCHITECTURE.md` |

## Done in Phase 2
| ID | Change |
|---|---|
| AUD-18 (V-1 partly) | Crash-consistent store: `durable.rs`, rename rotation, write-through, lock retry, fault-injection tests. Windows type-checked only |
| R-1 / AUD-03 | Background `StateWriter` (option A), with `Arc<LocalState>` copy-on-write |
| V-2 | pgTAP run locally: 526/526. Web E2E still not run |
| R-2 / AUD-06, AUD-19 | Content claims in the database + Worker hash enforcement; R2 `onlyIf` not needed |
| AUD-20 | Download integrity check in the Rust client |
| R-3 / AUD-08 | Rust complete backup with progress, cancel, verification and completeness report |
| R-4 / AUD-11 (Rust) | Contract `docs/GUEST_ADOPTION.md`; Rust implements it |
| R-8 / AUD-14 | `npm audit fix` + override bumps; 0 advisories |

Still open from the list below: V-1 Windows execution; R-4 for web and Kotlin; R-1 option B; R-5 to R-10.

## Roadmap (Phase 1 list)

### P1 — before calling the release production-ready
- **V-1 Run the Windows build.** `cargo clippy/test --workspace --all-features --locked` on MSVC, and a
  manual crash test of AUD-01 (kill the process mid-save; check `.prev` fallback). The `.prev` sync
  path uses a write handle specifically for `FlushFileBuffers`; this has not executed on Windows.
- **V-2 Run pgTAP** (`npm run supabase:start && npm run supabase:reset && npm run supabase:test`) and the
  web E2E suite against local Supabase. Not run here (no Docker images, limited disk).

### P2
- **R-1 (AUD-03) Persistence off the UI thread / incremental storage.** Option A: a writer thread that
  receives `Arc<LocalState>` snapshots (requires state to be cheaply shareable — e.g. `Arc<Note>` values —
  rather than cloned) and coalesces saves. Option B: per-note sealed records plus an index, migrating
  `nlkr-state-v1` → v2 with v1 read support kept. Measure first with
  `cargo test -p notelikeus-core --release --test store -- --ignored --nocapture save_and_load_timings`.
- **R-2 (AUD-06) Content-addressed attachment writes.** Migration adding `content_sha256` to
  `note_attachments`; clients send `X-Content-SHA256`; Worker verifies the body hash, uses an R2
  conditional put on the fresh path, finalize refuses a differing hash for a committed row. Verify R2
  `onlyIf` semantics against a real bucket before relying on them. Keep v1 route behaviour for old clients.
- **R-3 (AUD-08) Rust "complete" backup** that downloads cloud-only images, matching web/Kotlin modes.
- **R-4 (AUD-11) Decide guest-adoption policy** and make Rust match (or document the difference in-app).
- **R-8 (AUD-14) Update build-time deps:** `npm audit fix` in `web/` for `cross-spawn`; bump
  `workbox-build`/overrides for `glob`/`minimatch`; re-run `npm test` (includes `dependencySecurity.test.mjs`),
  `npm run build`, and `verifyPagesArtifacts`.

### P3
- **R-5 (AUD-12)** Remove `nlk-tauri` from the workspace once confirmed unshipped.
- **R-6 (AUD-09)** State the web reminder limitation in user-facing feature docs.
- **R-7 (AUD-10)** Evaluate httpOnly-cookie session via a same-origin auth proxy (large change; only if
  the threat model requires it).
- **R-9 (AUD-16)** Optional `conflict_of` provenance field across schema and clients.
- **R-10 (AUD-15)** Add a `LICENSE` file stating all rights reserved, so `LicenseRef-AllRightsReserved`
  has a referent.

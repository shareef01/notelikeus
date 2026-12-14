# Notelikeus engineering audit — 2026-12-11

Baseline: branch `rust-ui-ux-polish-v2` at `daac2fbc`. Working tree before this audit had one
pre-existing modification, `gradlew` (line-ending/mode only; `git diff` shows no content change). It was
not touched.

Phase 1 audit host: Linux x86_64 (no Windows target installed, no Wrangler). Phase 2 (same day) added
the `x86_64-pc-windows-msvc` target for type-checking and clippy only (no Windows execution), and ran a
local Supabase stack for pgTAP. Phase 2 results are in §7. Every
claim below says how it was established: **[run]** = executed here, **[read]** = established by reading
source, **[doc]** = taken from repository documentation and not independently verified.

This audit was one working session, not an exhaustive line-by-line review of ~140k lines. Scope that
was not reviewed is listed in §6 rather than implied to be clean.

## 1. Verified architecture map

```
 web/ (React 19, TS, TipTap 3, Zustand, IndexedDB + WebCrypto, Workbox SW)
 composeApp/ + androidApp/ (Kotlin MP 2.4, Compose MP, Room + SQLCipher, Android + legacy Windows desktop)
 desktop-rust/ (Rust 2024 workspace)
   notelikeus-core   model, sealed store, crypto (AES-GCM + DPAPI), sync, attachments, HTTP (ureq)
   notelikeus-app    NotesService: account switching, sync orchestration, labels, filters, backup data
   nlk-native        Slint UI — the primary Windows client (`notelikeus.exe`)
   nlk-tauri         Tauri 2 shell over the same core — labelled "experimental" in its own header
   nlk-cli           small CLI (`nlk-rust`) over the core
            │ revision-checked RPCs (HTTPS)
 supabase/  40 migrations, 8 tables (all RLS-enabled), ~70 functions (2 SECURITY DEFINER, both pin search_path), pgTAP tests
 workers/attachments/  Cloudflare Worker over R2: PUT/GET/DELETE attachments, DELETE /v1/account, cron sweeps
 contracts/  shared JSON fixtures (backup v3/v4, cloud rows, sync scenarios, query parser, palette)
 .github/workflows/  11 workflows, all with a top-level `permissions:` block; every `uses:` is pinned to a 40-char SHA
```

Dependencies: all three clients depend on the Supabase RPC surface and the Worker; the Rust crates
depend inward (`nlk-native`/`nlk-tauri`/`nlk-cli` → `notelikeus-app` → `notelikeus-core`) with no cycles
**[read: Cargo.toml]**. Contracts are consumed as test fixtures by Rust (`notelikeus-core/tests/contracts.rs`),
web and Kotlin **[read]**.

Maintained vs legacy: `nlk-native` is the shipped Windows client (README, recent commits #515–#517).
Compose Desktop is described as "legacy Kotlin Windows" in `PRIVACY_POLICY.md`. `nlk-tauri` is
self-described experimental. No deletion was made (see finding AUD-12).

## 2. Baseline (before changes) **[run]**

| Check | Result |
|---|---|
| `cargo fmt --all -- --check` | clean |
| `cargo clippy -p notelikeus-core -p notelikeus-app --all-targets -D warnings` | clean |
| `cargo test -p notelikeus-core -p notelikeus-app -p nlk-cli` | 101 passed |
| `cargo test -p nlk-native` (Linux, Slint headless) | 34 passed |
| web `npm run lint` (oxlint) | 0 errors, 29 warnings (style: no-shadow, no-map-spread) |
| web `npm run typecheck` | clean |
| web `npm test` (Vitest) | 1547 passed |
| worker `lint` / `typecheck` / `test` | clean / clean / 175 passed |
| `npm audit --omit=dev` (web, worker) | 0 vulnerabilities |
| `npm audit` (web, incl. dev) | 8 (1 critical, 4 high, 3 moderate), all build-time tooling — AUD-14 |
| Kotlin `:composeApp:desktopTest` | 1080 tests, 0 failures, 4 skipped |
| Supabase pgTAP | not run in Phase 1. **Correction:** the stated reason (no images, ~13 GB free) was wrong: Docker and the Cargo target live on `/mnt/dev-data` (132 GB free). Phase 2 ran it: 41 files, 512 tests, all pass, before any database change |
| Workspace `--all-features` / Windows MSVC build | **not run** — environmental: Linux host, no Windows target |

## 3. Findings register

Severity: P0 security isolation / irreversible loss / broken build; P1 serious functional, sync,
integrity, auth, significant perf; P2 maintainability, a11y, parity, moderate; P3 docs and options.

Status legend: **Fixed+verified**, **Fixed, partly verified**, **Confirmed unresolved**,
**Suspected**, **Environmental**, **Trade-off** (intentional, documented), **Obsolete/incorrect**.

### AUD-01 — P1 — Rust Windows — Local store "flush to disk" did not reach the disk
- Where: `desktop-rust/crates/notelikeus-core/src/store.rs` `write_temp` (was `file.flush()`), `Store::save`
  `.prev` rotation via `fs::copy`; `notelikeus-core/src/attachments.rs` `Blobs::write`.
- Root cause: `std::fs::File::flush` is a no-op; there was no `sync_all`. Temp → rename publishes a file
  whose data may still be only in the OS cache. The `.prev` copy was also unsynced, so a power loss could
  damage both the current file and its only fallback. `nlk-native/src/settings.rs:140` and
  `nlk-native/src/backup.rs:38` already used `sync_all`; the most important file did not.
- Reproduction: power loss / hard reset shortly after an autosave (not reproducible in a unit test).
- Impact: possible loss of the whole local library or an image after a crash; `load` would then refuse
  to open (correctly — it never substitutes an empty library), but the data would be gone.
- Fix: `sync_all` on the temp file, on the `.prev` copy (opened with write access, which Windows
  `FlushFileBuffers` requires), and on attachment blobs.
- Regression test: `tests/store.rs::every_save_rotates_a_readable_previous_version` (rotation + fallback
  + no leftover temp files). The fsync itself cannot be asserted by a unit test.
- Status: **Fixed, partly verified** — behaviour verified on Linux; not compiled or run on Windows.
  Directory fsync after rename is not done (not available through std on Windows; NTFS journals the rename).
- **Phase 2:** superseded by AUD-18 (a full crash-consistency rework). Compiled and clippy-clean for
  `x86_64-pc-windows-msvc`; still not executed on Windows.

### AUD-02 — P2 — Rust Windows — Every save deep-cloned the whole account state (preliminary #1)
- Where: `store.rs` `Store::save` built `Envelope { state: state.clone() }`.
- Confirmed: yes. Every autosave cloned every note, then serialized and AES-GCM sealed the whole library.
- Fix: serialize a borrowed `EnvelopeRef` with the identical wire shape (no format change, old files load).
- Measured (release, Linux NVMe ext4, includes the new fsync; before → after, median of 5):
  100 notes 0.6 → 3.4 ms (fsync cost dominates); 1k 3.5 → 8.6 ms; 10k 41.6 → 46.1 ms; 50k 241 → 212 ms.
  Load: 0.2 / 2–3 / 22–25 / 156–159 ms. Raw output in VERIFICATION_REPORT.md.
- Remaining: whole-file write amplification is unchanged (a 1-character edit rewrites ~6.8 MB at 10k
  notes) and the save runs **on the UI thread** (`nlk-native/src/controller.rs` `save_editor` →
  `NotesService::update` → `Store::save`). At 10k notes that is a ~45 ms frame stall per autosave, at
  50k ~210 ms — over the 100 ms p95 target. See AUD-03.
- Status: **Fixed+verified** (clone removed); write amplification **Confirmed unresolved** (AUD-03).

### AUD-03 — P2 — Rust Windows — Synchronous whole-library persistence on the UI thread
- Evidence: AUD-02 measurements and call chain. Not replaced in this session: moving persistence to a
  writer thread requires either cloning state (what AUD-02 removed) or restructuring `NotesService`
  ownership (`Arc<Mutex<NotesService>>` held from Slint callbacks), and per-note storage is a format
  migration. Evidence justifies it only for libraries above ~10k notes.
- Status: **Confirmed unresolved** — roadmap item R-1.
- **Phase 2: Fixed, verified on Linux.** `notelikeus-core/src/writer.rs` `StateWriter`: one background
  thread per open account, a single-slot newest-wins mailbox (bounded at one pending snapshot), monotonic
  sequence numbers, and a status of `{submitted, durable, error}`. `NotesService` holds `Arc<LocalState>`
  and mutates through `Arc::make_mut`, so a submit is a pointer copy and the writer never sees a
  half-applied edit. A failed write is kept and retried with backoff (250 ms to 15 s), never dropped. Durability
  is acknowledged only from the writer's own `durable` counter: the editor footer says "Saving…" until
  then and "Not saved to disk yet: … · retrying" on error (one toast per error). Account switch, sign-out,
  account deletion, leaving the editor and quitting all wait for the writer (`flush`) and refuse to
  proceed if it cannot finish. Drop joins the thread after its last write. File format unchanged.
  Tests: `tests/writer.rs` (5), service and native tests updated; benchmarks in VERIFICATION_REPORT.md.

### AUD-04 — P2 — Worker — Attachment RPC answers were cast, not validated (preliminary #8)
- Where: `workers/attachments/src/index.ts` `authorizeAttachment` returned `parsed as AttachmentAuthz`.
- Root cause: only "is a non-null object" was checked. `{"allowed":"false"}` is truthy and would read as
  permission; a string `max_bytes` would make `body.byteLength > max_bytes` compare against a string.
  Exploitability is low (the database is trusted and the locally derived object key is still enforced),
  but a protocol drift would fail open instead of closed.
- Fix: `parseAttachmentAuthz` checks every field the Worker reads (booleans, strings, non-negative safe
  integers); a wrong-typed field → 502 "malformed", `null` → absent, unknown fields ignored.
- Regression tests: 5 cases in `index.test.ts` ("refuses an RPC answer with … as malformed") + 3 unit
  tests for `parseAttachmentAuthz`. Verified they **fail on the previous code** and pass now.
- Status: **Fixed+verified**.

### AUD-05 — P2 — Worker — Rate limiting off without any signal (preliminary #2)
- Confirmed: limiting is optional and fails open by design (`rateLimit.ts` header comment;
  `wrangler.toml.example`). The deploy workflow writes the binding by default (600/60 s), and a limiter
  that throws is logged (throttled). But a deployment **without** the binding (hand-edited config, or
  `rate_limit_requests = 0`) logged nothing.
- Fix: one `console.warn` per isolate when a proxied request (has `CF-Connecting-IP`) arrives with no
  binding; silent in local `wrangler dev`.
- Regression tests: `rateLimit.test.ts` "reports a missing limiter once per isolate…" and
  "stays quiet … in local development".
- Fail-open on limiter error: **Trade-off**, retained (documented; authorization is independent).
- Status: **Fixed+verified** (detection). Alerting on that log line is a deployment task (not in repo).

### AUD-06 — P2 — Worker/R2 — Concurrent PUTs of one attachment id can replace committed bytes (preliminary #3)
- Where: `index.ts` `putAttachment` — preflight (`already_live`) → `ATTACHMENTS_BUCKET.put` (line ~362,
  unconditional) → finalize.
- Scenario: requests X and Y for the same owner/note/attachment id both pass preflight before either
  finalizes. X writes and finalizes; Y then overwrites the object. If Y's bytes differ, the row's
  `size_bytes`/`mime_type` describe X while R2 holds Y. **[read]** — not reproduced against real R2.
- Who can trigger: only the owner (key is built from the verified user id), i.e. a buggy or malicious
  own client. Clients generate a fresh id per image, so honest clients only retry identical bytes.
  No cross-account impact.
- Proposed remediation (not implemented — needs a migration and real-R2 verification of conditional
  puts): store a SHA-256 in `note_attachments`, send it with the PUT, use an R2 conditional write
  (`onlyIf`) for the fresh path, and have finalize refuse a hash that differs from a committed row.
- Status: **Confirmed unresolved** (by reasoning) — roadmap R-2.
- **Phase 2: Fixed, verified with pgTAP and Worker tests (not against real R2).** An attachment id is
  bound to the SHA-256 of its first upload before any byte reaches R2:
  migration `20261211000000_attachment_content_claims.sql` adds `note_attachment_content_claims`
  (RLS on, no grants) and `claim_note_attachment_content` (SECURITY DEFINER, pinned `search_path`,
  first claim wins via `INSERT … ON CONFLICT DO NOTHING`, `content_conflict` otherwise, bounded at 200
  claims per note, refuses terminally deleted ids). The Worker hashes the body, verifies an optional
  `X-Content-SHA256`, claims, then skips the R2 write when the identical object is already there and
  stores `customMetadata.sha256` otherwise; GET returns the hash; the Rust client verifies it.
  Conflicting bytes now get 409 (they used to get `200 alreadyUploaded`, see AUD-19). Against a database
  without the migration the Worker logs once and keeps the old behaviour (PGRST202 → 503 mapping), so
  deploy order is migration first. R2 `onlyIf` was not needed: the database claim serialises writers.
  Tests: 14 pgTAP, 9 Worker.

### AUD-07 — P3 — Docs — Guest-adoption documentation contradicted the code (preliminary #10)
- Where: `docs/BACKEND_ARCHITECTURE.md` said "Guest notes never upload" and listed desktop storage as Room.
- Actual: web adopts guest notes into the account on a sign-in started from guest mode
  (`web/src/lib/local/adoptGuestNotes.ts`, intent-gated); Kotlin uploads them on the first sign-in on a
  device (`LocalAccountIsolator.kt` header); native Rust never adopts (`notelikeus-app/src/service.rs`
  `switch_to`, guest store kept separate).
- Fix: doc rewritten to describe all three, and the storage table now lists the Rust sealed store.
- Status: **Fixed** (documentation). The three-way behavioural difference is itself parity gap AUD-11.

### AUD-08 — Backups omit cloud-only images (preliminary #5)
- Web: **Obsolete** — `web/src/lib/backup/bundle/bundleTransfer.ts` has `device` and `complete` modes;
  `complete` downloads cloud-only images and reports skips. Kotlin: `MainViewModel.kt` offers a complete
  mode **[read: grep only]**.
- Rust native: **Confirmed, P2 parity gap** — `nlk-native/src/backup.rs:57` "local image bytes only"; the
  skip count *is* surfaced in the toast (`controller.rs:1633–1647`), so it is not silent.
- Status: Rust **Confirmed unresolved** — roadmap R-3.
- **Phase 2: Rust fixed, verified on Linux.** "Export with pictures" builds a plan while holding the notes
  briefly (`NotesService::backup_bundle_plan`), then downloads cloud-only pictures without them, with
  a progress toast ("3 of 12") and Cancel (nothing is written when cancelled). Each fetched picture is
  hash-checked by the HTTP client (AUD-20) and must sniff as an image. The finished archive is read back
  and each entry is checked against the manifest's size and SHA-256 before an atomic write. The toast
  says whether the backup is complete, and if not, how many pictures are missing and why.
  Tests: 5 in `nlk-native/src/backup.rs` (complete round trip with progress, unreachable picture,
  non-image response, cancellation, damaged archive), plus the existing v4 cross-client fixtures.

### AUD-09 — Web reminders are best-effort (preliminary #4)
- `web/src/lib/reminders/reminderScheduler.ts` documents that the service worker is killed when idle,
  overdue reminders fire on its next run, and a never-reopened browser does not fire them. The web has
  no reliable scheduled-notification API. **Trade-off**, documented in code; recommend stating it in
  `docs/PLATFORM_FEATURES.md` user-facing copy (R-6).

### AUD-10 — Web session token in localStorage (preliminary #7)
- `web/src/lib/supabase/client.ts` `persistSession: true` (supabase-js default storage). README §Security
  states this explicitly, and `web/public/_headers` ships a strict CSP (`script-src 'self'
  https://challenges.cloudflare.com`, `object-src 'none'`, `frame-ancestors 'none'`).
- **Trade-off**, accurately disclosed. A BFF/httpOnly-cookie design would be the alternative (R-7).

### AUD-11 — P2 — Cross-platform — Guest adoption differs on every client
- See AUD-07. A guest who signs in on Rust Windows does not get their notes into the account; on web
  and Android they do. **Confirmed unresolved**; needs a product decision (R-4).
- **Phase 2: contract written and implemented in Rust; web and Kotlin still differ.** `docs/GUEST_ADOPTION.md`
  sets the rule: sign-in moves nothing; the user explicitly chooses Import or Keep separate (or Not now);
  guest copies are removed only after the import is durable; no duplicates; asked once per set of notes
  per account. Rust: `notelikeus-app/src/service/guest.rs` + dialog, 4 tests including a failed import
  that leaves guest notes intact and retries without duplicates. Web adopts automatically on an
  intent-gated sign-in (no Keep separate choice); Kotlin uploads on first sign-in. Both are **Confirmed
  unresolved** against the contract: changing them changes shipped sign-in flows, so each needs its own UI review.

### AUD-12 — P3 — Multiple desktop implementations (preliminary #12)
- Three Windows shells exist: `nlk-native` (primary), Compose Desktop (legacy, shares Kotlin code with
  Android so costs little extra), `nlk-tauri` (experimental, 244 lines, separate data folder
  `NotelikeusRustExperimental`). `nlk-tauri` is compiled by CI's `--workspace --all-features` and adds
  a Tauri dependency tree. **Confirmed** maintenance overhead; not deleted (instruction: establish
  remaining purpose first). Recommendation R-5: drop `nlk-tauri` from the workspace once the owner
  confirms nothing ships it.

### AUD-13 — P3 — Rust services are large (preliminary #11)
- `notelikeus-app/src/service.rs` 2287 lines (≈ half tests), `nlk-native/src/controller.rs` 1965.
  **Confirmed** as a maintainability observation, not a defect. No refactor done: without a Windows
  build to run the UI, a large mechanical split risks regressions that the Linux test run cannot catch.

### AUD-14 — P2 — Supply chain — Vulnerable build-time dev dependencies
- `npm audit` (web): `cross-spawn` (via `patch-package`, critical, Windows command injection),
  `minimatch`/`glob` (via `workbox-build`, high), 3 moderate. Production deps: 0. Exposure is the
  build/postinstall environment, mainly Windows developer machines.
- Not changed: lockfile updates need network installs and re-verification of the `patch-package`
  patches and the `dependencySecurity.test.mjs` pins. **Confirmed unresolved** — R-8.
- **Phase 2: Fixed, verified.** By Phase 2 the set had changed to 5 advisories (cross-spawn critical, ws high,
  minimatch high, glob moderate, terser moderate). `npm audit fix` (no `--force`) updated cross-spawn
  7.0.6→7.1.2, terser 5.51.2→5.51.4 and ws 8.21.3→8.23.2 in the lockfile. The existing `workbox-build`
  overrides pinned vulnerable patches; they now pin `glob` 14.0.9 and `minimatch` 11.0.12 (same majors).
  `npm audit`: 0 in web, root and worker. Typecheck, lint (29 warnings, unchanged), Vitest 1547,
  tooling 10/10, and a production build including the workbox precache step all pass.

### AUD-15 — Rust licence metadata (preliminary #6)
- `desktop-rust/Cargo.toml` `license = "LicenseRef-AllRightsReserved"`; README §License "All rights
  reserved". Consistent. No `LICENSE` file exists in the repo; SPDX `LicenseRef-*` conventionally points
  at one. **Obsolete/incorrect** as a conflict; P3 note only.

### AUD-16 — Conflict provenance by title (preliminary #9)
- `web/src/lib/notes/conflictReview.ts` matches a copy to its original by title minus
  " (conflicted copy)", only when exactly one live note matches; otherwise the copy is reviewed alone.
  Documented in the file. Copies carry no link so every client can sync them as ordinary notes.
- Limitation: long titles are truncated before the suffix (`conflictResolution.ts:53`), so the original
  is never found for them; renaming either note breaks the pairing. **Trade-off**; a `conflict_of`
  column would be a protocol change across three clients and the database (R-9).

### AUD-17 — Database authorization (static) **[read]**
- All 8 tables enable RLS. Of ~70 functions, the 2 `SECURITY DEFINER` ones set `search_path`. Not
  executed: pgTAP (environmental). Static review did not inspect every policy body or GRANT.
- **Phase 2:** pgTAP executed against a local stack: 512/512 before changes, 526/526 after the claims
  migration (14 new). The new table has RLS and no grants; tests prove direct SELECT/DELETE are denied and
  anon cannot execute the claim.

## 4. Security summary
- No credential found committed in reviewed files; `wrangler.toml` contains only the public Supabase
  URL and states secrets go through `wrangler secret put`. A full secret scan of history was not run.
- Worker key derivation (`objectKey.ts`) is local and every RPC-returned key is compared against it
  (`index.ts` "NEVER trust a returned object_key") **[read]**.
- CI supply chain: all 11 workflows declare top-level `permissions:` and every third-party action is
  SHA-pinned **[run: grep]**. Job-level permission scoping was not reviewed workflow by workflow.
- Encryption: AES-256-GCM via the `aes-gcm` crate with DPAPI-wrapped key and owner-bound AAD
  (`store.rs` `aad()`); README correctly says "encryption at rest, not end-to-end".

## 5. Platform parity (high level; from code and `docs/PLATFORM_FEATURES.md`)

| Feature | Web | Android | Windows (Rust) |
|---|---|---|---|
| Notes, checklists, labels, pin, archive, trash | yes | yes | yes |
| Rich text | TipTap | yes | `nlk-native/src/document.rs` |
| Images | yes | yes | yes |
| Reminders | best-effort SW (AUD-09) | AlarmManager | tray |
| Guest → account adoption | intent-gated, automatic | first sign-in, automatic | explicit choice (Phase 2; contract in `docs/GUEST_ADOPTION.md`) |
| Complete backup (cloud images) | yes | yes | yes (Phase 2) |
| Local encryption | WebCrypto AES-GCM | SQLCipher | AES-GCM + DPAPI |

## 6. Not reviewed in this session
Kotlin source beyond targeted greps; web editor/TipTap round-tripping and RTL/IME; Android lifecycle,
WorkManager and migrations; UI/UX visual audit with screenshots; full RLS policy bodies; GitHub
Actions job-level permissions and secrets usage in detail; cross-platform document schema fixtures beyond listing.

## 7. Phase 2 (2026-12-11, later the same day)

### New findings

#### AUD-18 — P1 — Rust Windows — Crash consistency of the local store
- Phase 1 added fsync but left: `.prev` rotation by **copy** (a crash mid-copy damaged the fallback);
  plain `fs::rename` (no write-through on Windows, no parent-directory fsync on Unix); no retry when
  antivirus or the indexer holds the file (Windows errors 5/32/33); temp files from a crashed run left
  forever; and a save that would rotate a directory or other non-file away.
- Fix (`notelikeus-core/src/durable.rs`, used by `store.rs` and `attachments.rs`): write temp with
  `create_new` + `sync_all`; rotate current → `.prev` by **rename**; publish temp → current by rename;
  Windows uses `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)`, Unix fsyncs the parent directory; up to 7
  retries with backoff on transient locks; `Store::open` removes stale temps (other processes' and older
  than 60 s only); `save` refuses a non-file at either path.
- Fault injection (test-only, thread-local, zero cost in release): `durable::arm(point, nth, Fail|Crash)`.
  7 tests in `store.rs` `crash_tests`: crash while writing the temp, before rotation, between rotation
  and publish (the `.prev` is loaded), failure at every step (disk-full style) leaving the old state
  readable, crash while creating the data key, read-only folder (Unix), and stale-temp cleanup.
- Status: **Fixed, verified on Linux**; Windows **type-checked and clippy-clean only**. The
  `MoveFileExW` branch and AV-lock retries have not executed. CI's `desktop-rust.yml` runs these tests on
  `windows-latest`.
- Concurrent instances: each process writes uniquely named temps (pid + sequence) and only
  removes other processes' temps once they are 60 s old, so two instances cannot destroy each other's
  in-flight temp. Last writer wins on the state file itself; the app's single-instance handling was not re-reviewed.

#### AUD-19 — P2 — Worker — A retry with different bytes was told it succeeded
- Before Phase 2, a PUT to an already committed id answered `200 {alreadyUploaded: true}` whatever
  the body was (test "treats a repeated PUT … as already uploaded" sent `different-bytes`). A client
  could believe an image was stored that never was. Now 409 (`content_conflict`); identical bytes still
  answer 200 with no R2 write. **Fixed+verified** (Worker tests).

#### AUD-20 — P2 — Rust — Downloaded pictures were not integrity-checked
- `AttachmentsClient::download` accepted any bytes. It now checks `X-Content-SHA256` when the Worker sends
  it; a mismatch is a retryable network error, and nothing is cached or shown. Older Workers (no
  header) still work. **Fixed+verified** (`tests/http_replies.rs::downloads_are_checked_against_the_workers_content_hash`).

#### AUD-21 — P3 — Build — `nlk-tauri` does not build on Linux
- `tauri::generate_context!()` wants `icons/icon.png`; only `icon.ico` is tracked. CI builds the workspace
  on Windows only, so this is a Linux-only gap. `cargo clippy --workspace` on Linux fails there; all other
  crates are clean. **Confirmed, not changed** (experimental crate, R-5).

#### AUD-22 — The 4 skipped Kotlin tests
- All 4 are `DesktopDpapiWindowsTest` (real Crypt32 DPAPI), skipped by `assumeTrue(isWindows())` on
  Linux. `desktop.yml` runs `:composeApp:desktopTest` on `windows-latest`, where they execute.
  **Obsolete/incorrect** as a defect: the skip is correct and documented in the test.

### Coverage register

| Area | Files | How covered in Phase 2 | Remaining |
|---|---|---|---|
| Rust local store and durability | `notelikeus-core/src/{store,durable,attachments,writer}.rs` | read in full; 7 fault-injection + 5 writer + store tests **[run]** | Windows execution (CI) |
| Rust app service | `notelikeus-app/src/service.rs`, `service/{backup,guest,settings,diagnostics}.rs` | every mutation converted and re-tested; guest + backup tests **[run]** | split of the 2.6k-line file (AUD-13) |
| Rust native UI | `nlk-native/src/{controller,backup,main}.rs`, `ui/app.slint` | headless UI tests + rendered screens at 7 sizes × 2 themes + contrast **[run]** | real Windows window, DPI, IME, screen reader |
| Rust HTTP client | `notelikeus-core/src/http.rs` | download path read; loopback test **[run]** | other request paths only via existing tests |
| Worker | `workers/attachments/src/*.ts` | PUT/GET paths read in full; 194 tests **[run]** | real R2 and Cloudflare runtime |
| Database | 41 migrations + new one | pgTAP 526 **[run]**; new function read line by line | remote project untouched |
| Web | `web/src` | Vitest 1547 + tooling 10 **[run]**; guest-mode create/reload/phone width in a real browser **[run]** | Playwright E2E suite not run; signed-in flows not driven |
| Kotlin | `composeApp/src` | desktopTest suite **[run]**; guest code read (`LocalAccountIsolator.kt` header) | Android instrumentation, Compose UI |
| Supply chain | `web/package*.json` | `npm audit` 0 in all three packages **[run]** | Cargo `cargo audit` not run (tool not installed) |
| CI | `.github/workflows/*.yml` | read for Windows coverage of Rust and Kotlin | not executed here |

Not reviewed in Phase 2 either: the web editor (TipTap) round-tripping, RTL and IME; Android lifecycle and
WorkManager; job-level CI permissions; a history-wide secret scan.

## 8. Phase 3 recovery findings

| Finding | Impact and reproduction | Resolution evidence |
|---|---|---|
| AUD-23 (P1) Web stale guest consent | Open an offer for one note and create another guest note before clicking Import. The recovered copier read the new set and copied both. | RED reproduced with IndexedDB test; the import now validates the exact note set before writes. The UI refreshes a stale offer and guards old completion callbacks by account and offer identity. |
| AUD-24 (P2) Mobile adoption choices obscured | Sign in from guest mode at Pixel 5 width. The success toast initially overlaps the prompt text and first two choices. | Before/after screenshots; toast deferral RED→GREEN; focused authenticated Chromium and mobile-Chrome Playwright pass with a toast visibility assertion. |
| AUD-25 (P1) Attachment migration fallback | `PGRST202` on the claim RPC formerly permitted a successful PUT without database arbitration. | RED returned 200; GREEN returns 503 before R2 writes or finalization. Compatibility is explicit and for isolated legacy environments only; current hosted ordering not tested. |
| AUD-26 (P1) Rust sync pruned attachment cache before saving its new listing | A cloud listing removed an attachment, then the state write failed. The durable old listing still referenced the cached bytes, but sync had already deleted them. | `notelikeus-app/src/service.rs` defers pruning until a confirmed save. Loopback regression failed on the missing cached bytes before the fix and passed afterward. |
| AUD-27 (P1) Rust save retry observed a stale failure and could back off newer work | An in-flight older snapshot failed after a newer waiter began; the waiter received the older error, and a new snapshot queued before the failure could inherit backoff. A separate disk trace showed a successful retry exceeding the editor's 400 ms wait. | Track failed sequences and skip stale backoff; give editor retries after a known failure a 2 s wait without increasing the ordinary 400 ms wait. Writer tests and the unchanged native failure-recovery assertion passed, including a targeted 500 ms sync delay. |

Web consent now matches the visible three-choice Rust design. Kotlin guest/account isolation remains
open. The targeted coverage above does not supersede Windows, Android, real R2, backup restoration,
editor interoperability, or full application accessibility release gates.

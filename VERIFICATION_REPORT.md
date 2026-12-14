# Verification report — 2026-12-11

Phase 1 results first; Phase 2 (same day, later) is in its own section below and supersedes the
verdict.

Host: Linux x86_64, rustc 1.100.0, Node 24.22.3, OpenJDK 21.0.13. Every result below was produced in
this session; nothing is copied from earlier reports.

## Results after changes

| Check | Before | After |
|---|---|---|
| `cargo fmt --all -- --check` | clean | clean |
| `cargo clippy -p notelikeus-core -p notelikeus-app --all-targets --locked -- -D warnings` | clean | clean |
| `cargo test -p notelikeus-core -p notelikeus-app -p nlk-native --locked` | 135 passed (101 core/app/cli + 34 native) | 136 passed, 1 ignored (benchmark) |
| `workers/attachments`: lint, typecheck | clean | clean |
| `workers/attachments`: `npm test` | 175 passed | 185 passed |
| New worker tests against the **old** `index.ts` | — | 8 of the new tests fail (as intended) |
| web: lint / typecheck / `npm test` | 29 warnings / clean / 1547 passed | unchanged (no web source changed) |
| `npm audit --omit=dev` web + worker | 0 | 0 |
| Kotlin `./gradlew :composeApp:desktopTest` | BUILD SUCCESSFUL, 1080 tests: 0 failures, 0 errors, 4 skipped | — (no Kotlin source changed) |

## Not verified (environmental)
- Windows MSVC build, DPAPI path, `FlushFileBuffers` on the `.prev` write handle (no Windows target).
- `cargo clippy/test --workspace --all-features` (includes `nlk-tauri`, not built here).
- Supabase pgTAP and authorization tests (no local Supabase images; ~13 GB free disk).
- Web Playwright E2E and audit-ui suites; Android instrumented tests; Wrangler deploy validation.
- A crash/power-loss test of AUD-01 — fsync behaviour is not observable from a unit test.
- UI/UX screenshots: no runnable Windows UI here; web UI not visually re-audited this session.

## Persistence benchmark (AUD-02/03)

`TMPDIR=<on-disk dir> cargo test -p notelikeus-core --release --locked --test store -- --ignored --nocapture save_and_load_timings`
on ext4/NVMe. Each note ≈ 470 bytes of content plus a label. Save = median of 5.

Before (HEAD `store.rs`, clone, no fsync):
```
notes=   100 file=      67 KiB save_median=587.02µs     load=201.982µs
notes=  1000 file=     678 KiB save_median=3.523376ms   load=2.03463ms
notes= 10000 file=    6822 KiB save_median=41.621002ms  load=22.205694ms
notes= 50000 file=   34283 KiB save_median=241.057532ms load=156.182419ms
```
After (borrowed envelope + `sync_all`):
```
notes=   100 file=      67 KiB save_median=3.426367ms   load=213.297µs
notes=  1000 file=     678 KiB save_median=8.638446ms   load=3.143647ms
notes= 10000 file=    6822 KiB save_median=46.056721ms  load=25.226839ms
notes= 50000 file=   34283 KiB save_median=211.779593ms load=159.429921ms
```
Reading: durability costs ~3–5 ms per save (fsync); removing the clone saves ~30 ms at 50k notes.
A first run on `/tmp` (tmpfs, where fsync is free) was discarded as unrepresentative.
Windows numbers (NTFS + Defender) are expected to differ and were not measured.

## Phase 1 production-readiness verdict (superseded below)
**Not established.** No release-blocking defect was found in the code reviewed, and the fixes made are
verified on Linux, but the Windows client was not built or run, the database authorization suite was
not executed, and large parts of the Kotlin, web editor and UI surface were not reviewed in this session
(AUDIT.md §6). Those must pass before a production-ready claim is justified.

## Phase 2 results

Every number below was produced by a command run in Phase 2. "Phase 1 end" is the state after the
Phase 1 fixes.

| Check | Phase 1 end | Phase 2 end |
|---|---|---|
| `cargo fmt --check` (workspace) | clean | clean |
| clippy `-D warnings`, Linux, `--workspace --all-features --tests` | not run | clean for every crate except `nlk-tauri` (AUD-21, Linux-only icon gap, unchanged code) |
| clippy `-D warnings`, `--target x86_64-pc-windows-msvc`, core/app/native/cli with tests | not run | clean (type-check only; nothing executed on Windows) |
| `cargo test --workspace --exclude nlk-tauri --all-features` | 136 passed, 1 ignored | **158 passed, 0 failed, 2 ignored** (both ignored tests are benchmarks) |
| Worker lint / typecheck / tests | clean / clean / 185 | clean / clean / **194** |
| Supabase pgTAP (local stack) | not run | **42 files, 526 tests, PASS** (512 before the new migration, 14 new) |
| web typecheck / lint | clean / 29 warnings | clean / 29 warnings (exit 0) |
| web Vitest / tooling tests | 1547 / not run | **1547 / 10** |
| web production build (placeholder env, includes workbox precache) | not run | succeeds, 58 precache entries |
| `npm audit` (incl. dev) web / root / worker | 8 / 0 / 0 | **0 / 0 / 0** |
| Kotlin `:composeApp:desktopTest --rerun` | 1080: 1076 passed, 4 skipped | 1080: **1076 passed, 4 skipped**, 0 failed (forced re-run; a first run was UP-TO-DATE and is not counted) |
| Native rendered screens (Slint software renderer) | 1 test | 1 test, now also the guest-notes dialog and backup progress toast; 28 PNGs |
| Web UI in a real browser (built-in browser, Vite e2e mode with loopback placeholders) | not run | guest mode: create note, autosave status, reload persistence, no console errors, 375 px width with no horizontal overflow |

Baseline comparison: Rust 136 → 158, Worker 185 → 194, Web 1547 → 1547 (+10 tooling), Kotlin 1080 (4
skipped) → 1080 (4 skipped), pgTAP 0 → 526. No test was removed, skipped or weakened. Existing Worker tests
that expected different bytes to be "already uploaded" (AUD-19) now send identical bytes, and a new test
asserts that different bytes get 409.

### Persistence: editor responsiveness vs durability (AUD-03)

`NLK_BENCH_DIR=<dir> cargo test -p notelikeus-app --release -- --ignored --nocapture edit_latency_versus_durability`.
"edit" = time on the calling (UI) thread for one edit; "burst" = an edit made while the writer still
holds the previous snapshot (copy-on-write clone); "durable" = submit until the writer reports it on disk.

NVMe (ext4):

| Notes | edit p50 | burst edit p50 / p95 | durable p50 / p95 |
|---|---|---|---|
| 1k | 10.9 µs | 0.17 / 0.96 ms | 7.1 / 7.8 ms |
| 10k | 8.5 µs | 3.6 / 12.8 ms | 26 / 28 ms |
| 50k | 11.8 µs | 18.7 / 50.5 ms | 165 / 168 ms |

SATA disk: edit p50 12–18 µs at every size; burst p95 0.9 / 9.4 / 46 ms; durable p50 374 / 392 / 809 ms.

Before (Phase 1 end), the same edit blocked the UI thread for the whole save, 46 ms at 10k and 212 ms
at 50k notes on NVMe, plus the rollback clone of the state per mutation (6 ms / 40 ms). After, a single
edit costs about 10 µs on the UI thread at any size. In continuous typing at 50k notes, p95 is 50 ms,
because the copy-on-write clone happens while the writer holds the previous snapshot. That is under the
100 ms target but not free; per-note storage (R-1 option B) would remove it.

### UI/UX evidence

`docs/audits/2026-12-phase2-ui/`: native frames (light, dark, contrast theme, 640×480 and 1280×720,
guest-notes dialog, backup progress toast) from `NLK_SCREENSHOT_DIR=… cargo test -p nlk-native --test screens`,
and web screenshots (editor and list at 1024×768, list at 375×812). Observations: the guest-notes dialog
puts default focus on "Not now" (the non-deciding choice) and does not style Import as destructive;
all three buttons fit at the 640×480 minimum window. Not covered: a real Windows window (DPI, IME,
Narrator), signed-in web flows, the Playwright suite.

### Not verified in Phase 2
- Anything executing on Windows: `MoveFileExW` write-through, AV-lock retries, DPAPI, the 4 DPAPI
  Kotlin tests. CI (`desktop-rust.yml`, `desktop.yml`) runs these on `windows-latest`; it was not triggered.
- Real power loss. The fault-injection tests simulate a crash at each step; they cannot show what the
  disk keeps after power is cut.
- Real Cloudflare R2 and Workers runtime (the Worker is tested against in-memory doubles).
- The deployed Supabase project (only the local stack was used; nothing was applied remotely).
- Web Playwright E2E, Android instrumentation, `cargo audit`.

## Production-readiness verdict (Phase 2)
**Not yet established; close for the Rust client on Linux evidence.** No P0 defect is known. The
P1 crash-consistency work (AUD-18) and the move of persistence off the UI thread (AUD-03) are
implemented and tested, but they have only been type-checked for Windows, the platform they protect.
Before a production-ready claim:
1. A green Windows CI run of `desktop-rust.yml` and `desktop.yml` on this change.
2. Apply the claims migration before deploying the Worker (the Worker tolerates the reverse order but
   then does not enforce content identity).
3. Decide and ship guest adoption for web and Kotlin (AUD-11), or state the difference in-app.

## Phase 3 recovery — interim release matrix

| Check | Local evidence |
|---|---|
| Supabase `npm run supabase:test` | 529 passed across 42 files, against the existing local stack. No remote connection or reset. |
| Worker `npm run lint && npm run typecheck && npm test` | 197 passed, lint and typecheck clean. R2 in-memory doubles only. |
| Web `npm test` | 1556 unit + 10 tooling passed at pre-toast-fix milestone. Latest focused Vitest: 20 passed, and `npm run typecheck` passed. |
| Web authenticated Playwright | `account-switch.spec.ts`: 4 passed across Chromium and mobile Chrome after the toast fix; local Supabase, two browser contexts. First full run: 334 passed, 10 skipped, 2 first-reload aborts. After waiting for editor close and browser history traversal: 12/12 focused, then 336 passed / 10 skipped / 0 failed on the full rerun. |
| Web release build and security headers | CI placeholder origin/key; production-mode build, 58 precache entries, Pages artifact check, bundle secret scan (5 tests) and header parity passed. Not a verification of deployed configuration. |
| Migration/deploy tooling | 8 generated Worker-config cases and 7 migration-list gate cases passed (LF index copy for the shell gate because this working tree has CRLF). |
| Dependency advisory check | `npm audit --json` reports 0 in root, web and Worker. Does not establish absence of other vulnerabilities. |
| Android / Kotlin | `:composeApp:desktopTest --rerun`: 1076 passed, 4 Windows-only skips. `:androidApp:assembleDebug` and `:androidApp:lintDebug` passed. `:composeApp:connectedDebugAndroidTest :androidApp:connectedDebugAndroidTest` passed on isolated API 35 (8 Compose + 14 app, 0 skipped); not a Kotlin guest-adoption verification. |
| Kotlin Room v13 guest storage and recovery | 1096 desktop tests passed, 4 Windows-only skipped; 823 Android JVM tests passed. Cases cover file-backed rollback/reopen, Room/epoch interruption recovery, desktop bundled and encrypted JDBC migration, Robolectric SupportSQLite, and the opt-in raw owner/epoch/generation fence (including reads suspended across a switch). No v13 emulator or production adoption verification. |
| Rust (Linux) | `cargo test --locked --workspace --exclude nlk-tauri --no-fail-fast`: 162 reported passed (10 environment-gated, not live), 0 failed, 2 ignored. Prior 159/1/2 run exposed editor retry after a disk failure; sequence-aware wait/backoff regressions and slow-sync recovery passed. Native restart harness now uses the production clean shutdown flush. `nlk-tauri/icons/icon.png` still blocks the full workspace. Logs `notelikeus-writer-full-non-tauri.log` and `notelikeus-writer-{red,green}-*.log`. |
| Windows / hosted R2 | A real subprocess exit after rotation and before publish was exercised on Linux (`cargo test --locked -p notelikeus-core subprocess_exit_between_rotation_and_publish_recovers_previous_state`); MSVC test typecheck and Clippy passed. Existing Windows CI runs the test when triggered. No verified native Windows execution, sharing-violation retry, power-loss, or isolated hosted R2 run. |

Logs: `$TMPDIR/notelikeus-phase3-*.log`. Web adoption mobile before/after screenshots: `notelikeus-phase3-ui-before/` and `notelikeus-phase3-focused-artifacts/` in `$TMPDIR`.

**Verdict: Not production-ready.** See the prioritized open gates in `REMEDIATION_PLAN.md`.

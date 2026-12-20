# Verification report — 2026-12-20

> **Phase 2 update (2026-12-20):** Historical Phase 1 verification at `4f4b2e6f`. Phase 2 commands,
> independent QA results and platform limits are in
> [`../2026-12-20-phase2/VERIFICATION_REPORT.md`](../2026-12-20-phase2/VERIFICATION_REPORT.md).

Commands were run from `/home/shareef01/Development/Projects/Active/Notelikeus` unless noted. Results
are the actual outputs recorded during this pass. Nothing was deployed or pushed.

## 1. Environment

- Linux 7.0.0-48-generic x64, AMD Ryzen 7 4800H (16 threads), 15 GiB RAM, ~13 GB free disk.
- Node 24.22.3, npm 11.19.1, pnpm 12.23.0; Python 3.14.4; JDK 21.0.13.1; Rust 1.100.0; Docker 29.1.3;
  Supabase CLI 3.0.0; Playwright Chromium 158.0.8127.18 (cached at `/mnt/dev-data/archive/user-caches/ms-playwright`).
- No Windows host, no Android device/emulator attached, no Firefox/WebKit/Edge re-run locally.

## 2. Baseline (before edits)

| Check | Command | Result |
|---|---|---|
| Git | `git status`, `git log` | Clean tracked tree; untracked `.audit/` preserved; branch `audit/android-reliability` at `ae327d80`, 7 commits over origin/main `f46b3232` (local `main` stale at `35d616d0`) |
| Web lint | `cd web && npm run lint` | 0 errors, 39 warnings (pre-existing) |
| Web types | `cd web && npm run typecheck` | exit 0 |
| Web unit | `cd web && npm test` | 218 files, **1721 passed**, 0 failed/skipped |
| Rust fmt + check | `cd desktop-rust && cargo fmt --all -- --check && cargo check --workspace --all-features --locked` | exit 0 (59.82 s) |
| Worker | `npm --prefix workers/attachments test`, `run typecheck`, `run lint` | 8 files / **198 tests passed**; typecheck exit 0; 0 warnings/errors (agent run) |
| pgTAP | `supabase test db` | 44 files / **541 tests passed** (agent run, before new migration) |

## 3. Final web verification

Build used for the final targeted Playwright run: `cd web && npx vite build --mode e2e --outDir dist-e2e-lead --emptyOutDir` (exit 0; 57 precache entries). Production build: `VITE_SUPABASE_URL=https://placeholder.supabase.co VITE_SUPABASE_ANON_KEY=… npm run build` (exit 0), `node scripts/verifyPagesArtifacts.mjs` (exit 0). A bare `npm run build` without a Supabase URL fails intentionally at the CSP pin step (`Cannot pin CSP: VITE_SUPABASE_URL is not a pin-able origin (empty)`), as documented.

| Check | Command | Result |
|---|---|---|
| Unit (final) | `cd web && npm run lint && npm run typecheck && npm test` | **218 files / 1718 tests passed**; lint 0 errors / 39 warnings; typecheck exit 0. Baseline 1,721 → +3 `__bold__` tests, +3 web-pwa focus/labels/settings tests, +1 unpaired-conflict test, −10 test-only legacy-helper tests removed with the dead helpers = 1,718. |
| Audit UI matrix (pre-fix baseline) | QA mirror of `npm run test:audit-ui` (5 specs × 4 locale projects, retries off) | **184 passed / 0 failed / 0 skipped / 0 flaky** (236.5 s) |
| Audit UI matrix (final build) | `cd web && npm run test:audit-ui` | **184 passed / 0 failed / 0 skipped (4.1 m)** |
| Isolated UI surfaces | `ui-ux-surfaces.spec.ts` (Chromium dev fixture) | **12 passed / 0 failed / 0 skipped** |
| Targeted Playwright (final) | `npx playwright test e2e/ux-polish-2026-12-20.spec.ts e2e/outdated-database.spec.ts e2e/accessibility.spec.ts e2e/dialog-a11y.spec.ts e2e/editor-focus.spec.ts e2e/ui-ux-fixes.spec.ts --project=chromium --project=mobile-chrome` | **72 passed / 0 failed / 2 skipped** (2.2 m; skips are desktop-only or forced-colors-only cases in the mobile project) |
| Focus regression | `npx playwright test e2e/editor-focus.spec.ts --project=chromium --project=mobile-chrome --project=firefox` (agent) | **18 passed** (first run had 3 Convert-to-text failures; fixed; rerun green) |
| Accessibility/dialog (agent) | `… e2e/accessibility.spec.ts e2e/dialog-a11y.spec.ts --project=chromium --project=mobile-chrome` | **31 passed, 1 skipped** |
| Related editor specs (agent) | `… editor-formatting rich-text checklist-long-item editor-layout-state focus-after-removal` | **37 passed, 1 skipped** |
| Labels/settings specs (agent) | Batch `dialog-a11y accessibility labels-journey settings-sidebar ui-ux-fixes` | 54 passed, 2 failed on stale "Work"/"Home" selectors; selectors updated; rerun **20 passed** |
| Runtime probes | Lead + web-pwa | `__bold__` before/after; title Enter 3/5 bad → 5/5 good; toast 195×158 → **275×50** at 390; Filters Show at y=962 → **576 of 640**; blocking-error create buttons **0**; forced-colors before/after screenshots |
| Guest-only E2E (QA, partial) | Chromium subset | **16 passed / 0 failed / 0 skipped**; stopped at wrap-up, not a full result |
| Production build | `npm run build` with placeholder env + `verifyPagesArtifacts` | exit 0 both |

Not run on web: full 8-project E2E, WebKit/Edge/Firefox projects for the final browser runs, Supabase
authenticated specs, real service-worker update across two builds, real screen reader, OS zoom, real
forced-colors OS theme. Firefox was exercised by the web-pwa agent for `editor-focus.spec.ts` (18
passed across 3 projects). The full audit matrix result above is a fresh post-fix run.

## 4. Final Rust verification

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | exit 0 |
| `cargo check -p nlk-native --all-targets` (agent) | exit 0 |
| `cargo clippy -p nlk-native --all-targets` (agent) | exit 0, no warnings |
| `cargo test -p nlk-native --lib` | **44 passed**, 0 failed |
| `cargo test -p nlk-native --test rtl` | **1 passed**, 0 failed (headless Slint software renderer + pixel assertions) |
| `cargo test -p nlk-native --test ui` | **1 passed**, 0 failed |
| Rendered evidence | `/tmp/nlk-rtl-shots/*.png` copied to `evidence/windows/` |

Lead's final run after the "Pure black" copy change: fmt + lib 44 + rtl 1 + ui 1 all pass (exit 0).
Not run: full workspace `cargo test`, Windows MSVC build/runtime, live Supabase Worker tests, DPAPI/
tray/real-font/IME checks, `screens`/`focus_screens`/`perf` targets.

## 5. Android verification

| Command | Result |
|---|---|
| Pre-fix red | `:composeApp:testDebugUnitTest --tests EditorAutosaveInFlightTest` | **4 tests, 3 failed** (`insert` expected 1, was 2) |
| Editor suite (final) | `:composeApp:testDebugUnitTest --tests "com.aus.notelikeus.ui.editor.*"` | **153 passed**, 0 failed/skipped |
| Discard regression (review follow-up) | `:composeApp:testDebugUnitTest --tests EditorAutosaveInFlightTest :composeApp:detekt` | **5 passed** (4 original + new discard-waits/refuses-queued test), 0 failed; **detekt 0 results**; BUILD SUCCESSFUL (2m 18s) |
| Reminder + detekt | `…ReminderAlarmReconcilerTest …ReminderDeliveryGateTest …AndroidSyncManagerReminderTest …ReminderSchedulerTest :composeApp:detekt :androidApp:detekt` | **19 tests passed**, 0 failed; **detekt 0 issues** on both modules |
| Android app unit | `:androidApp:testDebugUnitTest` | **27 passed** (18 AppFunctions + 9 MainActivity Robolectric) |
| Desktop compile | `:composeApp:compileKotlinDesktop` | BUILD SUCCESSFUL |
| Baseline | not re-run | Only focused suites and compile run; full `testDebugUnitTest`, `desktopTest`, `lintDebug`, `assembleDebug`, instrumentation and emulator were not run. |

Not run: emulator/device, instrumentation, reminder firing/cold `goAsync`+Koin receiver, guest
sign-in live flow, account switching live, live Supabase. These are source/unit verified only. This
is why AND-02 and AND-G1 are labelled accordingly.

## 6. Backend verification

| Command | Result |
|---|---|
| `npm --prefix workers/attachments test` | 8 files / **198 passed** |
| `npm --prefix workers/attachments run typecheck` | exit 0 |
| `npm --prefix workers/attachments run lint` | 0 warnings, 0 errors |
| `node --test scripts/ops/attachments-worker-deploy.test.mjs` | 8 pass |
| `supabase test db` before migration | 44 files / **541 passed** |
| New pgTAP before migration (negative control) | **5 tests, 2 failed** (lock assertions) |
| New pgTAP after migration | **5/5 passed** |
| `supabase test db` after migration | 45 files / **546 passed** |
| New pgTAP after review arity fix (7-arg call A, 6-arg call B) | **5/5 passed** (single file re-run; full suite not repeated after the test-only arity tweak) |
| `bash scripts/ops/wipe-lock-race.test.sh`; `note-write-race.test.sh` | exit 0 (2 checks; 5 checks) |
| Two-session `apply_note_delete` vs finalize | Before: both committed, live row on tombstone (`notes=0, tombstones=1, attachments_live=1`); after: finalize blocked then `note is tombstoned`, `attachments_all=0` |
| Contract tests | `quick vitest run src/lib/contract/rpcSignatureContract.test.ts src/lib/contract/crossClientContract.test.ts` | 2 files / **22 passed** |
| Local DB state | owner's existing local container `supabase_db_notelikeus` started and stopped; probe users/rows cleaned, counts restored; new function body applied manually **without** migration-history row; no hosted access |

Not run: full local Supabase API stack and Worker lifecycle/account-deletion E2E, hosted migration
or verification. The two-session race script is temporary, not committed to CI (DB-03).

## 7. Design and QA verification

- Design: 329 states, 373 screenshots, 9 viewports × light/dark/true black; zero horizontal overflow,
  zero console errors; P0/P1 none; D-01…D-14.
- QA: 42 axe scans → only diagnostics and labels (both fixed); keyboard/focus/reduced-motion/reflow/
  text-scaling/forced-colors checks; 184 audit tests; perf table in `PERFORMANCE_REPORT.md`.
- Screen-reader speech, physical devices, Windows runtime and OS-level forced colors were not
  available.

## 8. Final gates

| Gate | Result |
|---|---|
| Web lint/typecheck/unit | PASS (0 errors, 1718 tests) |
| Web production build + Pages artifacts | PASS |
| Web targeted Playwright | PASS (72 pass, 2 skipped) |
| Web audit UI matrix | **184 passed / 0 failed / 0 skipped (4.1 m)** |
| Rust fmt/check/lib/RTL/UI tests | PASS on Linux (Windows unverified) |
| Android focused unit/detekt/compile | PASS (full suite/device unverified) |
| Worker tests/typecheck/lint | PASS |
| pgTAP + race verification | PASS locally (546 tests; hosted unverified) |
| Release readiness | **Not production-ready** — see `RELEASE_READINESS.md` |


## 9. Independent review

An independent reviewer inspected the integrated diff, the migration lock order, the Rust
direction code and the documentation claims, and did not re-run the suites. Verdict: **approve the
code for merge**, no production-code blockers, with four should-fix items; all four were addressed
and the reviewer was asked to confirm the narrow follow-ups:

1. **pgTAP arity** — call A now exercises the 7-argument Worker path; call B remains the 6-argument
   compatibility overload; test re-run 5/5.
2. **Android discard vs in-flight autosave** — `discardUnsavedChanges` now waits for a running
   write under `saveMutex` before reading the saved note/releasing staged bytes, and suppresses
   writes queued after discard; regression test added.
3. **Reminder catch-up wording** — comments/CHANGELOG now state that only future reminders are
   re-armed and a missed past reminder is not replayed (AND-R3); open documentation item.
4. **RTL verification wording** — narrowed to direction assertions for cards/editor and pixel
   checks for reading/checklist/review, plus the rendered frames.

The reviewer's nits were also fixed (UX_REVIEW date typo, README required-check link, desktop-rust
README "Pure black"). This approval covers the code diff only; the release blockers in
`RELEASE_READINESS.md` remain in force.

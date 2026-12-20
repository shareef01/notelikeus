# Implementation ledger — 2026-12-20

> **Phase 2 update (2026-12-20):** Historical Phase 1 ledger (starting HEAD `ae327d80`, final
> `4f4b2e6f`). Phase 2 continuation, status changes and new evidence are in
> [`../2026-12-20-phase2/CLOSURE_LEDGER.md`](../2026-12-20-phase2/CLOSURE_LEDGER.md).

Branch `audit/2026-12-20-comprehensive`, starting HEAD `ae327d80`. Every row records owner, status,
acceptance criteria and the verification actually run. "Unverified" is stated where a platform
could not be executed.

## 1. Workstreams and ownership

| Task | Owner | Scope | Status | Acceptance / verification |
|---|---|---|---|---|
| T1 Web/PWA | `web-pwa` | `web/src`, `web/e2e` | **Complete** | 7 confirmed findings fixed; 1727 unit tests at hand-off; targeted Playwright across Chromium/mobile/Firefox; axe clean on changed surfaces. See WEB-01…07. |
| T2 Windows/Rust | `rust-desktop` | `desktop-rust/crates` | **Complete (Linux/headless verified)** | RTL alignment + live checklist row; `cargo fmt`, clippy, 44 lib tests, `rtl` test, `ui` test; Windows runtime unverified. |
| T3 Android/Kotlin | `android` | `androidApp/src`, `composeApp/src` | **Complete for fixes; G-1 open** | Autosave in-flight fix + reminder reconciliation/gate; 153 editor tests, 19 reminder/detekt tests, 27 androidApp tests, desktop compile. Guest adoption assessed and left open. |
| T4 Backend/security | `backend-sec` | `supabase`, `workers/attachments`, `contracts` | **Complete for DB-01; DB-02 open** | pgTAP 5/5 new, 546/546 full, negative control 2 fail before; two-session repro before/after; Worker 198 tests; contract 22 tests. |
| T5 Design/UX | `design-ux` | read-only | **Complete** | 329 states, 373 screenshots, 9 viewports × themes; D-01…D-14 with evidence; zero overflow/console errors. |
| T6 QA/a11y/perf | `qa` | read-only | **Complete** | Audit UI 184/184, surfaces 12/12, 42 axe scans, keyboard/focus/forced-colors/reflow, perf table 0–10k. |
| T7 Architecture | `architecture` | read-only | **Complete** | Architecture, docs contradictions, CI/release, dead code, layering; ARCH-01…11. |
| T8 Lead integration | `lead` | cross-cutting + docs | **Complete** | `__bold__` parity; D-01/02/04/05/10/13; forced-colors; dead-code cleanup; docs; independent review; final verification. |

## 2. Findings ledger

### Fixed and verified

| ID | Sev | Owner | Change | Regression evidence |
|---|---|---|---|---|
| WEB-01 | P1 | web-pwa | Enter in title → body focus synchronously | `e2e/editor-focus.spec.ts` (5/5 clean); 3/5 failure before |
| WEB-02 | P2 | web-pwa | `[] ` only in empty note; trigger cleared | `editor-focus.spec.ts` |
| WEB-03 | P2 | web-pwa | Checklist/text mode focus + `useLayoutEffect` content sync | `editor-focus.spec.ts` (18/18 across 3 projects) |
| WEB-04 | P2 | web-pwa | `closeOnEscape` ref in `useFocusTrap` | `useFocusTrap.test.ts`, `dialog-a11y.spec.ts` |
| WEB-05 | P2 | web-pwa | Labels accessible name includes count | `LabelsScreen.test.tsx`, axe in `accessibility.spec.ts` |
| WEB-06 | P2 | web-pwa | Diagnostics `<pre>` focusable + labelled | axe + keyboard in `accessibility.spec.ts` |
| WEB-07 | P3 | web-pwa | One sign-in-or-create row | `ProfileSheet.test.tsx`, runtime probe |
| WEB-08 | P2 | lead | `__bold__` parse/preview parity | `richNoteDocument.test.ts`, `markdown.test.ts`; runtime before/after |
| WEB-09 | P2 | lead | Toast `w-max` | `ux-polish-2026-12-20.spec.ts` (context) |
| WEB-10 | P2 | lead | Sticky Filters actions | `ux-polish-2026-12-20.spec.ts` 320×640 |
| WEB-11 | P2 | lead | New note clears narrowing | `ux-polish-2026-12-20.spec.ts` |
| WEB-12 | P2 | lead | Blocking error hides create/filter controls, declines `N` | `outdated-database.spec.ts` |
| WEB-13 | P2/P3 | lead | Forced-colors selected states + swatch hue | `accessibility.spec.ts` (Chromium forced-colors) |
| WEB-14 | P3 | lead | Unpaired copy "Keep this copy" | `ConflictReviewDialog.test.tsx` |
| WIN-01/02 | P3 | rust-desktop | RTL alignment + live checklist | `view.rs`, `document.rs`, `tests/rtl.rs` (pixel), rendered PNGs |
| WIN-03 | P3 | lead | "Pure black" copy | `tests/ui.rs` |
| AND-01 | P2 | android | Autosave in-flight write not cancelled | `EditorAutosaveInFlightTest` (3 red before, 4 green after) |
| AND-02 | P2 | android | Reminder alarm reconcile + delivery gate | 12 new unit tests; 19 targeted + detekt |
| DB-01 | P2 | backend-sec | Finalize takes note write lock | pgTAP 5/5, full 546, negative control, two-session race |
| DOC-01 | P2 | lead | Current-status docs reconciled | Reviewed against HEAD; changelog updated |
| REPO-01 | P3 | lead | Dead renderer/helpers removed | `npm test` 218 files/1718 pass |

### Open / deferred / blocked

| ID | Sev | Owner | Reason | Next action / acceptance |
|---|---|---|---|---|
| AND-G1 | **P1** | Android | Guest adoption not wired; needs full consent + durable transition + non-Room fence; not safe to half-wire | Contract acceptance criteria in `docs/GUEST_ADOPTION.md` and audit §4.2. Release blocker. |
| ARCH-01 | P1/P2 | Owner | Legacy Kotlin desktop unsupported but still built/marketed; product decision | Freeze (retire CI/release/doc) or maintain (fix library open, restore support). |
| DB-02 | P2 | Backend | Caller-supplied size/mime in finalize; own-account quota bypass | Trusted finalize path; migration + Worker + client coordination. |
| D-03 | P2 | Web/design | Sticky formatting pill covers text | Layout/design change with screenshots; not done to avoid rushed editor layout. |
| D-06/07/08/09/11/12/14 | P3 | Web/Windows/design | Deferred polish (canvas token, touch targets, preview ellipsis, copy, labels) | Small follow-up PRs with design approval; evidence in UX_REVIEW. |
| F5 | P3 | Web | Editor field focus caret-only | Decide; not a WCAG failure. |
| AND-S1 / AND-R2 / AND-R3 | P3 | Android | signOut failure path; fired reminder representation; missed-while-stopped reminders not replayed | Product decisions. |
| AND-S2 | P2 (suspected) | Android | `LaunchedEffect(state.saveFailed)` may cancel before the Discard snackbar/`onBack()` after it mutates its own key; pre-existing, not runtime-verified | Verify on device/Compose UI test; restructure effect if confirmed. |
| ARCH-03/04/05/07/09/10/11 | P2/P3 | Repo | CI/provenance, god classes/layering, CMP/Material pairing, CI filters, duplication, drift | Incremental PRs; no risky refactor in this pass. |
| DB-03/04 | P3 | Backend | Race test not in CI; unbounded `p_limit` | Add ops script/CI step; decide limit. |

## 3. Dependencies and sequencing

1. **Database migration first:** `20261220000000_attachment_finalize_note_write_lock.sql` is additive
   (`CREATE OR REPLACE`, same signature/ACL, no data write) and must be applied before the release
   that claims DB-01. No Worker or client change is required for it.
2. **Web deploy** is independent of the migration; it can ship before or after, but the release
   note should mention the editor/a11y fixes.
3. **Android release** should not claim guest-adoption parity. If Android ships before G-1 is
   fixed, the release note and privacy wording must say local notes upload at sign-in.
4. **Windows release** should carry the RTL fix; Windows runtime verification is still required
   before calling it verified.
5. **Legacy Kotlin desktop** must not be published as a 2.10+ Windows option until ARCH-01 is
   resolved.

## 4. Definition-of-done audit

| Finding class | Implementation integrated | Regression test run | Cross-platform considered | Independent review | Verdict |
|---|---|---|---|---|---|
| Web WEB-01…14 | Yes | Yes (unit + Playwright; selected specs) | Web-only; parity checked where relevant | Lead + final reviewer | **Verified by execution** (Chromium/mobile-chrome; full 8-project suite not run) |
| Rust WIN-01…03 | Yes | Yes (headless/pixel) | Android/web parity; Slint per-field limitation documented | Lead + final reviewer | **Linux/headless verified; Windows runtime unverified** |
| Android AND-01/02 | Yes | Yes (JVM unit/detekt) | Shared editor/sync compiled for desktop | Lead + final reviewer | **JVM verified; device/instrumentation unverified** |
| Database DB-01 | Yes | Yes (pgTAP + two-session) | Contract/Worker unchanged | Lead + final reviewer | **Local Postgres verified; hosted unverified** |
| Android G-1 | No | No | Contract documented | Reviewed | **Open / release blocker** |
| Legacy desktop ARCH-01 | No (docs only) | N/A | Not removed | Reviewed | **Blocked on product decision** |

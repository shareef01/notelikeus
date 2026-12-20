# Phase 4 web qualification

**Owner:** Agent 3 (`web-p4`); independent QA by Agent 7 (`qa-p4`).
**Final code SHA:** `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (web commit
`cd94c1609b0bb8442ef079f244e45b1df4448bbd`; later commits touch only CI scripts/Android/Rust —
`git diff cd94c160..530ef2a5 -- web/src web/e2e` is empty).
**Web-p4 evidence:** [`evidence/web/WEB_P4_RESULT.md`](evidence/web/WEB_P4_RESULT.md) + `f11/`,
`obs1/`, `obs2/`, `gates/`, `browsers/`, `scripts/`.

## 1. QA3-03 / G-P3-03 — gate cleanup notice, Retry and duplicate toast (fixed)

Before: the mandatory sign-in gate (`AuthScreen`) rendered without `ToastHost` (only `MainScreen`
mounted one), so a resumed deleted-account cleanup on reload cleared data silently; a failed gate
sweep had no Retry; and both the service and the gate path could emit toasts.

Change (`cd94c160`, 8 files: 6 modified + 2 new test files; +699/−24):
- `App.tsx`: hook state mapped to the gate (`{pending,busy,failed,onRetry:retry}`) and a `ToastHost`
  mounted on the mandatory gate.
- `AuthScreen.tsx`: inline notice in the gate dialog (`data-testid="deleted-account-cleanup-notice"`):
  pending/running `role="status"` "Removing a deleted account's saved copy from this browser…" +
  Retry (disabled "Retrying…" while busy); failure `role="alert"` with exact
  `DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE` + enabled Retry inside the focus trap.
- `usePendingDeletedAccountCleanup.ts`: returns `{pending,busy,failed,retry}`; auto-sweep unchanged;
  single-flight Retry; calls `retryPendingDeletedAccountCleanups({notifyFailure:false})` so a gate
  failure is shown once inline (no duplicate error toast).
- `notesSyncService.ts`: success toast single-sourced in `runEndSessionOfDeletedAccount` when signed
  out; `retryPendingDeletedAccountCleanups` returns `{attempted,failed}` and no longer toasts success;
  error toast only when `notifyFailure !== false` and signed out. Owner-scoped IDB clear, shared
  session `getSession()` guard and QA3-01 hint restore untouched.

## 2. Web-p4 verification (implementation owner)

- **Unit/tooling:** full `npm test` **228 files / 1,779 tests passed** (was 226/1,767; tooling 10/10);
  focused 17 files / 98 tests. New/changed tests: `App.deletedAccountGate.test.tsx` (4),
  `AuthScreen.deletedAccountCleanup.test.tsx` (5), `usePendingDeletedAccountCleanup.test.tsx` (5),
  `notesSyncService.deletedAccount.test.ts` (12).
- **Gates:** typecheck exit 0; lint 0 errors / 39 pre-existing warnings; production build +
  `verify:pages` green (56 precache entries).
- **QA3-03 runtime on real e2e bundle:** Chromium **17/17**, Playwright WebKit **17/17**, real Edge
  desktop **17/17**, mobile-Edge **17/17** checks — success notice visible in polite live region on
  the gate, marker+rows cleared; failure shows inline alert (exact copy) with enabled Retry, marker
  and rows retained; Retry clears and success is shown exactly once; failure once; no raw
  `account_deleted`. Screenshots/JSON/logs in `evidence/web/f11/`.
- **OBS-2 (accessibility labels):** standard 4 Playwright projects **38 passed / 6 skipped / 0
  failed**; Playwright WebKit + mobile-safari **18/4/0**; real Edge 155 + mobile-edge **18/4/0**
  (labels manager passes on all six engines, 0 violations, no crash). Attempt-1 Edge log that
  silently used bundled Chromium is preserved and **not counted**.
- **OBS-1 (SW update two-build):** **28/28 green** on clean rerun; attempt-1 timed out only in the
  multi-tab lane under host load; SW code unchanged.
- **Browsers:** Playwright WebKit 27.2 via user-space patched wrappers + libs
  (`/mnt/dev-data/archive/notelikeus-p4-web/browsers`, `webkit-libs`;
  `PLAYWRIGHT_BROWSERS_PATH`, `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`); **real Edge
  155.0.4283.62** extracted `.deb` under `/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root`,
  launched with `launchOptions.executablePath` (`npx playwright install msedge` needs sudo; exact
  error recorded). Honest scope: Playwright WebKit ≠ real Safari/iOS; extracted Edge binary ≠ msedge
  channel/system install; no real devices/AT.
- **Not run by web-p4 (left to QA):** full e2e matrix, audit-UI, F11 lanes A–D, QA3-01 A→B runtime,
  multi-tab full runtime, surfaces.

## 3. Performance / bundle (Agent 8)

See [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md): no material regression across 5 alternating
pairs; e2e bundle +2,060 B raw (+472 B gzip / +419 B brotli); only `AuthScreen` (+232 B gzip) and
`main` (+275 B gzip) changed; CSS/fonts/other chunks identical; D-03 toolbar intact in all 10 runs.

## 4. Independent QA (Agent 7)

See [`QUALIFICATION_REPORT.md`](QUALIFICATION_REPORT.md) and `evidence/qa/` for QA's independent
build from `632f12ed`, matrix/static/targeted results, WebKit/Edge runs, and any unverified items.
(Status at the time of writing is recorded there — no unrun lane is reported as passed.)

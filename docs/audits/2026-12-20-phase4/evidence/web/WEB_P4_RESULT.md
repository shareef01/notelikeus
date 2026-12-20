# Phase 4 web result — QA3-03/G-P3-03 gate closure, regressions and user-space browser attempt

Owner: `web-p4` (task-25). Branch: `audit/2026-12-20-phase4` (baseline `6ea1073e`). Candidate: **`cd94c160`**
("web: show deleted-account cleanup status and Retry on the sign-in gate", 8 files). Lead committed; this
workstream did not commit/push/deploy/tag or touch the owner DB. Write scope used:
`web/src` (F11/QA3-03 files + tests), `docs/audits/2026-12-20-phase4/evidence/web/`. No Android/Rust/backend/CI
file was edited by this workstream; `web/package.json`'s one-line `npx --no-install wrangler` change belongs to
another workstream. Temporary validation configs were removed from the product tree; copies are under
`evidence/web/scripts/`.

## Verdict

| Item | Status | Evidence |
|---|---|---|
| **QA3-03 / G-P3-03** (gate outcome invisible; "Retry" copy had no control; duplicate success toast) | **FIXED — CODE + UNIT/COMPONENT + CHROMIUM/WEBKIT/EDGE RUNTIME.** Success notice now visible on the sign-in gate via a gate-mounted `ToastHost`; a durable pending cleanup / failed sweep renders inline with an actionable `Retry`; success toast is single-sourced; gate failure shown once inline. | §Fix; `f11/gate-notice-{chromium,webkit,edge,mobile-edge}.json` **17/17 each**; `App.deletedAccountGate.test.tsx` 4/4 |
| **Stale-tab / A→B race review** (`endDeletedAccountSessionSupabase`, `usePendingDeletedAccountCleanup`, `notesSyncService`) | **REVIEWED, GUARDS PRESERVED.** Shared-session `getSession()` guard, owner-scoped IDB clear, owner/epoch session effects, QA3-01 hint unchanged; new gate state/Retry reuses the same owner-scoped path; B/guest screens get no notice/toast; B/guest rows/session untouched. | §Race review; `usePendingDeletedAccountCleanup.test.tsx`, `notesSyncService.deletedAccount.test.ts`, existing `endDeletedAccountSession`/`accountAuth` tests |
| **OBS-1** (two-build SW first-visit auto-reload + draft preservation) | **REGRESSION GREEN** on clean rerun: **28/28** checks. First attempt timed out only in the multi-tab lane under host load ~11–12 (18/18 prior checks passed); both preserved. SW code unchanged. | `obs1/sw-update-attempt2.log`, `obs1/sw-update-result-attempt2.json`; failure `obs1/sw-update-attempt1-load-timeout.log` |
| **OBS-2** (Firefox axe labels manager) | **REGRESSION GREEN.** Repo `accessibility.spec.ts`: 4 standard projects **38 passed / 6 skipped / 0 failed**; WebKit + mobile-safari **18 passed / 4 skipped / 0 failed**; user-space Edge 155 + mobile-edge **18 passed / 4 skipped / 0 failed** (real Edge processes verified). Labels manager passes on all six engines, no crash/violations. | `obs2/accessibility-*.log` |
| **QA3-01** (A→B reload keeps B signed in) | **UNIT GREEN, source unchanged** (`useNotesSync.accountSwitch.test.tsx` 1/1, `rememberSignedIn()` restore untouched). Full A→B runtime owned by QA. | focused suite; QA task-29 |
| **F11 deleted-account cleanup** | **UNIT/COMPONENT GREEN** (failure → blocking Retry; pending marker gate; active single toast; B untouched; idempotent retry). Gate-resume/browser runtime **17/17 on Chromium and WebKit**; full lanes A–D runtime + QA3-01/multi-tab runtime **pending with QA** (task-29). | §Tests; §Runtime; QA task-29 |
| **WebKit / mobile-safari / Edge** | **USER-SPACE RUNNABLE + RUN (no sudo, no system install).** Playwright WebKit 27.2 and branded Microsoft Edge 155.0.4283.62 launch from `/mnt/dev-data/...`; a11y 18/4/0 and gate runtime 17/17 on WebKit; a11y 18/4/0 on Edge; exact commands/errors in §Browser compatibility. These are **not** real Safari/iOS, Edge channel install, or real devices/AT. | §Browser compatibility |
| **Full 8-project matrix / surfaces / audit-UI / perf** | **NOT RUN HERE — QA owns** (lead instruction). | QA task-29, perf task-30 |

## Fix (all in `web/src`, minimal)

QA3-03: on reload-resume the first-hydration/`useNotesSync` path never ran (session revoked), the startup
sweep completed correctly, but its success toast was written to `toastStore` while `ToastHost` was mounted
only in `MainScreen`; `App` renders `AuthScreen` on the sign-out gate without a host. G-P3-03(b): an active
deleted account cleaned by the startup sweep toasted once from `runEndSessionOfDeletedAccount` and again from
`retryPendingDeletedAccountCleanups`. G-P3-03(a): a failed gate sweep toasted "…Retry to finish removing it"
but the gate had no Retry control.

- **`web/src/App.tsx`** — the mandatory gate now mounts `<ToastHost />` (the only other host is `MainScreen`,
  which is not rendered on the gate) and passes the cleanup state into `AuthScreen` as
  `{pending, busy, failed, onRetry: retry}`. No other screen changed.
- **`web/src/screens/AuthScreen.tsx`** — optional `deletedAccountCleanup` prop renders an inline notice inside
  the gate dialog (inside its focus trap), `data-testid="deleted-account-cleanup-notice"`:
  - pending/running: `role="status"`, "Removing a deleted account’s saved copy from this browser…", Retry
    (disabled, "Retrying…", while a pass is running);
  - failed: `role="alert"`, exact `DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE` ("This account was deleted, but its
    saved copy could not be removed from this browser. Retry to finish removing it."), enabled `Retry`.
  - the notice is gone once the durable marker is cleared; non-mandatory AuthScreen/overlay unchanged.
- **`web/src/hooks/usePendingDeletedAccountCleanup.ts`** — now returns `{pending, busy, failed, retry}`; the
  auto-sweep on `[isAuthReady, userId]` is unchanged; Retry calls the same owner-scoped
  `endSessionOfDeletedAccount(path)` with single-flight dedupe; marker state is refreshed from durable
  storage at the start and after each pass. It calls `retryPendingDeletedAccountCleanups({notifyFailure:false})`
  because the gate shows the failure once inline (no duplicate error toast). On B/guest screens no notice is
  rendered and no toast is raised.
- **`web/src/lib/notes/notesSyncService.ts`** — the success notice is shown in exactly one place:
  `runEndSessionOfDeletedAccount` when `resolveOwnerId() === null` after a completed cleanup. That covers both
  an active deleted account that signs out (realtime/reconcile/first-hydration) and a signed-out gate resume,
  so `retryPendingDeletedAccountCleanups` no longer issues a second success toast. It now returns
  `{attempted, failed}` and only shows the failure toast when `notifyFailure !== false` (default) and the
  owner is signed out; direct callers keep the old error-toast behavior.

Not touched: `endDeletedAccountSessionSupabase`, `clearDeletedAccount`, `markDeletedAccountCleanupPending`,
`clearDeletedAccountCleanupPending`, `useNotesSync` QA3-01 hint restore, `retryNotesLoad`, `deletedAccountVisibility`,
`main.tsx`/`sw.ts`, `e2e/` specs, and all other screens/components.

## Race review (stale tab / A→B), preserved guards

- **`endDeletedAccountSessionSupabase`**: unchanged. Captures owner scope, requires the local active owner to
  equal the deleted owner, reads the actual shared Supabase session with `auth.getSession()`, and calls
  `signOut({ scope: 'local' })` only when the shared session's user is the deleted owner; a read error fails
  retryably; another account's or an empty shared session is left untouched. A stale tab therefore cannot sign
  B out; QA3-01's session hint restore is untouched.
- **Owner-scoped IDB clear**: unchanged (`clearOwner(ownerId)`, `clearPendingAttachmentsForOwner(ownerId)`,
  marker per owner; `clearDeletedAccount` only ends the session while the deleted owner is still active).
- **New gate state/Retry** reuses that same path; it never calls `clearLocalUserData()`, `signOut`, or
  `clearOwner` for the active owner. The hook's failure/success state only renders in the mandatory gate; for
  B (or guest) the effect still sweeps pending deleted owners silently, leaving B's rows, session, screen and
  notices intact (unit + App tests assert B's row/store/user and no toast/notice).
- **Concurrency/dedupe**: `deletedCleanupInFlight` per owner plus the hook's `inFlightRef` mean concurrent
  triggers (startup sweep + `useNotesSync`/realtime + Retry clicks) share one cleanup and one success notice.
  A failure keeps the marker queued; Retry is idempotent and a repeated Retry after success is a no-op.
- **Notice timing**: the gate renders from local durable state (marker), not from a toast, so a missed 4 s
  success toast cannot hide the actionable failure; the inline alert persists until cleanup succeeds.
  Known narrow residual (pre-existing, unchanged): in-flight writes from *another tab* for a deleted owner are
  not repository-wide fenced; the marker/next sweep still removes them.

## Tests

New/changed tests (focused set: **17 files / 98 tests passed**):

- `web/src/App.deletedAccountGate.test.tsx` (new, **4**) — real `App` gate + real `AuthScreen` + real `ToastHost`
  + real hook: pending status/Retry control on gate while the resume pass is running; resume success notice
  visible in the polite live region on the gate and exactly once; failed gate sweep shows one inline alert +
  enabled Retry, keeps marker/rows (recoverable), Retry clears marker/rows and shows the success notice once;
  pending A cleanup while B is signed in leaves B's rows/session/screen untouched with no notice/toast.
- `web/src/screens/AuthScreen.deletedAccountCleanup.test.tsx` (new, **5**) — no notice by default; pending
  running status + disabled "Retrying…" inside the gate dialog; pending Retry enabled and calls `onRetry`;
  failed `role="alert"` with exact copy + working Retry; not shown once `pending` is false.
- `web/src/hooks/usePendingDeletedAccountCleanup.test.tsx` (**5**, was 4) — existing lane C/B/active/no-op
  lanes kept; active deleted-account cleanup now asserts exactly one success toast; new failure → Retry lane
  asserts inline-mode sweep emits no toast, marker/rows stay, Retry completes and emits one success toast.
- `web/src/lib/notes/notesSyncService.deletedAccount.test.ts` (**12**, was 10) — existing 10 lanes kept;
  added sweep-cleans-active-account → exactly one success toast; `notifyFailure:false` → no toast, marker
  retained, `{attempted:1, failed:1}`, later sweep completes and announces once.
- Regression suites re-run and green: `useNotesSync.deletedAccount.test.tsx` (3), `useNotesSync.accountSwitch.test.tsx`
  (1, QA3-01), `useNotesSync.test.ts` (5), `retryNotesLoad.test.ts` (10), `deletedAccountCleanup.test.ts` (4),
  `endDeletedAccountSession.test.ts` (7), `accountAuth.test.ts` (10), `authSessionRevocation.test.ts` (1),
  `supabaseAuthSignOut.test.ts` (2), `useNoteEditor.deletedAccount.test.tsx` (1), `ToastHost.test.tsx` (9),
  `AuthScreen.test.tsx` (14), `LabelsScreen.test.tsx` (5).

| Gate | Command | Result |
|---|---|---|
| Focused unit | `cd web && npx vitest run <17 files>` | **98/98 passed** |
| Full unit + tooling | `cd web && npm test` | **228 files / 1,779 tests passed**; tooling 10/10 (Phase 3: 226/1,767) |
| Typecheck | `cd web && npm run typecheck` | exit 0 |
| Lint | `cd web && npm run lint` | **0 errors / 39 warnings** (all pre-existing) |
| Prod build + Pages verify | `VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_ANON_KEY=sb_publishable_placeholder npm run build && npm run verify:pages` | exit 0, 56 precache entries; "Cloudflare Pages artifacts verified in web/dist" |

## Runtime evidence

### QA3-03 gate notice / actionable Retry / single toast (real e2e bundle, no backend)

`evidence/web/f11/gate-notice-runtime.mjs` drives the e2e build on preview `127.0.0.1:4197`
(`/mnt/dev-data/archive/notelikeus-p4-web/e2e-dist`), seeding a synthetic deleted owner's note via the
e2e-build-only `__NOTELIKEUS_LOCAL_NOTES__.putNotes` hook plus the real durable marker in localStorage. Two
lanes: (1) reload with marker → startup sweep; (2) reload with the one-shot owner-clear fault armed before the
sweep → failure, then click Retry. No backend, no owner data, no production hooks added.

| Engine | Result | Evidence |
|---|---|---|
| Chromium (Playwright 1.65.2, bundled Chromium) | **17/17** (attempt 1: 16/17 — harness asserted exact `alert.textContent`, which includes the button label; assertion fixed, attempt 1 preserved) | `f11/gate-notice-chromium.json`, `f11/gate-notice-chromium-attempt1.json`, screenshots `f11-gate-*-chromium.png` |
| WebKit (user-space Playwright WebKit 27.2) | **17/17** | `f11/gate-notice-webkit.json`, `f11/gate-notice-webkit.log`, screenshots `f11-gate-*-webkit.png` |
| Edge (user-space Microsoft Edge 155.0.4283.62, desktop 1280×800) | **17/17** | `f11/gate-notice-edge.json`, `f11/gate-notice-edge.log`, screenshots `f11-gate-*-edge.png` |
| mobile-Edge (same Edge 155 binary, 393×727 viewport) | **17/17** | `f11/gate-notice-mobile-edge.json`, `f11/gate-notice-mobile-edge.log`, screenshots `f11-gate-*-mobile-edge.png` |

All engines verified: resume shows the success notice in a polite `role="status"` live region on the gate,
clears the marker and removes only the deleted owner's rows/pending attachments; no failure alert/notice/Retry
or raw `account_deleted` remains. Failure lane shows exactly one inline `role="alert"` with the full Retry
copy and an enabled `Retry` inside the notice, retains the marker and the owner's rows (recoverable, nothing
lost); clicking Retry completes cleanup, clears marker/rows, removes the alert, and shows the success message
exactly once. This is the QA3-03 lane-C/D-gate behaviour; full F11 lanes A–D with real deleted accounts are
QA's (task-29).

### OBS-2 — Firefox/mobile-Firefox accessibility (and other engines)

Repo spec `web/e2e/accessibility.spec.ts` against the Phase 4 e2e build/preview on 4197 (guest-only, no stack):

| Projects | Result | Log |
|---|---|---|
| chromium, mobile-chrome, firefox, mobile-firefox | **38 passed / 6 skipped / 0 failed** (2.7 m under load; Phase 3: same) | `obs2/accessibility-4-standard-projects.log` |
| webkit, mobile-safari (user-space WebKit) | **18 passed / 4 skipped / 0 failed** | `obs2/accessibility-webkit-mobile-safari-with-edge-path-failure.log` (first run mixed; the 22 failures are the Edge projects, see below) |
| edge, mobile-edge (user-space Edge 155) | **18 passed / 4 skipped / 0 failed** (`edge` 9 pass/2 skip, `mobile-edge` 9 pass/2 skip; real `msedge` processes observed during the run; `EXIT=0`) | `obs2/accessibility-edge-mobile-edge.log` |

Labels manager passes on Firefox, mobile-Firefox, Chromium, mobile-Chrome, WebKit and mobile-Safari with no
crash and no WCAG violations, and on Edge/mobile-Edge too; OBS-2 fix (explicit `aria-label`, no generated-id
`aria-labelledby`) unchanged.

### OBS-1 — two-build service-worker update (first visit auto-reload, drafts, multi-tab, offline, recovery)

`evidence/web/obs1/sw-update-test-p4.mjs` (identical to Phase 3's 28-check script) on two fresh
`vite build --mode e2e` bundles from this tree differing only in `<meta name="qa3-build">` (sw.js sha256
`b23b6ae0…` vs `405927ef…`), served by `obs1/static-server.mjs` on port 4196 with symlink flip.

- **Clean rerun: 28/28 checks green** — returning controlled tab, first-visit uncontrolled tab (auto-reload
  without manual reload), repeated update B→A, multi-tab (both tabs reload once; first tab's pending marker
  survives), offline use (no reload), failed update fetch 404 (stays on A, no reload), recovery (reloads once).
  `obs1/sw-update-attempt2.log`, `obs1/sw-update-result-attempt2.json`.
- **Attempt 1 (preserved):** 18/18 earlier checks passed, then the multi-tab lane timed out waiting for the
  second tab to reach build B within 30 s while host load average was ~11–12 (other Phase 4 workstreams).
  Same builds, same script passed on retry once load eased; no SW/`main.tsx` source changed in this workstream.
  `obs1/sw-update-attempt1-load-timeout.log`, `obs1/sw-update-result-attempt1.json`.
- Build config used (`evidence/web/scripts/obs1-vite.config.ts`, copy to `web/scripts/` to rerun; removed from
  product tree after use): wraps `web/vite.config.ts`, injects the marker meta via `transformIndexHtml`.
- Limits: Chromium only here (QA owns cross-project SW lane); guest mode; static-server flip models a deploy,
  not a real installed PWA.

### Browser compatibility — user-space WebKit / mobile-safari and Edge (no sudo/system changes)

**WebKit** (`~/.cache/ms-playwright/webkit-2388` was installed but Playwright refused to launch):
- Exact launch error before workaround: `browserType.launch: Host system is missing dependencies to run
  browsers` → `sudo apt-get install libevent-2.1-7t64 libavif16 libmanette-0.2-0 gstreamer1.0-libav`.
  `ldd` on the bundle showed only `libevent-2.1.so.7`, `libavif.so.16`, `libmanette-0.2.so.0` missing beyond
  the bundle's own `libbacktrace` (plus Playwright's package-level validation naming `gstreamer1.0-libav`).
- User-space fix (no root, ~1.5 MB): `apt-get download libevent-2.1-7t64 libavif16 libdav1d7 libgav1-2 libyuv0
  libmanette-0.2-0 libhidapi-hidraw0` → `dpkg-deb -x` to
  `/mnt/dev-data/archive/notelikeus-p4-web/webkit-libs`; copied `webkit-2388` to
  `/mnt/dev-data/archive/notelikeus-p4-web/browsers/webkit-2388` and appended the extracted lib dir to
  `LD_LIBRARY_PATH` in both `minibrowser-gtk/MiniBrowser` and `minibrowser-wpe/MiniBrowser` wrappers.
- Reusable run: `PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4-web/browsers
  PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 npx playwright test … --project=webkit --project=mobile-safari`.
  Launch verified: Playwright WebKit **27.2**; accessibility spec 18 passed / 4 skipped / 0 failed; gate-notice
  runtime 17/17. **This is Playwright's WebKit engine, not real Safari, real iOS, or a device.**

**Edge**:
- `npx playwright install msedge` (non-root, timeboxed): **failed** — log: `Removing unused browser at
  …/chromium-1254` (Playwright cache cleanup), `Switching to root user to install dependencies... sudo: A
  terminal is required to authenticate`, `Failed to install browsers`, `Error: Failed to install msedge`
  (exit 1). The bundled `reinstall_msedge_stable_linux.sh` writes `/etc/apt` and runs `apt-get install` as root,
  so it cannot be done user-space.
- User-space attempt: downloaded `microsoft-edge-stable_155.0.4283.62-1_amd64.deb` from
  `packages.microsoft.com/repos/edge` (186 MB) and `dpkg-deb -x` to
  `/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root`; binary
  `/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge`
  (`--version` = Microsoft Edge **155.0.4283.62**; `chrome://version` = Chromium **155.0.8059.85**, official
  build; `ldd` shows no missing libs; launches through Playwright `chromium.launch({ executablePath })`).
- Running Edge inside **Playwright Test** requires `use: { launchOptions: { executablePath: edgeBin } }`.
  A top-level `use.executablePath` is ignored by Playwright Test (attempt 1 silently launched the bundled
  Chromium headless shell — detected via the process list; log preserved as
  `obs2/accessibility-edge-attempt1-was-bundled-chromium.log`, not counted as Edge). With
  `launchOptions.executablePath`, `browser.version()` reports `155.0.4283.62` and `chrome://version` reports
  "Microsoft Edge 155.0.4283.62 (Official build) … Chromium version 155.0.8059.85"; running `msedge`
  processes were observed. `channel: 'msedge'` still would need a system install at
  `/opt/microsoft/msedge/msedge` and is not used.
- Edge result: `accessibility.spec.ts` on real Edge 155 + mobile-Edge (Pixel 5 viewport) **18 passed / 4
  skipped / 0 failed** (`EXIT=0`) — `obs2/accessibility-edge-mobile-edge.log`; gate-notice runtime on Edge
  desktop **17/17** and mobile-Edge viewport **17/17** (`f11/gate-notice-edge*.log`).
- Honest limits: this is the branded Edge binary launched by Playwright's Chromium driver via
  `executablePath`; it is not a system/channel install, and Playwright's channel validation is not exercised.
  Not a substitute for real Edge on Windows/macOS; Blink engine coverage only.

### Reusable configs / commands for QA (`evidence/web/scripts/`)

- `pw-p4-browsers.config.cjs` — runnable full 8-project config (same descriptors as
  `web/playwright.config.ts`, `testIgnore: ui-ux-surfaces`, no `webServer`). Reads env:
  `P4_BASE_URL` (default `http://127.0.0.1:4197`), `P4_REPO_DIR` (default: repo resolved from the
  script location), `P4_EDGE_BIN`, `P4_OUTPUT_DIR`. WebKit resolves from
  `PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4-web/browsers` (patched `webkit-2388` plus
  symlinks to `~/.cache/ms-playwright/{chromium-1255,chromium_headless_shell-1255,firefox-1572,ffmpeg-1013}`);
  Edge projects use `launchOptions.executablePath`.
- `run-p4-browser-matrix.sh` — sets `PLAYWRIGHT_BROWSERS_PATH`, `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`,
  `P4_EDGE_BIN`, `P4_REPO_DIR` and runs `npx playwright test --config … "$@"` from `$P4_REPO_DIR/web`.
  Smoke-tested on `accessibility.spec.ts --grep 'the entry screen' --project=webkit --project=edge` → 2/2
  passed (WebKit 4.3 s, Edge 1.3 s). For QA's own stack:
  ```bash
  P4_BASE_URL=http://127.0.0.1:<your-preview-port> \
    bash docs/audits/2026-12-20-phase4/evidence/web/scripts/run-p4-browser-matrix.sh \
    accessibility.spec.ts --project=webkit --project=mobile-safari --project=edge --project=mobile-edge
  ```
  (Or pass `--project=…` for the full 8-project matrix. If QA runs from a separate worktree, copy
  `evidence/web/scripts/` and the `/mnt/dev-data/archive/notelikeus-p4-web` dirs are still shared, or set
  `P4_REPO_DIR` to the worktree root containing `web/`.)
- `pw-p4-edge.config.cjs` — the minimal 2-project Edge config used for the Edge a11y run (reference).
- `README.md` — host setup recap (debs, copied WebKit bundle, wrappers, Edge extraction) and caveats.
- `obs1-vite.config.ts` — OBS-1 A/B bundle build config (must be copied to `web/scripts/` to run because
  Vite resolves `vite` from `web/node_modules`).
- `pw-p4.config.ts`, `pw-p4-audit.config.ts` — earlier TS harness configs, reference only.
- No config of these remains in the committed product tree (`git status --short -- web/scripts` is empty);
  `web/package.json`'s one-line `npx --no-install wrangler` change is another workstream's.

**Not claimed:** Chromium emulation ≠ WebKit/Safari; Playwright WebKit ≠ real Safari/iOS; extracted Edge ≠
installed Edge channel; no real screen reader, OS forced-colors, real mobile device, iOS home-screen PWA or
real deploy was exercised.

## Initial failures / harness issues preserved

- `obs1/sw-update-attempt1-load-timeout.log` / `sw-update-result-attempt1.json` — OBS-1 attempt 1 multi-tab
  timeout under load (18/18 earlier checks passed); attempt 2 28/28.
- `f11/gate-notice-chromium-attempt1.json` — gate runtime attempt 1 16/17: harness compared exact
  `alert.textContent` including the Retry button label; fixed to `startsWith(FAIL)`, attempt 2 17/17.
- `obs2/accessibility-webkit-mobile-safari-with-edge-path-failure.log` — combined WebKit+Edge run: WebKit part
  18 pass / 4 skip / 0 fail; Edge projects failed only because the custom `PLAYWRIGHT_BROWSERS_PATH` directory
  lacked `chromium_headless_shell-1255` (harness environment mistake). Edge rerun separately.
- `obs2/accessibility-edge-attempt1-was-bundled-chromium.log` — Edge attempt 1 used `use.executablePath`,
  which Playwright Test ignores; it launched the bundled Chromium headless shell and is **not** Edge evidence.
  Fixed with `use.launchOptions.executablePath`; the real Edges run passed 18/4/0.
- `npx playwright install msedge` non-root failure (above).
- No product test was weakened, skipped or toleranced to get green; full unit was green on first run after the
  final code; lint's one new error (test regex) was fixed before the final run.

## Residual risks / limits

- Success notice on the gate is a normal 4 s toast (one at a time); the failure path is persistent inline with
  Retry, so the "Retry to finish removing it" copy is always actionable while the marker remains. A user who
  misses the success toast still has a clean gate, cleared marker and removed local rows.
- Gate failure is shown inline only (error toast suppressed for the gate sweep) to avoid double announcement;
  direct callers of `retryPendingDeletedAccountCleanups()` keep the error toast. Non-gate screens are untouched.
- Other-tab in-flight writes for a deleted owner are not repository-wide fenced (pre-existing): marker/next
  sweep still removes them; the editor unmount flush fence is unchanged.
- `endDeletedAccountSessionSupabase` still checks the shared session immediately before `signOut`; a B sign-in
  racing inside that same tick is not fully eliminable at this layer (pre-existing, Supabase lock serialises).
- No full Playwright matrix / surfaces / audit-UI / two-tab / auth-flow runtime / perf was run by this
  workstream (QA task-29, perf task-30); OBS-1 was Chromium-only here. No real Safari/Edge device/AT coverage.
- Host load was high (~11–12) during runs; timings are not performance evidence.

## Evidence index (`docs/audits/2026-12-20-phase4/evidence/web/`)

- `f11/gate-notice-runtime.mjs`, `f11/gate-notice-chromium.json`, `f11/gate-notice-webkit.json`,
  `f11/gate-notice-edge.json`, `f11/gate-notice-mobile-edge.json`, `f11/gate-notice-chromium-attempt1.json`,
  `f11/gate-notice-{webkit,edge,mobile-edge}.log`, `f11/f11-gate-*-{chromium,webkit,edge,mobile-edge}.png`.
- `obs2/accessibility-4-standard-projects.log`, `obs2/accessibility-webkit-mobile-safari-with-edge-path-failure.log`,
  `obs2/accessibility-edge-mobile-edge.log`, `obs2/accessibility-edge-attempt1-was-bundled-chromium.log`.
- `obs1/sw-update-test-p4.mjs`, `obs1/static-server.mjs`, `obs1/build-a.log`, `obs1/build-b.log`,
  `obs1/sw-update-attempt2.log`, `obs1/sw-update-result-attempt2.json`, `obs1/sw-update-attempt1-load-timeout.log`,
  `obs1/sw-update-result-attempt1.json` (`sw-update-result.json` is the attempt-2 28/28 success).
- `gates/prod-build.log`, `gates/verify-pages.log`.
- `scripts/` — runnable QA config/runner and setup notes: `README.md`, `pw-p4-browsers.config.cjs`,
  `run-p4-browser-matrix.sh`, `pw-p4-edge.config.cjs`, `obs1-vite.config.ts`, plus earlier reference
  `pw-p4.config.ts` / `pw-p4-audit.config.ts`. None is in the committed product tree; audit-UI and the full
  matrix are QA's (task-29).
- Logs not copied here: full unit/focused/typecheck/lint runs were captured in `/tmp` (`/tmp/web-p4-full-unit.log`);
  only small selected logs live in evidence.

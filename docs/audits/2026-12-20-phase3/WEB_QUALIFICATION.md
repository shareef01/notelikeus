# Phase 3 web qualification — F11, OBS-1, OBS-2, QA3-01 and C3/C5 validation

Owner: `web-p3` (task-18). Branch: `audit/2026-12-20-phase3`. Web candidate: **`0ad1445e`** (on top
of F11 `84477c5c`, OBS-1 `644aa0f2` and Phase 2 code HEAD `216edfe6`). Nothing was pushed, deployed,
tagged or run against production or the owner database. No files outside `web/`, this document and
`evidence/web/` were edited by this workstream. The full Playwright matrix, surfaces, two-tab,
isolated-stack auth flows and `performance.spec.ts` are run independently by `qa-p3` on the
integrated candidate SHA; this pass deliberately ran focused lanes only (lead timebox) and uses
ports 4192–4195, never QA's reserved 4173/4180/4181/4184/4186.

## Verdict

| Item | Status | Evidence |
|---|---|---|
| **F11** deleted-account cleanup (swallowed clear failure, stuck loading, owner/epoch scope, stale NL003, retry, A→B) | **FIXED / CODE + UNIT VERIFIED.** Runtime lanes A/B green on `84477c5c`; QA lanes C/D gaps fixed in `0ad1445e`; QA runtime rerun on `0ad1445e` pending. | `evidence/web/f11/`; §F11 |
| **QA3-01** A→B reload lands on auth gate (pre-existing P2 found by QA lane D) | **FIXED / CODE + UNIT VERIFIED.** QA runtime rerun pending. | §QA3-01 |
| **OBS-1** first-visit SW release activation without auto-reload | **FIXED / CHROMIUM TWO-BUILD VERIFIED.** 28/28 checks green; red-before reproduced on `84477c5c`. | `evidence/web/obs1/`; §OBS-1 |
| **OBS-2** Firefox/mobile-firefox axe `Page crashed` on LabelsScreen | **FIXED / FOUR-ENGINE VERIFIED.** No crash, 0 violations, labels-manager spec 3/3 and full accessibility spec 38 passed / 6 skipped / 0 failed across chromium, mobile-chrome, firefox, mobile-firefox. No waiver needed; coverage retained. | `evidence/web/obs2/`; §OBS-2 |
| **C3/C5** D-03, D-07/08/09/11/14, V-02, UX F5 | **UNCHANGED since Phase 2; Phase 2 measurements + QA matrix rerun on `0ad1445e`.** No regression source change; see §C3/C5. | Phase 2 `UX_REVIEW.md`; QA matrix on candidate |
| **Full matrix / WebKit / Edge / perf** | **QA RAN** on `0ad1445e`: matrix **930 passed / 122 skipped / 0 failed** across the four available projects; surfaces **48 passed / 48 unavailable**; WebKit/mobile-Safari and Edge remain unavailable on this host (same environment limits as Phase 2); perf in `PERFORMANCE_REPORT.md`. | `evidence/qa/`; §Limits |

**Independent QA final on `0ad1445e` (see `evidence/qa/QUALIFICATION_REPORT.md`):**
F11 lanes **33/34** (only lane-C success-toast, G-P3-03 Low), QA3-01 lane-D reload **PASS**,
auth flows **23/23**, OBS-1 SW **14/14**, multi-tab **5/5**, Firefox accessibility spec
**18 passed / 4 skipped / 0 failed** (labels manager passes on firefox + mobile-firefox), full
Playwright matrix **930 passed / 122 skipped / 0 failed** across chromium (260/3), mobile-chrome
(227/36), firefox (226/37), mobile-firefox (217/46), surfaces **48 passed / 48 unavailable**
(webkit/msedge not installed), perf see `PERFORMANCE_REPORT.md`. Four of eight projects remain
unavailable; no real screen reader or Safari/Edge runtime.

## F11 — deleted-account cleanup is fail-closed, owner/epoch scoped and retryable

### What was wrong (reproduced)

Phase 2 fixed the *happy path* of a device learning its account was deleted (NL003 from first
hydration, realtime baseline, cloud retry, reconcile and queued-edit push). Independent review F11
left the failure path open, and QA's Phase 3 lanes exposed two more gaps:

1. **Swallowed clear failure / stuck loading.** `endSessionOfDeletedAccount` caught and logged every
   error from `clearDeletedAccount`. On the first-hydration path the bootstrap catch returned
   immediately after it, while the store had been left in `loading`; the deleted notes stayed in
   IndexedDB and in memory and the session stayed signed in, with no visible error and no Retry.
2. **No owner/epoch guard on session-wide effects.** A cleanup for A that finished after B took
   over could still clear in-memory state, show A's notice to B, or call
   `endDeletedAccountSessionSupabase(A)`; if B had replaced A's session, a delayed
   `signOut({ scope: 'local' })` would remove B's shared session.
3. **Stale NL003 / retry.** A cleanup failure left no durable record, so reloading or pressing
   Retry re-loaded the deleted account's notes (or stayed on the error/loading screen) instead of
   finishing the removal. An in-flight editor unmount flush could write a draft back into the
   namespace being cleared.
4. **QA lane C (runtime).** After a failed cleanup left the marker and A's rows, the next reload
   landed on the sign-in gate because A's revoked session was signed out before `useNotesSync` ran
   for A; the startup path never inspected pending markers, so A's rows and marker stayed on disk
   and no notice appeared.
5. **QA lane D (runtime) → QA3-01.** Two tabs signed in as A: tab 1's delayed cleanup ran while tab
   2 signed out A and signed in B. Stale-cleanup semantics (A rows/marker only, B kept, no A
   notice) passed, but a reload of tab 2 later showed the sign-in gate. Root cause was not F11:
   `handleAuthUser(B)` set the session hint, then `useNotesSync`'s A→B account-switch wipe called
   `clearLocalUserData()` which deletes `notelikeus-had-session` and never restored it, so the
   next reload skipped Supabase auth boot. QA reproduced this on Phase 2 baseline `bcc491e2` with a
   plain create A → sign out → create B → reload.

### Fix (all in `0ad1445e` or its F11/OBS-1 predecessors)

- **Durable per-owner pending marker** (`web/src/lib/notes/deletedAccountCleanup.ts`, `84477c5c`):
  localStorage + in-memory map keyed by owner id only (no note content), outside
  `USER_DATA_STORAGE_KEYS` so sign-out does not forget it; cleared only on full cleanup success.
  Friendly `DeletedAccountCleanupError` / message (no raw `account_deleted:`).
- **Fail-closed hide** (`web/src/lib/notes/deletedAccountVisibility.ts`): when the deleted owner is
  the active one, stop realtime sync, close the open editor, wipe in-memory user data/labels/
  thumbnails/tombstones/pending-deletion stash and hold `loading` until cleanup either signs out or
  fails with a visible blocking error.
- **Owner/epoch-scoped, idempotent cleanup** (`web/src/lib/auth/accountAuth.ts`): `clearDeletedAccount`
  captures `captureOwnerScope()`; clears A's notes and pending attachments under A's owner id only,
  attempting both even if the first fails; **does not end the session while local rows remain**;
  throws `DeletedAccountCleanupError`; clears the marker only after data clears (and session end
  when A is still active). Session-wide effects run only while A is the active owner/epoch.
- **`endSessionOfDeletedAccount`** (`web/src/lib/notes/notesSyncService.ts`): hides synchronously
  before the dynamic import; dedupes concurrent triggers per owner; stale/other-owner invocations
  clean only that owner's rows; failure only raises the blocking, retryable error
  (`This account was deleted, but its saved copy could not be removed from this browser. Retry to
  finish removing it.`) for the owner still active — never a raw sync banner, never B's screen.
  Success notice is shown only when the flow lands on the signed-out gate (not on B's screen).
- **Pending marker gates reload and Retry** (`web/src/hooks/useNotesSync.ts`,
  `web/src/lib/notes/retryNotesLoad.ts`): first hydration and Retry finish a pending cleanup
  instead of hydrating/loading the deleted notes; `retryNotesLoad` routes the blocking error's
  Retry button to the same cleanup.
- **Startup sweep for signed-out / other-account reloads** (QA lane C):
  `retryPendingDeletedAccountCleanups()` in `notesSyncService` iterates
  `pendingDeletedAccountCleanups()` and runs the owner-scoped cleanup for each; new
  `usePendingDeletedAccountCleanup` hook is called from `App.tsx` whenever auth becomes ready
  (including on the sign-in gate, guest mode or another account B). Signed-out sweep failure stays
  queued and raises the error toast; the next mount/retry completes it. B's rows, session, screen
  and notices are untouched.
- **Shared-session guard for stale-tab sign-out** (QA lane D): `endDeletedAccountSessionSupabase`
  now reads the actual shared session with `auth.getSession()` and only calls
  `signOut({ scope: 'local' })` when the shared session's user id equals the deleted owner. If the
  shared session is another account or already empty, it does nothing; a read error fails retryably
  instead of signing out blindly. A stale tab's local A state can therefore never end B's shared
  session.
- **Editor draft flush fence** (`web/src/hooks/useNoteEditor.ts`): an unmount/pagehide flush for an
  owner with a pending deleted-account cleanup is refused, so closing the editor cannot recreate
  rows the cleanup is removing.
- **Truthful delete-account failure** (`web/src/screens/main/useAccountActions.ts`): when the server
  accepted the deletion but the local clear failed, the dialog closes and shows the cleanup error
  (not "Nothing was deleted") over the blocking Retry state.
- **QA3-01** (`web/src/hooks/useNotesSync.ts`): after the account-switch wipe, `rememberSignedIn()`
  is restored for the signed-in user, so a reload boots Supabase auth over B's valid session.
- **Test-only hooks**: `failNextOwnerClearForTests`, `delayNextOwnerClearForTests`,
  `failNextPendingAttachmentsClearForTests` in the local repositories; an e2e-build-only
  `window.__NOTELIKEUS_TEST_FAULTS__ = { failNextOwnerClear(), delayNextOwnerClear(ms),
  failNextPendingAttachmentsClear() }` in `main.tsx` (strictly `import.meta.env.MODE === 'e2e'`).
  No production E2E window hook was added.

### Tests

Focused files (11 files / **60 tests**, green on `0ad1445e`; lead re-run after review G-P3-01):

- `web/src/lib/notes/notesSyncService.deletedAccount.test.ts` (10): realtime baseline NL003 success;
  clear failure → hidden + blocking error + Retry via `retryNotesLoad` + idempotent repeat; pending
  attachment failure resumed; A→B during cleanup; failure after B took over; stale cleanup while B
  active; signed-out startup sweep; B-active startup sweep; signed-out sweep failure then retry;
  shared session already B → no signOut.
- `web/src/lib/auth/endDeletedAccountSession.test.ts` (7): owner/epoch scope, shared session A/B/empty,
  error path, B signing in mid-sign-out.
- `web/src/lib/notes/retryNotesLoad.test.ts` (10): NL003 cloud retry, pending-marker routing, failure
  stays blocking (not loading).
- `web/src/hooks/useNotesSync.test.ts` (5) and `useNotesSync.deletedAccount.test.tsx` (3): first
  hydration NL003, cleanup failure visible/recoverable, pending-marker fail-closed reload.
- `web/src/hooks/usePendingDeletedAccountCleanup.test.tsx` (4): lane C signed-out sweep, B-active
  sweep, active-owner cleanup, no-op.
- `web/src/hooks/useNotesSync.accountSwitch.test.tsx` (1): QA3-01 hint restored after A→B switch.
- `web/src/hooks/useNoteEditor.deletedAccount.test.tsx` (1): draft flush refused while pending.
- `web/src/lib/auth/accountAuth.test.ts` (10): clear failure/retry/idempotency, pending attachments,
  A→B switch during cleanup, stale owner while B active.
- `web/src/lib/notes/deletedAccountCleanup.test.ts` (4): per-owner marker, reload durability
  (module reset), no note content stored, friendly error.

Red-before: a detached worktree at `bcc491e2` with only the new tests and test-only clear hooks
(or the new marker module) ran the same lanes against the old behaviour: **14 failed / 28 passed**
across 8 files (`evidence/web/f11/f11-red-before-bcc491e2.log`). The two success-path lanes pass on
old code, as expected — Phase 2 already fixed the happy path; the failure, retry, sweep, A→B, stale
and QA3-01 lanes fail. Green: **46/46** at `84477c5c` (pre-final snapshot); final focused set on
`0ad1445e` is **60/60 across 11 files** (`evidence/web/f11/f11-focused-on-0ad1445e-11-files-60-tests.log`;
the older 55/9-file runner omitted `useNoteEditor.deletedAccount.test.tsx` and
`deletedAccountCleanup.test.ts`).

Full unit suite: **226 files / 1,767 tests passed** (Phase 2 baseline 219/1,727; `84477c5c` 224/1,755).

QA runtime (independent, `qa-p3`, on `84477c5c`, isolated stack + Worker, preview 4173):
- Lane A (clear-failure → alert → Retry) and lane B (pending-attachment failure) **green** via
  live-page fault arming and real NL003 detection/reconcile (`/tmp/notelikeus-phase3-qa/evidence/f11-cleanup-84477c5c-v2/`).
- Lane C confirmed the signed-out pending-marker gap → fixed by startup sweep (above).
- Lane D's stale-cleanup semantics passed (B stayed signed in with B note, no A notice, A rows/marker
  removed under A only, B rows/token intact); its reload auth-gate failure was QA3-01, fixed above.
- **QA rerun on `0ad1445e`** (`logs/f11-cleanup-0ad1445e.log`): lanes A 15/15, B 5/5, lane C
  cleanup/marker/sign-out pass, lane D **fully green including B reload**; **33/34 checks** — only
  the lane-C success-toast check failed, matching accepted Low UX residual G-P3-03 (gate toast says
  "Retry" without a gate Retry control; duplicate success toast possible). See `FINAL_REVIEW.md`.

## QA3-01 — A→B reload skips Supabase auth boot

`handleAuthUser(B)` set `notelikeus-had-session`; `useNotesSync` then ran
`clearLocalUserDataForAccountSwitch(A)`, whose `clearLocalUserData()` calls `forgetSignedIn()`. The
hint stayed absent, so the next reload's `shouldStartSupabaseAuthOnBoot(hadSessionLastLoad()=false)`
skipped auth boot and rendered the sign-in gate over a valid stored B session. QA reproduced it on
`bcc491e2` without any deletion (`/tmp/notelikeus-phase3-qa/logs/probe-f11-d2.log`,
`probe-ab-reload.mjs`). Fix: `useNotesSync.ts` restores `rememberSignedIn()` right after the switch
wipe when the current user is signed in. Unit: `useNotesSync.accountSwitch.test.tsx` (1/1).
**Runtime confirmed** on `0ad1445e`: QA lane D `tab 2 reload keeps B signed in with B notes
(B session untouched)` passed.

## OBS-1 — first-visit SW update now auto-reloads (preserving drafts)

Root cause: `vite-plugin-pwa`/Workbox only reloads on `controlling` when `event.isUpdate` is true;
for a page that was **uncontrolled when `registerSW` ran**, Workbox records `isUpdate=false` for the
first worker's later claim and for the update that follows, so the new worker activated but the tab
stayed on build A. The old `main.tsx` only reloaded through the plugin's `onNeedReload`.

Fix (`644aa0f2`, `web/src/main.tsx` only): detect `firstVisit` (`navigator.serviceWorker?.controller
== null` before registration), arm a single `controllerchange` listener in `onNeedRefresh` for those
pages, and route both the plugin's `onNeedReload` and first-visit paths through one `reloadOnce()` that is
single-flight per page load and waits on `whenEditorSavesSettled()`. A worker can only be waiting
once another is active, so the initial claim is already behind us; the reloaded page is controlled,
so a reload loop is impossible.

Two real `vite build --mode e2e` bundles from the working tree, differing only in
`<meta name="qa3-build" content="a|b">` (sw.js `3b1fa635…` vs `a0578c2f…`; index `2ac91ace…` vs
`6a57894a…`), served by a symlink-flipping static server on 4192:

| Lane | Result |
|---|---|
| Returning controlled tab + unsaved marker typed inside 1 s autosave | auto-reload to B; marker + saved text survive; waited 2.1 s from last key; exactly one reload |
| **First-visit uncontrolled tab** + unsaved marker | auto-reload to B **without manual reload**; marker + saved text survive; waited 2.1 s; exactly one reload |
| Repeated update (B → back to A) on the same tab | reloads to A once; marker survives |
| Multi-tab (first-visit tab + controlled tab, same context) | both reload to B once; first tab's marker survives |
| Offline | app stays usable and saves locally; no reload |
| Failed update fetch (404 sw.js) then recovery | stays on A with no reload; next check reloads to B once |

**28/28 checks green** (`evidence/web/obs1/sw-update-result-28of28-green.json`, log
`sw-update-green.log`). Red-before on builds of `84477c5c` (without the `main.tsx` change):
first-visit tab stayed on A (`loadsDelta: 0`, worker active `activated`, manual reload serves B),
while the returning controlled tab still auto-reloaded (`evidence/web/obs1/sw-first-visit-red-*.json`).

Limits: Chromium only (QA owns the cross-project SW lane), guest mode (no signed-in backend on this
port), no real installed PWA/standalone or mobile browser; server flip models a deploy.

## OBS-2 — Firefox axe renderer crash on the labels manager: fixed, coverage retained

Reproduced deterministically on Firefox 159.0 (Playwright 1.65.2, `@axe-core/playwright` 4.14.1),
both desktop and mobile viewport: after creating `Work` in Edit labels, `AxeBuilder.analyze()` (or an
in-page `axe.run`) crashes the renderer with `frame.evaluate: Page crashed` / `page:crash`. The
labels dialog without rows passes; entry screen, notes grid, editor, checklist, options sheet,
diagnostics all pass. No WCAG violation was ever returned because axe never completed.

Isolation (`evidence/web/obs2/`):
- **Rule-independent**: crash with WCAG tags, with `wcag2a` only, with `color-contrast` disabled,
  with only `button-name`, only `label-content-name-mismatch`, and with in-page injected
  `axe.min.js` on the dialog or just the `Work` row button.
- **Not CSS/animation/icons/form/timing**: removing the create form, icons, rename/delete buttons,
  dialog classes, all classes or stylesheets still crashed; waiting 200/1000 ms, removing
  `animate-in`, and blurring the active element still crashed.
- **Minimal static fixture passes**: a hand-written dialog + `aria-labelledby` row button (with
  simple, colon, underscore or React-style ids) produces violations `document-title`/`html-has-lang`
  and no crash. The app's dialog without the label row also passes.
- **The trigger is the row's `aria-labelledby` pair on generated ids**: on the live page, stripping
  only `aria-labelledby` passed; stripping only `id` attributes passed; replacing the button's
  content with plain text passed; renaming the id pair at runtime sometimes passed. Deterministic
  non-prefix ids (`labels-row-0-name` / `labels-row-0-count`) and a sanitized-useId variant still
  crashed when rendered from the start of a fresh build (`obs2-green3`).
- **Fix**: the row button no longer uses `aria-labelledby` at all; it exposes the same accessible
  name — `Work No notes` — through `aria-label={`${label.name} ${noteCountText(...)}`}` while the
  visible text stays on screen (space text node preserved). The error text id is a plain
  deterministic `labels-error`. This keeps the WCAG 2.5.3 Label-in-Name content (name contains both
  visible pieces) without the generated-id reference Firefox/axe crashes on.

After the fix:
- `obs2-green.mjs` on a fresh build (port 4195): **4/4 lanes OK** — chromium desktop, mobile-chrome,
  firefox desktop, mobile-firefox; no crash, **0 axe violations**, row matched by
  `getByRole('button', { name: /^Work No notes$/ })`, visible text `Work No notes`
  (`evidence/web/obs2/obs2-green-fixed.log`).
- Real repo spec `e2e/accessibility.spec.ts` run against that build with a temp config: labels
  manager test **3/3 passed** (chromium, firefox, mobile-firefox, 16.9 s); full file **38 passed /
  6 skipped / 0 failed** across chromium, mobile-chrome, firefox and mobile-firefox (1.4 m)
  (`obs2-e2e-labels.log`, `obs2-e2e-accessibility-all.log`). The previously crashing Firefox tests
  now pass with coverage retained — no skip, no tolerance, no rule exclusion, no test weakening.
- Unit: `LabelsScreen.test.tsx` 5/5; the row test now asserts `aria-label="Work 2 notes"`, no
  `aria-labelledby`, and visible text `Work 2 notes`; axe's own Label-in-Name check passes in the
  live scan above.

Residual: the underlying Firefox renderer bug (triggered by axe computing accessible names through
an aria-labelledby reference to generated ids in this live React dialog) is not root-caused inside
Firefox/axe; the product-side change removes the fragile pattern while preserving semantics. The
minimal repro scripts are kept for an upstream report (`evidence/web/obs2/obs2-repro.mjs`,
`obs2-minimize.mjs`, `obs2-postcrash.mjs`).

## C3/C5 — D-03, P3 items and UX exceptions

No editor, toolbar, card-preview, density, top-bar, view-toggle or layout source changed after
Phase 2 code HEAD `216edfe6` (`git diff --name-only 216edfe6..0ad1445e -- web/src`: only F11,
OBS-1, OBS-2, QA3-01 files and tests). Phase 2 evidence therefore stands unchanged:

- **D-03**: toolbar band outside the scrollport; measured 0 lines under the toolbar at
  320×640, 390×844, 640×450, 1280×720 and 1440×900 in light/dark/AMOLED/forced-colors; covered by
  `e2e/editor-toolbar-layout.spec.ts` (7 tests, chromium + mobile-chrome 7/7 in Phase 2).
  Not re-measured here; QA's matrix on `0ad1445e` re-executes the spec and its geometry assertions.
- **D-07**: 44 px effective targets unchanged; leftovers documented in Phase 2 UX review.
- **D-08**: blank-line collapse preview-only unchanged; `ux-polish-p3.spec.ts` (incl. Firefox
  half-leading tolerance `216edfe6`) included in QA matrix.
- **D-09**: "Compact — denser cards" unchanged; `web-density.spec.ts` copy unchanged.
- **D-11**: phone "Viewing Archive/Trash" pill unchanged.
- **D-14**: empty-body / Add-checklist spacing unchanged.
- **V-02**: equal-height row stretch remains; no regression found.
- **UX F5**: editor title/body focus remains caret-only (buttons keep focus rings); not scored as a
  WCAG failure and left unchanged (owner/UX exception recorded in Phase 2).
- **D-06/V-06** (owner palette decision) and **D-12** (Windows 640×480 FAB/timestamp) are unchanged
  and out of scope for this pass.

## Verification run in this pass

| Check | Command / lane | Result |
|---|---|---|
| Focused F11/QA3-01/OBS-2 unit | `cd web && npx vitest run <11 files>` | **60/60 passed** on `0ad1445e` |
| Full unit | `cd web && npm test` | **226 files / 1,767 tests passed** |
| Lint | `cd web && npm run lint` | 0 errors / 39 pre-existing warnings |
| Typecheck | `cd web && npm run typecheck` | exit 0 |
| Production build | `VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_ANON_KEY=sb_publishable_placeholder npm run build` | exit 0, 56 precache entries |
| Pages verify | same env `npm run verify:pages` | "Cloudflare Pages artifacts verified in web/dist" |
| Audit UI | `cd web && npm run test:audit-ui` | **184 passed** (4.2 m) |
| OBS-1 SW two-build | `SW_PORT=4192 … node sw-update-test-phase3.mjs` | **28/28 checks**; red-before 4/4 |
| OBS-2 axes | `node obs2-green.mjs`; `npx playwright test --config /tmp/…/pw-obs2.config.ts accessibility.spec.ts` | 4/4 lanes; 3/3 labels; 38 passed / 6 skipped |
| F11 red-before | detached worktree `bcc491e2` + new tests/hooks | 14 failed / 28 passed |
| Surfaces / two-tab / isolated auth flows / full matrix / perf | **QA on `0ad1445e`** | pending |

Host: Linux 7.0.0-48-generic x86_64, 15 GiB RAM (shared with other workstreams; 0–2 GiB free during
runs), Node 24.22.3, Playwright 1.65.2, Chromium 158.0.8127.18, Firefox 159.0, axe-core 4.14.1.

## Limits and residual risks

- **QA rerun pending** on `0ad1445e`: F11 lanes C/D and plain A→B reload, Firefox/mobile-Firefox
  axe in the full matrix, surfaces (12/12 per project), two-tab, signed-in/attachment/backup/
  deletion flows on the isolated stack, full 8-project matrix (WebKit/mobile-Safari and Edge were
  unavailable on this host in Phase 2: missing OS deps / msedge absent; not re-probed here) and
  `performance.spec.ts` (perf on an idle host must be coordinated; no new perf claim is made here).
- F11 in-flight writes from *another tab* for a deleted owner are not repository-wide fenced; the
  editor draft flush is, and realtime/cleanup are owner-scoped. A sync mirror in another tab could
  in theory land during cleanup; marker/next sweep would remove it. Narrow, not runtime-exercised.
- A signed-out startup-sweep failure keeps the marker and retries on the next mount/Retry; it
  surfaces as an error toast at the gate and is not a blocking screen (there is no notes screen).
- `endDeletedAccountSessionSupabase` checks the shared session immediately before `signOut`; a B
  sign-in racing inside that same tick is not fully eliminable at this layer (Supabase's lock
  serialises the two operations).
- OBS-1 was verified on Chromium only, in guest mode, with a flipped static server (not a real
  deploy/PWA install); QA owns the cross-project SW lane on the candidate SHA.
- OBS-2's Firefox renderer crash mechanism is addressed product-side, not root-caused in
  Firefox/axe; the minimal repro is retained.

## Evidence index (`docs/audits/2026-12-20-phase3/evidence/web/`)

- `f11/f11-red-before-bcc491e2.log` — old-behaviour run (14 failed / 28 passed).
- `f11/f11-focused-on-0ad1445e-11-files-60-tests.log` — 11 F11/QA3-01/OBS-2 unit files, 60/60 on
  `0ad1445e` (supersedes the pre-final 46/46 and 55/9-file snapshots).
- `f11/unit-full-226-files-1767-tests.log` — full unit run.
- `gates/lint-typecheck.log`, `gates/prod-build-pages-verify.log`, `gates/audit-ui-184-passed.log`.
- `obs1/sw-update-result-28of28-green.json`, `obs1/sw-update-green.log`,
  `obs1/sw-first-visit-red-84477c5c.json`, `obs1/sw-first-visit-red.log`,
  `obs1/sw-update-test-phase3.mjs`, `obs1/sw-first-visit-red.mjs`, `obs1/static-server.mjs`.
- `obs2/obs2-repro.log`, `obs2/obs2-minimize.log`, `obs2/obs2-postcrash.log`,
  `obs2/obs2-green-fixed.log`, `obs2/obs2-e2e-labels.log`, `obs2/obs2-e2e-accessibility-all.log`,
  plus the repro scripts (`obs2-repro.mjs`, `obs2-minimize.mjs`, `obs2-postcrash.mjs`,
  `obs2-green.mjs`, `pw-obs2.config.ts`).
- QA runtime evidence for lanes A–D on `84477c5c` lives with QA at
  `/tmp/notelikeus-phase3-qa/evidence/f11-cleanup-84477c5c-v2/` and `/tmp/notelikeus-phase3-qa/logs/`
  (QA-owned; not copied here).

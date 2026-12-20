# Independent QA / runtime qualification — Notelikeus Phase 2 (2026-12-20)

Owner: `qa2` (task-14). Read-only on product code: no product file was edited by this pass. All
temporary scripts, builds and evidence live under `/tmp/notelikeus-phase2-qa/`. Nothing was pushed,
deployed, migrated on a hosted system, or run against production data. The owner's local Supabase
container `supabase_db_notelikeus`, its volume and the owner's `local.properties` were never
started, reset or written. The owner's local DB was untouched; the isolated stack below is a
separate CLI project with its own containers and volumes.

## 0. Final verdict (one screen)

- **Backend `9c15b795` + F7 test (`200ae2e0`) on HEAD `216edfe6`: PASS.** Fresh 47/47 migration
  replay; pgTAP **47 files / 614 tests** on clean reset; DB-01/DB-03 race 9/9 + both controls;
  independent DB-01/DB-02 race with control; DB-02 abuse 0 failures; Worker 210 tests; lifecycle
  16/16; account deletion 36/36; guard tests pass. Nothing hosted/deployed.
- **Web `15f7bf55` matrix: 924 passed / 6 failed / 122 skipped across chromium, mobile-chrome,
  firefox, mobile-firefox (263 tests each).** 4 of 8 projects unavailable locally (WebKit deps
  missing; Edge not installed). Of the 6 failures: 2 transient renderer crashes that pass in
  isolation; 2 Firefox D-08 tolerance failures fixed test-only in `216edfe6` (recheck 10/10); 2
  deterministic Firefox axe-scan renderer crashes (labels manager; isolated persistent, not a WCAG
  violation). Surfaces **48/48**; SW update **11/11** (returning visit waits for autosave; first-
  visit auto-reload gap recorded); multi-tab **5/5**; performance budgets 6/6; no perf regression
  evidenced (D-03 geometry objectively fixed).
- **Signed-in flows on `df6d8233`: 23/23**, including the deleted-account reload bug I found on
  `15f7bf55` (23/24) and its fix verification; affected specs re-run on final: **44/44** (11 per
  project). Static gate on `216edfe6`: lint 0/39, typecheck 0, unit **219 files / 1,727 tests**,
  build + Pages verify + secret scan + header parity pass.
- **Android: PARTIAL, pre-fix baseline only** (guest note/picture/no-upload confirmed; prompt and
  reminder matrix not run; F1/F2/F3 fixes not runtime-qualified). **Windows: NOT RUN** (no host).
- **Not a clean release sign-off for Web/Android/Windows as a whole**: Web is qualified on 4 browser
  projects with the Firefox a11y crash + first-visit SW gap as residuals; Android and Windows need
  their runtime passes; WebKit/Safari/Edge must run in CI.

## 1. Artifacts, commits and what was tested on which SHA

| Item | Value |
|---|---|
| Repository / branch | `/home/shareef01/Development/Projects/Active/Notelikeus`, `audit/2026-12-20-phase2` |
| Phase 1 baseline | `4f4b2e6f` (Phase 1 report HEAD) |
| Backend | `9c15b795` (`db: require Worker-authoritative attachment metadata and cover finalize races`) — DB-01/02/03/04, Worker, pgTAP, races, docs |
| CI / release guards | `17988cb1` (Android tag↔versionName guard, workflow triggers/secrets, pairing/drift) |
| Android | `efd33351` (guest adoption / AND-S1) + `ef3f8564` (AND-S2 failed-save prompt) — emulator baseline only; see §10 |
| Web (D-03/P3) | `15f7bf55` (`web: put the formatting toolbar above the note and polish phone chrome`) |
| Web (deleted-account fix) | `df6d8233` (`web: clear a deleted account on reload when realtime baseline answers NL003`) on top of `15f7bf55`; only `notesSyncService.ts` + `retryNotesLoad.ts` differ |
| Web final code HEAD | `216edfe6` (`test: allow Firefox half-leading tolerance in the D-08 preview assertion`) on top of `df6d8233`; only `web/e2e/ux-polish-p3.spec.ts` differs from `df6d8233`, so app code = `df6d8233`. HEAD at qualification end = `216edfe6`; a docs-only commit was still pending. Matrix ran on `15f7bf55`; the two changed modules + the tolerance fix were re-verified on `df6d8233`/`216edfe6` (§4, §5, §7). |
| Working tree during qualification | `web/` clean at the archived commits. Non-web WIP (Android F1/F2/F3 fixes, docs) was uncommitted in the tree while this pass ran and was **not** part of any web/backend build here; it is not qualified by this report. `docs/audits/2026-12-20-phase2/` was being written by the lead and is not counted as tested code. |
| Web e2e build (15f7bf55) | `vite build --mode e2e` from the working tree (web clean at `15f7bf55`), output `web-dist-e2e-final`; `VITE_SUPABASE_URL=http://127.0.0.1:55326`, `VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8787` (env override of `.env.e2e`, verified in bundle: 55326=1, 8787=1, 54326=0); sha256 index `1f848edfffa9bd466a5fc6f4f59c867bdf1367ec0b75d6fc6a44a29a4f876d4b`, sw `caf8736695d5b05a0579766a55e36166bdc99491f26a5189db793c2c631f3f8c` |
| Web e2e build (df6d8233) | `git archive df6d8233 web` → build `web-dist-e2e-fix`; 55326=1, 8787=1, 54326=0; sha256 index `6c5237d233010250a66c18e2f186fa7df931734f112e6cc0fbeaede5ed2ef8eb`, sw `742e551f60c18dd5af0dcafc2ed7e1540b7e8f20edab648359ec98707fca8897` |
| Production web build | `npm run build` with placeholder Supabase URL + `npm run verify:pages` (both SHA trees) |
| Isolated backend | Supabase CLI project `notelikeus-qa2`, workdir `/tmp/notelikeus-phase2-qa/workdir`, API `127.0.0.1:55326`, DB `127.0.0.1:55325`, own volumes (`supabase_db_notelikeus-qa2`, `supabase_storage_notelikeus-qa2`). Test-only diffs from `supabase/config.toml`: project id, ports, `sign_in_sign_ups=1000`, services excluded `studio,imgproxy,postgres-meta,logflare,vector,edge-runtime,supavisor`. |
| Local Worker | Temp copy `/tmp/notelikeus-phase2-qa/worker-qa` of `workers/attachments` at `9c15b795`; `wrangler dev --local --port 8787 --test-scheduled`, local R2, `SUPABASE_URL=http://127.0.0.1:55326`, local keys in `.dev.vars` (service role present) |
| Preview / harness | Final e2e builds served by `vite preview --bypass-lock` on 4173 (`15f7bf55`) / 4175 (`df6d8233`); verified by serving `index.html` sha256 before use. A first matrix attempt was discarded because the old smoke preview still held 4173 (see §5). |
| Browser environment | Chromium `158.0.8127.18` and Firefox `159.0` launch; WebKit (`webkit-2388`) fails to launch ("Host system is missing dependencies to run browsers"); `msedge` not installed ("Chromium distribution 'msedge' is not found at /opt/microsoft/msedge/msedge") |
| Host | Linux 7.0.0-48-generic x86_64, AMD Ryzen 7 4800H (16 threads), 15 GiB RAM, ~4 GB free disk at the end; shared with teammates' Gradle/Playwright/emulator runs during the day |

## 2. Environment / tools

Node `v24.22.3`, npm `11.19.1`, pnpm `12.23.0`; Docker `29.1.3`; repo Supabase CLI `3.0.0`
(`node_modules/.bin/supabase`); JDK `21.0.13.1`; Playwright `1.65.0`; wrangler `4.173.1` from the
local npx cache (I ran the cached binary directly because `npx wrangler` tried to fetch 4.176.0);
Android SDK/emulator + `adb 37.0.3`, KVM (`/dev/kvm`, user in `kvm`). Android build tools from
`.$ANDROID_HOME`.

## 3. Web static gate

| Check | `4f4b2e6f` baseline | `15f7bf55` | `df6d8233` |
|---|---|---|---|
| `npm run lint` | 0 errors / 39 warnings | 0 errors / 39 warnings | 0 errors / 39 warnings |
| `npm run typecheck` | exit 0 | exit 0 | exit 0 |
| `npm test` (tooling + vitest) | 218 files / 1,718 tests pass | **219 files / 1,727 tests pass** | **219 files / 1,727 tests pass** |
| `npm run build` (placeholder Supabase env) | — | exit 0 | exit 0 |
| `npm run verify:pages` | — | exit 0 | exit 0 |
| `node --test web/scripts/bundleSecrets.test.mjs` | — | 10 pass / 0 fail | 10 pass / 0 fail |
| `node cloudflare/scripts/verify-headers-parity.mjs` | — | exit 0 | exit 0 (5 pass) |

Logs: `logs/web-baseline-lint-typecheck-test.log`, `logs/web-static-final.log`, `logs/web-static-final-216.log` (run on HEAD `216edfe6`, where `web/` differs from `df6d8233` only by the `ux-polish-p3.spec.ts` tolerance).

## 4. Web Playwright matrix

Runnable projects: **chromium, mobile-chrome, firefox, mobile-firefox** (4 of 8). Unavailable, with
the exact launch error captured by running `e2e/app-boot.spec.ts` on each project
(`logs/unavailable-*.log`):

| Project | Result |
|---|---|
| `webkit`, `mobile-safari` | **unavailable** — `browserType.launch: Host system is missing dependencies to run browsers` (2 launch failures each; needs `sudo npx playwright install-deps`, not available to this agent) |
| `edge`, `mobile-edge` | **unavailable** — `Chromium distribution 'msedge' is not found at /opt/microsoft/msedge/msedge` (needs `npx playwright install msedge` + Microsoft repo; not installed) |

Run command (per project, one worker; the 4 projects were launched in parallel):
`VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8787 npx playwright test --project=<name> --output /tmp/notelikeus-phase2-qa/test-results-final/<name>`
against the `15f7bf55` preview (`index.html` sha256 verified `1f848edf…`, 4173). Local retries = 0.
A first attempt was discarded because an old smoke preview still held 4173 (see §1); the numbers
below are from the verified final preview.

| Project | Passed | Failed | Skipped | Total | Time |
|---|---:|---:|---:|---:|---:|
| chromium | 259 | 1 | 3 | 263 | 12.6 m |
| mobile-chrome | 226 | 1 | 36 | 263 | 11.4 m |
| firefox | 224 | 2 | 37 | 263 | 13.9 m |
| mobile-firefox | 215 | 2 | 46 | 263 | 13.4 m |
| **Total** | **924** | **6** | **122** | **1,052** | |

Command exit codes were 1 for all four projects because of the failures below. Logs:
`logs/matrix-{chromium,mobile-chrome,firefox,mobile-firefox}.log`; traces/error contexts under
`test-results-final/<project>/`. Skipped tests are project-inapplicable cases (e.g.
`performance.spec.ts` is desktop-Chromium-only → 6 skips in each non-Chromium project;
`touch-selection-circle.spec.ts` is touch-only → 2 skips in desktop Chromium; forced-colors,
desktop-only/mobile-only layout cases), not silent passes. The full run includes the new
`editor-toolbar-layout.spec.ts` (7), `ux-polish-p3.spec.ts` (5), `performance.spec.ts` (6 on
chromium) and `two-tabs.spec.ts`.

Failure classification (each re-run on the quiet host after the matrix, with 4–5 GB RAM free):

| Failure | Matrix cause | Isolated re-run | Classification |
|---|---|---|---|
| chromium `sync-status.spec.ts:49` (large image + interrupted upload) | `Target crashed` (renderer crash while 4 projects ran; ~1.1 GB RAM free) | `sync-status.spec.ts --project=chromium` → **2/2 passed** (13.7 s) | **Transient environment/resource crash**, not a product failure |
| mobile-chrome `sort-order.spec.ts:89` | `Target crashed` | `sort-order.spec.ts --project=mobile-chrome` → **4/4 passed** (10.1 s) | **Transient environment/resource crash** |
| firefox + mobile-firefox `accessibility.spec.ts:148` "the labels manager has no WCAG violations" | `Error: frame.evaluate: Page crashed` inside the axe `scan(page)` after the dialog and label row rendered | Re-run isolated (`accessibility.spec.ts --project=firefox --project=mobile-firefox`): **still crashes** in both projects at the same `scan(page)` line (`frame.evaluate: Page crashed`); the other axe scans in that file pass (16 passed / 4 skipped / 2 failed, 48.4 s) | **Deterministic Firefox renderer crash during the axe scan of the labels dialog**; no WCAG violation was reported (axe never returned). Firefox accessibility of the labels manager remains unverified; Chromium/mobile-chrome pass it. Exact error/context: `test-results-final/recheck-ff-a11y/`, `logs/recheck-firefox-a11y.log`. Environment/renderer (axe-core + Firefox) limitation to follow up. |
| firefox + mobile-firefox `ux-polish-p3.spec.ts:83` D-08 | `text begins on the first preview line: expected <= 265, received 265.5` (0.5 px first-glyph line-box difference) | Re-run at `216edfe6` (test-only +4 px tolerance fix): `ux-polish-p3.spec.ts --project=firefox --project=mobile-firefox` → **10/10 passed** (34.5 s) | **Test-portability (Firefox half-leading) issue**, fixed in `216edfe6`; D-08 behaviour passes on both Firefox projects |

On `df6d8233`/`216edfe6`, only `notesSyncService.ts` and `retryNotesLoad.ts` differ from
`15f7bf55` (plus the `216edfe6` test tolerance in `ux-polish-p3.spec.ts`). The affected auth/data
specs were re-run there: `note-lifecycle`, `save-failure`, `sync-status`, `account-switch` across all
4 projects → **11 passed in each of the 4 projects (44/44)** — chromium 44.8 s, mobile-chrome 46.8 s, firefox 57.9 s, mobile-firefox 56.4 s (`logs/affected-*.log`). The deleted-account reload scenario is covered in §7 on `df6d8233`.

`performance.spec.ts` on chromium (inside the matrix, 6/6 passed, `logs/matrix-chromium.log`) printed:
cold start 1,000 notes median 174 ms; 10,000 notes median 801 ms; open short 338 ms / 2,000-line
89 ms; typing in the 2,000-line note input→paint median 16 ms / p95 32 ms, handler median 10.2 ms /
p95 25 ms; typing one-line note 16 / 24 ms paint, handler 4 / 5.2 ms; 150-step scroll 1,000 notes
p50 16.7 / p95 33.3 / max 50 ms (3 frames >50 ms, 1000 cards, 29,000 DOM nodes, 20 MB heap);
10,000 notes p50 16.7 / p95 33.3 / max 50 ms (3 frames >50 ms, 140 cards); 300 photo notes:
thumbnails cached 128, in use 12, heap 12 MB. All six budgets passed on a shared, busy host.

### Surfaces (`ui-ux-surfaces.spec.ts`, `playwright.surfaces.config.ts`)

`playwright.surfaces.config.ts` (`ui-ux-surfaces.spec.ts`, fixture server on 4174,
dev server started with `--bypass-lock`, source at HEAD `216edfe6`; all four projects):
**12/12 passed in each project** — chromium 14.0 s, mobile-chrome 15.1 s, firefox 23.7 s,
mobile-firefox 22.9 s (48/48 total). Logs `logs/surfaces-*.log`.

## 5. Service-worker update across two real builds (`15f7bf55`)

Method: two real `vite build --mode e2e` bundles of `15f7bf55` differing only in a
`<meta name="qa2-build" content="a|b">` in `index.html` (hence different precache manifest/sw.js:
A `b8487a13…`, B `ebfd8e36…`). A symlink flips the static server from A to B while the page is open
on A; the page calls `registration.update()`.

Results on `15f7bf55`: **11/11 checks pass** (`scripts/sw-update-test.mjs`,
`evidence/sw-update-final/sw-update-result.json`, `logs/sw-update-final.log`):
- Returning visit (page already controlled when `registerSW` ran) with an unsaved editor: typed a
  marker inside the 1 s autosave window, flipped the server to build B and called
  `registration.update()`. New worker: `installed` → `activating`/`controllerchange`/`beforeunload`
  at ~1.0–1.3 s after install, i.e. **waited for the pending autosave** (2,312 ms from last key to
  build B, 2,303 ms from the update call; timer debounce is 1 s); page reloaded onto build B
  (meta=b), new SW controls it, the marker and older text are intact in the editor, and survive a
  further reload on B.
- **Observation (pre-existing; `main.tsx`/`sw.ts` unchanged since `ae327d80`)**: a **first-visit
  tab** (page was NOT controlled when `registerSW` ran; first worker claimed it later) runs
  `onNeedRefresh` → `updateSW(true)` and the new worker activates, but the page does **not**
  auto-reload: meta stays A; a manual reload serves B. Workbox's `controlling.isUpdate` is `false`
  for a page that was uncontrolled at registration. No data loss (autosave still runs); the tab
  keeps the old bundle until the user reloads/navigates. Returning visits are unaffected. Recorded
  as an observation, not a Phase 2 regression.
- The SW run is on `15f7bf55`; `df6d8233` changes only two JS modules (`notesSyncService`,
  `retryNotesLoad`) and `216edfe6` changes only one test file, so the SW registration/update code
  and precache logic are unchanged. The two-build SW run was **not** repeated on `df6d8233`; treat
  the 11/11 as qualified on `15f7bf55` with that unchanged-code caveat. (Lead's correction to the
  draft report.)

## 6. Multi-tab concurrent edits

Guest mode, one browser context with two tabs sharing IndexedDB + BroadcastChannel (`scripts/qa2-multitab.mjs`).

On `15f7bf55`: **5/5 checks pass** (`evidence/multitab-final/multitab-result.json`,
`logs/multitab-final.log`); on `df6d8233` (deleted-account fix only): **5/5 checks pass** (`evidence/multitab-fix/multitab-result.json`, `logs/multitab-fix.log`).
- Lost-broadcast (tab 2's BroadcastChannel listener removed): tab 1 saved `ALPHA`, tab 2 on the old
  words typed `BETA` and saved → original note keeps `ALPHA`, tab 2's draft is kept as
  `"<title> (conflicted copy)"` with `BETA`; both notes on disk after both tabs leave the editor.
- Delivered-broadcast: tab 1 saved `GAMMA`; tab 2's open editor did **not** adopt the newer words
  before typing (it kept its own draft), so tab 2 typing `DELTA` also forked a conflicted copy;
  both markers survive on disk — no silent loss. (The repo's `two-tabs.spec.ts` separately pins the
  stale-tab pin-only case; it passed in all 4 projects in the matrix.)

## 7. Signed-in runtime workflows on the isolated stack

`scripts/qa2-auth-flows.mjs` with two synthetic accounts and three browser contexts ("devices"),
real local Supabase + local Worker + local R2. No production data; all users are synthetic
`@example.com` accounts on the isolated stack.

On **`df6d8233`** (fix build, `evidence/auth-flows-fix/auth-flows-result.json`,
`logs/auth-flows-fix.log`): **23/23 checks pass**.
- **Two accounts / two devices**: account A created on device 1, note synced (DB verified); device 2
  signs in to A and pulls it; device 2 creates a second note; database shows 2 notes for A and
  **device 1 sees the new note without a reload** (live realtime/pull delivery); account B created
  on device 3 starts empty (0 notes/attachments/tombstones), cannot see A's notes, its note is
  stored under B only, and device 2 (A) does not see B's note.
- **Signed-in attachment**: device 1 opens note, attaches `icon-192.png` (498 B) through the toolbar
  → Worker `PUT 200`; DB `note_attachments` row has `mime_type=image/png, size_bytes=498`; device 2
  reloads, opens the note, downloads and renders the same image bytes (width 192, sha256 matches
  source `fa7b6771…`).
- **Signed-in backup/restore**: complete backup exported from account A (zip bundle, 2,203 B);
  imported into a fresh guest session; both notes restored and the restored image bytes match the
  uploaded picture.
- **Account deletion through the UI**: Settings → Delete account → type `DELETE` → confirm; auth
  user A is gone; `notes`, `note_tombstones`, `note_attachments`, `sync_meta`, `account_sync_state`
  all 0 for A; device 1 returns to the auth gate; bystander B still exists with its note, its
  device still shows it; **device 2 holding A's old session reloads → is signed out and no longer
  shows A's notes** (the `df6d8233` fix; see §12).
- **On `15f7bf55`** (same harness): **23/24** — the same flow except the device-2 reload check
  failed (`signedOut=false, A-notes=1`, syncError `account_deleted: this Notelikeus account was
  deleted.`), self-healing only after a synthetic visibility change. Evidence:
  `evidence/auth-flows-final/`, `logs/auth-flows-final.log`. Root cause and fix in §12.

## 8. Backend qualification (`9c15b795`)

All on the isolated stack, using `git archive 9c15b795` backend files copied into the QA workdir
(working-tree edits were not used); owner DB untouched.

| Check | Command | Result | Log |
|---|---|---|---|
| Fresh migration replay | `supabase db reset --workdir /tmp/notelikeus-phase2-qa/workdir --yes` | **47/47 migrations** applied on a freshly recreated DB incl. `20261220010000` (trust) and `20261220020000` (pull limit); `schema_migrations`=47; exit 0 | `logs/backend-final-dbreset-pgtap.log` |
| pgTAP | `supabase test db --workdir …` | **Files=47, Tests=611**, 4 s, PASS (incl. new `notelikeus_attachment_worker_finalize.test.sql`, `notelikeus_pull_changes_limits.test.sql`) | same |
| Final clean-reset pgTAP with F7 (`200ae2e0` test file, plan 49) on HEAD `216edfe6` | `supabase db reset` then `supabase test db` | **Files=47, Tests=614, PASS**, 4 s — the added F7 legacy-auth-role test passes. (A run before the clean reset failed 3 order-dependent `notelikeus_account_deletion.test.sql` assertions because 9 `account_deletion_requests` rows from my earlier E2E runs remained; see OBS-6.) | `logs/backend-final-reset-pgtap-f7.log` |
| DB-01/DB-03 race | `NOTELIKEUS_DB_CONTAINER=supabase_db_notelikeus-qa2 bash scripts/ops/attachment-finalize-delete-race.test.sh` | **9/9** (finalize-vs-delete: finalize refused after 3,015 ms, no row/claim; quota race: refused after 2,873 ms, bytes stayed at 209,715,200, rows=20) | `logs/backend-final-races.log` |
| Race negative controls | `ATTACHMENT_RACE_CONTROL=note-lock` and `finalize-locks` | both **caught** (4 and 8 expected failures, exit 0), core function restored | same |
| Other committed races | `wipe-lock-race.test.sh`, `note-write-race.test.sh` | 2/2 and 5/5 | same |
| Independent DB-01/DB-02 race | `scripts/db01-db02-final-race.sh` (worker RPC path + `postgres` owner + authenticated delete; control strips the lock) | forward delete blocked 2,646 ms, row soft-deleted with `10\|image/png\|true`; reverse finalize blocked 2,212 ms then "note is tombstoned"; control reproduced live-row-on-tombstone (`0\|1\|1\|1`) then restored | same |
| DB-02 independent abuse | `scripts/db02-abuse.sh` | **0 failures**: authenticated 7-arg direct RPC → HTTP 403 `42501 permission denied`, 0 rows; 6-arg → 403; `finalize_note_attachment_put_worker` as authenticated → 403, as anon → 401; real Worker PUT → DB row recorded exact `70\|image/png` | `logs/db02-abuse-final.log` |
| Worker unit/typecheck/lint | `npm --prefix workers/attachments test/run typecheck/run lint` | **8 files / 210 tests** pass; typecheck exit 0; lint 0 warnings/0 errors | `logs/worker-guards-final-backend.log` |
| Deploy config test | `node --test scripts/ops/attachments-worker-deploy.test.mjs` | 8 pass / 0 fail | same |
| Migration guard test | `bash scripts/ops/require-migrations-applied.test.sh` | 18/18 `ok` | same |
| Worker lifecycle E2E | `node lifecycle.e2e.qa2.mjs` (Miniflare R2, trusted finalize path, service key in `.dev.vars`) | **16/16 checks** | `logs/worker-lifecycle-final.log` |
| Account-deletion E2E | `node account-deletion-e2e.qa2.mjs` (real `wrangler dev --local`, local R2) | **36/36 checks** (DELETE /v1/account, old-token refusal, amr refresh, interrupted sweep, stray R2 bytes, bystander isolation) | `logs/account-deletion-final.log` |
| CI release guard | `node --test scripts/ops/require-release-version.test.mjs` (`17988cb1`) | 8 pass / 0 fail | run in terminal |

Not run for backend: hosted migration/deploy, live R2, Worker cron on real Cloudflare. The DB-03
race is committed and wired in CI guards; I ran it locally against the isolated DB.

## 9. Performance re-measurement

Method: `scripts/perf-qa2.mjs` — guest mode, synthetic notes seeded through the app's own
`__NOTELIKEUS_LOCAL_NOTES__.putNotes` hook (0 / 10 / 100 / 1,000 / 10,000 notes; the 1,000-note set
holds a 2,000-line note), headless Chromium 1280×800, Event Timing (8 ms granularity), medians of
3 cold reloads, 30 × 1,200 px wheel scroll steps, 3 search fills, autosave measured from last key to
the note appearing in the store and verified after reload. **Baseline** = web built from `ae327d80`;
**final** = web built from `df6d8233` (app code of final `216edfe6`). Both probes ran back-to-back in
parallel on the same shared host at ~15:39–15:42 while a DB reset and static checks were finishing;
this is **not** a quiet-machine benchmark and the deltas are within noise. Phase 1's own
`ae327d80` numbers (`docs/audits/2026-12-20/PERFORMANCE_REPORT.md`) are quoted for reference; the
methods are comparable, not identical.

| Metric (median unless noted) | Phase 1 report (`ae327d80`, shared host) | Local baseline `ae327d80` | Local final `df6d8233` | Reading |
|---|---:|---:|---:|---|
| Cold start 0 / 10 / 100 / 1,000 / 10,000 notes (ms) | 81 / 98 / 91 / 194 / 661 | 81 / 82 / 109 / 175 / 820 | 98 / 97 / 124 / 183 / 724 | within run-to-run noise; all ≤ 1 s at 10k |
| Open note: short / 2,000-line (ms) | 326 / 356 | 331 / 71 | 329 / 80 | unchanged |
| Typing in 2,000-line note, input→paint p50 / p95 (ms) | 16 / 24 | 40 / 48 | 24 / 32 | both runs noisy; matrix `performance.spec` on final gave 16 / 32 |
| Typing handler p50 / p95 (ms) | 9.1 / 26.3 | 9.7 / 17.7 | 10.8 / 18.2 | unchanged within noise |
| Formatting toolbar geometry | sticky inside scrollport (D-03 bug) | band absent; toolbar **inside** scrollport (gap −78 px); **3 visible text blocks under it** | band present, outside scrollport (scrollport top − toolbar bottom = **+9 px**); **0 visible blocks under it** | D-03 fixed (objective before/after) |
| Bold click → next paint (ms) | — | 21 | 18 | unchanged |
| Autosave after last key (ms) | ~1.02–1.06 s | 1,071 | 1,063 | 1 s debounce + write; marker persisted after reload in both |
| Reopen 2,000-line note after reload (ms) | — | 354 | 357 | unchanged |
| Single-note write (ms) | 1–3 | 1.9 | 1.8 | unchanged |
| Scroll 1,000 notes, p50 / p95 / frames >50 ms | 16.7 / 33.2 / 0 | 16.7 / 33.3 / 0 | 16.7 / 33.4 / 0 | unchanged (498 cards mounted in both) |
| Scroll 10,000 notes, p50 / p95 / max / frames >50 ms | 16.7 / 33.3 / 50 / 1 | 16.7 / 49.9 / 50 / 0 | 16.7 / 33.3 / 33 / 0 | final within baseline/Phase 1 range; no regression |
| Search 1,000: 1 result / 0 results / keystroke p50,p95 (ms) | 60 / 71 / 32 | 105 / 53 / 24,32 | 132 / 40 / 24,32 | noisy (3 fills; host shared) |
| Search 10,000: 1 result / 0 results / keystroke p50,p95 (ms) | 67 / 92 / 24–32 | 101 / 90 / 24,32 | 102 / 75 / 40,48 | within noise; no regression signal |
| 300-photo-note memory (matrix `performance.spec`, chromium) | — | — | thumbnails cached 128, in use 12, heap 12 MB | passes budget (cached ≤ 128) |

`performance.spec.ts` (the repo's own budgets, run inside the matrix on chromium) passed all six
tests on the final `15f7bf55` build; its numbers are quoted in §4. **Conclusion:** no performance
regression is evidenced for the affected workflows; D-03's layout change is confirmed objectively
(toolbar out of the scrollport, zero covered lines, same paint latency); scroll/typing/search/cold
start remain in the Phase 1 range. Do not read the small deltas as improvements or regressions —
the host was shared and each probe is a single run. Baseline/final JSON:
`perf/perf-baseline-ae327d80.json`, `perf/perf-final-df6d8233.json`; logs
`logs/perf-baseline-final.log`, `logs/perf-final.log`.

## 10. Android runtime — PARTIAL, pre-fix baseline

Full write-up: `ANDROID_RUNTIME_RESULT.md`; evidence `evidence/android/` (17 screenshots,
`logcat-notelikeus.txt`). **Partial and time-boxed**; the emulator was stopped at the lead's
request. It is a **pre-fix `efd33351`/`ef3f8564`** baseline (built from `15f7bf55`, Android code
identical): independent review found F1/F2/F3 whose fixes are in progress elsewhere, so final
Android requires re-qualification.

- Device: disposable `aus_qa_api37 -read-only` (Android 17 / API 37), QA debug APK built from the
  committed tree with env pointing at the isolated stack (`10.0.2.2:55326` / `:8787`); the stale APK
  on disk pointed at production and was not used. Build took 6 m 53 s; emulator boot ~75–114 s;
  Wi-Fi required `cmd wifi connect-network AndroidWifi open`.
- **Passed in the real app**: fresh-install auth gate; Continue offline → empty guest library;
  guest note create + autosave ("Saved on this device"); guest picture via toolbar "Add image" →
  system photo picker → `Attachment image` shown and saved; list card `Has image`; **no upload while
  guest** (no emulator account created, QA DB unchanged, Worker log 0 PUTs); sign-in entry reachable
  with debug test-login fields.
- **Not run** (time-box; no failure observed): the adoption prompt and Not now / Keep separate /
  Import outcomes; no-upload-before-choice with prompt open; Import durability/no duplicates;
  per-account fingerprint; A↔B switch; AND-S1 failure; autosave on pause; process death/force-stop;
  AND-S2 Retry/Discard UI; reminders (future/permission/deleted/archived/postponed/force-stop/
  re-arm/no duplicates); TalkBack. Checklist + helper: `ANDROID_RUNTIME_CHECKLIST.md`,
  `scripts/android_ui.py`.

## 11. Windows runtime

**NOT VERIFIED ON WINDOWS.** No Windows host exists here. Reproducible MSVC build + 17-row runtime
checklist (RTL, DPAPI, tray/reminders, IME, Narrator/UIA, high contrast, DPI, backups, account
deletion, installer) is in `WINDOWS_CHECKLIST.md`. Linux headless/pixel tests by the Rust owner are
not Windows verification; the RTL and "Pure black" changes remain unverified on a real Windows
window loop.

## 12. Defects and observations

1. **F-1 (found on `15f7bf55`, fixed in `df6d8233`, verified) — deleted account's notes stayed
   visible on a device that reopened the app.** Repro: device 1 deletes account A via the UI;
   device 2 (signed in as A) calls `reload()`. On `15f7bf55` device 2 stayed "SIGNED IN", showed
   A's local notes, and displayed the raw sync error `account_deleted: this Notelikeus account was
   deleted.`; only a `visibilitychange`/online trigger signed it out. The `15f7bf55` fix covered the
   **first-hydration** path (`hydrateIndexedDbFromRemote` throwing NL003) but on a reload
   `remoteHydrated` is already set, so hydration short-circuits and the NL003 instead arrives from
   `startNotesRealtimeSync` → `subscribeToNotes` → `loadBaseline()` → `onError`, whose
   `notesSyncService` callback had no `isAccountDeletedError` branch. `df6d8233` adds that branch
   (and the `retryNotesLoad` cloud catch); verified **23/23** on `df6d8233` (signed out, notes
   cleared, no raw error). Severity P2 (privacy/expectation: deleted account's local notes linger
   until focus; raw internal error shown); no data left the device and the server data was already
   gone. Pre-existing gap exposed by independent QA; not a Phase 2 regression.
2. **OBS-1 — first-visit tab does not auto-reload on SW update** (pre-existing; §5). Returning
   visits wait for the pending autosave and reload correctly; a page that was uncontrolled at
   `registerSW` time activates the new worker but stays on the old bundle until manual reload.
   P3, no data loss; recommends handling `controlling` when `isUpdate` is false for first-visit
   tabs or documenting it.
3. **OBS-2 — Firefox renderer crash during axe scan of the labels manager** (§4) — **isolated
   persistent renderer crash, not a WCAG violation.** On a quiet host, running
   `accessibility.spec.ts` alone across firefox + mobile-firefox gives 16 passed, 4 project-
   inapplicable skipped and 2 failed (both the labels-manager test); all other axe scans pass and
   Chromium/mobile-chrome pass it. It fails deterministically at `scan(page)` with
   `Error: frame.evaluate: Page crashed` after the dialog and the `Work No notes` row assertion had
   already succeeded. `playwright.surfaces.config.ts` passes **12/12 in all four projects** and the
   rest of the accessibility file behaves, so Firefox accessibility of the labels manager is the
   only unverified screen here; treat it as an axe-core/Firefox renderer limitation to investigate
   or waive, not a product assertion failure.
4. **OBS-3 — D-08 Firefox half-leading tolerance** (test portability; fixed in `216edfe6`):
   first-glyph line box measured 0.5 px beyond the Chromium-calibrated bound; the behaviour itself
   passed on both Firefox projects after the +4 px tolerance. 10/10 rechecked.
5. **OBS-4 — multi-tab delivered broadcast does not refresh an open editor's draft**; a stale tab's
   concurrent content edit forks a conflicted copy rather than merging (no silent loss; matches
   conflict design). Recorded from §6.
6. **OBS-5 — Android automation artefact** (pre-fix run): `adb input text` dropped the first title
   character in one note (`uest photo note`); not an app failure.
7. **OBS-6 — `notelikeus_account_deletion.test.sql` tests 26–28 are order-dependent on pre-existing
   `account_deletion_requests` rows**: full pgTAP failed those 3 after E2E runs left 9 rows in the
   table; clean DB passes all 47 files. Test-isolation hygiene (not a product bug); consider
   scoping those assertions to the test's own users or truncating the queue.
8. No other product defects were found in this pass. All six matrix failures were classified:
   two transient renderer crashes (pass in isolation), two deterministic Firefox D-08 tolerance
   (test-only, fixed), two Firefox axe-crash (environment/renderer).

## 13. Unverified / blockers

- **Web browsers**: `webkit` / `mobile-safari` / `edge` / `mobile-edge` could not run (OS deps /
  msedge absent) — 4 of the 8 configured projects are unverified here; CI is the place to run them.
  Real screen reader, OS-level forced colors and real device zoom were not exercised (Phase 1 note).
- **Backend**: hosted migration/deploy, hosted Worker/R2, live cron/Cloudflare edge behavior not
  run; only the isolated local stack + local R2. DB-02 requires a staged Worker-first deploy with
  `SUPABASE_SERVICE_ROLE_KEY`; not deployed by this pass.
- **Android**: runtime pass was partial and on the pre-F1/F2/F3 build (`efd33351`/`ef3f8564`);
  F1/F2/F3/F4/F5 fixes (`247cf420`) and the final `216edfe6` tree are **not** runtime-qualified.
  Adoption prompt outcomes, Import/Keep/Not now, A↔B, process death, reminders/permissions,
  AND-S1/AND-S2 UI and TalkBack all remain unrun on a device.
- **Windows**: no Windows host; all Windows runtime rows are unverified; Linux headless tests only.
- **Performance**: measurements are single runs on a shared host (Gradle/Playwright/emulator activity
  earlier; perf probes ran while a DB reset and CI checks were finishing), not a quiet benchmark;
  no bundle-size comparison or Android/Windows perf was done.
- **Stale-preview incident (process, caught)**: an old preview process caused one invalid matrix
  attempt; discarded and everything reported here is on verified builds. Keep preview ports
  verified by hash before runs.

## 14. Recommendations

1. **Web**: `216edfe6` is qualified on Chromium/mobile-chrome/Firefox/mobile-firefox with the
   caveats above. Before release: run the 4 unavailable browser projects in CI (WebKit/Safari/Edge),
   fix or explicitly waive the Firefox axe crash (e.g. isolate the rule or scan a fixture without
   the crashing node), and decide on the first-visit SW auto-reload gap (§5). Keep the D-08
   tolerance and the deleted-account tests (`useNotesSync.test.ts` + auth-flows) as regressions;
   the realtime-baseline NL003 path deserves a unit test (currently only the end-to-end flow pins
   it).
2. **Backend**: DB-02/DB-01/DB-03/DB-04 verified locally on a fresh 47-migration replay (47/614
   pgTAP with the `200ae2e0` test file, races + controls, abuse checks, Worker 210, lifecycle 16,
   account deletion 36). Deploy Worker **before** the trust migration with a confirmed
   `SUPABASE_SERVICE_ROLE_KEY`; rollback restores grants. Keep the committed race script in CI.
   Fix the account-deletion pgTAP fixture isolation (OBS-6).
3. **Android**: re-run `ANDROID_RUNTIME_CHECKLIST.md` on a QA-env debug APK built from `216edfe6`
   (post-F1/F2/F3) — at least: guest notes+pictures → sign-in prompt (Not now/Keep separate/Import),
   no-upload-before-choice, A↔B, process death during prompt/import, reminder future/permission/
   force-stop/no-duplicates, AND-S2 Retry→Discard, AND-S1. Build the QA APK before booting the
   emulator; allow ~25–30 min on an idle host (build took 6m53s here; boot ~2 min).
4. **Windows**: run `WINDOWS_CHECKLIST.md` on a real Windows 11 host (MSVC build, RTL/Arabic/IME,
   DPAPI, tray/reminders, Narrator/UIA, high contrast, installer) before claiming Windows verified.
5. **Performance**: run the perf probe (`scripts/perf-qa2.mjs`) on an idle host for release
   records; current numbers are within Phase 1 ranges/noise.

## Appendix — evidence index (`/tmp/notelikeus-phase2-qa/`)

Logs (`logs/`): `web-baseline-lint-typecheck-test.log`, `web-static-final.log`,
`web-static-final-216.log`, `web-e2e-final-build.log`, `web-e2e-fix-build.log`,
`matrix-{chromium,mobile-chrome,firefox,mobile-firefox}.log`,
`matrix-*-invalid-stale-preview.log` (discarded attempt), `recheck-*`, `affected-*`,
`surfaces-*`, `unavailable-*`, `sw-update-final.log`, `sw-builds-final.log`,
`multitab-final.log`, `multitab-fix.log`, `auth-flows-final.log`, `auth-flows-fix.log`,
`deleted-device-probe.log`, `backend-final-dbreset-pgtap.log`,
`backend-final-reset-pgtap-f7.log`, `pgtap-f7-200ae2e0.log`, `backend-final-races.log`,
`db02-abuse-final.log`, `worker-guards-final-backend.log`, `worker-lifecycle-final.log`,
`account-deletion-final.log`, `perf-baseline-final.log`, `perf-final.log`,
`android-apk-build.log`, `emulator.log`, `wrangler-dev-emulator.log`.

Evidence (`evidence/`): `sw-update-final/` (`sw-update-result.json`, screenshot),
`multitab-final/`, `multitab-fix/`, `auth-flows-final/` (15f7bf55, 23/24 + failure shots),
`auth-flows-fix/` (df6d8233, 23/23), `android/` (17 screenshots, `logcat-runtime.txt`,
`logcat-notelikeus.txt`), `web-final-hashes.txt`, `web-fix-hashes.txt`;
`test-results-final/<project>/` (traces, error contexts, screenshots of failures and surfaces);
`perf/` (probe JSONs); `scripts/` (all temp scripts: `perf-qa2.mjs`, `sw-update-test.mjs`,
`prepare-sw-builds.sh`, `qa2-static-server.mjs`, `qa2-auth-flows.mjs`, `qa2-multitab.mjs`,
`deleted-device-probe.mjs`, `db01-db02-final-race.sh`, `db02-abuse.sh`,
`db01-finalize-delete-race.sh` (baseline variant), `android_ui.py`, `browser-probe.mjs`,
`fill-report*.py`).

Companion files: `ANDROID_RUNTIME_CHECKLIST.md`, `ANDROID_RUNTIME_RESULT.md`,
`WINDOWS_CHECKLIST.md`, `env.txt`, `qa2-supabase.env` (local-only keys; do not publish),
`final-backend-sha.txt`.

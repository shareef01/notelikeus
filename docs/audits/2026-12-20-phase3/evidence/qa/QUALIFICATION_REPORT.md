# Independent QA qualification — Notelikeus Phase 3 (2026-12-20)

Owner: `qa-p3` (task-21). Independent, read-only on product code: no product file was edited and no
commit was made by QA. Scripts/logs live under `/tmp/notelikeus-phase3-qa/`; selected evidence is
copied under `docs/audits/2026-12-20-phase3/evidence/qa/` (perf also under `evidence/perf/`).
Nothing was pushed, deployed, migrated on a hosted system, or run against production data. The
owner DB `supabase_db_notelikeus` (54325), the Phase 2 stack and the physical phone `520c1f33`
were never touched. QA used its own disposable stack `notelikeus-p3qa` (API 56326, DB 56325,
Mailpit 56324, unique volumes, Worker 8788 with local R2) and its own disposable emulator
`aus_qa_api37` (`emulator-5554`).

## 0. Final verdict (one screen)

Candidate qualified: **`0ad1445e453a8171ca02e559c5db320ba8d6bca9`** (branch
`audit/2026-12-20-phase3`; worktree clean except docs). Android APK was built from committed
`ed5d4d96` and `git diff ed5d4d96 0ad1445e -- androidApp composeApp` is **empty**. Backend candidate
is `426f4e73`; `git diff 426f4e73 0ad1445e -- supabase workers/attachments/src` is **empty**.

- **Web PWA — QUALIFIED on the 4 runnable browser projects with stated residues.**
  Static: lint 0 errors/39 warnings, typecheck 0, unit **226 files / 1,767 tests pass**, audit-UI,
  production build/Pages verify, bundle-secrets and headers parity — see §3. Matrix on the verified
  `0ad1445e` e2e build: **930 passed / 122 skipped / 0 failed** across chromium, mobile-chrome,
  firefox, mobile-firefox (263 tests each; **no failures, no retries, no crashes**). Targeted runtime:
  F11 lanes **33/34** (lanes A 15/15, B 5/5, D 9/9; lane C 4/5 — one minor UX notice gap, QA3-03),
  QA3-01 account-switch hint **fixed**, F-1 deleted-account reload **23/23** auth flows, OBS-2
  Firefox axe **18 passed / 4 skipped / 0 failed** (labels manager passes in both Firefox projects),
  OBS-1 SW two-build **14/14** (first-visit auto-reload, one reload, no loop), multi-tab **5/5**,
  surfaces **48/48** on the 4 runnable projects, D-03 toolbar geometry objective (0 text blocks
  covered), perf **no regression signal** vs `bcc491e2` (§`PERFORMANCE_REPORT.md`). WebKit/mobile-Safari
  and Edge/mobile-edge remain unavailable on this host (exact errors §2); Firefox/Safari real-device
  and real screen-reader/OS forced-colors were not exercised.
- **Backend / DB — independently re-verified on a fresh `notelikeus-p3qa` stack; code-ready, deploy
  pending owner precondition.** Clean replay **47/47** migrations, full pgTAP **47 files / 614 tests
  PASS** on clean and dirty stacks; OBS-6 synthetic unrelated rows preserved byte-identical; F7
  legacy authenticated lanes `ok` (plan 49); DB-03 race **9/9** + controls caught (4 and 8 expected
  failures) + DB-01/02 race 5/5 + DB-02 abuse **9 ok / 0 fail** + note-write 5/5 + wipe-lock 2/2;
  Worker lifecycle **16/16**, account deletion E2E and reversal spot-check (see §6); guard tests
  19/19 + deploy-config tests pass. Compatibility/reversal rehearsal evidence from `backend-p3` was
  reviewed; the genuine 45-migration old-DB baseline and live Worker-first transition remain
  unverified by both backend-p3 and QA (honest gap). Nothing deployed.
- **Rust desktop — live lanes verified; Windows BLOCKED.** rust-p3's live logs reviewed: core
  `live_supabase` **6/6**, app live sync/images **3/3** after a lead-approved test-only fix (initial
  red 2/3 preserved), native window live **1/1**, all against p3bt; test-only fixes are committed as
  `377287fa`; evidence checksums verified. QA independently executed the previously unrun
  **native >7 MB web-recovery lane** on p3qa with the fixture produced by QA's candidate web run:
  **1 passed / 0 failed** (11.1 s). Windows runtime: **BLOCKED / NOT RUN** (no Windows/MSVC host);
  D-12 and ARCH-01 are assessments only.
- **Android — PARTIAL / NOT QUALIFIED for signed-in flows.** Pure committed APK: guest note/label/
  checklist/reminder/picture, reminder delivery + notification, no remote writes while guest, and
  F12 localized network-failure error verified on `emulator-5554`. Signed-in guest adoption (Import /
  Keep separate / Not now), A↔B, F1–F5/F8 runtime, AND-S1/S2 and reminder-ownership matrix are
  **NOT VERIFIED**: debug-build cleartext policy blocks local HTTP (QA3-02, dev/QA tooling gap,
  release uses HTTPS) and the QA-only overlay attempts were cut off by emulator memory-pressure death
  and the timebox. See `ANDROID_RUNTIME_RESULT.md`.
- **Not a full release sign-off** until: Android signed-in/consent/reminder runtime is re-run on a
  proper device/emulator build (or debug cleartext QA path), the 4 unavailable browser projects run
  in CI, WebKit/Edge limits are accepted, backend rollout preconditions are confirmed, and Windows is
  verified on a real Windows host if a Windows release is planned.

## 1. Candidate, artifacts and source identity

| Item | Value |
|---|---|
| Repository / branch | `/home/shareef01/Development/Projects/Active/Notelikeus`, `audit/2026-12-20-phase3` |
| Starting HEAD (Phase 2 docs final) | `bcc491e2` (Phase 2 code HEAD `216edfe6`) |
| **Candidate code HEAD** | **`0ad1445e453a8171ca02e559c5db320ba8d6bca9`** ("web: finish deleted-account cleanup, fix account-switch hint and labels accessibility"); tree `08e5eba2ec15dca9f7da9a89dfdd860d18eec475` |
| Commits in range | `84477c5c` web F11 (owner-scoped fail-closed retryable cleanup); `426f4e73` backend OBS-6 test isolation; `a40cb509` CI CodeQL/Worker types; `644aa0f2` web OBS-1 first-visit SW reload; `ed5d4d96` Android F8/F12; `377287fa` Rust test-only fixes; `0ad1445e` web F11 startup sweep + QA3-01 hint fix + OBS-2 labels aria |
| Web e2e build (final) | committed `0ad1445e` worktree (`/mnt/dev-data/archive/notelikeus-p3qa/web-worktree`), `vite build --mode e2e` with `VITE_SUPABASE_URL=http://127.0.0.1:56326`, `VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788`; bundle checks: 56326=3, 8788=2, 54326=0, 8787=0, production host=0; index sha256 `24fb8a2524400b15f9b3cef971c0f28d7809c2df0bc78bd4d4e20056b3c3e0c8`, sw `62f3ffb7e65002200b6cc36ac8e8e9be39fdc5d64f01e9ff103d02236344ac14`; served at `127.0.0.1:4173` (hash re-verified before runs); copy `/mnt/dev-data/archive/notelikeus-p3qa/web-dist-final-0ad1445e` |
| Web e2e build (perf baseline) | committed `bcc491e2` (`git archive`), same env; index `f890cae6c6b39c9234fb04693f2c55f7071b62eb8262258b95fdfcfcf7eb779b`, sw `380582d3967ec6c1ace79e9399fa75a09c046d104d4455fb5075345397a67b47`; copy `/mnt/dev-data/archive/notelikeus-p3qa/web-dist-baseline-bcc491e2` |
| SW two-build bundles | committed `0ad1445e` `git archive`, A/B differing only in `<meta name="qa2-build" content="a|b">`; sw.js A `949adc29…`, B `89b3bc65…`; served from `/mnt/dev-data/archive/notelikeus-p3qa/sw-builds` on 4186 |
| QA APK (pure committed) | built from clean worktree of `ed5d4d96` (tree `f585ecdb495832177eb851a0f48323e1d586a2e4`), `:androidApp:assembleDebug` offline 5m23s; `qa-candidate-ed5d4d96.apk` 38,618,680 B, sha256 `ffcdcfef51f3406f57f51f72bb47003e270dc45e1649549fee7a78b9da07856f`; BuildConfig `http://10.0.2.2:56326` / `:8788`, captcha empty, local anon key; versionName 2.10.1 (25) |
| QA overlay APKs (Android QA only) | `ed5d4d96` + uncommitted debug-manifest overlay (`android:usesCleartextTraffic="true"`; tracked tree unchanged; overlay in `qa/android/qa-only-debug-manifest.xml`): `82d0c001…` (10.0.2.2), `b65828d9…` (LAN 192.168.2.174) |
| Backend candidate | `426f4e73`; workdir refreshed from committed `0ad1445e` `supabase/` tree (47 migrations, 47 test files) + p3qa-only config adaptation; identity `supabase_db_notelikeus-p3qa`, project `notelikeus-p3qa` |
| Rust candidate | `377287fa` (test-only fixes on top of `ed5d4d96`); `desktop-rust/` committed diff vs `bcc491e2` = 0 files |
| Isolated backend | CLI project `notelikeus-p3qa`: API 56326, DB 56325, shadow 56320, studio 56328, mailpit 56324, analytics 56327, pooler 56329; volumes `supabase_db_notelikeus-p3qa`, `supabase_storage_notelikeus-p3qa`; Worker `wrangler dev --ip 0.0.0.0 --port 8788 --test-scheduled` (wrangler 4.173.1, local R2, `.dev.vars` pointing at 56326 with anon + service key) |
| Preview / harness ports | e2e preview 4173; static perf 4180 (final) / 4181 (baseline); surfaces 4174 (dev server); SW static 4186; Worker 8788 |
| Host | Linux 7.0.0-48-generic x86_64 (16 threads, 14 GiB RAM, swap 11 GiB); `/` ~3.7 GB free; `/tmp` tmpfs 7.5 GB; bulk artifacts under `/mnt/dev-data/archive/notelikeus-p3qa` (81 GB free) |

## 2. Environment and capabilities (verified 17:20–17:46 CET)

- Browser probe on the candidate host (`qa/web/browser-probe-baseline.json`): **chromium
  159.0.8154.6 OK**, **firefox 159.0 OK**; Playwright 1.65.2 (repo `^1.65.2`).
- **Unavailable, exact launch errors:**
  - `webkit`, `mobile-safari` (and surfaces' `webkit`/`mobile-safari`): `browserType.launch: Host
    system is missing dependencies to run browsers. Please install them with ... sudo npx
    playwright install-deps` — `sudo -n` unavailable; WebKit OS deps cannot be installed here.
  - `edge`, `mobile-edge` (and surfaces' `edge`/`mobile-edge`): `browserType.launch: Chromium
    distribution 'msedge' is not found at /opt/microsoft/msedge/msedge` — Edge not installed.
  - These four are reported **unavailable**, never renamed or counted as passes. The main matrix was
    therefore run explicitly on the four runnable projects.
- Emulator: `aus_qa_api37` (Android 17 / API 37 x86_64, read-only, no-snapshot, no-boot-anim,
  no-window, swiftshader, 2560 MB, 4 cores); KVM available; serial `emulator-5554`. A physical
  Xiaomi Mi 9T Pro (`520c1f33`) was attached to adb during the Android pass and was **not touched**
  (every command used `-s emulator-5554`).
- `sudo -n` unavailable (no OS-level installs); no Windows/MSVC host; Docker 29.1.3 (Linux);
  Node 24.22.3, pnpm 12.23.0, JDK 21.0.13.1, Rust 1.100.0, Supabase CLI 3.0.0, Gradle (repo
  wrapper, offline), adb 37.0.3, emulator 37.3.10.0.

## 3. Web static gate — candidate `0ad1445e`

Run in the clean committed `0ad1445e` worktree (`/tmp/notelikeus-phase3-qa/logs/static-final/`):

| Check | Result |
|---|---|
| `npm run lint` | exit 0 — **0 errors, 39 warnings** (pre-existing warning classes) |
| `npm run typecheck` | exit 0 |
| `npm test` (tooling + vitest) | exit 0 — **226 test files / 1,767 tests passed** |
| `npm run test:audit-ui` | exit 0 — **184 passed** (3.8 m, chromium; builds dist-e2e) |
| `npm run build` (placeholder Supabase env, CI shape) | exit 0 — production `dist/` built (precache 56 entries) |
| `npm run verify:pages` | exit 0 — `Cloudflare Pages artifacts verified in web/dist` |
| `node --test web/scripts/bundleSecrets.test.mjs` | exit 0 — secrets scan clean |
| `node cloudflare/scripts/verify-headers-parity.mjs` | exit 0 — `Cloudflare Pages security headers verified` |

### 3.1 Final static additions (recorded after the matrix)

The unit/typecheck/lint results above were green before the matrix; the audit-UI suite, production
build + Pages verification, bundle-secret test and header parity were run concurrently with the
backend spot-check and are recorded in `/tmp/notelikeus-phase3-qa/logs/static-final/` and copied to
`qa/web/static-final/` (see the addendum at the end of this file for the final exit statuses).

## 4. Web Playwright matrix — final `0ad1445e` build

Command: per project `VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788 npx playwright test
--project=<name> --output /mnt/dev-data/archive/notelikeus-p3qa/test-results-final-0ad1445e/<name>`
against the verified `0ad1445e` preview at `127.0.0.1:4173`, p3qa stack + Worker 8788, local
retries 0, four projects launched in parallel, one worker each. Run window 17:27–17:42 CET; host
memory stayed ≥ 2.1 GiB available; no other heavy suite ran concurrently.

| Project | Passed | Failed | Skipped | Total | Time | Exit |
|---|---:|---:|---:|---:|---:|---:|
| chromium | **260** | **0** | 3 | 263 | 12.1 m | 0 |
| mobile-chrome | **227** | **0** | 36 | 263 | 10.8 m | 0 |
| firefox | **226** | **0** | 37 | 263 | 13.1 m | 0 |
| mobile-firefox | **217** | **0** | 46 | 263 | 12.7 m | 0 |
| **Total** | **930** | **0** | **122** | **1,052** | | |

- **No failures, no flaky retries, no renderer crashes** (Phase 2 had 2 transient crashes and 2
  Firefox D-08 tolerance failures; neither recurred). All skips are project-inapplicable cases
  (desktop-only/mobile-only/forced-colors/touch-only, etc.), not silent passes.
- The Firefox `accessibility.spec.ts` labels-manager test (OBS-2) **passed in both Firefox projects**
  inside the matrix (previously a deterministic `Page crashed`); dedicated rerun below.
- `sync-status.spec.ts` "Large attachment recovery" passed in all four projects; the chromium
  fixture output (8,762,721-byte original.png, account-email.txt, 8,764,008-byte recovered.nlkbak)
  was extracted to `/mnt/dev-data/archive/notelikeus-p3qa/web-recovery/` and used for the Rust native
  live lane (§8).
- Unavailable projects (not run, exact errors in §2): `webkit`, `mobile-safari`, `edge`,
  `mobile-edge`.
- Evidence: `qa/web/matrix/matrix-0ad1445e-{chromium,mobile-chrome,firefox,mobile-firefox}.log`,
  summary log, and traces under `/mnt/dev-data/archive/notelikeus-p3qa/test-results-final-0ad1445e/`.

### 4.1 Surfaces (`ui-ux-surfaces.spec.ts`, `playwright.surfaces.config.ts`)

Run 17:43–17:44 CET against the committed source (`vite --mode e2e` on 4174):
**48/48 passed on the four runnable projects** (12 each: chromium, mobile-chrome, firefox,
mobile-firefox). The command exit was 1 because `playwright.surfaces.config.ts` also configures
`webkit`, `mobile-safari`, `edge`, `mobile-edge`, which failed to launch with the §2 errors; the
4 runnable projects are all green. Evidence: `qa/web/surfaces-0ad1445e.log`.

## 5. Targeted web runtime verification (final `0ad1445e`)

### 5.1 F11 deleted-account cleanup lanes (`scripts/qa3-f11-cleanup.mjs`)

Run against the `0ad1445e` preview + p3qa + Worker 8788; faults injected only through the e2e-build
product hook `window.__NOTELIKEUS_TEST_FAULTS__` on the live page before device-1 deletion (so the
app's real NL003 cleanup path consumes it), followed by real UI actions.

| Lane | Result | Notes |
|---|---|---|
| A — clear failure → blocking alert → Retry → sign-out → idempotent reload | **15/15 PASS** | fail-closed hide, exact alert text, signed-in retained while uncleaned, owner-only marker, IDB rows hidden-not-lost, Retry clears + signs out, marker null, reload no-op, no raw `account_deleted` error |
| B — pending-attachment clear failure → Retry | **5/5 PASS** | same alert; note rows cleared first; marker persists; Retry finishes and signs out |
| C — reload while cleanup is pending | **4/5** | **functional fix verified**: reload lands on auth gate, A's rows removed (`notes=0,pending=0`), marker cleared, no A note resurrection, no raw error; **FAIL: success notice not shown** — see QA3-03 |
| D — A → B switch while A's delayed cleanup is in flight (two tabs) | **9/9 PASS** | B stays signed in with B note at +6.5 s after A cleanup finishes; no A notice; tab 1 adopts B and never shows A's note; A rows/marker removed under A only; B rows intact; **B session survives reload** (QA3-01 fixed) |
| **Total** | **33/34** | 1 minor UX notice gap (QA3-03), no functional cleanup failure |

Initial failures preserved: the first harness version armed the fault only at reload, but the open
tab's realtime already auto-detected NL003 and cleaned up before the reload, so lanes A/B timed out
waiting for the alert (v1 log `logs/f11-cleanup-84477c5c.log`; on `84477c5c` lanes C/D also failed as
expected before the fixes: `logs/f11-cleanup-84477c5c-v2.log`). v2 arms the fault before deletion
and the final run on `0ad1445e` is `logs/f11-cleanup-0ad1445e.log`; both logs are kept.

### 5.2 QA3-01 — account-switch session hint (fixed in `0ad1445e`)

- Pre-fix (`84477c5c`): after A sign-out/deletion and B sign-up in the same browser, a reload showed
  the auth gate with a valid stored B session and `notelikeus-had-session` missing; plain A→B
  (create A → sign out → create B → reload) reproduced it on the **Phase 2 baseline `bcc491e2`** too
  (code unchanged). Root cause: `clearLocalUserDataForAccountSwitch` cleared the session hint after
  B's auth handler had set it.
- Post-fix (`0ad1445e`): plain A→B probe → after reload `auth=false`, `hint=1`, stored token sub = B
  (`qa/web/probe-ab-reload-0ad1445e.log`); lane D reload check passes. **Verified fixed.**

### 5.3 Signed-in auth/account flows (`qa2-auth-flows.mjs`, adapted)

On the `0ad1445e` build + p3qa + Worker 8788: **23/23 checks PASS** — two synthetic accounts / two
devices; cross-device live delivery; B starts empty and cannot see A's notes; signed-in picture
uploaded through Worker (real byte count/MIME row), downloaded byte-identical on device 2;
complete backup/restore into a fresh guest with identical image bytes; account deletion through
the UI clears auth user + notes/tombstones/attachments/sync_meta/account_sync_state; bystander B
untouched; **F-1 deleted-device reload**: stale device signs out, A notes cleared, no raw
`account_deleted` error. Evidence: `qa/web/auth-flows/` and `auth-flows-0ad1445e.log`.

### 5.4 OBS-2 — Firefox accessibility labels manager (fixed in `0ad1445e`)

`npx playwright test e2e/accessibility.spec.ts --project=firefox --project=mobile-firefox`:
**18 passed / 4 skipped / 0 failed** (11 tests per project, 2 project-inapplicable skips each;
52.5 s), including `the labels manager has no WCAG violations` in **both** Firefox projects
(previously deterministic `frame.evaluate: Page crashed`). Root cause per web-p3: generated React
`useId` strings in element ids crashed axe/Firefox; the fix uses explicit row `aria-label`s
(name + count) and a deterministic error id. Product fix, no waiver. Evidence:
`qa/web/axe-ff-0ad1445e.log`.

### 5.5 OBS-1 — service-worker update across two real builds

Two `vite build --mode e2e` bundles of `0ad1445e` differing only in a `<meta name="qa2-build">`
marker (sw A `949adc29…`, B `89b3bc65…`), served from a symlink flip on 4186
(`scripts/sw-update-test.mjs`, with QA-added OBS-1 first-visit checks): **14/14 checks PASS**.
- Returning-visit tab with an unsaved editor: new worker waits for the pending autosave, activates,
  page reloads onto build B; unsaved marker + prior text survive; durable after another reload.
- **First-visit tab (uncontrolled at `registerSW`): the page reloads itself onto build B when the
  update activates (1,139 ms), exactly one automatic reload (no reload loop), settles controlled on
  B; manual reload still serves B** — previously it stayed on build A until a manual reload.
Evidence: `qa/web/sw-update/` (result JSON + screenshot), `sw-update-0ad1445e.log`.

### 5.6 Multi-tab concurrent edits (`qa2-multitab.mjs`)

**5/5 checks PASS** on `0ad1445e`: lost-broadcast → original keeps ALPHA, stale tab's BETA kept as a
`(conflicted copy)`; delivered-broadcast → stale tab does not silently adopt, both edits survive.
Evidence: `qa/web/multitab-0ad1445e.log`.

### 5.7 D-03 geometry and performance

- D-03 toolbar geometry at 1280×800 measured in the perf probe: toolbar band top 68 / bottom 118,
  scrollport top 127, `hasToolbarBand=true`, `toolbarInsideScrollport=false`, **0 visible text
  blocks under the toolbar** — identical on baseline `bcc491e2` and final `0ad1445e` (structure
  preserved by the Phase 3 web changes).
- Performance: baseline `bcc491e2` vs final `0ad1445e`, back-to-back on the same host, guest mode,
  full method/fixtures/results in **`PERFORMANCE_REPORT.md`** (and `evidence/perf/`). No regression
  signal: cold start 0/10/100/1,000/10,000 = 54/84/87/152/709 ms baseline vs 44/81/99/141/636 ms
  final; open short 329 vs 324 ms; typing handler 8.7 vs 8.1 ms p50; scroll 10k p95 33.3 ms both
  (0 frames >50 ms); search within noise; toolbar geometry unchanged. Single run each; host load
  average ~6.0 from desktop apps — small deltas are noise.

## 6. Backend — independent verification on `notelikeus-p3qa`

Candidate: committed `0ad1445e` supabase tree (backend commit `426f4e73`; `diff 426f4e73..0ad1445e --
supabase workers/attachments/src` = 0 lines). Fresh workdir + p3qa config, clean DB; Worker 8788
(trusted finalize, service key). Script: `scripts/run-backend-spotcheck.sh`.

| Check | Result | Evidence |
|---|---|---|
| Clean migration replay | **47/47** migrations, exit 0; `queue_rows=0`; 8 public tables | `logs/backend-spotcheck/clean-reset.log` |
| Full pgTAP (clean) | **47 files / 614 tests PASS** (10 s earlier + 3 s in spot-check); includes `notelikeus_account_deletion.test.sql` `ok` and `notelikeus_attachment_worker_finalize.test.sql` `ok` (F7 plan 49) | `pgtap-clean.log` |
| **OBS-6 dirty stack** (3 synthetic unrelated `account_deletion_requests` rows: 2 unattempted, 1 attempted) | full pgTAP **47 files / 614 tests PASS**; unrelated-row fingerprint `3|3c4e3f7d…` **byte-identical before/after** | `pgtap-dirty.log`, `qa/backend/obs6-spotcheck-{before,after}.txt` |
| OBS-6 red/green (earlier, at `426f4e73` test files on `bcc491e2` base) | old tests on dirty stack: **FAIL tests 26–28** (47/614 FAIL); fixed tests dirty: **PASS 47/614**, 3 rows preserved; clean reset + fixed: PASS | `logs/obs6-dirty-RED-old-tests.log`, `obs6-dirty-GREEN-fixed-tests.log`, `obs6-clean-GREEN-fixed-tests.log` |
| DB-03 race + controls (`scripts/ops/attachment-finalize-delete-race.test.sh`) | race **9/9 ok, 0 fail**; `note-lock` control **caught** (4 expected failures); `finalize-locks` control **caught** (8 expected failures) | `race-attachment-finalize-delete-race.log`, `race-control-*.log` |
| DB-01/DB-02 two-session race + control (`scripts/db01-db02-final-race.sh`) | **5 ok / 0 fail**; control exit 0 | `race-db01-db02*.log` |
| note-write race / wipe-lock race | **5/5** and **2/2** | `race-note-write-race.log`, `race-wipe-lock-race.log` |
| DB-02 abuse + real Worker metadata | **9 ok / 0 fail**: direct authenticated 7/6-arg finalize denied; worker RPC as user/anon denied; real Worker PUT records exact byte count + MIME | `db02-abuse.log` |
| Worker unit/typecheck/lint | covered by implementers' logs (`evidence/backend/logs/worker-*.log`, 210 tests/typecheck/lint 0) and QA's guard runs; not re-run by QA in the final window (QA ran lifecycle/abuse/races against the real Worker) | backend-p3 evidence reviewed |
| Worker lifecycle E2E (Miniflare R2, trusted finalize) | **16 checks passed** (two accounts same IDs, retry, races, commit, cross-account isolation, delete/terminal/re-upload, cleanup) | `lifecycle-e2e.log` |
| Account-deletion E2E (real `wrangler dev --test-scheduled`, local R2) | **36 checks ok / 0 fail**, exit 0 — DELETE `/v1/account`, old-token NL003/refusal, interrupted sweep, late/stray R2 bytes, bystander isolation intact | `account-deletion-e2e.log` |
| **Reversal SQL spot-check** (temporary; on p3qa only; applied via stdin, not a migration) | **PASS**: trusted RPC/core absent (0/0); legacy 6/7-arg ACLs restore `authenticated` EXECUTE and drop `service_role` (`auth=t, svc=f, anon=f`); direct authenticated 7-arg and 6-arg calls again stored caller-supplied **`size_bytes=1`** (trust hole re-opened, as documented); new Worker on reversed DB fell back once (`Trusted attachment finalization RPC unavailable…`, warning count 1) and a real PUT stored Worker-measured **24|image/png**; final clean reset restored migrated state (`migrations=47, queue=0, trusted_rpc=1, legacy7_auth=false`) | `qa/backend/reversal-spotcheck-{verify,reopened-trust,summary}.txt`, `reversal-apply.log` |
| Guards | `require-migrations-applied.test.sh` **19/19 ok**; `attachments-worker-deploy.test.mjs` exit 0 | `qa/backend/guard-*.log` |

**Review of backend-p3's rehearsal (`BACKEND_ROLLOUT_REHEARSAL.md`, `evidence/backend/`):** the
rehearsal is detailed and internally consistent with QA's independent results on the lanes both ran
(OBS-6 red/green, dirty/clean pgTAP, DB-03 race 9/9 + controls, DB-01/02 race, DB-02 abuse 9 ok,
lifecycle 16/16, guard 19/19). Its stated limitations are honest and remain: the genuine
**45-migration old-DB baseline** and the real Worker-first (`old DB → new Worker fallback → apply
migrations`) transition were **NOT RUN** (old-DB reset failed on a container init race); old/new
Worker × old/migrated DB compatibility was demonstrated via a **reversed DB** (temporary reversal SQL
on migrated schema) and the old Worker + migrated DB refusal (403, 0 rows, orphan R2 bytes). QA did
not reproduce the 45-migration old-DB baseline either (it would need a second disposable stack;
`notelikeus-p3bt` was torn down by backend-p3). The compatibility matrix is therefore **partially
verified**, and the Worker-first production sequence remains an owner-run, rehearsed-in-part
procedure with stop conditions in the doc. Nothing was deployed or migrated on any hosted system.

## 7. Android runtime — PARTIAL / signed-in NOT QUALIFIED

Full write-up: **`ANDROID_RUNTIME_RESULT.md`** (evidence `qa/android/`, 40+ files).

Observed on the real disposable emulator (`emulator-5554`, pure committed `ed5d4d96` APK, sha256
`ffcdcfef…`):
- Fresh install → auth gate; Continue offline → empty guest list; guest note (title/body) saved;
  label `work`; checklist item; reminder 5:05 PM (notification permission prompted and allowed);
  second guest note with picture via `Add image` → system photo picker → `Attachment image` and
  `Has image` card; autosave status shown throughout.
- **No remote writes while guest**: QA DB `auth.users=0, notes=0, note_attachments=0,
  account_deletion_requests=0`; Worker 0 PUT/GET; 0 R2 blobs.
- **Reminder delivery**: single windowed `RTC_WAKEUP` `ReminderReceiver` alarm → notification
  `Reminder • now` / `You have a note reminder` on `note_reminders` with contentIntent; tapping
  opened/kept the guest note; no duplicate alarm/notification observed.
- **F12 localized error on device**: Test login with the pure build fails at Android's cleartext
  policy; logcat `Password sign-in failed (IOException); showing localized message` /
  `Cleartext HTTP traffic to 10.0.2.2 not permitted`; UI `Couldn't sign in. Check your connection
  and try again.` — no raw exception/path/URL.

**Blocked / not verified:** the guest-adoption prompt (`Import guest notes` / `Keep separate` /
`Not now`), no-upload-before-choice with prompt open, A↔B switch, F1/F2/F3/F4/F5 restore/stale-worker/
fence runtime lanes, F8 owner-bound reminder upgrade/stale-alarm ownership, remaining F12 messages,
AND-S1 failure path, AND-S2 Retry/Discard on device, reminder force-stop/reboot/deleted/archived/
postponed matrix, TalkBack. Reasons: **QA3-02** debug manifest blocks cleartext to local HTTP
(QA/dev-tooling gap; release HTTPS unaffected; Phase 2 never signed in on device); emulator was
killed once under host memory pressure (`earlyoom`; qemu ~4.5 GiB, available ~0.9 GiB — environment,
not product); the QA-only cleartext-overlay retry was cut off by the timebox after one inconclusive
`Signing in…` state (no request reached Kong while the emulator degraded) and one UI-automation exit.
JVM/Robolectric tests from implementers are **not** treated as device evidence.

## 8. Rust desktop and Windows

- Reviewed `WINDOWS_RUST_QUALIFICATION.md` + `evidence/rust/` (48 files, 2.8 MB); `sha256sum -c
  SHA256SUMS` **all OK**; no keys/JWTs/binaries beyond headless PNGs.
- rust-p3's live lanes were **executed**, not compile-only: `notelikeus-core --test live_supabase`
  **6/6 passed** (3.59 s; OTP, isolation, positional trusted-finalize image, bad-token/refresh,
  two-device convergence, cross-client writes); `nlk-native --test live
  signing_in_syncing_and_reviewing_a_conflict_through_the_window` **1/1 passed** (2.49 s; 1 filtered
  out); `notelikeus-app --lib signed_in` initially **2 passed / 1 failed** — a stale post-guest-
  adoption expectation (`waiting == 2`, service.rs:2239), fixed **test-only** (assert waiting 0 +
  offer; explicit `import_guest_notes()`; 3/3 green). The two test-only fixes are committed as
  `377287fa` (`+25/-7`, matching `evidence/rust/patches/test-only-fixes.diff`). Initial red log
  preserved (`live/app-live-sync-and-images.log`).
- **Independent QA run of the previously unrun lane:** after the candidate web matrix produced the
  >7 MB recovery fixture, QA ran `nlk-native --test live
  a_large_web_image_syncs_and_restores_on_windows` on `0ad1445e` against **p3qa** (fixture:
  original.png 8,762,721 B, recovered.nlkbak 8,764,008 B, synthetic account email; Mailpit 56324,
  Worker 8788; 1 email consumed): **1 passed / 0 failed** (11.13 s). Evidence:
  `qa/rust/rust-native-recovery-p3qa.log`.
- Offline gates (rust-p3): `cargo fmt --check` clean, workspace `clippy -D warnings` clean (on the
  tree before the test-only edits), full workspace `--no-fail-fast` **206 passed / 0 failed / 6
  ignored** after the test-only fixes (first run hit a pre-existing `ui.rs` temp-dir cleanup flake,
  isolated rerun passed; also fixed test-only). Initial failures preserved in `evidence/rust/logs/`.
- Residual: `notelikeus-app` live tests are not wired into CI and do not honour `NLK_REQUIRE_LIVE`
  (rust-p3 F-R3); no live retry/lost-reply fault lane; no live account-deletion lane in Rust.
- **Windows: BLOCKED / NOT RUN** — Linux host only, no MSVC/Windows; headless Slint tests are not
  Windows evidence. D-12 FAB/card-timestamp overlap reproduced in the headless renderer at 640×480
  with source-only options proposed (no product edit); ARCH-01 plan validated only (no target/check
  removed); `WINDOWS_CHECKLIST.md` reviewed and recommended additions noted.

## 9. Findings, observations and initial-failure preservation

| ID | Severity | Status | Summary |
|---|---|---|---|
| **QA3-01** | P2 (pre-existing) | **FIXED & VERIFIED** in `0ad1445e` | A→B account switch left `notelikeus-had-session` cleared after `clearLocalUserDataForAccountSwitch`, so reload showed the auth gate despite a valid stored session; reproduced on Phase 2 baseline `bcc491e2` with plain create A → sign out → create B → reload. Fixed by re-setting the hint; verified plain A→B probe + F11 lane D. |
| **QA3-02** | P3 (dev/QA tooling; not release-path) | **OPEN — recommendation** | Debug APK built from committed tree blocks cleartext HTTP to local QA stack (`10.0.2.2`/LAN/127.0.0.1); no debug `usesCleartextTraffic`/networkSecurityConfig override. Release uses HTTPS. Suggested: debug-only network security config allowing loopback/`10.0.2.2` (or a checked-in debug manifest overlay) so local-stack Android QA can sign in without ad-hoc overlays. Phase 2 never signed in on device. |
| **QA3-03** | P3 (minor UX) | **OPEN** | F11 lane C: on reload-resume of a pending deleted-account cleanup, cleanup completes correctly (marker cleared, local rows removed, signed out, no raw error) but the success notice (`This account was deleted. Its notes were removed from this browser.`) is **not visible**: `retryPendingDeletedAccountCleanups` writes it to `toastStore` on the sign-in gate, but `ToastHost` is mounted only in `MainScreen`, and `App` renders `AuthScreen` (no host) when signed out. The unit test asserts the store value with a null-render component, so it passes. Recommend mounting `ToastHost` on the auth gate or showing the notice in the gate. Functional cleanup is green. |
| **QA3-04** | P3 / env-blocked | **NOT VERIFIED** | Android signed-in runtime (adoption/Import/Keep/Not now, A↔B, F1–F5/F8, AND-S1/S2, reminder ownership) not run to completion: QA3-02 cleartext block, emulator killed under host memory pressure, timebox. One overlay attempt showed `Signing in…` with no request reaching Kong while the emulator degraded — inconclusive, needs retest on a healthy device; not claimed as a product defect. |
| Rust F-R1 | P3 test-only | **FIXED** (`377287fa`) | Stale app live test expectation after guest adoption; red 2/3 → green 3/3; not a product defect. |
| Rust F-R2 | P3 test-only | **FIXED** (`377287fa`) | `ui.rs` temp-dir cleanup race; isolated rerun + full workspace green. |
| Rust F-R3 | P3 CI gap | **OPEN recommendation** | `notelikeus-app` live tests not invoked by CI and ignore `NLK_REQUIRE_LIVE`; recommend adding to `native-live` job and failing when required vars are missing. |
| OBS-1 | P3 | **FIXED & VERIFIED** (`644aa0f2`, `0ad1445e`) | First-visit tab now auto-reloads onto the waiting worker (1,139 ms), exactly one reload, no loop; 14/14 SW checks. |
| OBS-2 | P2 a11y | **FIXED & VERIFIED** (`0ad1445e`) | Labels manager axe/Firefox crash fixed via explicit aria-labels; 18 passed/4 skipped/0 failed on Firefox + mobile-Firefox. |
| OBS-6 | Test hygiene | **FIXED & VERIFIED** (`426f4e73`) | Account-deletion queue assertions scoped to fixture owners; dirty red 26–28 → green 47/614; unrelated rows byte-identical. |
| F-1 | P2 | **Re-verified** (`0ad1445e`) | Deleted-account reload signs out + clears local copy, no raw error (auth flows 23/23). |
| D-03 | P2 | **Re-verified** | Toolbar band above scrollport; 0 covered text blocks at 1280×800 on final. |
| Backend rehearsal gaps | — | **Documented limits** | 45-migration old-DB baseline and real Worker-first transition not run; compatibility shown via reversed DB + old-Worker-vs-migrated DB refusal. Not a product failure; owner-run rollout requires the documented preconditions. |

Initial failures preserved: F11 v1 harness logs (fault-timing; not a product failure), F11 on
`84477c5c` (lane C/D red before fixes), QA3-01 baseline probe, Rust app live red 2/3, Rust workspace
first-run `ui.rs` failure, Android pure-build cleartext failure + first qemu death, and the
unavailable-browser and surfaces-exit-1 errors are all retained under `/tmp/notelikeus-phase3-qa`
and copied evidence.

## 10. Limits and untested areas

- **Browsers:** WebKit/mobile-Safari and Edge/mobile-edge unavailable (no sudo / no Edge); real
  Safari/iOS, Edge, real screen reader, OS-level forced colors, real device zoom not exercised.
- **Performance:** single back-to-back pair on a desktop-shared host (load ~6.0), guest mode only;
  indicative, not a benchmark. No signed-in sync throughput, Android or Windows perf.
- **Backend:** local isolated stack only; nothing hosted/deployed; old-DB 45 baseline and real
  Worker-first transition not run; reversal SQL was temporary on p3qa and the DB was reset afterwards.
- **Android:** signed-in/consent/reminder-ownership/failure matrices not verified; no TalkBack, no
  share intent, no widget/boot receiver; single API 37 x86_64 AVD; no physical device used.
- **Rust/Windows:** no Windows host (DPAPI, SChannel, tray, IME, Narrator/UIA, high contrast, DPI,
  installer, Authenticode all unverified); live lanes are against local stack only.
- **CI/supply chain:** owned by `ci-p3`; QA only ran backend guard/deploy tests and did not execute
  workflows, tags, attestations or hosted settings.

## 11. Cleanup and port state

- Emulator `emulator-5554` killed (`adb emu kill`); qemu gone. Physical phone `520c1f33` untouched.
- Preview 4173, surfaces dev server 4174, SW static 4186, perf static 4180/4181 stopped; Gradle
  daemons stopped; Rust cargo finished.
- `notelikeus-p3qa` stack and Worker 8788: state at report time — see addendum; final teardown
  recorded in `CLEANUP.md`. Volumes kept only until the report/spot-check evidence was complete.
- Owner DB `supabase_db_notelikeus` (54325), Phase 2 stack, production and hosted services untouched
  throughout; `.audit/` untouched; no commits/pushes by QA.

## 12. Evidence index (`docs/audits/2026-12-20-phase3/evidence/`)

- `qa/QUALIFICATION_REPORT.md` (this file), `qa/PERFORMANCE_REPORT.md`,
  `qa/ANDROID_RUNTIME_RESULT.md`, `qa/CLEANUP.md`, `qa/qa-only-debug-manifest.xml` (in `qa/android/`)
- `qa/web/`: `candidate-identity.txt`, `final-candidate-identity.txt`, e2e hashes/targets,
  `browser-probe-baseline.json`, `matrix/*.log`, `surfaces-0ad1445e.log`, `f11-cleanup/` +
  `f11-cleanup-0ad1445e.log`, `auth-flows/` + log, `probe-ab-reload-0ad1445e.log`,
  `probe-f11-d*.log`, `axe-ff-0ad1445e.log`, `sw-update/` + log, `multitab/` + log, `static-final/`
- `qa/android/`: pure/overlay APK hashes + BuildConfigs, debug overlay, 40+ screenshots,
  `android-session-notes.md`, emulator logs
- `qa/backend/`: guard logs, `obs6-spotcheck-*.txt`, reversal spot-check ACL/fallback outputs
  (plus `logs/backend-spotcheck/` copies)
- `qa/rust/`: native recovery lane log, evidence checksum verification
- `qa/perf/` and `evidence/perf/`: perf JSONs + run log + probe/script
- `/tmp/notelikeus-phase3-qa/`: full logs, scripts, test-results, build artifacts (disposable)

## Addendum — final static/backend completions (17:50–17:52 CET)

- **Static additions all green** (`qa/web/static-final/`, wrapper `logs/web-static-wrapper.log`):
  `test:audit-ui` exit 0 (184 passed, 3.8 m), production `npm run build` exit 0 (placeholder Supabase
  env, `dist/`), `verify:pages` exit 0 (`Cloudflare Pages artifacts verified in web/dist`),
  `bundleSecrets.test.mjs` exit 0, `verify-headers-parity.mjs` exit 0 (`Cloudflare Pages security
  headers verified`). The audit-UI build overwrote the worktree's `dist-e2e`; the matrix/perf final
  build is preserved at `/mnt/dev-data/archive/notelikeus-p3qa/web-dist-final-0ad1445e` (hash
  `24fb8a25…`).
- **Backend additions** (`logs/backend-spotcheck/`): account-deletion E2E **36 ok / 0 fail** (exit 0);
  reversal spot-check **PASS** as detailed in §6; initial failed attempt (wrong path + `spawn
  wrangler ENOENT`) preserved in `account-deletion-e2e.log` history / `SUMMARY.txt` and was a QA
  script-path issue, not a product failure. Final p3qa DB restored to migrated state
  (`migrations=47, queue=0, trusted_rpc=1, legacy7_auth=false`) before teardown; teardown in
  `CLEANUP.md`.
- **Cleanup**: see `CLEANUP.md` (emulator, preview/static servers, Worker, p3qa stack, ports).

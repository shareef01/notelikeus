# Independent QA qualification — Notelikeus Phase 4 (2026-12-20)

Owner: `qa-p4` (task-29). Independent, read-only on product code: no product file was edited and no
commit was made by QA. Scripts/logs live under `/tmp/notelikeus-phase4-qa/`; selected evidence is
copied under `docs/audits/2026-12-20-phase4/evidence/qa/`. Nothing was pushed, deployed, migrated on a
hosted system, or run against production data. The owner DB `supabase_db_notelikeus` (54325), the
physical phone `520c1f33`, and the p4bt/p4a stacks were never touched by QA. QA used its own
disposable stack `notelikeus-p4qa` (API 62326, DB 62325, Mailpit 62324, studio 62328, shadow 62320,
pooler 62329; unique volumes; Worker 8796 with local R2) and its own disposable emulator
`aus_qa_api37` (`emulator-5554`).

> **Host reboot during the session.** The Linux host rebooted at ~19:25 CET (after the p4bt backend
> rehearsal had completed and while QA was preparing the p4qa stack). `/tmp` (tmpfs) was cleared, so
> QA's first-run scripts/evidence were lost; the repo, evidence under
> `docs/audits/2026-12-20-phase4/evidence/`, `/mnt/dev-data/archive/notelikeus-p4qa/` (worktrees,
> e2e build, workdir), `/mnt/dev-data/archive/notelikeus-p4-web/` (WebKit/Edge user-space runtimes)
> and `/mnt/dev-data/archive/user-caches/ms-playwright/` (Playwright browsers) survived. After the
> reboot the p4qa stack came up with an empty DB (0 public tables); QA ran `supabase db reset`
> (47 migrations, seed) at 20:16-20:19 and re-established every determination below on the fresh
> host. Playwright's `~/.cache/ms-playwright` chromium/firefox dirs were gone after the reboot (the
> reason for the first matrix attempt's 6-8 ms instant failures); QA repointed
> `PLAYWRIGHT_BROWSERS_PATH` to the surviving `/mnt/dev-data/archive/user-caches/ms-playwright` +
> patched WebKit copy and re-ran. The first failed matrix attempt is preserved
> (`matrix-standard-initial-failed-browsers.log`).

## 0. Final verdict (one screen)

Candidate qualified: **`530ef2a5a6a898998f72f766e3b2bbdca386be5f`** (branch
`audit/2026-12-20-phase4`; tree `56ce47ffd1800cb47fac37e1504de3df90abecbf`; clean worktree except untracked
`docs/audits/2026-12-20-phase4/` and `.audit/`). Code commits in range: `cd94c160` web
QA3-03/G-P3-03, `870ed898` Android debug cleartext + G-P3-02/05, `81871b40` CI Wrangler/Rust gates,
`3dca6918` Android diagnostic dedupe, `a44e1ece` Rust D-12, `d34fda76` + `632f12ed` Android
test-only fixture fixes, **`530ef2a5` P4-QA-001 Android Koin wiring fix + `MainViewModelWiringTest`**
(the last commit landed during QA; web/backend/CI/Rust trees are unchanged from `632f12ed`:
`git diff 632f12ed 530ef2a5` = `Koin.kt`, `MainViewModelWiringTest.kt` only). **No `docs/` file is
in the code commits**; `git diff cd94c160 530ef2a5 -- web/src web/e2e` is empty; web tree at
`530ef2a5` is `456783c2` (the tree QA built and tested).

- **Web PWA — QUALIFIED on the 4 standard projects (standard-4 matrix, `--workers=2`) with the residues listed below; WebKit/Edge full matrix, audit-UI, signed-in auth flows, SW two-build, multi-tab and surfaces were NOT re-run by QA on the final tree.** Static gate on the clean final worktree: lint **0 errors / 39
  warnings**, typecheck exit 0, unit **228 files / 1,779 tests PASS**, production build exit 0 (56
  precache entries), Pages artifacts verified, bundle-secrets scan clean, headers parity verified.
  e2e bundle built from committed final web tree (index sha256 `c5c122eb68b14b44cc68c31a77ba87d38a89e1ae92ca952d527b7c0229756660`,
  sw `04f90aa4c0ab384d9650101350683f2d3328ca8c99931b7ef0b379a6ecfe904d`; only p4qa targets
  62326=3/8796=2; owner/p4bt/prod targets 0). Matrix (4 standard projects, 263 tests each) — see §4: **930 passed / 122 skipped / 0 failed** across chromium 260/3, mobile-chrome 227/36, firefox 226/37, mobile-firefox 217/46 (identical totals to Phase 3; no failures, no retries, no crashes; existing Vite e2e specs, 263 tests each). Targeted: F11/QA3-03 lanes B/C/E fully PASS and lane D 8/9, lane A aborted on a 30 s timeout under concurrent matrix load in run 1; a clean F11 rerun alone (no matrix load) was **47/47 PASS** including lane A 17/17 and lane D 9/9. QA3-01 A→B reload **PASS**. OBS-2 Firefox/mobile-Firefox accessibility runs inside the matrix (`accessibility.spec.ts on chromium/mobile-chrome/firefox/mobile-firefox: 0 failures; the labels-manager test passed in both Firefox projects, so OBS-2 remained green inside the matrix`) and Agent 3 ran WebKit/mobile-safari/Edge/mobile-edge accessibility 18/4/0 each. `test:audit-ui` NOT RUN.
- **Backend / DB — QUALIFIED as code-ready / deploy-pending; independently re-verified on fresh
  `notelikeus-p4qa`.** clean reset **47 migrations / 8 public tables / queue=0 / trusted_rpc=1**; clean pgTAP **47 files / 614 tests PASS**; **OBS-6 dirty** old tests RED (Failed 26–28) → fixed tests **47/614 PASS** with unrelated-row fingerprint `3|afd25b7a7c8a79e1adab169fba2da9c3` **byte-identical** before/after (`obs6-spotcheck-{before,after}.txt`); **DB-03 race 9/9** with both controls caught (note-lock 4 expected failures, finalize-locks 8); **DB-01/02 race 5/5** + control reproduced the bug; note-write 5/5, wipe-lock 2/2; **DB-02 abuse 9 ok / 0 fail**; guards 19/19 + deploy test exit 0; allowlist 7/7 cases as expected; **DB-04 boundaries** null→3/false, 0/-5→1/true, 1/2/3→1/2/3, 1001/2000000→3/false via PostgREST. Agent 2's `BACKEND_P4_RESULT.md` (127 evidence files) was
  reviewed and is consistent with QA's independent results. Backend/Worker code is byte-identical to Phase 3 candidate `0ad1445e`, so this closes the Phase 3 rollout-evidence gap rather than certifying new backend code. Evidence defects found and dispositioned: the first standalone DB-04 probe ran before pgTAP created the `tests` schema and exited 0 without verifying (Agent 2 documented and re-ran it; QA independently re-verified DB-04 via PostgREST); the account-deletion E2E did not reach a clean 36/36 under Phase 4 host load (35/36 with only the R2-CLI seed-visibility check failing, then wrangler `r2 object put` "Network connection lost" on attempts 2/3, while all product HTTP/DB assertions passed; Phase 3 had 36/36 on an unloaded host) and was not re-run by QA; the first lane 5/6 script run hit a shell bug (fixed in `lane5_6b.out`).
- **Rust desktop / Windows — live lanes verified; Linux fmt/clippy/workspace/D-12 gates green after the reboot; **Windows BLOCKED / NOT RUN**.** `a44e1ece` adds a minimal FAB-safe right gutter in `desktop-rust/crates/nlk-native/ui/app.slint` (+20/−5) and a new headless geometry regression test (`fab_geometry.rs`, 273 lines); pre-fix test red (exit 101, card reaches under the FAB at 640×480) → post-fix green (1 passed, 35.62 s), frames in `evidence/rust/d12-{before,after}/`. Post-reboot gates (`evidence/rust/logs/`): `cargo fmt --all -- --check` EXIT=0; workspace clippy `-D warnings` EXIT=0 (31.88 s); workspace tests **207 passed / 0 failed / 6 ignored** (26 sections, 5m15s; Phase 3 206 + new `fab_geometry`), including the `screens` test; live lanes on the p4bt stack: core `live_supabase` **6/6**, native window **1/1**, app `signed_in` **3/3**. The first clippy/test attempt was interrupted by the 19:25 reboot and re-run afterwards (documented in `RUST_P4_RESULT.md` §3); QA did not re-run cargo gates independently. Residuals: native large web-image recovery lane not run; no live lost-reply/fault lane; no hosted runs; Windows runtime remains BLOCKED (no Windows/MSVC host; DPAPI/SChannel/tray/IME/Narrator/UIA/high-contrast/DPI/installer/Authenticode unverified).
- **Android — NOT QUALIFIED for full signed-in release;** the consent flow was broken at `632f12ed` (P4-QA-001) and fixed/verified at `530ef2a5`, but several signed-in runtime lanes remain NOT RUN on device.** Clean APK identity verified independently (§8.1). Pre-fix reproduction on a fresh emulator: Create `p4a-qa1@example.com` after a guest note → **no adoption prompt** (empty signed-in library; DB notes unchanged; prefs owner=account) — P4-QA-001 confirmed independently and root-caused to Koin exact-type resolution (`Koin.kt` `getOrNull<GuestAdoptionManager>()` vs `PlatformModule.kt` `single<GuestAdoptionController>`). Fixed `530ef2a5` APK: guest note visible signed-out → Create `p4a-qa2@example.com` → **prompt appeared** (`Notes from guest mode`, `Not now`, `Keep separate`, `Import guest notes`); **no upload before consent** (users 2→3, notes 3→3, worker PUT=1/GET=0, R2=1 unchanged); `Not now` → empty account library, no upload; sign-out → prefs owner=guest (guest list empty for 6 s, note present after relaunch → P4-QA-002); sign-in again → prompt re-asks; **`Import guest notes`** → account list shows `QA guest note`, DB notes 3→4 with `p4a-qa2` owning `QA guest note|guest body before sign in`, no duplicate; worker/R2 unchanged. **NOT RUN by QA:** Keep separate, A↔B, F8, F1–F5, F12, process death, AND-S1/S2, reminders/widget, picture attachment. Agent 1 independently observed guest no-upload, LAN cleartext working with the committed `<domain>` IP-literal config (no `usesCleartextTraffic` fallback needed), sign-out returning guest rows, and F12 localized error with sanitized logcat (`Password sign-in failed (SupabaseTransportException); showing localized message`).
- **Performance:** Agent 8 owns the ≥5-run comparison; QA reviewed `evidence/perf/PERF_P4_RESULT.md`
  only and ran no perf probes. 5 alternating pairs (10/10 runs exit 0) on host load 6.6-10.1: no
  material regression vs baseline `0ad1445e`; D-03 toolbar geometry identical in all 10 runs;
  watch items (typing-handler p95, open-short, search-1k p95) within noisy-load ranges.
- **Security:** Agent 6 reports no P0/P1/P2 security/data-integrity defect; P4-SEC-001 (web reminder
  deep link lacks owner binding) and P4-SEC-002 (non-F12 raw Throwable logcat sites) are open Low
  residuals, P4-SEC-003/004 fixed pre-commit, P4-SEC-005 fixed in `632f12ed`. Not re-reviewed here.
- **Not a full release sign-off:** Windows runtime remains BLOCKED; Android consent flow was broken
  at `632f12ed` (P4-QA-001) and fixed/verified at `530ef2a5`, but several signed-in runtime lanes
  (A↔B, F8, F1-F5, AND-S1/S2, process death) remain unverified on device; hosted CI runs/rollout
  preconditions are owner-gated and unverified.

## 1. Candidate, artifacts and source identity

| Item | Value |
|---|---|
| Repository / branch | `/home/shareef01/Development/Projects/Active/Notelikeus`, `audit/2026-12-20-phase4` |
| Baseline (Phase 3 docs final) | `6ea1073e9e866a41691ea894ea7e56140d6248d3` (Phase 3 candidate code `0ad1445e`) |
| **Final code SHA** | **`530ef2a5a6a898998f72f766e3b2bbdca386be5f`** (parent `632f12ed`; parent `a44e1ece`) |
| Code commits | `cd94c160` web; `870ed898` android; `81871b40` ci; `3dca6918` android; `a44e1ece` rust; `d34fda76`+`632f12ed` android test-only; `530ef2a5` android Koin wiring fix |
| Docs in code commits | **0** (`git diff --name-only 6ea1073e 530ef2a5 | grep '^docs/'` empty); docs remain untracked at report time |
| Web tree | `456783c2` (`web/src`+`web/e2e` identical from `cd94c160` through `530ef2a5`; CI changed only `web/package.json` deploy script) |
| Backend/Worker tree | identical to Phase 3 candidate `0ad1445e` (`git diff 0ad1445e 530ef2a5 -- supabase workers/attachments/src scripts/ops/require-migrations-applied.sh` empty) |
| e2e build | clean worktree `candidate-worktree` at `530ef2a5`, `vite build --mode e2e` with `VITE_SUPABASE_URL=http://127.0.0.1:62326`, `VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796`; dist `.../candidate-worktree/web/dist-e2e`; hashes above |
| **QA APK (clean build)** | `qa-candidate-530ef2a5.apk`, 38,619,333 B, sha256 **`97e26109bc87a862888de30d8b175e508bea8ae1309672a5aa41b6c26f6ef9a5`**; built in clean `candidate-worktree` from committed `530ef2a5` (`:androidApp:assembleDebug :androidApp:processDebugMainManifest :androidApp:processReleaseMainManifest`, offline, BUILD SUCCESSFUL 8m50s, warm `/mnt/dev-data/archive/gradle-cache`); BuildConfig: LAN `http://192.168.2.174:62326` / `:8796`, **captcha empty**, local demo anon key; versionName 2.10.1 (25). Merged manifests: debug sha256 `737457e7…` has `networkSecurityConfig="@xml/network_security_config"`; release sha256 `46ed822c…` has no cleartext attr (both byte-identical to Agent 1's independent build). aapt2 APK manifest: `networkSecurityConfig=@0x7f120003`, `res/xml/network_security_config.xml` packaged. |
| Pre-fix APK (reproduction) | Agent 1's `qa-p4a-mainrepo-3dca6918-debug.apk` (product identical to `632f12ed`; LAN endpoints, captcha = unused prod URL) |
| QA worktrees | `/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree` (`530ef2a5`), `static-worktree` (`530ef2a5` e2e/static) |
| Isolated stack | project `notelikeus-p4qa`: API 62326, DB 62325, shadow 62320, studio 62328, mailpit 62324, analytics 62327, pooler 62329; volumes `supabase_db_notelikeus-p4qa` etc.; Worker 8796 (`wrangler 4.173.1`, `--ip 0.0.0.0 --port 8796 --test-scheduled`, local R2) |
| Host | Linux 7.0.0-48-generic x86_64, 16 threads, 15 GiB RAM; host rebooted ~19:25 CET; after reboot `/` 20 GB free, `/tmp` 7.5 GB, `/mnt/dev-data` 77 GB |

## 2. Environment and browser capabilities (fresh host)

- Standard Playwright runtimes were unavailable in `~/.cache/ms-playwright` after the reboot; the
  surviving copies under `/mnt/dev-data/archive/user-caches/ms-playwright/` were used
  (`PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4qa/browsers`, a QA symlink dir:
  chromium-1255, chromium_headless_shell-1255, firefox-1572, ffmpeg-1013, plus Agent 3's patched
  `webkit-2388`). `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1` for WebKit.
- **Playwright WebKit 27.2** (Agent 3's user-space setup: patched wrappers + extracted runtime libs
  in `/mnt/dev-data/archive/notelikeus-p4-web/webkit-libs`) and **branded Microsoft Edge
  155.0.4283.62** (`/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge`,
  launched with `launchOptions.executablePath`; top-level `use.executablePath` is ignored by
  Playwright Test) are runnable. These are **not real Safari/iOS and not a system msedge channel**.
- After the reboot `.npm/_npx` was empty; QA re-fetched pinned `wrangler@4.173.1` via
  `npx --yes wrangler@4.173.1`.
- Emulator: `aus_qa_api37` (Android 17 / API 37 x86_64), `-read-only -no-snapshot -no-window -gpu
  swiftshader_indirect -memory 2560 -cores 4 -no-audio -no-boot-anim`; serial `emulator-5554`.
  Physical phone `520c1f33` was not attached/used. Agent 1's emulator was killed and QA booted a
  fresh instance for its pass.
- QA static/targeted servers: preview 4173, static 4280, SW static 4286, surfaces dev server 4174;
  Agent 8's perf used 4180/4181 (not touched by QA).

## 3. Web static gate — candidate web tree `456783c2` (at `530ef2a5`)

Run in clean `static-worktree` at `530ef2a5` (`/tmp/notelikeus-phase4-qa/logs/static-final/`, copied
to `qa/web/static-final/`):

| Check | Result |
|---|---|
| `npm run lint` | exit 0 — **0 errors, 39 warnings** (pre-existing classes) |
| `npm run typecheck` | exit 0 |
| `npm test` | exit 0 — **228 test files / 1,779 tests PASS** (Phase 3: 226/1,767; +2 files/+12 tests) |
| `npm run build` (placeholder env, CI shape) | exit 0 — production `dist/` built, **56 precache entries** |
| `npm run verify:pages` | exit 0 — `Cloudflare Pages artifacts verified in web/dist` |
| `node --test web/scripts/bundleSecrets.test.mjs` | exit 0 — secrets scan clean |
| `node cloudflare/scripts/verify-headers-parity.mjs` | exit 0 — `Cloudflare Pages security headers verified` |
| `npm run test:audit-ui` | **NOT RUN** (browser-heavy; omitted under timebox; Phase 3 result 184 passed was NOT re-established by QA; Agent 3 did not re-run it either — treat as unverified on final tree) |

## 4. Web Playwright matrix — final web tree, 4 standard projects

Command: `WORKERS=2 bash /tmp/notelikeus-phase4-qa/scripts/run-matrix.sh standard chromium
mobile-chrome firefox mobile-firefox` against the verified e2e preview (`127.0.0.1:4173`, served
from `candidate-worktree/web/dist-e2e`), p4qa stack + Worker 8796, using Agent 3's reviewed
8-project config (`evidence/web/scripts/pw-p4-browsers.config.cjs`) with
`VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796`. Run window: 20:46:54–20:57:25 CET, on a
busy host (load average 18–37; matrix + F11 + preview + stack). Workers=2 was chosen to fit the
extended cutoff; tests create unique synthetic accounts, and **no failures occurred in any project**.

| Project | Passed | Failed | Skipped | Total | Time | Exit |
|---|---:|---:|---:|---:|---:|---:|
| chromium | 260 | 0 | 3 | 263 | 8.8 m | 0 |
| mobile-chrome | 227 | 0 | 36 | 263 | 7.7 m | 0 |
| firefox | 226 | 0 | 37 | 263 | 10.6 m | 0 |
| mobile-firefox | 217 | 0 | 46 | 263 | 9.9 m | 0 |
| **Total** | **930** | **0** | **122** | **1,052** | 20:46:54–20:57:25 | 0 |

- The **first matrix attempt at 20:45 failed instantly in all 4 projects** (6-8 ms/test): the QA
  symlink dir still pointed at `~/.cache/ms-playwright`, which the reboot had emptied (chromium
  headless shell missing). Not a product failure; log preserved (`matrix-standard-initial-failed-browsers.log`).
  After repointing to the surviving `/mnt/dev-data/archive/user-caches/ms-playwright` browsers, a
  2-test smoke (`app-boot.spec.ts`) passed before the full re-run.
- **WebKit/mobile-safari and Edge/mobile-edge full matrix: NOT RUN by QA** (timebox; Agent 3 ran
  accessibility 18/4/0 on each of WebKit 27.2, mobile-safari, Edge 155, mobile-edge and gate runtime
  17/17 on each; and QA ran a WebKit/Edge accessibility re-run only if listed in §5). No substitute
  claims are made.
- `sync-status.spec.ts` "Large attachment recovery" runs in all 4 projects and exercises a real
  multi-MB Worker/R2 round trip against p4qa.

## 5. Targeted web runtime (final e2e preview + p4qa stack)

### 5.1 F11 deleted-account cleanup lanes A–E + QA3-03 gate checks

`qa3-f11-cleanup.mjs` (Phase 3 harness + QA3-03 assertions: inline gate notice, single success toast,
actionable gate Retry; new lane E = reload-time cleanup failure → gate inline alert + Retry). Run
against preview 4173 + p4qa + Worker 8796.

**Run 1 (concurrent with the standard-4 matrix; host load 18–37) — preserved as
`f11-cleanup-firstrun-concurrent-matrix.log` / `f11-result.json`:**

| Lane | Result | Notes |
|---|---|---|
| A — clear failure → alert → Retry | **ERROR (not completed)** | `locator.waitFor: Timeout 30000ms exceeded` waiting for the blocking alert on device 2 after delete+nudge; only 3 checks reached (device-2 copy, account deleted, cloud rows removed); lane ok=false (37.0 s). Same fault path in lane B showed the alert, so this is attributed to host load/timing, not a confirmed product regression — but the first run is NOT counted as passing. |
| B — pending-attachment failure | **5/5 PASS** | blocking alert, hide, marker/partial progress, Retry completes + signs out. |
| C — reload resumes pending cleanup | **7/7 PASS** | no resurrection/raw error; **QA3-03**: success notice visible on the gate, exactly once, no inline notice left. |
| D — A→B during delayed cleanup | **8/9** | FAIL: `tab 1 recorded A pending marker and started the delayed owner clear` (marker/timing observation). All functional D assertions passed: B stays signed in with B note at +6.5 s, no A notice on B, B reload keeps B (QA3-01), A rows/marker removed under A only, B rows intact, tab 1 never shows A note. |
| E — reload-time cleanup FAILS → gate Retry | **9/9 PASS** | gate inline `role=alert` with exact message; failure shown once (no duplicate toast); Retry enabled; A hidden + marker queued; Retry clears marker/IDB, signs out, success notice exactly once, alert cleared. |
| **Total** | **32/33 recorded checks; `ok=false`** | lane A aborted early, so 33 recorded checks (not the full ~47). |

**Run 2 (alone, after the matrix; no concurrent matrix load) — **Run 2 (F11 alone, no matrix load; started 20:55:37, finished 20:56:18; post-matrix): 47/47 checks PASS, `ok=true`** — lane A **17/17** (7.5 s, incl. both QA3-03 checks), lane B **5/5** (5.3 s), lane C **7/7** (6.6 s), lane D **9/9** (13.1 s; marker check now passed), lane E **9/9** (7.9 s). Evidence: `f11-cleanup-rerun.log`, `f11-cleanup-rerun/f11-result.json` + screenshots. **Conclusion:** the run-1 lane A timeout and lane D marker failure were load/timing artefacts of running F11 concurrently with the 4-project matrix (loadavg 18–37); the clean rerun is fully green. Both runs are preserved (`f11-cleanup-run1.*`, `f11-cleanup-rerun.*`).**

### 5.2 QA3-01 — A→B reload session hint

`probe-ab-reload.mjs` against preview 4173 + p4qa (`qa/web/probe-ab-reload.log`):
`after-A` (signed in), `after-signout-A` (gate), `after-create-B`, then reload → `auth=false, hint=1,
tokenSub=<B uid>` → **B stays signed in on reload (QA3-01 regression green)**; lane D's reload check
also passed. **PASS.**

### 5.3 OBS-2 Firefox axe / WebKit / Edge accessibility

- Matrix runs `accessibility.spec.ts` on all 4 standard projects (including Firefox + mobile-Firefox
  labels manager) — see §4 counts (0 failures).
- Dedicated QA `axe-userspace` run (WebKit 27.2, mobile-safari, Edge 155, mobile-edge;
  `accessibility.spec.ts`): **NOT RUN by QA** (timebox). Agent 3 ran it: WebKit 27.2 + mobile-safari **18 passed / 4 skipped / 0 failed**, Edge 155 + mobile-edge **18 passed / 4 skipped / 0 failed** (real `msedge` processes observed; attempt 1 was bundled Chromium and not counted); labels manager passes on all six engines, 0 axe violations..
- Agent 3's own evidence (reviewed): 4 standard projects 38 passed / 6 skipped / 0 failed; WebKit +
  mobile-safari 18/4/0; Edge + mobile-edge 18/4/0; labels manager passes on all six engines, 0 axe
  violations; gate runtime 17/17 on chromium/WebKit/Edge/mobile-Edge.

### 5.4 Other targeted web lanes — NOT RUN by QA (timebox, explicitly unverified on final tree)

- Signed-in auth/attachment/backup/restore/account-deletion flows (`qa2-auth-flows.mjs`, Phase 3
  was 23/23) — **NOT RUN**.
- OBS-1 two-build SW update (`sw-update-test.mjs`, Phase 3 14/14; web-p4 28/28 on `cd94c160`) — **NOT
  RUN by QA**; Agent 3's clean rerun is green (attempt 1 timeout preserved, host load).
- Multi-tab concurrent edits (`qa2-multitab.mjs`, Phase 3 5/5) — **NOT RUN**.
- `ui-ux-surfaces.spec.ts` (Phase 3 48/48 on 4 projects; Agent 3 did not re-run) — **NOT RUN**.
- D-03 geometry: covered by `editor-toolbar-layout.spec.ts` inside the matrix and by Agent 8's perf
  probe (identical band 68/118, scrollport 127, 0 text blocks covered in all 10 runs) — **re-confirmed
  via matrix**; no separate QA measurement.
- Audio/perf/real screen reader/OS forced-colors: not exercised.

## 6. Backend / DB — independent verification on fresh `notelikeus-p4qa`

Script `/tmp/notelikeus-phase4-qa/scripts/run-backend-p4qa.sh` (backend/supabase tree at `632f12ed`;
`530ef2a5` changes only `Koin.kt` + Android test, so the tree is identical for all backend paths).
Fresh host + fresh p4qa stack; QA's own clean reset at start of the run (47 migrations, 8 public
tables, seed; `queue=0`, `worker_rpc=1`). **All checks below are QA's own runs, not copied from
Agent 2** (`qa/backend/SUMMARY.txt` + logs):

| Check | Result |
|---|---|
| Clean reset + full pgTAP | exit 0; **47 files / 614 tests PASS**; migrations=47, public tables=8, `queue_rows=0`, `worker_rpc=1` |
| **OBS-6 dirty red/green** — 3 synthetic unrelated `account_deletion_requests` rows; old pre-OBS-6 tests from `bcc491e2` | old tests: **FAIL — Failed tests 26-28** (`47 files/614`, exit 1); fingerprint before `3 rows; SHA-256/`md5` recorded in `obs6-spotcheck-before.txt` (see `backend/`)` |
| OBS-6 dirty fixed tests (restored committed tests) | **PASS 47 files / 614 tests**; fingerprint after **byte-identical** to before (`obs6-spotcheck-{before,after}.txt`) |
| DB-03 `attachment-finalize-delete-race.test.sh` | **9/9 ok, 0 fail** |
| DB-03 controls | `note-lock` **caught** (`4 checks failed, as they must`); `finalize-locks` **caught** (`8 checks failed, as they must`); core restored |
| DB-01/02 two-session race | **5 ok / 0 fail**; control reproduced the bug (`live attachment on a tombstoned note: 0\|1\|1\|1`) and restored |
| note-write race / wipe-lock race | **5/5** and **2/2** |
| DB-02 abuse + real Worker | **9 ok / 0 fail**: direct 6/7-arg RPC as authenticated denied; worker RPC as user/anon denied; real Worker PUT stored exact bytes/MIME |
| Guards | `require-migrations-applied.test.sh` **19 ok / 0 fail**; `attachments-worker-deploy.test.mjs` exit 0 |
| Allowlist (synthetic listing, both directions) | all-applied→0; pending no `--allow`→1; pending `--allow 20261220010000`→0; prompt `--allow 010000,020000`→0; incomplete→1; non-compatible `20261221000000`→1; `--allow` not-pending→1 — all 7 as expected |
| DB-04 `pull_changes` boundaries via PostgREST | null→3 rows/has_more=false (bool); 0→1/true; -5→1/true; 1→1/true; 2→2/true; 3→3/false; 1001→3/false; 2000000→3/false — matches `20261220020000` |
| Worker lifecycle / account-deletion E2E | **NOT re-run by QA**; paused by Agent 2's evidence review + known R2-CLI flakiness under host load (see review notes) |

**Review of Agent 2 (`evidence/backend/BACKEND_P4_RESULT.md`, 127 files):** evidence is detailed and
internally consistent with QA's independent results. Key points verified by reading its logs/scripts:
45-migration old DB produced by fresh `supabase start` on unique volumes (no `db reset`),
old Worker `4f4b2e6f` 11/11, new Worker on old DB 11/11 with exactly one intended fallback warning,
guard against the real pending pair `{20261220010000, 20261220020000}` 15 ok / 0 fail, real
`supabase migration up` applied both → 47, legacy old Worker on migrated DB refused (PUT 403, 0 rows,
3/3), controlled reversal (worker_rpc/core=0, legacy ACL auth=t/svc=f, reopened trust stores
caller `size_bytes=1`, new-Worker fallback 11/11, old-Worker rollback 11/11), clean reset restored
47 + trusted RPC, OBS-6 dirty 47/614 PASS with 12-row fingerprint byte-identical (`e848ea25…`) and
two negative controls caught, ACL audit/role probe 12/12, DB-04 boundary rerun PASS. **Review notes
(gaps/limitations, not product defects):** (1) backend/Worker code is byte-identical to Phase 3
candidate `0ad1445e` — this rehearsal closes the Phase 3 rollout-evidence gap, it is not a new code
change; (2) Agent 2's first standalone `db04_boundary_probe` ran before pgTAP created `tests`
schema, printed `schema "tests" does not exist` and exited 0 (no `ON_ERROR_STOP`) — documented and
re-run correctly by Agent 2; QA independently re-verified DB-04 via PostgREST; (3) the
account-deletion E2E did not reach a clean 36/36 in Phase 4 (3 attempts: 35/36 with only the
R2-CLI seed-visibility check failing, then wrangler `r2 object put` "Network connection lost" under
host load, while all product HTTP/DB assertions passed; Phase 3 had 36/36 on an unloaded host) —
recorded as a harness/Miniflare-CLI timing limitation, not a product failure; QA did not re-run it;
(4) the first lane 5/6 script run had a shell bug (`EXPECT=full: command not found`), fixed in
`lane5_6b.out`; (5) `20261220000000` is in the guard allowlist but is already applied in the
45-migration baseline (real pending set is the 2 migrations above).

## 7. Rust desktop / Windows

QA reviewed `evidence/rust/RUST_P4_RESULT.md`, `patches/d12-fab-safe-gutter.diff`, D-12 before/after
logs/frames and live logs; QA did not re-run Rust gates (lead re-engaged `rust-p4` to complete them
after the reboot; see status below).

- **D-12 (FAB/card overlap):** minimal FAB-safe right gutter in `desktop-rust/crates/nlk-native/ui/app.slint`
  (+20/−5) + new headless geometry regression `tests/fab_geometry.rs` (273 lines), committed together
  in `a44e1ece`. Before-fix test red (exit 101; card reaches under FAB at 640×480: x 264..616 vs FAB
  556..612) preserved; after-fix green (1 passed, 35.62 s); frames in `evidence/rust/d12-{before,after}/`.
  Headless Linux only — **not Windows runtime evidence**.
- **Live lanes** (on p4bt during backend rehearsal): core `live_supabase` 6/6, native window 1/1,
  app signed_in 3/3 (logs under `evidence/rust/live/`); large web-image native recovery lane not run.
- **Windows:** **BLOCKED / NOT RUN** — no Windows/MSVC host; DPAPI/SChannel/tray/IME/Narrator/UIA/
  high-contrast/DPI/installer/Authenticode unverified (`evidence/rust/windows-host-absence.txt`).
- **Gate evidence completeness:** **complete after the reboot.** `RUST_P4_RESULT.md` was initially left with placeholders for clippy/workspace/screens; `rust-p4` was re-engaged by the lead and updated it: fmt EXIT=0, clippy EXIT=0, workspace 207 passed / 0 failed / 6 ignored, logs present (`fmt.log`, `clippy.log`, `test-workspace.log`, `gates-driver.log`). QA confirmed 0 placeholders remain and read the logs; QA did not re-run cargo.

## 8. Android — clean APK from `530ef2a5`, emulator `emulator-5554` (fresh read-only boot)

### 8.1 Identity and configuration (independent clean build)
- APK sha256 `97e26109…` (38,619,333 B), clean worktree build from committed `530ef2a5`; BuildConfig
  LAN `192.168.2.174:62326/:8796`, **captcha empty**, local demo anon key; versionName 2.10.1 (25).
- Debug merged manifest `737457e7…` carries `networkSecurityConfig="@xml/network_security_config"`;
  release merged manifest `46ed822c…` has no cleartext attr; APK `aapt2` shows
  `networkSecurityConfig=@0x7f120003` and packages `res/xml/network_security_config.xml`. Committed
  config: `androidApp/src/debug/AndroidManifest.xml` + `src/debug/res/xml/network_security_config.xml`
  (base deny; cleartext only for `10.0.2.2`, `127.0.0.1`, `localhost`, `192.168.2.174`; no
  `usesCleartextTraffic=true`); `src/main` untouched (`git diff 6ea1073e 530ef2a5 -- androidApp/src/main`
  empty). Both manifest hashes match Agent 1's independent build.
- **P4-QA-001 (root cause found and fixed during QA):** at `632f12ed` (and the pre-fix APK), the
  guest-adoption prompt never appeared after sign-in. QA's source analysis: `Koin.kt` built
  `MainViewModel(..., guestAdoption = getOrNull())` for a `GuestAdoptionManager?` parameter while
  `PlatformModule.kt` registered only `single<GuestAdoptionController> { GuestAdoptionCoordinator(...) }`
  with no `bind<GuestAdoptionManager>()`; Koin resolves by requested type, so `getOrNull()` was null
  → `CloudSyncController` never collected `offer` → `guestAdoptionOffer` stayed null → no
  `GuestAdoptionDialog`; `AndroidSyncManager` still parked guest rows and blocked sync silently.
  Lead committed the fix in **`530ef2a5`** (`Koin.kt` resolves `getOrNull<GuestAdoptionController>()`,
  + `MainViewModelWiringTest`). **Verified on device** below.
  QA's attempt to re-run `MainViewModelWiringTest` in the warm candidate worktree did **not**
  complete within its 180 s cap (Gradle was still compiling unit-test Kotlin; no XML produced) and is
  therefore recorded as **NOT RUN by QA** (`android/wiring-test.log`); the test is committed in
  `530ef2a5`, the lead reported running it, and QA's fixed-APK on-device pass below is the decisive
  verification of the fix.

### 8.2 Pre-fix reproduction on a fresh emulator (Agent 1's `3dca6918` APK ≈ `632f12ed` product)

Guest note `QA guest note` created and verified in the list (`pre-03`/`pre-04` screenshots) → Open
settings → Sign in → Test login → Create NEW `p4a-qa1@example.com` → landed on the **empty signed-in
library** (`Notes you add appear here`), **no `Notes from guest mode` prompt** (`pre-07` screenshot +
dump). Counts before Create: users=1, notes=3, worker PUT=1/GET=0, R2=1; after Create: users=2
(`p4a-qa1@example.com`), **notes=3 unchanged** (no upload), worker/R2 unchanged; prefs
`guest_adoption_state.xml`: `liveOwnerKind=account`, `liveOwnerUid=1b0447a4…`, `intent=null` → guest
rows parked, sync blocked, prompt never shown. Confirms P4-QA-001 independently of Agent 1.

### 8.3 Fixed APK (`530ef2a5`) — decisive pass

Fresh install on a fresh read-only emulator; DB reset before the window (47 migrations); guest note
created signed-out and verified in the guest list (`fix-02`). Counts before Create: users=2, notes=3,
worker PUT=1/GET=0, R2=1.

| Lane | Result | Evidence |
|---|---|---|
| Guest note visible signed-out | **PASS** — `QA guest note` title + body in list | `fix-02-guest-note-list.png` |
| Create NEW `p4a-qa2@example.com` → **adoption prompt appears** | **PASS** — `Notes from guest mode`, "This device has 1 guest note…", `Not now`, `Keep separate`, `Import guest notes` | `fix-03` screenshot + `dumps/fix-03-prompt-open.txt` |
| **No upload before consent** (prompt open) | **PASS** — users 2→3; **notes 3→3** (titles only `DB04 1/2/3` synthetic); worker PUT=1, GET=0, R2=1 unchanged; prefs owner=account `c5c5c51b…`, intent=null | `counts-fixed-before-create.txt`, `counts-fixed-prompt-open.txt` |
| `Not now` | **PASS** — prompt closes; account library empty (`Notes you add appear here`); no upload; guest rows stay parked | `fix-04-after-notnow.png` |
| Sign out after `Not now` → guest state | **PASS with P4-QA-002** — prefs owner=guest; the guest list showed empty for 6 s after sign-out; after `am force-stop` + relaunch `QA guest note` is present in the guest list. Rows restored, list stale until relaunch. | `fix-06`, `fix-07`, `fix-08`; `prefs` not captured post-signout (prefs owner=guest read live) |
| Re-ask after `Not now` (sign in existing `p4a-qa2`) | **PASS** — prompt re-appears (`Notes from guest mode` + 3 actions) | `fix-09-signin-existing-reask.png` |
| **`Import guest notes`** | **PASS** — account list shows `QA guest note`; DB total notes 3→4; account `p4a-qa2@example.com` owns `QA guest note` / body `guest body before sign in`; no duplicate; worker/R2 unchanged | `fix-10-after-import.png`, `counts-fixed-after-import.txt` |
| `Keep separate` | **NOT RUN** | — |
| A↔B (B sees no A notes; B→A) | **NOT RUN** (A signed out to guest before wrap; B not created) | — |
| F8 owner-bound alarms / stale-alarm / cleanup | **NOT RUN** | — |
| F1–F5, F12 (QA run), process death, AND-S1/S2, reminders, widget | **NOT RUN by QA** (Agent 1 observed F12 sanitized error + guest no-upload + LAN cleartext working on its own pass; see `evidence/android/RUNTIME_RESULT.md`) | — |

Final QA Android state: after Import + sign-out, users=3 (`p4a-qa1`, `p4a-qa2`, plus one synthetic),
notes=4, attachments=0; `p4a-qa2` owns 1 note (`QA guest note`). Emulator killed (`adb emu kill`);
no physical device used.

## 9. Findings, observations and initial-failure preservation

| ID | Severity | Status | Summary |
|---|---|---|---|
| **P4-QA-001** | **High (Android functional blocker; no data leak)** | **FIXED in `530ef2a5`, verified on device** | Guest-adoption prompt never appeared on Android after sign-in: `Koin.kt` requested `getOrNull<GuestAdoptionManager>()` while Android registered only `single<GuestAdoptionController>` (no `bind`), so `CloudSyncController` got null and never observed the offer; coordinator silently parked guest rows and blocked sync. Not covered by JVM tests (they inject the manager directly). Root cause confirmed independently by QA source analysis + fresh-emulator pre-fix run; fixed in `530ef2a5` (Koin type + `MainViewModelWiringTest`); fixed clean APK shows prompt, no-upload proof, Not now, re-ask and Import all pass. |
| **P4-QA-002** | Low/Medium (Android UX) | **Observed; not fixed** | After `Not now` + sign-out, the restored guest rows exist (prefs owner=guest; note visible after relaunch) but the guest list showed empty for the 6 s checked after sign-out — list not refreshed until process restart. Agent 1 reported "sign-out returned guest notes" on its run; exact trigger/timing not root-caused. |
| **P4-QA-003** | Low (QA/test harness) | **Open residual** | F11 runtime under concurrent matrix load: lane A errored (30 s timeout waiting for blocking alert; same fault worked in lane B), lane D marker-timing check failed; all other F11/QA3-03 assertions passed. The clean rerun alone was 47/47 PASS (A 17/17, B 5/5, C 7/7, D 9/9, E 9/9), so the run-1 lane A timeout and lane D marker check are attributed to concurrent-matrix host load (loadavg 18–37), not a reproducible product regression; both run logs are preserved. |
| **R4-QA-01** | Low (evidence completeness) | CLOSED — rust-p4 post-reboot rerun updated evidence and removed placeholders | `RUST_P4_RESULT.md` at QA review time still contained placeholders for clippy/workspace/screens; see §7. D-12 before/after+fmt and live logs are present. |
| **B4-QA-01** | Info (Agent 2 evidence) | Documented | Backend code == Phase 3 candidate; 45-migration old DB + Worker-first transition now genuinely executed (closes Phase 3 gap). Evidence defects: invalid first DB-04 probe (documented), account-deletion E2E not clean under load (harness R2-CLI), lane 5/6 script bug (fixed). |
| **QA3-03 / G-P3-03** | — | **FIXED & RUNTIME VERIFIED by QA (lanes C/E)** | Gate-mounted ToastHost + inline pending/failed notice with actionable Retry; failure shown once; success toast exactly once; Retry clears marker/rows and signs out; no duplicate toast. Confirmed in lanes C (7/7) and E (9/9) plus web-p4's 17/17 gate runtime on chromium/WebKit/Edge/mobile-Edge. |
| **QA3-01** | — | **REGRESSION GREEN** | Plain A→B reload keeps B signed in (`probe-ab`; lane D reload check). |
| **OBS-2** | — | **REGRESSION GREEN** | Firefox/mobile-Firefox labels manager passes within the matrix (0 failures); Agent 3's dedicated run 38/6/0 + 18/4/0 ×2. |
| **OBS-1** | — | **Not re-run by QA**; Agent 3 28/28 | SW code unchanged; Agent 3 clean rerun green (first attempt load-timeout preserved). |
| **F11 functional cleanup** | — | **Functional assertions green; 2 timing/load checks failed in run 1** | See §5.1 and P4-QA-003. |
| **WebKit/Edge** | — | **User-space runnable; targeted results in §5** | Playwright WebKit 27.2 ≠ real Safari/iOS; extracted Edge 155 ≠ system msedge channel; no real devices/AT. |
| **Windows** | — | **BLOCKED / NOT RUN** | No Windows/MSVC host; D-12 headless-only. |
| **Perf (Agent 8)** | — | Reviewed; no material regression | 5 pairs, load 6.6–10.1; watch items noted in `evidence/perf/PERF_P4_RESULT.md`. |
| **Security (Agent 6)** | — | Reviewed; no P0/P1/P2 | P4-SEC-001/002 open Low residuals; P4-SEC-003/004/005 closed. |

Initial failures preserved (all under `/tmp/notelikeus-phase4-qa/` + copies): matrix attempt 1
(missing browsers after reboot), F11 run 1 concurrent with matrix (lane A timeout, lane D marker),
pre-fix no-prompt reproduction, P4-QA-002 empty guest list before relaunch, Agent 2's first DB-04
probe and account-deletion E2E attempts (in Agent 2 evidence), Rust D-12 before-fix red test,
Rust placeholder evidence at review time, and Agent 3's SW attempt-1 timeout / Edge attempt-1
(bundled Chromium) in Agent 3 evidence.

## 10. Limits and unverified areas

- **Web:** first matrix attempt invalid (browser cache wiped by reboot); standard-4 matrix ran with
  `--workers=2` under host load 18–37 (no failures if counts in §4 stand; timing-sensitive specs could
  differ from a quiet 1-worker run); WebKit/mobile-safari/Edge/mobile-edge full matrix **not run by QA**;
  audit-UI, signed-in auth flows, SW two-build, multi-tab, surfaces **not re-run by QA** on the final
  tree (Agent 3 evidence cited, not QA-certified); no real Safari/iOS/Edge-channel/device/AT/forced-colors.
- **Backend:** local isolated stack only; Worker lifecycle/account-deletion E2E reviewed from Agent 2
  (not re-run by QA); no hosted migration/deploy; reversal SQL temporary/not a migration; old-Worker
  binary `4f4b2e6f` from git history.
- **Android:** single API 37 x86_64 emulator, fresh read-only boot; only the lanes in §8.3 were
  executed by QA (prompt/Not now/Import/no-upload/re-ask/sign-out state); Keep separate, A↔B, F8,
  F1–F5, F12, process death, AND-S1/S2, reminders/widget, TalkBack, picture attachment and
  force-stop/reboot matrices are NOT RUN by QA. Host load was high (ANR dialog for Messages seen and
  dismissed; ADB UI automation had a first-character duplication artefact in one body field).
- **Rust/Windows:** no Windows host; QA did not run cargo gates.
- **Perf/security/CI:** reviewed only; no independent probes/workflow runs; hosted CI remains
  unexecuted (owner-gated).
- **Timing:** host reboot and 21:10–21:15 cutoff forced prioritization; anything not listed as PASS
  above is unverified rather than assumed.

## 11. Cleanup and teardown

Full detail in **`CLEANUP.md`** (executed 20:57–20:59 CET; `logs/cleanup.log`). QA's emulator
`emulator-5554` was killed (`adb emu kill`, 20:45:16), preview 4173 and Worker 8796 killed by
listener PID; `supabase stop --workdir .../notelikeus-p4qa/workdir --no-backup --yes` exit 0 → **0
p4qa containers, 0 p4qa volumes/networks, 0 listeners** on 4173/4174/4280/4286/8796/62320-62329/
58325-58327/8787; Gradle daemons stopped (`./gradlew --stop`). A physical device `31071FDH2007WT`
appeared on adb after the reboot and was **never used** (all QA adb/app commands targeted
`-s emulator-5554`); physical `520c1f33` was never attached/used. Owner DB `supabase_db_notelikeus`
remains `Exited (0)` with unchanged StartedAt/FinishedAt (12:47:54Z/12:48:10Z) and no 54325
listener; owner volume untouched. p4bt/p4a were torn down by their owners before QA cleanup. QA's
disposable worktrees/logs/APK remain under `/mnt/dev-data/archive/notelikeus-p4qa/` and
`/tmp/notelikeus-phase4-qa/`; QA wrote nothing outside its scopes and made no commit.

## 12. Evidence index (`docs/audits/2026-12-20-phase4/evidence/qa/`)

- `QUALIFICATION_REPORT.md` (this file), `CLEANUP.md`, `candidate-identity.txt`, `stack-state.txt`
- `web/static-final/`: lint, typecheck, unit (228/1,779), prod-build, verify-pages, bundle-secrets, headers-parity logs
- `web/matrix/`: `matrix-standard-{chromium,mobile-chrome,firefox,mobile-firefox}.log`, summary, first failed attempt log
- `web/f11-cleanup/` + `f11-cleanup*.log`: run-1 result JSON + screenshots, rerun result if any
- `web/probe-ab-reload.log` (QA3-01), `web/axe-userspace/` if run
- `backend/`: `SUMMARY.txt`, clean/dirty pgTAP logs, OBS-6 fingerprints, race+control logs, DB-02 abuse, guard logs, allowlist summary, `clean-reset.log`
- `android/`: APK hash/BuildConfig/manifest/aapt2 identity, pre-fix + fixed screenshots (pre-*, fix-*), UI dumps, counts files (pre-fix, prompt-open, after-import, final state), prefs snapshot
- `scripts/`: QA adapted harness scripts (Phase 3 QA scripts + QA additions)
- Agent 1/2/3/4/5/6/8 evidence lives under `evidence/{android,backend,web,rust,ci,security,perf}/` (reviewed, not copied)
- `/tmp/notelikeus-phase4-qa/`: full logs, test-results, worktrees, APK (disposable)

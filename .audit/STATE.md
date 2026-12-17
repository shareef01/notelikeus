# Audit ledger (compact; history in archive/)

2.10.0 RELEASED 2026-12-15: main `a40425cd`, tag `v2.10.0`. Fixed before it: NEW-02..06, 08, 10..14, 18..27, 29, 30, 32; NLK-06/11/13/16.
Owner: only user, existing data disposable, backups deferred. IndexedDB 3, roll forward only.

## 2.10.1: MERGED, READY FOR PRODUCTION MIGRATION
PR #607 MERGED 2026-12-15T16:15:59Z as squash `5491bb28f856f4a4ae477b32fb36c32ac11d8042` (origin/main; parent `a40425cd`). Its tree `bb4bf433` is identical to the approved head `b5d94b0b` (git diff empty). Post-merge runs queued or running on `5491bb28` (Web CI in progress; Pages CI, Android CI, Rust desktop, Desktop CI, Account deletion e2e, CodeQL, Supabase CI queued); none finished, no pending production approvals, no Cloudflare deployment yet (checked 0 deployments). `production` environment has required reviewers. Production Supabase (project `notelikeus`, ref `ddxmubeaeeomureolvbu`, CLI-reported "production"): `20261215000000` is the only pending migration; last applied `20261214000000`; no remote-only rows; reviewed SQL on main is byte-identical to the reviewed file. Nothing applied, approved, deployed or tagged. Local checkout is still on `maint/2.10.1` (behind main; contents identical).

| ID | Status | Result | Commit |
|---|---|---|---|
| NEW-33 P2 | FIXED | Outdated tab: reload message, newer worker fetched; editor offers Copy draft (click only), manual-copy box, Reload gated on the current text being copied or confirmed; no Retry for this error | `ab504e42`, `76205db8`, `f0986f7e` |
| NEW-07 P2 (was P1) | FIXED | `clear_note_tombstone` revoked. Pre-migration: it deleted the caller's own tombstone (direct DELETE refused); own account only, no released caller | `6d223b40`, `9a9bc56a`; migration `20261215000000` |
| NLK-05 P2 | FIXED | Export-not-encrypted warning (web, Kotlin, Rust) | `e63ab853` |
| NLK-10 P2 | FIXED | Snapshot re-read waits 500 ms, 2 s | `4edbd126` |
| NEW-09 P2 | FIXED (web) | Reminders of a session that ended while closed are cancelled | `895220c4` |
| NLK-04 P3 | FIXED, owner approved | Privacy wording: what is sealed and what stays readable | `bb395a01`, `dc554bc5` |
| — | DONE | In-flight typing test; backend doc; version bump; changelog | `8719d1a2`, `d47f88f0`, `fcf426f5`, `86dda7bd`, `b841b2a5`, `b5d94b0b` |

## Closed without change
NLK-08 (orphan R2 objects only counted); NEW-16 (at-most-once notifications); NEW-15, NEW-31 (Compose desktop; MSI retired); NLK-17; Phase 4 (nothing measured).

## Open
NLK-09 tombstone pruning; NEW-17 old-tab chunk cleanup. P3: inexact Android reminders up to ~45 min late; flaky mobile-safari rich-text and `nlk-native` teardown.
Unverified in production: signed-in new note with image on two devices; photo share and reminder on the Pixel; Windows zip never run; iOS; live cloud wipe; restore rehearsal.

## Next
Owner dispatches the Supabase migration from main (RELEASE_CHECKLIST.md step 2).

## 2026-12-15 Production migration (post-merge 5491bb28)
- Supabase CI run 49588416661 (workflow_dispatch from main, approved by owner): success. preflight, database-tests, deploy all success.
- `supabase migration list --linked`: 44 local = 44 remote, 20261215000000 applied, no pending, no remote-only.
- Read-only catalog query (`--read-only`, owner-consented): clear_note_tombstone(text) ACL {postgres=X, service_role=X}; anon false, authenticated false, service_role true, postgres true. No mutating RPC called.
- Post-merge CI for 5491bb28: Supabase CI push, Android CI, Desktop CI, Rust desktop, CodeQL, Account deletion e2e, Cloudflare Pages CI (push; verify only) all success.
- Web CI push run 49586919429: FAILURE. Only "Web e2e (edge 2/2)" job 152693293421 failed, at the "Install the Playwright browser" step (CDN/infra); all other shards pass.
- Cloudflare Pages CI deploy runs only on workflow_run after Web CI success on push. Run 49589232293 (workflow_run) was skipped because Web CI failed. Pages deploy has NOT happened; no approval is pending.

## 2026-12-15 Release v2.10.1 complete
- Web CI 49586919429 re-run (failed job only; edge 2/2 Playwright install was infra): success.
- Pages deploy run 49606851601 (workflow_run), owner-approved: success (migration gate passed).
- Tag v2.10.1 (annotated) -> 5491bb28, pushed by owner. Android run 49609855226: success incl. release job. Assets: androidApp-release.aab, .apk.
- desktop-rust dispatched twice by mistake: duplicate 49615313350 cancelled before starting. Run 49615281762: first attempt failed at "Rust package for a release" migration gate (transient Cloudflare error from Supabase API); re-run of failed job succeeded. Assets: NotelikeusRust-2.10.1-x86_64-pc-windows-msvc.zip, .sha256, .cdx.json.
- Release: https://github.com/shareef01/notelikeus/releases/tag/v2.10.1 (not a draft).
- Not verified: live site smoke test, asset checksum, downloaded artifacts.

## 2026-12-15 Post-2.10.1 stabilization (branch maint/post-2.10.1, local only, based on main 5491bb28)
Phase 1 release verification: main = tag v2.10.1 = 5491bb28; release assets complete (Android aab/apk, Windows zip/.sha256/.cdx.json); all CI green after infra reruns; Windows zip sha256 b84c197b... matches published; Android APK com.aus.notelikeus 2.10.1/25, not debuggable, v2-signed, cert SHA-256 b1fd1a24...97de identical to 2.10.0 (v3 scheme absent: note only).
Production guest smoke (clean profiles, no authenticated writes): Chromium - boot, SW active, guest note persists across reload, offline reload serves note, bundle is 2.10.1, privacy.html served, no console errors, newer-DB boot shows recovery banner. Firefox 162 (geckodriver, headless) - boot, SW active, privacy OK; guest persistence NOT confirmed (synthetic input did not create a note; harness limit, not an app defect).
Phase 2 CI root causes (logs read): (1) edge shard: apt-get update 403 from packages.microsoft.com during `playwright install --with-deps`; (2) webkit shard: same install took 29 min on a slow Ubuntu mirror (normal ~30 s) until the 35-min job limit; (3) desktop-rust migration gate: Supabase management API 502 via Cloudflare, not covered by retry patterns; (4) duplicate desktop dispatch: operator repeat; publish step already refuses to overwrite existing assets (hard stop) so no change. Fix c68e8f1b (retry-on-connect.sh: 502 pattern, RETRY_EXTRA_PATTERNS, RETRY_ON_TIMEOUT; 240 s cap x3 on installs; gate untouched; script test extended).
Phase 3 web measurements (this host, local e2e build, existing e2e/performance.spec.ts + temp search probe): cold list 500/1000/1500/5000/10000 notes = 122/152/180/374/667 ms median; scroll p95 16.8 ms @1000, 33 ms @10000 (virtualized, 140 cards, heap 22 MB); typing 2000-line note p50 24 ms; search latency 5-43 ms (one 102 ms no-match at 5000). Within documented budgets; no optimization justified. Android/Windows not measured (no device; emulator needs memory; Windows host absent). Android PERF-04/06/07/08 stay open as documented.
Phase 4: defect (P3) main-screen load error for a database held by a newer tab said "reload" but offered only Retry. Fixed 990435f0 (Reload button, store flag, hook test, e2e outdated-database.spec.ts verified red-without/green-with fix). Full vitest 1715 pass.
Phase 5: NLK-09 (tombstone pruning) deferred: one small row per deleted note, pruning risks resurrecting notes from stale devices; no growth evidence. NEW-17 (old-tab chunk cleanup) deferred: no failure evidence.

## 2026-12-15 PRs opened (independent, both from origin/main 5491bb28; maint/post-2.10.1 not pushed)
- PR 608 ci/retry-transient-infra: f7398121 (= c68e8f1b) + d9627f6f (--kill-after, child-kill test). Checked: bounded; unmatched errors fail first attempt; timeout kills process group (verified); exit codes kept; require-migrations-applied untouched; no permissions diff.
- PR 609 fix/outdated-db-reload: 312b9feb (= 990435f0) + 9cd00483 (reloadPage refuses over unsaved editor draft; test). Ordinary errors keep Retry; Reload only for NotesDatabaseOutdatedError; NEW-33 suites pass.
- Firefox 162 (system, geckodriver, clean home-dir profile, real WebDriver input) against production guest: create, edit title+body, back to list, reload, browser restart in offline mode (browser.offline) - all persist. Earlier "not confirmed" was harness: button text is CSS-uppercased in WebDriver, title is a textarea[placeholder=Title], body a contenteditable div, snap Firefox cannot read /tmp profiles, synthetic events. No app defect.
- Perf baselines and APK signing observations: see the Phase 1/3 entry above.
- CI final: PR 608 @d9627f6f 50 success / 6 skipped / 0 fail, CLEAN. PR 609 @9cd00483 37 success / 1 neutral / 15 skipped / 0 fail, CLEAN. Both ready for independent merge review. Not merged.

## 2026-12-15 Post-merge (PR 608, 609 merged)
- origin/main f18a86c9 contains both (608 -> 97a88ed8, 609 -> f18a86c9). No migration, Worker, Android or desktop change in either; only the web Pages deploy is needed.
- Web CI push run 49634019496 failed once: mobile-edge 2/2, persistent 403 from packages.microsoft.com (image-configured repo) through all 3 new retry attempts (~1 min). So the retry helps blips but not a runner-sticky 403; rerun of the failed job passed. Follow-up candidate (not done): drop the runner's unused Microsoft apt source for non-edge shards.
- Pages deploy that contains both fixes: run 49639943536 (workflow_run on Web CI success for f18a86c9), status waiting for production approval (owner). Earlier runs 49634327125 and 49637312655 were skipped (Web CI failed).
## UX audit: see UX_AUDIT.md. Local branch ux/audit (from origin/main): 5cad82a9 RTL, 15c4d679 checklist wrap. Unpushed.

## Recurring Microsoft apt 403 (separate from PR 610)
Evidence: edge 2/2 run 49586919429 (2026-12-15 16:16Z) and mobile-edge 2/2 run 49634019496 (20:02Z): `apt-get update` inside `playwright install --with-deps` gets `403 Forbidden` from packages.microsoft.com/ubuntu/26.04/prod (runner-image-configured repo, IPs 13.107.246.x), then exits 100. With PR 608 retries (15 s + 30 s) the second case still failed (sticky per runner for >1 min); a rerun on a fresh runner passed both times. Only edge shards hit it (the others did not in these runs).
Recommendations (not implemented): (a) cheapest: before the install, remove the image's unused Microsoft source (`/etc/apt/sources.list.d/microsoft-prod.*`) for non-edge shards; (b) for edge, longer backoff or one automatic job rerun; (c) pin ubuntu-24.04 instead of ubuntu-latest (26.04 'resolute' is new and its Microsoft repo is the failing one).
## 2026-12-15 PR 610 opened: https://github.com/shareef01/notelikeus/pull/610 head b4eaa670, web-only, no .audit files. Leftover geckodriver processes (PIDs 500589, 502415, 525402; ports 4555/4556/4570; owner shareef01; started 20:04-20:5x by this session's Bash; parent systemd --user via snap scopes) stopped with `systemctl --user stop` of their three snap.firefox.geckodriver-*.scope units (kill was denied by snap confinement). Personal Firefox (pid 26718) untouched.

## 2026-12-15 PR 610 final: head de6838fa, CI green, CLEAN, not merged. Commits: 5cad82a9 RTL, 15c4d679 checklist wrap, 102f6999 checklist hardening, d777d0c3 per-line bidi, b4eaa670 landmarks/h1, a76489b3 iOS hint + spec robustness, 9f909216/43477f16/de6838fa spec typing per engine, 2d0927ee spec asserts, f5316403 stale editor history route.

## 2026-12-15 post-PR 610
PR 610 merged as 526ddafa (origin/main); tree contains de6838fa and f5316403 (verified: `_stale` guard present, `git diff de6838fa origin/main` empty). Merge touched only web/src and web/e2e: no migration, worker, Android or desktop change needed. Main CI at the time of writing: Pages CI, CodeQL, Desktop CI success; Web CI and Android CI running. Pages deploy needs `production` approval after Web CI succeeds (user approves). Visual audit written: `.audit/VISUAL_AUDIT.md`; local branch `ux/visual-audit` holds one commit f07ea45a (Arabic card alignment), not pushed.

## 2026-12-16 visual refinement pass (local, unpushed)
Production 526ddafa accepted. Branch ux/visual-audit = f07ea45a + 13 commits (4614cf5e .. 1769d46c); see VISUAL_AUDIT.md for the table. Checks at HEAD: tsc clean, oxlint 0 errors, vitest 218 files / 1720 tests, production build OK, Chromium Playwright (full run re-started after the last spec edits; result below if recorded). Package: ~/Development/Projects/Active/Notelikeus-visual-review-2026-12-16-before-after/. Pending decisions: V-02 variants, V-06, pushing/PR (not authorised).
Final at HEAD (see git log): tsc clean, oxlint 0 errors, vitest 218/1720, build OK; Playwright chromium 219 passed / 4 skipped / 0 failed (full run); mobile-chrome 197 passed / 25 skipped, 1 failed (filter-chips-scope encoded the phone colour row; spec updated and passing on mobile-chrome and chromium). Firefox, WebKit, Edge not run locally (not installed / missing libs): CI only. Worktree used for the before build removed.

## 2026-12-16 regression pass (current)
HEAD b3708079 (18 commits over 526ddafa, unpushed). Gates green: vitest 1720, build, chromium 221/4 skipped, mobile-chrome 198/27 skipped. Fixed: Add button (slow scroll, keyboard focus), stale layout menu. Caret failure = trace snapshots + Android UA, not reproduced in the editor. Open for decision: resize cost on fully loaded packed boards (75 -> 418ms at 1k). Details and limitations: REVIEW_PACKET.md. Package: ../Notelikeus-visual-review-2026-12-16-before-after(.zip).

## 2026-12-16 V-02 resize (current)
ux/visual-audit 3d3df509 (packing) and ux/visual-audit-no-packing 7c994949 (recommended, all gates green). Packed resize 4-5x main at 1,000-1,500 notes; content-visibility fix causes column swaps. Awaiting the user's choice. Details: REVIEW_PACKET.md. Benchmark scripts were in the session scratchpad (temporary).

## 2026-12-16 packing dropped (owner decision; current)
ux/visual-audit fast-forwarded to 7c994949 (V-02 packing reverted; V-02 stays open). Local, not pushed, no PR.
Rechecked: tsc, oxlint exit 0, vitest 218/1720, build (placeholder Supabase env) OK, Playwright chromium + mobile-chrome 420 passed / 32 skipped / 0 failed, retries off.
Remote ux/visual-audit-de2wz2 (da7fdedc) has an identical tree; origin of that push not established; left as is, no CI runs found.

## 2026-12-16 PR 611 opened (current)
https://github.com/shareef01/notelikeus/pull/611, head da7fdedc (existing branch ux/visual-audit-de2wz2; tree 1a7da6a7 identical to local 7c994949, nothing pushed). Web-only, 24 files, +628/-143; diff --check clean, no packing code, grid specs identical to main.
CI at last read: 5 passing, 30 pending, 13 skipped, 0 failing. MERGEABLE, state BLOCKED (checks/review pending). CI NOT yet complete; Firefox/WebKit/Edge results outstanding.
Auto-fix not enabled. Not merged, deployed, tagged or released.

## 2026-12-16 PR 611 CI fix (current)
Head ceef43da (GitHub ux/visual-audit-de2wz2; local ux/visual-audit still 7c994949, one spec commit behind in content).
da7fdedc failed only Web e2e (mobile-firefox 2/2): rtl-text test 1, line typed after Enter left empty, both attempts (run 49905136068). Fix: wait for caret in the new line before typing; no assertion changed. Cause not proven (no local Firefox). Local: chromium + mobile-chrome 18 passed (3 repeats), tsc/oxlint clean; WebKit cannot launch here. Auto-fix on. CI on ceef43da pending.

## 2026-12-16 PR 611 second CI fix (current)
Head 14b611cd. ceef43da failed firefox 2/2 and mobile-firefox 2/2: caret never reached the new line after Enter (the caret wait did not help). Now: main's trace settings restored; only mobile-chrome/mobile-edge tap the new line. Local chromium + mobile-chrome 120/120 (20 repeats). Firefox unverified until CI. Auto-fix on.
Open risk: under snapshot load on Android-UA Chromium, ProseMirror places the caret on the new line and the browser then moves it back (no Selection API call). Seen only under Playwright; not tried on a device.

## 2026-12-17 PR 611 merged
Merged by shareef01 2026-12-16T23:28:46Z as 35d616d0 (head 14b611cd). PR CI: 37 passing, 16 skipped, 0 failing. Main: Web, Android, Desktop CI, CodeQL, Pages CI push green. Pages deploy run 49935367376: approved by owner, SUCCESS (production deployment of 35d616d0 at 2026-12-16T23:49Z). Web-only: no migration, native or version change. [corrected 2026-12-17]
After deploy: check live site; on the Pixel, new note: Arabic line, Enter, English line. Open: V-02, V-06, scroll position lost crossing 1,500 notes.

## 2026-12-17 verification and reliability pass (current)
Corrected stale entries: PR 611 deploy is done (not waiting); RELEASE_CHECKLIST's open "PR 610 UX fixes" item is closed (#610 merged 526ddafa, deployed 2026-12-15T22:37Z, #611 35d616d0 deployed 2026-12-16T23:49Z); REVIEW_PACKET line 2 said CI pending; local branches ux/audit, ux/visual-audit(-no-packing) and 16 older ones were deleted 2026-12-17 (all contained in merged PRs 604-611 or main; remote has only main). Local main = origin/main 35d616d0.
Phase 1 production smoke (https://notelikeus.pages.dev, 35d616d0, isolated guest profiles, synthetic notes, no cloud writes): Chromium 1366px and Firefox 162 (geckodriver, clean profile) both pass: worker active, Arabic then Enter then English (right gap 0 / left gap 0), layout menu (Float/Dock/Full screen), reminder dialog (blocked-notification text in Chromium; permission-prompt text in Firefox), colour set + Blue filter 1 of 3 cards and clear back to 3, checklist (editor: open items first, done last; card preview: open items first), reload keeps all 3 notes. Offline: Chromium setOffline reload serves 3 notes; Firefox with a dead proxy serves 3 notes (the browser.offline pref did not take effect in headless Firefox: online stayed true, so that run proved nothing and the proxy run replaced it); service worker registration active/activated in Firefox. Chromium console had 4 console.error lines from a resource named normal?lang=auto (not the app's bundle), cause not identified. Evidence: .audit/verification-2026-12-17/.
Remote branch ux/visual-audit-de2wz2: GitHub activity API (read-only) shows branch_creation 2026-12-16T20:43:21Z by shareef01 pointing at da7fdedc, pushes ceef43da and 14b611cd by shareef01 (these two are this session's, 21:24Z and 21:49Z), deletion at the PR merge 23:28:48Z. The commits' author and committer timestamps are 03:10Z-04:21Z, i.e. written earlier and pushed once at 20:43Z, about 90 s before this session's first command (20:44:53Z, transcript timestamp). Same account and git identity (shareef01), no trailers, commits unsigned. Which tool or machine pushed it cannot be established from GitHub metadata; a local worktree-style session of the same user is the most consistent explanation, not proven; nothing in this machine's session transcripts for this project records that push.
Phase 2 Pixel 7 (31071FDH2007WT, Android 17, 1080x2400, installed Notelikeus 2.10.0 / code 24, firstInstall 2026-12-09, lastUpdate 2026-12-15; POST_NOTIFICATIONS denied, INTERNET granted; latest release is 2.10.1 / 25, not installed, not updated here). The installed app is signed in to a real account with personal notes, so no note was typed into it (would sync to production). Launching it showed the app's own toast "2 notes restored from cloud" from its startup sync; I made no edit. Native photo share and reminder: not tested (reminders need the denied notification permission; changing it is out of bounds). Native Arabic typing: not possible (no Arabic input without changing keyboard settings).
Web on the Pixel instead (Vanadium 159, DevTools socket, new isolated browser context, guest, production 35d616d0, real adb touch/key input, 375x731 CSS px at dpr 2.875): Arabic via insertText, real KEYCODE_ENTER, English via insertText: caret in paragraph 2 within 250 ms and held 2 s, text correct, alignment right 0 / left 0 (no extra tap needed). Keyboard open: visualViewport 731 to 389 px (layout viewport stays 731); blur restores 731. Long checklist 18 wrapped items (138 px each): no horizontal scroll; tapping into the list with the keyboard open keeps the focused item above the keyboard (bottom 278 vs 389). Add button on a 34-note list with single real swipes: aside at sy 447/951/953/997 while reading down, back on any up swipe (506, 553), visible at the end (sy 3273 of 3273) and at the top; keyboard-focus keeps it visible by design. Filters sheet: role dialog, aria-modal, name Filters, focus inside, 31 targets, smallest 32 px, closed by a real Escape key; visible label "Filters" sits in the accessible name "Open filters". Native scroll smoothness (installed app, list scroll, 613 frames): p50 5 ms, p90 8, p95 10, p99 15, 4 janky (0.65%). My blank tab was closed and the port forward removed; an Android emulator (emulator-5554) appeared during the session, not started by me, and was not touched.
Phase 3 1500/1501: not reproduced as a loss of position. Chromium e2e build, 1500/1501 notes, reader at note 200/900/1400, add/remove at the end and above, 1280/768/1920 grid, 1280 list, 390 phone: the first card in view keeps its top within 1 px in all cases except Compact (1500 to 1501: top -6 to 18). At 1280 (3 columns) the first card in view becomes 1-2 notes earlier at the same top: sections restart rows every 80 notes (WINDOWED_SECTION_SIZE, NoteStaggeredGrid.tsx:169), so a row regroups its notes. Stable 3 s later. Document height changes by 7,000-35,000 px (placeholder vs content-visibility heights) without moving the reader. No code change: no defect confirmed. The earlier "returns to near the top" note is not supported (cause unknown; maybe a different measure or flow). Added guard test e2e/board-threshold-scroll.spec.ts (4 tests, chromium only, 12/12 passes x3, passes on unchanged main code) in local commit 3c86726a on local branch test/board-threshold-scroll (from main 35d616d0, not pushed).
PERF re-review: PERF-04 JVM transform median 32.7 ms (p95 44.4) at 2,000 lines, 4.1 ms at 200 (doc: 40.3 / 4.4; machine busy with an emulator); still open, editor redesign. PERF-07 JVM sync engine 10,000 notes: first download 380 ms, later one-note 165 ms, 1 full snapshot (doc 163 / 118 ms); 1,000 notes 80 / 34 ms; still open, sync-contract change. PERF-06 and PERF-08 were not re-measured: they need the benchmark APK and an imported 1,000/11,000-note or 200-photo bundle, and PERF-06 on the Pixel needs force-stop (which cancels the app's reminder alarms). The only phone datum is the scroll sample above on a personal list of unknown size and few photos: not comparable with PERF-08's 200-photo emulator run (81% janky), so PERF-08's "confirm on hardware" stays open.
No pushes, PRs, deploys, version bumps or production writes were made in this pass.

## RESUME CHECKPOINT: engineering audit PAUSED 2026-12-17 (design work has priority)
Do not repeat completed work. State: main = origin/main 35d616d0 (verified; Web, Android, Desktop CI, CodeQL, Pages green). Local branch `test/board-threshold-scroll` at 3c86726a (test only, unpushed) and `.audit/verification-2026-12-17/` are untouched. No branch was pushed, merged, deleted or rewritten when pausing.
DONE, do not redo: production smoke Chromium + Firefox (pass); remote-branch origin check (uncertain, see above); Pixel 7 web editor on real touch/keys (Arabic, Enter, English with no tap; keyboard resize; 18-item checklist; Add button; Filters sheet: all pass); 1500/1501 scroll: NOT REPRODUCED (guard test only); PERF-04 and PERF-07 re-measured on the JVM (match the doc).
REMAINING when resumed:
- PERF-04 Android long-note typing (editor redesign, open); PERF-06 list waits for whole library (needs benchmark APK + 1,000/11,000-note bundle; do not force-stop the Pixel app, it cancels reminders); PERF-07 full-library download per sync (sync-contract change, open); PERF-08 photo-grid jank (needs 200-photo bundle on emulator/device; phone datum so far only a small personal list, 0.65% janky).
- Native app validation not done: photo share into Notelikeus, reminder delivery (POST_NOTIFICATIONS denied on the Pixel; do not change), Arabic typing in the native editor (no Arabic keyboard layout enabled; do not change settings). The installed app is 2.10.0 and signed in to a real account: never create notes there; use an isolated web context or an emulator build.
- Other open: NLK-09 tombstone pruning, NEW-17 old-tab chunk cleanup, inexact Android reminders up to ~45 min late, flaky mobile-safari rich-text and nlk-native teardown, Windows zip on Windows, iOS, live cloud wipe, restore rehearsal, Firefox for Android and WebKit not run on 1500/1501 or the Pixel checks, unexplained normal?lang=auto console errors in Chromium, origin of ux/visual-audit-de2wz2 unproven.
- Decide whether to push test/board-threshold-scroll (not authorised yet).
Design pass: branch `ux/design-refinement` from main 35d616d0, started 2026-12-17.

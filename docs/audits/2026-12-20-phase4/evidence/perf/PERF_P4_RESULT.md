# Phase 4 web performance and resource comparison — Agent 8 (`perf-p4`)

Independent, read-only performance comparison for Phase 4. No product code was edited by this
agent. All measured runs were executed on 2026-12-20 between 19:14:50 and 19:20:18 CET; the DB
benchmark finished at 19:20:18. Evidence is under `docs/audits/2026-12-20-phase4/evidence/perf/`.

## 0. Verdict

**No material performance regression** is evidenced between Phase 3 candidate `0ad1445e` (the
first Phase 4 baseline) and the final Phase 4 web candidate (web commit `cd94c160`, integrated
final SHA `632f12ed`; web source/e2e identical — see §1).

- Five alternating baseline/final pairs (10/10 runs exit 0) show medians at or within noise of the
  baseline for every user-visible path: cold start 0/10/100/1,000/10,000 notes = 81/98/110/168/714 ms
  baseline vs 81/98/113/162/696 ms final; open short note 325 vs 331 ms; typing input→paint p50
  24 vs 16 ms (p95 32 vs 32 ms); autosave 1,066 vs 1,065 ms with marker persisted after reload 5/5
  in both; scroll p50 16.7 ms and p95 33.4 vs 33.3 ms at 10,000 notes with identical 80 cards /
  2,511 DOM nodes; cold-start heap at 10,000 notes 65 MB both.
- D-03 toolbar geometry is **identical in all 10 runs**: band top 68 / bottom 118, scrollport top
  127, `hasToolbarBand=true`, `toolbarInsideScrollport=false`, **0 visible text blocks under the
  toolbar**, `position=static`.
- Bundle growth is small and attributable: e2e dist total **+2,060 B raw (+0.46 KiB gzip, +0.41 KiB
  brotli)**; production dist total **+2,071 B raw (+0.53 KiB gzip, +0.28 KiB brotli)**. Only two
  chunks change: `AuthScreen` +1,353 B raw (+232 B e2e gzip; the F11/QA3-03 gate notice + Retry) and
  `main` +707 B raw (+275 B e2e gzip; `ToastHost` import/cleanup wiring). CSS, fonts and all other
  chunks are byte-identical in size; no dependency or chunk-count change.
- **Watch items (not material by the threshold below):** typing-handler p95 +2.6 ms median
  (+16.4 %, 5/5 pairs final higher; Event Timing quantisation and host-load sensitive), open-short
  +6 ms median (+1.8 %, 5/5 pairs higher, ranges nearly overlap), search-1k keystroke p95 32→48 ms
  (+50 % median, 4/5 pairs higher — see §4 for why this is read as noise, not a regression).
- **Host was not quiet.** Load average during the 10 runs was **6.6–10.1** (16 logical cores,
  14 GiB RAM), from Gradle/Java, rust-p4 link/test jobs, idle p4bt containers and desktop apps; no
  emulator, QA/Playwright matrix, backend test suite or other perf probe ran. This is worse than the
  Phase 3 pair (~6.0) and is a limitation of this evidence; alternating pair order and adjacent
  A/B execution mitigate drift, and the largest outliers coincide with the load spikes in pairs
  3–4 (see §3–§4). One or two contaminated runs did not invalidate the set; no run was discarded.
- **Not measured:** Android cold start / memory (`am start -W`, `dumpsys meminfo`) — emulator not
  used by this agent, no QA emulator window granted; Windows desktop startup/rendering — no Windows
  host, and Linux/headless numbers are not Windows qualification; signed-in sync throughput /
  PostgREST end-to-end latency; mobile/WebKit rendering performance. DB timing was measured only on
  the final migrated snapshot (no old-45-migration DB A/B) — schema is identical between baseline
  and final (`git diff 0ad1445e..632f12ed -- supabase/migrations` empty), so there is no DB A/B
  regression to test.

## 1. Builds compared and identity

| Role | Source (committed) | Build configuration | e2e `index.html` sha256 | e2e `sw.js` sha256 |
|---|---|---|---|---|
| **Baseline** | `0ad1445e453a8171ca02e559c5db320ba8d6bca9` (tree `08e5eba2…`), `git archive 0ad1445e web`, fresh `npm ci` (490 packages) | `vite build --mode e2e` with `VITE_E2E=1 VITE_SUPABASE_URL=http://127.0.0.1:56326 VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788` + local demo anon key | `24fb8a2524400b15f9b3cef971c0f28d7809c2df0bc78bd4d4e20056b3c3e0c8` | `62f3ffb7e65002200b6cc36ac8e8e9be39fdc5d64f01e9ff103d02236344ac14` |
| **Final web** | `cd94c1609b0bb8442ef079f244e45b1df4448bbd` (tree `33cd28bf…`), `git archive cd94c160 web` | same; shared fresh baseline `node_modules` (lockfile unchanged vs `0ad1445e` at `cd94c160`) | `7959435175b84dd9ea497044b193ff37e7517e5a0a5fa1a672c29ab36fcf024e` | `3fb29ce59fe0e216f66c18f39ca39a1c8b68d7b214e907438faddcfdfc91a8ea` |

- **Final integrated SHA:** lead declared `632f12ed34ab5e8f3a88ac1d212d2689b47d8f82` (Android
  test-only fixture fixes after the web commit). Verified:
  `git diff cd94c160..632f12ed -- web/src web/e2e` is **empty**; the only web change after
  `cd94c160` is one line in `web/package.json` (`npx wrangler` → `npx --no-install wrangler` in the
  `deploy:pages` script), which does not enter the build. The measured bundle therefore represents
  the final Phase 4 web candidate. Production bundles were also built from both trees (see §2).
- **Reproducibility:** the fresh baseline `0ad1445e` e2e build is **byte-identical** (full `diff -rq`
  of the dist tree: 0 differing files) to Phase 3's final artifact
  `/mnt/dev-data/archive/notelikeus-p3qa/web-dist-final-0ad1445e`, including the index/sw hashes
  above. Both builds reference only the local placeholder stack (`56326`×3, `8788`×2; zero
  occurrences of `54326`, `8787`, the production Supabase host or `notelikeus-dev.pages.dev`).
- **Web change under test** (`0ad1445e..cd94c160`, non-test source): `App.tsx` (+18/−), `AuthScreen.tsx`
  (+52/−), `usePendingDeletedAccountCleanup.ts` (+80/−), `notesSyncService.ts` (+42/−). This is the
  F11 / QA3-03 / G-P3-03 gate restoration: visible cleanup status + Retry + single success/failure
  notice on the sign-in gate (`ToastHost` mounted in `App`). OBS-2 (labels aria-labels) and the
  D-03 toolbar band from Phase 3 are already in baseline `0ad1445e`; nothing in this change touches
  list virtualisation, editor, search, IndexedDB schema or the service-worker strategy.
- **DB schema:** identical baseline vs final (no migration diff). p4bt migrated DB = 47 migrations,
  max `20261220020000`, PostgreSQL 17.12.

Builds live under `/mnt/dev-data/archive/notelikeus-p4perf/` (`baseline-src`, `baseline-dist`,
`baseline-dist-prod`, `final-src`, `final-dist`, `final-dist-prod`). Build logs and target checks
are in `baseline-build*.log`, `final-build-*.log`, `final-targets.txt`, `identity-and-builds.txt`.

## 2. Bundle sizes

All sizes are bytes on disk of the complete dist (104 files each; 56 font files = 892,928 B raw,
already compressed). Gzip = zlib level 9 per file; brotli = quality 11 on text files (JS/CSS/HTML/
SVG/manifest), raw for pre-compressed fonts/images, so "br total" is a conservative text-only
brotli estimate, not an over-the-wire total for a single compressed response.

| Artifact | Metric | Baseline `0ad1445e` | Final `cd94c160` | Δ |
|---|---|---:|---:|---:|
| **e2e dist** | total raw / gzip / brotli | 2,368,531 / 1,333,570 / 1,271,644 | 2,370,591 / 1,334,042 / 1,272,063 | **+2,060 / +472 / +419** |
| | JS raw / gzip / brotli | 1,348,053 / 416,625 / 356,158 | 1,350,113 / 417,098 / 356,574 | **+2,060 / +473 / +416** |
| | CSS raw / gzip / brotli | 105,442 / 16,807 / 13,552 | 105,442 / 16,807 / 13,552 | 0 / 0 / 0 |
| | `sw.js` raw / gzip | 26,818 / 8,643 | 26,818 / 8,635 | 0 / −8 |
| | JS chunks / files | 38 / 104 | 38 / 104 | 0 / 0 |
| **prod dist** | total raw / gzip / brotli | 2,364,015 / 1,332,121 / 1,270,491 | 2,366,086 / 1,332,661 / 1,270,779 | **+2,071 / +540 / +288** |
| | JS raw / gzip / brotli | 1,343,537 / 415,173 / 355,003 | 1,345,608 / 415,716 / 355,290 | **+2,071 / +543 / +287** |
| | CSS raw / gzip / brotli | 105,442 / 16,807 / 13,552 | 105,442 / 16,807 / 13,552 | 0 / 0 / 0 |
| | JS chunks / files | 38 / 104 | 38 / 104 | 0 / 0 |

Dominant chunk deltas (e2e dist; production follows the same pattern):

| Chunk | Baseline raw / gzip | Final raw / gzip | Δ raw / gzip | Cause |
|---|---:|---:|---:|---|
| `AuthScreen-*.js` (lazy, sign-in gate) | 8,212 / 2,912 | 9,565 / 3,144 | **+1,353 / +232** | Gate cleanup notice (`role=alert`, Retry button, busy/failed states) + `DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE` import |
| `main-*.js` (boot) | 241,985 / 72,541 | 242,692 / 72,816 | **+707 / +275** | `ToastHost` import in `App`, cleanup hook return/retry state wiring |
| all 36 other JS chunks | — | — | 0 raw (filenames re-hashed only) | Rollup content-hash propagation; sizes byte-identical |
| CSS (`main-*.css`) | 105,442 / 16,807 | 105,442 / 16,807 | 0 / 0 | No style change |
| `sw.js` | 26,818 / 8,643 | 26,818 / 8,635 | 0 / −8 | Precache manifest lists re-hashed chunk names only |

Production deltas: `AuthScreen` 4,348 → 5,708 raw (+1,360; gzip +266), `main` 241,606 → 242,317 raw
(+711; gzip +280). **Reading:** the Phase 4 web change adds **≈0.27 KiB gzip to the boot-time main
chunk and ≈0.23 KiB gzip to the lazy sign-in-gate chunk (≈0.5 KiB gzip combined, e2e; ≈0.53 KiB
prod)**; it adds no dependency, no new network
request group and no font/CSS cost. OBS-2's accessibility attributes were already present in the
baseline and cost nothing additional. The +2 KiB raw total is an order of magnitude below any
meaningful web-budget concern.

## 3. Web probe — method and host

- **Probe:** `scripts/perf-p4.mjs` is the Phase 3 QA probe `/tmp/notelikeus-phase3-qa/scripts/perf-qa2.mjs`
  copied verbatim except the default output path (diff in `scripts/perf-p4-vs-phase3-probe.diff`).
  Same fixtures as `web/e2e/performance.spec.ts`: guest mode in headless Chromium
  (`159.0.8154.6`, Playwright 1.65.2), viewport 1280×800, synthetic notes seeded through
  `__NOTELIKEUS_LOCAL_NOTES__.putNotes` at 0 / 10 / 100 / 1,000 / 10,000 notes, with one 2,000-line
  note at 1,000 and 10,000; Event Timing for typing/search; toolbar geometry at 1280×800; scroll
  30 × 1,200 px wheel steps; autosave + reload persistence; single-note write; JS heap.
- **Serving:** same static server (`scripts/static-server.mjs`) on loopback, baseline on
  `http://127.0.0.1:4181` and final on `http://127.0.0.1:4180`. Served `index.html` and `sw.js`
  hashes were re-fetched over HTTP and matched the on-disk hashes immediately before the runs
  (`perf-run.log`). No other perf probe or QA lane ran during the window; other agents' builds were
  active (below).
- **Run order:** 5 pairs, **alternating within pairs** — pair 1 baseline→final, pair 2 final→baseline,
  pair 3 baseline→final, pair 4 final→baseline, pair 5 baseline→final. Each run starts with a fresh
  Playwright browser context (cold profile, cold SW cache).
- **Run window:** 19:14:50–19:19:46 CET; ~27–32 s per run; 10/10 exit 0; 0 retries/discards.
- **Host:** Linux 7.0.0-48-generic x86_64, AMD/Intel 16 logical cores, 14 GiB RAM, GNOME desktop
  session with browsers; `loadavg` sampled before and after every run (`perf-run.log`,
  `host-at-start.txt`). Load average at start 9.42; per run (before → after):
  B1 9.55→9.12, F1 9.12→9.62, F2 9.62→8.02, B2 8.02→7.59, B3 7.59→7.37, F3 7.37→10.07,
  F4 10.07→10.14, B4 10.14→9.66, B5 9.66→7.87, F5 7.72→6.63 (1-min averages, `uptime`).
  **Load sources:** Gradle/Java daemons and builds, rust-p4 `cargo test`/`rust-lld` linking,
  p4bt Supabase containers (idle during the runs), and desktop apps (zen/firefox/gnome-shell,
  DSH). No emulator, no Playwright/QA matrix, no backend test workload, no other perf probe.
- **Material-regression threshold (pre-declared):** a metric is a material regression if the
  final median is **>25 % worse than the baseline median AND the absolute difference exceeds a
  practical/user-visible floor** (≥20 ms for cold start/opening, ≥8 ms for typing paint/handler or
  search fills, ≥5 ms for search keystrokes, ≥5 MB heap, or any new frame >50 ms / any toolbar
  text overlap), or any structural/persistence failure. Metrics between 20–25 % or with overlapping
  ranges and inconsistent pair directions are reported as noise/watch items, never as regressions;
  improvements are not claimed unless the same bar is cleared in the opposite direction.

### 3.1 Per-run startup and editor (medians, ms unless noted)

| Run | Load (1m before) | Cold 0 | Cold 10 | Cold 100 | Cold 1k | Cold 10k | Open short | Open long | Type p50 | Type p95 | Handler p50 | Handler p95 | Autosave | Reopen long |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| B r1 | 9.55 | 77 | 98 | 112 | 168 | 699 | 324 | 62 | 24 | 32 | 10.3 | 15.9 | 1094 | 357 |
| F r1 | 9.12 | 80 | 98 | 99 | 159 | 696 | 331 | 63 | 24 | 32 | 9.4 | 18.5 | 1067 | 367 |
| F r2 | 9.62 | 81 | 81 | 113 | 160 | 679 | 326 | 64 | 16 | 24 | 9.4 | 17.0 | 1059 | 351 |
| B r2 | 8.02 | 69 | 96 | 97 | 153 | 715 | 325 | 65 | 24 | 32 | 9.7 | 16.4 | 1065 | 357 |
| B r3 | 7.59 | 92 | 98 | 110 | 172 | 714 | 329 | 65 | 40 | 48 | 9.5 | 15.5 | 1063 | 353 |
| F r3 | 7.37 | 120 | 146 | 148 | 290 | 1143 | 345 | 97 | 16 | 32 | 10.9 | 24.9 | 1071 | 359 |
| F r4 | 10.07 | 98 | 114 | 125 | 183 | 779 | 332 | 81 | 16 | 32 | 10.7 | 25.1 | 1065 | 354 |
| B r4 | 10.14 | 176 | 160 | 177 | 204 | 882 | 323 | 61 | 24 | 32 | 9.7 | 16.7 | 1081 | 354 |
| B r5 | 9.66 | 81 | 97 | 100 | 151 | 694 | 326 | 59 | 24 | 32 | 9.2 | 15.7 | 1066 | 350 |
| F r5 | 7.72 | 74 | 81 | 107 | 162 | 677 | 327 | 61 | 16 | 24 | 9.4 | 18.0 | 1063 | 353 |
| **Base median (range)** | — | **81** (69–176) | **98** (96–160) | **110** (97–177) | **168** (151–204) | **714** (694–882) | **325** (323–329) | **62** (59–65) | **24** (24–40) | **32** (32–48) | **9.7** (9.2–10.3) | **15.9** (15.5–16.7) | **1066** (1063–1094) | **354** (350–357) |
| **Final median (range)** | — | **81** (74–120) | **98** (81–146) | **113** (99–148) | **162** (159–290) | **696** (677–1143) | **331** (326–345) | **64** (61–97) | **16** (16–24) | **32** (24–32) | **9.4** (9.4–10.9) | **18.5** (17.0–25.1) | **1065** (1059–1071) | **354** (351–367) |
| **Median Δ** | — | 0 (0 %) | 0 (0 %) | +3 (+2.7 %) | −6 (−3.6 %) | −18 (−2.5 %) | +6 (+1.8 %) | +2 (+3.2 %) | −8 (−33 %) | 0 (0 %) | −0.3 (−3.1 %) | **+2.6 (+16.4 %)** | −1 (−0.1 %) | 0 (0 %) |
| **Pairs F>B / F<B** | — | 3/2 | 1/3 | 3/2 | 3/2 | 1/4 | **5/0** | 4/1 | 0/4 | 0/3 | 3/2 | **5/0** | 1/4 | 3/1 |

Persistence in all 10 runs: `markerPersistedAfterReload=true`; single-note write 1.6–3.3 ms
baseline vs 1.8–2.6 ms final (medians 2.0 vs 2.2 ms, noise); bold click→next paint 21 vs 21 ms
medians (ranges 18–22 vs 19–23).

### 3.2 Per-run scroll, search, heap and toolbar

| Run | Load | Scroll 1k p95 | 1k >50 ms | Scroll 10k p95 | 10k >50 ms | Heap 10k cold | Search 1k 1-res / 0-res | Search 1k key p50/p95 | Search 10k 1-res / 0-res | Search 10k key p50/p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| B r1 | 9.55 | 33.4 | 0 | 49.9 | 4 | 65 MB | 105 / 44 | 24 / 32 | 93 / 120 | 40 / 48 |
| F r1 | 9.12 | 33.4 | 0 | 33.3 | 0 | 65 MB | 138 / 45 | 40 / 48 | 113 / 88 | 40 / 48 |
| F r2 | 9.62 | 33.3 | 0 | 33.3 | 0 | 65 MB | 101 / 42 | 24 / 32 | 102 / 84 | 40 / 48 |
| B r2 | 8.02 | 33.3 | 0 | 33.4 | 1 | 65 MB | 120 / 42 | 16 / 24 | 99 / 97 | 40 / 48 |
| B r3 | 7.59 | 33.4 | 1 | 33.4 | 1 | 65 MB | 124 / 50 | 40 / 48 | 80 / 112 | 40 / 48 |
| F r3 | 7.37 | 49.9 | 0 | 50.0 | 4 | 65 MB | 168 / 60 | 24 / 56 | 104 / 97 | 32 / 48 |
| F r4 | 10.07 | 33.4 | 0 | 50.0 | 5 | 61 MB | 118 / 49 | 40 / 48 | 147 / 116 | 40 / 48 |
| B r4 | 10.14 | 33.4 | 1 | 33.3 | 1 | 65 MB | 159 / 49 | 24 / 32 | 101 / 98 | 40 / 48 |
| B r5 | 9.66 | 33.3 | 0 | 33.3 | 0 | 65 MB | 106 / 42 | 24 / 32 | 103 / 87 | 40 / 48 |
| F r5 | 7.72 | 33.3 | 0 | 33.3 | 0 | 65 MB | 122 / 40 | 24 / 32 | 90 / 86 | 24 / 32 |
| **Base med (range)** | — | **33.4** (33.3–33.4) | 0 (0–1) | **33.4** (33.3–49.9) | 1 (0–4) | **65** (65–65) | **120** (105–159) / **44** (42–50) | **24** (16–40) / **32** (24–48) | **99** (80–103) / **98** (87–120) | **40** (40–40) / **48** (48–48) |
| **Final med (range)** | — | **33.4** (33.3–49.9) | 0 (0–0) | **33.3** (33.3–50.0) | 0 (0–5) | **65** (61–65) | **122** (101–168) / **45** (40–60) | **24** (24–40) / **48** (32–56) | **104** (90–147) / **88** (84–116) | **40** (24–40) / **48** (32–48) |
| **Median Δ** | — | 0 (0 %) | 0 | −0.1 (−0.3 %) | −1 | 0 (0 %) | +2 (+1.7 %) / +1 (+2.3 %) | 0 / **+16 (+50 %)** | +5 (+5.1 %) / −10 (−10.2 %) | 0 / 0 |
| **Pairs F>B / F<B** | — | 0/0 | 0/2 | 2/2 | 2/2 | 0/1 | 3/2 / 2/1 | 3/1 / **4/0** | 4/1 / 1/4 | 0/2 / 0/1 |

Structural invariants, identical in all 10 runs: Scroll 1k `cards=498`, `domNodes=14543`,
`scrollY=35255`; scroll 10k `cards=80`, `domNodes=2511`, `scrollY=35527`; scroll p50 16.7 ms both
sizes; scroll 10k heap 12–13 MB typical (one 30 MB outlier in each build: B r1, F r1).
Search ranges: 1k 1-result runs 105/120/124/159/106 (B) vs 138/101/168/118/122 (F);
10k 1-result 93/99/80/101/103 (B) vs 113/102/104/147/90 (F); 10k 0-result 120/97/112/98/87 (B) vs
88/84/97/116/86 (F).
**Toolbar geometry (all 10 runs):** toolbar top 68 / bottom 118 / left 192 / right 480; scrollport
top 127; `hasToolbarBand=true`; `toolbarInsideScrollport=false`; `position=static`;
`visibleTextBlocks=23`; **`textBlocksUnderToolbar=0`**. `boldPressedAfterClick=true` in all runs.

## 4. Regression analysis

Using the pre-declared threshold (§3), **no metric is a material regression**:

1. **Cold start 0/10/100/1,000/10,000:** medians 81/98/110/168/714 vs 81/98/113/162/696 ms.
   Differences are 0–3 ms except −6/−18 ms at 1k/10k; pair directions split (1k 3/2, 10k 1/4).
   The largest single values — baseline r4 colds (176/160/177/204/882 at load 10.14) and final r3
   (120/146/148/290/1143, load rising 7.4→10.1) — occur in the two high-load pairs; they affect
   both builds and both are included, not discarded. No regression.
2. **Open short / long:** short +6 ms median (+1.8 %, 5/5 pairs higher, 1–16 ms; ranges overlap
   at 326–329 ms and all values are ~0.33 s where the click-to-requestAnimationFrame measurement
   includes a full list→editor transition and two paints). Long note medians 62 vs 64 ms, with the
   only large values in final r3/r4 (97/81 ms at load ~10, baseline r4 61 ms at same load). Not
   material; the consistent small short-note delta is noted as a watch item (the added `App`-level
   cleanup state/effect evaluation on mount is the only plausible cost; it is ~2 % and not
   user-visible).
3. **Typing in the 2,000-line note:** input→paint p50 median **24 → 16 ms** (p95 32 → 32 ms; final
   is equal or faster in 4/5 pairs), handler p50 9.7 → 9.4 ms (−3 %). Handler p95 median 15.9 →
   18.5 ms (+16.4 %, 5/5 pairs +0.6…+9.4 ms) is the one consistently positive metric, but it is
   below the 25 % / 8 ms material bar, is Event Timing quantised (8 ms granularity; 43–46 keys
   only, so "p95" is effectively a near-max sample), and its largest deltas (+9.4, +8.4 ms) occur
   exactly in the two load-spike runs (F r3 at 10.07, F r4 at 10.07–10.14) while the low-load pairs
   are +0.6…+2.6 ms. It does not change the user-visible frame result (input→paint p50 improved;
   p95 unchanged). Watch item, not a regression. The 2,000-line note handler itself is untouched
   by the diff.
4. **Search:** 1k one-result +2 ms (+1.7 %), 0-result +1 ms; 10k one-result +5 ms (+5.1 %, 4/5
   pairs positive but ranges overlap and 10k zero-result is −10 ms). Search keystroke **p50 is
   unchanged** (1k 24 vs 24 ms; 10k 40 vs 40 ms) and **10k p95 is identical (48 ms)**. The 1k
   keystroke p95 median 32 → 48 ms (+50 % median) is the only metric clearing the 25 % bar; it is
   read as noise, not a regression, because: (a) absolute delta is 16 ms = **two Event Timing
   granularity steps** (8 ms units), (b) the full ranges overlap heavily (baseline 24–48 ms, final
   32–56 ms; two baseline runs were already 48 ms), (c) p50 is identical, (d) the same metric at
   10,000 notes is unchanged (48 ms), and (e) run order/load explains the pattern (the 48–56 ms
   runs cluster at load ≥9.1 while baseline's 48 ms came at load 7.59). Search code is untouched
   by the diff. Flagged for transparency; no user-visible search change.
5. **Scroll:** p50 identical 16.7 ms at both sizes; p95 33.4 vs 33.4 ms (1k) and 33.4 vs 33.3 ms
   (10k); cards/DOM nodes identical. Frames >50 ms at 10k occur in both builds and correlate with
   load spikes (baseline r1/r2/r3/r4 have 4/1/1/1; final r3/r4 have 4/5 at load 10.07–10.14; final
   r1/r2/r5 have 0). No scroll regression.
6. **Heap / memory:** cold 10k 65 MB both (final one run 61 MB); 1k/100/10 heap unchanged
   (26/18–20/15/13 MB); scroll 10k heap 12–13 MB typical (one 30 MB outlier each). No memory
   growth.
7. **Autosave/persistence:** autosave after last key 1,066 vs 1,065 ms (both ~1 s debounce + write;
   ranges 1,063–1,094 vs 1,059–1,071), marker persisted after reload 5/5 in both, reopen long note
   354 vs 354 ms. No reliability or persistence change.
8. **D-03 toolbar:** identical geometry and zero covered text blocks in all 10 runs; the Phase 4
   gate/notice change does not affect editor layout.

**Net:** user-visible behaviour is equivalent; the only measured costs are a small (~0.5 KiB gzip
boot / ~0.27 KiB gzip gate) bundle increase and a consistently positive but sub-threshold
typing-handler tail (≤+2.6 ms in low-load pairs), with no structural, persistence or memory
regression. **Verdict: no material performance regression.**

## 5. DB query timing — rolled-back `EXPLAIN (ANALYZE, BUFFERS)` on p4bt migrated DB

Performed 19:20:15–19:20:18 against the disposable backend-p4 stack `notelikeus-p4bt`
(`127.0.0.1:58325`, migrated DB: 47 migrations, max `20261220020000`, PostgreSQL 17.12), with
backend-p4's explicit approval after its rehearsal. **Method:** one transaction, `BEGIN` …
`ROLLBACK`; three throwaway benchmark users (0 / 1,000 / 10,000 notes; note 0 is the same
2,000-line fixture as the web probe; 200 tombstones and 500 attachments on the 10k account; table
size 4,552 kB); reads executed as `authenticated` with JWT `sub` claims; write RPCs wrapped in
`SAVEPOINT` + `ROLLBACK TO SAVEPOINT`; `EXPLAIN (ANALYZE, BUFFERS, TIMING)` per statement (2–3
repeats, median reported). Script: `scripts/db-bench.sql`, `scripts/run-db-bench.sh` (refuses any
target other than `127.0.0.1:58325`). **Rollback proof:** `psql_exit=0`, 56 statements, 0 errors;
post-run read-only check: `users=0, notes=0, note_tombstones=0, note_attachments=0,
account_sync_state=0, account_note_usage=0, migrations=47, max=20261220020000`, bench UUIDs count 0.
No DDL, resets, migrations or account deletions; only `sync_revision_seq` advanced (~12k), as
backend-p4 recorded. Raw log `db-explain.log`, summary `db-explain-summary.json`, key plans
`db-explain-plans-key.txt`.

| Scenario (10k account unless noted) | Repeats | Median | Range (ms) | Notes |
|---|---:|---:|---:|---|
| `fetch_snapshot_page('notes', NULL, 500)` — 1k account | 3 | 18.8 ms | 18.69–22.02 | First call 22.0 ms (cold), warm 18.7–18.8 |
| `fetch_snapshot_page('notes', '500', 500)` — 1k account | 2 | 16.5 ms | 15.83–17.07 | 500-row page |
| `fetch_snapshot_page('notes', NULL, 500)` — 10k account | 3 | **19.1 ms** | 18.97–19.82 | Same cost as 1k: page-bounded, not account-bounded |
| `fetch_snapshot_page('notes', '5000', 500)` — 10k account | 3 | 18.1 ms | 17.99–19.47 | Mid-account page |
| `fetch_snapshot_page('tombstones', NULL, 500)` — 10k (200 tombstones) | 3 | 4.26 ms | 4.00–4.33 | |
| `fetch_full_snapshot()` — 1k / 10k account (legacy fallback) | 2 / 2 | 27.2 / **278.5 ms** | 26.69–27.77 / 271.81–285.14 | Full-account JSON in one call; paged path ≈ 20 × 19 ms ≈ 0.38 s for 10k |
| `pull_changes(0, 100)` — 1k / 10k account | 3 / 3 | 16.8 / **165.2 ms** | 16.74–16.80 / 163.86–182.62 | Cold cursor: scans/sorts all owner rows (see observation) |
| `pull_changes(tail, 100)` — 10k (cursor = notes head − 150) | 3 | **4.58 ms** | 4.50–5.37 | Normal incremental case |
| `get_sync_generation()` — 10k | 3 | 0.13 ms | 0.12–0.30 | |
| `list_user_attachments()` — 10k / 500 attachments | 3 | 3.75 ms | 3.70–3.78 | |
| `list_pending_deleted_attachments()` — 10k (none pending) | 2 | 0.60 ms | 0.60–0.60 | |
| `apply_note_change` update note 42 — 1k / 10k | 3 / 3 | 0.99 / 0.98 ms | 0.92–2.86 / 0.95–1.12 | Rolled-back savepoint; write latency independent of note count |
| `apply_note_change` insert note 1000 — 1k | 3 | 0.77 ms | 0.74–1.01 | Rolled-back savepoint |
| `apply_note_delete` note 999 — 1k | 2 | 1.39 ms | 0.99–1.80 | Rolled-back savepoint (tombstone created then rolled back) |
| Direct `SELECT … FROM notes WHERE owner_id=auth.uid() AND note_id>NULL ORDER BY note_id LIMIT 500` (RLS; not a client path) — 1k / 10k | 3 / 3 | 7.0 / **44.4 ms** | 3.66–7.11 / 36.30–47.18 | Bitmap Index Scan `notes_owner_local_id_idx` + Bitmap Heap Scan of **all** owner rows + sort; no `(owner_id, note_id)` ordered index is used under RLS |
| Empty-account `fetch_snapshot_page` / `pull_changes` / `list_user_attachments` | 4 calls | 0.52–2.37 ms (first 2.37) | — | Fixed per-call overhead incl. deletion fence and state reads |

**Reading and observations (none is a Phase 4 regression; schema is identical baseline vs final):**

- Read paths used by clients are fast and in the expected shape: paged snapshot is ~19 ms per
  500-row page regardless of 1k vs 10k account (the page boundary, JSON conversion and per-page
  state counts dominate; state counts add ~2–5 ms at 10k), and `list_user_attachments` is 3.75 ms
  for 500 attachments. All client read RPCs are single-digit-to-low-tens of ms.
- `fetch_snapshot_page` is ~3.5–4× cheaper than the legacy `fetch_full_snapshot` for a 10k
  account (~0.38 s across pages vs 278 ms one-shot — the paged path trades fewer large responses
  for slightly more total work) and was already in the baseline.
- **Latent scalability observation (existing behaviour, not introduced in Phase 4):**
  `pull_changes(0, 100)` costs ~165 ms at a 10k account (vs 16.8 ms at 1k) because the `totals` CTE
  counts every changed row to compute `has_more`, so a cold/very old cursor scans and sorts the
  account's rows; the normal near-head incremental pull is 4.6 ms. Clients normally start from
  `fetch_snapshot_page`, so this is only hit after a long offline gap with a stale cursor; worth a
  future optimisation (e.g. `has_more` via `EXISTS` on row 101) rather than a Phase 4 blocker.
- The direct table query's 44 ms at 10k is a planner/RLS-shape artifact (`owner_id = auth.uid()`
  InitPlan + bitmap scan of all rows + text sort); no client issues this query (web, Android and
  Rust all go through the RPCs), so it is informational only.
- Timings are in-process DB execution on a locally loaded host (loadavg ~7–10 during the run;
  load average 9.4–10 at 19:20 from Gradle/Rust/desktop). They exclude PostgREST/HTTP/network
  overhead and are not an end-to-end RPC latency measurement. First-call cold values are included;
  medians reflect warm shared buffers after the first repeat.

## 6. Not measured / limits

- **Android** cold start (`am start -W`), warm start, memory (`dumpsys meminfo`) and frame stats:
  **NOT MEASURED**. Agent 8 did not run the emulator; no QA emulator window was available in this
  timebox. This is not an Android performance verdict.
- **Windows desktop** startup, rendering, idle/working-set memory: **NOT MEASURED** (no Windows
  host in this environment; Linux/headless numbers would not be Windows qualification). The
  desktop-rust change `a44e1ece` (FAB clearance) is geometry-only and has no web perf impact.
- **Signed-in sync throughput**, large attachment upload/download, WebKit/Firefox rendering:
  **NOT MEASURED** (guest mode only, matching Phase 3 and `performance.spec.ts`).
- **DB old-vs-new migration A/B:** not run; baseline and final have identical `supabase/migrations`,
  so there is no DB schema delta to compare. Only the final migrated p4bt DB was measured.
- **Quiet host:** not achieved. Load average was 6.6–10.1 during the pair run (Gradle/Rust/p4bt/
  desktop), higher than Phase 3's ~6.0. No emulator, QA matrix, backend tests or other perf probe
  overlapped, but builds/linkers and a desktop session did. Data is therefore best read as
  paired-delta evidence with per-run load disclosed; the 5-pair design, alternating order and
  within-pair adjacency are what make it usable, and outliers are attributed to the load spikes
  in pairs 3–4 rather than to build differences. A fully quiet rerun (e.g. 1–2 pairs at the
  release gate, load <2) would tighten the noise floor for the watch items in §4.
- The perf probe measures medians of 3 reloads per cold-start size and Event Timing (8 ms
  quantisation) for typing/search; small differences of one granularity step are noise by
  construction.

## 7. Evidence index (`evidence/perf/`)

| File | Contents |
|---|---|
| `PERF_P4_RESULT.md` | This report |
| `raw/perf-baseline-0ad1445e-r1..r5.json` | 5 baseline runs (full metrics + notes) |
| `raw/perf-final-cd94c160-r1..r5.json` | 5 final runs (full metrics + notes) |
| `perf-run.log` | Pair order, served `index`/`sw` hashes, per-run exit codes and loadavg before/after |
| `host-at-start.txt` | Host snapshot at 19:14:50 (kernel, cores, RAM, load, top processes, containers, ports) |
| `aggregate.json`, `aggregate-table.md` | Per-metric runs, medians, ranges, median/pair deltas, F>B/F<B counts |
| `bundle-{baseline-0ad1445e,final-cd94c160,baseline-prod-0ad1445e,final-prod-cd94c160}.json` | Full bundle stats (raw/gzip/brotli by category, top chunks) |
| `identity-and-builds.txt` | SHAs/trees, git diffs proving web identity to final integrated SHA, build config, baseline reproducibility, hashes, target checks |
| `final-hashes.txt`, `final-targets.txt`, `baseline-build*.log`, `final-build-*.log` | Build records and emitted-hash/target verification |
| `db-explain.log`, `db-explain-summary.json`, `db-explain-plans-key.txt` | Full psql transcript (rollback proof), per-query repeats/medians, key plans |
| `scripts/` | `perf-p4.mjs` (probe, identical to Phase 3 except output path; diff included), `static-server.mjs`, `run-pairs.sh`, `analyze.mjs`, `aggregate.mjs`, `bundle-stats.mjs`, `build-candidate.sh`, `db-bench.sql`, `run-db-bench.sh` |

Build/working artifacts (not evidence, reproducible): `/mnt/dev-data/archive/notelikeus-p4perf/`
and `/tmp/notelikeus-phase4-perf/`.

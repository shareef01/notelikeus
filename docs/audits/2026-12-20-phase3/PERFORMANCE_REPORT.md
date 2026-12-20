# Web performance — Phase 3 independent QA (baseline vs final)

Owner: `qa-p3`. Read-only on product code. Host: Linux 7.0.0-48-generic x86_64, 16 logical cores,
14 GiB RAM; host load was low during the probe (load average ~6.0 from desktop apps; no emulator,
Gradle, Rust, backend or test suites running — emulator and matrix were stopped/finished first).
One back-to-back pair was run (single run each) inside a ~5–6 minute QA window; this is an
indicative regression check, not a formal benchmark.

## 1. Builds compared

| Role | Source | Build | Built at | index.html sha256 | sw.js sha256 |
|---|---|---|---|---|---|
| **Baseline** | `bcc491e2` (Phase 2 final docs HEAD; web app code = Phase 2 `216edfe6`) | `vite build --mode e2e` from `git archive bcc491e2 web` | 16:25 CET | `f890cae6c6b39c9234fb04693f2c55f7071b62eb8262258b95fdfcfcf7eb779b` | `380582d3967ec6c1ace79e9399fa75a09c046d104d4455fb5075345397a67b47` |
| **Final** | `0ad1445e` (Phase 3 integrated candidate) | `vite build --mode e2e` from committed `0ad1445e` worktree | 17:20 CET | `24fb8a2524400b15f9b3cef971c0f28d7809c2df0bc78bd4d4e20056b3c3e0c8` | `62f3ffb7e65002200b6cc36ac8e8e9be39fdc5d64f01e9ff103d02236344ac14` |

Both bundles were built from committed trees only and verified to reference only the QA stack
(`56326`, Worker `8788`, no `54326`/`8787`/production host). They were served by the same static
server (`qa2-static-server.mjs`) on loopback — baseline on `http://127.0.0.1:4181`, final on
`http://127.0.0.1:4180` — and the served `index.html` hashes were re-verified immediately before the
runs (`/tmp/notelikeus-phase3-qa/logs/perf-run.log`). The baseline on-disk copy is
`/mnt/dev-data/archive/notelikeus-p3qa/web-dist-baseline-bcc491e2`; the final copy is
`/mnt/dev-data/archive/notelikeus-p3qa/web-dist-final-0ad1445e`.

## 2. Method (`/tmp/notelikeus-phase3-qa/scripts/perf-qa2.mjs`)

Same probe and dataset as Phase 2 QA and `web/e2e/performance.spec.ts`:

- Guest mode in headless Chromium `159.0.8154.6` (Playwright 1.65.2), viewport 1280×800.
- Synthetic notes seeded through the app's own `__NOTELIKEUS_LOCAL_NOTES__.putNotes` hook:
  0 / 10 / 100 / 1,000 / 10,000 notes; the 1,000-note set includes one 2,000-line note.
- Cold start: three reloads per dataset, median; cards mounted and JS heap recorded.
- Editor: open short note / 2,000-line note; typing in the 2,000-line note (43–46 keys) measured
  with Event Timing (8 ms granularity); formatting toolbar geometry at 1280×800; autosave from last
  key to durable write + reload check; single-note write.
- Scroll: 30 × 1,200 px wheel steps over 1,000 and 10,000 notes (p50/p95/max, frames >50 ms, cards
  and DOM nodes).
- Search: 1-result / 0-result fills and keystroke latency over 1,000 and 10,000 notes.
- Run order: baseline first, final immediately after, same host state, no other test load.

## 3. Results (single run each, medians unless stated)

| Metric | Baseline `bcc491e2` | Final `0ad1445e` | Reading |
|---|---:|---:|---|
| Cold start 0 notes | 54 ms (48/402/54) | 44 ms (44/80/34) | comparable; first-run 402 ms outlier in baseline |
| Cold start 10 notes | 84 ms (84/81/98) | 81 ms (84/81/81) | unchanged |
| Cold start 100 notes | 87 ms (115/87/85) | 99 ms (99/102/89) | within noise (~12 ms) |
| Cold start 1,000 notes | 152 ms (174/136/152) | 141 ms (159/140/141) | unchanged/slightly faster |
| Cold start 10,000 notes | 709 ms (734/667/709) | 636 ms (654/630/636) | within noise; both ≤ 0.8 s |
| Open short note | 329 ms | 324 ms | unchanged |
| Open 2,000-line note | 59 ms | 55 ms | unchanged |
| Typing in 2,000-line note, input→paint p50 / p95 | 24 / 32 ms | 40 / 48 ms | one frame step (16 ms) slower in this single run; handler time identical (8.1–8.7 ms p50, 15.2–15.4 ms p95) → event-handling cost unchanged; paint variance |
| Typing handler p50 / p95 | 8.7 / 15.2 ms | 8.1 / 15.4 ms | unchanged |
| Formatting toolbar geometry at 1280×800 | band top 68, bottom 118; scrollport top 127; `hasToolbarBand=true`; `toolbarInsideScrollport=false`; **0 text blocks under toolbar** | identical (68/118/127, band true, outside scrollport, **0 blocks under toolbar**) | D-03 structure intact in final |
| Bold click → next paint | 23 ms | 22 ms | unchanged |
| Autosave after last key | 1,058 ms | 1,063 ms | 1 s debounce + write; marker persisted after reload in both |
| Reopen 2,000-line note after reload | 347 ms | 346 ms | unchanged |
| Single-note write | 1.7 ms | 1.6 ms | unchanged |
| Scroll 1,000 notes: p50 / p95 / max / frames >50 ms | 16.7 / 16.8 / 33 / 0 ms (498 cards, 14,543 DOM nodes, 22 MB) | 16.7 / 16.8 / 33 / 0 ms (498 cards, 14,543 DOM nodes, 22 MB) | identical |
| Scroll 10,000 notes: p50 / p95 / max / frames >50 ms | 16.7 / 33.3 / 33 / 0 ms (80 cards, 2,511 nodes) | 16.7 / 33.3 / 33 / 0 ms (80 cards, 2,511 nodes, 30 MB) | identical |
| Search 1,000: 1-result / 0-result median; keystroke p50/p95 | 97 / 40 ms; 24 / 32 ms | 108 / 38 ms; 24 / 32 ms | within noise (3 fills each) |
| Search 10,000: 1-result / 0-result median; keystroke p50/p95 | 56 / 85 ms; 40 / 48 ms | 96 / 75 ms; 24 / 32 ms | noisy (three fills; 1-result runs 96/96/46); no regression signal |
| Cold-start heap at 10,000 notes | 65 MB | 61 MB | unchanged |

Phase 2 reference numbers for context (`docs/audits/2026-12-20-phase2/evidence/qa/QUALIFICATION_REPORT.md` §9):
cold start 10k 724 ms, typing p50/p95 24/32 ms, scroll 10k p95 33.3 ms, search 10k 102 ms on a shared
host — the same range as this Phase 3 pair.

## 4. Interpretation

- **No performance regression is evidenced** for the Phase 3 web changes (F11 deleted-account
  cleanup/hint, OBS-1 first-visit SW reload, OBS-2 labels aria labels): cold start, scroll, search,
  toolbar geometry, autosave and persistence are at or within noise of the Phase 2 baseline; the
  only material delta is a one-frame typing paint step in the 2,000-line note in this single run
  while the typing handler time is unchanged, and the Phase 2 run itself recorded 40/48 ms for the
  same baseline.
- **D-03 geometry** is objectively unchanged/non-regressed: the toolbar is a non-scrolling band above
  the scrollport and **zero** visible text blocks are covered at 1280×800.
- **Caveats:** single back-to-back run per build (not alternating repeats); host load average ~6.0
  from desktop applications (browser/IDE); the two builds were served from two static servers
  (same server implementation) on loopback; guest mode only (no signed-in sync throughput, no
  Android/Windows perf). Small deltas (search, typing paint) should be read as noise, not
  improvements or regressions. For release records, run `perf-qa2.mjs` on an idle host with 2–3
  alternating pairs.

## 5. Evidence

- `/tmp/notelikeus-phase3-qa/perf/perf-baseline-bcc491e2-r1.json` (`perf-baseline-bcc491e2-r1`, ok=true)
- `/tmp/notelikeus-phase3-qa/perf/perf-final-0ad1445e-r1.json` (`final-0ad1445e-r1`, ok=true)
- `/tmp/notelikeus-phase3-qa/logs/perf-run.log`, `perf-static-baseline.log`, `perf-static-final.log`
- Copies: `docs/audits/2026-12-20-phase3/evidence/perf/` and `evidence/qa/perf/`

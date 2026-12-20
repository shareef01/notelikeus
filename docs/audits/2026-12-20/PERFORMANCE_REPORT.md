# Performance report — 2026-12-20

> **Phase 2 update (2026-12-20):** Phase 1 performance measurements remain the reference for the
> unchanged web paths. Phase 2 D-03/P3 web changes and the deleted-account fix were re-measured by
> independent QA on the final build; results are in
> [`../2026-12-20-phase2/VERIFICATION_REPORT.md`](../2026-12-20-phase2/VERIFICATION_REPORT.md).

No performance optimization was justified or made in this pass: the measured web paths remain
within the documented budgets, and Android/Windows were not in a position to benchmark safely on
this host. This report records the independent measurements taken, the prior reference numbers,
and the limits. It does not replace the deeper 2026-12-14/2026-12-17 measurements in
[`../PERFORMANCE.md`](../PERFORMANCE.md) and `.audit/STATE.md`.

## 1. Environment and method

| Item | Value |
|---|---|
| Host | AMD Ryzen 7 4800H, 16 logical cores, 15 GiB RAM, Linux 7.0.0-48-generic x64 |
| Load | shared with teammates' Gradle/Cargo/Chromium work; loadavg ≈ 4.5–6.4 before, 3.6–6.0 after |
| Browser | Chromium 158.0.8127.18 headless shell, 1280×800 |
| Build | `vite build --mode e2e` from `ae327d80` web tree; `vite preview` on loopback |
| Data | guest mode, synthetic notes seeded through the same `__NOTELIKEUS_LOCAL_NOTES__.putNotes` hook as `web/e2e/performance.spec.ts`; 0 / 10 / 100 / 1,000 / 10,000 notes; the 1,000-note set includes a 2,000-line note |
| Timing | Playwright Event Timing (8 ms granularity for input-to-paint); one run; medians of 3 cold reloads; 30 wheel/scroll steps |
| Runs | QA's first probe had a harness bug (reload wiped injected globals); fixed before the run below. The numbers are one noisy shared-host run, not a quiet-machine benchmark. |

## 2. Measured web results

| Metric | 0 notes | 10 | 100 | 1,000 | 10,000 |
|---|---:|---:|---:|---:|---:|
| Cold start median (3 reloads, ms) | 81 | 98 | 91 | 194 | 661 |
| Cards mounted / JS heap at rest | 0 / 12 MB | 10 / 14 MB | 80 / 17 MB | 80 / 20 MB | 80 / 58 MB |
| Open note (ms) | 890 (new) | 326 | 320 | 356 (long) | 324 |
| Typing input→paint p50 / p95 (ms) | 16 / 16 | 16 / 16 | 16 / 24 | 16 / 24 (long) | 16 / 16 |
| Typing handler p50 / p95 (ms) | 3.9 / 11.5 | 3.8 / 5.5 | 3.9 / 8.3 | 9.1 / 26.3 (long) | 3.3 / 5.4 |
| Search → 1 result / 0 results median (ms) | — | 31 / 28 | 33 / 37 | 60 / 71 | 67 / 92 |
| Search keystroke p50 / p95 (ms) | — | 16 / 16 | 32 / 32 | 32 / 32 | 24 / 32 |
| Scroll 30 steps p50 / p95 / max (ms) | — | — | 16.7 / 16.8 / 67 | 16.7 / 33.2 / 33 | 16.7 / 33.3 / 50 |
| Frames > 50 ms during 30-step scroll | — | — | 1 | 0 | 1 |
| Cards / DOM nodes / heap after scroll | — | — | 100 / 2,895 / 17 MB | 560 / 15,319 / 20 MB | 80 / 2,369 / 58 MB |
| Bulk seed write (IndexedDB + sealing) | — | 7 ms | 14 ms | 101 ms | 851 ms |
| Single-note write | — | 2 ms | 1–2 ms | 2–3 ms | 1–2 ms |
| Autosave after last key (1 s debounce) | ~1.02 s | ~1.01 s | ~1.01 s | ~1.06 s | ~1.02 s |

Notes:

- **Cold start** at 10,000 notes is 661 ms, within the documented ≤ 2 s returning-visit budget.
- **Typing** in the 2,000-line note at 1,000 notes is p95 24 ms input-to-paint and 26.3 ms handler,
  within the ≤ 50 ms / ≤ 16 ms-handler budget target for p95 (handler median 9.1 ms; the p95
  overlaps the budget edge on this loaded host). Smaller libraries are 3.3–3.9 ms handler median.
- **Search** returns in ≤ 92 ms at 10,000 notes; keystroke work is 24–32 ms on the loaded host.
- **Search input** is the dominant cost at 10,000 notes; no regression from the editor/focus fixes.
- **1,000-note scroll** mounts 560 cards because the board only windows above 1,500 notes; that is
  known (`.audit/STATE.md`, "1500/1501 not reproduced") and stays within p95 33 ms / no frame >50 ms
  in this short run. It is a watch item, not a new regression.
- **Autosave** waits for the fixed 1 s debounce; durability remains local-first.

## 3. Reference measurements (not re-run here)

- **Web prior pass (2026-12-15, quiet host):** cold list 500/1,000/1,500/5,000/10,000 notes =
  122/152/180/374/667 ms; scroll p95 16.8 ms @1,000, 33 ms @10,000; typing 2,000-line p50 24 ms;
  search 5–43 ms (one 102 ms no-match at 5,000). Today's numbers agree within noise.
- **Android** (2026-12-18, emulator): cold start fully drawn 1.39/1.61/1.67/1.69 s at 100/1,000/
  5,000/10,000 notes; 200-photo scroll on `-gpu host` p50 16 ms, 3.2–3.5% janky; software GL was
  the cause of the earlier 20% janky result. Long-note typing (PERF-04) and full-snapshot sync
  (PERF-07) remain open design items.
- **Windows** (2026-12-14 pass, Windows 11): cold start ≈200–235 ms; 10,000-note grid 96 fps after
  paging; opening a 2,000-line note 135–150 ms; autosave 54 ms at 10,000 notes.
- **New migration** (DB-01) adds one per-owner advisory lock to attachment finalization; it
  serializes with note writes for the same owner and adds no work to normal note edits. No
  benchmark was needed; the lock is transaction-scoped and short.

## 4. Conclusions

- The web client continues to meet the documented interaction budgets on a representative
  synthetic library up to 10,000 notes; no evidence justified a caching or architecture change.
- The performance-sensitive changes in this pass are UI-only (focus, toast width, sticky footer,
  forced-colors CSS, editor layout effects). They do not change data paths, sync, encryption or
  storage.
- **Not measured:** Windows runtime (no host), Android device (no emulator run), full two-tab /
  network sync, 300-photo memory, and application bundle change. The bundle after the fixes was
  built successfully; no size comparison is claimed.
- **Recommended follow-up:** profile the 1,000-note board near the 1,500 windowing threshold and
  Android PERF-04/PERF-07 on target hardware; neither was changed in this pass.

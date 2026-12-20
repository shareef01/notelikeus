# Phase 4 performance and bundle comparison

**Owner:** Agent 8 (`perf-p4`). **Full report:** [`evidence/perf/PERF_P4_RESULT.md`](evidence/perf/PERF_P4_RESULT.md)
+ raw JSONs/logs/scripts/DB transcript (408 KB). **Verdict: no material performance regression.**

- **Baseline:** `0ad1445e453a8171ca02e559c5db320ba8d6bca9` (fresh build from `git archive` + `npm ci`,
  byte-identical to Phase 3 final artifact: index `24fb8a25…`, sw `62f3ffb7…`).
- **Final web:** `cd94c1609b0bb8442ef079f244e45b1df4448bbd`; **integrated final SHA**
  `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (`git diff cd94c160..530ef2a5 -- web/src web/e2e` empty;
  only `web/package.json` deploy-script line differs). Final e2e index `79594351…`, sw `3fb29ce5…`.
- **Method:** 5 alternating pairs (B→F, F→B, B→F, F→B, B→F), 10/10 runs exit 0, 19:14:50–19:19:46
  CET, fresh browser context each run, served index/sw hashes verified over HTTP. **Host was not
  quiet** (loadavg 6.6–10.1/run: Gradle/Java, Rust link/test, idle p4bt containers, desktop apps; no
  emulator/QA/backend tests/other probe). No runs discarded; pairs 3–4 hit a load spike affecting
  both builds; per-run load recorded.

## Key medians (base → final)

| Metric | Baseline | Final |
|---|---:|---:|
| Cold start 0/10/100/1k/10k notes | 81/98/110/168/714 ms | 81/98/113/162/696 ms |
| Open short / 2,000-line note | 325 / 62 ms | 331 / 64 ms (+6 ms, +1.8%, sub-threshold) |
| Typing 2k-line input→paint p50 / p95 | 24 / 32 ms | 16 / 32 ms |
| Typing handler p50 / p95 | 9.7 / 15.9 ms | 9.4 / 18.5 ms (+16.4% p95, 5/5 pairs, +0.6–2.6 ms; watch item, Event Timing 8 ms quantization) |
| Autosave / marker persisted | 1066 ms / 5-of-5 | 1065 ms / 5-of-5 |
| Reopen long note | 354 ms | 354 ms |
| Scroll p50 / 10k p95 | 16.7 / 33.4 ms | 16.7 / 33.3 ms (80 cards, 2,511 DOM nodes both) |
| Cold-start heap @10k | 65 MB | 65 MB |
| D-03 toolbar (all 10 runs) | band 68/118, scrollport 127, outside scrollport, 0 text blocks under | identical |

Search is noisy but unchanged in p50 and at 10k (1k keystroke p95 32→48 ms = two 8 ms Event Timing
steps, overlapping ranges; 10k p95 identical 48 ms) — flagged, not material. Material bar was >25%
median plus an absolute/user-visible floor; nothing met it.

## Bundle sizes

- e2e total 2,368,531 → 2,370,591 B raw (**+2,060 B; +472 B gzip; +419 B brotli**); production total
  **+2,071 B raw (+540 B gzip)**.
- Only two chunks change: `AuthScreen` 8,212→9,565 B raw (+232 B e2e gzip; gate notice/Retry) and
  `main` 241,985→242,692 B raw (+275 B e2e gzip; `ToastHost`/cleanup wiring). CSS, fonts and 36 other
  JS chunks unchanged; no dependency or chunk-count change.

## DB read-path timing (rolled back; final migrated DB)

p4bt `127.0.0.1:58325`, 47 migrations, PostgreSQL 17.12; single `BEGIN…ROLLBACK` transaction with
throwaway 0/1k/10k-note users, 200 tombstones, 500 attachments; 56 `EXPLAIN (ANALYZE, BUFFERS)`,
exit 0; post-rollback users/notes/tombstones/attachments/sync_state/note_usage=0, migrations 47, bench
UUIDs 0 (only sync_revision_seq advanced).
- `fetch_snapshot_page`: 18.8 ms/page (1k) / 19.1 ms/page (10k) / 18.1 ms mid-page; tombstones page
  4.3 ms; `fetch_full_snapshot` 27/278 ms (1k/10k); tail `pull_changes(0,100)` after tail 4.6 ms;
  writes 0.77–1.39 ms; `list_user_attachments` 3.75 ms; `get_sync_generation` 0.13 ms.
- Latent observation (existing design, not Phase 4; schema identical baseline→final):
  cold-cursor `pull_changes(0,100)` costs 165 ms at 10k because `has_more` counts all changed rows.

## NOT MEASURED

Android cold start/memory (no emulator window during perf run), Windows desktop startup/rendering
(no Windows host; not qualification), signed-in sync throughput, WebKit/Firefox, DB old-vs-new A/B
(no schema diff). A quiet-host rerun is optional to tighten the two watch items; not a release
blocker at current evidence.

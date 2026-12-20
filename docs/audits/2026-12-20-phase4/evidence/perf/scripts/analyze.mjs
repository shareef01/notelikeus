// Cross-run statistics for Phase 4 pairs: 5 baseline + 5 final runs.
import { readFileSync, writeFileSync } from 'node:fs';
const DIR = '/tmp/notelikeus-phase4-perf/perf';
const N = Number(process.env.ROUNDS ?? 5);
const baseLabel = process.env.BASE_LABEL ?? 'baseline-0ad1445e';
const finalLabel = process.env.FINAL_LABEL ?? 'final-cd94c160';
const load = (label, i) => JSON.parse(readFileSync(`${DIR}/perf-${label}-r${i}.json`, 'utf8'));
const flat = (r) => {
  const m = r.metrics, out = {};
  for (const n of [0, 10, 100, 1000, 10000]) {
    out[`cold${n}`] = m.coldStart[n].medianMs;
    out[`cold${n}.heapMb`] = m.coldStart[n].heapMb;
    out[`cold${n}.seedMs`] = m.coldStart[n].seedMs;
  }
  out['openShort'] = m.editor.openShort;
  out['openLong'] = m.editor.openLong;
  out['typing.p50'] = m.editor.typingLong.median;
  out['typing.p95'] = m.editor.typingLong.p95;
  out['typing.handlerP50'] = m.editor.typingLong.processingMedian;
  out['typing.handlerP95'] = m.editor.typingLong.processingP95;
  out['toolbar.textBlocksUnderToolbar'] = m.editor.toolbar.textBlocksUnderToolbar;
  out['toolbar.top'] = m.editor.toolbar.toolbar.top;
  out['toolbar.bottom'] = m.editor.toolbar.toolbar.bottom;
  out['scrollport.top'] = m.editor.toolbar.scrollport.top;
  out['toolbar.hasBand'] = m.editor.toolbar.hasToolbarBand ? 1 : 0;
  out['toolbar.insideScrollport'] = m.editor.toolbar.toolbarInsideScrollport ? 1 : 0;
  out['boldClickToPaint'] = m.editor.toolbar.boldClickToPaintMs;
  out['autosaveMs'] = m.editor.persistence.autosaveAfterLastKeyMs;
  out['reopenLongMs'] = m.editor.persistence.reopenLongNoteMs;
  out['markerPersisted'] = m.editor.persistence.markerPersistedAfterReload ? 1 : 0;
  out['singleWriteMs'] = m.editor.singleWriteMs;
  for (const n of ['1000', '10000']) {
    const s = m.scroll[n];
    for (const k of ['p50', 'p95', 'max', 'framesOver50', 'cards', 'domNodes', 'heapMb']) out[`scroll${n}.${k}`] = s[k];
    const q = m.search[n];
    for (const k of ['oneResultMedian', 'zeroResultMedian', 'keystrokeP50', 'keystrokeP95']) out[`search${n}.${k}`] = q[k];
  }
  return out;
};
const B = [], F = [];
for (let i = 1; i <= N; i += 1) { B.push({ file: `perf-${baseLabel}-r${i}.json`, ...flat(load(baseLabel, i)) }); F.push({ file: `perf-${finalLabel}-r${i}.json`, ...flat(load(finalLabel, i)) }); }
const median = (v) => { const s = [...v].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const r1 = (n) => Math.round(n * 10) / 10;
const keys = Object.keys(B[0]).filter((k) => k !== 'file' && !k.endsWith('.seedMs'));
const rows = keys.map((k) => {
  const b = B.map((r) => r[k]), f = F.map((r) => r[k]);
  const bm = median(b), fm = median(f);
  const pairs = b.map((x, i) => f[i] - x);
  const pct = bm === 0 ? null : ((fm - bm) / bm) * 100;
  return { key: k, baselineRuns: b, finalRuns: f, baselineMedian: bm, baselineRange: [Math.min(...b), Math.max(...b)], finalMedian: fm, finalRange: [Math.min(...f), Math.max(...f)], medianDelta: r1(fm - bm), medianPct: pct === null ? null : r1(pct), pairDeltas: pairs, pairsFinalHigher: pairs.filter((d) => d > 0).length, pairsFinalLower: pairs.filter((d) => d < 0).length };
});
const out = { rounds: N, baselineLabel: baseLabel, finalLabel: finalLabel, rows };
writeFileSync('/tmp/notelikeus-phase4-perf/perf/aggregate.json', JSON.stringify(out, null, 2));
// Compact markdown table
const fmt = (v) => Array.isArray(v) ? v.map((x) => Number.isInteger(x) ? x : r1(x)).join('/') : v;
console.log('| Metric | Baseline runs r1–r5 | Base median (min–max) | Final runs r1–r5 | Final median (min–max) | Median Δ | Pair Δs (F−B) | F>B / F<B |');
console.log('|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  console.log(`| ${r.key} | ${fmt(r.baselineRuns)} | ${r.baselineMedian} (${r.baselineRange[0]}–${r.baselineRange[1]}) | ${fmt(r.finalRuns)} | ${r.finalMedian} (${r.finalRange[0]}–${r.finalRange[1]}) | ${r.medianDelta > 0 ? '+' : ''}${r.medianDelta}${r.medianPct === null ? '' : ` (${r.medianPct > 0 ? '+' : ''}${r.medianPct}%)`} | ${fmt(r.pairDeltas)} | ${r.pairsFinalHigher}/${r.pairsFinalLower} |`);
}

// Aggregate Phase 4 perf runs: baseline 0ad1445e vs final Phase 4 web candidate.
// Usage: node aggregate.mjs <baseline.json> <final.json> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';

const [baseFile, finalFile, outFile] = process.argv.slice(2);
const base = JSON.parse(readFileSync(baseFile, 'utf8'));
const fin = JSON.parse(readFileSync(finalFile, 'utf8'));

const flat = (r) => {
  const m = r.metrics;
  const out = {};
  for (const n of [0, 10, 100, 1000, 10000]) {
    out[`coldStart.${n}.medianMs`] = m.coldStart[n].medianMs;
    out[`coldStart.${n}.seedMs`] = m.coldStart[n].seedMs;
    out[`coldStart.${n}.heapMb`] = m.coldStart[n].heapMb;
    out[`coldStart.${n}.cardsMounted`] = m.coldStart[n].cardsMounted;
  }
  out['editor.openShort'] = m.editor.openShort;
  out['editor.openLong'] = m.editor.openLong;
  out['editor.typingLong.median'] = m.editor.typingLong.median;
  out['editor.typingLong.p95'] = m.editor.typingLong.p95;
  out['editor.typingLong.processingMedian'] = m.editor.typingLong.processingMedian;
  out['editor.typingLong.processingP95'] = m.editor.typingLong.processingP95;
  out['editor.typingLong.keys'] = m.editor.typingLong.keys;
  out['editor.toolbar.textBlocksUnderToolbar'] = m.editor.toolbar.textBlocksUnderToolbar;
  out['editor.toolbar.visibleTextBlocks'] = m.editor.toolbar.visibleTextBlocks;
  out['editor.toolbar.hasToolbarBand'] = m.editor.toolbar.hasToolbarBand ? 1 : 0;
  out['editor.toolbar.toolbarInsideScrollport'] = m.editor.toolbar.toolbarInsideScrollport ? 1 : 0;
  out['editor.toolbar.boldClickToPaintMs'] = m.editor.toolbar.boldClickToPaintMs;
  out['editor.toolbar.toolbar.top'] = m.editor.toolbar.toolbar.top;
  out['editor.toolbar.toolbar.bottom'] = m.editor.toolbar.toolbar.bottom;
  out['editor.toolbar.scrollport.top'] = m.editor.toolbar.scrollport.top;
  out['editor.persistence.autosaveAfterLastKeyMs'] = m.editor.persistence.autosaveAfterLastKeyMs;
  out['editor.persistence.reopenLongNoteMs'] = m.editor.persistence.reopenLongNoteMs;
  out['editor.persistence.markerPersistedAfterReload'] = m.editor.persistence.markerPersistedAfterReload ? 1 : 0;
  out['editor.singleWriteMs'] = m.editor.singleWriteMs;
  for (const n of ['1000', '10000']) {
    const s = m.scroll[n];
    for (const k of ['p50', 'p95', 'max', 'framesOver50', 'cards', 'domNodes', 'heapMb']) out[`scroll.${n}.${k}`] = s[k];
    const q = m.search[n];
    for (const k of ['oneResultMedian', 'zeroResultMedian', 'keystrokeP50', 'keystrokeP95']) out[`search.${n}.${k}`] = q[k];
  }
  return out;
};

const fb = flat(base), ff = flat(final);
const keys = Object.keys(fb);
const median = (v) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const r2 = (n) => Math.round(n * 100) / 100;

const rows = keys.map((k) => {
  const b = fb[k], f = ff[k];
  const abs = f - b;
  const pct = b === 0 ? null : (abs / b) * 100;
  return { key: k, baseline: b, final: f, delta: r2(abs), pct: pct === null ? null : r2(pct) };
});
const summary = {
  baselineLabel: base.label, finalLabel: fin.label,
  baselineStartedAt: base.startedAt, finalStartedAt: fin.startedAt,
  baselineFinishedAt: base.finishedAt, finalFinishedAt: fin.finishedAt,
  baselineUrl: base.url, finalUrl: fin.url,
  rows,
};
console.log(JSON.stringify(summary, null, 2));
if (outFile) writeFileSync(outFile, JSON.stringify(summary, null, 2));

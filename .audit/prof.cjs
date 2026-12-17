const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/@playwright/test');
const URLS = { main: 'http://127.0.0.1:4175/', branch: 'http://127.0.0.1:4173/', nopack: 'http://127.0.0.1:4176/' };
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const init = () => {
  const m = (window.__m = { ro: 0, roEntries: 0, roMs: 0, commits: 0 });
  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO { constructor(cb) { super((e, o) => { const t = performance.now(); m.ro++; m.roEntries += e.length; cb(e, o); m.roMs += performance.now() - t; }); } };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: () => m.commits++, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, renderers: new Map(), isDisabled: false, checkDCE() {} };
};
async function open(browser, url, n, extraCss) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.addInitScript(init);
  await page.goto(url); await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate(async (n) => {
    const notes = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, localId: i + 1, title: `Note ${i}`, content: 'line of body text that may wrap in a narrow column\n'.repeat(1 + ((i * 7) % 6)), color: 0, timestamp: 1700000000000 - i * 1000, isPinned: false, isArchived: false, isTrashed: false, position: i, reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [] }));
    await window.__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
  }, n);
  await page.reload(); await page.locator('[data-note-open]').first().waitFor({ timeout: 60000 });
  if (extraCss) await page.addStyleTag({ content: extraCss });
  for (let i = 0; i < 300; i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(40); if (!(await page.locator('[data-sentinel]').count())) break; }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
  await page.waitForTimeout(600);
  return page;
}
const arm = (page) => page.evaluate(() => {
  const m = window.__m; Object.assign(m, { ro: 0, roEntries: 0, roMs: 0, commits: 0 });
  window.__r = new Promise((done) => {
    const go = () => {
      const t0 = window.__t0 ?? performance.now(); window.__t0 = undefined; let paint = 0, last = t0, still = 0, h = -1, ro = -1;
      const frame = () => {
        const now = performance.now();
        const H = document.body.scrollHeight;
        if (H !== h || m.ro !== ro) { h = H; ro = m.ro; last = now; still = 0; } else still++;
        if (still >= 6) done({ paint, stable: last - t0 }); else requestAnimationFrame(frame);
      };
      requestAnimationFrame(() => setTimeout(() => { paint = performance.now() - t0; }, 0));
      requestAnimationFrame(frame);
    };
    window.__go = go; window.addEventListener('resize', go, { once: true });
  });
});
const SC = {
  same: { from: [1366, 900], to: [1348, 900] },
  cross: { from: [1366, 900], to: [1100, 900] },
  zoom125: { from: [1366, 900], to: [1093, 720] },
  orient: { from: [1024, 768], to: [768, 1024] },
  sidebar: { from: [1366, 900], click: true },
};
async function scenario(browser, page, name, trace) {
  const s = SC[name];
  await page.setViewportSize({ width: s.from[0], height: s.from[1] }); await page.waitForTimeout(700);
  await arm(page);
  if (trace) await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
  if (s.click) await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((b) => /collapse|expand/i.test((b.getAttribute('aria-label') || '') + b.textContent)); if (!b) throw new Error('no sidebar button'); window.__go(); b.click(); });
  else { await page.evaluate(() => (window.__t0 = performance.now())); await page.setViewportSize({ width: s.to[0], height: s.to[1] }); }
  const r = await page.evaluate(() => window.__r);
  Object.assign(r, await page.evaluate(() => ({ ...window.__m, cols: getComputedStyle(document.querySelector('[data-note-open]').closest('[style*="grid-template"], .grid')).gridTemplateColumns.split(' ').length })));
  if (trace) {
    const ev = JSON.parse((await browser.stopTracing()).toString()).traceEvents.filter((e) => e.ph === 'X' && e.dur != null);
    const sum = {}; const js = ev.filter((e) => /FunctionCall|TimerFire|FireAnimationFrame|EventDispatch|RunMicrotasks|EvaluateScript|V8\./.test(e.name));
    for (const e of ev) if (/^(Layout|UpdateLayoutTree|Paint|PrePaint|Layerize|Commit|UpdateLayer|UpdateLayerTree|FunctionCall|IntersectionObserverController::computeIntersections|HitTest|ParseHTML)$/.test(e.name)) sum[e.name] = (sum[e.name] || 0) + e.dur / 1000;
    const layouts = ev.filter((e) => e.name === 'Layout');
    const forced = layouts.filter((l) => js.some((f) => f.tid === l.tid && f.ts <= l.ts && f.ts + f.dur >= l.ts + l.dur));
    r.trace = { ...Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, Math.round(v)])), layouts: layouts.length, forced: forced.length, forcedMs: Math.round(forced.reduce((a, e) => a + e.dur / 1000, 0)), maxLayoutObjects: Math.max(0, ...layouts.map((l) => l.args?.beginData?.dirtyObjects || 0)) };
  }
  if (s.click) { await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /collapse|expand/i.test((b.getAttribute('aria-label') || '') + b.textContent)).click()); await page.waitForTimeout(500); }
  return r;
}
async function continuous(page) {
  await page.setViewportSize({ width: 1366, height: 900 }); await page.waitForTimeout(700);
  await page.evaluate(() => { window.__m.ro = 0; window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ type: 'longtask' }); });
  const t = Date.now();
  for (let w = 1346; w >= 966; w -= 20) { await page.setViewportSize({ width: w, height: 900 }); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))); }
  const perStep = (Date.now() - t) / 20;
  await page.waitForTimeout(300);
  return { perStep, worst: await page.evaluate(() => Math.max(0, ...window.__long)) };
}
module.exports = { open, scenario, continuous, SC, med, URLS };
if (require.main === module) (async () => {
  const [sizes = '100,500,1000,1500,1501', runs = '1', trace = '1', builds = 'main,branch', css = '', scen = Object.keys(SC).join(',')] = process.argv.slice(2);
  const browser = await chromium.launch();
  for (const n of sizes.split(',').map(Number)) for (const b of builds.split(',')) {
    const page = await open(browser, URLS[b], n, css);
    for (const name of scen.split(',').filter(Boolean)) {
      const rs = []; for (let i = 0; i < +runs; i++) rs.push(await scenario(browser, page, name, false));
      const f = (k) => `${Math.round(med(rs.map((r) => r[k])))} [${Math.round(Math.min(...rs.map((r) => r[k])))}-${Math.round(Math.max(...rs.map((r) => r[k])))}]`;
      let line = `${n} ${b} ${name} cols=${rs[0].cols} paint=${f('paint')} stable=${f('stable')} ro=${rs[0].ro}/${rs[0].roEntries} roMs=${f('roMs')} commits=${rs[0].commits}`;
      if (+trace) line += ' ' + JSON.stringify((await scenario(browser, page, name, true)).trace);
      console.log(line);
    }
    const cs = []; for (let i = 0; i < +runs; i++) cs.push(await continuous(page));
    console.log(`${n} ${b} continuous perStep=${Math.round(med(cs.map((c) => c.perStep)))} [${Math.round(Math.min(...cs.map((c) => c.perStep)))}-${Math.round(Math.max(...cs.map((c) => c.perStep)))}] worstTask=${Math.round(med(cs.map((c) => c.worst)))}`);
    await page.close();
  }
  await browser.close();
})();

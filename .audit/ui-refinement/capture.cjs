// usage: node capture.cjs <baseUrl> <outDir> [filterRegex]
const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/playwright-core');
const fs = require('fs'); const path = require('path');
const [base, out, only] = [process.argv[2], process.argv[3], process.argv[4]];
fs.mkdirSync(out, { recursive: true });
const THEMES = { light: { base: 'light', amoled: false }, dark: { base: 'dark', amoled: false }, black: { base: 'dark', amoled: true } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = []; const fail = (k, e) => { log.push(`FAIL ${k}: ${String(e).split('\n')[0].slice(0, 140)}`); };

const SEED = async ({ kind }) => {
  const w = window;
  const label = (n) => ({ id: `label-${n.toLowerCase()}`, name: n });
  const C = { red: 0xffffcdd2 | 0, green: 0xffc8e6c9 | 0, blue: 0xffbbdefb | 0, yellow: 0xfffff59d | 0 };
  const make = (i, title, content, extra = {}) => ({ id: `v${i}`, localId: i + 1, title, content, color: 0, timestamp: Date.now() - i * 3_600_000, isPinned: false, isArchived: false, isTrashed: false, position: i, reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [], ...extra });
  const canvas = new OffscreenCanvas(1200, 800); const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 1200, 800); g.addColorStop(0, '#5b8def'); g.addColorStop(1, '#e0a96d'); ctx.fillStyle = g; ctx.fillRect(0, 0, 1200, 800);
  ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.fillRect(100, 100, 500, 300);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  await w.__NOTELIKEUS_THUMBNAIL_METRICS__.storePendingAttachment('v-img1', blob, 'image/jpeg', 'v3');
  await w.__NOTELIKEUS_THUMBNAIL_METRICS__.storePendingAttachment('v-img2', blob, 'image/jpeg', 'v9');
  const img = (id, n) => ({ attachments: [{ id, noteId: n, storagePath: `pending:${id}`, type: 'image', mimeType: 'image/jpeg' }] });
  const full = [
    make(0, 'Quarterly planning', 'Goals for Q1: ship the offline editor, cut cold start under 200 ms, and review the sync backlog.\n\nOwners: Mara, Jonas, Aylin.', { isPinned: true, labels: [label('Work')], color: C.red }),
    make(1, 'Groceries', '', { checklist: [{ id: 'a1', text: 'Oat milk', isChecked: true, position: 0 }, { id: 'a2', text: 'Rye bread', isChecked: false, position: 1 }, { id: 'a3', text: 'Lingonberry jam', isChecked: false, position: 2 }, { id: 'a4', text: 'Coffee beans, medium roast', isChecked: false, position: 3 }], labels: [label('Home')], color: C.green }),
    make(2, 'ملاحظة بالعربية', 'هذه ملاحظة قصيرة باللغة العربية.\nالسطر الثاني من الملاحظة مع رقم 2026.'),
    make(3, 'Wanderung am Wochenende', 'Route: Bahnhof – Waldweg – Aussichtspunkt. Proviant, Regenjacke und Karte nicht vergessen.', { ...img('v-img1', 4), labels: [label('Travel')], color: C.blue }),
    make(4, 'Call dentist', 'Ask about the 14:30 slot on Thursday.', { reminderTimestamp: Date.now() + 86_400_000, labels: [label('Health')] }),
    make(5, 'Reading list', 'Designing Data-Intensive Applications\nThe Elements of Typographic Style\nA Pattern Language', { color: C.yellow }),
    make(6, '', '', img('v-img2', 10)),
    make(7, 'A very long title that keeps going to see how a card handles two lines of heading text comfortably', 'Short body.'),
    make(8, '', 'Untitled thought without a heading, only body text so the card has to lead with the preview line.'),
    ...Array.from({ length: 12 }, (_, i) => make(9 + i, `Note ${i + 1}`, `Body of note ${i + 1} with a few words to wrap and give the board some density.`)),
  ];
  let notes;
  if (kind === 'empty') notes = [];
  else if (kind === 'sparse') notes = [full[1], full[2], full[3]].map((n, i) => ({ ...n, isPinned: false, position: i }));
  else if (kind === 'pinned1') notes = [{ ...full[0], position: 0 }];
  else if (kind === 'pinned-sparse') notes = [{ ...full[0], position: 0 }, { ...full[4], position: 1 }, { ...full[5], position: 2 }];
  else if (kind === 'archive') notes = [...full.slice(0, 5), { ...make(30, 'Archived plan', 'Old plan kept for reference.', { isArchived: true }) }, { ...make(31, 'Archived recipe', 'Soup.', { isArchived: true, color: C.green }) }];
  else if (kind === 'trash') notes = [...full.slice(0, 4), make(32, 'Trashed draft', 'Draft to delete.', { isTrashed: true }), make(33, 'Trashed list', '', { isTrashed: true, checklist: [{ id: 't1', text: 'old item', isChecked: false, position: 0 }] })];
  else notes = full;
  await w.__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
  w.__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
};

async function open(browser, width, theme, kind) {
  const h = width >= 1024 ? 900 : width >= 768 ? 1024 : 800;
  const ctx = await browser.newContext({ viewport: { width, height: h }, deviceScaleFactor: 1, hasTouch: width < 768, isMobile: false, reducedMotion: 'reduce' });
  await ctx.addInitScript((t) => localStorage.setItem('notelikeus-settings', JSON.stringify({ state: { theme: { base: t.base, accent: 'neutral', amoled: t.amoled } }, version: 1 })), THEMES[theme]);
  const page = await ctx.newPage();
  await page.goto(base + '/'); await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate(SEED, { kind });
  await sleep(700);
  await page.addStyleTag({ content: '*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important;caret-color:transparent!important}' });
  return { ctx, page };
}
const card = (p, t) => p.locator(`[data-note-open][aria-label*="${t}"]`).first();
const clickBtn = async (page, name, opts = {}) => { const b = page.getByRole('button', opts.exact === false ? { name } : { name, exact: true }).first(); await b.click({ timeout: 4000 }); await sleep(350); };

const SCENES = {
  board: { kind: 'full', run: async () => {} },
  sparse: { kind: 'sparse', run: async () => {} },
  pinned1: { kind: 'pinned1', run: async () => {} },
  'pinned-sparse': { kind: 'pinned-sparse', run: async () => {} },
  empty: { kind: 'empty', run: async () => {} },
  sidebar: { kind: 'full', run: async (p, w) => { const b = p.getByRole('button', { name: 'Open menu' }); if (w < 1024 && (await b.count())) { await b.first().click(); await sleep(400); } } },
  settings: { kind: 'full', run: async (p) => { await clickBtn(p, 'Account and settings'); } },
  filters: { kind: 'full', run: async (p) => { await clickBtn(p, /open filters/i, { exact: false }); } },
  search: { kind: 'full', run: async (p) => { await p.locator('input[type="search"]').first().fill('note'); await sleep(500); } },
  'editor-text': { kind: 'full', run: async (p) => { await card(p, 'Reading list').click(); await sleep(700); } },
  'editor-checklist': { kind: 'full', run: async (p) => { await card(p, 'Groceries').click(); await sleep(700); } },
  'editor-arabic': { kind: 'full', run: async (p) => { await card(p, 'ملاحظة بالعربية').click(); await sleep(700); } },
  options: { kind: 'full', run: async (p) => { await card(p, 'Reading list').click(); await sleep(600); await clickBtn(p, 'More options'); } },
  reminder: { kind: 'full', run: async (p) => { await card(p, 'Reading list').click(); await sleep(600); await clickBtn(p, 'Set reminder'); } },
  archive: { kind: 'archive', run: async (p, w) => { const b = p.getByRole('button', { name: 'Open menu' }); if (w < 1024 && (await b.count())) { await b.first().click(); await sleep(300); } await p.getByRole('button', { name: /^Archive/ }).first().click(); await sleep(600); } },
  trash: { kind: 'trash', run: async (p, w) => { const b = p.getByRole('button', { name: 'Open menu' }); if (w < 1024 && (await b.count())) { await b.first().click(); await sleep(300); } await p.getByRole('button', { name: /^Trash/ }).first().click(); await sleep(600); } },
  'hover-card': { kind: 'full', run: async (p) => { const c = card(p, 'Groceries'); await c.hover(); await sleep(400); } },
  'hover-after-open': { kind: 'full', run: async (p) => { await card(p, 'Groceries').click(); await sleep(700); await p.getByRole('button', { name: /\bback\b/i }).first().click(); await sleep(700); await card(p, 'Reading list').hover(); await sleep(400); } },
  'select-card': { kind: 'full', run: async (p) => { await p.getByRole('checkbox', { name: /Select Groceries/ }).first().check({ force: true }).catch(() => {}); await sleep(400); } },
};
const CORE = ['board', 'sparse', 'pinned1', 'pinned-sparse', 'empty'];
(async () => {
  const browser = await chromium.launch();
  const jobs = [];
  for (const [name, sc] of Object.entries(SCENES)) {
    const core = CORE.includes(name);
    const widths = core ? [360, 390, 768, 1024, 1366, 1920] : (/editor|options|reminder|filters|settings|sidebar/.test(name) ? [390, 768, 1366] : [390, 1366]);
    const themes = core ? ['light', 'dark', 'black'] : (['board', 'settings', 'sidebar', 'editor-text', 'options'].includes(name) ? ['light', 'dark', 'black'] : ['light', 'dark']);
    for (const t of themes) for (const w of widths) jobs.push({ name, sc, t, w });
  }
  for (const j of jobs) {
    const key = `${j.name}-${j.t}-${j.w}`;
    if (only && !new RegExp(only).test(key)) continue;
    let h;
    try { h = await open(browser, j.w, j.t, j.sc.kind); await j.sc.run(h.page, j.w); await sleep(250); await h.page.screenshot({ path: path.join(out, key + '.png') }); }
    catch (e) { fail(key, e); try { await h?.page.screenshot({ path: path.join(out, 'FAIL-' + key + '.png') }); } catch {} }
    finally { await h?.ctx.close().catch(() => {}); }
  }
  fs.writeFileSync(path.join(out, 'capture.log'), log.join('\n') + '\n');
  console.log(log.length ? log.join('\n') : 'all scenes captured', fs.readdirSync(out).filter((f) => f.endsWith('.png') && !f.startsWith('FAIL')).length, 'images');
  await browser.close();
})();

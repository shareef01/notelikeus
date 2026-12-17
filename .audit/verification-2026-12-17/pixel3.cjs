const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/playwright-core');
const { execSync } = require('child_process');
const A = '/home/shareef01/Android/Sdk/platform-tools/adb';
const adb = (c) => execSync(`${A} ${c}`, { encoding: 'utf8' });
const out = {}; const log = (k, v) => { out[k] = v; console.log(k, JSON.stringify(v).slice(0, 700)); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  adb('forward tcp:9333 localabstract:chrome_devtools_remote');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
  const ctx = await browser.newContext({ viewport: null, hasTouch: true });
  const page = await ctx.newPage(); await page.bringToFront();
  const fab = () => page.evaluate(() => { const b = document.querySelector('button[aria-label="Add note"]'); if (!b) return 'absent'; const cs = getComputedStyle(b); return { aside: b.hasAttribute('data-aside'), focusVisible: b.matches(':focus-visible'), focused: document.activeElement === b, opacity: cs.opacity, sy: Math.round(scrollY) }; });
  try {
    await page.goto('https://notelikeus.pages.dev/', { waitUntil: 'load' });
    const g = page.getByRole('button', { name: 'Continue without an account' }); await g.waitFor({ timeout: 20000 }); await g.click(); await sleep(1500);
    const add = () => page.getByRole('button', { name: /^(new note|add note)$/i }).first();
    const back = () => page.getByRole('button', { name: /\bback\b/i }).first();
    for (let i = 1; i <= 34; i++) { await add().click(); await page.getByRole('textbox', { name: 'Note body' }).waitFor(); await page.getByRole('textbox', { name: 'Note title' }).first().fill(`Filler ${i}`); await back().click(); await sleep(250); }
    await sleep(800);
    log('afterCreating', await fab());
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    adb('shell input tap 540 1500'); await sleep(300);   // a real touch on a card? use blank gap instead
    await page.goBack().catch(() => {}); await sleep(600);
    log('start', await fab());
    const sh = await page.evaluate(() => ({ max: document.documentElement.scrollHeight - innerHeight }));
    log('scrollMax', sh);
    adb('shell input swipe 540 1900 540 1100 250'); await sleep(900); log('down1', await fab());
    adb('shell input swipe 540 1900 540 1100 250'); await sleep(900); log('down2', await fab());
    adb('shell input swipe 540 1100 540 1900 250'); await sleep(900); log('up1', await fab());
    adb('shell input swipe 540 1900 540 1100 250'); await sleep(900); log('down3', await fab());
    adb('shell input swipe 540 1500 540 1350 1500'); await sleep(900); log('slowDragDown', await fab());
    adb('shell input swipe 540 1100 540 1900 250'); await sleep(900); log('up2', await fab());
    for (let i = 0; i < 12; i++) { adb('shell input swipe 540 1900 540 1000 200'); await sleep(250); }
    await sleep(900); log('atEnd', { ...(await fab()), max: sh.max });
    for (let i = 0; i < 14; i++) { adb('shell input swipe 540 900 540 1900 200'); await sleep(250); }
    await sleep(900); log('backAtTop', await fab());
    // filters
    log('topButtons', await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().top < 300 && b.getBoundingClientRect().width > 0).map(b => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30))));
    const filters = page.locator('button', { hasText: /^Filters/ }).first(); await filters.click(); await sleep(800);
    log('filtersSheet', await page.evaluate(() => { const d = document.querySelector('[role=dialog]'); if (!d) return 'no dialog'; const a = document.activeElement; const t = [...d.querySelectorAll('button,[role=checkbox],[role=radio],input')]; return { name: d.getAttribute('aria-label') || d.getAttribute('aria-labelledby'), modal: d.getAttribute('aria-modal'), focusInside: d.contains(a), small: t.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24); }).length, targets: t.length, minPx: Math.min(...t.map(e => { const r = e.getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); }).filter(x => x > 0)) }; }));
    adb('shell input keyevent 111'); await sleep(600);   // real Escape key
    log('filtersClosedByEscape', await page.evaluate(() => !document.querySelector('[role=dialog]')));
    log('topLineTargets', await page.evaluate(() => [...document.querySelectorAll('button,input')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top < 320 && Math.min(r.width, r.height) < 24; }).length));
  } catch (e) { log('ERR', String(e).slice(0, 250)); }
  require('fs').writeFileSync('pixel3.json', JSON.stringify(out, null, 1));
  await ctx.close().catch(() => {}); await browser.close().catch(() => {});
})();

const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/playwright-core');
const { execSync } = require('child_process');
const A = '/home/shareef01/Android/Sdk/platform-tools/adb';
const adb = (c) => execSync(`${A} ${c}`, { encoding: 'utf8' });
const out = {}; const log = (k, v) => { out[k] = v; console.log(k, JSON.stringify(v).slice(0, 500)); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const vv = (p) => p.evaluate(() => ({ iw: innerWidth, ih: innerHeight, vvh: Math.round(visualViewport.height), vvw: Math.round(visualViewport.width), dpr: devicePixelRatio, sy: Math.round(scrollY) }));
(async () => {
  adb('forward tcp:9333 localabstract:chrome_devtools_remote');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
  const ctx = await browser.newContext({ viewport: null, hasTouch: true });
  const page = await ctx.newPage();
  await page.bringToFront();
  log('storageIsolated', await page.evaluate(() => 'before-nav'));
  try {
    await page.goto('https://notelikeus.pages.dev/', { waitUntil: 'load' });
    await page.bringToFront(); await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30000 });
    const g = page.getByRole('button', { name: 'Continue without an account' }); await g.waitFor({ timeout: 20000 }); await g.click();
    await sleep(1500);
    log('signedOutGuest', { guestButtonSeen: true, localStorageKeys: await page.evaluate(() => Object.keys(localStorage).length), ua: (await page.evaluate(() => navigator.userAgent)).slice(0, 90) });
    log('viewport', await vv(page)); log('visible', await page.evaluate(() => document.visibilityState));
    // --- Arabic -> Enter -> English
    await page.getByRole('button', { name: /^(new note|add note)$/i }).first().click();
    const body = page.getByRole('textbox', { name: 'Note body' }); await body.waitFor(); await sleep(800);
    await page.getByRole('textbox', { name: 'Note title' }).first().fill('ملاحظة بيكسل');
    const before = await vv(page);
    adb('shell input tap 540 1000'); await sleep(1500);   // real touch in the body area: opens the keyboard
    log('keyboardOpen', { before, after: await vv(page), focused: await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName) });
    // Arabic -> real Enter key -> English, without tapping again
    await page.keyboard.insertText('هذه ملاحظة قصيرة'); await sleep(400);
    adb('shell input keyevent 66');
    const trail = [];
    for (let i = 0; i < 8; i++) { await sleep(250); trail.push(await page.evaluate(() => { const p = [...document.querySelectorAll('.rich-note-body p')]; const n = getSelection().anchorNode; return `${p.findIndex(x => n && x.contains(n))}/${p.length}`; })); }
    log('caretAfterEnter', trail);
    await page.keyboard.insertText('English line'); await sleep(500);
    log('paragraphs', await page.evaluate(() => [...document.querySelectorAll('.rich-note-body p')].map(p => p.textContent)));
    log('alignment', await page.evaluate(() => { const p = [...document.querySelectorAll('.rich-note-body p')]; const gap = (el, s) => { const r = document.createRange(); r.selectNodeContents(el); const t = r.getBoundingClientRect(), b = el.getBoundingClientRect(); return Math.round(s === 'right' ? b.right - t.right : t.left - b.left); }; return { arabicRight: gap(p[0], 'right'), englishLeft: gap(p[1], 'left') }; }));
    adb('exec-out screencap -p > /dev/null');
    // close keyboard by blur; viewport should return
    await page.evaluate(() => document.activeElement.blur()); await sleep(1200);
    log('keyboardClosed', await vv(page));
    await page.getByRole('button', { name: /\bback\b/i }).first().click(); await sleep(800);
  } catch (e) { log('ERR1', String(e).slice(0, 200)); log('bodyText', (await page.evaluate(() => document.body.innerText)).slice(0, 400)); await page.screenshot({ path: 'fail.png' }); }
  require('fs').writeFileSync('pixel1.json', JSON.stringify(out, null, 1));
  await browser.close().catch(() => {});
})();

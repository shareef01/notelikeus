const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/playwright-core');
const URL = 'https://notelikeus.pages.dev/';
const out = {}; const log = (k, v) => { out[k] = v; console.log(k, JSON.stringify(v)); };
async function boot(page) {
  await page.goto(URL);
  await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30000 });
  const g = page.getByRole('button', { name: 'Continue without an account' });
  if (await g.count()) await g.click();
}
async function typeBody(page, text) { await page.keyboard.insertText(text); }
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e))); page.on('console', async m => { if (m.type() === 'error') { const a = await Promise.all(m.args().map(x => x.jsonValue().catch(() => '?'))); errors.push(JSON.stringify(a).slice(0, 300) + ' @' + (m.location().url || '').split('/').pop() + ':' + m.location().lineNumber + ' step=' + (global.step||'')); } });
  await boot(page);
  log('sw', await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return r.active?.state; }));
  await page.waitForTimeout(1500); { const g = page.getByRole('button', { name: 'Continue without an account' }); if (await g.count()) await g.click(); }
  await page.screenshot({ path: 'chromium-start.png' });
  global.step='arabic';
  // 1 Arabic -> Enter -> English
  await page.getByRole('button', { name: /new note|add note/i }).first().click();
  const body = page.getByRole('textbox', { name: 'Note body' });
  await body.waitFor(); await page.waitForTimeout(500);
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('ملاحظة تجريبية');
  await body.focus(); await body.pressSequentially('x'); await page.keyboard.press('Backspace');
  await typeBody(page, 'هذه ملاحظة قصيرة'); await page.keyboard.press('Enter'); await typeBody(page, 'English line');
  await page.waitForTimeout(500);
  log('arabicEnglish', await page.evaluate(() => {
    const p = [...document.querySelectorAll('.rich-note-body p')];
    const gap = (el, side) => { const r = document.createRange(); r.selectNodeContents(el); const t = r.getBoundingClientRect(), bx = el.getBoundingClientRect(); return Math.round(side === 'right' ? bx.right - t.right : t.left - bx.left); };
    return { paragraphs: p.map(x => x.textContent), arabicRightGap: gap(p[0], 'right'), englishLeftGap: gap(p[1], 'left') };
  }));
  global.step='layout';
  await page.getByRole('button', { name: /^Editor layout:/ }).click();
  log('layoutMenu', await page.getByRole('menuitemradio').allTextContents());
  await page.keyboard.press('Escape');
  global.step='reminder';
  await page.getByRole('button', { name: 'Set reminder' }).click(); await page.waitForTimeout(500);
  log('reminderDialog', (await page.locator('body').innerText()).split('\n').filter(l => /notif|remind|permission|blocked/i.test(l)).slice(0, 8));
  await page.keyboard.press('Escape');
  global.step='colour';
  // colour via More options
  await page.getByRole('button', { name: 'More options' }).click(); await page.waitForTimeout(300);
  const more = await page.evaluate(() => [...document.querySelectorAll('[role=menu] *, [role=dialog] *')].filter(e => e.matches('button,[role=menuitem],[role=radio]')).map(e => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30)));
  log('moreOptions', more);
  const blue = page.getByRole('button', { name: /^Blue$/ }).or(page.getByRole('menuitemradio', { name: /^Blue$/ })).or(page.getByRole('radio', { name: /^Blue$/ }));
  if (await blue.count()) await blue.first().click();
  await page.getByRole('button', { name: 'Done', exact: true }).click().catch(() => page.keyboard.press('Escape'));
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  await page.waitForTimeout(600); await page.screenshot({ path: 'chromium-after-first.png' });
  global.step='checklist';
  // 2 checklist note: done-first input, expect open items first on the card
  await page.getByRole('button', { name: /^(new note|add note)$/i }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).waitFor(); await page.waitForTimeout(500);
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('Checklist order');
  await page.getByRole('button', { name: '+ Add checklist', exact: true }).click();
  const items = page.getByPlaceholder('List item');
  await items.first().fill('first (done)'); await items.first().press('Enter');
  await items.nth(1).fill('second open'); await items.nth(1).press('Enter');
  await items.nth(2).fill('third open');
  const cbs = page.getByRole('checkbox'); log('checkboxNames', await cbs.evaluateAll(els => els.map(e => e.getAttribute('aria-label') || e.closest('label')?.textContent || e.id)));
  await page.getByRole('checkbox', { name: 'first (done)' }).check({ timeout: 5000 }).catch(e => log('checkErr', String(e).slice(0, 160)));
  await page.waitForTimeout(400);
  log('editorOrder', await page.getByPlaceholder('List item').evaluateAll(els => els.map(e => e.value)));
  await page.getByRole('button', { name: /\bback\b/i }).first().click();
  await page.waitForTimeout(600);
  log('cardChecklist', await page.getByRole('heading', { name: 'Checklist order', level: 2 }).evaluate(h => { let n = h; while (n && !/second open/.test(n.innerText)) n = n.parentElement; return (n ? n.innerText : 'none').split('\n'); }));
  global.step='plain';
  // 3 plain note for filter
  await page.getByRole('button', { name: /^(new note|add note)$/i }).first().click();
  await page.getByRole('textbox', { name: 'Note body' }).waitFor(); await page.waitForTimeout(500);
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('Plain note');
  await page.getByRole('button', { name: /\bback\b/i }).first().click(); await page.waitForTimeout(600);
  log('cardsBefore', await page.locator('[data-note-open]').count());
  const colorBtn = page.locator('[role=group][aria-label="Color filter"] button');
  log('colourFilterButtons', await colorBtn.count());
  const bl = page.locator('[role=group][aria-label="Color filter"]').getByRole('button', { name: 'Blue' });
  if (await bl.count()) { await bl.click(); await page.waitForTimeout(500); log('cardsBlue', await page.locator('[data-note-open]').count()); await page.getByRole('button', { name: /clear all filters|clear filters/i }).first().click().catch(() => {}); await page.waitForTimeout(400); log('cardsCleared', await page.locator('[data-note-open]').count()); }
  global.step='persist';
  // persistence + offline restart
  await page.reload(); await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30000 });
  await page.waitForTimeout(1500); log('afterReload', { cards: await page.locator('[data-note-open]').count(), titles: await page.getByRole('heading', { level: 2 }).allTextContents() });
  await ctx.setOffline(true); await page.reload(); await page.locator('#boot-splash').waitFor({ state: 'detached', timeout: 30000 });
  await page.waitForTimeout(1500); log('offlineReload', { cards: await page.locator('[data-note-open]').count(), titles: await page.getByRole('heading', { level: 2 }).allTextContents() });
  await ctx.setOffline(false);
  log('errors', errors.slice(0, 5));
  await page.screenshot({ path: 'chromium-board.png' });
  await b.close();
  require('fs').writeFileSync('chromium.json', JSON.stringify(out, null, 1));
})().catch(async e => { console.error('FAIL', String(e).slice(0,300)); process.exit(1); });

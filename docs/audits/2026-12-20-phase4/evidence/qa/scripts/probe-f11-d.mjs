// Diagnostic for F11 lane D: A -> B switch while A's delayed cleanup is in flight (two tabs).
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync('/tmp/notelikeus-phase4-qa/qa-supabase.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).replace(/^"|"$/g,'')];}));
const base = process.env.FLOW_URL ?? 'http://127.0.0.1:4173';
const API = env.API_URL, SERVICE = env.SERVICE_ROLE_KEY;
const admin = async (p) => fetch(API + p, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' } });
const findUser = async (email) => { const b = await (await admin('/auth/v1/admin/users?page=1&per_page=1000')).json(); return (Array.isArray(b) ? b : b.users ?? []).find(u => u.email === email) ?? null; };
const PASSWORD = 'e2e-password-123';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now()-T0)/1000).toFixed(1)}s]`, ...a);

async function boot(p) { await p.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30000 }); }
async function waitAuth(p) { await boot(p); await p.locator('#test-login-email').waitFor({ state: 'visible', timeout: 20000 }); }
async function createAccount(p, email) { await p.goto(base + '/'); await waitAuth(p); await p.locator('#test-login-email').fill(email); await p.locator('#test-login-password').fill(PASSWORD); await p.getByRole('button', { name: 'Create account', exact: true }).click(); await p.locator('#test-login-email').waitFor({ state: 'detached', timeout: 30000 }); await p.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20000 }); }
async function signIn(p, email) { await p.goto(base + '/'); await waitAuth(p); await p.locator('#test-login-email').fill(email); await p.locator('#test-login-password').fill(PASSWORD); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); await p.locator('#test-login-email').waitFor({ state: 'detached', timeout: 30000 }); await p.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready', null, { timeout: 20000 }); }
const card = (p, t) => p.getByRole('heading', { name: t, exact: true, level: 2 }).first();
async function createNote(p, title, body) { const wr = p.waitForResponse(r => r.ok() && r.request().method() === 'POST' && r.url().includes('/rpc/apply_note_change'), { timeout: 30000 }); await p.getByRole('button', { name: 'New note', exact: true }).first().click(); await p.getByRole('textbox', { name: 'Note body' }).waitFor({ state: 'visible', timeout: 15000 }); await p.getByRole('textbox', { name: 'Note title' }).first().fill(title); await p.getByRole('textbox', { name: 'Note body' }).first().fill(body); await p.keyboard.press('Escape'); await card(p, title).waitFor({ state: 'visible', timeout: 20000 }); await wr; }
async function authTokenSub(p) {
  return p.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.endsWith('-auth-token')) {
        try { const s = JSON.parse(localStorage.getItem(k)); const t = s.access_token ?? s.user?.access_token; if (!t) return { key: k, sub: null, sessionKeys: Object.keys(s) }; const payload = JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))); return { key: k, sub: payload.sub, exp: payload.exp }; } catch (e) { return { key: k, err: String(e).slice(0,80) }; }
      }
    }
    return null;
  });
}
async function snap(p, name) {
  const s = {
    name,
    authForm: (await p.locator('#test-login-email').count()) > 0,
    token: await authTokenSub(p),
    sidebar: (await p.locator('body').textContent() ?? '').replace(/\s+/g, ' ').match(/SIGNED IN[^S]{0,60}|Welcome to Notelikeus/)?.[0] ?? null,
    cards: await p.locator('[data-note-open]').count(),
    marker: await p.evaluate(() => localStorage.getItem('notelikeus-deleted-account-cleanup')),
    txKeys: await p.evaluate(() => Object.keys(localStorage).filter(k => k.includes('deleted'))),
    store: await p.evaluate(() => { const st = window.__NOTELIKEUS_NOTES_STORE__?.getState(); return st ? { status: st.status, notes: st.notes?.length, error: st.error ?? null } : null; }),
    keys: await p.evaluate(() => Object.keys(localStorage).sort()),
    hadSession: await p.evaluate(() => localStorage.getItem('notelikeus-had-session')),
  };
  log('SNAP', JSON.stringify(s));
  return s;
}

const browser = await chromium.launch({ headless: true });
const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const d1 = await ctx1.newPage();
const emailA = `qa3-f11d-a-${Date.now()}@example.com`;
await createAccount(d1, emailA);
const titleA = `F11 D A note ${Date.now()}`;
await createNote(d1, titleA, 'A secret body');
const userA = await findUser(emailA);
log('account A created', userA.id);

const D2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page1 = await D2.newPage();
const page2 = await D2.newPage();
for (const [n, p] of [['tab1', page1], ['tab2', page2]]) {
  p.on('console', (m) => { const t = m.text(); if (!/Download the React DevTools|vite/i.test(t)) log(`[${n} console]`, m.type(), t.replace(/\s+/g, ' ').slice(0, 220)); });
  p.on('pageerror', (e) => log(`[${n} pageerror]`, String(e).slice(0, 200)));
  p.on('request', (r) => { if (/auth\/v1\/|rpc\/(pull_changes|fetch_snapshot_page)/.test(r.url())) log(`[${n} req]`, r.method(), r.url().replace(API, '').slice(0, 90)); });
}
log('page2 goto+signin A');
await signIn(page1, emailA);
await card(page1, titleA).waitFor({ state: 'visible', timeout: 30000 });
await page2.goto(base + '/'); await boot(page2);
await card(page2, titleA).waitFor({ state: 'visible', timeout: 30000 });
log('both tabs signed in as A');
await snap(page1, 'tab1-before'); await snap(page2, 'tab2-before');

log('arm delay-owner 6000 on tab1');
await page1.evaluate(() => window.__NOTELIKEUS_TEST_FAULTS__.delayNextOwnerClear(6000));

log('delete A on device1');
const d1a = await ctx1.newPage(); await d1a.goto(base + '/'); await boot(d1a);
await d1a.getByRole('button', { name: 'Account and settings', exact: true }).first().click();
await d1a.getByRole('main', { name: 'Settings' }).waitFor({ state: 'visible', timeout: 15000 });
await d1a.getByRole('button', { name: /^Delete account/ }).first().click();
const dlg = d1a.getByRole('dialog'); await dlg.waitFor({ state: 'visible', timeout: 15000 });
await dlg.getByLabel(/Type DELETE to confirm/).fill('DELETE');
await dlg.getByRole('button', { name: 'Delete account', exact: true }).click();
await d1a.locator('#test-login-email').waitFor({ state: 'visible', timeout: 30000 });
for (let i = 0; i < 60; i++) { if (!(await findUser(emailA))) break; await sleep(300); }
log('A deleted (auth+cloud)');

log('nudge tab1 online');
await page1.evaluate(() => window.dispatchEvent(new Event('online')));
for (let i = 0; i < 80; i++) { const m = await page1.evaluate(() => localStorage.getItem('notelikeus-deleted-account-cleanup')); if (m && m.includes(userA.id)) { log('tab1 marker present'); break; } await sleep(100); }
await snap(page1, 'tab1-marker-set'); await snap(page2, 'tab2-marker-set');

log('tab2: switch to B');
await page2.bringToFront(); await sleep(300);
if ((await page2.locator('#test-login-email').count()) === 0) {
  try {
    await page2.getByRole('button', { name: 'Account and settings', exact: true }).first().click();
    await page2.getByRole('main', { name: 'Settings' }).waitFor({ state: 'visible', timeout: 10000 });
    await page2.getByRole('button', { name: /^Sign out/ }).first().click();
    const sd = page2.getByRole('dialog'); await sd.waitFor({ state: 'visible', timeout: 10000 });
    await sd.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page2.locator('#test-login-email').waitFor({ state: 'visible', timeout: 20000 });
    log('tab2 signed out via UI');
  } catch (e) { log('tab2 signout attempt error', String(e).slice(0, 120)); }
} else { log('tab2 already signed out (realtime auto-detected)'); }
const emailB = `qa3-f11d-b-${Date.now()}@example.com`;
await createAccount(page2, emailB);
const userB = await findUser(emailB);
const titleB = `F11 D B note ${Date.now()}`;
await createNote(page2, titleB, 'B own body');
log('B created with note', userB.id);
await snap(page1, 'tab1-after-B-created'); await snap(page2, 'tab2-after-B-created');

log('waiting for tab1 delayed cleanup to finish (7s)');
await sleep(7000);
await snap(page1, 'tab1-after-cleanup'); await snap(page2, 'tab2-after-cleanup');

log('reload tab2');
await page2.reload(); await boot(page2); await sleep(1500);
await snap(page2, 'tab2-after-reload-1.5s');
await sleep(4000);
await snap(page2, 'tab2-after-reload-5.5s');
log('reload tab1');
await page1.reload(); await boot(page1); await sleep(1500);
await snap(page1, 'tab1-after-reload');
await page2.screenshot({ path: '/tmp/notelikeus-phase4-qa/evidence/probe-f11-d-tab2.png' });
await page1.screenshot({ path: '/tmp/notelikeus-phase4-qa/evidence/probe-f11-d-tab1.png' });
log('B still in auth?', Boolean(await findUser(emailB)));
await browser.close();

import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync('/tmp/notelikeus-phase3-qa/qa-supabase.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).replace(/^"|"$/g,'')];}));
const base='http://127.0.0.1:4180';
const email=`delprobe-${Date.now()}@example.com`, PASSWORD='e2e-password-123';
const browser=await chromium.launch({headless:true});
const c1=await browser.newContext({viewport:{width:1280,height:800}}), d1=await c1.newPage();
const logs=[]; d1.on('console',m=>logs.push(`[d1 ${m.type()}] ${m.text()}`));
async function createAccount(page,email){await page.goto(base+'/');await page.waitForFunction(()=>!document.querySelector('#boot-splash'));await page.locator('#test-login-email').waitFor({state:'visible',timeout:20000});await page.locator('#test-login-email').fill(email);await page.locator('#test-login-password').fill(PASSWORD);await page.getByRole('button',{name:'Create account',exact:true}).click();await page.locator('#test-login-email').waitFor({state:'detached',timeout:30000});await page.waitForFunction(()=>window.__NOTELIKEUS_NOTES_STORE__?.getState().status==='ready');}
async function signIn(page,email){await page.goto(base+'/');await page.waitForFunction(()=>!document.querySelector('#boot-splash'));await page.locator('#test-login-email').waitFor({state:'visible',timeout:20000});await page.locator('#test-login-email').fill(email);await page.locator('#test-login-password').fill(PASSWORD);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.locator('#test-login-email').waitFor({state:'detached',timeout:30000});await page.waitForFunction(()=>window.__NOTELIKEUS_NOTES_STORE__?.getState().status==='ready');}
await createAccount(d1,email);
const title=`Deleted account note ${Date.now()}`;
await d1.getByRole('button',{name:'New note',exact:true}).first().click();
await d1.getByRole('textbox',{name:'Note body'}).waitFor({state:'visible',timeout:15000});
await d1.getByRole('textbox',{name:'Note title'}).first().fill(title);
await d1.getByRole('textbox',{name:'Note body'}).first().fill('secret before deletion');
await d1.waitForTimeout(1300);
await d1.keyboard.press('Escape');
await d1.getByRole('heading',{name:title,exact:true,level:2}).first().waitFor({state:'visible',timeout:15000});
await d1.waitForTimeout(1200);
// Device 2 signs in before deletion
const c2=await browser.newContext({viewport:{width:1280,height:800}}), d2=await c2.newPage();
const logs2=[]; d2.on('console',m=>logs2.push(`[d2 ${m.type()}] ${m.text()}`));
const reqs=[]; d2.on('response',r=>{if(r.url().includes('56326')) reqs.push(`${r.status()} ${r.request().method()} ${r.url().replace('http://127.0.0.1:56326','')}`);});
await signIn(d2,email);
await d2.getByRole('heading',{name:title,exact:true,level:2}).first().waitFor({state:'visible',timeout:20000});
console.log('device2 sees note before deletion: yes');
// Delete account from device 1 via worker API using the page session token
const token = await d1.evaluate(async()=>{const s=await (await import('/src/lib/auth/supabaseAuth.ts')).default; return null;}).catch(()=>null);
// Simpler: use UI deletion.
await d1.getByRole('button',{name:'Account and settings',exact:true}).first().click();
await d1.getByRole('main',{name:'Settings'}).waitFor({state:'visible'});
await d1.getByRole('button',{name:/^Delete account/}).first().click();
const dlg=d1.getByRole('dialog'); await dlg.waitFor({state:'visible'});
await dlg.getByLabel(/Type DELETE to confirm/).fill('DELETE');
await dlg.getByRole('button',{name:'Delete account',exact:true}).click();
await d1.locator('#test-login-email').waitFor({state:'visible',timeout:30000});
console.log('device1 deleted account and is at auth gate');
// Now device 2 reloads
reqs.length=0; logs2.length=0;
await d2.reload();
await d2.waitForFunction(()=>!document.querySelector('#boot-splash'));
await d2.waitForTimeout(8000);
const state = await d2.evaluate(()=>({
  url:location.href,
  authEmailVisible: !!document.querySelector('#test-login-email'),
  cardVisible: !!document.querySelector('h2') && [...document.querySelectorAll('h2')].some(h=>h.textContent?.includes('Deleted account note')),
  headings: [...document.querySelectorAll('h1,h2')].map(h=>h.textContent?.trim()).slice(0,8),
  bodyText: document.body.innerText.split('\n').filter(x=>x.trim()).slice(0,25),
  notes: window.__NOTELIKEUS_NOTES_STORE__?.getState().notes?.map(n=>n.title),
  syncError: window.__NOTELIKEUS_NOTES_STORE__?.getState().syncError ?? null,
  status: window.__NOTELIKEUS_NOTES_STORE__?.getState().status,
  toast: document.querySelector('[data-testid="toast"]')?.textContent ?? null,
}));
console.log('--- device2 after reload (8s) ---');
console.log(JSON.stringify(state,null,2));
console.log('--- device2 network ---'); console.log(reqs.join('\n'));
console.log('--- device2 console ---'); console.log(logs2.slice(-12).join('\n'));
// Trigger a visibility change / focus-like reconcile
await d2.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
await d2.waitForTimeout(4000);
const after = await d2.evaluate(()=>({
  authEmailVisible: !!document.querySelector('#test-login-email'),
  headings: [...document.querySelectorAll('h1,h2')].map(h=>h.textContent?.trim()).slice(0,8),
  notes: window.__NOTELIKEUS_NOTES_STORE__?.getState().notes?.map(n=>n.title),
}));
console.log('--- device2 after synthetic visibilitychange + 4s ---'); console.log(JSON.stringify(after,null,2));
console.log('--- device2 network after visibility ---'); console.log(reqs.slice(-10).join('\n'));
console.log('--- device2 console after visibility ---'); console.log(logs2.slice(-8).join('\n'));
await browser.close();

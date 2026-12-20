import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync('/tmp/notelikeus-phase4-qa/qa-supabase.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).replace(/^"|"$/g,'')];}));
const base='http://127.0.0.1:4173', API=env.API_URL, SERVICE=env.SERVICE_ROLE_KEY;
const admin=async(p,o={})=>fetch(API+p,{...o,headers:{apikey:SERVICE,Authorization:`Bearer ${SERVICE}`,'Content-Type':'application/json',...(o.headers??{})}});
const findUser=async(email)=>{const b=await (await admin('/auth/v1/admin/users?page=1&per_page=1000')).json();return (Array.isArray(b)?b:b.users??[]).find(u=>u.email===email)??null;};
const PASSWORD='e2e-password-123';
const seed=process.argv[2]??'fail-owner';
const browser=await chromium.launch({headless:true});
const ctx1=await browser.newContext({viewport:{width:1280,height:800}}), d1=await ctx1.newPage();
const email=`probe-f11-${Date.now()}@example.com`;
async function boot(p){await p.waitForFunction(()=>!document.querySelector('#boot-splash'),null,{timeout:30000});}
async function createAccount(p,email){await p.goto(base+'/');await boot(p);await p.locator('#test-login-email').fill(email);await p.locator('#test-login-password').fill(PASSWORD);await p.getByRole('button',{name:'Create account',exact:true}).click();await p.locator('#test-login-email').waitFor({state:'detached',timeout:30000});await p.waitForFunction(()=>window.__NOTELIKEUS_NOTES_STORE__?.getState().status==='ready',null,{timeout:20000});}
await createAccount(d1,email);
const title=`probe note ${Date.now()}`;
const wr=d1.waitForResponse(r=>r.ok()&&r.request().method()==='POST'&&r.url().includes('/rpc/apply_note_change'),{timeout:30000});
await d1.getByRole('button',{name:'New note',exact:true}).first().click();
await d1.getByRole('textbox',{name:'Note body'}).waitFor({state:'visible',timeout:15000});
await d1.getByRole('textbox',{name:'Note title'}).first().fill(title);
await d1.getByRole('textbox',{name:'Note body'}).first().fill('probe body');
await d1.keyboard.press('Escape');await d1.getByRole('heading',{name:title,exact:true,level:2}).first().waitFor({state:'visible',timeout:20000});await wr;
const u=await findUser(email);
const ctx2=await browser.newContext({viewport:{width:1280,height:800}}), d2=await ctx2.newPage();
const reqs=[]; d2.on('response',r=>{if(/auth\/v1|rest\/v1\/rpc\/(pull_changes|apply_note_change)|rest\/v1\/account_sync_state/.test(r.url())) reqs.push(`${r.status()} ${r.request().method()} ${r.url().replace(API,'')}`);});
await d2.goto(base+'/');await boot(d2);await d2.locator('#test-login-email').fill(email);await d2.locator('#test-login-password').fill(PASSWORD);await d2.getByRole('button',{name:'Sign in',exact:true}).click();await d2.locator('#test-login-email').waitFor({state:'detached',timeout:30000});await d2.waitForFunction(()=>window.__NOTELIKEUS_NOTES_STORE__?.getState().status==='ready',null,{timeout:20000});
await d2.getByRole('heading',{name:title,exact:true,level:2}).first().waitFor({state:'visible',timeout:30000});
// delete on device 1
const d1a=await ctx1.newPage();await d1a.goto(base+'/');await boot(d1a);
await d1a.getByRole('button',{name:'Account and settings',exact:true}).first().click();
await d1a.getByRole('main',{name:'Settings'}).waitFor({state:'visible',timeout:15000});
await d1a.getByRole('button',{name:/^Delete account/}).first().click();
const dlg=d1a.getByRole('dialog');await dlg.waitFor({state:'visible',timeout:15000});
await dlg.getByLabel(/Type DELETE to confirm/).fill('DELETE');
await dlg.getByRole('button',{name:'Delete account',exact:true}).click();
await d1a.locator('#test-login-email').waitFor({state:'visible',timeout:30000});
const gone=await (async()=>{for(let i=0;i<60;i++){if(!(await findUser(email)))return true;await new Promise(r=>setTimeout(r,300));}return false;})();
console.log('deleted user gone:',gone);
await ctx2.addInitScript(()=>{
  const t0=performance.now();
  const log=(...a)=>console.log('[init-diag]', Math.round(performance.now()-t0), ...a);
  try {
    const si=Storage.prototype.setItem, ri=Storage.prototype.removeItem;
    Storage.prototype.setItem=function(k,v){ if(String(k).includes('deleted-account-cleanup')) log('localStorage.setItem',k,String(v).slice(0,120)); return si.call(this,k,v); };
    Storage.prototype.removeItem=function(k){ if(String(k).includes('deleted-account-cleanup')) log('localStorage.removeItem',k); return ri.call(this,k); };
  } catch(e){ log('wrap err', String(e)); }
  try {
    new MutationObserver(()=>{ const a=document.querySelector('[role=alert]'); if(a && a.dataset.qa3!==a.textContent){ a.dataset.qa3=a.textContent; log('ALERT:', a.textContent.slice(0,120)); } }).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
  } catch(e){ log('mo err', String(e)); }
  const KEY='qa3-fault';
  let armed=false;
  Object.defineProperty(window,'__NOTELIKEUS_TEST_FAULTS__',{configurable:true,get(){return undefined;},set(value){
    const fault=localStorage.getItem(KEY); localStorage.removeItem(KEY);
    console.log('[init-fault] assigned; fault=',fault);
    if(!armed&&fault){armed=true;try{if(fault==='fail-owner')value.failNextOwnerClear();else if(fault==='fail-pending')value.failNextPendingAttachmentsClear();else if(fault.startsWith('delay-owner:'))value.delayNextOwnerClear(Number(fault.split(':')[1]));}catch(e){console.error('[init-fault] err',e);}}
    Object.defineProperty(window,'__NOTELIKEUS_TEST_FAULTS__',{value,writable:true,configurable:true});
  }});
});
d2.on('console',m=>{console.log('[d2 console]',m.type(),m.text().slice(0,260));});
const tstart=Date.now();
d2.on('request',r=>{if(/auth\/v1|rest\/v1\/rpc\/|account_deletion|account_sync_state/.test(r.url())) console.log(`[d2 req +${Date.now()-tstart}ms]`, r.method(), r.url().replace(API,''));});
d2.on('pageerror',e=>console.log('[d2 pageerror]',String(e).slice(0,200)));
await d2.evaluate(({k,v})=>localStorage.setItem(k,v),{k:'qa3-fault',v:seed});
const t0=Date.now();
await d2.reload();
for(let i=0;i<12;i++){await d2.waitForTimeout(1000);try{const snap=await d2.evaluate(()=>({auth:!!document.querySelector('#test-login-email'),alert:(document.querySelector('[role=alert]')?.textContent??'').trim().slice(0,80),body:(document.body.textContent??'').replace(/\s+/g,' ').slice(0,140),marker:localStorage.getItem('notelikeus-deleted-account-cleanup'),store:(()=>{const s=window.__NOTELIKEUS_NOTES_STORE__?.getState();return s?{status:s.status,notes:s.notes?.length,error:s.error??null}:null})()}));console.log(`t+${i+1}s`,JSON.stringify(snap));}catch(e){console.log(`t+${i+1}s evalerr`,String(e).slice(0,100));}}
await d2.screenshot({path:'/tmp/notelikeus-phase4-qa/evidence/probe-f11.png'});
console.log('reqs:',JSON.stringify(reqs.slice(-15),null,1));
console.log('localStorage keys:',JSON.stringify(await d2.evaluate(()=>Object.keys(localStorage))));
await browser.close();

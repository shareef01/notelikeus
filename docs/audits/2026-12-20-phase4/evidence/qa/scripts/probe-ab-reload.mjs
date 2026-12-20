import { chromium } from '@playwright/test';
const base=process.env.FLOW_URL??'http://127.0.0.1:4173';
const PASSWORD='e2e-password-123';
const browser=await chromium.launch({headless:true});
const ctx=await browser.newContext({viewport:{width:1280,height:800}});
const p=await ctx.newPage();
const boot=()=>p.waitForFunction(()=>!document.querySelector('#boot-splash'),null,{timeout:30000});
async function create(email){await p.goto(base+'/');await boot();await p.locator('#test-login-email').fill(email);await p.locator('#test-login-password').fill(PASSWORD);await p.getByRole('button',{name:'Create account',exact:true}).click();await p.locator('#test-login-email').waitFor({state:'detached',timeout:30000});await p.waitForFunction(()=>window.__NOTELIKEUS_NOTES_STORE__?.getState().status==='ready',null,{timeout:20000});}
const snap=async(name)=>{const s=await p.evaluate(()=>({auth:!!document.querySelector('#test-login-email'),hint:localStorage.getItem('notelikeus-had-session'),lastMerged:localStorage.getItem('notelikeus-last-merged-user'),token:!!localStorage.getItem('sb-127-auth-token'),tokenSub:(()=>{try{const t=JSON.parse(localStorage.getItem('sb-127-auth-token')).access_token;return JSON.parse(atob(t.split('.')[1])).sub}catch{return null}})(),body:(document.body.textContent??'').replace(/\s+/g,' ').match(/SIGNED IN[^S]{0,50}|Welcome to Notelikeus/)?.[0]}));console.log(name,JSON.stringify(s));};
const eA=`probe-ab-a-${Date.now()}@example.com`, eB=`probe-ab-b-${Date.now()}@example.com`;
await create(eA); await snap('after-A');
// sign out via UI
await p.getByRole('button',{name:'Account and settings',exact:true}).first().click();
await p.getByRole('main',{name:'Settings'}).waitFor({state:'visible',timeout:15000});
await p.getByRole('button',{name:/^Sign out/}).first().click();
const dlg=p.getByRole('dialog');await dlg.waitFor({state:'visible',timeout:10000});
await dlg.getByRole('button',{name:'Sign out',exact:true}).click();
await p.locator('#test-login-email').waitFor({state:'visible',timeout:20000});
await snap('after-signout-A');
await create(eB); await snap('after-create-B');
await p.reload(); await boot(); await p.waitForTimeout(2000); await snap('after-reload-B');
await browser.close();

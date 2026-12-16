// Shared by upgrade.mjs and clients.mjs. LOCAL ONLY: local Supabase (web/.env.e2e), local wrangler dev on 8787.
// Run from the repo root: node .audit/qualify/<script>.mjs   (needs API keys in env: ANON_KEY, SERVICE_ROLE_KEY)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const web = resolve('web');
export const { chromium, expect } = createRequire(join(web, 'package.json'))('@playwright/test');
export const API = 'http://127.0.0.1:54326';
const MAIL = 'http://127.0.0.1:54324';
const SERVICE = process.env.SERVICE_ROLE_KEY;
const ANON = process.env.ANON_KEY;
if (!SERVICE || !ANON) throw new Error('ANON_KEY and SERVICE_ROLE_KEY of the LOCAL stack are required');
export const work = join(tmpdir(), 'notelikeus-qualify');
export const PORT = 4199;
export const URL_ = `http://localhost:${PORT}/`;
export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpa9QAAAABJRU5ErkJggg==';

const run = (c, a, cwd) => execFileSync(c, a, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
export function build(ref, name) {
  const out = join(work, name);
  if (existsSync(join(out, 'index.html'))) return out;
  const source = join(work, `${name}-src`);
  rmSync(source, { recursive: true, force: true });
  mkdirSync(source, { recursive: true });
  run('git', ['archive', '--output', join(work, `${name}.tar`), ref], web);
  run('tar', ['-xf', join(work, `${name}.tar`), '-C', source], web);
  symlinkSync(join(web, 'node_modules'), join(source, 'node_modules'));
  run('cp', [join(web, '.env.e2e'), source], web);
  run('npx', ['vite', 'build', '--mode', 'e2e', '--outDir', out], source);
  return out;
}

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
export async function serve(dirs) {
  const state = { root: dirs[0] };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const search = path.startsWith('/assets/') ? [state.root, ...dirs] : [state.root];
    for (const file of [path === '/' ? '/index.html' : path, '/index.html']) {
      for (const dir of search) {
        try {
          const body = await readFile(join(dir, file));
          res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
          return res.end(body);
        } catch { /* next */ }
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(PORT, done));
  state.close = () => server.close();
  return state;
}

let failures = 0;
export function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  [${detail}]` : ''}`);
}
export const finish = () => { console.log(failures ? `${failures} failed` : 'all passed'); return failures; };

const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };
export const rows = async (table, ownerId) =>
  (await fetch(`${API}/rest/v1/${table}?owner_id=eq.${ownerId}&select=*`, { headers: admin })).json();
export async function userId(email) {
  const { users } = await (await fetch(`${API}/auth/v1/admin/users?per_page=1000`, { headers: admin })).json();
  return users.find((u) => u.email === email)?.id;
}

/** The six-digit code the local mail catcher received after [since]. */
async function mailedCode(email, since) {
  for (let i = 0; i < 100; i += 1) {
    const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    const message = found.messages?.find((m) => Date.parse(m.Created) >= since - 1000);
    if (message) {
      const body = await (await fetch(`${MAIL}/api/v1/message/${message.ID}`)).json();
      const code = body.Text.match(/\b\d{6}\b/)?.[0];
      if (code) return code;
    }
    await new Promise((f) => setTimeout(f, 200));
  }
  throw new Error('no sign-in code arrived in the local mail catcher');
}

// ---- UI -------------------------------------------------------------------------------------------
export const btn = (p, name) => p.getByRole('button', { name, exact: true }).first();
export const card = (p, t) => p.getByRole('heading', { level: 2, name: t, exact: true }).first();
export const titleBox = (p) => p.getByRole('textbox', { name: 'Note title' }).first();
export const bodyBox = (p) => p.getByRole('textbox', { name: 'Note body' }).first();
export const shows = (p, t, ms = 15000) => card(p, t).waitFor({ timeout: ms }).then(() => true, () => false);
export const open = (p, t) => p.getByRole('button', { name: new RegExp(`^${t}(,.*)?$`) }).first().click({ timeout: 15000 });
export const back = async (p) => {
  const b = p.getByRole('button', { name: /\bback\b/i }).first();
  if (await b.count()) await b.click(); else await p.keyboard.press('Escape');
  await p.waitForTimeout(700);
};
export async function newNote(p, title, body, extra) {
  const fresh = btn(p, 'New note');
  if (await fresh.isVisible().catch(() => false)) await fresh.click(); else await btn(p, 'Add note').click();
  await expect(bodyBox(p)).toBeFocused({ timeout: 15000 });
  await titleBox(p).fill(title);
  if (body) await bodyBox(p).fill(body);
  if (extra) await extra(p);
  await p.waitForTimeout(1500);
  await back(p);
  await card(p, title).waitFor({ timeout: 15000 });
}
export async function addImage(p) {
  await bodyBox(p).focus();
  await p.evaluate((data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG);
  await p.getByRole('button', { name: 'Open image' }).first().waitFor({ timeout: 15000 });
}
export async function labelAndRemind(p, label) {
  await btn(p, 'More options').click();
  await p.getByRole('textbox', { name: 'New label name' }).fill(label);
  await btn(p, 'Add').click();
  await btn(p, 'In 1 hour').click();
  await p.waitForTimeout(800);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(600);
}
export async function trash(p, title) {
  await p.getByRole('checkbox', { name: `Select ${title}` }).first().click({ force: true });
  await p.getByRole('button', { name: 'Move to trash', exact: true }).first().click();
  await expect(card(p, title)).toHaveCount(0, { timeout: 10000 });
  const clear = p.getByRole('button', { name: 'Clear selection', exact: true });
  if (await clear.isVisible().catch(() => false)) await clear.click({ timeout: 2000 }).catch(() => {});
}
export async function emptyTrash(p) {
  const nav = p.getByRole('button', { name: /^Trash/ }).first();
  if (!(await nav.isVisible().catch(() => false))) await btn(p, 'Open menu').click();
  await nav.click();
  await p.getByRole('button', { name: 'Empty trash' }).first().click();
  await p.getByRole('dialog').getByRole('button', { name: 'Empty trash' }).click();
  await p.waitForTimeout(1500);
}
export async function signIn(p, email) {
  const enter = p.getByRole('button', { name: 'Sign in', exact: true }).first();
  await p.getByPlaceholder('you@example.com').or(enter).or(p.getByRole('button', { name: 'Open menu', exact: true })).first().waitFor({ timeout: 20000 });
  if (!(await p.getByPlaceholder('you@example.com').isVisible().catch(() => false))) {
    if (!(await enter.isVisible().catch(() => false))) await btn(p, 'Open menu').click();
    await enter.click();
  }
  await p.getByPlaceholder('you@example.com').fill(email);
  const since = Date.now();
  await btn(p, 'Send code').click();
  const code = await mailedCode(email, since);
  await p.locator('input[autocomplete="one-time-code"]').fill(code);
  await p.locator('form button[type="submit"]').first().click();
}
/** Headless Chromium reports notifications as denied; stubs that one API, as e2e/reminders.spec.ts does. */
export const grantNotifications = (context) => context.addInitScript(() => {
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
  Object.defineProperty(Notification, 'requestPermission', { configurable: true, value: async () => 'granted' });
});
/** Every row of every IndexedDB store, binary values as short digests, plus localStorage key names. */
export const dump = (p) => p.evaluate(async () => {
  const digest = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
  const plain = async (v) => {
    if (v instanceof CryptoKey) return `CryptoKey:${v.algorithm.name}:${v.extractable}`;
    if (v instanceof Blob) return `Blob:${v.size}:${await digest(await v.arrayBuffer())}`;
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return `bytes:${v.byteLength}:${await digest(v)}`;
    if (Array.isArray(v)) return Promise.all(v.map(plain));
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = await plain(v[k]); return o; }
    return v;
  };
  const out = {};
  for (const { name, version } of await indexedDB.databases()) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    out[name] = { version, stores: {} };
    for (const store of db.objectStoreNames) {
      const get = (method) => new Promise((res) => { const r = db.transaction(store).objectStore(store)[method](); r.onsuccess = () => res(r.result); });
      const [keys, values] = [await get('getAllKeys'), await get('getAll')];
      out[name].stores[store] = {};
      for (let i = 0; i < keys.length; i += 1) out[name].stores[store][JSON.stringify(keys[i])] = await plain(values[i]);
    }
    db.close();
  }
  out.localStorage = Object.keys(localStorage).sort();
  return out;
});
export const version = (p) => p.evaluate(async () => (await indexedDB.databases()).find((d) => d.name === 'notelikeus-notes')?.version);
export const bodyText = (p) => bodyBox(p).evaluate((el) => (el.value ?? el.innerText).trim(), null, { timeout: 15000 });
export const hasImage = (p) => p.getByRole('button', { name: 'Open image' }).first().waitFor({ timeout: 15000 }).then(() => true, () => false);

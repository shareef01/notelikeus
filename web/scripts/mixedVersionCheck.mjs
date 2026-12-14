// Runs a released web build and the working tree's build in one browser profile and fails if the
// released one can still overwrite, or if updating loses an edit. Not part of CI: it needs git
// history and two builds. See docs/DEPLOYMENT_RUNBOOK.md, "Web local database version".
//
//   node scripts/mixedVersionCheck.mjs [released-ref]
//
// The default is the last commit whose build used local database version 2.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ref = process.argv[2] ?? 'a999e15b4c74e91e2e9d5a8712bc8bea825d1fd4';
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'mixed-version-'));
const oldDir = join(work, 'released');
const newDir = join(work, 'candidate');
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
const build = (cwd, out) => run('npx', ['vite', 'build', '--mode', 'e2e', '--outDir', out], cwd);

// Run from web/, the archive holds that folder alone.
const source = join(work, 'source');
mkdirSync(source);
run('git', ['archive', '--output', join(work, 'released.tar'), ref], web);
run('tar', ['-xf', join(work, 'released.tar'), '-C', source], web);
symlinkSync(join(web, 'node_modules'), join(source, 'node_modules'));
build(source, oldDir);
build(web, newDir);

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
let root = oldDir;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  // Hashed assets of either build stay available, as they do while a tab is still open.
  const dirs = path.startsWith('/assets/') ? [root, oldDir, newDir] : [root];
  for (const file of [path === '/' ? '/index.html' : path, '/index.html']) {
    for (const dir of dirs) {
      try {
        const body = await readFile(join(dir, file));
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
        return res.end(body);
      } catch { /* the next candidate */ }
    }
  }
  res.writeHead(404).end();
});
await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();

let failures = 0;
function check(name, ok) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}
const card = (page, title) => page.getByRole('heading', { level: 2, name: title, exact: true }).first();
const shows = (page, title) => card(page, title).waitFor({ timeout: 8000 }).then(() => true, () => false);
const mainOf = async (dir) => (await readFile(join(dir, 'index.html'), 'utf8')).match(/assets\/(main-[\w-]+\.js)/)[1];
const runs = async (page, dir) => {
  const main = await mainOf(dir);
  return page.evaluate((name) => [...document.scripts].some((s) => s.src.endsWith(name)), main);
};
const version = (page) => page.evaluate(async () => (await indexedDB.databases()).find((d) => d.name === 'notelikeus-notes')?.version);
const back = (page) => page.getByRole('button', { name: /back/i }).first().click();
const titleBox = (page) => page.getByRole('textbox', { name: 'Note title' }).first();

/** A released tab holding one saved note, optionally under its service worker. */
async function releasedTab(serviceWorkers) {
  root = oldDir;
  const context = await browser.newContext({ serviceWorkers });
  const old = await context.newPage();
  await old.goto(url);
  if (serviceWorkers === 'allow') {
    await old.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
    await old.reload();
  }
  await old.getByRole('button', { name: 'Continue without an account' }).click();
  await old.getByRole('button', { name: /new note/i }).first().click();
  await titleBox(old).fill('first words');
  await back(old);
  await card(old, 'first words').waitFor();
  return { context, old };
}

async function candidateRewrites(context) {
  root = newDir;
  const next = await context.newPage();
  await next.goto(url);
  await card(next, 'first words').waitFor({ timeout: 10000 });
  await next.getByRole('button', { name: 'first words', exact: true }).click();
  await titleBox(next).fill('newer words');
  await back(next);
  await card(next, 'newer words').waitFor();
  return next;
}

{ // A released tab that has not reloaded, acting on what it still shows.
  const { context, old } = await releasedTab('block');
  const next = await candidateRewrites(context);
  check('the candidate opens database version 3 beside a released tab', (await version(next)) === 3);
  await card(old, 'first words').hover({ force: true });
  await old.getByRole('button', { name: 'Pin note', exact: true }).first().click();
  await old.waitForTimeout(1500);
  await next.reload();
  check('a released tab cannot pin old words over newer ones', await shows(next, 'newer words'));
  await context.close();
}

{ // The same with an editor open.
  const { context, old } = await releasedTab('block');
  await old.getByRole('button', { name: 'first words', exact: true }).click();
  await titleBox(old).waitFor();
  const next = await candidateRewrites(context);
  await titleBox(old).fill('old tab draft');
  await old.waitForTimeout(2500);
  check('the released editor says it could not save', (await old.getByText('Couldn’t save').count()) > 0);
  check('and keeps its draft on screen', (await titleBox(old).inputValue()) === 'old tab draft');
  let prompted = false;
  old.on('dialog', (dialog) => { prompted ||= dialog.type() === 'beforeunload'; void dialog.dismiss(); });
  await old.close({ runBeforeUnload: true });
  await next.waitForTimeout(1000);
  check('closing it asks first', prompted);
  await next.reload();
  check('the newer words survive', await shows(next, 'newer words'));
  await context.close();
}

{ // The ordinary update, with an edit still inside the released editor's autosave delay.
  const { context, old } = await releasedTab('allow');
  await old.getByRole('button', { name: 'first words', exact: true }).click();
  let reloads = 0;
  old.on('load', () => { reloads += 1; });
  root = newDir;
  const next = await context.newPage();
  await next.goto(url);
  await titleBox(old).fill('typed as the update arrived');
  const waiting = await next.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    for (let i = 0; i < 100 && !registration.waiting; i++) await new Promise((f) => setTimeout(f, 50));
    return !!registration.waiting;
  });
  check('the candidate worker waits', waiting);
  await old.waitForTimeout(5000);
  check('the released tab is not reloaded', reloads === 0 && (await runs(old, oldDir)));
  check('every new tab still gets the released build', await runs(next, oldDir));
  await next.reload();
  check('the released tab saved the edit', await shows(next, 'typed as the update arrived'));
  await old.close();
  await next.close();
  await new Promise((done) => setTimeout(done, 3000));
  const later = await context.newPage();
  await later.goto(url);
  await later.waitForTimeout(3000);
  await later.reload();
  check('once all tabs close, the candidate runs', await runs(later, newDir));
  check('at database version 3 with the notes kept', (await version(later)) === 3 && (await shows(later, 'typed as the update arrived')));
  await context.close();
}

{ // Exceptional: a hard reload fetches the candidate past the released worker.
  const { context, old } = await releasedTab('allow');
  await old.getByRole('button', { name: 'first words', exact: true }).click();
  let reloads = 0;
  old.on('load', () => { reloads += 1; });
  old.on('dialog', (dialog) => void dialog.dismiss());
  root = newDir;
  const next = await context.newPage();
  const session = await context.newCDPSession(next);
  await session.send('Network.enable');
  await session.send('Network.setBypassServiceWorker', { bypass: true });
  await next.goto(url);
  await card(next, 'first words').waitFor({ timeout: 15000 });
  await titleBox(old).fill('draft typed after upgrade');
  await old.waitForTimeout(2500);
  // The worst case: the candidate worker takes over while the released tab is still open.
  await next.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    await new Promise((f) => setTimeout(f, 3000));
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
  });
  await old.waitForTimeout(8000);
  check('a released draft that failed to save survives a forced takeover',
    reloads === 0 && (await titleBox(old).inputValue()) === 'draft typed after upgrade');
  await context.close();
}

await browser.close();
server.close();
rmSync(work, { recursive: true, force: true });
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);

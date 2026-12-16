// A profile that ran a999e15b (IndexedDB 2), updated in place to 0f95355f by the ordinary service-worker path.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as q from './lib.mjs';
const { check, expect } = q;

const oldDir = q.build('a999e15b', 'released');
const newDir = q.build('0f95355f', 'candidate');
const server = await q.serve([oldDir, newDir]);
const profile = join(q.work, 'profile');
rmSync(profile, { recursive: true, force: true });
const EMAIL = `upgrade-${Date.now()}@notelikeus.test`;
const errors = [];

async function launch({ cloud = true, offline = false } = {}) {
  const context = await q.chromium.launchPersistentContext(profile, { viewport: { width: 1280, height: 850 } });
  await q.grantNotifications(context);
  if (!cloud) await context.route(/127\.0\.0\.1:(54326|8787)/, (r) => r.abort());
  if (offline) await context.setOffline(true);
  const page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.DEBUG_NET) {
    page.on('console', (m) => { if (/warn|error/.test(m.type())) console.log('    console:', m.text().slice(0, 220)); });
    page.on('response', (r) => { if (/54326|8787/.test(r.url())) console.log('    net:', r.request().method(), new URL(r.url()).pathname.slice(0, 80), r.status()); });
  }
  await page.goto(q.URL_);
  return { context, page };
}
const { readFileSync } = await import('node:fs');
const mainOf = (dir) => readFileSync(join(dir, 'index.html'), 'utf8').match(/assets\/main-[\w-]+\.js/)[0];
const running = (page) => page.evaluate(() => [...document.scripts].map((s) => s.src).join(' '));

// ---- seed on the released build -------------------------------------------------------------------
let { context, page } = await launch();
await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
await page.reload();
await q.btn(page, 'Continue without an account').click();
await q.newNote(page, 'guest plain', 'guest body');
await q.newNote(page, 'guest tagged', 'has label and reminder', (p) => q.labelAndRemind(p, 'guestlabel'));
await q.newNote(page, 'guest pictured', 'has image', q.addImage);
await q.newNote(page, 'guest binned', 'in trash');
await q.trash(page, 'guest binned');
check('released build seeded guest notes', await q.shows(page, 'guest pictured'));

await q.signIn(page, EMAIL);
const later = q.btn(page, 'Keep separate');
if (await later.waitFor({ timeout: 10000 }).then(() => true, () => false)) await later.click();
await q.expect(q.btn(page, 'New note').or(q.btn(page, 'Add note'))).toBeVisible({ timeout: 20000 });
await q.newNote(page, 'acct edited', 'cloud body');
await q.newNote(page, 'acct doomed', 'to be deleted forever');
await q.newNote(page, 'acct steady', 'untouched');
// The image goes on after the note's first sync; before it, the upload is refused (NEW-30, newnote-image.mjs).
await page.waitForTimeout(4000);
await q.open(page, 'acct steady');
await q.addImage(page);
await page.waitForTimeout(1500);
await q.back(page);
const uid = await q.userId(EMAIL);
await page.waitForTimeout(6000);
await expect.poll(async () => (await q.rows('notes', uid)).length, { timeout: 30000 }).toBe(3);
await expect.poll(async () => (await q.rows('note_attachments', uid)).filter((a) => a.committed_at).length, { timeout: 30000 }).toBe(1);
check('released build synced three account notes and one image', true);

// Cloud unreachable from here on: everything below stays pending.
await context.route(/127\.0\.0\.1:(54326|8787)/, (r) => r.abort());
await q.open(page, 'acct edited');
await q.bodyBox(page).fill('edited while unreachable');
await q.addImage(page);
await page.waitForTimeout(2000);
await q.back(page);
await q.newNote(page, 'acct staged', 'made while unreachable', async (p) => { await q.addImage(p); await q.labelAndRemind(p, 'acctlabel'); });
await q.trash(page, 'acct doomed');
await q.emptyTrash(page);
await page.getByRole('button', { name: /^Notes/ }).first().click();
await page.waitForTimeout(3000);
await page.reload();
await page.waitForTimeout(4000);
const before = await q.dump(page);
check('released profile is database version 2', before['notelikeus-notes'].version === 2);
const metaKey = JSON.stringify(uid);
const metaBefore = before['notelikeus-notes'].stores.meta[metaKey];
const pendingBefore = Object.keys(metaBefore.pendingPushes ?? {}).length;
const stagedBefore = Object.keys(before['notelikeus-notes'].stores.pendingAttachments).length;
check('pending edits and staged images exist before upgrade', pendingBefore >= 2 && stagedBefore >= 2,
  `pendingPushes=${pendingBefore} staged=${stagedBefore} meta=${Object.keys(metaBefore).join(',')}`);
writeFileSync(join(q.work, 'before.json'), JSON.stringify(before, null, 1));
await context.close();

// ---- the ordinary update ----------------------------------------------------------------------------
server.root = newDir;
({ context, page } = await launch({ cloud: false }));
await page.waitForTimeout(3000);
check('first launch after release still runs the old build', (await running(page)).includes(mainOf(oldDir)));
const waiting = await page.evaluate(async () => {
  const r = await navigator.serviceWorker.getRegistration();
  await r.update();
  for (let i = 0; i < 200 && !r.waiting && !(r.installing === null && i > 40); i += 1) await new Promise((f) => setTimeout(f, 50));
  return { waiting: !!r.waiting, active: r.active?.state };
});
console.log('    after update():', JSON.stringify(waiting));
await context.close();

({ context, page } = await launch({ cloud: false }));
await page.waitForTimeout(5000);
if (!(await running(page)).includes(mainOf(newDir))) { await page.reload(); await page.waitForTimeout(3000); }
check('after closing and reopening, the new build runs', (await running(page)).includes(mainOf(newDir)));
check('database migrated to version 3', (await q.version(page)) === 3);
for (const t of ['acct edited', 'acct staged', 'acct steady']) check(`account note shown offline-of-cloud: ${t}`, await q.shows(page, t));
check('permanently deleted note stays gone', (await q.card(page, 'acct doomed').count()) === 0);
const after = await q.dump(page);
writeFileSync(join(q.work, 'after.json'), JSON.stringify(after, null, 1));
const s = (d, name) => d['notelikeus-notes'].stores[name];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('pending pushes preserved', same(s(before, 'meta')[metaKey].pendingPushes, s(after, 'meta')[metaKey].pendingPushes));
for (const field of ['noteRevisions', 'lastRemoteRevision', 'wipeGeneration', 'lastAllocatedNoteId', 'knownCloudIds']) {
  check(`meta.${field} preserved`, same(s(before, 'meta')[metaKey][field], s(after, 'meta')[metaKey][field]));
}
check('staged attachment bytes preserved', same(s(before, 'pendingAttachments'), s(after, 'pendingAttachments')));
const changed = Object.keys(s(before, 'notes')).filter((k) => !same(s(before, 'notes')[k], s(after, 'notes')[k]));
check('every stored note row kept', Object.keys(s(before, 'notes')).every((k) => k in s(after, 'notes')),
  `${Object.keys(s(before, 'notes')).length} rows, ${changed.length} rewritten`);
const keyDbs = Object.keys(before).filter((n) => n !== 'notelikeus-notes' && n !== 'localStorage');
check('encryption key databases unchanged', keyDbs.length > 0 && keyDbs.every((n) => same(before[n], after[n])), keyDbs.join(','));
await q.open(page, 'acct staged');
check('staged image and body readable after upgrade',
  (await q.hasImage(page)) && (await q.bodyText(page)) === 'made while unreachable');
await q.btn(page, 'More options').click();
check('label and reminder kept',
  (await page.getByRole('dialog').last().getByText('acctlabel').count()) > 0 &&
  (await page.getByLabel('Reminder date and time').inputValue()) !== '');
await context.close();

// ---- offline restart --------------------------------------------------------------------------------
({ context, page } = await launch({ cloud: false, offline: true }));
check('offline restart loads the app and the edit', await q.shows(page, 'acct edited'));
await q.open(page, 'acct edited');
check('offline edit text intact', (await q.bodyText(page)) === 'edited while unreachable');
await context.close();

// ---- reconnect --------------------------------------------------------------------------------------
({ context, page } = await launch());
await expect.poll(async () => (await q.rows('notes', uid)).find((n) => n.title === 'acct edited')?.content, { timeout: 60000 })
  .toBe('edited while unreachable').then(() => check('pending edit reached the server', true), () => check('pending edit reached the server', false));
await page.waitForTimeout(8000);
const notes = await q.rows('notes', uid);
const images = (await q.rows('note_attachments', uid)).filter((a) => a.committed_at && !a.deleted_at);
const idOf = (t) => String(notes.find((n) => n.title === t)?.note_id);
check('image staged on an existing note uploaded', images.some((a) => String(a.note_id) === idOf('acct edited')), `committed=${images.length}`);
// NEW-30, pre-existing in a999e15b: a note first created with an image is never pushed. Kept locally.
console.log(`    KNOWN (NEW-30): 'acct staged' on server = ${notes.some((n) => n.title === 'acct staged')}`);
check('permanent delete reached the server', !notes.some((n) => n.title === 'acct doomed') && (await q.rows('note_tombstones', uid)).length >= 1);
check('no duplicate or conflicted copies', new Set(notes.map((n) => n.title)).size === notes.length && !notes.some((n) => n.title.includes('conflicted')), notes.map((n) => n.title).join(' | '));
const end = await q.dump(page);
const left = Object.keys(end['notelikeus-notes'].stores.meta[metaKey].pendingPushes ?? {});
const stagedId = Object.keys(end['notelikeus-notes'].stores.pendingAttachments).length;
check('only the NEW-30 note is left pending', left.length <= 1, `pending=${left.length} stagedImagesLeft=${stagedId}`);

// ---- the guest namespace, after signing out of nothing: read its rows back through the UI -----------
const guestRows = (d) => Object.keys(d['notelikeus-notes'].stores.notes).filter((k) => k.includes('__guest__'));
check('guest rows untouched by the upgrade', same(guestRows(before), guestRows(end)) && guestRows(before).every((k) => same(s(before, 'notes')[k], s(end, 'notes')[k])), `${guestRows(before).length} guest rows`);
const menu = q.btn(page, 'Sign out');
if (!(await menu.isVisible().catch(() => false))) await q.btn(page, 'Open menu').click().catch(() => q.btn(page, 'Account and settings').click());
await q.btn(page, 'Sign out').click();
await page.getByRole('button', { name: 'Sign out', exact: true }).last().click();
await page.waitForTimeout(3000);
const guest = q.btn(page, 'Continue without an account');
if (await guest.isVisible().catch(() => false)) await guest.click();
for (const t of ['guest plain', 'guest tagged', 'guest pictured']) check(`guest note readable after upgrade: ${t}`, await q.shows(page, t));
await q.open(page, 'guest pictured');
check('guest staged image readable', (await q.hasImage(page)));
await context.close();
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
server.close();
process.exit(q.finish() ? 1 : 0);

// Notes already stuck by NEW-30 on the released build, then the profile moves to the fixed build.
import * as q from './lib.mjs';
const { check, expect } = q;
const oldDir = q.build('0f95355f', 'candidate');
const newDir = q.build('c21bab71', 'build-c21bab71');
const server = await q.serve([oldDir, newDir]);
const browser = await q.chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' });
const page = await context.newPage();
await page.goto(q.URL_);
const email = `rescue-${Date.now()}@notelikeus.test`;
await q.signIn(page, email);
await q.btn(page, 'New note').or(q.btn(page, 'Add note')).first().waitFor();
const uid = await q.userId(email);
const titles = async () => (await q.rows('notes', uid)).map((n) => n.title).sort().join(',');
await q.newNote(page, 'stuck', 'trapped words', q.addImage);
await page.waitForTimeout(8000);
check('released build leaves the note on the device only', (await titles()) === '');
server.root = newDir;
await page.reload();
await expect.poll(titles, { timeout: 40000 }).toBe('stuck').then(() => check('after updating, the stuck note syncs', true), () => check('after updating, the stuck note syncs', false));
await expect.poll(async () => (await q.rows('note_attachments', uid)).filter((a) => a.committed_at && !a.deleted_at).length, { timeout: 30000 }).toBe(1)
  .then(() => check('and its image is committed', true), () => check('and its image is committed', false));
await browser.close();
server.close();
process.exit(q.finish() ? 1 : 0);

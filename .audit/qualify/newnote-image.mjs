// NEW-30: a note that gets an image before its first cloud push. node .audit/qualify/newnote-image.mjs [ref]
import * as q from './lib.mjs';
const ref = process.argv[2] ?? '0f95355f';
const dir = q.build(ref, { a999e15b: 'released', '0f95355f': 'candidate' }[ref] ?? `build-${ref}`);
const server = await q.serve([dir]);
const browser = await q.chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
const page = await context.newPage();
const refused = [];
page.on('response', (r) => { if (r.url().includes('8787') && r.status() === 403) refused.push(r.request().method()); });
await page.goto(q.URL_);
const email = `new30-${Date.now()}@notelikeus.test`;
await q.signIn(page, email);
await q.btn(page, 'New note').or(q.btn(page, 'Add note')).first().waitFor();
const uid = await q.userId(email);
const titles = async () => (await q.rows('notes', uid)).map((n) => n.title).sort().join(',');
const settle = () => page.waitForTimeout(8000);

await q.newNote(page, 'control', 'text first');
await settle();
await q.newNote(page, 'pasted at once', '', q.addImage);
await context.setOffline(true);
await q.newNote(page, 'made offline', 'words written offline', q.addImage);
await context.setOffline(false);
await settle();
await page.reload();
await settle();
console.log(`${ref} server notes: ${await titles()} | uploads refused 403: ${refused.length}`);
await q.open(page, 'made offline');
await q.bodyBox(page).click();
await page.keyboard.type(' edited again');
await q.back(page);
await settle();
console.log(`${ref} after a later edit: ${await titles()}`);
const committed = (await q.rows('note_attachments', uid)).filter((a) => a.committed_at && !a.deleted_at);
console.log(`${ref} committed images: ${committed.length}`);
const second = await (await browser.newContext({ viewport: { width: 1280, height: 850 } })).newPage();
await second.goto(q.URL_);
await q.signIn(second, email);
await q.btn(second, 'New note').or(q.btn(second, 'Add note')).first().waitFor();
for (const title of ['pasted at once', 'made offline edited again', 'made offline']) {
  if (!(await q.shows(second, title, 4000))) continue;
  await q.open(second, title);
  console.log(`${ref} second client, '${title}': note yes, image ${await q.hasImage(second)}, body "${await q.bodyText(second)}"`);
  await q.back(second);
}
await browser.close();
server.close();

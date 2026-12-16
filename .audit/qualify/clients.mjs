// Two independent clients on one local account, plus a second account. node .audit/qualify/clients.mjs
import * as q from './lib.mjs';
const { check, expect } = q;
const dir = q.build('0f95355f', 'candidate');
const server = await q.serve([dir]);
const browser = await q.chromium.launch();
const errors = [];
const client = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  await q.grantNotifications(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(q.URL_);
  return { context, page };
};
const email = `pair-${Date.now()}@notelikeus.test`;
const A = await client(); await q.signIn(A.page, email); await q.btn(A.page, 'New note').or(q.btn(A.page, 'Add note')).first().waitFor();
const uid = await q.userId(email);
const serverNotes = () => q.rows('notes', uid);
const onServer = (title) => expect.poll(async () => (await serverNotes()).some((n) => n.title === title), { timeout: 20000 }).toBe(true);
/** Waits for [probe] on a client, reloading it as a user would if nothing was pushed to it. */
async function sees(c, probe) {
  for (let i = 0; i < 3; i += 1) {
    if (await probe(c.page).then(() => true, () => false)) return true;
    await c.page.reload();
    await c.page.waitForTimeout(2000);
  }
  return false;
}
const has = (t) => (p) => q.card(p, t).waitFor({ timeout: 6000 });
const step = async (name, fn) => { for (const c of [A, B]) { await c.context.setOffline(false); await c.page.goto(q.URL_).catch(() => {}); await c.page.waitForTimeout(1500); } try { const r = await fn(); check(name, r !== false, typeof r === 'string' ? r : ''); } catch (e) { check(name, false, e.message.split('\n')[0]); } };

await q.newNote(A.page, 'alpha', 'from A'); await onServer('alpha');
await A.page.waitForTimeout(2500); // the local mail rate limit
const B = await client(); await q.signIn(B.page, email); await q.btn(B.page, 'New note').or(q.btn(B.page, 'Add note')).first().waitFor();
await step('A to B', () => sees(B, has('alpha')));
await step('B to A', async () => { await q.newNote(B.page, 'bravo', 'from B'); await onServer('bravo'); return sees(A, has('bravo')); });

await step('offline edit syncs on reconnect', async () => {
  await A.context.setOffline(true);
  await q.open(A.page, 'alpha'); await q.bodyBox(A.page).fill('A edited offline'); await A.page.waitForTimeout(1800); await q.back(A.page);
  await A.context.setOffline(false);
  await expect.poll(async () => (await serverNotes()).find((n) => n.title === 'alpha')?.content, { timeout: 40000 }).toBe('A edited offline');
  return sees(B, async (p) => { await q.open(p, 'alpha'); await expect(async () => expect(await q.bodyText(p)).toBe('A edited offline')).toPass({ timeout: 6000 }); }).finally(() => q.back(B.page));
});

await step('simultaneous offline edits keep both texts', async () => {
  for (const [c, text] of [[A, 'words from A'], [B, 'words from B']]) {
    await c.context.setOffline(true);
    await q.open(c.page, 'bravo'); await q.bodyBox(c.page).fill(text); await c.page.waitForTimeout(1800); await q.back(c.page);
  }
  await A.context.setOffline(false);
  await expect.poll(async () => (await serverNotes()).some((n) => n.content === 'words from A'), { timeout: 40000 }).toBe(true);
  await B.context.setOffline(false);
  await expect.poll(async () => (await serverNotes()).map((n) => n.content).filter((t) => t.startsWith('words from')).sort().join(), { timeout: 40000 }).toBe('words from A,words from B');
  return (await serverNotes()).map((n) => n.title).join(' | ');
});

await step('image added on A loads on B', async () => {
  await A.page.reload(); await q.open(A.page, 'alpha'); await q.addImage(A.page); await A.page.waitForTimeout(1500); await q.back(A.page);
  await expect.poll(async () => (await q.rows('note_attachments', uid)).filter((a) => a.committed_at && !a.deleted_at).length, { timeout: 30000 }).toBe(1);
  return sees(B, async (p) => { await q.open(p, 'alpha'); try { await p.getByRole('button', { name: 'Open image' }).first().waitFor({ timeout: 8000 }); } finally { await q.back(p); } });
});

await step('image removed on A stays removed after B pins', async () => {
  await q.open(A.page, 'alpha');
  await A.page.getByRole('button', { name: 'Open image' }).first().click();
  await A.page.getByRole('button', { name: /remove/i }).first().click();
  await A.page.getByRole('button', { name: 'Remove image', exact: true }).last().click();
  await A.page.waitForTimeout(1500); await q.back(A.page);
  const live = async () => (await q.rows('note_attachments', uid)).filter((a) => !a.deleted_at && !a.purge_requested_at).length;
  await expect.poll(live, { timeout: 30000 }).toBe(0);
  await B.page.reload(); await B.page.waitForTimeout(3000);
  await q.open(B.page, 'alpha'); await q.btn(B.page, 'Pin').click(); await B.page.waitForTimeout(1500); await q.back(B.page);
  await B.page.waitForTimeout(5000);
  expect(await live()).toBe(0);
  await A.page.reload(); await A.page.waitForTimeout(3000); await q.open(A.page, 'alpha'); await A.page.waitForTimeout(3000);
  const shown = await A.page.getByRole('button', { name: 'Open image' }).count(); await q.back(A.page);
  expect(shown).toBe(0);
});

await step('reminder and label set on A reach B', async () => {
  await q.newNote(A.page, 'charlie', 'remind me', (p) => q.labelAndRemind(p, 'shared'));
  await expect.poll(async () => { const n = (await serverNotes()).find((x) => x.title === 'charlie'); return !!n?.reminder_timestamp && JSON.stringify(n.labels).includes('shared'); }, { timeout: 30000 }).toBe(true);
  return sees(B, async (p) => { await has('charlie')(p); await q.open(p, 'charlie'); await q.btn(p, 'More options').click();
    await expect(p.getByLabel('Reminder date and time')).not.toHaveValue('', { timeout: 6000 }); await p.keyboard.press('Escape'); await q.back(p); });
});

await step('permanent delete on A removes it from B', async () => {
  await q.trash(A.page, 'charlie'); await q.emptyTrash(A.page);
  await A.page.getByRole('button', { name: /^Notes/ }).first().click();
  await expect.poll(async () => (await serverNotes()).some((n) => n.title === 'charlie'), { timeout: 30000 }).toBe(false);
  await B.page.goto(q.URL_);
  await expect(q.card(B.page, 'alpha')).toBeVisible({ timeout: 15000 });
  await expect(q.card(B.page, 'charlie')).toHaveCount(0, { timeout: 15000 });
});

const other = `other-${Date.now()}@notelikeus.test`;
const C = await client();
await step('a second account sees none of the notes', async () => {
  await q.signIn(C.page, other); await q.btn(C.page, 'New note').or(q.btn(C.page, 'Add note')).first().waitFor();
  await C.page.waitForTimeout(5000);
  expect(await C.page.getByRole('heading', { level: 2, name: /alpha|bravo/ }).count()).toBe(0);
  const token = await C.page.evaluate(() => Object.entries(localStorage).map(([, v]) => { try { return JSON.parse(v).access_token; } catch { return null; } }).find(Boolean));
  const headers = { apikey: process.env.ANON_KEY, Authorization: `Bearer ${token}` };
  const read = await (await fetch(`${q.API}/rest/v1/notes?owner_id=eq.${uid}&select=note_id`, { headers })).json();
  expect(read).toEqual([]);
});
await step('same browser, account switched: previous notes not shown', async () => {
  const p = A.page;
  await p.goto(q.URL_);
  const out = q.btn(p, 'Sign out');
  if (!(await out.isVisible().catch(() => false))) await q.btn(p, 'Open menu').click();
  await out.click();
  await p.getByRole('button', { name: 'Sign out', exact: true }).last().click();
  await p.waitForTimeout(3000);
  await q.signIn(p, other);
  await p.waitForTimeout(6000);
  expect(await p.getByRole('heading', { level: 2, name: /alpha|bravo/ }).count()).toBe(0);
});
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
server.close();
process.exit(q.finish() ? 1 : 0);

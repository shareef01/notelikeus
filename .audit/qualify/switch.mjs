// Sign out and into another account in one browser: the first account's notes must not show.
import { join } from 'node:path';
import * as q from './lib.mjs';
const { check, expect } = q;
const server = await q.serve([q.build('0f95355f', 'candidate')]);
const browser = await q.chromium.launch();
const p = await (await browser.newContext({ viewport: { width: 1280, height: 850 } })).newPage();
try {
  await p.goto(q.URL_);
  await q.signIn(p, `first-${Date.now()}@notelikeus.test`);
  await q.btn(p, 'New note').or(q.btn(p, 'Add note')).first().waitFor();
  await q.newNote(p, 'private to first', 'secret');
  await p.waitForTimeout(3000);
  await q.btn(p, 'Sign out').click();
  await p.waitForTimeout(1500);
  const confirm = p.getByRole('dialog').getByRole('button', { name: /sign out/i });
  if (await confirm.count()) await confirm.first().click();
  await p.waitForTimeout(3000);
  check('signed out: previous notes not shown', (await q.card(p, 'private to first').count()) === 0);
  await q.signIn(p, `second-${Date.now()}@notelikeus.test`);
  await q.btn(p, 'New note').or(q.btn(p, 'Add note')).first().waitFor();
  await p.waitForTimeout(5000);
  check('second account: previous notes not shown', (await q.card(p, 'private to first').count()) === 0);
} catch (e) {
  await p.screenshot({ path: join(q.work, 'switch.png') });
  check('account switch ran', false, e.message.split('\n').slice(0, 4).join(' ~ '));
}
await browser.close();
server.close();
process.exit(q.finish() ? 1 : 0);

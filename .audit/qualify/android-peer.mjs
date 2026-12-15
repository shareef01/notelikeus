// Web peer for the Android emulator account: sees its note and image, then writes one back.
import * as q from './lib.mjs';
const { check } = q;
const email = process.argv[2];
const server = await q.serve([q.build('c6200a5e', 'build-c6200a5e')]);
const browser = await q.chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' })).newPage();
await page.goto(q.URL_);
await q.signIn(page, email);
await q.btn(page, 'New note').or(q.btn(page, 'Add note')).first().waitFor();
check('web sees the Android note', await q.shows(page, 'offlineimage', 20000));
await q.open(page, 'offlineimage');
check('with its image', await q.hasImage(page));
await q.back(page);
await q.newNote(page, 'fromweb', 'written on the web');
await page.waitForTimeout(5000);
await browser.close();
server.close();
process.exit(q.finish() ? 1 : 0);

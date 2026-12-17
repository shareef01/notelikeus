const { chromium } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/@playwright/test');
const { URLS } = require('./prof.cjs');
const CSS = process.env.CSS || '';
const snap = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-note-open]')].map((c) => [c.dataset.noteOpen, c.getBoundingClientRect()]).filter(([, b]) => b.bottom > 0 && b.top < innerHeight).map(([id, b]) => [id, [Math.round(b.left), Math.round(b.top)]])));
async function walk(page, step, times) {
  let prev = await snap(page), jumps = 0, column = 0, moved = 0, worst = 0;
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, step); await page.waitForTimeout(120);
    const next = await snap(page);
    const both = Object.keys(next).filter((k) => prev[k]);
    if (both.length) {
      const d = both.map((k) => next[k][1] - prev[k][1]).sort((a, b) => a - b); const m = d[d.length >> 1];
      const off = both.filter((k) => Math.abs(next[k][1] - prev[k][1] - m) > 2);
      const col = both.filter((k) => next[k][0] !== prev[k][0]);
      if (off.length || col.length) jumps++; column += col.length; moved += off.length; worst = Math.max(worst, ...off.map((k) => Math.abs(next[k][1] - prev[k][1] - m)));
    }
    prev = next;
  }
  return `framesWithShift=${jumps}/${times} columnSwaps=${column} cardsShifted=${moved} worstPx=${worst}`;
}
(async () => {
  const build = process.argv[2];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.goto(URLS[build]); await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => window.__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
  await page.evaluate(async () => {
    const notes = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, localId: i + 1, title: `Note ${i}`, content: 'line of body text that may wrap in a narrow column\n'.repeat(1 + ((i * 7) % 6)), color: 0, timestamp: 1700000000000 - i * 1000, isPinned: false, isArchived: false, isTrashed: false, position: i, reminderTimestamp: null, serverUpdatedAt: null, labels: [], attachments: [], checklist: [] }));
    await window.__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
  });
  await page.reload(); await page.locator('[data-note-open]').first().waitFor();
  if (CSS) await page.addStyleTag({ content: CSS });
  await page.waitForTimeout(500); await page.mouse.move(700, 450);
  console.log(build, 'first scroll down', await walk(page, 300, 80));
  await page.setViewportSize({ width: 1100, height: 900 }); await page.waitForTimeout(800);
  console.log(build, 'scroll up after resize', await walk(page, -300, 60));
  console.log(build, 'scroll down again', await walk(page, 300, 60));
  await browser.close();
})();

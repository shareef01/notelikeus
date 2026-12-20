// QA3-03 / G-P3-03 runtime check on the real e2e bundle (no backend needed: the signed-out gate
// path only touches this browser's own storage).
//
// Lane 1: reload with a durable pending deleted-account marker -> startup sweep completes, the
// success notice is visible on the sign-in gate (ToastHost mounted there), marker + rows cleared.
// Lane 2: same reload with the first owner-clear fault armed -> gate renders the failure inline as
// an alert with an enabled Retry, marker + rows are retained (recoverable); clicking Retry finishes
// the cleanup, clears the marker and shows the success notice once.
//
// Run from web/: GATE_BROWSER=chromium|webkit|firefox GATE_URL=http://127.0.0.1:4197 \
//   node --input-type=module -e "$(cat <this file>)"
import { chromium, firefox, webkit } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.GATE_URL ?? 'http://127.0.0.1:4197';
const browserName = process.env.GATE_BROWSER ?? 'chromium';
const evidence = process.env.GATE_EVIDENCE ?? '/tmp/notelikeus-p4-gate';
const label = process.env.GATE_LABEL ?? browserName;
const edgeBin = process.env.GATE_EDGE_BIN;
const viewport = process.env.GATE_MOBILE === '1' ? { width: 393, height: 727 } : { width: 1280, height: 800 };
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUCCESS = 'This account was deleted. Its notes were removed from this browser.';
const FAIL = 'This account was deleted, but its saved copy could not be removed from this browser. Retry to finish removing it.';
const MARKER_KEY = 'notelikeus-deleted-account-cleanup';
const NOTICE = '[data-testid="deleted-account-cleanup-notice"]';
const result = { ok: true, browser: browserName, label, base, checks: [], startedAt: new Date().toISOString() };
mkdirSync(evidence, { recursive: true });

function check(name, passed, detail = '') {
  result.checks.push({ name, passed, detail });
  console.log(`${passed ? 'ok  ' : 'FAIL'} [${label}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) result.ok = false;
}

async function waitFor(page, fn, timeout = 15_000, interval = 100) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = String(error);
    }
    if (Date.now() - start > timeout) return last;
    await page.waitForTimeout(interval);
  }
}

async function waitForGate(page) {
  await page.waitForFunction(() => !document.querySelector('#boot-splash'), null, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).waitFor({ state: 'visible', timeout: 20_000 });
}

async function seedPending(page) {
  return page.evaluate(async ({ ownerId, markerKey }) => {
    const note = {
      id: '1',
      localId: 1,
      title: 'A secret note',
      content: 'secret body',
      timestamp: 1,
      color: 0,
      isPinned: false,
      isArchived: false,
      isTrashed: false,
      position: 0,
      reminderTimestamp: null,
      serverUpdatedAt: null,
      labels: [],
      attachments: [],
      checklist: [],
    };
    await window.__NOTELIKEUS_LOCAL_NOTES__.putNotes(ownerId, [note]);
    localStorage.setItem(markerKey, JSON.stringify({ [ownerId]: Date.now() }));
    return { seeded: true };
  }, { ownerId: A, markerKey: MARKER_KEY });
}

async function state(page) {
  return page.evaluate(async ({ ownerId, markerKey }) => {
    const raw = localStorage.getItem(markerKey);
    let markerHasA = false;
    try {
      markerHasA = raw != null && ownerId in JSON.parse(raw);
    } catch {
      markerHasA = false;
    }
    const counts = await new Promise((resolve) => {
      const req = indexedDB.open('notelikeus-notes');
      req.onerror = () => resolve({ notes: -1, pending: -1 });
      req.onsuccess = () => {
        const db = req.result;
        const count = (storeName, indexName) =>
          new Promise((done) => {
            if (!db.objectStoreNames.contains(storeName)) {
              done(0);
              return;
            }
            try {
              const tx = db.transaction([storeName], 'readonly');
              const request = tx.objectStore(storeName).index(indexName).count(IDBKeyRange.only(ownerId));
              request.onsuccess = () => done(request.result);
              request.onerror = () => done(-1);
            } catch {
              done(-1);
            }
          });
        void Promise.all([count('notes', 'ownerId'), count('pendingAttachments', 'ownerId')]).then(([notes, pending]) => {
          db.close();
          resolve({ notes, pending });
        });
      };
    });
    const body = document.body.textContent ?? '';
    return {
      markerRaw: raw,
      markerHasA,
      counts,
      body,
      hasSuccess: body.includes('This account was deleted. Its notes were removed from this browser.'),
      hasFail: body.includes('This account was deleted, but its saved copy could not be removed from this browser. Retry to finish removing it.'),
      hasRawError: body.includes('account_deleted'),
      noticePresent: Boolean(document.querySelector('[data-testid="deleted-account-cleanup-notice"]')),
      alertText: document.querySelector('[role="alert"]')?.textContent ?? null,
      retryCount: [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Retry').length,
      retryDisabled: [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')?.disabled ?? null,
      politeText: [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent ?? '').join(' | '),
    };
  }, { ownerId: A, markerKey: MARKER_KEY });
}

const browserType = browserName === 'edge' ? chromium : { chromium, firefox, webkit }[browserName];
if (!browserType) throw new Error(`unknown browser ${browserName}`);
if (browserName === 'edge' && !edgeBin) throw new Error('GATE_EDGE_BIN is required for GATE_BROWSER=edge');
const browser = await browserType.launch({ headless: true, ...(edgeBin ? { executablePath: edgeBin } : {}) });
result.browserVersion = browser.version();

try {
  // ---------------- Lane 1: reload with pending marker -> success notice on the gate ----------------
  {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(`${base}/`);
    await waitForGate(page);
    await seedPending(page);
    await page.reload();
    await waitForGate(page);
    const reached = await waitFor(page, async () => {
      const s = await state(page);
      return s.hasSuccess || s.hasFail;
    }, 20_000);
    const s = await state(page);
    check('resume: gate renders while the pending cleanup is consumed', reached === true, '');
    check('resume: success notice is visible on the sign-in gate', s.hasSuccess === true, `polite="${s.politeText.slice(0, 140)}"`);
    check('resume: success notice is in a live status region', s.politeText.includes(SUCCESS), s.politeText.slice(0, 140));
    check('resume: pending marker cleared', s.markerHasA === false, s.markerRaw ?? 'null');
    check('resume: deleted owner rows removed', s.counts.notes === 0 && s.counts.pending === 0, JSON.stringify(s.counts));
    check('resume: no failure alert or inline notice remains', s.hasFail === false && s.noticePresent === false && s.alertText === null);
    check('resume: no Retry offered and no raw account_deleted error', s.retryCount === 0 && s.hasRawError === false, `retry=${s.retryCount} raw=${s.hasRawError}`);
    await page.screenshot({ path: join(evidence, `f11-gate-resume-success-${label}.png`) });
    await context.close();
  }

  // ---------------- Lane 2: failed gate sweep -> inline alert + Retry -> success ----------------
  {
    const context = await browser.newContext({ viewport });
    // Arm the one-shot owner-clear failure the moment the e2e fault hook is published, before the
    // startup sweep runs on the reload.
    await context.addInitScript(() => {
      let faults;
      Object.defineProperty(window, '__NOTELIKEUS_TEST_FAULTS__', {
        configurable: true,
        get() {
          return faults;
        },
        set(value) {
          faults = value;
          try {
            value.failNextOwnerClear();
          } catch {
            /* ignore */
          }
        },
      });
    });
    const page = await context.newPage();
    await page.goto(`${base}/`);
    await waitForGate(page);
    await seedPending(page);
    await page.reload();
    await waitForGate(page);

    const failed = await waitFor(page, async () => {
      const s = await state(page);
      return s.alertText?.includes('saved copy could not be removed') === true;
    }, 20_000);
    const s1 = await state(page);
    check('failure: gate shows the cleanup failure inline as an alert', failed === true, `alert="${String(s1.alertText).slice(0, 110)}"`);
    // The alert contains the message plus the Retry button label; it must lead with the exact copy.
    check('failure: alert carries the full Retry message', s1.alertText?.startsWith(FAIL) === true, String(s1.alertText).slice(0, 130));
    check('failure: Retry control is present, enabled and inside the gate notice', s1.retryCount === 1 && s1.retryDisabled === false && s1.noticePresent, `retry=${s1.retryCount} disabled=${s1.retryDisabled}`);
    check('failure: marker and deleted rows are retained (recoverable, nothing lost)', s1.markerHasA === true && s1.counts.notes === 1, `marker=${s1.markerHasA} counts=${JSON.stringify(s1.counts)}`);
    check('failure: no success notice or raw account_deleted error', s1.hasSuccess === false && s1.hasRawError === false);
    check('failure: failure message is shown once (inline alert, no duplicate error toast)',
      (s1.body.match(/saved copy could not be removed from this browser/g) ?? []).length === 1,
      `occurrences=${(s1.body.match(/saved copy could not be removed from this browser/g) ?? []).length}`);
    await page.screenshot({ path: join(evidence, `f11-gate-failure-${label}.png`) });

    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    const recovered = await waitFor(page, async () => {
      const s = await state(page);
      return s.hasSuccess && !s.markerHasA && s.counts.notes === 0;
    }, 20_000);
    const s2 = await state(page);
    check('retry: completes the cleanup and clears the marker', recovered === true, `marker=${s2.markerHasA} counts=${JSON.stringify(s2.counts)}`);
    check('retry: success notice visible once on the gate', s2.hasSuccess === true && s2.politeText.includes(SUCCESS));
    check('retry: alert + notice gone, gate still shown, no raw error', s2.alertText === null && s2.noticePresent === false && s2.hasRawError === false && s2.retryCount === 0);
    check('retry: success message appears exactly once (no duplicate toast)', (s2.body.match(/This account was deleted\. Its notes were removed/g) ?? []).length === 1, `occurrences=${(s2.body.match(/This account was deleted\. Its notes were removed/g) ?? []).length}`);
    await page.screenshot({ path: join(evidence, `f11-gate-retry-success-${label}.png`) });
    await context.close();
  }
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  console.error(`[gate] ERROR (${label})`, error);
} finally {
  await browser.close();
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, `gate-notice-${label}.json`), JSON.stringify(result, null, 2));
  console.log(`\nGate notice runtime (${label}): ${result.checks.filter((c) => c.passed).length}/${result.checks.length} checks passed; ok=${result.ok}`);
  process.exit(result.ok ? 0 : 1);
}

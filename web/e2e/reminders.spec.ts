import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { reloadWhenServiceWorkerControls } from './helpers/reload';
import { phoneContext } from './helpers/phoneContext';

/**
 * Journey J — reminders: set, change, clear, custom time, reopen, reload.
 *
 * ## Why this file stubs the Notification API
 *
 * The first version failed at the preset click, which looked like a defect. Two causes, measured rather
 * than guessed, and neither is the product:
 *
 * 1. `setReminderTimestamp` refuses to save a reminder without notification permission — with a comment
 *    saying why ("a reminder saved without notification permission would silently never fire"). That is
 *    correct behaviour.
 * 2. **Headless Chromium cannot report a granted notification permission.** Measured directly:
 *    `context.grantPermissions(['notifications'])` succeeds and `navigator.permissions.query` reports
 *    `granted`, but `Notification.permission` still reads `denied` — there is no notification backend —
 *    and no service worker is registered either. The app reads `Notification.permission`, so it refuses.
 *
 * So the permission is stubbed here, deliberately and visibly, because the browser cannot provide it. The
 * stub replaces *only* the API the environment lacks; nothing else about the flow is simulated. The
 * unstubbed refusal path is asserted in its own test below, so the stub cannot hide a real regression in
 * the permission check.
 *
 * ## What this file does and does not claim
 *
 * - **Configuration and persistence** are verified here, both browser projects.
 * - **Scheduling** is not: no test can show a service worker firing later. Note also that the worker is
 *   not registered in this build at all (measured), so scheduling is doubly out of reach.
 * - **Delivery** is never claimed. It needs an OS notification surface and a browser that is closed or
 *   asleep. The app tells users as much: "Web reminders are best-effort. They can be delayed or missed if
 *   the browser is fully closed or inactive."
 */
// These tests chain about 13 s of fixed waits; WebKit stretched them (a 1.2 s wait measured 2.5 to
// 4.7 s, a click 9.4 s) past 60 s with every assertion passing.
test.slow(({ browserName }) => browserName === 'webkit', 'WebKit runs the fixed waits slowly');

const GRANT_NOTIFICATIONS = () => {
  // Replaces the API headless Chromium cannot supply, and nothing else.
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
  Object.defineProperty(Notification, 'requestPermission', { configurable: true, value: async () => 'granted' });
};

async function editorWithNote(context: BrowserContext, stub: boolean): Promise<Page> {
  if (stub) await context.addInitScript(GRANT_NOTIFICATIONS);
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'New note', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('REMINDER note');
  await page.waitForTimeout(1_200);
  // Safari in an ordinary iPhone tab has no Notification API, so no reminder can be set there; the
  // test below covers what the user is told instead.
  // Closed first: a skip throws, and the context would outlive the test and slow the ones after it.
  if (stub && !(await page.evaluate(() => 'Notification' in window))) {
    await context.close();
    test.skip(true, 'no Notification API in this browser');
  }
  return page;
}

async function openOptions(page: Page): Promise<void> {
  await page.getByRole('button', { name: /more options/i }).first().click();
  await page.waitForTimeout(1_100);
}

const closeOptions = async (page: Page) => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1_000);
};

/** The reminder section's own state: the line the user reads, and the exact value behind it. */
const reminderState = (page: Page) =>
  page.evaluate(() => {
    const input = document.querySelector('input[aria-label="Reminder date and time"]') as HTMLInputElement | null;
    const sheet = [...document.querySelectorAll('[role="dialog"]')].pop();
    const text = (sheet?.textContent ?? '').replace(/\s+/g, ' ');
    return {
      noReminder: /No reminder set/.test(text),
      inputValue: input?.value ?? null,
      clearOffered: [...document.querySelectorAll('button')].some((el) => /clear reminder/i.test(el.textContent ?? '')),
    };
  });

const setReminder = async (page: Page, label: string) => {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  await page.waitForTimeout(1_600);
};

const touch = (browser: import('@playwright/test').Browser) =>
  phoneContext(browser);

const desktop = (browser: import('@playwright/test').Browser) =>
  browser.newContext({ viewport: { width: 1440, height: 900 } });

test('a preset sets a reminder, another changes it, and clearing removes it', async ({ browser }) => {
  const context = await touch(browser);
  const page = await editorWithNote(context, true);
  await openOptions(page);

  expect((await reminderState(page)).noReminder, 'a fresh note has no reminder').toBe(true);

  await setReminder(page, 'In 1 hour');
  const set = await reminderState(page);
  expect(set.noReminder, 'the preset should set a reminder').toBe(false);
  expect(set.inputValue, 'and a concrete value behind it').toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  expect(set.clearOffered, 'and offer to clear it').toBe(true);

  await setReminder(page, 'Next week');
  const changed = await reminderState(page);
  expect(changed.inputValue, 'a different preset moves the time').not.toBe(set.inputValue);

  await page.getByRole('button', { name: /clear reminder/i }).first().click();
  await page.waitForTimeout(1_600);
  const cleared = await reminderState(page);
  expect(cleared.noReminder, 'clearing returns to the empty state').toBe(true);
  expect(cleared.clearOffered, 'and the clear control goes away').toBe(false);
  expect(cleared.inputValue, 'and the value is empty').toBe('');
  await context.close();
});

test('a custom date and time can be entered, and survives reopening the note', async ({ browser }) => {
  const context = await desktop(browser);
  const page = await editorWithNote(context, true);
  await openOptions(page);

  const when = '2030-06-15T09:30';
  await page.getByLabel('Reminder date and time').fill(when);
  await page.waitForTimeout(1_700);
  const set = await reminderState(page);
  expect(set.noReminder, 'the entered time should be accepted').toBe(false);
  expect(set.inputValue, 'and round-trip into the field').toBe(when);

  await closeOptions(page);
  await openOptions(page);
  expect((await reminderState(page)).inputValue, 'leaving and returning should not lose it').toBe(when);

  // Reopen the note itself, not just the sheet.
  await closeOptions(page);
  const back = page.getByRole('button', { name: /\bback\b/i }).first();
  if (await back.count()) await back.click();
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(1_600);
  await expect(page.getByText('REMINDER note').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'REMINDER note' }).first().click();
  await page.waitForTimeout(1_800);
  await openOptions(page);
  expect((await reminderState(page)).inputValue, 'reopening the note should not lose it').toBe(when);
  await context.close();
});

test('a browser without notifications says how to get them, not that they are blocked', async ({ browser }) => {
  const context = await desktop(browser);
  await context.addInitScript(() => {
    delete (window as { Notification?: unknown }).Notification;
  });
  const page = await editorWithNote(context, false);
  await openOptions(page);
  // Said before a time is chosen: the presets are disabled and the sheet explains why (UX27-02).
  await expect(page.getByRole('button', { name: 'In 1 hour', exact: true }).first()).toBeDisabled();
  await expect(page.getByText(/add Notelikeus to your Home Screen/)).toBeVisible();
  await expect(page.getByText(/blocked for this site/)).toHaveCount(0);
  expect((await reminderState(page)).noReminder).toBe(true);
  await context.close();
});

test('a reminder survives a reload the way guest notes do', async ({ browser }) => {
  const context = await touch(browser);
  const page = await editorWithNote(context, true);
  await openOptions(page);
  await setReminder(page, 'In 1 hour');
  const before = await reminderState(page);
  expect(before.noReminder).toBe(false);

  await closeOptions(page);
  const back = page.getByRole('button', { name: /\bback\b/i }).first();
  if (await back.count()) await back.click();
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(1_600);

  await reloadWhenServiceWorkerControls(page, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2_500);
  // Guest mode is remembered across the reload, and the reminder comes back with the note (F10).
  await expect(page.getByRole('button', { name: 'Continue without an account' })).toHaveCount(0);
  await expect(page.getByText('REMINDER note').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'REMINDER note' }).first().click();
  await page.waitForTimeout(1_800);
  await openOptions(page);
  expect((await reminderState(page)).inputValue, 'the reminder should come back with the note').toBe(before.inputValue);
  await context.close();
});

test('unstubbed, the app refuses without permission and says why', async ({ browser, browserName }) => {
  // Headless Firefox holds requestPermission() open for a prompt nobody can answer (measured: still
  // pending after 5 s); a real user's answer settles it. Chromium and WebKit answer at once.
  test.skip(browserName === 'firefox', 'headless Firefox never answers the permission prompt');
  // No stub here: this is the real browser state, and the check the stub must not be hiding.
  const context = await touch(browser);
  const page = await editorWithNote(context, false);
  await openOptions(page);

  // Permission already refused (headless Chromium reports `denied` up front): the presets are disabled
  // and the sheet says why before anything is chosen (UX27-02). Otherwise the browser is asked on the
  // click and the refusal is reported then.
  const preset = page.getByRole('button', { name: 'In 1 hour', exact: true }).first();
  if (await preset.isEnabled()) await setReminder(page, 'In 1 hour');
  expect((await reminderState(page)).noReminder, 'nothing is saved without permission').toBe(true);
  // Blocked or denied permission, or (Safari in an iPhone tab) no notifications at all.
  const explained = await page.evaluate(() => /notifications|can’t show reminders/i.test(document.body.innerText));
  expect(explained, 'and the refusal is explained rather than silent').toBe(true);
  await context.close();
});

test('a reminder clicked while its tab is still starting opens the note', async ({ page }) => {
  await page.goto('/');
  test.skip(!(await page.evaluate(() => 'serviceWorker' in navigator)), 'no service worker in this browser');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.getByRole('button', { name: 'New note', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Note title' }).first().fill('REMINDER note');
  const saved = () =>
    page.evaluate(() => {
      type Store = { getState: () => { notes: { id: string; title: string }[] } };
      const store = (window as unknown as { __NOTELIKEUS_NOTES_STORE__: Store }).__NOTELIKEUS_NOTES_STORE__;
      return store.getState().notes.find((note) => note.title === 'REMINDER note')?.id ?? null;
    });
  await expect.poll(saved).toMatch(/^\d+$/);
  const noteId = await saved();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveCount(0);

  // Playwright cannot click a system notification. This is the message the worker posts to an open tab
  // for one, at the moment the browser releases it to a page that is loading: the app has not mounted.
  await page.addInitScript((id) => {
    document.addEventListener('DOMContentLoaded', () => {
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'OPEN_NOTE', noteId: id, ownerKey: 'guest' },
          origin: window.location.origin,
        }),
      );
    });
  }, noteId);
  await reloadWhenServiceWorkerControls(page);
  await expect(page.getByRole('textbox', { name: 'Note title' }).first()).toHaveValue('REMINDER note');
});

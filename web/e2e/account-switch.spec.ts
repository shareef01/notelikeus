import { expect, test, type Page } from '@playwright/test';

/**
 * Account A must never see account B's notes in the same browser profile, and
 * leftover IndexedDB from A must not list under B after a local sign-out.
 */

function uniqueEmail(): string {
  return `e2e-${Date.now()}-${Math.floor(Math.random() * 10_000)}@example.com`;
}

const PASSWORD = 'e2e-password-123';

function writeAccepted(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().includes('/rpc/apply_note_change'),
    { timeout: 30_000 },
  );
}

async function waitForAuthForm(page: Page): Promise<void> {
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('#test-login-email')).toBeVisible({ timeout: 20_000 });
}

async function createAccount(page: Page, email: string): Promise<void> {
  await waitForAuthForm(page);
  await page.locator('#test-login-email').fill(email);
  await page.locator('#test-login-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.locator('#test-login-email')).toHaveCount(0, { timeout: 30_000 });
}

async function signIn(page: Page, email: string): Promise<void> {
  await waitForAuthForm(page);
  await page.locator('#test-login-email').fill(email);
  await page.locator('#test-login-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#test-login-email')).toHaveCount(0, { timeout: 30_000 });
}

async function signOut(page: Page): Promise<void> {
  // Open the drawer whenever the layout has one, rather than inferring it from whether the Sign
  // out button looks visible.
  //
  // On mobile the navigation lives in a drawer that starts closed, and a closed drawer is only
  // translated off-canvas — it keeps a real bounding box, so Playwright reports its buttons as
  // visible. Asking the Sign out button therefore concluded the drawer was already open, skipped
  // the menu, and then spent the full timeout trying to click an element sitting at x=-284 in a
  // 393px viewport. The menu trigger only renders in the layout that actually has a drawer, so
  // its presence is what genuinely answers "is there something to open here".
  const menuTrigger = page.getByRole('button', { name: 'Open menu' });
  if (await menuTrigger.isVisible().catch(() => false)) {
    await menuTrigger.click();
  }
  await page.getByRole('button', { name: 'Sign out', exact: true }).first().click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).last().click();
  await waitForAuthForm(page);
}

function noteCard(page: Page, title: string) {
  return page.getByRole('button', { name: title, exact: true }).first();
}

async function createNote(page: Page, title: string, cloud = true): Promise<void> {
  await page.getByRole('button', { name: 'New note' }).first().click();
  const titleField = page.getByPlaceholder('Title').first();
  await expect(titleField).toBeVisible({ timeout: 15_000 });
  await titleField.fill(title);
  await page.getByPlaceholder('Start writing…').first().fill(`body for ${title}`);
  const created = cloud ? writeAccepted(page) : undefined;
  await page.keyboard.press('Escape');
  await expect(noteCard(page, title)).toBeVisible({ timeout: 20_000 });
  await created;
}

test('switching accounts does not leak the previous account notes', async ({ page }) => {
  const emailA = uniqueEmail();
  const emailB = uniqueEmail();
  const noteA = `A secret ${Date.now()}`;
  const noteB = `B only ${Date.now()}`;

  await page.goto('/');
  await createAccount(page, emailA);
  await createNote(page, noteA);

  await signOut(page);
  await createAccount(page, emailB);
  await expect(noteCard(page, noteA)).toHaveCount(0);
  await createNote(page, noteB);
  await expect(noteCard(page, noteA)).toHaveCount(0);

  await signOut(page);
  await signIn(page, emailA);
  await expect(noteCard(page, noteA)).toBeVisible({ timeout: 30_000 });
  await expect(noteCard(page, noteB)).toHaveCount(0);
});

test('guest notes stay local until explicitly imported', async ({ page, browser }, testInfo) => {
  const title = `Guest only ${Date.now()}`;
  const first = uniqueEmail();
  const second = uniqueEmail();
  const dialog = page.getByRole('dialog', { name: 'Notes from guest mode' });
  const choose = (name: string) => dialog.getByRole('button', { name, exact: true });

  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await createNote(page, title, false);
  await page.reload();
  await expect(noteCard(page, title)).toBeVisible();
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await createAccount(page, first);

  await expect(dialog).toContainText('This browser has 1 note');
  await expect(choose('Not now')).toBeFocused();
  await expect(page.getByTestId('toast')).toBeHidden();
  const screenshot = testInfo.outputPath('guest-adoption.png');
  await page.screenshot({ path: screenshot, animations: 'disabled' });
  await testInfo.attach('guest-adoption', { path: screenshot, contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(noteCard(page, title)).toHaveCount(0);

  await signOut(page);
  await signIn(page, first);
  await choose('Keep separate').click();
  await expect(noteCard(page, title)).toHaveCount(0);
  await signOut(page);
  await signIn(page, first);
  await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(noteCard(page, title)).toHaveCount(0);

  await signOut(page);
  await createAccount(page, second);
  await expect(dialog).toBeVisible();
  const synced = writeAccepted(page);
  await choose('Import guest notes').click();
  await expect(dialog).toBeHidden();
  await expect(noteCard(page, title)).toBeVisible();
  expect((await synced).ok()).toBe(true);

  const other = await browser.newContext();
  try {
    const remote = await other.newPage();
    await remote.goto(new URL('/', page.url()).href);
    await signIn(remote, first);
    await expect(remote.getByRole('button', { name: 'New note' }).first()).toBeVisible();
    await expect(noteCard(remote, title)).toHaveCount(0);
    await signOut(remote);
    await signIn(remote, second);
    await expect(noteCard(remote, title)).toBeVisible();
  } finally {
    await other.close();
  }
});

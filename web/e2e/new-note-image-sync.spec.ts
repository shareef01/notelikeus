import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { leaveEditor, openNewNote, typeNewNoteTitle } from './helpers/newNote';

/**
 * NEW-30 end to end: a brand-new note with an image, made on one signed-in client, reaches a second
 * client of the same account with its image. The Worker refuses an upload for a note the server does
 * not have, so this only works when the note is created before its image is uploaded. The unit test
 * (`pendingPushes.newNoteImage.test.ts`) fakes that refusal; here it is the real Worker's.
 *
 * Needs local Supabase and the attachments Worker (see web/README.md).
 */

const PASSWORD = 'e2e-password-123';

async function enterAccount(page: Page, email: string, action: 'Create account' | 'Sign in'): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('#test-login-email')).toBeVisible({ timeout: 20_000 });
  await page.locator('#test-login-email').fill(email);
  await page.locator('#test-login-password').fill(PASSWORD);
  await page.getByRole('button', { name: action, exact: true }).click();
  await expect(page.locator('#test-login-email')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'New note', exact: true }).first()).toBeVisible({ timeout: 20_000 });
}

test('a new note with an image reaches a second client of the account with its image', async ({ page, browser }) => {
  const worker = process.env.VITE_ATTACHMENTS_WORKER_URL;
  test.skip(!worker, 'Requires the local attachments Worker');
  expect(['127.0.0.1', 'localhost']).toContain(new URL(worker!).hostname);

  const email = `e2e-new-image-${Date.now()}-${Math.floor(Math.random() * 10_000)}@example.com`;
  await enterAccount(page, email, 'Create account');

  // Signed in before the note exists and never reloaded, so the note has to arrive by sync.
  const second = await browser.newContext();
  try {
    const other = await second.newPage();
    await enterAccount(other, email, 'Sign in');

    const image = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 200;
      const drawing = canvas.getContext('2d')!;
      drawing.fillStyle = '#2a7';
      drawing.fillRect(40, 30, 200, 120);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');

    // The image goes in first: text saved ahead of it could put the note on the server early and
    // hide a wrong order.
    const title = `New note image ${Date.now()}`;
    await openNewNote(page);
    await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
      name: 'new-note.png', mimeType: 'image/png', buffer: image,
    });
    await expect(page.getByAltText('Note attachment')).toBeVisible();
    await typeNewNoteTitle(page, title);
    await leaveEditor(page);

    const card = other.getByRole('button', { name: new RegExp(`^${title}.*Has image`) }).first();
    await expect(card, 'the second client should list the note with its image').toBeVisible({ timeout: 30_000 });
    await card.click();
    const received = other.getByAltText('Note attachment');
    await expect(received).toBeVisible();
    await expect.poll(() => received.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(320);
    const receivedHash = await received.evaluate(async (element: HTMLImageElement) => {
      const bytes = await (await fetch(element.src)).arrayBuffer();
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    });
    expect(receivedHash, 'the second client should show the very bytes that were attached')
      .toBe(createHash('sha256').update(image).digest('hex'));
  } finally {
    await second.close();
  }
});

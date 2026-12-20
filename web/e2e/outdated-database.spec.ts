import { expect, test } from '@playwright/test';

/**
 * A newer build already holds the notes database (another tab updated first), so this tab's older
 * code cannot open it. Retrying the read cannot help; the screen has to offer a reload.
 */
test('a database taken by a newer build offers Reload, not a Retry that cannot work', async ({ page }) => {
  await page.goto('/privacy.html');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('notelikeus-notes', 999);
        request.onupgradeneeded = () => {};
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
  );

  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();

  await expect(page.getByText(/updated in another tab/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  // Nothing can be saved while the database is unreadable, so the controls that would open a
  // composer or narrow an empty list are hidden; the screen offers only Reload.
  await expect(page.getByRole('button', { name: /^(Add note|New note)$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Open filters/ })).toHaveCount(0);
  await page.keyboard.press('n');
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveCount(0);
});

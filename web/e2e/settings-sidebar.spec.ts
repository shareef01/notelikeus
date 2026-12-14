import { expect, test } from '@playwright/test';

// Settings is opened from the sidebar, but it covered the whole window, sidebar included, while
// Archive and the other destinations keep it. From tablet width up it now takes the notes' place
// beside the sidebar, and the sidebar still navigates.
test('Settings keeps the sidebar on desktop, and the sidebar still navigates', async ({ page }, info) => {
  test.skip(info.project.name.startsWith('mobile-'), 'phones have no standing sidebar');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');

  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  await sidebar.getByRole('button', { name: 'Settings' }).click();
  const heading = page.getByRole('heading', { name: 'Settings', level: 1 });
  await expect(heading).toBeVisible();
  await expect(page).toHaveURL(/\/settings$/);

  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  await expect(sidebar.getByRole('button', { name: /^Notes/ })).not.toHaveAttribute('aria-current', 'page');
  const nav = (await sidebar.boundingBox())!;
  const settings = (await page.getByRole('main', { name: 'Settings' }).boundingBox())!;
  expect(settings.x).toBeGreaterThanOrEqual(nav.x + nav.width - 1);

  await sidebar.getByRole('button', { name: /^Archive/ }).click();
  await expect(heading).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(sidebar.getByRole('button', { name: /^Archive/ })).toHaveAttribute('aria-current', 'page');
});

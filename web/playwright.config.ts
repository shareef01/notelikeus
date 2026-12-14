import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end suite. Runs the real app in a real browser against local Supabase.
 *
 * `npm run test:e2e` refuses a non-localhost Supabase URL, builds the app with `--mode e2e`,
 * and serves that bundle. Start `npm run supabase:start` first.
 */
export default defineConfig({
  testDir: './e2e',
  testIgnore: '**/ui-ux-surfaces.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list']] : [['list']],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 5'] } },
    // Safari's engine: iOS home-screen installs and macOS Safari run WebKit.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 13'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    // Playwright's Firefox has no `isMobile`, so this is Gecko at a phone viewport with touch: it
    // covers layout and touch input, not Firefox for Android's user agent or viewport-meta handling.
    {
      name: 'mobile-firefox',
      use: { browserName: 'firefox', viewport: devices['Pixel 5'].viewport, hasTouch: true },
    },
    // Branded Microsoft Edge (Blink, like chromium), installed by `playwright install msedge`.
    { name: 'edge', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
    { name: 'mobile-edge', use: { ...devices['Pixel 5'], channel: 'msedge' } },
  ],
  webServer: {
    command: 'npm run preview -- --outDir dist-e2e --port 4173 --host 127.0.0.1',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});

import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '/home/shareef01/Development/Projects/Active/Notelikeus/web/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://127.0.0.1:4195', trace: 'off', screenshot: 'off' },
  reporter: [['list']],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 5'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'mobile-firefox', use: { browserName: 'firefox', viewport: devices['Pixel 5'].viewport, hasTouch: true } },
  ],
});

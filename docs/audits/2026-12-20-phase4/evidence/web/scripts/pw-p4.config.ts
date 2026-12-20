// Phase 4 web validation config: runs the repo's own e2e specs against the preview on 4197.
// WebKit/mobile-safari are Playwright's WebKit build (not real Safari/iOS); Edge projects use a
// user-space extracted Edge binary when P4_EDGE_BIN is set.
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const edgeBin = process.env.P4_EDGE_BIN;
const projects = [
  { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  { name: 'mobile-chrome', use: { ...devices['Pixel 5'] } },
  { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  { name: 'mobile-firefox', use: { browserName: 'firefox', viewport: devices['Pixel 5'].viewport, hasTouch: true } },
  { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  { name: 'mobile-safari', use: { ...devices['iPhone 13'] } },
  ...(edgeBin
    ? [
        { name: 'edge', use: { ...devices['Desktop Edge'], executablePath: edgeBin } },
        { name: 'mobile-edge', use: { ...devices['Pixel 5'], executablePath: edgeBin } },
      ]
    : []),
];

export default defineConfig({
  testDir: fileURLToPath(new URL('../e2e', import.meta.url)),
  outputDir: '/mnt/dev-data/archive/notelikeus-p4-web/pw-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://127.0.0.1:4197', trace: 'off', screenshot: 'only-on-failure' },
  reporter: [['list']],
  projects,
});

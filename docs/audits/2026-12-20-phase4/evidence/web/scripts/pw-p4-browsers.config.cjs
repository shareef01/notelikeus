// Phase 4 user-space browser config (full 8-project matrix, same device descriptors as
// web/playwright.config.ts) for QA reuse on this host. No webServer: point P4_BASE_URL at your
// own preview/stack (default http://127.0.0.1:4197).
//
// - chromium/mobile-chrome/firefox/mobile-firefox: normal Playwright browsers (resolved through
//   PLAYWRIGHT_BROWSERS_PATH, which also contains symlinks to the default cache).
// - webkit/mobile-safari: user-space Playwright WebKit 27.2 from
//   /mnt/dev-data/archive/notelikeus-p4-web/browsers/webkit-2388 (patched wrappers + extracted
//   runtime libs), with PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1. Playwright WebKit, NOT real Safari/iOS.
// - edge/mobile-edge: branded Microsoft Edge 155.0.4283.62 binary extracted from Microsoft's .deb
//   to /mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root, launched through Playwright's
//   Chromium driver with `launchOptions.executablePath`. (Playwright's `channel: 'msedge'` needs a
//   system install; `use.executablePath` at the top level is ignored by Playwright Test.)
const path = require('node:path');
const repo = process.env.P4_REPO_DIR || path.resolve(__dirname, '../../../../../../..');
const { defineConfig, devices } = require(path.join(repo, 'web/node_modules/@playwright/test'));
const edgeBin = process.env.P4_EDGE_BIN || '/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge';
const baseURL = process.env.P4_BASE_URL || 'http://127.0.0.1:4197';
const outputDir = process.env.P4_OUTPUT_DIR || '/mnt/dev-data/archive/notelikeus-p4-web/pw-results';

module.exports = defineConfig({
  testDir: path.join(repo, 'web/e2e'),
  testIgnore: '**/ui-ux-surfaces.spec.ts',
  outputDir,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  reporter: [['list']],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 5'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 13'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'mobile-firefox', use: { browserName: 'firefox', viewport: devices['Pixel 5'].viewport, hasTouch: true } },
    { name: 'edge', use: { ...devices['Desktop Edge'], launchOptions: { executablePath: edgeBin } } },
    { name: 'mobile-edge', use: { ...devices['Pixel 5'], launchOptions: { executablePath: edgeBin } } },
  ],
});

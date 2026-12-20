const { defineConfig, devices } = require('/home/shareef01/Development/Projects/Active/Notelikeus/web/node_modules/@playwright/test');
const edgeBin = '/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge';
module.exports = defineConfig({
  testDir: '/home/shareef01/Development/Projects/Active/Notelikeus/web/e2e',
  outputDir: '/mnt/dev-data/archive/notelikeus-p4-web/pw-results-edge',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://127.0.0.1:4197', trace: 'off', screenshot: 'only-on-failure' },
  reporter: [['list']],
  projects: [
    { name: 'edge', use: { ...devices['Desktop Edge'], launchOptions: { executablePath: edgeBin } } },
    { name: 'mobile-edge', use: { ...devices['Pixel 5'], launchOptions: { executablePath: edgeBin } } },
  ],
});

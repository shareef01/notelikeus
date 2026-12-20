// Phase 4 audit-UI run against the Phase 4 preview on 4197 (same four locale/viewport profiles as
// playwright.audit.config.ts, without building a second dist-e2e or claiming port 4173).
import { defineConfig } from '@playwright/test';
import base from './pw-p4.config';

export default defineConfig({
  ...base,
  outputDir: '/mnt/dev-data/archive/notelikeus-p4-web/pw-audit-results',
  projects: [
    { name: 'berlin-de', use: { browserName: 'chromium', locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1280, height: 900 } } },
    { name: 'la-en', use: { browserName: 'chromium', locale: 'en-US', timezoneId: 'America/Los_Angeles', viewport: { width: 1280, height: 900 } } },
    { name: 'kathmandu-ne', use: { browserName: 'chromium', locale: 'ne-NP', timezoneId: 'Asia/Kathmandu', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: 'cairo-ar', use: { browserName: 'chromium', locale: 'ar-EG', timezoneId: 'Africa/Cairo', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
});

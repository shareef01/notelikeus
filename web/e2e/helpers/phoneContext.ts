import type { Browser, BrowserContextOptions } from '@playwright/test';

/**
 * A 390×844 touch phone. Playwright's Firefox refuses `isMobile`, so there it is Gecko at the same
 * size with touch: layout and touch input, not a mobile user agent or viewport-meta handling.
 */
export function phoneContext(browser: Browser, extra: BrowserContextOptions = {}) {
  const mobile = browser.browserType().name() === 'firefox' ? {} : { isMobile: true };
  return browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...mobile, ...extra });
}

import { describe, expect, it } from 'vitest';
// @ts-expect-error The standalone Node e2e runner is plain JavaScript.
import { defaultBrowser, MAC_CHROME } from '../e2e/default-browser.mjs';

// e2e/default-browser: which browser run.mjs hands the flows when $CHROME is not set.
describe('defaultBrowser', () => {
  const home = '/Users/me';
  const pick = (env: Record<string, string>, platform: string, present: string[]) =>
    defaultBrowser({ env, platform, home, exists: (p: string) => present.includes(p) });

  it('leaves an explicit $CHROME alone', () => {
    expect(pick({ CHROME: '/x/chrome' }, 'darwin', [MAC_CHROME])).toBeUndefined();
  });

  it('uses the installed Chrome on a Mac with no Playwright download', () => {
    expect(pick({}, 'darwin', [MAC_CHROME])).toBe(MAC_CHROME);
  });

  it('leaves a Playwright cache to the flows (Linux path, macOS path, or PLAYWRIGHT_BROWSERS_PATH)', () => {
    expect(pick({}, 'darwin', [MAC_CHROME, `${home}/.cache/ms-playwright`])).toBeUndefined();
    expect(pick({}, 'darwin', [MAC_CHROME, `${home}/Library/Caches/ms-playwright`])).toBeUndefined();
    expect(pick({ PLAYWRIGHT_BROWSERS_PATH: '/pw' }, 'darwin', [MAC_CHROME, '/pw'])).toBeUndefined();
  });

  it('finds nothing without Chrome or off macOS', () => {
    expect(pick({}, 'darwin', [])).toBeUndefined();
    expect(pick({}, 'linux', [MAC_CHROME])).toBeUndefined();
  });
});

// The browser the flows launch when $CHROME is not set. Each flow takes $CHROME, else the Linux Playwright build in
// ~/.cache/ms-playwright (CI runners, cloud sandboxes), else Playwright's own download. A Mac with none of those but an installed
// Chrome would fail with "Executable doesn't exist": run.mjs passes that Chrome to the flows instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/**
 * The executable to put in $CHROME for the flows, or undefined to leave the flows' own choice alone: $CHROME is already set, or a
 * Playwright browser cache exists (the flows or Playwright find it).
 */
export function defaultBrowser({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  exists = p => fs.existsSync(p),
} = {}) {
  if (env.CHROME) return undefined;
  const caches = [path.join(home, '.cache/ms-playwright'), path.join(home, 'Library/Caches/ms-playwright')];
  if (env.PLAYWRIGHT_BROWSERS_PATH) caches.push(env.PLAYWRIGHT_BROWSERS_PATH);
  if (caches.some(exists)) return undefined;
  if (platform === 'darwin' && exists(MAC_CHROME)) return MAC_CHROME;
  return undefined;
}

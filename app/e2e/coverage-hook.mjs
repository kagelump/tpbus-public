// Coverage mode for the browser flows (`npm run e2e:coverage`, or `node e2e/run.mjs --coverage`): run.mjs loads this into each flow
// with `node --import`. It wraps playwright-core's chromium.launch so every page records Chromium block coverage from its first
// script, and writes the app's /src/ modules' coverage to $E2E_COV_DIR before the page, its context or the browser closes. The flows
// themselves are unchanged. e2e/coverage-report.mjs maps the results back to TypeScript lines.
// Not visible here: the data worker (page.coverage does not see Web Workers), and anything a flow leaves running at process.exit().
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.E2E_COV_DIR;
const pw = dir ? createRequire(path.join(process.cwd(), 'package.json'))('playwright-core') : null;
if (pw && dir) {
  fs.mkdirSync(dir, { recursive: true });
  const flow = path.basename(process.argv[1] || 'flow', '.mjs');
  let n = 0;
  const live = new Set();
  const dump = async page => {
    if (!live.has(page)) return;
    live.delete(page);
    try {
      const entries = (await page.coverage.stopJSCoverage()).filter(e => /\/src\/.*\.ts(\?|$)/.test(e.url));
      fs.writeFileSync(path.join(dir, `${flow}-${process.pid}-${n++}.json`), JSON.stringify(entries));
    } catch (e) {
      console.error(`[e2e coverage] ${flow}: could not save coverage: ${e}`);
    }
  };
  const wrapPage = async page => {
    try {
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      live.add(page);
    } catch (e) {
      console.error(`[e2e coverage] ${flow}: could not start coverage: ${e}`);
    }
    const close = page.close.bind(page);
    page.close = async (...a) => (await dump(page), close(...a));
    return page;
  };
  const wrapContext = ctx => {
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => wrapPage(await newPage(...a));
    const close = ctx.close.bind(ctx);
    ctx.close = async (...a) => {
      for (const p of ctx.pages()) await dump(p);
      return close(...a);
    };
    return ctx;
  };
  const launch = pw.chromium.launch.bind(pw.chromium);
  pw.chromium.launch = async (...a) => {
    const browser = await launch(...a);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...x) => wrapContext(await newContext(...x));
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...x) => wrapPage(await newPage(...x));
    const close = browser.close.bind(browser);
    browser.close = async (...x) => {
      for (const p of [...live]) await dump(p);
      return close(...x);
    };
    return browser;
  };
}

// Page-error guard for every browser flow: run.mjs loads this into each flow with `node --import`, like coverage-hook.mjs. It wraps
// playwright-core's chromium.launch so every page the flow opens reports its uncaught exceptions and unhandled promise rejections
// (Playwright's `pageerror`). A flow that would otherwise pass then fails, naming the first error, unless the flow's entry in
// e2e/page-errors-allowed.mjs expects it. So a JS error that the app's own error handling would hide in production (the release build
// sends no JS errors anywhere yet) still fails CI, in every flow, whether or not the flow listens for page errors itself.
//   E2E_PAGE_ERRORS=report  # print the errors, never fail (to survey a run)
// Each flow with errors also writes them, allowed ones included, to e2e/out/page-errors/<flow>.json (the CI job keeps e2e/out/ when a
// flow fails).
// Not visible here: errors inside Web Workers (Playwright gives no worker error event) and pages of a browser launched without
// playwright-core's chromium.launch (connectOverCDP).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { allowedPageError } from './page-errors-allowed.mjs';

const mode = process.env.E2E_PAGE_ERRORS ?? 'fail';
const pw = mode === 'off' ? null : createRequire(path.join(process.cwd(), 'package.json'))('playwright-core');
if (pw) {
  const flow = path.basename(process.argv[1] || 'flow', '.mjs');
  /** @type {string[]} */
  const errors = [];
  /** @type {{ text: string, allowed: boolean }[]} */
  const seen = [];
  const watched = new WeakSet();
  const watchPage = page => {
    if (watched.has(page)) return page;
    watched.add(page);
    page.on('pageerror', e => {
      const text = `${e?.name ?? 'Error'}: ${e?.message ?? e}`;
      const allowed = allowedPageError(flow, text);
      seen.push({ text, allowed });
      if (!allowed) errors.push(text);
    });
    return page;
  };
  const watchContext = ctx => {
    for (const p of ctx.pages()) watchPage(p);
    ctx.on('page', watchPage); // also pages a click opens, and those of newPage
    return ctx;
  };
  const launch = pw.chromium.launch.bind(pw.chromium);
  pw.chromium.launch = async (...a) => {
    const browser = await launch(...a);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...x) => watchContext(await newContext(...x));
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...x) => watchPage(await newPage(...x));
    return browser;
  };
  const launchPersistentContext = pw.chromium.launchPersistentContext.bind(pw.chromium);
  pw.chromium.launchPersistentContext = async (...a) => watchContext(await launchPersistentContext(...a));
  process.on('exit', code => {
    if (seen.length) {
      try {
        const dir = path.join(process.cwd(), 'e2e/out/page-errors');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${flow}.json`), JSON.stringify(seen, null, 2) + '\n');
      } catch {
        // a report only: never change the flow's result for it
      }
    }
    if (!errors.length) return;
    const unique = [...new Set(errors)];
    console.log(`[page errors] ${flow}: ${errors.length} uncaught page error(s)`);
    for (const e of unique.slice(0, 5)) console.log(`  ${e.split('\n')[0].slice(0, 300)}`);
    // Only a passing flow is changed: a failing one keeps its own reason. The last line is what run.mjs reports (flow-report failureLine).
    if (mode === 'fail' && code === 0) {
      console.log(`Error: uncaught page error (e2e/error-guard-hook.mjs): ${unique[0].split('\n')[0].slice(0, 120)}`);
      process.exitCode = 1;
    }
  });
}

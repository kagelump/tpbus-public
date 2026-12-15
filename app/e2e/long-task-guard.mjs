// Long-task guard: a loose, per-PR check that no single main-thread task blows up. After the app is ready it waits through the
// search-index prewarm, then searches, opens a stop, a route and goes back to the map, recording every long task (PerformanceObserver
// `longtask`). It fails if any task from "ready" on is longer than LIMIT_MS, with no CPU slowdown.
// The limit is deliberately loose (the field's ui_stall fires at 200 ms on phones, this machine is several times faster): it catches a
// change that puts a whole build back into one task (the search index, the worker's index message, a full card rebuild), not a drift of
// tens of milliseconds. Tight timing budgets at 4x CPU slowdown run once a day (.github/workflows/nightly.yml), where a run's noise
// can be averaged out.
//   node e2e/long-task-guard.mjs http://127.0.0.1:5199/?fixture
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const url = process.argv[2] || 'http://127.0.0.1:5199/?fixture';
const LIMIT_MS = Number(process.env.E2E_LONG_TASK_LIMIT_MS || 600);
const b = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--no-proxy-server',
    '--use-angle=swiftshader',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
});
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  await ctx.addInitScript(() => {
    /** @type {{ start: number, ms: number }[]} */
    const tasks = (window.__longTasks = []);
    // Steps with the time each began: a task is named by when it started, not by when the observer heard of it (later, async).
    window.__longTaskSteps = [[0, 'boot']];
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) tasks.push({ start: Math.round(e.startTime), ms: Math.round(e.duration) });
    }).observe({ type: 'longtask', buffered: true });
  });
  const page = await ctx.newPage();
  const step = name => page.evaluate(n => window.__longTaskSteps.push([performance.now(), n]), name);
  await page.goto(url);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const readyAt = await page.evaluate(() => performance.now());
  // The search index is built 1.5 s after boot (app/bootstrap.ts prewarmSearch), and live data may be adopted after that.
  await step('after ready (prewarm, adoption)');
  await page.waitForTimeout(3000);

  await step('search');
  await page.fill('#q', '信義敦化');
  await page.locator('#results .search-hit').first().waitFor({ timeout: 10000 });
  await step('open stop');
  await page.locator('#results .search-hit').first().click();
  // No live feeds here (every host but the dev server is refused), so the stop shows its feed-failure state rather than arrivals: wait
  // for the stop screen, not for a result.
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.diagnostics.mounted() === 'stop', null, { timeout: 30000 });
  await page.waitForTimeout(1500); // the first poll, its failure and the cards' first paint
  await step('open route');
  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place, null, { timeout: 5000 });
  await page.fill('#q', '信義幹線');
  const routeHit = page.locator('#results .search-hit.r').first();
  await routeHit.waitFor({ timeout: 10000 });
  await routeHit.click();
  await page.locator('#route-sheet .rd-panel').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  await step('back to map');
  await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
  await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map', null, { timeout: 5000 });
  await page.waitForTimeout(1000);

  const { tasks: raw, steps } = await page.evaluate(() => ({ tasks: window.__longTasks, steps: window.__longTaskSteps }));
  const tasks = raw.map(t => ({ ...t, step: steps.findLast(([at]) => at <= t.start)?.[1] ?? 'boot' }));
  const afterReady = tasks.filter(t => t.start + t.ms > readyAt);
  const worst = afterReady.reduce((w, t) => (t.ms > (w?.ms ?? 0) ? t : w), undefined);
  console.log(`ready at ${Math.round(readyAt)} ms; ${afterReady.length} long task(s) after ready, longest ${worst?.ms ?? 0} ms`);
  for (const t of afterReady.filter(x => x.ms >= 100)) console.log(`  ${t.ms} ms at ${t.start} ms (${t.step})`);
  const over = afterReady.filter(t => t.ms > LIMIT_MS);
  assert.deepEqual(
    over.map(t => `${t.ms} ms (${t.step})`),
    [],
    `main-thread task(s) over ${LIMIT_MS} ms after the app was ready; see the steps above (a whole build back in one task?)`,
  );
} finally {
  await b.close();
}

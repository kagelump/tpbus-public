// Launch benchmark (tpbus#148, #150, #159, tpbus-public#84): how long a production build keeps the main thread busy at launch, and when
// the map, the stop data and the first base tiles arrive. Each run is a fresh browser profile: a cold launch (no kept stop data or
// tiles), then a reload of the same profile, the warm launch (stop data, quick stops and launch tiles from IndexedDB), which is the
// common case on a phone. The live data path on the bundled seed: every other host is refused, base tiles come from a one-polygon
// fixture tile, as in e2e/launch-grid.mjs, so the numbers measure this thread's scheduling, not the network or tile size.
//
//   VITE_PERF=1 npm run build            # the [tpbus:t] timing lines this reads are on only in perf builds
//   npm run perf:launch -- --runs 5 --cpu 4 --output perf-results/launch
//   npm run perf:launch -- --budget      # fail when a warm launch is over scripts/perf/launch-budget.json
//
// Times are ms since navigation started, read on the page (`performance.now()` when each line was logged), medians over the runs.
// Long tasks are Chromium's (>= 50 ms on the main thread); "blocked" is their total past 50 ms each (total blocking time) up to the
// stop data being applied, the stretch where an early tap waits (#84). Headless Linux with a CPU slowdown is not a phone: compare runs
// of this harness with each other, and confirm on a device.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { launchMetrics, summarizeLaunches, checkBudget, WINDOW_MS } from './perf/launch-metrics.mjs';

const { values: opt } = parseArgs({
  options: {
    runs: { type: 'string', default: '5' },
    cpu: { type: 'string', default: '4' },
    url: { type: 'string' },
    browser: { type: 'string' },
    output: { type: 'string', default: 'perf-results/launch' },
    budget: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (opt.help) {
  console.log('Usage: npm run perf:launch -- [--runs 5] [--cpu 4] [--url URL] [--browser PATH] [--output DIR] [--budget]');
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const port = 4174;
const url = new URL(opt.url || `http://127.0.0.1:${port}/`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A vector tile with one water polygon over its left half (e2e/launch-grid.mjs).
const tile = Buffer.from('GiJ4AQoFd2F0ZXIogCASFBIAGAMiDgkAABqAIAAAgED/HwAP', 'base64');
const tileTemplate = 'https://tiles.openfreemap.org/planet/launch-fixture/{z}/{x}/{y}.pbf';

let server;
async function startPreview() {
  server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: project,
      stdio: 'ignore',
    },
  );
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await sleep(100);
  }
  throw Error('Preview did not start; build first with VITE_PERF=1 npm run build');
}

/** On the page before any app code: when each timing line was logged, every long task, and when the first base tile was asked for. */
function instrument() {
  const lines = (window.__launchLines = []);
  const info = console.info.bind(console);
  console.info = (...a) => {
    if (typeof a[0] === 'string' && a[0].startsWith('[tpbus:t]')) lines.push([performance.now(), a[0]]);
    info(...a);
  };
  const tasks = (window.__launchTasks = []);
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) tasks.push([e.startTime, e.duration]);
  }).observe({ type: 'longtask', buffered: true });
  const f = window.fetch;
  window.__firstTileAsked = null;
  window.fetch = function (input, init) {
    const u = typeof input === 'string' ? input : input?.url;
    if (window.__firstTileAsked === null && u && u.includes('/planet/launch-fixture/')) window.__firstTileAsked = performance.now();
    return f.call(this, input, init);
  };
}

async function launch(page) {
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  // Settled: the stop data applied and the base source loaded, then a quiet second so late launch work shows in the long tasks.
  await page
    .waitForFunction(
      () =>
        window.__launchLines.some(l => l[1].includes('map: base source')) && window.__launchLines.some(l => / setIndex /.test(l[1] + ' ')),
      null,
      { timeout: 60_000 },
    )
    .catch(async e => {
      console.error((await page.evaluate(() => window.__launchLines.map(l => Math.round(l[0]) + ' ' + l[1]))).join('\n'));
      throw e;
    });
  await sleep(1500);
  await page.waitForFunction(ms => performance.now() > ms, WINDOW_MS + 300);
  return page.evaluate(() => ({ lines: window.__launchLines, tasks: window.__launchTasks, firstTileAsked: window.__firstTileAsked }));
}

const cold = [],
  warm = [],
  errors = [],
  raw = { cold: [], warm: [] };
let browser;
try {
  if (!opt.url) await startPreview();
  browser = await chromium.launch({
    executablePath: opt.browser || process.env.CHROME || process.env.CHROME_PATH || undefined,
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const style = await readFile(resolve(project, 'public/style-liberty.json'));
  for (let run = 0; run < Number(opt.runs); run++) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(instrument);
    await context.route(
      u => u.origin !== url.origin,
      route => {
        const u = route.request().url();
        if (u === 'https://tiles.openfreemap.org/styles/liberty') return route.fulfill({ contentType: 'application/json', body: style });
        if (u === 'https://tiles.openfreemap.org/planet') return route.fulfill({ json: { tiles: [tileTemplate] } });
        if (u.startsWith('https://tiles.openfreemap.org/planet/launch-fixture/'))
          return route.fulfill({ contentType: 'application/x-protobuf', body: tile }).catch(() => {});
        return route.abort();
      },
    );
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(opt.cpu) });
    for (const [list, kind] of [
      [cold, 'cold'],
      [warm, 'warm'],
    ]) {
      const result = await launch(page);
      list.push(launchMetrics(result));
      raw[kind].push(result);
    }
    await context.close();
    process.stdout.write(`run ${run + 1}/${opt.runs}\r`);
  }
} finally {
  await browser?.close();
  server?.kill();
}
const summary = { cpu: Number(opt.cpu), runs: Number(opt.runs), cold: summarizeLaunches(cold), warm: summarizeLaunches(warm) };
const dir = resolve(project, opt.output);
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, 'launch.json'), JSON.stringify({ ...summary, samples: { cold, warm }, raw, errors }, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (errors.length) console.error('page errors:', errors);
if (opt.budget) {
  const budget = JSON.parse(await readFile(new URL('./perf/launch-budget.json', import.meta.url), 'utf8'));
  const over = checkBudget(summary.warm, budget.warm);
  for (const o of over) console.error(`over budget: warm ${o.metric} ${o.value} > ${o.limit}`);
  if (over.length) process.exitCode = 1;
  else console.log('within the launch budget');
}

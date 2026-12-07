// Drag-the-bottom-sheet profiler for the fixture app. Opens a stop, drags the sheet handle up and down with a mouse (the controller treats a
// mouse like a finger), and compares modes by reading the app's own `[tpbus:t] DRAG ... summary` log lines (see src/ui/controller.ts, src/perf.ts).
//   baseline   - normal behaviour
//   nomarch    - the chevron march is never animated (it repaints the map every 50 ms when idle; it is also paused during drags now)
// Absolute numbers from headless Chromium are NOT phone numbers (software GL, desktop CPU); use --cpu 4 and compare modes against each other.
// Build first (VITE_FIXTURES=1 npm run build: the harness loads ?fixture). Usage: npm run perf:drag -- [--modes baseline,nomarch] [--runs 6] [--cpu 4] [--gpu swiftshader|default] [--url URL] [--stop NAME]
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({
  options: {
    modes: { type: 'string', default: 'baseline,nomarch' },
    runs: { type: 'string', default: '6' },
    cpu: { type: 'string', default: '1' },
    gpu: { type: 'string', default: 'swiftshader' },
    url: { type: 'string' },
    stop: { type: 'string', default: '信義敦化' },
    width: { type: 'string', default: '390' },
    height: { type: 'string', default: '780' },
    dpr: { type: 'string', default: '2' },
    browser: { type: 'string' },
    headed: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (o.help) {
  console.log(
    'npm run perf:drag -- [--modes baseline,nomarch] [--runs 6] [--cpu 4] [--gpu swiftshader|default] [--url URL] [--stop NAME] [--headed]',
  );
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const base = new URL(o.url || 'http://127.0.0.1:4173/');
let server, browser;

async function startPreview() {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
    cwd: project,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  server.stdout.on('data', c => {
    logs = (logs + c).slice(-4000);
  });
  server.stderr.on('data', c => {
    logs = (logs + c).slice(-4000);
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('Preview failed (build first with VITE_FIXTURES=1 npm run build): ' + logs);
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await sleep(100);
  }
  throw Error('Preview did not start: ' + logs);
}
const kv = line => Object.fromEntries([...line.matchAll(/(\w+)=([^\s]+)/g)].map(m => [m[1], Number.isNaN(+m[2]) ? m[2] : +m[2]]));
const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

async function runMode(mode) {
  const url = new URL(base);
  url.searchParams.set('fixture', '');
  url.searchParams.set('tiles', ''); // measure the live base map, as the app draws it
  url.searchParams.set('perf', '');
  if (mode !== 'baseline') url.searchParams.set(mode, '');
  const context = await browser.newContext({
    viewport: { width: +o.width, height: +o.height },
    deviceScaleFactor: +o.dpr,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const summaries = [];
  page.on('console', m => {
    const t = m.text();
    if (t.includes('DRAG end summary')) summaries.push(kv(t));
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: +o.cpu });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__tpbus?.places?.length && !document.querySelector('#loading'), null, { timeout: 60000 });
  await page.locator('#q').fill(o.stop);
  await page.locator('#results li').first().waitFor({ state: 'visible' });
  await page.locator('#results li').first().click();
  await page.waitForFunction(() => window.__tpbus.result && window.__tpbus.ctl.p === 0, null, { timeout: 60000 });
  await sleep(1500); // let the open animation, tiles and labels settle
  const box = await page.locator('#handle').boundingBox();
  const x = box.x + box.width / 2,
    y0 = box.y + box.height / 2,
    up = Math.min(300, y0 - 80);
  for (let r = 0; r < +o.runs; r++) {
    // One drag per direction: main -> full-ish, then back down. ~60 Hz pointer moves, like a finger.
    for (const [from, to] of [
      [y0, y0 - up],
      [y0 - up, y0 + 150],
    ]) {
      await page.mouse.move(x, from);
      await page.mouse.down();
      const steps = 24;
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(x, from + ((to - from) * i) / steps);
        await sleep(16);
      }
      await page.mouse.up();
      await sleep(900);
    }
    if ((await page.evaluate(() => window.__tpbus.ctl.p)) !== 0) {
      await page.evaluate(() => window.__tpbus.ctl.settle(0, 1));
      await sleep(500);
    }
  }
  await context.close();
  return summaries;
}

try {
  if (!o.url) await startPreview();
  browser = await chromium.launch({
    executablePath: o.browser || process.env.CHROME_PATH || undefined,
    headless: !o.headed,
    args: o.gpu === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
  });
  const rows = [];
  for (const mode of o.modes
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)) {
    const s = await runMode(mode);
    const col = k => s.map(x => x[k]).filter(Number.isFinite);
    rows.push({
      mode,
      drags: s.length,
      frames: median(col('frames')),
      'frameGap max(ms)': median(col('maxFrameGap')),
      'JS/frame avg(ms)': median(col('avgTotal')),
      'JS apply avg': median(col('avgApply')),
      'JS onFrame avg': median(col('avgOnFrame')),
      mapRenders: median(col('mapRenders')),
      'render cpu avg': median(col('avgRenderCpu')),
      'render cpu max': median(col('maxRenderCpu')),
      'render gap max': median(col('maxRenderGap')),
    });
  }
  console.log(`\nMedian over drags (cpu x${o.cpu}, gpu=${o.gpu}, ${o.runs} runs x 2 drags). Frame gap > 17 ms = dropped frames at 60 Hz.`);
  console.table(rows);
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}

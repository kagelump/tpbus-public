// Bus-dot overlay benchmark (PR #101 review): a dense fleet under a moving camera, the far-zoom refresh cadence, and whether a camera
// change reaches the canvas within a display frame. Build first with VITE_PERF=1 VITE_DEBUG=1 npm run build, then:
//   npm run perf:buses -- --scenario pan        # 300 / 600 synthetic buses, 6 s sustained pan, p50/p95/p99 + dropped frames
//   npm run perf:buses -- --scenario cadence    # stationary windows around busMidZoom 15.5: refresh interval and dot step
//   npm run perf:buses -- --scenario align      # a stream of synchronous jumpTo calls (what the sheet's camera transitions do)
// Numbers from headless Chromium are not phone numbers (software GL, desktop CPU, no compositor on a phone): compare against each other.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'all' },
    url: { type: 'string' },
    fleet: { type: 'string', default: '300,600' },
    zoom: { type: 'string', default: '16.5' },
    seconds: { type: 'string', default: '6' },
    cpu: { type: 'string', default: '2' },
    gpu: { type: 'string', default: 'swiftshader' },
    out: { type: 'string', default: 'perf-results' },
    width: { type: 'string', default: '390' },
    height: { type: 'string', default: '780' },
    dpr: { type: 'string', default: '3' },
    browser: { type: 'string' },
    headed: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (o.help) {
  console.log(
    'npm run perf:buses -- [--scenario pan|cadence|align|all] [--fleet 300,600] [--zoom 16.5] [--seconds 6] [--cpu 2] [--gpu swiftshader|default] [--url URL] [--headed]',
  );
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const outDir = resolve(project, o.out);
await mkdir(outDir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const base = new URL(o.url || 'http://127.0.0.1:4183/');
const CENTER = [121.5645, 25.0339]; // Taipei City Hall: dense real coverage, so the fleet feed is warm before the synthetic fleet replaces it
const BUS_MPS = 12; // the speed the far-zoom cadence is sized for (src/backends/gl-js/bus-bands.ts)
let server, browser;

async function startPreview() {
  server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(base.port || 4183), '--strictPort'],
    { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let logs = '';
  server.stdout.on('data', c => {
    logs = (logs + c).slice(-4000);
  });
  server.stderr.on('data', c => {
    logs = (logs + c).slice(-4000);
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('Preview failed (build first with VITE_PERF=1 VITE_DEBUG=1 npm run build): ' + logs);
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await sleep(100);
  }
  throw Error('Preview did not start. ' + logs);
}

const quantile = (values, q) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const median = v => quantile(v, 0.5);
const r1 = v => (typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(1) : null);

/** Page-level display frames: the gap between rAF callbacks is what a rider sees as smoothness. */
const startFrames = () => {
  const f = (window.__frames = { t: [], lng: [], on: true });
  const tick = () => {
    if (!f.on) return;
    const map = window.__tpbus.diagnostics.gl().map;
    f.t.push(performance.now());
    f.lng.push(map.getCenter().lng);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const stopFrames = () => {
  window.__frames.on = false;
  return { t: window.__frames.t, lng: window.__frames.lng };
};
/**
 * A sustained pan driven the way the sheet's camera transitions drive it: one synchronous `map.jumpTo()` per display frame (an
 * `easeTo` would be cancelled by whichever camera write comes next, and the app applies its scene camera by jumping too).
 */
const drivePan = ({ from, to, ms, f0, f1 }) =>
  new Promise(resolve => {
    const t0 = performance.now();
    const step = () => {
      const k = f0 + (f1 - f0) * Math.min(1, (performance.now() - t0) / ms);
      window.__tpbus.diagnostics.gl().map.jumpTo({ center: [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k] });
      if (k < f1 - 1e-9) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
/** Every change in a drawn bus position, in screen px: a far-zoom dot that jumps 3 px per update is what the cadence review is about. */
const startSteps = () => {
  const st = (window.__steps = { prev: new Map(), steps: [], frames: 0, on: true });
  const tick = () => {
    if (!st.on) return;
    st.frames++;
    const bl = window.__tpbus.diagnostics.gl().buses,
      map = window.__tpbus.diagnostics.gl().map,
      next = new Map();
    for (const b of bl.lastBuses || []) {
      const p = map.project([b.displayLon, b.displayLat]);
      next.set(b.vehicle, p);
      const q = st.prev.get(b.vehicle);
      if (!q) continue;
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d > 0.05) st.steps.push(d);
    }
    st.prev = next;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const stopSteps = () => {
  window.__steps.on = false;
  return { steps: window.__steps.steps, frames: window.__steps.frames };
};
/**
 * Is a dot actually painted where the map projects each predicted bus? The P1 failure mode is a canvas that stopped following the map.
 * Buses still fading in are skipped by the alignment check (a nearly transparent dot is correct), but their measured alpha is compared
 * with `DrawnBus.fade` — that is the P2 check that the canvas honours the predictor's anti-pop fade, like the 3D renderer did.
 */
const sampleDots = () => {
  const bl = window.__tpbus.diagnostics.gl().buses,
    map = window.__tpbus.diagnostics.gl().map,
    c = document.querySelector('canvas.bus-overlay');
  if (!c || getComputedStyle(c).display === 'none')
    return { canvas: false, buses: 0, checked: 0, missing: 0, fading: 0, fadeChecked: 0, fadeMatch: 0, fadeErrP50: null };
  const g = c.getContext('2d'),
    dpr = c.width / c.clientWidth,
    lb = bl.lastBuses || [];
  const pts = lb.map(b => map.project([b.displayLon, b.displayLat]));
  let checked = 0,
    missing = 0,
    fading = 0,
    fadeChecked = 0,
    fadeMatch = 0;
  const errs = [];
  for (let k = 0; k < lb.length; k++) {
    const b = lb[k],
      p = pts[k];
    if (p.x < 3 || p.y < 3 || p.x > c.clientWidth - 3 || p.y > c.clientHeight - 3) continue;
    const d = g.getImageData(Math.round(p.x * dpr) - 1, Math.round(p.y * dpr) - 1, 3, 3).data; // a 3x3 max tolerates a rounding pixel
    let a = 0;
    for (let i = 3; i < d.length; i += 4) a = Math.max(a, d[i]);
    if (b.fade >= 0.9) {
      checked++;
      if (a < 80) missing++;
      continue;
    } // fully faded in: its centre is the livery fill
    if (b.fade <= 0.05) continue;
    fading++;
    // Only buses with no neighbour within two dot radii: an overlapping dot would raise the sampled alpha, not the canvas be wrong.
    if (pts.some((q, j) => j !== k && Math.abs(q.x - p.x) < 8 && Math.abs(q.y - p.y) < 8)) continue;
    fadeChecked++;
    if (Math.abs(a - b.fade * 255) <= 64) fadeMatch++;
    errs.push(a - b.fade * 255);
  }
  errs.sort((x, y) => x - y);
  return {
    canvas: true,
    buses: lb.length,
    checked,
    missing,
    fading,
    fadeChecked,
    fadeMatch,
    fadeErrP50: errs.length ? Math.round(errs[errs.length >> 1]) : null,
  };
};
const busState = () => {
  const bl = window.__tpbus.diagnostics.gl().buses,
    map = window.__tpbus.diagnostics.gl().map;
  return {
    zoom: +map.getZoom().toFixed(2),
    lat: +map.getCenter().lat.toFixed(3),
    drawn: bl.counts.drawn,
    inView: bl.counts.inView,
    next: bl.next,
  };
};
/** The overlay's own draw cost, per call, including the redraws a camera move triggers (`schedule` timing sees whole frames only). */
const probeDraws = () => {
  const bl = window.__tpbus.diagnostics.gl().buses,
    d = (window.__draws = { ms: [], on: true });
  const orig = bl.drawOverlay;
  bl.drawOverlay = function (...a) {
    const t = performance.now();
    try {
      return orig.apply(this, a);
    } finally {
      d.ms.push(performance.now() - t);
    }
  };
  window.__undoDraws = () => {
    bl.drawOverlay = orig;
    d.on = false;
  };
};
const takeDraws = () => {
  window.__undoDraws();
  const ms = window.__draws.ms;
  return {
    calls: ms.length,
    p50: ms.length ? [...ms].sort((a, b) => a - b)[ms.length >> 1] : null,
    p95: ms.length ? [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.ceil(0.95 * ms.length) - 1)] : null,
    max: ms.length ? Math.max(...ms) : null,
    totalMs: ms.reduce((n, v) => n + v, 0),
  };
};
const metersPerPixel = (z, lat) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);

async function open() {
  const context = await browser.newContext({
    viewport: { width: +o.width, height: +o.height },
    deviceScaleFactor: +o.dpr,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  /** The app's own 5 s summary of the predictor: how often it runs and what it costs (perf builds log it via src/perf.ts). */
  const busFrames = [];
  page.on('console', m => {
    const t = m.text();
    if (!t.includes('bus layer frames')) return;
    const get = k => Number(new RegExp(`${k}=([\\d.]+)`).exec(t)?.[1]);
    busFrames.push({ fps: get('fps'), avgMs: get('avgMs'), maxMs: get('maxMs'), frames: get('frames'), buses: get('buses') });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: +o.cpu });
  const url = new URL(base);
  url.searchParams.set('perf', '');
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__tpbus?.places?.length && !document.querySelector('#loading'), null, { timeout: 90000 });
  if ((await page.getAttribute('#busesbtn', 'aria-checked')) !== 'true') {
    await page.click('#menubtn');
    await page.click('#labsbtn'); // the switch lives in the Experiments dialog
    await page.click('#busesbtn');
    await page.click('#labsclose');
  }
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  return { page, cdp, context, metrics, errors, busFrames };
}

/** One scenario run in a fresh page: the fleet feed, the tiles and the predictor must not carry over between measurements. */
async function panRun(n, zoom) {
  const { page, context, metrics, busFrames } = await open();
  try {
    await page.evaluate(c => window.__tpbus.diagnostics.gl().map.jumpTo({ center: c, zoom: 16.5, pitch: 0, bearing: -21 }), CENTER);
    await sleep(8000);
    await page.evaluate(n => window.__tpbus.diagnostics.gl().buses.setFakeFleet(n), n); // 0 = leave the real fleet alone
    await page.evaluate(zoom => window.__tpbus.diagnostics.gl().map.jumpTo({ zoom, pitch: 0, bearing: -21 }), zoom);
    await sleep(2500);
    await page.screenshot({ path: resolve(outDir, `buses-pan-${n || 'real'}.png`) });
    const drawn = (await page.evaluate(busState)).drawn;
    await page.evaluate(probeDraws);
    await page.evaluate(startFrames);
    busFrames.length = 0;
    const a = await metrics();
    // A sustained pan in sixth-of-a-window chunks, sampling dot alignment while the camera is still moving.
    const to = [CENTER[0] + 0.02, CENTER[1] + 0.012],
      chunks = 6,
      chunkMs = (+o.seconds * 1000) / chunks;
    let panChecked = 0,
      panMissing = 0;
    for (let i = 0; i < chunks; i++) {
      await page.evaluate(drivePan, { from: CENTER, to, ms: chunkMs, f0: i / chunks, f1: (i + 1) / chunks });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(r))); // let the frame that follows the last jump draw
      const s = await page.evaluate(sampleDots);
      panChecked += s.checked;
      panMissing += s.missing;
    }
    const b = await metrics();
    const { t, lng } = await page.evaluate(stopFrames);
    const draws = await page.evaluate(takeDraws);
    const after = await page.evaluate(busState);
    const gaps = t.slice(1).map((v, i) => v - t[i]);
    const p50 = median(gaps);
    const slow = gaps.filter(g => g > 2 * p50).length;
    const moved = Math.abs(lng.at(-1) - lng[0]) * 111320 * Math.cos((after.lat * Math.PI) / 180);
    return {
      scenario: 'pan',
      fleet: n || 'real',
      zoom: +after.zoom,
      seconds: +o.seconds,
      drawn,
      frames: gaps.length,
      p50: r1(p50),
      p95: r1(quantile(gaps, 0.95)),
      p99: r1(quantile(gaps, 0.99)),
      max: r1(Math.max(...gaps)),
      slowPercent: r1((100 * slow) / Math.max(1, gaps.length)),
      movedMeters: r1(moved),
      panChecked,
      panMissing,
      taskPercent: r1(((b.TaskDuration - a.TaskDuration) / +o.seconds) * 100),
      scriptPercent: r1(((b.ScriptDuration - a.ScriptDuration) / +o.seconds) * 100),
      overlayCallsPerSecond: r1(draws.calls / +o.seconds),
      overlayCallsPerFrame: r1(draws.calls / Math.max(1, gaps.length)),
      overlayMsP50: r1(draws.p50),
      overlayMsP95: r1(draws.p95),
      overlayMsMax: r1(draws.max),
      overlayPercent: r1((draws.totalMs / (+o.seconds * 1000)) * 100),
      predictor: busFrames.at(-1) ?? null,
      canvas: await page.evaluate(sampleDots),
    };
  } finally {
    await context.close();
  }
}

async function cadenceRun() {
  const { page, context, metrics, busFrames } = await open();
  const rows = [];
  try {
    await page.evaluate(c => window.__tpbus.diagnostics.gl().map.jumpTo({ center: c, zoom: 15.5, pitch: 0, bearing: -21 }), CENTER);
    await sleep(8000);
    // Around the hand-over at busMidZoom 15.5: the far band's interval, and how far a dot actually moves per repaint there.
    for (const zoom of [13, 14.5, 15, 15.25, 15.49]) {
      await page.evaluate(z => window.__tpbus.diagnostics.gl().map.jumpTo({ zoom: z, pitch: 0, bearing: -21 }), zoom);
      await sleep(2000);
      await page.evaluate(startSteps);
      await page.evaluate(probeDraws);
      busFrames.length = 0;
      const a = await metrics();
      await sleep(8000);
      const b = await metrics();
      const draws = await page.evaluate(takeDraws);
      const steps = await page.evaluate(stopSteps);
      const st = await page.evaluate(busState);
      const mpp = metersPerPixel(zoom, st.lat);
      rows.push({
        zoom,
        buses: st.drawn,
        intervalMs: st.next,
        stepP50: r1(median(steps.steps)),
        stepP95: r1(quantile(steps.steps, 0.95)),
        stepMax: r1(Math.max(...steps.steps)),
        expectedStep: r1((BUS_MPS / mpp) * (st.next / 1000)),
        overlayCallsPerSecond: r1(draws.calls / 8),
        overlayMsP95: r1(draws.p95),
        overlayPercent: r1((draws.totalMs / 8000) * 100),
        taskPercent: r1(((b.TaskDuration - a.TaskDuration) / 8) * 100),
        predictor: busFrames.at(-1) ?? null,
      });
      await page.screenshot({ path: resolve(outDir, `buses-cadence-z${zoom}.png`) });
    }
    return rows;
  } finally {
    await context.close();
  }
}

/**
 * The sheet's camera transitions call `map.jumpTo()` repeatedly, which fires movestart/moveend for every call. If a camera event cancels
 * the pending animation frame, the canvas can be starved and the dots detach from the map. Here: a synchronous jumpTo stream, then how
 * many display frames it takes before the dots are painted at their new positions (`lag` 1 = the same frame the camera moved).
 */
async function alignRun() {
  const { page, context } = await open();
  try {
    await page.evaluate(c => window.__tpbus.diagnostics.gl().map.jumpTo({ center: c, zoom: 15.5, pitch: 0, bearing: -21 }), CENTER);
    await sleep(8000);
    const results = [],
      misses = [],
      failures = [];
    for (const zoom of [13, 15.2, 16.5, 18]) {
      // 13 and 15.2 are in the far band, where a 1 s-style timer is pending
      await page.evaluate(z => window.__tpbus.diagnostics.gl().map.jumpTo({ zoom: z, pitch: 0, bearing: -21 }), zoom);
      await sleep(1500);
      for (let i = 0; i < 8; i++) {
        const dir = i % 2 ? -1 : 1;
        await page.evaluate(
          ({ dx, dy }) => {
            // one synchronous camera jump, exactly like a sheet transition
            const map = window.__tpbus.diagnostics.gl().map,
              c = map.getCenter();
            map.jumpTo({ center: [c.lng + dx, c.lat + dy] });
          },
          { dx: dir * 0.0016, dy: dir * 0.0009 },
        ); // ~100 x 60 px at z15.5
        let lag = 0,
          seen = 0;
        const trace = [];
        for (let f = 1; f <= 8; f++) {
          await page.evaluate(() => new Promise(r => requestAnimationFrame(r))); // one display frame
          const s = await page.evaluate(sampleDots);
          trace.push({ f, ...s });
          seen = Math.max(seen, s.checked);
          if (s.checked && !s.missing) {
            lag = f;
            break;
          }
        }
        // `lag` 0 with no fully drawn bus on screen means there was nothing to check (a busless patch of map), not a detached canvas.
        results.push({ zoom, i, lag: lag || (seen ? 0 : null), seen });
        if (!lag && seen) failures.push({ zoom, i, trace });
        misses.push(await page.evaluate(sampleDots));
      }
    }
    const verified = results.filter(r => r.lag !== null);
    await page.screenshot({ path: resolve(outDir, 'buses-align.png') });
    // The real thing, for good measure: search a stop and open its sheet, then settle back to the map view. The stop camera tween and the
    // sheet's per-frame `apply` both write the camera by jumping, and the layer is paused while the sheet covers the map.
    let sheet = null,
      sheetError = null;
    try {
      await page.locator('#q').fill('信義敦化');
      await page.locator('#results li').first().waitFor({ state: 'visible', timeout: 30000 });
      await page.locator('#results li').first().click();
      await page.waitForFunction(() => window.__tpbus.result && window.__tpbus.ctl.p === 0, null, { timeout: 60000 });
      await sleep(600);
      await page.evaluate(() => window.__tpbus.ctl.settle(1, 400));
      await page.waitForFunction(() => window.__tpbus.ctl.p === 1, null, { timeout: 30000 });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
      sheet = { backToMap: await page.evaluate(sampleDots) };
      await page.screenshot({ path: resolve(outDir, 'buses-align-sheet.png') });
    } catch (e) {
      sheetError = String(e).slice(0, 200);
    }
    const checked = misses.reduce((n, m) => n + m.checked, 0),
      missing = misses.reduce((n, m) => n + m.missing, 0);
    const fadeChecked = misses.reduce((n, m) => n + m.fadeChecked, 0),
      fadeMatch = misses.reduce((n, m) => n + m.fadeMatch, 0);
    const lags = verified.map(r => r.lag);
    return {
      scenario: 'align',
      jumps: results.length,
      verified: verified.length,
      unverified: results.length - verified.length,
      lagMax: lags.length ? Math.max(...lags) : null,
      lagMedian: median(lags),
      neverAligned: verified.filter(r => !r.lag).length,
      checked,
      missing,
      missPercent: r1((100 * missing) / Math.max(1, checked)),
      fadingSeen: misses.reduce((n, m) => n + m.fading, 0),
      fadeChecked,
      fadeMatchPercent: r1((100 * fadeMatch) / Math.max(1, fadeChecked)),
      fadeErrP50: median(misses.map(m => m.fadeErrP50).filter(v => v !== null)),
      failures,
      sheet,
      sheetError,
    };
  } finally {
    await context.close();
  }
}

try {
  if (!o.url) await startPreview();
  const args = o.gpu === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  browser = await chromium.launch({ executablePath: o.browser || process.env.CHROME_PATH || undefined, headless: !o.headed, args });
  const out = { cpu: +o.cpu, gpu: o.gpu, viewport: `${o.width}x${o.height}@${o.dpr}`, when: new Date().toISOString() };
  if (['all', 'pan'].includes(o.scenario)) out.pan = [];
  if (['all', 'cadence'].includes(o.scenario)) out.cadence = null;
  if (['all', 'align'].includes(o.scenario)) out.align = null;
  for (const n of ['all', 'pan'].includes(o.scenario) ? o.fleet.split(',').map(Number).filter(Number.isFinite) : [])
    out.pan.push(await panRun(n, +o.zoom));
  if (['all', 'cadence'].includes(o.scenario)) out.cadence = await cadenceRun();
  if (['all', 'align'].includes(o.scenario)) out.align = await alignRun();
  const file = resolve(outDir, `buses-${o.scenario}-${out.when.replace(/[:.]/g, '-')}.json`);
  await writeFile(file, JSON.stringify(out, null, 2));
  const flat = ({ canvas, predictor, ...r }) => ({
    ...r,
    dotMisses: canvas?.missing ?? undefined,
    checked: canvas?.checked ?? undefined,
    layerFps: predictor?.fps,
    layerMs: predictor?.avgMs,
  });
  console.log(`\ncpu x${o.cpu}, gpu=${o.gpu}, ${o.viewport}. Absolute numbers from headless Chromium are not phone numbers.`);
  if (out.pan) console.table(out.pan.map(flat));
  if (out.cadence) console.table(out.cadence.map(flat));
  if (out.align) console.table([out.align]);
  console.log(`wrote ${file}`);
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}

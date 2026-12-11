// Follow-a-bus benchmark: rides one synthetic bus along a real route in the production bundle, replaying every network request from a
// local cache so each run sees the same map, the same signals at the same time of day, and the same bus. Build first, then:
//   VITE_PERF=1 VITE_DEBUG=1 npm run build              # add `-- --minify false` for readable function names in profiles
//   npm run perf:ride                                   # 3 runs, phases: flight, cruise (moving / standing), zoom 14, look around
//   npm run perf:ride -- --profile cpu --runs 1         # + a .cpuprofile of the cruise and its hottest functions
//   npm run perf:ride -- --compare a.json b.json        # per-phase change between two results files
// The first run fills perf-results/ride-cache/ (tiles, style, static feeds, one real fleet snapshot); later runs need no network
// (`--offline` makes a cache miss fail the run). See scripts/perf/README.md.
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { busPlan, busRow, shiftRows } from './perf/ride-feed.mjs';
import { summarizePhase, medianOfRuns, profileHotspots } from './perf/ride-metrics.mjs';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { values: o } = parseArgs({
  options: {
    url: { type: 'string' },
    browser: { type: 'string' },
    route: { type: 'string', default: '307' },
    dir: { type: 'string', default: '0' },
    stop: { type: 'string', default: '捷運松江南京站' },
    lead: { type: 'string', default: '900' },
    clock: { type: 'string', default: '2026-11-25T10:30:00+08:00' },
    runs: { type: 'string', default: '3' },
    cruise: { type: 'string', default: '40' },
    hold: { type: 'string', default: '8' },
    cpu: { type: 'string', default: '1' },
    gpu: { type: 'string', default: 'default' },
    profile: { type: 'string', default: 'none' },
    others: { type: 'boolean', default: true },
    'no-others': { type: 'boolean', default: false },
    offline: { type: 'boolean', default: false },
    phases: { type: 'string', default: 'flight,cruise,zoom14,look' },
    width: { type: 'string', default: '390' },
    height: { type: 'string', default: '844' },
    dpr: { type: 'string', default: '3' },
    out: { type: 'string', default: 'perf-results/ride' },
    cache: { type: 'string', default: 'perf-results/ride-cache' },
    label: { type: 'string', default: '' },
    dist: { type: 'string', default: 'dist' },
    ab: { type: 'string', default: '' },
    headed: { type: 'boolean', default: false },
    screenshot: { type: 'boolean', default: false },
    'why-repaint': { type: 'boolean', default: false },
    setup: { type: 'string', default: '' },
    compare: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
  allowPositionals: true,
});
const HELP = `npm run perf:ride -- [options]
  --route 307 --dir 0        Route name (or id like tpe:R16111) and direction to ride
  --stop 捷運松江南京站      Selected stop (default: Nanjing E. Rd., dense with modelled signals): a fraction of the route, or a stop index (integer), or part of a stop name
  --lead 900                 The bus starts this many metres before the selected stop
  --clock ISO                Pinned wall clock (time of day picks the signal plans), default ${'2026-11-25T10:30:00+08:00'}
  --runs 3                   Fresh page per run; summaries are medians over runs
  --cruise 40 --hold 8       Seconds of plain following; seconds per zoom / look phase
  --phases flight,cruise,zoom14,look
  --cpu 1                    CDP CPU slowdown (4 approximates a mid-range phone's main thread)
  --gpu default|swiftshader  Renderer (default: the machine's GPU; the renderer string is recorded)
  --profile none|cpu|trace   CPU profile (or trace) of the cruise phase, with its hottest functions. Not for timing comparisons
  --no-others                Only the followed bus (default: the rest of the recorded fleet too)
  --offline                  Fail on a cache miss instead of fetching
  --url URL                  Existing server (default: vite preview of --dist on 127.0.0.1:4184)
  --dist dist                The build to serve (relative to app/)
  --ab dirA,dirB             Serve two builds and alternate their runs (A B B A ...), so a busy machine slows both alike;
                             prints the change from A to B. Build each with --outDir, e.g. npx vite build --outDir perf-results/build-main
  --browser PATH             Chrome/Chromium (default: $CHROME, else ${MAC_CHROME} if present)
  --setup 'JS'               Run JS in the page as the ride starts (an experiment without a rebuild), e.g. 'window.__tpbus.diagnostics.gl().map._fadeDuration = 0'
  --why-repaint              Count who asks the map to repaint during the cruise (call stacks; use an unminified build)
  --screenshot               Save the screen after the first phase (to check the scene)
  --label NAME --out DIR     Results go to DIR/<time>-<label>/results.json
  --compare A.json B.json    Print per-phase change from A to B`;
if (o.help) {
  console.log(HELP);
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (o.compare) {
  const files = process.argv.slice(2).filter(x => x.endsWith('.json'));
  if (files.length !== 2) throw Error('--compare takes two results.json files');
  const [a, b] = await Promise.all(files.map(f => readFile(f, 'utf8').then(JSON.parse)));
  compare(a, b);
  process.exit(0);
}

const cacheDir = resolve(project, o.cache);
await mkdir(cacheDir, { recursive: true });
const clockAt = Date.parse(o.clock);
if (!Number.isFinite(clockAt)) throw Error(`--clock ${o.clock}: not a date`);
const base = new URL(o.url || 'http://127.0.0.1:4184/');
const others = o.others && !o['no-others'];
const phases = o.phases.split(',').map(s => s.trim());
let browser;

const servers = [];
async function startPreview(dist, url) {
  if (!existsSync(resolve(project, dist, 'index.html')))
    throw Error(`No ${dist}/index.html: build first with VITE_PERF=1 VITE_DEBUG=1 npm run build (or npx vite build --outDir ${dist})`);
  const server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', url.port, '--strictPort', '--outDir', dist],
    {
      cwd: project,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  servers.push(server);
  let logs = '';
  for (const s of [server.stdout, server.stderr]) s.on('data', c => (logs = (logs + c).slice(-4000)));
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('Preview failed: ' + logs);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await sleep(100);
  }
  throw Error('Preview did not start. ' + logs);
}

// ---- network: every request off this machine is served from the cache (filled on a miss unless --offline); the live bus feeds are
// synthesised from the recorded fleet plus the followed bus.
const cacheStats = { hits: 0, misses: 0, failed: [] };
const cachePath = url => join(cacheDir, createHash('sha1').update(url).digest('hex'));
async function cached(route) {
  const url = route.request().url(),
    p = cachePath(url);
  if (existsSync(p + '.json')) {
    cacheStats.hits++;
    const meta = JSON.parse(await readFile(p + '.json', 'utf8'));
    return { status: meta.status, headers: meta.headers, body: await readFile(p + '.bin'), meta };
  }
  cacheStats.misses++;
  if (o.offline) {
    cacheStats.failed.push(url);
    return null;
  }
  const res = await route.fetch();
  const body = await res.body(),
    headers = { 'content-type': res.headers()['content-type'] ?? 'application/octet-stream', 'access-control-allow-origin': '*' };
  const meta = { url, status: res.status(), headers, fetchedAt: Date.now() };
  if (res.ok()) {
    await writeFile(p + '.bin', body);
    await writeFile(p + '.json', JSON.stringify(meta));
  }
  return { status: res.status(), headers, body, meta };
}

/** Per run: which bus to synthesise, and the branches whose recorded buses are dropped so the followed bus is the route's only one. */
const feed = { ride: null, drop: new Set(), recorded: new Map() };
async function serveBusFeed(route, nowMs) {
  const url = route.request().url(),
    src = url.includes('/ntpcbus/') ? 'ntpc' : 'tpe';
  let rows = [];
  if (others) {
    let rec = feed.recorded.get(url);
    if (!rec) {
      const c = await cached(route);
      if (!c) return route.abort();
      const text = gunzipSync(c.body).toString('utf8').replace(/^﻿/, '');
      rec = { rows: JSON.parse(text).BusInfo ?? [], at: c.meta.fetchedAt };
      feed.recorded.set(url, rec);
    }
    rows = shiftRows(rec.rows, rec.at, nowMs).filter(r => !feed.drop.has(`${src}:P${Number(r.RouteID)}`));
  }
  const r = feed.ride;
  if (r && r.source === src) rows.push(busRow({ ...r, nowMs }));
  const body = gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: rows.at(-1)?.DataTime ?? '' }, BusInfo: rows }));
  return route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body });
}

// ---- page side
/** Pins Date to `clockAt` (advancing in real time) and turns live buses and signal lights on. performance.now and rAF are untouched. */
const pageInit = ({ off }) => {
  const R = Date,
    realNow = R.now.bind(R),
    now = () => realNow() + off;
  globalThis.Date = new Proxy(R, {
    construct: (t, a, nt) => Reflect.construct(t, a.length ? a : [now()], nt),
    apply: () => new R(now()).toString(),
    get: (t, k, r) => (k === 'now' ? now : Reflect.get(t, k, r)),
  });
  try {
    const k = 'tpbus.settings.v1';
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), showBuses: true }));
  } catch {}
};
/** rAF intervals, map renders and long tasks, read per second by the harness. */
const installProbe = () => {
  const p = (window.__rideProbe = { frames: [], renders: 0, longTasks: 0, last: 0 });
  const tick = t => {
    if (p.last) p.frames.push(t - p.last);
    p.last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  (window.__tpbus.diagnostics?.gl?.() ?? window.__tpbus.adapter).map.on('render', () => p.renders++);
  try {
    new PerformanceObserver(l => (p.longTasks += l.getEntries().length)).observe({ type: 'longtask', buffered: false });
  } catch {}
};
const takeProbe = () => {
  const p = window.__rideProbe,
    r = window.__tpbus.ride(),
    b = r?.lastBus;
  const out = { frames: p.frames.splice(0), renders: p.renders, longTasks: p.longTasks, bus: b ? [b.displayLon, b.displayLat] : null };
  p.renders = 0;
  p.longTasks = 0;
  return out;
};
/** The ride's sticky zoom: the camera director's since step 3.5e; on an older build (`--ab`) the ride's own `zoomOffset`. */
const setRideZoomOffset = offset => {
  const t = window.__tpbus;
  if (t.setFollowZoomOffset) t.setFollowZoomOffset(offset);
  else t.ride().zoomOffset = offset;
};
const rideState = () => {
  const t = window.__tpbus,
    r = t.ride(),
    sig = (t.diagnostics?.gl?.() ?? t.adapter).signals;
  return {
    riding: !!r,
    hasBus: !!r?.lastBus,
    paused: !!r?.paused,
    zoom: (t.diagnostics?.gl?.() ?? t.adapter).map.getZoom(),
    passes: sig?.rideRoute?.passes?.length ?? 0,
    headsAhead: sig?.rideAhead?.length ?? 0,
    // the badges: the GL signal layer's (since the signals moved to the scene, `signals` is the host's coordinator, without them)
    countdowns: (s => (s ? s.split('|').length : 0))(sig?.cdSig ?? t.diagnostics?.gl?.()?.scene?.signals?.cdSig),
    buses: (t.diagnostics?.gl?.() ?? t.adapter).buses?.lastBuses?.length ?? null,
  };
};

async function metrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
  return { task: m.TaskDuration * 1000, script: m.ScriptDuration * 1000, layout: (m.LayoutDuration + m.RecalcStyleDuration) * 1000 };
}
const dist = (a, b) => (a && b ? Math.hypot((a[0] - b[0]) * 101_000, (a[1] - b[1]) * 111_000) : 0);

/** Measure `seconds` of whatever the page is doing, one sample per second. */
async function measure(page, cdp, seconds) {
  await page.evaluate(takeProbe); // drop what came before
  let m0 = await metrics(cdp),
    t0 = Date.now(),
    prev = (await page.evaluate(takeProbe)).bus;
  const samples = [];
  for (let i = 0; i < seconds; i++) {
    await sleep(1000 - ((Date.now() - t0) % 1000));
    const [m1, p] = [await metrics(cdp), await page.evaluate(takeProbe)],
      t1 = Date.now();
    samples.push({
      ms: t1 - t0,
      taskMs: m1.task - m0.task,
      scriptMs: m1.script - m0.script,
      layoutMs: m1.layout - m0.layout,
      renders: p.renders,
      frames: p.frames,
      longTasks: p.longTasks,
      movedM: dist(prev, p.bus),
    });
    prev = p.bus ?? prev;
    m0 = m1;
    t0 = t1;
  }
  return samples;
}

async function oneRun(run, outDir, url, tag) {
  const off = clockAt - Date.now();
  const fakeNow = () => Date.now() + off;
  feed.ride = null;
  feed.drop = new Set();
  const gpuArgs =
    o.gpu === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--ignore-gpu-blocklist'];
  const exe = o.browser || process.env.CHROME || (existsSync(MAC_CHROME) ? MAC_CHROME : undefined);
  browser = await chromium.launch({ executablePath: exe, headless: !o.headed, args: gpuArgs });
  const context = await browser.newContext({
    viewport: { width: +o.width, height: +o.height },
    deviceScaleFactor: +o.dpr,
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(pageInit, { off });
  await context.route(
    u => u.hostname !== base.hostname,
    async route => {
      const url = route.request().url();
      if (/\/GetBusData\.gz(\?|$)/.test(url)) return serveBusFeed(route, fakeNow());
      const c = await cached(route);
      return c ? route.fulfill({ status: c.status, headers: c.headers, body: c.body }) : route.abort();
    },
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' }).catch(() => cdp.send('Performance.enable'));
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      (window.__tpbus?.diagnostics?.gl?.() ?? window.__tpbus?.adapter)?.map?.loaded?.() &&
      window.__tpbus.index &&
      !document.querySelector('#loading'),
    null,
    {
      timeout: 90_000,
    },
  );

  // the route, its branch ids (to drop its recorded buses), and the selected stop
  const pick = await page.evaluate(
    ({ name, dir, stop }) => {
      const t = window.__tpbus,
        i = t.index,
        id = i.routes[name] ? name : Object.keys(i.routes).find(k => i.routes[k].name === name);
      if (!id) return { error: `no route ${name}` };
      const seq = i.sequences[`${id}:${dir}`] ?? [];
      if (seq.length < 4) return { error: `${id} direction ${dir} has ${seq.length} stops` };
      const names = seq.map(v => i.locations[v.locationId]?.name ?? '');
      let occ = /^\d+$/.test(stop)
        ? +stop
        : /^0?\.\d+$/.test(stop)
          ? Math.floor(+stop * seq.length)
          : names.findIndex(n => n.includes(stop));
      occ = Math.max(1, Math.min(seq.length - 1, occ));
      const branches = Object.entries(i.routeIdByPath ?? {})
        .filter(([, r]) => r === id)
        .map(([k]) => k);
      return { id, occ, stopName: names[occ], locationId: seq[occ].locationId, branches };
    },
    { name: o.route, dir: +o.dir, stop: o.stop },
  );
  if (pick.error) throw Error(pick.error);
  const source = pick.id.split(':')[0];
  const branch = pick.branches.find(k => k.startsWith(`${source}:P`));
  if (!branch) throw Error(`${pick.id}: no live-feed branch id in routeIdByPath`);
  feed.drop = new Set(pick.branches);

  await page.evaluate(({ id, dir, loc }) => window.__tpbus.openRouteDetail(id, dir, { contextLocationId: loc }), {
    id: pick.id,
    dir: +o.dir,
    loc: pick.locationId,
  });
  // the shape the predictor pins buses to (road quality once the road shapes load), as lon/lat with cumulative metres
  const pattern = `${pick.id}:${o.dir}`;
  const shape = await page
    .waitForFunction(
      ({ pattern, occ }) => {
        const sh = window.__tpbus.predictor?.shapeFor(pattern);
        if (!sh || sh.quality !== 'road') return null;
        const lon = [],
          lat = [];
        for (let k = 0; k < sh.n; k++) {
          const v = sh.vertex(k);
          lon.push(sh.frame.lon(v.x));
          lat.push(sh.frame.lat(v.y));
        }
        return { lon, lat, cum: [...sh.cum], stopS: [...sh.stopS].filter(Number.isFinite), at: sh.stopS[occ] };
      },
      { pattern, occ: pick.occ },
      { timeout: 60_000, polling: 250 },
    )
    .then(h => h.jsonValue());
  const startS = Math.max(0, shape.at - +o.lead);
  Object.assign(pick, { stopAtM: Math.round(shape.at), startM: Math.round(startS), shapeM: Math.round(shape.cum.at(-1)) });
  const plan = busPlan({ startS, endS: shape.cum.at(-1), stops: shape.stopS });
  feed.ride = {
    source,
    path: shape,
    plan,
    startMs: fakeNow(),
    busId: 'PERF-RIDE',
    branchId: Number(branch.split(':P')[1]),
    goBack: +o.dir,
  };
  // the follow button appears once a feed poll has the bus approaching the selected stop
  await page.waitForFunction(() => !document.getElementById('ride-fab')?.hidden, null, { timeout: 60_000, polling: 250 });
  await page.evaluate(installProbe);
  const renderer = await page.evaluate(() => {
    const gl = (window.__tpbus.diagnostics?.gl?.() ?? window.__tpbus.adapter).map.painter?.context?.gl,
      ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
  });
  // the ride steps at 30 fps on a touch screen and 60 with a mouse (src/backends/gl-js/bus-layer.ts RIDE_MS): the emulated phone must be the former
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: +o.cpu });

  const result = { run, renderer, coarse, route: pick, phases: {}, scene: {}, errors };
  const fab = page.locator('#ride-fab');
  await fab.click();
  if (o.setup) await page.evaluate(o.setup);
  if (phases.includes('flight')) result.phases.flight = await measure(page, cdp, 2);
  else await sleep(1500);
  const scene = await page.evaluate(rideState);
  result.scene.start = scene;
  if (o.screenshot) await page.screenshot({ path: join(outDir, `${tag}run${run}-ride.png`) });
  result.scene.heads = await page.evaluate(() => {
    const sig = (window.__tpbus.diagnostics?.gl?.() ?? window.__tpbus.adapter).signals,
      // the host's signal coordinator (`features`, a ride's drawn heads are those the route uses), or an older build's GL layer (`dirLive`)
      fs = sig?.features ? (sig.features() ?? []).filter(f => !sig.ride || f.ru === 1) : (sig?.dirLive?.(Date.now())?.features ?? []);
    return fs.filter(f => f.k === 'h').map(f => ({ id: f.id, tier: f.tier, cd: f.cd ?? null, ru: f.ru }));
  });
  if (!scene.riding || !scene.hasBus) throw Error(`the ride did not start: ${JSON.stringify(scene)}`);
  if (!scene.passes) console.warn(`  ! no signal junctions on this ride: stoplights and countdowns are not exercised`);

  if (phases.includes('cruise')) {
    let profiling = false;
    if (o.profile === 'cpu') {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await cdp.send('Profiler.start');
      profiling = true;
    } else if (o.profile === 'trace') {
      await browser.startTracing(page, { path: join(outDir, `${tag}run${run}-cruise.trace.json`), screenshots: false });
    }
    if (o['why-repaint'])
      await page.evaluate(() => {
        const map = (window.__tpbus.diagnostics?.gl?.() ?? window.__tpbus.adapter).map,
          w = (window.__repaints = new Map());
        const orig = map.triggerRepaint.bind(map);
        map.triggerRepaint = () => {
          const k = (new Error().stack ?? '')
            .split('\n')
            .slice(2, 12)
            .map(l => l.trim().replace(/\(?https?:\/\/[^/]+\/assets\//, '('))
            .join(' < ');
          w.set(k, (w.get(k) ?? 0) + 1);
          return orig();
        };
        // tile reloads per source (MapLibre keeps one tile cache per source)
        const caches = map.style.tileManagers ?? map.style.sourceCaches ?? {};
        for (const [id, c] of Object.entries(caches)) {
          const rl = c._reloadTile?.bind(c);
          if (rl)
            c._reloadTile = (...a) => {
              const k = 'reloadTile ' + id;
              w.set(k, (w.get(k) ?? 0) + 1);
              return rl(...a);
            };
        }
        const rs = map.style._reloadSource?.bind(map.style);
        if (rs)
          map.style._reloadSource = id => {
            const k =
              'reloadSource ' +
              id +
              ' < ' +
              (new Error().stack ?? '')
                .split('\n')
                .slice(2, 6)
                .map(l => l.trim())
                .join(' < ');
            w.set(k, (w.get(k) ?? 0) + 1);
            return rs(id);
          };
      });
    const cruise = await measure(page, cdp, +o.cruise);
    if (o['why-repaint']) result.repaints = await page.evaluate(() => [...window.__repaints].sort((a, b) => b[1] - a[1]).slice(0, 15));
    if (profiling) {
      const { profile } = await cdp.send('Profiler.stop');
      await writeFile(join(outDir, `${tag}run${run}-cruise.cpuprofile`), JSON.stringify(profile));
      const moving = new Set(cruise.flatMap((x, i) => (x.movedM >= 1 ? [i] : [])));
      result.hotspots = profileHotspots(profile);
      result.hotspotsMoving = profileHotspots(profile, 15, i => moving.has(i));
      result.hotspotsStanding = profileHotspots(profile, 15, i => i < cruise.length && !moving.has(i));
    } else if (o.profile === 'trace') await browser.stopTracing();
    result.phases.cruise = cruise;
    // moving and standing seconds apart: standing still should cost far less than moving
    result.phases['cruise:moving'] = cruise.filter(s => s.movedM >= 1);
    result.phases['cruise:standing'] = cruise.filter(s => s.movedM < 1);
    result.scene.cruise = await page.evaluate(rideState);
  }
  if (phases.includes('zoom14')) {
    await page.evaluate(setRideZoomOffset, 14 - 17.5);
    await sleep(1200);
    result.phases.zoom14 = await measure(page, cdp, +o.hold);
    result.scene.zoom14 = await page.evaluate(rideState);
    await page.evaluate(setRideZoomOffset, 0);
    await sleep(1200);
  }
  if (phases.includes('look')) {
    // a drag that leaves the bus on screen: the view holds, then flies back to the bus
    const cx = +o.width / 2,
      cy = +o.height * 0.4;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++) await page.mouse.move(cx - k * 8, cy + k * 5);
    await page.mouse.up();
    result.phases.look = await measure(page, cdp, Math.max(4, +o.hold));
    result.scene.look = await page.evaluate(rideState);
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await browser.close();
  browser = null;
  return result;
}

function printSummary(summary) {
  const cols = [
    'busyMsPerS',
    'scriptMsPerS',
    'layoutMsPerS',
    'rendersPerS',
    'framesPerS',
    'frameP95Ms',
    'frameMaxMs',
    'overBudgetPercent',
    'longTasks',
  ];
  console.log(['phase'.padEnd(16), 'secs', ...cols.map(c => c.replace(/PerS$|Ms$|Percent$/, ''))].join('\t'));
  for (const [name, s] of Object.entries(summary))
    if (s) console.log([name.padEnd(16), s.seconds, ...cols.map(c => s[c] ?? '-')].join('\t'));
}

function compare(a, b) {
  console.log(`A: ${a.label || a.startedAt} (${a.commit?.slice(0, 8)})\nB: ${b.label || b.startedAt} (${b.commit?.slice(0, 8)})`);
  const cols = ['busyMsPerS', 'scriptMsPerS', 'rendersPerS', 'frameP95Ms', 'longTasks'];
  console.log(['phase'.padEnd(16), ...cols].join('\t'));
  for (const name of Object.keys(a.summary)) {
    const x = a.summary[name],
      y = b.summary[name];
    if (!x || !y) continue;
    const cell = c => {
      if (typeof x[c] !== 'number' || typeof y[c] !== 'number') return '-';
      const pct = x[c] ? Math.round((100 * (y[c] - x[c])) / x[c]) : 0;
      return `${x[c]}→${y[c]} (${pct >= 0 ? '+' : ''}${pct}%)`;
    };
    console.log([name.padEnd(16), ...cols.map(cell)].join('\t'));
  }
}

try {
  const builds = o.ab ? o.ab.split(',').map(d => d.trim()) : [o.url ? null : o.dist];
  if (builds.length > 2) throw Error('--ab takes two builds');
  const urls = builds.map((d, i) => (d === null ? base : new URL(`http://127.0.0.1:${+base.port + i}/`)));
  for (let i = 0; i < builds.length; i++) if (builds[i] !== null) await startPreview(builds[i], urls[i]);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = resolve(project, o.out, stamp + (o.label ? '-' + o.label : ''));
  await mkdir(outDir, { recursive: true });
  const runsBy = builds.map(() => []);
  for (let run = 1; run <= +o.runs; run++)
    // A B, then B A: a machine that gets busier (or cooler) through the session slows both builds alike
    for (const i of run % 2 || builds.length === 1 ? builds.keys() : [...builds.keys()].reverse()) {
      const tag = builds.length > 1 ? `${'AB'[i]}-` : '';
      process.stdout.write(`${tag}run ${run}/${o.runs} … `);
      const r = await oneRun(run, outDir, urls[i], tag);
      r.summary = Object.fromEntries(Object.entries(r.phases).map(([k, v]) => [k, summarizePhase(v)]));
      runsBy[i].push(r);
      const sc = r.scene.cruise ?? r.scene.start;
      console.log(
        `busy ${r.summary.cruise?.busyMsPerS ?? '-'} ms/s while cruising; ${sc.passes} signal passes, ${sc.headsAhead} heads and ${sc.countdowns} countdowns shown, ${sc.buses} buses drawn`,
      );
      if (r.errors.length) console.warn('  page errors:', r.errors.slice(0, 3));
    }
  let commit = null;
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim();
  } catch {}
  const all = builds.map((dist, i) => {
    const runs = runsBy[i],
      names = [...new Set(runs.flatMap(r => Object.keys(r.summary)))];
    return {
      schemaVersion: 1,
      label: builds.length > 1 ? `${o.label ? o.label + ' ' : ''}${'AB'[i]}: ${dist}` : o.label,
      startedAt: stamp,
      commit,
      build: dist ?? o.url,
      options: o,
      renderer: runs[0]?.renderer,
      cache: cacheStats,
      summary: Object.fromEntries(names.map(n => [n, medianOfRuns(runs.map(r => r.summary[n]))])),
      runs,
    };
  });
  for (const [i, results] of all.entries())
    await writeFile(join(outDir, builds.length > 1 ? `results-${'AB'[i]}.json` : 'results.json'), JSON.stringify(results, null, 1));
  const results = all.at(-1),
    runs = results.runs,
    summary = results.summary;
  if (all.length > 1) {
    console.log(`\nmedians over ${runs.length} run(s) each, cpu ×${o.cpu}, ${results.renderer}`);
    compare(all[0], all[1]);
  }
  console.log(`\n${all.length > 1 ? 'B: ' : ''}medians over ${runs.length} run(s), cpu ×${o.cpu}, ${results.renderer}`);
  printSummary(summary);
  for (const [k, n] of runs[0]?.repaints ?? []) console.log(`repaint ×${n}: ${k}`);
  const hr = runs.find(r => r.hotspots),
    hot = hr?.hotspots;
  if (hot) {
    for (const [name, h] of [
      ['moving', hr.hotspotsMoving],
      ['standing', hr.hotspotsStanding],
    ]) {
      console.log(`\ncruise seconds ${name}: ${h.busyMs} ms busy. Heaviest call trees:`);
      for (const f of h.inclusive.slice(0, 12))
        console.log(`  ${String(f.percent).padStart(5)}%  ${String(f.ms).padStart(7)} ms  ${f.name}`);
    }
    console.log(`\ncruise CPU profile: ${hot.busyMs} ms busy. By file:`);
    for (const f of hot.files) console.log(`  ${String(f.percent).padStart(5)}%  ${f.ms} ms  ${f.file}`);
    console.log('Heaviest call trees (inclusive time):');
    for (const f of hot.inclusive) console.log(`  ${String(f.percent).padStart(5)}%  ${String(f.ms).padStart(7)} ms  ${f.name}`);
    console.log('Hottest functions (self time):');
    for (const f of hot.functions)
      console.log(`  ${String(f.percent).padStart(5)}%  ${String(f.ms).padStart(7)} ms  ${f.name}  ${f.where}`);
  }
  console.log(
    `\ncache: ${cacheStats.hits} hits, ${cacheStats.misses} misses${cacheStats.failed.length ? `, ${cacheStats.failed.length} failed offline` : ''}`,
  );
  console.log(`results: ${outDir}`);
} finally {
  await browser?.close().catch(() => {});
  for (const server of servers) server.kill();
}

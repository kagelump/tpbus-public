// Per-session network load of the real app (#18): requests and wire bytes by host class and phase, cold then warm cache.
// Live feeds (no ?fixture), headless Chromium + MapLibre GL JS at a phone viewport. Writes JSON (stdout or --out); never commit it.
//   npm run dev -- --host 127.0.0.1 --port 5180 --strictPort
//   node scripts/measure-session-load.mjs http://127.0.0.1:5180/ [--out s.json] [--scale 1]
// Phases: launch -> stop view (5 min) at a stop both cities serve -> a route (2 min) -> live buses on (3 min) -> 10 pan/zoom gestures.
// --scale 0.2 shortens every timed phase (for a quick check). The warm run reuses the cold run's profile (IndexedDB tiles + index,
// HTTP cache). Limits: desktop Chromium, not WKWebView or MapLibre Native (iOS, #240); Chromium's HTTP cache is not WKWebView's.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregateRequests } from './load-lib.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const url = args.find(a => /^https?:/.test(a)) || 'http://127.0.0.1:5180/';
const OUT = opt('out', null),
  SCALE = Number(opt('scale', '1'));
const PHASES = { stop: 5 * 60_000, route: 2 * 60_000, buses: 3 * 60_000 };
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const exe = process.env.CHROME || (fs.existsSync(cached) ? cached : undefined);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tpbus-load-'));

async function run(label) {
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: exe,
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader'],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  let phase = 'launch';
  // Playwright reports the page's requests and its dedicated workers' (the data worker fetches the feeds, MapLibre's workers the
  // tiles) on the page. sizes() is the wire size: response headers + encoded body.
  const records = [];
  page.on('requestfinished', async r => {
    const ph = phase;
    try {
      const [s, resp] = await Promise.all([r.sizes(), r.response()]);
      records.push({ url: r.url(), phase: ph, status: resp?.status() ?? 0, bytes: s.responseHeadersSize + s.responseBodySize });
    } catch {
      records.push({ url: r.url(), phase: ph, status: 0, bytes: 0 });
    }
  });
  page.on('requestfailed', r => records.push({ url: r.url(), phase, status: 0, bytes: 0, failed: true, error: r.failure()?.errorText }));

  const wait = ms => page.waitForTimeout(Math.round(ms * SCALE));
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 180_000 });
  const readyMs = Date.now() - t0;
  await page.waitForTimeout(5000);

  // A stop both cities serve, nearest Taipei Main Station.
  const stop = await page.evaluate(() => {
    const t = window.__tpbus,
      idx = t.index,
      at = [121.517, 25.0478];
    const cities = p => new Set(p.locations.flatMap(l => (idx.visitsByLocation[l.id] ?? []).map(v => v.routeId.split(':')[0])));
    const both = [...t.places]
      .filter(p => p.locations.length && cities(p).has('tpe') && cities(p).has('ntpc'))
      .sort((a, b) => Math.hypot(a.lon - at[0], a.lat - at[1]) - Math.hypot(b.lon - at[0], b.lat - at[1]))[0];
    if (!both) return null;
    const visits = both.locations.flatMap(l => idx.visitsByLocation[l.id] ?? []);
    return { id: both.id, name: both.name, routeId: visits.find(v => v.routeId.startsWith('tpe:'))?.routeId ?? null };
  });
  if (!stop) throw new Error('no stop served by both cities in the index');
  phase = 'stop';
  await page.evaluate(id => window.__tpbus.selectPlace(id), stop.id);
  await wait(PHASES.stop);

  phase = 'route';
  if (stop.routeId) await page.evaluate(id => window.__tpbus.openRouteDetail(id, 0), stop.routeId);
  await wait(PHASES.route);

  phase = 'buses';
  await page.evaluate(() => document.getElementById('busesbtn')?.click());
  await wait(PHASES.buses);
  await page.evaluate(() => document.getElementById('busesbtn')?.click());

  phase = 'pan-zoom';
  if (stop.routeId) await page.evaluate(() => window.__tpbus.closeRouteToMap?.());
  await page.evaluate(() => window.__tpbus.closePlace?.());
  const moves = [
    [121.517, 25.0478, 14],
    [121.5434, 25.0418, 15],
    [121.5645, 25.0339, 14.5],
    [121.5254, 25.0263, 15.5],
    [121.5019, 25.0375, 13.5],
    [121.5131, 25.0632, 14],
    [121.5483, 25.0586, 15],
    [121.5705, 25.0478, 13],
    [121.4972, 25.0115, 14],
    [121.517, 25.0478, 16],
  ];
  for (const [lon, lat, zoom] of moves) {
    await page.evaluate(c => window.__tpbus.adapter.map.easeTo({ center: [c[0], c[1]], zoom: c[2], duration: 800 }), [lon, lat, zoom]);
    await page.waitForTimeout(3000);
  }
  await page.waitForTimeout(3000);
  const tiles = await page.evaluate(() => window.__tpbus.adapter.tileSummary?.() ?? null).catch(() => null);
  await ctx.close();
  const all = records.filter(r => !r.url.startsWith('data:') && !r.url.startsWith('blob:'));
  return {
    label,
    readyMs,
    stop,
    tileSummary: tiles,
    requests: all.length,
    byPhase: aggregateRequests(all),
    phaseMs: Object.fromEntries(Object.entries(PHASES).map(([k, v]) => [k, Math.round(v * SCALE)])),
  };
}

const cold = await run('cold');
const warm = await run('warm');
fs.rmSync(profile, { recursive: true, force: true });
const out = { url, measuredAt: new Date().toISOString(), viewport: '390x844@3', scale: SCALE, runs: [cold, warm] };
const json = JSON.stringify(out, null, 1);
if (OUT) fs.writeFileSync(OUT, json + '\n');
else console.log(json);

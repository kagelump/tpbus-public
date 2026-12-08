// MapLibre throws its style away and rebuilds it from a snapshot after a lost WebGL context, and after it restarts its workers on a
// return to the foreground (iOS kills a hidden page's workers). The snapshot keeps sources, layers and images but not the global or
// feature state (src/backends/gl-js/map-rebuild.ts). After either rebuild, on the plain map, with search results, with a stop open and in the
// route view, the map must hold what it held before; nothing may throw while the context is lost; a stop opened while it is lost
// must come back as if opened normally; and the next change (closing the stop) must reach the map, not be skipped as "unchanged".
//   npm run dev -- --host 127.0.0.1 --port 5221 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/style-rebuild.mjs http://127.0.0.1:5221/
// Base map tiles are not needed: without them the map is blank, and the state checked here is the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5221/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
fs.mkdirSync('e2e/out', { recursive: true });
const errors = [];
const failures = [];

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', e => errors.push(`pageerror ${String(e)}`));
  page.on('console', m => {
    const t = m.text();
    // a style expression reading global state that is not there (MapLibre warns, then draws the fallback value)
    if (m.type() === 'warning' && /^layers\[(stop|sig|st|rt|isl|zebra)[^\]]*\].*found null/.test(t)) errors.push(`warning ${t}`);
    else if (m.type() === 'error' && !/Failed to load resource|Failed to fetch|tiles\.openfreemap\.org|feed unavailable/.test(t))
      errors.push(`error ${t}`);
  });
  // The flow finds MapLibre's module by its resource-timing entry; a dev build loads more than the default 250 resources before it.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10000));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  const settle = () =>
    page.evaluate(async () => {
      const a = window.__tpbus.adapter;
      await a.whenBaseShown(15000);
      await a.whenIdle(8000);
      await new Promise(r => setTimeout(r, 400)); // the stop labels are placed just after idle
      await a.whenIdle(4000);
    });

  /** What the map holds that the app put there, normalised so that "not set" and a default compare equal. */
  const dump = () =>
    page.evaluate(() => {
      const t = window.__tpbus,
        a = t.adapter,
        m = a.map,
        style = m.style;
      if (!style) return { style: 'none' };
      const sorted = o => JSON.stringify(Object.fromEntries(Object.entries(o ?? {}).sort(([x], [y]) => (x < y ? -1 : 1))));
      const out = { global: sorted(m.getGlobalState()) };
      // feature state, without the values that read as unset (ctx 0, pulse false)
      for (const [id, tm] of Object.entries(style.tileManagers)) {
        const fs = tm._state,
          o = {};
        for (const sl of new Set([...Object.keys(fs.state), ...Object.keys(fs.stateChanges)]))
          for (const f of new Set([...Object.keys(fs.state[sl] ?? {}), ...Object.keys(fs.stateChanges[sl] ?? {})])) {
            const v = Object.fromEntries(Object.entries(fs.getState(sl, f)).filter(([, x]) => x !== 0 && x !== false && x != null));
            if (Object.keys(v).length) o[f] = sorted(v);
          }
        if (Object.keys(o).length) out[`featureState:${id}`] = sorted(o);
      }
      const st = m.getStyle();
      for (const l of st.layers)
        out[`layer:${l.id}`] = { paint: l.paint ?? {}, layout: l.layout ?? {}, filter: l.filter, z: [l.minzoom, l.maxzoom] };
      out.order = st.layers.map(l => l.id).join(' ');
      // Stop labels are placed afresh after a rebuild.
      for (const [id, s] of Object.entries(st.sources)) if (id !== 'stop-labels') out[`source:${id}`] = JSON.stringify(s);
      const images = style.imageManager.images;
      out.images = Object.keys(images)
        .sort()
        .map(k => k + (images[k].sdf ? ':sdf' : ''))
        .join(' ');
      out.padding = JSON.stringify(m.getPadding());
      out.handlers = ['dragPan', 'scrollZoom', 'touchZoomRotate', 'doubleClickZoom', 'dragRotate', 'keyboard', 'touchPitch']
        .map(h => `${h}:${m[h].isEnabled()}`)
        .join(' ');
      out.markers = document.querySelectorAll('.maplibregl-marker').length;
      out.stopDots = m.queryRenderedFeatures({ layers: ['stop-dot'] }).length;
      // the adapter's and the stop layer's shadow copies must say what the map holds, or the next change is skipped (MapAdapter's own;
      // on a renderer host the next change after the rebuild is the check)
      const g = m.getGlobalState();
      if (a.last && a.stops)
        out.shadows = JSON.stringify({
          stylized: a.last.stylized === g.stylized,
          markers: a.stops.markersV === g.markers,
          applied: [...a.stops.applied.entries()].every(([lid, s]) => (m.getFeatureState({ source: 'stops', id: lid }).ctx ?? 0) === s.ctx),
        });
      return out;
    });

  /** Differences between two dumps; a layer property set before must have the same value after (one set only after may be a default). */
  const diff = (before, after) => {
    const out = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const b = before[k],
        x = after[k];
      if (k.startsWith('layer:') && b && x) {
        for (const part of ['paint', 'layout'])
          for (const p of Object.keys(b[part]))
            if (JSON.stringify(b[part][p]) !== JSON.stringify(x[part][p]))
              out.push(`${k} ${part}.${p}: ${JSON.stringify(b[part][p])} -> ${JSON.stringify(x[part][p])}`);
        if (JSON.stringify([b.filter, b.z]) !== JSON.stringify([x.filter, x.z])) out.push(`${k} filter/zoom range changed`);
      } else if (JSON.stringify(b) !== JSON.stringify(x))
        out.push(`${k}: ${String(JSON.stringify(b)).slice(0, 200)} -> ${String(JSON.stringify(x)).slice(0, 200)}`);
    }
    return out;
  };

  /** Lose the map's style and get it back: `gl` loses the WebGL context; `workers` has MapLibre's foreground check find its workers dead. */
  const rebuild = async (mode, whileGone) => {
    await page.evaluate(mode => {
      const m = window.__tpbus.adapter.map;
      const rebuild = (window.__rebuild = { lost: false, ready: false });
      m.once('webglcontextlost', () => (rebuild.lost = true));
      m.once('webglcontextrestored', () => {
        const ready = () => (rebuild.ready = true);
        if (m.style?._loaded) ready();
        else m.once('style.load', ready);
      });
      if (mode === 'gl') {
        window.__lose = m.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context');
        window.__lose.loseContext();
      }
    }, mode);
    if (mode === 'gl') {
      await page.waitForFunction(() => window.__rebuild?.lost, null, { polling: 100, timeout: 20000 });
      await whileGone?.();
      await page.waitForTimeout(3000); // frames, timers and polls keep running while the context is lost
      await page.evaluate(() => window.__lose.restoreContext());
    } else
      await page.evaluate(async () => {
        // The real check (Dispatcher.watchWorkers): on visibilitychange to visible it pings the workers and restarts them on silence.
        const lib = performance
          .getEntriesByType('resource')
          .map(e => e.name)
          .find(n => /\/deps\/maplibre-gl\.js/.test(n));
        const d = (await import(lib)).getGlobalDispatcher(),
          ping = d.ping;
        d.ping = async () => false;
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(r => setTimeout(r, 50));
        d.ping = ping;
      });
    // Wait for MapLibre's real events without holding an unresolved promise across DevTools.
    await page.waitForFunction(() => window.__rebuild?.lost && window.__rebuild?.ready, null, { polling: 100, timeout: 45000 });
    await settle();
  };

  const check = async (name, mode, before, whileGone) => {
    const n = errors.length;
    await rebuild(mode, whileGone);
    const after = await dump();
    await page.screenshot({ path: `e2e/out/style-rebuild-${mode}-${name}.png` });
    const d = diff(before, after);
    const errs = [...new Set(errors.slice(n))];
    console.log(`${mode} ${name}: ${d.length} differences, ${errs.length} errors`);
    if (d.length) failures.push(`${mode} ${name}: the map differs after the rebuild:\n    ${d.slice(0, 12).join('\n    ')}`);
    if (errs.length) failures.push(`${mode} ${name}: errors during the loss or the restore:\n    ${errs.slice(0, 6).join('\n    ')}`);
    return after;
  };

  await page.waitForFunction(() => window.__tpbus.index?.visitsByLocation && window.__tpbus.places?.length, null, { timeout: 60000 });
  const placeId = await page.evaluate(() => {
    const t = window.__tpbus,
      c = t.adapter.map.getCenter();
    let best = null,
      bd = Infinity;
    for (const p of t.places) {
      const d = Math.hypot(p.lon - c.lng, p.lat - c.lat);
      if (d < bd && p.locations.length >= 2 && t.index.visitsByLocation[p.locations[0].id]) [bd, best] = [d, p];
    }
    return best.id;
  });
  const openStop = async () => {
    await page.evaluate(id => window.__tpbus.selectPlace(id), placeId);
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.adapter.map.getPitch() > 30, null, { timeout: 15000 });
    await settle();
  };
  const closeStop = async () => {
    await page.evaluate(() => window.__tpbus.closePlace());
    await page.waitForFunction(() => window.__tpbus.adapter.map.getPitch() < 0.5, null, { timeout: 15000 });
    await settle();
  };

  await settle();
  for (const mode of ['gl', 'workers']) {
    await check('plain map', mode, await dump());

    await page.fill('#q', '信義');
    await page.waitForFunction(() => document.querySelector('#results .search-hit'));
    await settle();
    await check('search results', mode, await dump());
    await page.fill('#q', '');
    await page.evaluate(() => document.activeElement?.blur());
    await settle();

    // the plain map after a stop was opened and closed without a rebuild, at this camera
    await openStop();
    await closeStop();
    const closedRef = await dump();
    await openStop();
    const stop = await dump();
    await check('stop open', mode, stop);
    // the next change must reach the map: closing the stop leaves the plain map as a close does without a rebuild
    const closed = async name => {
      await closeStop();
      const d = diff(closedRef, await dump());
      console.log(`${mode} ${name}, then closed: ${d.length} differences`);
      if (d.length) failures.push(`${mode} ${name}, then closed: the map is not the plain map:\n    ${d.slice(0, 12).join('\n    ')}`);
    };
    await closed('stop open');
    if (mode === 'gl') {
      // a stop opened while the context is lost comes back as if opened normally
      await check('stop opened while lost', mode, stop, () => page.evaluate(id => window.__tpbus.selectPlace(id), placeId));
      await closed('stop opened while lost');
    }

    await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411'));
    await page.waitForFunction(() => window.__tpbus.route && window.__tpbus.adapter.hasDrawableRoute());
    await settle();
    await check('route view', mode, await dump());
    await page.evaluate(() => window.__tpbus.closeRouteToMap());
    await settle();
  }
  assert.deepEqual(failures, []);
  console.log('ok: the map holds its state through both style rebuilds');
} catch (e) {
  console.error(e instanceof assert.AssertionError ? failures.join('\n') : e);
  process.exitCode = 1;
} finally {
  await browser.close();
}

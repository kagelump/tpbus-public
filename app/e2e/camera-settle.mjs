// The app's own camera animation (scene frames: one jumpTo per animation frame) fires `moveend` on every frame and `idle` between frames.
// The signal and stop layers must act once when it settles: the signals refresh once (their own 1 s clock, which runs while heads are in
// view, is counted apart) and write nothing while the map is below their layers' minzoom (the signal gate's zoom 15.5, TOKENS.signal.minZoom), the stop labels are placed once, and `idle` from a feature-state
// repaint (a signal head's pulse) or from the labels' own write does not place them again. Labels and lights must still be there after
// the settle. Uses ?fixture bus data and the bundled signal data; base map tiles are not needed.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/camera-settle.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.adapter?.stops && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(() => window.__tpbus.syncSignals(true));
  await page.waitForFunction(() => !!(window.__tpbus.adapter.signals.bundle && window.__tpbus.adapter.signals.dir), null, {
    timeout: 60000,
  });
  // Count what the layers do. A whole-viewport stop-dot query is place()'s own (dotsAt queries a box).
  await page.evaluate(() => {
    const t = window.__tpbus,
      m = t.adapter.map,
      s = t.adapter.signals,
      st = t.adapter.stops,
      c = (window.__n = { refresh: 0, clock: 0, liveBelowMin: 0, live: 0, place: 0, dotQuery: 0 });
    const live = m.getSource('sig-live'),
      setData = live.setData.bind(live);
    live.setData = d => {
      c.live++;
      if (m.getZoom() < 15.5) c.liveBelowMin++;
      return setData(d);
    };
    // A refresh from the layer's own clock (the timer each refresh arms: every second while heads are in view, on the second for a
    // countdown) is counted as `clock`; every other refresh, as `refresh`.
    const refresh = s.refresh.bind(s),
      timeout = window.setTimeout;
    let inRefresh = 0,
      fromClock = 0;
    window.setTimeout = (h, ms, ...a) =>
      inRefresh && typeof h === 'function'
        ? timeout(
            (...x) => {
              fromClock++;
              try {
                return h(...x);
              } finally {
                fromClock--;
              }
            },
            ms,
            ...a,
          )
        : timeout(h, ms, ...a);
    s.refresh = () => {
      if (fromClock) c.clock++;
      else c.refresh++;
      inRefresh++;
      try {
        return refresh();
      } finally {
        inRefresh--;
      }
    };
    const place = st.place.bind(st);
    st.place = () => (c.place++, place());
    const q = m.queryRenderedFeatures.bind(m);
    m.queryRenderedFeatures = (a, b) => {
      if (!Array.isArray(a) && (b ?? a)?.layers?.includes('stop-dot')) c.dotQuery++;
      return q(a, b);
    };
    window.__take = () => {
      const o = { ...c };
      for (const k in c) c[k] = 0;
      return o;
    };
  });
  const settled = () =>
    page.waitForFunction(() => !window.__tpbus.ctl.isSettling() && !window.__tpbus.adapter.appCamera?.moving, null, { timeout: 30000 });

  // A TSDM controller and the stop nearest it.
  const where = await page.evaluate(() => {
    const t = window.__tpbus,
      c = t.adapter.signals.dirCs[0],
      at = [+c.lo, +c.la],
      p = [...t.places].sort((a, b) => Math.hypot(a.lon - at[0], a.lat - at[1]) - Math.hypot(b.lon - at[0], b.lat - at[1]))[0];
    t.adapter.map.jumpTo({ center: at, zoom: 13, pitch: 0, bearing: 0 });
    return { at, pid: p.id };
  });
  await page.waitForTimeout(2000);
  await page.evaluate(pid => window.__tpbus.selectPlace(pid), where.pid);
  await settled();
  await page.waitForTimeout(1500);

  // 1. A sheet drag from the stop view out to the map and the settle after it: every frame is a scene frame, crossing z16 and z15.5.
  await page.evaluate(() => window.__take());
  const frames = await page.evaluate(
    () =>
      new Promise(res => {
        const ctl = window.__tpbus.ctl,
          N = 30,
          t0 = performance.now();
        let k = 0;
        ctl.setDragging(true);
        const f = () => {
          ctl.setP((0.9 * ++k) / N);
          if (k < N) requestAnimationFrame(f);
          else {
            ctl.setDragging(false);
            ctl.settle(1);
            res({ n: N, ms: performance.now() - t0 });
          }
        };
        requestAnimationFrame(f);
      }),
  );
  await settled();
  await page.waitForTimeout(1500);
  const drag = await page.evaluate(() => ({ ...window.__take(), z: window.__tpbus.adapter.map.getZoom() }));
  console.log(`sheet drag (${frames.n} frames, ${Math.round(frames.ms)} ms) + settle:`, JSON.stringify(drag));
  assert.ok(drag.z < 15.5, `the drag should end on the map below z15.5 (z${drag.z.toFixed(1)})`);
  assert.equal(drag.liveBelowMin, 0, 'nothing is written to sig-live below its minzoom');
  // once at the settle, and at most once more (the zoom crossing z15.5); the clock's ticks while the drag is slow are not the animation's
  assert.ok(drag.refresh <= 2, `signals refresh once when the animation settles, not per frame (${drag.refresh})`);
  // once at the settle (and on the markers' switch back on); a long animation still places at most once a second (StopLayer.schedule),
  // and a drag of 30 frames takes seconds on this software renderer
  const allowed = 2 + Math.ceil(frames.ms / 1000);
  assert.ok(drag.place <= allowed, `labels are placed once per settle, not per frame (${drag.place} > ${allowed})`);
  const labels = await page.evaluate(() => window.__tpbus.adapter.map.querySourceFeatures('stop-labels').length);
  assert.ok(labels > 0, 'stop labels are drawn after the settle');

  // 2. At rest: feature-state repaints (what a pulsing head does twice a second) end in `idle`, which must not place the labels again.
  await page.evaluate(at => window.__tpbus.adapter.map.jumpTo({ center: at, zoom: 17.5 }), where.at);
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.__take());
  await page.evaluate(
    () =>
      new Promise(res => {
        const m = window.__tpbus.adapter.map;
        let k = 0;
        const iv = setInterval(() => {
          m.setFeatureState({ source: 'sig-live', id: 0 }, { pulse: k % 2 === 0 });
          if (++k === 10) {
            clearInterval(iv);
            m.removeFeatureState({ source: 'sig-live', id: 0 }, 'pulse');
            res();
          }
        }, 400);
      }),
  );
  await page.waitForTimeout(1000);
  const rest = await page.evaluate(() => window.__take());
  console.log('at rest, 10 feature-state repaints:', JSON.stringify(rest));
  assert.ok(rest.place <= 1, `repaints do not place the labels again (${rest.place})`);

  // 3. A zoom with MapLibre's own ease from z13 to z17 (one moveend at the end): the lights are drawn after it.
  await page.evaluate(at => window.__tpbus.adapter.map.jumpTo({ center: at, zoom: 13 }), where.at);
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.__take());
  await page.evaluate(() => new Promise(res => window.__tpbus.adapter.map.easeTo({ zoom: 17, duration: 1200 }).once('moveend', res)));
  await page.waitForFunction(() => window.__tpbus.adapter.map.queryRenderedFeatures({ layers: ['sig-live'] }).length > 0, null, {
    timeout: 5000,
  });
  const zoom = await page.evaluate(() => window.__take());
  console.log('ease z13 -> z17:', JSON.stringify(zoom));
  assert.equal(zoom.liveBelowMin, 0, 'nothing is written to sig-live below its minzoom');
  assert.ok(zoom.live >= 1, 'the lights are written once the zoom passes 15.5');
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
}

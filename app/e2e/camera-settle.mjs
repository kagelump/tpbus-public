// The signal and stop layers must act once when a camera animation settles, not per frame: since step 3.7 the app's transitions are
// one camera command each (the renderer host's `animateCamera`; MapAdapter's per-frame scene jumps, which fired `moveend` on every frame,
// are gone), and MapLibre's own animations fire `moveend` once, but `idle` still comes between frames and after any repaint. So: the signals refresh once (their own 1 s clock, which runs while heads are in
// view, is counted apart) and write nothing while the map is below their layers' minzoom (the signal gate's zoom 15.5,
// TOKENS.signal.minZoom), the stop labels are placed once, and `idle` from a feature-state repaint (a signal head's pulse) or from the
// labels' own write does not place them again. Labels and lights must still be there after the settle. Uses ?fixture bus data and the
// bundled signal data; base map tiles are not needed. GL-specific: the GL backend's signal and stop layers and its MapLibre map, through
// the diagnostics' `gl()` and `view.gl`.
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
  // The heads need their junction in its modelled state, which the wall clock decides: pinned (it keeps running) to the mid-plan weekday
  // tsdm-signal-heads uses, Wed 2026-12-02 10:30 Taipei.
  await page.clock.install({ time: new Date('2026-12-02T02:30:00Z') });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.diagnostics?.gl()?.stops && !document.getElementById('loading'), null, {
    timeout: 90000,
  });
  await page.evaluate(() => window.__tpbus.syncSignals(true));
  await page.waitForFunction(() => window.__tpbus.view.signalsLoaded(), null, {
    timeout: 60000,
  });
  // Count what the layers do. A whole-viewport stop-dot query is place()'s own (dotsAt queries a box).
  await page.evaluate(() => {
    const t = window.__tpbus,
      m = t.view.gl,
      s = t.diagnostics.gl().signals,
      st = t.diagnostics.gl().stops,
      c = (window.__n = { refresh: 0, clock: 0, liveBelowMin: 0, live: 0, place: 0, dotQuery: 0 });
    let since = performance.now();
    const live = m.getSource('sig-live'),
      setData = live.setData.bind(live);
    live.setData = d => {
      c.live++;
      if (m.getZoom() < 15.5) c.liveBelowMin++;
      return setData(d);
    };
    // Section 1 counts the refreshes (window.__unwrapRefresh undoes this). A refresh that the layer's own clock runs (the timer each
    // refresh arms and keeps in `s.timer`: every second while heads are in view, on the second for a countdown) is counted as `clock`,
    // every other refresh as `refresh`. To tell them apart, a timer armed during a refresh notes its handle while its callback runs.
    const ownRefresh = Object.hasOwn(s, 'refresh'),
      refresh = s.refresh,
      timeout = window.setTimeout;
    let inRefresh = 0,
      firing = null;
    window.setTimeout = function (h, ms, ...a) {
      if (!inRefresh || typeof h !== 'function') return timeout.call(this, h, ms, ...a);
      const id = timeout.call(
        this,
        (...x) => {
          firing = id;
          try {
            return h(...x);
          } finally {
            firing = null;
          }
        },
        ms,
        ...a,
      );
      return id;
    };
    s.refresh = function () {
      if (firing !== null && firing === s.timer) c.clock++;
      else c.refresh++;
      inRefresh++;
      try {
        return refresh.call(s);
      } finally {
        inRefresh--;
      }
    };
    window.__unwrapRefresh = () => {
      window.setTimeout = timeout;
      if (ownRefresh) s.refresh = refresh;
      else delete s.refresh;
    };
    const place = st.place.bind(st);
    st.place = () => (c.place++, place());
    const q = m.queryRenderedFeatures.bind(m);
    m.queryRenderedFeatures = (a, b) => {
      if (!Array.isArray(a) && (b ?? a)?.layers?.includes('stop-dot')) c.dotQuery++;
      return q(a, b);
    };
    window.__take = () => {
      const now = performance.now(),
        o = { ...c, ms: Math.round(now - since) };
      for (const k in c) c[k] = 0;
      since = now;
      return o;
    };
  });
  const settled = () =>
    page.waitForFunction(
      () => !window.__tpbus.ctl.isSettling() && !window.__tpbus.diagnostics.cameraAnimating() && !window.__tpbus.view.moving(),
      null,
      { timeout: 30000 },
    );

  // A TSDM controller with modelled heads (信義路五段 / 松智路, as tsdm-signal-heads) and the stop nearest it.
  const where = await page.evaluate(() => {
    const t = window.__tpbus,
      cs = t.diagnostics.gl().signals.dirCs,
      c = cs.find(x => x.id === 'SHJRJ10') ?? cs[0],
      at = [+c.lo, +c.la],
      p = [...t.places].sort((a, b) => Math.hypot(a.lon - at[0], a.lat - at[1]) - Math.hypot(b.lon - at[0], b.lat - at[1]))[0];
    t.view.jumpTo({ center: at, zoom: 13, pitch: 0, bearing: 0 });
    return { at, pid: p.id };
  });
  await page.waitForTimeout(2000);
  await page.evaluate(pid => window.__tpbus.selectPlace(pid), where.pid);
  await settled();
  await page.waitForTimeout(1500);

  // 1. A sheet drag from the stop view out to the map and the settle after it, crossing z16 and z15.5.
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
  const drag = await page.evaluate(() => ({ ...window.__take(), z: window.__tpbus.view.camera().zoom }));
  await page.evaluate(() => window.__unwrapRefresh());
  console.log(`sheet drag (${frames.n} frames, ${Math.round(frames.ms)} ms) + settle:`, JSON.stringify(drag));
  assert.ok(drag.z < 15.5, `the drag should end on the map below z15.5 (z${drag.z.toFixed(1)})`);
  assert.equal(drag.liveBelowMin, 0, 'nothing is written to sig-live below its minzoom');
  // once at the settle, and at most once more from a path that isn't the animation (a bus poll's clock change, a moveend landing after
  // the settle); the clock's ticks while the drag is slow are not the animation's, but they keep to the clock: at most one a second over
  // the window counted (the drag, the settle and the wait after it)
  assert.ok(drag.refresh <= 2, `signals refresh once when the animation settles, not per frame (${drag.refresh})`);
  const ticks = Math.ceil(drag.ms / 1000) + 1;
  assert.ok(drag.clock <= ticks, `the signal clock ticks at most once a second (${drag.clock} in ${drag.ms} ms)`);
  // once at the settle (and on the markers' switch back on); a long animation still places at most once a second (StopLayer.schedule),
  // and a drag of 30 frames takes seconds on this software renderer
  const allowed = 2 + Math.ceil(frames.ms / 1000);
  assert.ok(drag.place <= allowed, `labels are placed once per settle, not per frame (${drag.place} > ${allowed})`);
  const labels = await page.evaluate(() => window.__tpbus.view.gl.querySourceFeatures('stop-labels').length);
  assert.ok(labels > 0, 'stop labels are drawn after the settle');

  // 2. At rest: feature-state repaints (what a pulsing head does twice a second) end in `idle`, which must not place the labels again.
  await page.evaluate(at => window.__tpbus.view.jumpTo({ center: at, zoom: 17.5 }), where.at);
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.__take());
  await page.evaluate(
    () =>
      new Promise(res => {
        const m = window.__tpbus.view.gl;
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

  // 3. A zoom with the host's ease (one animated camera command, which MapLibre eases) from z13 to z17: the lights are drawn after it,
  // once the host's signal coordinator picks the heads where the camera came to rest. The stop is closed first, and the device clock
  // trusted again: the fixture feed's stamps are the real clock's, which the pinned clock above makes unknowable (every head unknown).
  await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
  await settled();
  await page.evaluate(() => window.__tpbus.diagnostics.gl().signals.observeSourceClock(Date.now(), Date.now()));
  await page.evaluate(at => window.__tpbus.view.jumpTo({ center: at, zoom: 13 }), where.at);
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.__take());
  await page.evaluate(() => window.__tpbus.view.easeTo({ zoom: 17 }, 1200));
  await settled();
  await page.waitForFunction(() => window.__tpbus.view.gl.queryRenderedFeatures({ layers: ['sig-live'] }).length > 0, null, {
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

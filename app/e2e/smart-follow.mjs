// Deterministic ride replay on a real MapLibre canvas. The first fixes acquire the bus through the normal follow button.
// Renderer-neutral: the camera, the framing and the buses are read through window.__tpbus.view (ui/view-hook.ts), not AppMap.
// The frame counts in `measure` are drawing mechanics: map renders and bus-canvas draws on GL JS (`view.gl`), and renders forced by
// AppMap's own `renderNow`, which retires with AppMap (step 3.6).
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5299/');
url.searchParams.set('fixture', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
  });
  await context.route(/\/GetBusData\.gz(\?|$)/, r =>
    r.fulfill({
      headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' },
      body: gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: '' }, BusInfo: [] })),
    }),
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const wait = (fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });

  await page.goto(url.href);
  await wait(() => window.__tpbus?.view?.loaded() && window.__tpbus.index && !document.getElementById('loading'), null, 60000);
  await page.evaluate(() => {
    const t = window.__tpbus,
      routeId = 'tpe:R810',
      direction = 0,
      pattern = 'tpe:R810:0';
    const stops = t.index.sequences[pattern];
    t.openRouteDetail(routeId, direction, { contextLocationId: stops[8].locationId });
  });
  await wait(() => window.__tpbus.predictor?.shapeFor('tpe:R810:0')?.quality === 'road', null, 60000);
  const start = await page.evaluate(() => {
    const t = window.__tpbus,
      pr = t.predictor,
      shape = pr.shapeFor('tpe:R810:0'),
      s = shape.stopS[6] + 30,
      now = Date.now();
    const fix = (s, time) => {
      const p = shape.pointAt(s);
      return {
        vehicle: 'tpe:E2E-SMART',
        source: 'tpe',
        routeId: 'tpe:R810',
        pathId: null,
        dir: 0,
        lat: shape.frame.lat(p.y),
        lon: shape.frame.lon(p.x),
        speedMps: 8,
        azDeg: p.heading,
        t: time,
        status: 'normal',
      };
    };
    pr.ingest({
      source: 'tpe',
      publishedAt: now,
      receivedAt: now,
      dropped: {},
      fixes: [fix(s - 32, now - 4000), fix(s - 16, now - 2000), fix(s, now)],
    });
    return s;
  });
  await wait(() => !document.getElementById('ride-fab').hidden);
  const state = () =>
    page.evaluate(() => {
      const t = window.__tpbus,
        r = t.ride(),
        v = t.view,
        camera = v.camera();
      const bus = r.lastBus && v.project([r.lastBus.displayLon, r.lastBus.displayLat]);
      return {
        progress: r.lastBus?.displayS,
        center: camera.center,
        zoom: camera.zoom,
        zoomOffset: t.diagnostics.follow().zoomOffset, // the rider's sticky zoom: the camera director's (step 3.5e)
        lookUntil: r.lookUntil,
        paused: r.paused,
        bus: bus && [bus.x, bus.y],
      };
    });
  const startRide = async () => {
    await page.locator('#ride-fab').click();
    await wait(() => window.__tpbus.ride()?.lastBus);
  };
  const settled = () =>
    wait(() => {
      const r = window.__tpbus?.ride();
      return r?.flight.fromTop === null && performance.now() - r.flight.at > r.flight.ms + 250;
    });
  const toggle = id => page.evaluate(id => document.getElementById(id).click(), id);
  await startRide();
  await page.evaluate(start => {
    const t = window.__tpbus,
      bus = t.ride().lastBus,
      shape = t.predictor.shapeFor('tpe:R810:0');
    const replay = (window.__rideReplay = { start, speed: 0, at: performance.now(), missing: false, offRoute: false, template: bus });
    const viewPrototype = Object.getPrototypeOf(t.view.fleetView());
    const predict = viewPrototype.frame;
    viewPrototype.frame = function (...args) {
      if (!t.ride() || replay.off) return predict.apply(this, args);
      if (replay.missing) return [];
      const s = replay.start + (replay.speed * (performance.now() - replay.at)) / 1000,
        p = shape.pointAt(s);
      return [
        {
          ...replay.template,
          fade: 1,
          liveAgeS: 0,
          displayS: replay.offRoute ? null : s,
          displayLon: shape.frame.lon(p.x) + (replay.offRoute ? 0.0003 : 0),
          displayLat: shape.frame.lat(p.y),
          displayHeading: p.heading,
          quality: replay.offRoute ? 'offRoute' : 'interpolated',
        },
      ];
    };
  }, start);
  const replay = (s, speed = 0, extra = {}) =>
    page.evaluate(
      ({ s, speed, extra }) => {
        Object.assign(window.__rideReplay, { start: s, speed, at: performance.now(), missing: false, offRoute: false, ...extra });
        window.__tpbus.view.kickFleet();
      },
      { s, speed, extra },
    );

  const measure = (ms, position, speed) =>
    page.evaluate(
      async ({ ms, position, speed }) => {
        const t = window.__tpbus,
          v = t.view,
          m = v.gl,
          // AppMap only (step 3.6 retires it, and `adapter` with it): renders its ride camera forces through renderNow
          appMap = t.adapter ?? null,
          box = document.getElementById('map').getBoundingClientRect();
        if (appMap && typeof appMap.renderNow !== 'function') throw new Error('AppMap has no renderNow: update the render count');
        const numbers = { mapRenders: 0, appCameraRenders: 0, overlayDraws: 0, sourceEvents: 0, samples: 0, clipped: 0 };
        const canvas = CanvasRenderingContext2D.prototype;
        const clear = canvas.clearRect,
          render = appMap?.renderNow;
        let cameraDraw = false;
        const onRender = () => {
          numbers.mapRenders++;
          if (cameraDraw) numbers.appCameraRenders++;
        };
        if (appMap)
          appMap.renderNow = function (...args) {
            cameraDraw = true;
            try {
              return render.apply(this, args);
            } finally {
              cameraDraw = false;
            }
          };
        canvas.clearRect = function (...args) {
          if (this.canvas.classList.contains('bus-overlay')) numbers.overlayDraws++;
          return clear.apply(this, args);
        };
        const onSource = () => numbers.sourceEvents++;
        m?.on('render', onRender);
        m?.on('sourcedata', onSource);
        const observe = setInterval(() => {
          const r = t.ride(),
            p = v.project([r.lastBus.displayLon, r.lastBus.displayLat]),
            pad = v.padding();
          numbers.samples++;
          if (p.x < 8 || p.x > box.width - 8 || p.y < r.bandTop || p.y > box.height - pad.bottom) numbers.clipped++;
        }, 100);
        Object.assign(window.__rideReplay, { start: position, speed, at: performance.now() });
        v.kickFleet();
        await new Promise(r => setTimeout(r, ms));
        clearInterval(observe);
        m?.off('render', onRender);
        m?.off('sourcedata', onSource);
        canvas.clearRect = clear;
        if (appMap) appMap.renderNow = render;
        const r = t.ride(),
          pad = v.padding();
        const scene = r.smart?.scene,
          route = r.smart?.route;
        const clippedRoute =
          scene && route
            ? Array.from({ length: 12 }, (_, i) => v.project(route.point(scene.from + ((scene.end - scene.from) * i) / 11))).filter(
                p => p.x < pad.left || p.x > box.width - pad.right || p.y < r.bandTop || p.y > box.height - pad.bottom,
              ).length
            : null;
        return { ...numbers, ms, progress: r.lastBus.displayS, clippedRoute, gl: !!m, appMap: !!appMap };
      },
      { ms, position, speed },
    );

  const metrics = {};
  for (const mode of ['smart', 'low']) {
    if (mode === 'low') {
      await page.evaluate(() => window.__tpbus.stopRide(false));
      await toggle('lowpowerbtn');
      await startRide();
    }
    await replay(start);
    await settled();
    await page.waitForTimeout(800);
    metrics[mode] = { moving: await measure(2400, start, 10) };
    await replay(start + 24);
    await page.waitForTimeout(850);
    metrics[mode].stopped = await measure(2400, start + 24, 0);
    const profile = await page.evaluate(() => window.__tpbus.ride().profile);
    assert.equal(profile.lowPower, mode === 'low');
    assert.equal(metrics[mode].moving.clipped, 0, JSON.stringify(metrics[mode]));
    assert.ok(metrics[mode].moving.progress - start > 16, JSON.stringify(metrics[mode]));
    assert.equal(metrics[mode].moving.clippedRoute, 0, JSON.stringify(metrics[mode]));
    if (metrics[mode].moving.appMap) {
      // AppMap: the ride camera forces no extra map renders
      assert.equal(metrics[mode].moving.appCameraRenders, 0, JSON.stringify(metrics[mode]));
      assert.equal(metrics[mode].stopped.appCameraRenders, 0, JSON.stringify(metrics[mode]));
    }
    // GL JS: the moving bus is drawn on the bus canvas
    if (metrics[mode].moving.gl) assert.ok(metrics[mode].moving.overlayDraws > 1, JSON.stringify(metrics[mode]));
  }
  console.log(JSON.stringify(metrics));

  await page.evaluate(() => window.__tpbus.stopRide(false));
  await toggle('lowpowerbtn');
  await replay(start);
  await startRide();
  await settled();

  const { boundary, end, enteredAt, projectedHalfway } = await page.evaluate(() => {
    const t = window.__tpbus,
      r = t.ride(),
      v = t.view,
      pad = v.padding(),
      box = document.getElementById('map').getBoundingClientRect();
    const { route, halfway, scene, lastCut } = r.smart;
    const s = r.lastBus.displayS;
    const visible = at => {
      const p = v.project(route.point(at));
      return p.x >= pad.left && p.x <= box.width - pad.right && p.y >= r.bandTop && p.y <= box.height - pad.bottom;
    };
    let from = s,
      to = s;
    while (from >= 1 && visible(from - 1)) from--;
    while (to <= route.length - 1 && visible(to + 1)) to++;
    return { boundary: halfway, end: scene.end, enteredAt: lastCut, projectedHalfway: (from + to) / 2 };
  });
  assert.ok(boundary < end - 10, 'the visible midpoint comes before the existing stop trigger');
  assert.ok(Math.abs(boundary - projectedHalfway) < 4, JSON.stringify({ boundary, projectedHalfway }));
  await replay(boundary - 2);
  await wait(s => Math.abs(window.__tpbus.ride().lastBus.displayS - s) < 1, boundary - 2);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), enteredAt, 'the camera holds before halfway');
  await replay(boundary + 2);
  await wait(at => window.__tpbus.ride().smart.lastCut > at, enteredAt);
  await settled();
  const cut = await page.evaluate(() => window.__tpbus.ride().smart.lastCut);
  await replay(boundary - 5);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), cut, 'small GPS correction keeps the new scene');

  const middle = await page.evaluate(() => {
    const r = window.__tpbus.ride();
    return (r.smart.scene.from + r.smart.scene.end) / 2;
  });
  await replay(middle);
  await wait(s => Math.abs(window.__tpbus.ride().lastBus.displayS - s) < 1, middle);
  const beforeZoom = await state();
  await page.evaluate(() => {
    const t = window.__tpbus;
    t.ride().touched = true;
    t.view.jumpTo({ zoom: t.view.camera().zoom + 0.28 });
  });
  await page.waitForTimeout(600);
  const zoomed = await state();
  assert.ok(zoomed.zoomOffset > 0.1 && !zoomed.lookUntil && !zoomed.paused, JSON.stringify({ beforeZoom, zoomed }));

  const pan = x =>
    page.evaluate(x => {
      const t = window.__tpbus,
        v = t.view,
        c = v.project(v.camera().center);
      t.ride().touched = true;
      v.jumpTo({ center: v.unproject([c.x + x, c.y]) });
    }, x);
  await pan(30);
  await wait(() => window.__tpbus.ride().lookUntil > performance.now());
  const looking = await state();
  await page.waitForTimeout(450);
  assert.deepEqual((await state()).center, looking.center, 'short pan stays put during look-around');
  await wait(() => !window.__tpbus.ride().lookUntil);
  await settled();
  await pan(330);
  await wait(() => window.__tpbus.diagnostics.follow()?.paused);
  await page.locator('#ride-fab').click();
  await wait(() => window.__tpbus.diagnostics.follow()?.paused === false);
  await settled();

  await page.locator('#ride-search').click();
  assert.ok(await page.evaluate(() => window.__tpbus.view.fleetObscured()));
  // Search while riding uses the bus route keypad on a touch screen: it sits over the panel and the results end above it.
  await wait(() => !document.getElementById('routekeys').hidden);
  await page.locator('#routekeys button[data-k="d"][data-v="3"]').tap();
  await wait(() => !document.getElementById('results').hidden);
  // It slides up like the system keyboard: measure where it comes to rest.
  await wait(() => document.getElementById('routekeys').matches('.is-up.is-settled'));
  const rideKeys = await page.evaluate(() => ({
    q: document.getElementById('q').value,
    active: document.activeElement?.id,
    resultsBottom: document.getElementById('results').getBoundingClientRect().bottom,
    keysTop: document.getElementById('routekeys').getBoundingClientRect().top,
  }));
  assert.equal(rideKeys.q, '3');
  assert.equal(rideKeys.active, 'q');
  assert.ok(rideKeys.resultsBottom <= rideKeys.keysTop + 1, JSON.stringify(rideKeys));
  await page.screenshot({ path: 'e2e/out/smart-follow-ride-search-keypad.png' });
  await replay(boundary + 35, 0, { offRoute: true });
  await page.keyboard.press('Escape');
  await wait(() => !window.__tpbus.view.fleetObscured() && window.__tpbus.ride().offRoute);
  await wait(() => document.getElementById('routekeys').hidden); // closing ride search puts the keypad away (once it has slid off)
  await replay(boundary + 35, 0, { missing: true });
  await wait(() => window.__tpbus.ride().aheadMuted && window.__tpbus.view.fleetShown() === 0);
  await replay(boundary + 52);
  await wait(() => !window.__tpbus.ride().aheadMuted && window.__tpbus.view.fleetShown() > 0);
  // Step 2.4a: leaving the route for a stop suspends the ride; Back to the route resumes it on the same bus, at its zoom, with the detent
  // from before following (which ending it restores). The zoom is the rider's (set here, as a pinch would) and the camera director's
  // changes while suspended (step 3.5e) must not reach it: the memo gives it back.
  await page.evaluate(() => window.__tpbus.setFollowZoomOffset(0.6));
  await wait(() => window.__tpbus.diagnostics.follow().zoomOffset === 0.6);
  const suspended = await page.evaluate(() => ({
    vehicle: window.__tpbus.ride().vehicle,
    zoomOffset: window.__tpbus.diagnostics.follow().zoomOffset,
    detent: window.__tpbus.ride().detent,
  }));
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places[0].id));
  await wait(() => window.__tpbus.diagnostics.mounted() === 'stop' && !window.__tpbus.diagnostics.follow());
  assert.deepEqual(await page.evaluate(() => window.__tpbus.diagnostics.followSuspended()), {
    state: 'held',
    routeId: 'tpe:R810',
    direction: 0,
  });
  await page.evaluate(() => window.__tpbus.setFollowZoomOffset(-1.2)); // not the memo's: the resume must restore 0.6
  await page.evaluate(() => window.__tpbus.diagnostics.actions.back());
  await wait(() => window.__tpbus.diagnostics.mounted() === 'route' && window.__tpbus.diagnostics.follow());
  const resumed = await page.evaluate(() => ({
    vehicle: window.__tpbus.ride().vehicle,
    zoomOffset: window.__tpbus.diagnostics.follow().zoomOffset,
    detent: window.__tpbus.ride().detent,
  }));
  assert.equal(suspended.zoomOffset, 0.6);
  assert.deepEqual(resumed, suspended);
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.followSuspended()), null);
  await settled();
  // Simulate the browser freezing and revealing the tab with a newer predicted position.
  const visibility = hidden =>
    page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await visibility(true);
  await replay(boundary + 72);
  await page.waitForTimeout(650);
  assert.ok(Math.abs((await state()).progress - (boundary + 52)) < 1);
  await visibility(false);
  await wait(s => Math.abs(window.__tpbus.ride().lastBus.displayS - s) < 1, boundary + 72);
  const terminal = await page.evaluate(() => window.__tpbus.ride().smart.route.length);
  await replay(terminal);
  await wait(end => window.__tpbus.ride().smart.scene.end === end, terminal);
  await settled();
  const arrivalCut = await page.evaluate(() => window.__tpbus.ride().smart.lastCut);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), arrivalCut, 'terminal dwell keeps its scene');
  // Closing the stop to the map drops a suspended ride: its route is no longer one Back away.
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places[0].id));
  await wait(() => window.__tpbus.diagnostics.followSuspended()?.state === 'held');
  await page.evaluate(() => window.__tpbus.closePlace()); // the stop sheet's own Close, not closeEverythingToMap
  await wait(() => window.__tpbus.diagnostics.mounted() === 'map' && window.__tpbus.diagnostics.followSuspended() === null);
  // Step 2.5's follow-resume pins (before the route mount moves): a suspended ride resumes only on Back to its own route and direction,
  // and only while its bus is still the next one to the selected stop. A second bus, ingested through the predictor and drawn by the live
  // fleet (the replay above stands down), is followed from a fresh route entry each time.
  await page.evaluate(() => (window.__rideReplay.off = true));
  // Each batch reports the last 4 s. The predictor drops a report older than the bus's newest as late, and a jump faster than it allows
  // unless the next report confirms it, so a batch sent within a few seconds of the last one could keep the bus where it was (moving it
  // three stops on had no report left to confirm it). Each batch starts 2 s after the previous one ends, so every report is new and
  // the move is confirmed.
  const ingest = async s0 => {
    const report = await page.evaluate(async s0 => {
      const t = window.__tpbus,
        shape = t.predictor.shapeFor('tpe:R810:0');
      const after = (window.__resumeNewest ?? -Infinity) + 6000;
      if (Date.now() < after) await new Promise(r => setTimeout(r, after - Date.now()));
      const now = Date.now();
      window.__resumeNewest = now;
      const fix = (s, time) => {
        const p = shape.pointAt(s);
        return {
          vehicle: 'tpe:E2E-RESUME',
          source: 'tpe',
          routeId: 'tpe:R810',
          pathId: null,
          dir: 0,
          lat: shape.frame.lat(p.y),
          lon: shape.frame.lon(p.x),
          speedMps: 8,
          azDeg: p.heading,
          t: time,
          status: 'normal',
        };
      };
      return t.predictor.ingest({
        source: 'tpe',
        publishedAt: now,
        receivedAt: now,
        dropped: {},
        fixes: [fix(s0 - 32, now - 4000), fix(s0 - 16, now - 2000), fix(s0, now)],
      });
    }, s0);
    assert.ok(report.accepted >= 2 && !report.rejected.late, `the predictor took the batch: ${JSON.stringify(report)}`);
  };
  const stopS = i => page.evaluate(i => window.__tpbus.predictor.shapeFor('tpe:R810:0').stopS[i], i);
  /** `wait`, and on a timeout say which bus the ride and the follow button are on, and where the app is. */
  const waitSaying = async (fn, arg) => {
    try {
      return await wait(fn, arg);
    } catch (err) {
      // the state is extra: if reading it fails too, the timeout is still the error reported
      const state = await page
        .evaluate(() => {
          const t = window.__tpbus,
            d = t.diagnostics;
          return {
            ride: t.ride()?.vehicle ?? null,
            button: t.rideFabVehicle() ?? null,
            buttonHidden: document.getElementById('ride-fab').hidden,
            mounted: d.mounted(),
            route: d.route(),
            suspended: d.followSuspended(),
          };
        })
        .catch(e => ({ stateUnreadable: String(e) }));
      err.message += ` ${JSON.stringify(state)}`;
      throw err;
    }
  };
  const followAgain = async () => {
    await page.evaluate(() => {
      const t = window.__tpbus;
      t.openRouteDetail('tpe:R810', 0, { contextLocationId: t.index.sequences['tpe:R810:0'][8].locationId });
    });
    await wait(() => window.__tpbus.diagnostics.mounted() === 'route' && window.__tpbus.diagnostics.route()?.direction === 0);
    await ingest((await stopS(7)) + 30); // nearer the stop than the first bus, which the predictor still holds near stop 6
    // The button follows the bus it is offered for when tapped: wait until that is this one, not only for the button.
    await waitSaying(() => !document.getElementById('ride-fab').hidden && window.__tpbus.rideFabVehicle() === 'tpe:E2E-RESUME');
    await page.locator('#ride-fab').click();
    await waitSaying(() => window.__tpbus.ride()?.vehicle === 'tpe:E2E-RESUME');
    await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places[0].id));
    await wait(() => window.__tpbus.diagnostics.mounted() === 'stop' && window.__tpbus.diagnostics.followSuspended()?.state === 'held');
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.follow()), null, 'leaving the route suspends the ride');
  };
  // Opening another route from the stop drops the suspended ride: it is no longer one Back away.
  await followAgain();
  const otherRoute = await page.evaluate(() => Object.keys(window.__tpbus.index.routes).find(id => id !== 'tpe:R810'));
  await page.evaluate(id => window.__tpbus.diagnostics.actions.openRoute(id), otherRoute);
  await wait(id => window.__tpbus.diagnostics.route()?.routeId === id, otherRoute);
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.followSuspended()), null, 'another route drops the suspended ride');
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.follow()), null);
  // Back to the ride's route once its bus has passed the selected stop: it is not the next bus any more, so the route stays a route.
  await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
  await wait(() => window.__tpbus.diagnostics.mounted() === 'map');
  await followAgain();
  await ingest((await stopS(10)) + 30);
  await page.evaluate(() => window.__tpbus.diagnostics.actions.back());
  await wait(() => window.__tpbus.diagnostics.mounted() === 'route' && window.__tpbus.diagnostics.route()?.routeId === 'tpe:R810');
  await wait(() => window.__tpbus.diagnostics.followSuspended() === null, null, 8000);
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.follow()), null, 'a bus past the stop does not resume the ride');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

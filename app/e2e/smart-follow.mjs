// Deterministic ride replay on a real MapLibre canvas. The first fixes acquire the bus through the normal follow button.
// Renderer-neutral: the camera, the framing and the buses are read through window.__tpbus.view (ui/view-hook.ts).
// Smart Follow fits one leg at a time through the renderer (step 3.6d: `ride().smart.leg`, a new cut at the leg's end, halfway along a
// leg no stop ends, or when the bus leaves the band); the bus-canvas draw count in `measure` is a GL JS drawing check (`view.gl`).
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
  /** The flight is over, and the last leg's fit (650 ms, 900 for the first) has ended with the map at rest. */
  const settled = () =>
    wait(() => {
      const t = window.__tpbus,
        r = t?.ride(),
        now = performance.now();
      return !!r && now - r.flight.at > r.flight.ms + 250 && now - r.smart.lastCut > 1150 && !t.view.moving();
    });
  const toggle = id => page.evaluate(id => document.getElementById(id).click(), id);
  await startRide();
  // kagelump/tpbus#637 item 13: the replay below stands in for the ridden bus, whichever it is, so the flow must ride its own: the fixture's
  // bus feed is stubbed empty (above), and the follow button picks the one bus the predictor has, the flow's. Said here, so a fixture or
  // predictor change that presents another bus fails at its cause rather than in a camera check further on.
  assert.equal(await page.evaluate(() => window.__tpbus.ride().vehicle), 'tpe:E2E-SMART', "the ride follows the flow's own bus");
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
    // The tracks the map draws are sampled ahead from `along` (presentation/fleet-channel.ts sampleBus, at source time from the bus's
    // `t`): the replayed bus runs on there too, or the canvas would draw the predictor's own bus.
    const along = viewPrototype.along;
    viewPrototype.along = function (vehicle, t, ...rest) {
      if (!t || vehicle !== replay.template.vehicle || !window.__tpbus.ride() || replay.off) return along.call(this, vehicle, t, ...rest);
      if (replay.missing || replay.offRoute) return null;
      const s = replay.start + (replay.speed * (performance.now() - replay.at + (t - replay.template.t))) / 1000;
      return { s, v: replay.speed, pattern: replay.template.pattern };
    };
  }, start);
  const replay = async (s, speed = 0, extra = {}) => {
    await page.evaluate(
      ({ s, speed, extra }) => {
        Object.assign(window.__rideReplay, { start: s, speed, at: performance.now(), missing: false, offRoute: false, ...extra });
        window.__tpbus.view.kickFleet();
      },
      { s, speed, extra },
    );
    if (extra.missing || extra.offRoute) return;
    // GL: the bus canvas glides a bus onto a correction and never runs it backwards (core/fleet-motion.ts, as the native maps): a replay
    // that rewinds the bus re-places it once the new track is drawn, as a predictor's re-placed bus would be. In the page and not awaited,
    // so the flow's own timing (a fit's ease it waits to see) is as without it.
    await page.evaluate(s => {
      const layer = window.__tpbus.diagnostics.gl?.()?.buses,
        vehicle = window.__rideReplay.template.vehicle,
        until = performance.now() + 3000;
      if (!layer) return;
      const look = () => {
        const k = layer.lastBuses?.find(b => b.id === vehicle)?.track.knots?.[0];
        if ((k && Math.abs(k.distanceMetres - s) < 3) || performance.now() > until) layer.reanchor();
        else setTimeout(look, 50);
      };
      look();
    }, s);
  };

  const measure = (ms, position, speed) =>
    page.evaluate(
      async ({ ms, position, speed }) => {
        const t = window.__tpbus,
          v = t.view,
          m = v.gl,
          box = document.getElementById('map').getBoundingClientRect();
        const numbers = { mapRenders: 0, overlayDraws: 0, sourceEvents: 0, samples: 0, clipped: 0 };
        const canvas = CanvasRenderingContext2D.prototype;
        const clear = canvas.clearRect;
        const onRender = () => numbers.mapRenders++;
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
        const r = t.ride(),
          pad = v.padding();
        // the leg the camera framed: from where the bus was when it was cut through its end (the bus has driven on since)
        const leg = r.smart?.leg,
          route = r.smart?.route;
        const clippedRoute =
          leg && route
            ? Array.from({ length: 12 }, (_, i) => v.project(route.point(leg.at + ((leg.end - leg.at) * i) / 11))).filter(
                p => p.x < pad.left || p.x > box.width - pad.right || p.y < r.bandTop || p.y > box.height - pad.bottom,
              ).length
            : null;
        return { ...numbers, ms, progress: r.lastBus.displayS, clippedRoute, gl: !!m };
      },
      { ms, position, speed },
    );

  // kagelump/tpbus#637 item 15: a pinch or wheel that cuts a fit short keeps exactly the zoom it made, measured from where the fit
  // stopped: the gesture's start camera is the camera before its first frame (MapLibre moves the map, then fires the gesture's first
  // event), so the rider's sticky zoom does not drift by that first step. GL JS only (`view.gl`): the gesture's own end, and the zoom
  // where the pinch stopped the fit.
  if (await page.evaluate(() => !!window.__tpbus.view.gl)) {
    await replay(start);
    await settled();
    const { cutBefore, legEnd } = await page.evaluate(() => ({
      cutBefore: window.__tpbus.ride().smart.lastCut,
      legEnd: window.__tpbus.ride().smart.leg.end,
    }));
    await replay(legEnd + 5); // just past the leg's end: a new leg is fitted with an ease, the bus still in the band
    await wait(cut => {
      const r = window.__tpbus.ride();
      return r.smart.lastCut !== cut && r.fitting && window.__tpbus.view.moving();
    }, cutBefore);
    const box = await page.locator('#map').boundingBox();
    const offsetBefore = await page.evaluate(() => {
      const t = window.__tpbus,
        m = t.view.gl;
      window.__pinchAt = null;
      window.__gestureEnd = null;
      // The camera at the pinch's first move, before MapLibre reads it (and stops the fit)
      addEventListener('touchmove', () => (window.__pinchAt ??= m.getZoom()), { capture: true });
      // The gesture's own end (its moveend carries the input event)
      const end = e => {
        if (!e.originalEvent) return;
        window.__gestureEnd = m.getZoom();
        m.off('moveend', end);
      };
      m.on('moveend', end);
      return t.diagnostics.follow().zoomOffset;
    });
    // A two-finger pinch in, about the map's centre
    const cdp = await context.newCDPSession(page);
    const cx = box.x + box.width / 2,
      cy = box.y + box.height / 3;
    const fingers = gap => [
      { x: cx - gap, y: cy, id: 1 },
      { x: cx + gap, y: cy, id: 2 },
    ];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(80) });
    for (let gap = 76; gap >= 56; gap -= 4) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(gap) });
      await page.waitForTimeout(30);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // the follow view keeps the pinch's zoom once it has judged the gesture
    await wait(before => window.__gestureEnd !== null && window.__tpbus.diagnostics.follow().zoomOffset !== before, offsetBefore);
    const sticky = await page.evaluate(
      offsetBefore => ({
        offset: window.__tpbus.diagnostics.follow().zoomOffset - offsetBefore,
        gesture: window.__gestureEnd - window.__pinchAt,
      }),
      offsetBefore,
    );
    console.log(`sticky zoom after a pinch mid-fit: ${JSON.stringify(sticky)}`);
    assert.ok(sticky.gesture < -0.05, `the pinch should zoom out (${JSON.stringify(sticky)})`);
    assert.ok(
      Math.abs(sticky.offset - sticky.gesture) < 0.002,
      `the sticky zoom should keep the gesture's zoom (${JSON.stringify(sticky)})`,
    );
    // a fresh ride for the checks below, at its own zoom
    await page.evaluate(() => window.__tpbus.stopRide(false));
    await startRide();
  }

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
    // GL JS: the moving bus is drawn on the bus canvas
    if (metrics[mode].moving.gl) assert.ok(metrics[mode].moving.overlayDraws > 1, JSON.stringify(metrics[mode]));
  }
  console.log(JSON.stringify(metrics));

  await page.evaluate(() => window.__tpbus.stopRide(false));
  await toggle('lowpowerbtn');
  await replay(start);
  await startRide();
  await settled();

  // The leg's next cut: at its end (a stop ends it), or halfway along what was ahead of the bus when it was cut (a bend or the length cap
  // ends it), so the bus never runs off the top of the band (core/smart-follow `smartLegChange`).
  const { boundary, enteredAt } = await page.evaluate(() => {
    const { leg, lastCut } = window.__tpbus.ride().smart;
    return { boundary: leg.occurrence === null ? (leg.at + leg.end) / 2 : leg.end - 10, enteredAt: lastCut };
  });
  await replay(boundary - 2);
  await wait(s => Math.abs(window.__tpbus.ride().lastBus.displayS - s) < 1, boundary - 2);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), enteredAt, 'the camera holds before the cut');
  await replay(boundary + 2);
  await wait(at => window.__tpbus.ride().smart.lastCut > at, enteredAt);
  await settled();
  const cut = await page.evaluate(() => window.__tpbus.ride().smart.lastCut);
  await replay(boundary - 5);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), cut, 'small GPS correction keeps the new leg');

  const middle = await page.evaluate(() => {
    const { leg } = window.__tpbus.ride().smart;
    return (3 * leg.at + leg.end) / 4; // short of the leg's halfway, where a bend-ended leg cuts
  });
  await replay(middle);
  await wait(s => Math.abs(window.__tpbus.ride().lastBus.displayS - s) < 1, middle);
  await settled();
  const beforeZoom = await state();
  await page.evaluate(() => {
    const t = window.__tpbus;
    t.ride().touched = true;
    t.view.jumpTo({ zoom: t.view.camera().zoom + 0.28 }, { user: true });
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
      v.jumpTo({ center: v.unproject([c.x + x, c.y]) }, { user: true });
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
  // #639: a dialog over search while riding is the topmost layer: Android's Back and the browser's close it, and ride search stays up.
  const rideSearchUp = () => page.evaluate(() => document.body.classList.contains('ride-search'));
  for (const press of ['android', 'browser']) {
    await page.evaluate(() => document.getElementById('about').showModal());
    if (press === 'android') {
      const taken = await page.evaluate(() => !dispatchEvent(new Event('tpbus:android-back', { cancelable: true })));
      assert.ok(taken, 'the page took Android Back over the dialog');
    } else {
      await page.evaluate(() => history.back());
    }
    await wait(() => !document.querySelector('dialog[open]'));
    assert.ok(await rideSearchUp(), `${press} Back closed ride search before the dialog over it`);
  }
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
  await wait(end => window.__tpbus.ride().smart.leg?.end === end, terminal);
  await settled();
  const arrivalCut = await page.evaluate(() => window.__tpbus.ride().smart.lastCut);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__tpbus.ride().smart.lastCut), arrivalCut, 'terminal dwell keeps its leg');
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
  const ingest = async (s0, vehicle = 'tpe:E2E-RESUME', speedMps = 8) => {
    const report = await page.evaluate(
      async ([s0, vehicle, speedMps]) => {
        const t = window.__tpbus,
          shape = t.predictor.shapeFor('tpe:R810:0');
        const after = (window.__resumeNewest ?? -Infinity) + 6000;
        if (Date.now() < after) await new Promise(r => setTimeout(r, after - Date.now()));
        const now = Date.now();
        window.__resumeNewest = now;
        const fix = (s, time) => {
          const p = shape.pointAt(s);
          return {
            vehicle,
            source: 'tpe',
            routeId: 'tpe:R810',
            pathId: null,
            dir: 0,
            lat: shape.frame.lat(p.y),
            lon: shape.frame.lon(p.x),
            speedMps,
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
          fixes: [fix(s0 - speedMps * 4, now - 4000), fix(s0 - speedMps * 2, now - 2000), fix(s0, now)],
        });
      },
      [s0, vehicle, speedMps],
    );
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
  // The first bus reports standing where it was ingested: its last report is from the start, and the predictor's guess for it must not
  // pass the second bus while this part runs (the queue then keeps the second bus behind it).
  await ingest((await stopS(6)) + 30, 'tpe:E2E-SMART', 0);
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

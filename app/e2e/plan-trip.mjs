// The trip planner (features/plan, features/trip), end to end on ?fixture data, through the page's own router, sheet and Back. Covers:
// ⋯ → Plan a trip opens the destination picker over the plan sheet, its ‹ returns to the plan and the plan's ✕ closes it to the map;
// a plan from your location with location off says so, and its Turn on location plans from where you are; the options list with the
// first selected and its steps (a ride, a fare line); ⇅ swaps the ends and plans again; a ride opens its route and Back returns to the
// same plan, option still selected; Start (from your location, leaving now) makes it the active trip with its own sheet and pill, and the
// pill's ✕ ends it and leaves the planner for the map; Start of a plan from a stop arms the trip (its detail until the rider is in
// position), and Start now guides at once. A long trip is framed above the half sheet, whichever option is shown and whenever it changes.
// A trip to an MRT station shows one walking time and ends at the exit the rider leaves by; one from a station of two buildings says how far apart they are;
// one whose last train of the day has gone says that, and plans again. No page errors throughout. The app's clock starts at a weekday morning, whatever the time is: at night the planner rightly has other
// options (a train first, or nothing running), and the flow asks for a bus.
//   node e2e/plan-trip.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startClockAt } from './clock-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const page = await ctx.newPage();
  // A clock the flow can move on (`later`), under the shifted one: time and the stamps of location fixes together.
  await page.addInitScript(() => {
    const now = Date.now;
    window.__later = 0;
    Date.now = () => now() + window.__later;
    const watch = Geolocation.prototype.watchPosition;
    Geolocation.prototype.watchPosition = function (ok, ...rest) {
      return watch.call(this, p => ok({ coords: p.coords, timestamp: p.timestamp + window.__later }), ...rest);
    };
  });
  // Both `Date`s, the page's and the data worker's, so the fixture arrivals (stamped in the worker) are as fresh as ever.
  await startClockAt(page, '10:30');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  // Two stops of one fixture route: the first and the seventh. You stand at the first.
  const ends = await page.evaluate(() => {
    const i = window.__tpbus.index;
    const s = i.sequences['tpe:R810:0'];
    const end = v => {
      const l = i.locations[v.locationId];
      return { kind: 'stop', name: v.nameEn || v.name, lat: l.lat, lon: l.lon, locationId: v.locationId };
    };
    return { from: end(s[0]), to: end(s[6]) };
  });
  await ctx.grantPermissions(['geolocation']);
  await ctx.setGeolocation({ latitude: ends.from.lat, longitude: ends.from.lon, accuracy: 10 });
  const screen = () => page.evaluate(() => window.__tpbus.screen);
  const planView = () => page.evaluate(() => window.__tpbus.planView);
  const planned = (status = 'live') =>
    page.waitForFunction(s => window.__tpbus.planView?.status === s && document.querySelector('#plan-sheet .pl-option'), status, {
      timeout: 60000,
    });
  const title = () => page.locator('#pl-title').textContent();
  // What the map draws of stops and of the trip: the city's stop layers, and the marks (contract §22) by kind.
  const mapMarks = () =>
    page.evaluate(() => {
      const gl = window.__tpbus.view.gl;
      const marks = gl
        .getSource('plan-marks')
        .serialize()
        .data.features.map(f => f.properties);
      return {
        cityStops: gl.getLayoutProperty('stop-dot', 'visibility') !== 'none',
        kinds: [...new Set(marks.map(p => p.kind))].sort(),
        names: marks.filter(p => p.kind === 'planStop' && p.label).map(p => p.label),
        // Each name has one side of its mark once the camera has rested (an anchor and its offset), or none where it would be cut off.
        sided: marks.filter(p => p.kind === 'planStop' && p.label && p.sides?.length === 2).length,
        waiting: marks.filter(p => p.kind === 'planStop' && p.label && p.sides?.length > 2).length,
      };
    });

  // ---- ⋯ → Plan a trip: the planner opens on its destination picker; ‹ goes back to the plan sheet.
  await page.locator('#menubtn').click();
  await page.locator('#planbtn').click();
  await page.locator('#plan-picker:not([hidden]) .pk-input').waitFor({ timeout: 30000 });
  assert.equal(await screen(), 'plan');
  assert.equal(await page.locator('#plan-picker .pk-input').getAttribute('aria-label'), 'Search for a destination');
  await page.locator('#plan-picker .pk-back').click();
  await page.locator('#plan-sheet:not([hidden])').waitFor();
  assert.equal(await page.locator('#plan-picker').isHidden(), true);
  await page.locator('#plan-sheet .pl-close').click();
  await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 15000 });

  // ---- A plan from your location before location is on: the planner says so and offers to turn it on; that plans from where you are.
  await page.evaluate(to => window.__tpbus.openPlan(to), ends.to);
  await page.waitForFunction(() => window.__tpbus.planView?.problem === 'noLocation', null, { timeout: 30000 });
  // With only the destination known, the map goes to it at street zoom, above the sheet.
  await page.waitForFunction(
    p => {
      const view = window.__tpbus.view;
      const top = document.getElementById('sheet').getBoundingClientRect().top;
      const { x, y } = view.project([p.lon, p.lat]);
      return Math.abs(view.camera().zoom - 15.5) < 0.05 && x >= 0 && x <= innerWidth && y >= 0 && y <= top;
    },
    ends.to,
    { timeout: 15000 },
  );
  await page.locator('#plan-sheet .pl-state-btn[data-act="locate"]').click();
  await planned();
  // The walking map in use too: it plans the trip again, and an option's key changes with its walks (the keys below are read once).
  await page.waitForFunction(
    () => window.__tpbus.planView?.status === 'live' && window.__tpbus.planView.itineraries.some(it => it.legs.some(l => l.walk)),
    null,
    { timeout: 60000 },
  );
  assert.equal(await title(), `Routes to ${ends.to.name}`);
  let v = await planView();
  assert.ok(v.from?.you, 'the trip starts at your location');
  assert.ok(v.plan.itineraries.length >= 1, 'at least one option');
  const options = page.locator('#plan-sheet .pl-option');
  assert.equal(await options.first().getAttribute('aria-pressed'), 'true', 'the first option is selected');
  assert.ok((await page.locator('#plan-sheet .pl-ride').count()) >= 1, 'the selected option shows its ride');
  assert.match((await page.locator('#plan-sheet .pl-fare-line').textContent()) ?? '', /NT\$\d+/);
  const firstBus = v.plan.itineraries[0].legs.find(l => l.kind === 'bus');
  assert.ok(firstBus, 'the first option rides a bus');
  // The map shows the trip's own stops, named, and the pin; none of the city's, and no ring over your own dot.
  let marks = await mapMarks();
  assert.equal(marks.cityStops, false, "the city's stops are hidden while a trip is shown");
  assert.deepEqual(marks.kinds, ['planDestination', 'planStop']);
  assert.ok(marks.names.length >= 2, `the trip's stops are named (${marks.names})`);

  // ---- ⇅ swaps the ends and plans again; swapping back restores the trip.
  await page.locator('#plan-sheet .pl-swap').click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.kind === 'stop', null, { timeout: 30000 });
  v = await planView();
  assert.equal(v.trip.from?.kind, 'stop', 'after ⇅ the trip starts at the stop');
  assert.equal(v.trip.to?.kind, 'you', 'after ⇅ the trip ends at your location');
  await page.locator('#plan-sheet .pl-swap').click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.kind === 'you', null, { timeout: 30000 });
  await planned();

  // ---- A ride opens its route at the boarding stop; Back returns to the same plan with the option still selected.
  const selected = await options.first().getAttribute('data-key');
  await page.locator('#plan-sheet .pl-ride').first().click();
  await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__tpbus.route?.routeId), firstBus.routeId);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => window.__tpbus.screen === 'plan', null, { timeout: 30000 });
  await planned();
  assert.equal(await page.locator(`#plan-sheet .pl-option[data-key="${selected}"]`).getAttribute('aria-pressed'), 'true');

  // ---- Start: the active trip with its own sheet and the destination pill; the pill's ✕ ends it and leaves the planner for the map.
  await page.locator('#plan-sheet .pl-start').click();
  await page.waitForFunction(() => window.__tpbus.tripState && !document.getElementById('trip-sheet').hidden, null, { timeout: 30000 });
  assert.equal(await page.locator('#plan-sheet').isHidden(), true);
  assert.equal(await page.locator('#trip-pill').isHidden(), false);
  marks = await mapMarks();
  assert.equal(marks.cityStops, false, "the city's stops stay hidden during the trip");
  assert.ok(marks.kinds.includes('planDestination'));
  await page.locator('#trip-pill .tp-end').click();
  await page.waitForFunction(() => !window.__tpbus.tripState && window.__tpbus.screen === 'map', null, { timeout: 30000 });
  assert.equal(await page.locator('#trip-sheet').isHidden(), true);
  assert.equal(await page.locator('#trip-pill').isHidden(), true);
  assert.equal(await page.locator('#plan-sheet').isHidden(), true);
  await page.waitForFunction(() => window.__tpbus.view.gl.getLayoutProperty('stop-dot', 'visibility') !== 'none', null, { timeout: 15000 });
  assert.deepEqual((await mapMarks()).kinds, [], 'no mark is left once the trip has ended');

  // ---- A plan from a stop (not your location) arms the trip: its detail (status line, first stop, the plan's steps) with no guidance,
  // until the rider is in position. You are 2 km away; walking to the first stop starts the guidance by itself. "Start now" does it at
  // once; ✕ ends it.
  await ctx.setGeolocation({ latitude: ends.from.lat + 0.018, longitude: ends.from.lon, accuracy: 10 });
  const armTrip = async () => {
    await page.evaluate(e => window.__tpbus.openPlan(e.to, e.from), ends);
    await planned();
    await page.locator('#plan-sheet .pl-start').click();
    await page.waitForFunction(() => window.__tpbus.tripState?.stage === 'armed' && !document.getElementById('trip-sheet').hidden, null, {
      timeout: 30000,
    });
  };
  const guided = () => page.waitForFunction(() => ['walk', 'wait'].includes(window.__tpbus.tripState?.stage), null, { timeout: 30000 });
  const endTrip = async () => {
    await page.locator('#trip-pill .tp-end').click();
    await page.waitForFunction(() => !window.__tpbus.tripState && window.__tpbus.screen === 'map', null, { timeout: 30000 });
  };
  await armTrip();
  assert.deepEqual((await mapMarks()).kinds, ['planDestination', 'planStart', 'planStop'], 'a trip from elsewhere has a ring at its start');
  assert.match((await page.locator('#trip-sheet .tp-status').textContent()) ?? '', /^Guidance starts when you reach /);
  assert.equal(await page.locator('#trip-sheet .tp-steps .pl-steps').count(), 1);
  assert.ok((await page.locator('#trip-sheet .tp-steps button.pl-ride').count()) >= 1, 'a ride of the trip opens its route');
  await page.locator('#trip-sheet .tp-steps button.pl-ride').first().click();
  await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 30000 });
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => window.__tpbus.tripState?.stage === 'armed' && !document.getElementById('trip-sheet').hidden, null, {
    timeout: 30000,
  });
  await ctx.setGeolocation({ latitude: ends.from.lat, longitude: ends.from.lon, accuracy: 10 });
  await guided();
  await endTrip();
  await ctx.setGeolocation({ latitude: ends.from.lat + 0.018, longitude: ends.from.lon, accuracy: 10 });
  await armTrip();
  await page.locator('#trip-sheet .tp-now').click();
  await guided();
  await endTrip();
  await ctx.setGeolocation({ latitude: ends.from.lat, longitude: ends.from.lon, accuracy: 10 });

  // ---- A long trip (the route's first stop to its last): the map frames it in the part above the half sheet, both ends in view (the
  // first fit used to be for the peek's taller band, which left the trip under the sheet).
  const far = await page.evaluate(() => {
    const i = window.__tpbus.index;
    const s = i.sequences['tpe:R810:0'];
    const end = v => {
      const l = i.locations[v.locationId];
      return { kind: 'stop', name: v.nameEn || v.name, lat: l.lat, lon: l.lon, locationId: v.locationId };
    };
    return { from: end(s[0]), to: end(s[s.length - 1]) };
  });
  const atRest = async () => {
    await page.evaluate(() => (window.__rest = null));
    await page.waitForFunction(
      () => {
        const c = JSON.stringify([window.__tpbus.view.camera(), document.getElementById('sheet').getBoundingClientRect().top]);
        const now = performance.now();
        if (window.__rest?.c !== c) window.__rest = { c, at: now };
        return now - window.__rest.at > 700;
      },
      null,
      { timeout: 15000 },
    );
  };
  const framed = async (trip = far) => {
    // The map and sheet at rest first, so the check is not of the camera before a fit, or passing through one.
    await atRest();
    await page.waitForFunction(
      e => {
        const view = window.__tpbus.view;
        const top = document.getElementById('sheet').getBoundingClientRect().top;
        return [e.from, e.to].every(p => {
          const { x, y } = view.project([p.lon, p.lat]);
          return x >= 0 && x <= innerWidth && y >= 0 && y <= top;
        });
      },
      trip,
      { timeout: 15000 },
    );
  };
  await page.evaluate(e => window.__tpbus.openPlan(e.to, e.from), far);
  await planned();
  await framed();
  marks = await mapMarks();
  assert.ok(marks.sided >= 2 && marks.waiting === 0, `the stops' names have a side where they are whole (${JSON.stringify(marks)})`);
  // Each other option, once shown.
  const keys = await options.evaluateAll(els => els.map(el => el.getAttribute('data-key')));
  assert.ok(keys.length >= 2, `the long trip has options to change between (${keys.length})`);
  for (const key of keys.slice(1)) {
    await page.locator(`#plan-sheet .pl-option[data-key="${key}"]`).click();
    await page.waitForFunction(k => window.__tpbus.planView?.selectedKey === k, key, { timeout: 15000 });
    await framed();
  }
  await page.locator('#plan-sheet .pl-close').click();
  await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 15000 });

  // ---- Trips out of the city, too long for a city zoom: the map zooms out until both ends are in view, whether or not the fixture's
  // buses go there (the ends are framed before there is an option).
  const cityHall = { kind: 'place', name: 'City Hall', lat: 25.041, lon: 121.5652 };
  for (const to of [
    { kind: 'place', name: 'Yilan', lat: 24.7547, lon: 121.7584 },
    { kind: 'place', name: 'Taoyuan Airport', lat: 25.0777, lon: 121.2328 },
  ]) {
    await page.evaluate(e => window.__tpbus.openPlan(e.to, e.from), { from: cityHall, to });
    await page.waitForFunction(n => window.__tpbus.planView?.to?.name === n, to.name, { timeout: 30000 });
    await framed({ from: cityHall, to });
    await page.locator('#plan-sheet .pl-close').click();
    await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 15000 });
  }

  // ---- The option shown changes while the sheet is still opening (live arrivals make another one the fastest; here, a tap): the map
  // frames it for the height the sheet is opening to, not the one it is passing.
  const atTap = await page.evaluate(
    e =>
      new Promise(done => {
        window.__tpbus.openPlan(e.to, e.from);
        const pick = () => {
          const other = document.querySelector('#plan-sheet .pl-option[aria-pressed="false"]');
          if (!other) return void requestAnimationFrame(pick);
          const top = document.getElementById('sheet').getBoundingClientRect().top;
          other.click();
          done(top);
        };
        pick();
      }),
    far,
  );
  await planned();
  await framed();
  const rest = await page.evaluate(() => document.getElementById('sheet').getBoundingClientRect().top);
  if (atTap - rest < 100)
    console.log(`not-run: an option changed while the sheet opens (it was already open: ${atTap} px, rests at ${rest})`);

  // ---- The option shown changes with the sheet at full, where there is no map to fit in: back at half, the trip is framed there.
  const zoomAtHalf = await page.evaluate(() => window.__tpbus.view.camera().zoom);
  const settle = async p => {
    await page.evaluate(p => window.__tpbus.ctl.settle(p), p);
    await page.waitForFunction(p => Math.abs(window.__tpbus.ctl.p - p) < 0.001, p, { timeout: 15000 });
  };
  await settle(-1);
  await page.evaluate(() => document.querySelector('#plan-sheet .pl-option[aria-pressed="false"]').click());
  await atRest(); // the fit's own move done, as for a rider's finger
  await settle(0);
  await framed();
  const zoomAfter = await page.evaluate(() => window.__tpbus.view.camera().zoom);
  assert.ok(zoomAfter > zoomAtHalf - 1, `an option chosen at full is framed as close as at half (${zoomAfter}, ${zoomAtHalf})`);

  // ---- The option shown changes behind the place picker's map (a late plan does this): Cancel brings the half sheet back, trip above it.
  await page.locator('#plan-sheet .pl-end[data-end="to"]').click();
  await page.locator('#plan-picker .pk-row.is-map').click();
  await page.locator('.mp-cancel').waitFor();
  await page.waitForFunction(t => document.getElementById('sheet').getBoundingClientRect().top > t + 100, rest, { timeout: 15000 });
  await page.evaluate(() => document.querySelector('#plan-sheet .pl-option[aria-pressed="false"]').click());
  await page.locator('.mp-cancel').click();
  if (await page.locator('#plan-picker').isVisible()) await page.locator('#plan-picker .pk-back').click();
  await page.locator('#plan-sheet:not([hidden])').waitFor();
  await framed();

  // ---- A leave time typed, then one press on Done: the field's own redraw must not replace the button under the finger.
  await page.locator('#plan-sheet .pl-time-chip').click();
  await page.locator('#plan-sheet .pl-seg-btn[data-mode="at"]').click();
  const time = page.locator('#plan-sheet .pl-time-input');
  await time.fill('18:15');
  // Left by keyboard: the redraw keeps the focus on the control it moved to.
  while (await time.evaluate(el => el === document.activeElement)) await page.keyboard.press('Tab');
  await page.waitForTimeout(100);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest('#plan-sheet button')), 'the focus is on the next button');
  await time.fill('18:45');
  await page.locator('#plan-sheet .pl-time-done').click();
  await page.waitForFunction(() => !document.querySelector('#plan-sheet .pl-time-done'), null, { timeout: 5000 });
  const leave = await page.evaluate(() => new Date(window.__tpbus.planView.trip.departAt + 8 * 3600_000).toISOString().slice(11, 16));
  assert.equal(leave, '18:45', 'the typed time is the one planned for');

  // ---- The same time as when to be there by: each option says when to leave, and is there in time.
  await page.locator('#plan-sheet .pl-time-chip').click();
  await page.locator('#plan-sheet .pl-seg-btn[data-mode="by"]').click();
  await page.locator('#plan-sheet .pl-time-done').click();
  await planned('ready');
  assert.match(await page.locator('#plan-sheet .pl-time-chip').textContent(), /^Arrive by 18:45/);
  const by = await page.evaluate(() => {
    const v = window.__tpbus.planView;
    return { by: v.trip.departAt, options: v.itineraries.map(it => [it.departAt, it.arriveAt]) };
  });
  assert.ok(by.options.length && by.options.every(([, there]) => there <= by.by), `every option is in time (${JSON.stringify(by)})`);
  assert.match(await options.first().locator('.pl-dur').textContent(), /^Leave 1[78]:\d\d · arrive 18:\d\d$/);

  await page.locator('#plan-sheet .pl-close').click();
  await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 15000 });

  // ---- A trip to an MRT station (Yuanshan to Shilin): one walking time in "now" and in the first step, then the ride, then out of
  // exit 2, about 70 m from the middle of the station: the trip is over there, with no walk back.
  const go = async (p, laterMs = 0) => {
    await page.evaluate(ms => (window.__later += ms), laterMs);
    await ctx.setGeolocation({ latitude: p[0], longitude: p[1], accuracy: 10 });
    await page.waitForFunction(
      q => {
        const f = window.__tpbus.tripState?.last;
        return window.__tpbus.tripState?.stage === 'arrived' || (f && Math.abs(f.lat - q[0]) < 1e-6 && Math.abs(f.lon - q[1]) < 1e-6);
      },
      p,
      { timeout: 15000 },
    );
  };
  const start = [25.0726, 121.5201];
  await ctx.setGeolocation({ latitude: start[0], longitude: start[1], accuracy: 10 });
  // Chosen as a rider does, in the planner's own search: the row must say which station it is.
  await page.evaluate(() => window.__tpbus.openPlan(null));
  await page.locator('#plan-sheet .pl-end[data-end="to"]').click();
  await page.locator('#plan-picker .pk-input').fill('shilin');
  await page.locator('#plan-picker .pk-row.metro-hit', { hasText: 'Shilin' }).first().click();
  // The emulated GPS can answer the plan's own request with where it was before; the sheet then says you have moved.
  const moved = page.locator('#plan-sheet .pl-notice [data-act="replan"]');
  if (
    await moved.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    )
  )
    await moved.click();
  await page.waitForFunction(
    ([lat]) => {
      const v = window.__tpbus.planView;
      return v?.status === 'live' && Math.abs((v.from?.lat ?? 0) - lat) < 1e-4 && v.itineraries.some(it => it.legs.at(-1).kind === 'rail');
    },
    start,
    { timeout: 60000 },
  );
  const byTrain = await page.evaluate(() => {
    const v = window.__tpbus.planView;
    return v.rows[v.itineraries.findIndex(it => it.legs.at(-1).kind === 'rail')].key;
  });
  await page.locator(`#plan-sheet .pl-option[data-key="${byTrain}"]`).click();
  await page.locator('#plan-sheet .pl-start').click();
  await page.waitForFunction(() => window.__tpbus.tripState?.stage === 'walk', null, { timeout: 30000 });
  const oneWalk = async () => {
    const [now, step] = await page.evaluate(() =>
      ['.tp-mins', '.tp-steps .pl-wk'].map(q => document.querySelector(`#trip-sheet ${q}`)?.textContent.match(/~(\d+) min/)?.[1]),
    );
    assert.ok(now, 'the walk has its minutes');
    assert.equal(now, step, 'the walk takes as long in the first step as above it');
  };
  await oneWalk();
  await go([25.0721, 121.5201], 20_000); // on the way
  await oneWalk();
  await go([25.0793, 121.5225], 180_000); // on the train
  await go([25.0845, 121.525], 30_000);
  await page.waitForFunction(() => ['ride', 'getOff'].includes(window.__tpbus.tripState?.stage), null, { timeout: 15000 });
  const stages = [];
  for (let k = 0; k < 8 && stages.at(-1) !== 'arrived'; k++) {
    // 940 m on by train, then out of the exit at walking pace.
    await go([25.09291 - k * 0.00015, 121.52654], k ? 15_000 : 90_000);
    stages.push(await page.evaluate(() => window.__tpbus.tripState?.stage));
  }
  assert.equal(stages.at(-1), 'arrived', `the trip ends at the exit (${stages})`);
  assert.ok(!stages.includes('finalWalk'), 'no walk back to the middle of the station');
  assert.match((await page.locator('#trip-sheet').textContent()) ?? '', /You’re here.*Shilin Station/);

  // ---- The same station from the recent ends, as the start this time: still the station.
  await page.evaluate(() => window.__tpbus.openPlan(null));
  await page.locator('#plan-sheet .pl-end[data-end="from"]').click();
  await page.locator('#plan-picker .pk-row', { hasText: 'Shilin Station' }).first().click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.station === 'R16', null, { timeout: 15000 });

  // ---- From Taipei Main Station, by name, to the airport: how far the Airport MRT's building is from the red and blue lines, before Start.
  await page.evaluate(() => {
    const main = { kind: 'place', name: 'Taipei Main Station', lat: 25.0462, lon: 121.5175, station: 'BL12', anyPlatform: true };
    window.__tpbus.openPlan({ kind: 'place', name: 'Airport Terminal 1 Station', lat: 25.0808, lon: 121.2378, station: 'A12' }, main);
  });
  await page.waitForFunction(() => window.__tpbus.planView?.to?.name === 'Airport Terminal 1 Station', null, { timeout: 15000 });
  await planned();
  assert.equal(
    await page.locator('#plan-sheet .pl-step.is-walk').count(),
    0,
    'no walk is counted: the name does not say where the rider is',
  );
  assert.match((await page.locator('#plan-sheet .pl-ride').first().textContent()) ?? '', /~10 min walk from the R\/BL lines, not included/);

  // ---- Late in the evening, started and left until the day's last train has gone (23:38): it says so with no arrival time, and Plan
  // again plans to the same place from where you are.
  const clockTo = time => page.evaluate(t => (window.__later += Date.parse(`2026-12-02T${t}:00+08:00`) - Date.now()), time);
  const pill = () => page.locator('#trip-pill .tp-dest').textContent();
  await clockTo('23:20');
  await page.evaluate(() => {
    const main = { kind: 'place', name: 'Taipei Main Station', lat: 25.0462, lon: 121.5175, station: 'BL12', anyPlatform: true };
    window.__tpbus.openPlan({ kind: 'place', name: 'Airport Terminal 1 Station', lat: 25.0808, lon: 121.2378, station: 'A12' }, main);
  });
  await page.waitForFunction(
    () => window.__tpbus.planView?.rows.length && window.__tpbus.planView.plan?.itineraries[0].arriveAt > Date.now(),
    null,
    {
      timeout: 60000,
    },
  );
  await page.locator('#plan-sheet .pl-start').click();
  await page.locator('#trip-sheet:not([hidden])').waitFor({ timeout: 15000 });
  assert.match((await pill()) ?? '', /~00:\d\d$/);
  await clockTo('23:41');
  await go([25.0845, 121.525], 1000); // away from the station
  await page.locator('#trip-sheet .tp-missed').waitFor({ timeout: 30000 });
  assert.match((await page.locator('#trip-sheet').textContent()) ?? '', /Last train has left.*Taipei Main \(Airport MRT\).*last 23:38/);
  assert.equal(await pill(), '⚑Airport Terminal 1 Station', 'no arrival time holds');
  await page.locator('#trip-sheet [data-act="again"]').click();
  await page.locator('#plan-sheet:not([hidden])').waitFor({ timeout: 15000 });
  const after = await page.evaluate(() => ({
    trip: window.__tpbus.tripState,
    from: window.__tpbus.planView.trip.from,
    to: window.__tpbus.planView.trip.to,
  }));
  assert.deepEqual([after.trip, after.from?.kind, after.to?.name], [null, 'you', 'Airport Terminal 1 Station']);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('plan-trip: ok');
} finally {
  await browser.close();
}

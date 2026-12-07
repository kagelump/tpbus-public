import { describe, expect, it } from 'vitest';
import {
  inSmartBand,
  offRouteStretch,
  planSmartLeg,
  planSmartScene,
  smartLegChange,
  smartSceneChange,
  smartHalfway,
  smartSceneFits,
  smartOffRouteCamera,
  stretchCache,
  type SmartRoute,
  type SmartViewport,
} from '../src/core/smart-follow';
import { rideProfile, smartOverlayInterval } from '../src/core/ride-power';
import { parseSettings } from '../src/core/settings';

const mobile: SmartViewport = { w: 390, h: 780, top: 120, bottom: 120, left: 0, right: 0 };
const center = { x: 195, y: 390 };
const straight = (stops: number[]): SmartRoute => ({
  stops,
  length: stops.at(-1)!,
  point: s => [121.55, 25.04 + s / 111195],
});
const plan = (route: SmartRoute, s: number, v = mobile) => planSmartScene(route, s, v, 55, 0, 0);

describe('Smart Follow scenes', () => {
  it('fits the bus and stop and preplans an overlapping view through the stop', () => {
    const route = straight([0, 220, 420, 610]);
    const a = plan(route, 30);
    const b = planSmartScene(route, a.end, mobile, 55, 0, 0, 'overlap');
    expect(a).toMatchObject({ end: 220, occurrence: 1 });
    expect(b).toMatchObject({ end: 420, occurrence: 2 });
    expect(b.from).toBeLessThan(210);
    expect(smartSceneChange(a, 208, route.length, center, mobile)).toBeNull();
    expect(smartSceneChange(a, 211, route.length, center, mobile)).toBe('advance');
    expect(smartSceneChange(b, 202, route.length, center, mobile)).toBeNull();
    expect(smartSceneChange(b, 100, route.length, center, mobile)).toBe('recover');
    expect(smartSceneChange(b, 230, route.length, { x: 11, y: 450 }, mobile)).toBe('recover');
  });

  it('reframes at the midpoint of the visible route, even before the next stop', () => {
    const route = straight([0, 400, 900]);
    const camera = { center: route.point(360), zoom: 17.5, bearing: 0, pitch: 0 };
    const halfway = smartHalfway(route, 280, camera, mobile);
    expect(halfway).toBeCloseTo(360, 0);
    const before = { from: 200, end: 420, occurrence: null, camera };
    expect(smartSceneChange(before, halfway - 1, route.length, center, mobile, halfway)).toBeNull();
    expect(smartSceneChange(before, halfway, route.length, center, mobile, halfway)).toBe('halfway');
    expect(smartSceneChange(before, 895, route.length, center, mobile, halfway)).toBe('advance');
    expect(planSmartScene(route, halfway, mobile, 55, 0, 0, 'bus').from).toBe(halfway);
  });

  it('does not reframe repeatedly after reaching the visible terminal', () => {
    const route = straight([0, 220, 420]);
    const scene = plan(route, 410);
    expect(smartHalfway(route, 410, scene.camera, mobile)).toBe(Infinity);
  });

  it('groups close stops by occurrence and handles a skipped or repeated stop', () => {
    const route = straight([0, 34, 34, 62, 210, 260, 450]);
    expect(plan(route, 4)).toMatchObject({ end: 62, occurrence: 3 });
    expect(plan(route, 248)).toMatchObject({ end: 260, occurrence: 5 });
    expect(plan(route, 258)).toMatchObject({ end: 450, occurrence: 6 });
    const terminal = plan(route, route.length);
    expect(smartSceneChange(terminal, route.length, route.length, center, mobile)).toBeNull();
  });

  it('fits a whole stop leg when the rider zooms out to the minimum level', () => {
    const scene = planSmartScene(straight([0, 310]), 10, mobile, 0, -3.5, 0);
    expect(scene.end).toBe(310);
    expect(scene.camera.zoom).toBe(14);
  });

  it('fits a scene for the field of view the map draws with', () => {
    // MapLibre Native draws with 36.87° (it cannot use the app's 25°): a scene is fitted for the lens it is shown through
    const route = straight([0, 380, 600]);
    const wide = { ...mobile, fov: 36.87 };
    const narrowScene = plan(route, 30),
      wideScene = plan(route, 30, wide);
    const leg: [number, number][] = [];
    for (let d = wideScene.from; d <= wideScene.end + 24; d += 8) leg.push(route.point(d));
    expect(wideScene.end).toBe(380);
    expect(smartSceneFits(wideScene.camera, leg, wide, 0)).toBe(true);
    expect(wideScene.camera.zoom).toBeGreaterThan(narrowScene.camera.zoom);
    expect(plan(route, 30, { ...mobile, fov: 25 })).toEqual(narrowScene); // the default is the app's own lens
  });

  it('splits a long gap at a bend with side panels and keeps the route progressing', () => {
    const base = straight([0, 1250]);
    const route: SmartRoute = {
      ...base,
      point: s => (s < 182 ? base.point(s) : [121.55 + (s - 182) / 100740, base.point(182)[1]]),
    };
    const narrow = { ...mobile, w: 850, left: 460, right: 110 };
    const scene = plan(route, 10, narrow);
    expect(scene.occurrence).toBeNull();
    expect(scene.end).toBeGreaterThan(100);
    expect(scene.end).toBeLessThan(270);
    expect(plan(route, scene.end, narrow).end).toBeGreaterThan(scene.end);
    expect(inSmartBand({ x: 459, y: 390 }, narrow, 0)).toBe(false);
  });
});

describe('Smart Follow profiles and animation', () => {
  it('keeps the saved low-power preference when reading settings from before chase removal', () => {
    const low = parseSettings('{"lowPowerRide":true,"smartFollow":false}');
    const standard = parseSettings('{"lowPowerRide":false,"smartFollow":true}');
    expect(rideProfile(low.lowPowerRide)).toMatchObject({ pitch: 0, buildings: 'flat', maxOverlayHz: 8 });
    expect(rideProfile(standard.lowPowerRide)).toMatchObject({ pitch: 55, buildings: '3d', maxOverlayHz: 12 });
  });

  it('adapts to screen displacement and heading, wraps north, and caps the rate', () => {
    const a = new Map([['bus', [0, 0, 359 / 4]]]);
    expect(smartOverlayInterval(a, a, 200, 12)).toBe(500);
    expect(smartOverlayInterval(a, new Map([['bus', [0, 0, 1 / 4]]]), 200, 12)).toBe(500);
    expect(smartOverlayInterval(a, new Map([['bus', [1, 0, 359 / 4]]]), 100, 12)).toBeCloseTo(150);
    expect(smartOverlayInterval(a, new Map([['bus', [1, 0, 90 / 4]]]), 100, 12)).toBeCloseTo(1000 / 12);
    expect(smartOverlayInterval(a, new Map([['bus', [100, 0, 0]]]), 100, 8)).toBe(125);
  });
});

describe('Smart Follow legs for a backend that fits natively (no projection)', () => {
  it('runs from the previous stop through the next one, grouping close stops, and looks along the leg', () => {
    // Stops at 60 and 100 m are both within 90 m of the bus at 30 m: one leg through both.
    const route = straight([0, 60, 100, 610]);
    const leg = planSmartLeg(route, 30, 0);
    expect(leg).toMatchObject({ from: 0, at: 30, end: 100, occurrence: 2 });
    // Sampled through the leg plus the overlap past its end, starting at the previous stop.
    expect(leg.points[0]).toEqual(route.point(0));
    expect(leg.points.at(-1)).toEqual(route.point(124));
    expect(planSmartLeg(straight([0, 220, 260, 610]), 30, 0)).toMatchObject({ end: 220, occurrence: 1 });
    expect(leg.bearingDeg).toBeCloseTo(0, 6); // due north along the straight route
  });

  it('cuts a stopless stretch at the length cap or a sharp bend, and starts at the bus for a halfway cut', () => {
    const long = straight([0, 2000]);
    expect(planSmartLeg(long, 100, 0)).toMatchObject({ end: 490, occurrence: null });
    expect(planSmartLeg(long, 300, 0, 'bus').from).toBe(300);
    // North for 200 m, then due east: the leg ends at the corner.
    const corner: SmartRoute = {
      stops: [0, 900],
      length: 900,
      point: s =>
        s <= 200 ? [121.55, 25.04 + s / 111195] : [121.55 + (s - 200) / (111195 * Math.cos((25.04 * Math.PI) / 180)), 25.04 + 200 / 111195],
    };
    const leg = planSmartLeg(corner, 60, 0);
    expect(leg.occurrence).toBeNull();
    expect(leg.end).toBeGreaterThan(150);
    expect(leg.end).toBeLessThanOrEqual(200);
  });

  it('advances at the leg end, re-cuts halfway on a stopless leg, and recovers when the backend says the bus left the band', () => {
    const route = straight([0, 220, 610]);
    const stopLeg = planSmartLeg(route, 30, 0);
    expect(smartLegChange(stopLeg, 100, route.length, true)).toBeNull();
    expect(smartLegChange(stopLeg, 215, route.length, true)).toBe('advance');
    expect(smartLegChange(stopLeg, 100, route.length, false)).toBe('recover');
    expect(smartLegChange(stopLeg, 100, route.length, undefined)).toBeNull(); // no report yet: keep the leg
    const open = planSmartLeg(straight([0, 2000]), 100, 0);
    expect(smartLegChange(open, 200, 2000, true)).toBeNull();
    expect(smartLegChange(open, 300, 2000, true)).toBe('halfway');
  });
});

describe('Smart Follow off the route (#186)', () => {
  // a straight route north along lon 121.55; the bus is east of it by `m` metres, 500 m along
  const route = straight([0, 400, 800, 1200]);
  const east = (m: number): [number, number] => [121.55 + m / (111195 * Math.cos(25.0445 * (Math.PI / 180))), 25.04 + 500 / 111195];
  const metresFromBus = (bus: [number, number], p: [number, number]) =>
    Math.hypot((p[0] - bus[0]) * Math.cos(bus[1] * (Math.PI / 180)), p[1] - bus[1]) * 111195;
  const band = { ...mobile, top: 82, bottom: 172, left: 24, right: 24 };

  it('finds the stretch of route nearest the bus, and none for a bus far off it', () => {
    const bus = east(120);
    const stretch = offRouteStretch(route, bus)!;
    expect(stretch.length).toBeGreaterThan(2);
    const nearest = Math.min(...stretch.map(p => metresFromBus(bus, p)));
    expect(nearest).toBeCloseTo(120, 0);
    // a short stretch beside the bus, not the whole route
    expect(Math.max(...stretch.map(p => Math.abs(p[1] - bus[1]) * 111195))).toBeLessThanOrEqual(41);
    expect(offRouteStretch(route, east(800))).toBeNull();
  });

  it('keeps a bus 120 m off its route and the route beside it in the band, where centring the bus alone shows no route', () => {
    const bus = east(120);
    const camera = smartOffRouteCamera(route, bus, band, 55, 0, 0)!;
    expect(camera).not.toBeNull();
    const beside = offRouteStretch(route, bus)!;
    expect(smartSceneFits(camera, [bus], band, 22)).toBe(true);
    expect(smartSceneFits(camera, beside, band, 0)).toBe(true);
    // the old camera: the bus centred at ride zoom, the route off screen
    const alone = { center: bus, bearing: 0, pitch: 55, zoom: 17.5 };
    expect(beside.some(p => smartSceneFits(alone, [p], band, 0))).toBe(false);
  });

  it('gives no camera when the route is too far to keep in view with the bus', () => {
    expect(smartOffRouteCamera(route, east(800), band, 55, 0, 0)).toBeNull();
  });

  it('takes the nearer pass of a route that passes the bus twice', () => {
    // north 1000 m along lon 121.55, then back south 60 m to the east of it
    const lon = (m: number) => 121.55 + m / (111195 * Math.cos(25.0445 * (Math.PI / 180)));
    const hairpin: SmartRoute = {
      stops: [0, 2060],
      length: 2060,
      point: s =>
        s <= 1000
          ? [121.55, 25.04 + s / 111195]
          : s <= 1060
            ? [lon(s - 1000), 25.04 + 1000 / 111195]
            : [lon(60), 25.04 + (2060 - s) / 111195],
    };
    const bus: [number, number] = [lon(45), 25.04 + 503 / 111195]; // 15 m from the way back, 45 m from the way out
    const stretch = offRouteStretch(hairpin, bus)!;
    expect(Math.min(...stretch.map(p => metresFromBus(bus, p)))).toBeCloseTo(15, 0);
    expect(stretch.every(p => p[0] > lon(30))).toBe(true);
  });

  it('keeps the stretch while the bus stays near where it was found (the native ride asks every frame)', () => {
    let reads = 0;
    const counted: SmartRoute = { ...route, point: s => (reads++, route.point(s)) };
    const near = stretchCache();
    const first = near(counted, east(120));
    const scan = reads;
    expect(near(counted, east(130))).toBe(first); // 10 m on: the same stretch, no scan
    expect(reads).toBe(scan);
    expect(near(counted, east(160))).not.toBe(first); // 40 m on: looked for again
    expect(near(straight([0, 1200]), east(160))).not.toBeNull(); // another route: looked for again
  });
});

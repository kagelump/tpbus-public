import { describe, expect, it } from 'vitest';
import { offRouteStretch, planSmartLeg, smartLegChange, stretchCache, type SmartRoute } from '../src/core/smart-follow';
import { rideProfile, smartOverlayInterval } from '../src/core/ride-power';
import { parseSettings } from '../src/core/settings';

const straight = (stops: number[]): SmartRoute => ({
  stops,
  length: stops.at(-1)!,
  point: s => [121.55, 25.04 + s / 111195],
});

describe('Smart Follow profiles and animation', () => {
  it('keeps the saved low-power preference when reading settings from before chase removal', () => {
    const low = parseSettings('{"lowPowerRide":true,"smartFollow":false}');
    const standard = parseSettings('{"lowPowerRide":false,"smartFollow":true}');
    expect(rideProfile(low.lowPowerRide)).toMatchObject({ pitch: 0, buildings: 'flat', maxOverlayHz: 8 });
    expect(rideProfile(standard.lowPowerRide)).toMatchObject({ pitch: 52, buildings: '3d', maxOverlayHz: 12 });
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

describe('Smart Follow legs, for the renderer to fit (no projection)', () => {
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

describe('Smart Follow off the route', () => {
  // a straight route north along lon 121.55; the bus is east of it by `m` metres, 500 m along
  const route = straight([0, 400, 800, 1200]);
  const east = (m: number): [number, number] => [121.55 + m / (111195 * Math.cos(25.0445 * (Math.PI / 180))), 25.04 + 500 / 111195];
  const metresFromBus = (bus: [number, number], p: [number, number]) =>
    Math.hypot((p[0] - bus[0]) * Math.cos(bus[1] * (Math.PI / 180)), p[1] - bus[1]) * 111195;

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

  it('keeps the stretch while the bus stays near where it was found (the ride asks every frame)', () => {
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

import { describe, expect, it } from 'vitest';
import {
  busBodyHex,
  busLook,
  busRouteId,
  fleetShows,
  motionKnots,
  nextBusStart,
  passDelayMs,
  pathGeometry,
  sampleBus,
  FLEET_SAMPLE_AHEAD_MS,
  pathTrack,
  pointTrack,
  trackTimes,
  PINNED_TRACK_VALID_MS,
  type FleetScreen,
} from '../src/presentation/fleet-channel';
import { TOKENS } from '../src/presentation/tokens';
import { palOf } from '../src/core/theme';
import type { DrawnBus } from '../src/core/prediction/contract';
import type { PathRef } from '../src/renderer-api';
import { RouteShape } from '../src/core/geometry/route-shape';
import type { VehicleKey } from '../src/core/prediction/types';

const bus = (o: Partial<DrawnBus> = {}): DrawnBus =>
  ({
    vehicle: 'tpe:A',
    pattern: '307:0',
    locationId: '',
    displayLat: 25.05,
    displayLon: 121.5,
    displayHeading: 90,
    displayS: 100,
    s: 100,
    t: 0,
    offset: { x: 0, y: 0 },
    quality: 'live',
    liveAgeS: 5,
    hideAfterS: 90,
    fade: 1,
    ...o,
  }) as DrawnBus;

const screen = (o: Partial<FleetScreen> = {}): FleetScreen => ({
  selectedLoc: null,
  direction: undefined,
  focusedVehicle: undefined,
  focusedLabel: '',
  rideVehicle: null,
  sides: null,
  passedS: undefined,
  labelOf: r => `L${r}`,
  liveryOf: r => (r === '307' ? ['#123456', '#ffffff'] : null) as never,
  ...o,
});

describe('fleetShows', () => {
  it.each([
    ['free map: every bus', {}, {}, true],
    ['stop view: another side', { selectedLoc: 'S1' }, { locationId: 'S2' }, false],
    ['stop view: the selected side', { selectedLoc: 'S1' }, { locationId: 'S1' }, true],
    ['stop view: a bus with no side', { selectedLoc: 'S1' }, { locationId: '' }, true],
    ['stop view: another side, focused', { selectedLoc: 'S1', focusedVehicle: 'tpe:A' }, { locationId: 'S2' }, true],
    ['stop view: another side, ridden', { selectedLoc: 'S1', rideVehicle: 'tpe:A' }, { locationId: 'S2' }, true],
    ['route view: another pattern', { direction: '307:1' }, {}, false],
    ['route view: another pattern, ridden', { direction: '307:1', rideVehicle: 'tpe:A' }, {}, true],
    ['route view: its pattern', { direction: '307:0' }, {}, true],
  ] as const)('%s', (_n, f, b, want) => {
    expect(fleetShows(bus(b as Partial<DrawnBus>), screen(f as Partial<FleetScreen>))).toBe(want);
  });
});

describe('busLook', () => {
  it('a context bus takes its livery and label', () => {
    expect(busLook(bus(), screen())).toEqual({
      label: 'L307',
      role: 'context',
      colorHex: '#123456',
      isFocused: false,
      muted: false,
      passed: false,
      feedId: 'tpe',
    });
  });
  it('a route without livery takes the first palette colour; a New Taipei bus its feed', () => {
    const l = busLook(bus({ vehicle: 'ntpc:B', pattern: 'ntpc:9:1' }), screen());
    expect(l.colorHex).toBe(palOf(0).c);
    expect(l.label).toBe('Lntpc:9');
    expect(l.feedId).toBe('ntpc');
  });
  it('a focused or ridden bus takes the approach colour, even when quiet', () => {
    expect(busLook(bus({ liveAgeS: 500 }), screen({ focusedVehicle: 'tpe:A' }))).toMatchObject({
      role: 'focused',
      colorHex: TOKENS.bus.approachHex,
      isFocused: true,
    });
    expect(busLook(bus(), screen({ rideVehicle: 'tpe:A' })).role).toBe('focused');
  });
  it('a quiet or stale bus is never grey: it keeps its livery until it is hidden', () => {
    expect(busLook(bus({ liveAgeS: 61 }), screen()).colorHex).toBe('#123456');
    expect(busLook(bus({ liveAgeS: 89, quality: 'stale' }), screen()).colorHex).toBe('#123456');
    expect(busLook(bus({ liveAgeS: 100, hideAfterS: 135 }), screen()).colorHex).toBe('#123456');
  });
  it('the route view: its pattern is relevant', () => {
    expect(busLook(bus(), screen({ direction: '307:0' })).role).toBe('relevant');
  });
  it('the stop view: a bus heading for the open stop stands out, the rest are muted', () => {
    const sides = new Map<VehicleKey, string>([['tpe:A', 'S1']]);
    expect(busLook(bus(), screen({ sides, selectedLoc: 'S1' }))).toMatchObject({ role: 'relevant', muted: false });
    expect(busLook(bus(), screen({ sides, selectedLoc: 'S2' }))).toMatchObject({ role: 'context', muted: true });
    expect(busLook(bus({ vehicle: 'tpe:Z' }), screen({ sides }))).toMatchObject({ role: 'context', muted: true });
    expect(busLook(bus(), screen({ sides }))).toMatchObject({ role: 'relevant', muted: false });
  });
  it('passed: more than the at-stop distance (TOKENS.stop.atStopM, as the web map) beyond the stop', () => {
    const m = TOKENS.stop.atStopM;
    expect(busLook(bus({ displayS: 100 + m }), screen({ passedS: 100 })).passed).toBe(false);
    expect(busLook(bus({ displayS: 101 + m }), screen({ passedS: 100 })).passed).toBe(true);
    expect(busLook(bus({ displayS: null }), screen({ passedS: 100 })).passed).toBe(false);
  });
});

describe('busBodyHex', () => {
  const liveryOf = (r: string) => (r === '307' ? ['#123456', '#ffffff'] : null) as never;
  it('the livery, else the fallback (the first palette colour unless given)', () => {
    expect(busBodyHex('307', liveryOf)).toBe('#123456');
    expect(busBodyHex('9', liveryOf)).toBe(palOf(0).c);
    expect(busBodyHex('', liveryOf, '#abcdef')).toBe('#abcdef');
  });
  it("is busLook's colour for a bus that is not focused, however quiet", () => {
    for (const b of [bus(), bus({ liveAgeS: 120, hideAfterS: 135, quality: 'stale' }), bus({ pattern: 'ntpc:9:1' })]) {
      const routeId = b.pattern!.slice(0, b.pattern!.lastIndexOf(':'));
      expect(busLook(b, screen()).colorHex).toBe(busBodyHex(routeId, screen().liveryOf));
    }
  });
});

describe('nextBusStart', () => {
  const approach = { shape: { stopS: [50, 150, Number.NaN, 250, 400] }, stopS: 400 };
  const f: Pick<FleetScreen, 'rideVehicle' | 'focusedVehicle' | 'direction'> = {
    rideVehicle: null,
    focusedVehicle: 'tpe:A',
    direction: '307:0',
  };
  it('starts at the first stop ahead of the bus', () => {
    expect(nextBusStart(bus({ displayS: 100 }), approach, f)).toBe(150);
    expect(nextBusStart(bus({ displayS: 300 }), approach, f)).toBe(400);
  });
  it.each([
    ['no approach', undefined, f, {}],
    ['riding', approach, { ...f, rideVehicle: 'tpe:A' }, {}],
    ['not the focused bus', approach, { ...f, focusedVehicle: 'tpe:B' }, {}],
    ['another pattern', approach, { ...f, direction: '307:1' }, {}],
    ['unmatched', approach, f, { displayS: null }],
    ['at or past the stop', approach, f, { displayS: 400 }],
  ] as const)('none: %s', (_n, a, ff, b) => {
    expect(nextBusStart(bus(b as Partial<DrawnBus>), a, ff)).toBeUndefined();
  });
});

describe('trackTimes', () => {
  it('valid until the bus is silent past its hide limit: its last report plus the limit, no floor', () => {
    expect(trackTimes({ liveAgeS: 10, hideAfterS: 90 }, 1_000_000, false)).toEqual({ validUntilEpochMs: 1_080_000 });
    expect(trackTimes({ liveAgeS: 100, hideAfterS: 135 }, 1_000_000, false)).toEqual({ validUntilEpochMs: 1_035_000 });
    expect(trackTimes({ liveAgeS: 149.5, hideAfterS: 150 }, 1_000_000, false)).toEqual({ validUntilEpochMs: 1_000_500 });
  });
  it('none for a bus already past its limit (it is not sent)', () => {
    expect(trackTimes({ liveAgeS: 91, hideAfterS: 90 }, 1_000_000, false)).toBeNull();
    expect(trackTimes({ liveAgeS: 90, hideAfterS: 90 }, 1_000_000, false)).toBeNull();
  });
  it('the ridden (pinned) bus is never hidden: valid a fixed while from each push, however quiet', () => {
    expect(trackTimes({ liveAgeS: 10, hideAfterS: 90 }, 1_000_000, false, true)).toEqual({
      validUntilEpochMs: 1_000_000 + PINNED_TRACK_VALID_MS,
    });
    expect(trackTimes({ liveAgeS: 400, hideAfterS: 90 }, 1_000_000, false, true)).toEqual({
      validUntilEpochMs: 1_000_000 + PINNED_TRACK_VALID_MS,
    });
  });
  it('dev builds add the last report time', () => {
    expect(trackTimes({ liveAgeS: 10.4, hideAfterS: 90 }, 1_000_000, true)!.lastReportEpochMs).toBe(989_600);
  });
});

describe('motionKnots', () => {
  it('knots on the device clock, with breaks', () => {
    expect(motionKnots({ t: [0, 1000], s: [10, 20], v: [5, 6], brk: [1] }, 5000)).toEqual([
      { atEpochMs: 5000, distanceMetres: 10, speedMetresPerSecond: 5 },
      { atEpochMs: 6000, distanceMetres: 20, speedMetresPerSecond: 6, breakBefore: true },
    ]);
  });
});

describe('tracks', () => {
  const pathRef = { id: 'p1', generation: 1 } as unknown as PathRef;
  it('a path track keeps the wire field order and leaves out empty fields', () => {
    const b = bus({ offset: { x: 1, y: 2 } });
    const look = busLook(b, screen({ focusedVehicle: 'tpe:A' }));
    const t = pathTrack(
      b,
      look,
      { focusedLabel: '307' },
      { validUntilEpochMs: 9, lastReportEpochMs: 3 },
      { pathRef, knots: [], approachTo: 150.04 },
    );
    expect(Object.keys(t)).toEqual([
      'id',
      'label',
      'role',
      'colorHex',
      'chipText',
      'passed',
      'approachToMetres',
      'lastReportEpochMs',
      'feedId',
      'validUntilEpochMs',
      'correction',
      'pathRef',
      'knots',
      'offsetMetres',
    ]);
    expect(t).toMatchObject({ chipText: '307', approachToMetres: 150, correction: 'continuous', offsetMetres: [1, 2] });
  });
  it('a point track is drawn where the bus is', () => {
    const b = bus();
    const look = busLook(b, screen({ sides: new Map<VehicleKey, string>() }));
    const t = pointTrack(b, look, { focusedLabel: 'x' }, { validUntilEpochMs: 9 });
    expect(t).toEqual({
      id: 'tpe:A',
      label: 'L307',
      role: 'context',
      colorHex: '#123456',
      passed: false,
      muted: true,
      feedId: 'tpe',
      validUntilEpochMs: 9,
      correction: 'snap',
      pointPosition: { coordinate: [121.5, 25.05], headingDeg: 90 },
    });
  });
});

describe('sampleBus', () => {
  // A bus at 100 m along 307:0 at source time 1000, cruising at 10 m/s.
  const cruise =
    (offAfterMs = Infinity) =>
    (t: number) =>
      t - 1000 > offAfterMs ? { s: 0, v: 0, pattern: '307:1' } : { s: 100 + ((t - 1000) / 1000) * 10, v: 10, pattern: '307:0' };
  it('one knot a second for 30 s, on the device clock, thinned to what the curve needs', () => {
    const r = sampleBus(bus({ t: 1000 }), cruise(), 50_000)!;
    expect(r.raw.t.length).toBe(FLEET_SAMPLE_AHEAD_MS / 1000 + 1);
    expect(r.raw.t[0]).toBe(0);
    expect(r.raw.s.slice(0, 3)).toEqual([100, 110, 120]);
    expect(r.sampled.t).toEqual([0, FLEET_SAMPLE_AHEAD_MS]); // a cruise is two knots
  });
  it('ends where the bus leaves its pattern, and is null with no first sample', () => {
    expect(sampleBus(bus({ t: 1000 }), cruise(5000), 0)!.raw.t.at(-1)).toBe(5000);
    expect(sampleBus(bus({ t: 1000 }), () => null, 0)).toBeNull();
  });
});

describe('passDelayMs', () => {
  it('when the track reaches the line start, 250 ms late; null if it never does', () => {
    const raw = { t: [0, 1000, 2000], s: [100, 110, 120] };
    expect(passDelayMs(raw, 110)).toBe(1250);
    expect(passDelayMs(raw, 100)).toBe(250);
    expect(passDelayMs(raw, 121)).toBeNull();
  });
});

describe('pathGeometry', () => {
  it('points to 1e-6 degrees, metres to 0.01, and the bundle road shape', () => {
    const shape = new RouteShape(
      'k',
      [
        { lat: 25.0330001234, lon: 121.5650004567 },
        { lat: 25.0340001234, lon: 121.5650004567 },
      ],
      [0, 1],
    );
    const g = pathGeometry(shape);
    expect(g.points).toEqual([
      [121.565, 25.033],
      [121.565, 25.034],
    ]);
    expect(g.cumulativeMetres[0]).toBe(0);
    expect(g.cumulativeMetres[1]).toBeCloseTo(111.2, 0);
    expect(Math.round(g.cumulativeMetres[1]! * 100)).toBe(g.cumulativeMetres[1]! * 100);
    expect('shape' in g).toBe(false);
    shape.roadShape = { key: 'r1', token: 't1' };
    expect(pathGeometry(shape).shape).toEqual({ key: 'r1', token: 't1' });
  });
});

describe('busRouteId (both maps label and colour a bus by it)', () => {
  it("is the pattern's route, with any colon in the route id kept", () => {
    expect(busRouteId(bus())).toBe('307');
    expect(busRouteId(bus({ pattern: 'ntpc:1234:1' as never }))).toBe('ntpc:1234');
  });
  it('an unresolved bus (no pattern) has none, whatever route id the feed gave: no label, the fallback colour', () => {
    const b = bus({ pattern: null, routeId: '307' });
    expect(busRouteId(b)).toBe('');
    const look = busLook(b, screen());
    expect([look.label, look.colorHex]).toEqual(['', palOf(0).c]);
    expect(busBodyHex(busRouteId(b), screen().liveryOf)).toBe(palOf(0).c);
  });
});

import { describe, it, expect } from 'vitest';
import {
  fleetDemand,
  GPS_POLL_MS,
  journeyGps,
  liveDemand,
  routeEtaNeed,
  stopEtaNeed,
  stopEventNeed,
  type FleetDemandInput,
  type LiveState,
} from '../src/core/live-demand';
import { A2_NEAR_STOPS } from '../src/core/stop-events';

// Two cities: route tpe:1 serves L1 (Taipei only), ntpc:2 serves L2; New Taipei's branch-id map is present unless `missing`.
const index = (missing = false): FleetDemandInput['index'] => ({
  sources: ['tpe', 'ntpc'],
  routeIdByPath: { 'tpe:P1': 'tpe:1', ...(missing ? {} : { 'ntpc:P2': 'ntpc:2' }) },
  visitsByLocation: { L1: [{ routeId: 'tpe:1' }], L2: [{ routeId: 'ntpc:2' }] } as never,
  routes: { 'tpe:1': {}, 'ntpc:2': {} } as never,
});
const base: FleetDemandInput = { index: index(), route: null, place: null, showBuses: false, allBuses: true, feeds: ['tpe', 'ntpc'] };
const stop = { id: 'P', locationIds: ['L1'] };

describe('fleetDemand (startBuses rules)', () => {
  it('shows nothing with buses off and no route open', () => {
    expect(fleetDemand(base)).toBeNull();
    expect(fleetDemand({ ...base, place: stop })).toBeNull();
    expect(fleetDemand({ ...base, allBuses: false, place: stop })).toBeNull();
  });

  it('an open route shows its own city whatever the switch says', () => {
    expect(fleetDemand({ ...base, route: { routeId: 'ntpc:2' }, place: stop })).toEqual({
      purpose: 'route',
      periodMs: GPS_POLL_MS.route,
      key: 'route:ntpc:2',
      scope: { kind: 'route', routeId: 'ntpc:2' },
      cities: ['ntpc'],
      ready: ['ntpc'],
      pending: false,
      simulateFor: null,
    });
    // a route the index does not have is not shown
    expect(fleetDemand({ ...base, route: { routeId: 'tpe:9' } })).toBeNull();
  });

  it('with buses on, the map shows every bus in view and simulates those approaching the open stop', () => {
    expect(fleetDemand({ ...base, showBuses: true })).toMatchObject({
      purpose: 'map',
      periodMs: GPS_POLL_MS.map,
      key: 'fleet',
      scope: { kind: 'bbox' },
      cities: ['tpe', 'ntpc'],
      simulateFor: null,
    });
    expect(fleetDemand({ ...base, showBuses: true, place: stop })).toMatchObject({ key: 'fleet', simulateFor: ['L1'] });
    // on a route the whole map's cities are kept and the route's View is shown, with no simulator stop
    expect(fleetDemand({ ...base, showBuses: true, place: stop, route: { routeId: 'tpe:1' } })).toMatchObject({
      key: 'route:tpe:1',
      cities: ['tpe', 'ntpc'],
      simulateFor: null,
    });
  });

  it('?stopbuses: only the open stop, from the cities serving it', () => {
    expect(fleetDemand({ ...base, showBuses: true, allBuses: false, place: stop })).toEqual({
      purpose: 'stop',
      periodMs: GPS_POLL_MS.stop,
      key: 'stop:P',
      scope: { kind: 'stop', locationIds: ['L1'] },
      cities: ['tpe'],
      ready: ['tpe'],
      pending: false,
      simulateFor: null,
    });
    expect(fleetDemand({ ...base, showBuses: true, allBuses: false })).toBeNull(); // no stop open: no buses
  });

  it('a city without its branch-id map waits (pending), and a city without a feed is left out', () => {
    expect(fleetDemand({ ...base, index: index(true), showBuses: true })).toMatchObject({
      cities: ['tpe', 'ntpc'],
      ready: ['tpe'],
      pending: true,
    });
    expect(fleetDemand({ ...base, showBuses: true, feeds: ['tpe'] })).toMatchObject({ cities: ['tpe'], ready: ['tpe'], pending: false });
    expect(fleetDemand({ ...base, index: { ...index(), sources: undefined }, showBuses: true })).toMatchObject({ cities: ['tpe'] });
  });
});

describe('GPS cadence by purpose', () => {
  it('polls every purpose at the measured 20 s report period until the feed shows its own', () => {
    expect(GPS_POLL_MS).toEqual({ route: 20_000, stop: 20_000, map: 20_000, journey: 20_000 });
  });
});

describe('the ETA watches', () => {
  it('pauses a peeked stop sheet, never in the stop view, and nothing without an open stop', () => {
    const cases: [stopOpen: boolean, mounted: string, p: number, need: string][] = [
      [false, 'map', 0, 'off'],
      [true, 'map', 0, 'live'],
      [true, 'map', 0.72, 'live'],
      [true, 'map', 0.73, 'paused'],
      [true, 'route', 1, 'paused'],
      [true, 'stop', 1, 'live'],
      [true, 'stop', -1, 'live'],
    ];
    for (const [stopOpen, mounted, sheetProgress, need] of cases)
      expect([stopOpen, mounted, sheetProgress, stopEtaNeed({ stopOpen, mounted, sheetProgress })]).toEqual([
        stopOpen,
        mounted,
        sheetProgress,
        need,
      ]);
  });

  it('pauses the open route offline', () => {
    expect(routeEtaNeed({ routeId: 'tpe:1', online: true })).toBe('live');
    expect(routeEtaNeed({ routeId: 'tpe:1', online: false })).toBe('paused');
    expect(routeEtaNeed({ routeId: null, online: true })).toBe('off');
    // Its timetable is on the phone.
    expect(routeEtaNeed({ routeId: 'hsz:1', online: false })).toBe('live');
  });
});

describe("the journey bar's GPS", () => {
  it('polls the riding city when it has a feed and its branch-id map', () => {
    const s = { journeyCity: 'ntpc', feeds: ['tpe', 'ntpc'], index: index() };
    expect(journeyGps(s)).toEqual({ city: 'ntpc', purpose: 'journey', periodMs: GPS_POLL_MS.journey });
    expect(journeyGps({ ...s, journeyCity: null })).toBeNull();
    expect(journeyGps({ ...s, feeds: ['tpe'] })).toBeNull();
    expect(journeyGps({ ...s, index: index(true) })).toBeNull();
  });
  it('wants nothing before the stop data has loaded (no index yet), instead of throwing', () => {
    const s = { journeyCity: 'ntpc', feeds: ['tpe', 'ntpc'] };
    expect(journeyGps({ ...s, index: undefined })).toBeNull();
    expect(journeyGps({ ...s, index: null })).toBeNull();
  });
});

describe('the A2 stop-event feed', () => {
  const near = { held: null, candidates: [{ reason: 'approaching', stopsAway: A2_NEAR_STOPS, distanceM: null }] } as never;
  const far = { held: null, candidates: [{ reason: 'approaching', stopsAway: A2_NEAR_STOPS + 5, distanceM: null }] } as never;
  it("wants the route's city while a bus is near the selected stop, never while riding, and stops off the route view", () => {
    const route = { routeId: 'ntpc:2' };
    expect(stopEventNeed({ route, riding: false, next: near })).toEqual({ city: 'ntpc', on: true });
    expect(stopEventNeed({ route, riding: false, next: far })).toEqual({ city: 'ntpc', on: false });
    expect(stopEventNeed({ route, riding: true, next: near })).toEqual({ city: 'ntpc', on: false });
    expect(stopEventNeed({ route, riding: false, next: null })).toEqual({ city: 'ntpc', on: false });
    expect(stopEventNeed({ route: null, riding: false, next: near })).toEqual({ city: null, on: false });
  });
});

describe('liveDemand: every need from one state', () => {
  const near = { held: 'eta-before-departure', candidates: [] } as never;
  const state: LiveState = {
    ...base,
    mounted: 'map',
    sheetProgress: 0,
    online: true,
    journeyCity: null,
    riding: false,
    fleetReady: true,
    next: null,
  };
  // screen × sheet × presence (online) × journey (the hidden page is data/poller's and the bus layer's own pause)
  const table: [name: string, s: Partial<LiveState>, want: Record<string, unknown>][] = [
    [
      'the map, nothing open, buses off',
      {},
      { eta: { stop: 'off', route: 'off' }, fleet: null, journey: null, stopEvents: { city: null, on: false } },
    ],
    ['the map, buses on', { showBuses: true }, { fleet: expect.objectContaining({ purpose: 'map', key: 'fleet' }) }],
    ['a stop on the map, half sheet', { place: stop }, { eta: { stop: 'live', route: 'off' }, fleet: null }],
    ['a stop on the map, peeked', { place: stop, sheetProgress: 0.9 }, { eta: { stop: 'paused', route: 'off' } }],
    ['the stop view, closing low', { place: stop, mounted: 'stop', sheetProgress: 0.9 }, { eta: { stop: 'live', route: 'off' } }],
    [
      'the route view, online, a bus near',
      { mounted: 'route', route: { routeId: 'tpe:1' }, next: near },
      { eta: { stop: 'off', route: 'live' }, fleet: expect.objectContaining({ purpose: 'route' }), stopEvents: { city: 'tpe', on: true } },
    ],
    [
      'the route view, offline',
      { mounted: 'route', route: { routeId: 'tpe:1' }, online: false },
      { eta: { stop: 'off', route: 'paused' } },
    ],
    [
      'the route view, riding',
      { mounted: 'route', route: { routeId: 'tpe:1' }, next: near, riding: true, journeyCity: 'tpe' },
      { journey: { city: 'tpe', purpose: 'journey', periodMs: GPS_POLL_MS.journey }, stopEvents: { city: 'tpe', on: false } },
    ],
    [
      'the route view, fleet not ready',
      { mounted: 'route', route: { routeId: 'tpe:1' }, next: near, fleetReady: false },
      { stopEvents: { city: null, on: false } },
    ],
    ['riding from the map', { journeyCity: 'ntpc' }, { journey: { city: 'ntpc', purpose: 'journey', periodMs: GPS_POLL_MS.journey } }],
  ];
  it.each(table)('%s', (_name, s, want) => {
    expect(liveDemand({ ...state, ...s })).toMatchObject(want);
  });
});

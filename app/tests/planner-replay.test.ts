// The planner replay benchmark (scripts/planner-replay.ts) on a small synthetic network: trips from observed passes, following a
// plan on the buses that really came, the best possible arrival, and the ride-time comparison.
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan } from '../src/core/planner/router';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { headwayWait } from '../src/core/planner/timing';
import {
  buildTrips,
  hopStats,
  observedWait,
  OracleSearch,
  parsePasses,
  realize,
  replayCase,
  snapshotWait,
  summarize,
  TripIndex,
  type Pass,
} from '../scripts/planner-replay';

// Route 1 runs east A→E (1.6 km apart, so walking between stops is not an option); route 2 runs north from E to G. Route 3 is a
// town-spaced copy of route 1 (500 m between stops) for the speed checks.
const locations: Record<string, StopLocation> = {};
const loc = (id: string, x: number, y: number) => {
  locations[id] = { id, name: id, address: '', bearing: '', lat: 25 + y / 111_195, lon: 121.5 + x / 100_900 };
};
const route = (r: string, stops: [string, number, number][]): RouteVisit[] =>
  stops.map(([s, x, y], i) => {
    loc(`tpe:L${s}`, x, y);
    return { routeId: `tpe:R${r}`, direction: 0, stopId: `tpe:S${r}${s}`, seq: i, locationId: `tpe:L${s}`, name: s };
  });
const r1 = route('1', [
  ['A', 0, 0],
  ['B', 1600, 0],
  ['C', 3200, 0],
  ['D', 4800, 0],
  ['E', 6400, 0],
]);
const r2 = route('2', [
  ['E', 6400, 0],
  ['F', 6400, 1600],
  ['G', 6400, 3200],
]);
const r3 = route('3', [
  ['P', 0, -2000],
  ['Q', 500, -2000],
  ['R', 1000, -2000],
  ['S', 1500, -2000],
  ['T', 2000, -2000],
]);
const INDEX: StaticIndex = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: {
    'tpe:R1': { id: 'tpe:R1', name: '1', departure: 'A', destination: 'E', operator: '', headway: '1010' },
    'tpe:R2': { id: 'tpe:R2', name: '2', departure: 'E', destination: 'G', operator: '', headway: '1010' },
    'tpe:R3': { id: 'tpe:R3', name: '3', departure: 'P', destination: 'T', operator: '', headway: '1010' },
  } as unknown as StaticIndex['routes'],
  sequences: { 'tpe:R1:0': r1, 'tpe:R2:0': r2, 'tpe:R3:0': r3 },
  visitsByLocation: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
};
const NET = buildTransitNetwork(INDEX);
const T0 = Date.parse('2026-12-16T10:00:00+08:00') / 1000;
const P = (s: string) => ({ lat: locations[`tpe:L${s}`]!.lat, lon: locations[`tpe:L${s}`]!.lon });

/** A bus along a route: stop letters and minutes after T0; null leaves a stop unobserved. */
const run = (r: string, bus: string, stops: string, mins: (number | null)[]): Pass[] =>
  [...stops].flatMap((s, i) =>
    mins[i] === null ? [] : [{ routeId: `tpe:R${r}`, direction: 0 as const, stopId: `tpe:S${r}${s}`, busId: bus, t: T0 + mins[i]! * 60 }],
  );

describe('buildTrips', () => {
  it('fills unobserved positions between observed ones and cuts a bus that starts over into two trips', () => {
    const passes = [...run('1', 'b1', 'ABCDE', [5, 10, null, 20, 25]), ...run('1', 'b1', 'ABCDE', [60, 65, 70, 75, 80])];
    const { trips, unmatched } = buildTrips(NET, passes);
    expect(unmatched).toBe(0);
    expect(trips).toHaveLength(2);
    expect(trips[0]!.at[2]).toBeCloseTo(T0 + 15 * 60, 0); // C, halfway between B and D
    expect(trips[0]!.observed).toBe(4);
  });
  it('drops a stray pass far ahead of the bus instead of cutting the trip at it', () => {
    // At B at 10:10, a stray match at E 15 s later (4.8 km), then the bus carries on to C, D, E.
    const passes = [...run('1', 'b1', 'AB', [5, 10]), { ...run('1', 'b1', 'E', [10.25])[0]! }, ...run('1', 'b1', 'CDE', [15, 20, 25])];
    const { trips, implausible } = buildTrips(NET, passes);
    expect(implausible).toBe(1);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.at[4]).toBe(T0 + 25 * 60);
    expect(trips[0]!.observed).toBe(5);
  });
  it('extends a trip first seen at the second stop back to the first', () => {
    const { trips } = buildTrips(NET, run('1', 'b1', 'BCDE', [10, 15, 20, 25]));
    expect(trips[0]!.first).toBe(0);
    expect(trips[0]!.at[0]).toBeCloseTo(T0 + 10 * 60 - (NET.patterns[0]!.at[1]! - NET.patterns[0]!.at[0]!), 3);
    expect(buildTrips(NET, run('1', 'b2', 'DE', [20, 25])).trips).toHaveLength(0); // too few passes either way
  });
  it('drops a pass two town stops on in far less time than the planner estimates', () => {
    // Q at 10:02, S 40 s later (1 km: under 25 m/s, but far under the estimate), then R, S, T as normal.
    const passes = [...run('3', 'b1', 'PQ', [0, 2]), ...run('3', 'b1', 'S', [2 + 40 / 60]), ...run('3', 'b1', 'RST', [4, 6, 8])];
    const { trips, implausible } = buildTrips(NET, passes);
    expect(implausible).toBe(1);
    expect(trips).toHaveLength(1);
  });
  it('keeps a fast run between widely spaced stops (a freeway)', () => {
    // B to D, 3.2 km in 2.5 min (21 m/s): a quarter of the town estimate, but plausible with stops 1.6 km apart.
    const { implausible } = buildTrips(NET, [...run('1', 'b1', 'AB', [5, 10]), ...run('1', 'b1', 'DE', [12.5, 15])]);
    expect(implausible).toBe(0);
  });
  it('drops a stray pass behind the bus when its next pass carries on', () => {
    // At D at 10:20, a stray match at A at 10:21, then E at 10:25: one trip A–E, the stray counted.
    const passes = [...run('1', 'b1', 'ABCD', [5, 10, 15, 20]), ...run('1', 'b1', 'A', [21]), ...run('1', 'b1', 'E', [25])];
    const { trips, implausible } = buildTrips(NET, passes);
    expect(implausible).toBe(1);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.last).toBe(4);
  });
  it('counts passes on routes the network does not know', () => {
    expect(buildTrips(NET, [{ routeId: 'tpe:R9', direction: 0, stopId: 'tpe:S9A', busId: 'x', t: T0 }]).unmatched).toBe(1);
  });
});

describe('realize and the oracle', () => {
  const passes = [
    ...run('1', 'early', 'ABCDE', [1, 6, 11, 16, 21]),
    ...run('1', 'slow', 'ABCDE', [12, 22, 32, 42, 52]),
    ...run('2', 'n1', 'EFG', [55, 60, 65]),
    ...run('2', 'n2', 'EFG', [70, 75, 80]),
  ];
  const { trips } = buildTrips(NET, passes);
  const idx = new TripIndex(trips);
  const oracle = new OracleSearch(NET, trips);

  it('follows the plan on the first bus that really came, and finds the best possible arrival', () => {
    const p = plan(NET, { from: P('A'), to: P('G'), departAt: T0 * 1000 });
    const it = p.itineraries.find(i => i.transfers === 1)!;
    expect(it).toBeDefined();
    const r = realize(NET, idx, it);
    // The first bus reaches E at 10:21 and the next slow one at 10:52; either way route 2's first bus leaves E 10:55, G 11:05.
    expect(r.arriveAt).toBe((T0 + 65 * 60) * 1000);
    const o = oracle.search(P('A'), P('G'), T0 * 1000);
    expect(o.arriveAt).toBe((T0 + 65 * 60) * 1000);
    expect(o.rides).toBe(2);
    expect(o.routes).toEqual(['tpe:R1', 'tpe:R2']);
  });
  it('says when a route has no observed trips, or no bus came', () => {
    const p = plan(NET, { from: P('A'), to: P('E'), departAt: (T0 + 30 * 60) * 1000 });
    expect(realize(NET, idx, p.itineraries[0]!).failed).toBe('noBus');
    const none = new TripIndex([]);
    expect(realize(NET, none, p.itineraries[0]!).failed).toBe('unobserved');
  });
  it('needs the change buffer at a change, as the oracle does', () => {
    // Route 1 reaches E at 10:21; a route 2 bus leaves E 30 s later (too soon to change), the next at 10:55.
    const tight = buildTrips(NET, [
      ...run('1', 'r1', 'ABCDE', [1, 6, 11, 16, 21]),
      ...run('2', 'n0', 'EFG', [21.5, 26.5, 31.5]),
      ...run('2', 'n1', 'EFG', [55, 60, 65]),
    ]);
    const ti = new TripIndex(tight.trips);
    const it = plan(NET, { from: P('A'), to: P('G'), departAt: T0 * 1000 }).itineraries.find(i => i.transfers === 1)!;
    expect(realize(NET, ti, it).arriveAt).toBe((T0 + 65 * 60) * 1000);
    expect(new OracleSearch(NET, tight.trips).search(P('A'), P('G'), T0 * 1000).arriveAt).toBe((T0 + 65 * 60) * 1000);
  });
  it('limits the oracle to the rides the planner allows', () => {
    expect(oracle.search(P('A'), P('G'), T0 * 1000, 1).arriveAt).toBeUndefined();
  });
  it('gives the next observed bus as a live wait', () => {
    const w = observedWait(NET, idx)(NET.patterns[0]!, 0, T0 * 1000);
    expect(w).toEqual({ waitS: 60, source: 'live' });
    expect(observedWait(NET, idx)(NET.patterns[0]!, 0, (T0 + 2 * 60) * 1000)).toEqual({ waitS: 10 * 60, source: 'live' });
  });
  it('gives live waits as the phone board would at the moment it plans', () => {
    const p0 = NET.patterns[0]!;
    const at = T0 * 1000;
    expect(snapshotWait(NET, idx, at)(p0, 0, at)).toEqual({ waitS: 60, source: 'live', tight: true });
    // Reaching the stop after that bus: the one a headway behind it, as a headway wait.
    expect(snapshotWait(NET, idx, at)(p0, 0, at + 2 * 60_000)).toMatchObject({ waitS: 9 * 60, source: 'headway' });
    // No row for a stop the phone did not ask about.
    expect(snapshotWait(NET, idx, at, new Set([p0.stops[1]!]))(p0, 0, at)).toEqual(headwayWait(p0, 0, at));
  });
  it('summarizes promise and regret', () => {
    const departAt = T0 * 1000;
    const r = replayCase(
      NET,
      idx,
      oracle,
      { id: 'a-g', departAt, plan: plan(NET, { from: P('A'), to: P('G'), departAt }) },
      {
        from: P('A'),
        to: P('G'),
      },
    );
    const s = summarize([r]);
    expect(s.realized).toBe(1);
    expect(s.regretMin.p50).toBe(0);
    expect(s.missed).toBe(0);
  });
});

describe('hopStats', () => {
  it('compares observed ride times with the planner estimate', () => {
    // Every ride takes twice the estimate, the first one too.
    const est = NET.patterns[0]!.at;
    const passes = run(
      '1',
      'b',
      'ABCDE',
      [...est].map(s => (2 * s) / 60),
    );
    const s = hopStats(NET, buildTrips(NET, passes).trips);
    expect(s.all.n).toBe(4);
    expect(s.all.p50).toBeCloseTo(2, 0);
  });
});

describe('parsePasses', () => {
  it('skips rows with no time and a byte-order mark', () => {
    expect(parsePasses('\uFEFFroute,dir,stop,bus,t\ntpe:R1,0,tpe:S1A,b,1765850400\ntpe:R1,0,tpe:S1B,b,\n')).toHaveLength(1);
  });
  it('reads the observatory export', () => {
    expect(parsePasses('route,dir,stop,bus,t\ntpe:R1,0,tpe:S1A,tp:123-AB,1765850400\n')).toEqual([
      { routeId: 'tpe:R1', direction: 0, stopId: 'tpe:S1A', busId: 'tp:123-AB', t: 1765850400 },
    ]);
  });
});

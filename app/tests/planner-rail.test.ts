// core/planner/rail: the MRT in the one router. A small synthetic metro (two lines meeting at one interchange, a short-turn service
// sharing the track, exits, first and last trains) joined to a small bus network checks rail access and egress through exits, the
// headway wait and shared-track frequency, the last-train cutoff and the first-train wait, line changes and bus–rail transfers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMetroNetwork, type MetroNetwork } from '../src/core/metro';
import { timedNetwork } from '../src/core/planner/ride-times';
import { buildTransitNetwork, walkSeconds, withWalkTransfers } from '../src/core/planner/network';
import { allRail, PLATFORM_S, railExitLabel, railPath, railServiceTime, railWait } from '../src/core/planner/rail';
import {
  plan,
  RAIL_KEEP_S,
  stationExits,
  type BusLeg,
  type Itinerary,
  type Leg,
  type PlannerWalks,
  type RailLeg,
  type WalkLeg,
} from '../src/core/planner/router';
import { headwayWait } from '../src/core/planner/timing';
import { railTrips } from '../scripts/planner-replay';
import { fareLegs, itineraryFare } from '../src/core/planner/fares';
import { fareRegistry } from '../src/core/fares/engine';
import { metroFareScheme } from '../src/core/fares/metro';
import { DEFAULT_RIDER } from '../src/core/fares/types';
import {
  fareQuote,
  fareRowText,
  fareSummaryText,
  optionLines,
  optionRow,
  optionSteps,
  presentPlan,
  rideOf,
  rideSpoken,
} from '../src/features/plan/model';
import { WalkNow } from '../src/core/trip/walk-now';
import { remainingLegs, startTrip, stopsLeft, tripFix, tripTarget, type TripState } from '../src/core/trip/trip';
import { tripView } from '../src/features/trip/model';
import { tripSheetHtml } from '../src/features/trip/view';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const LAT0 = 25,
  LON0 = 121.5;
/** Metres east and north of (LAT0, LON0). */
const at = (x: number, y: number) => ({ lat: LAT0 + y / 111_195, lon: LON0 + x / (111_195 * Math.cos((LAT0 * Math.PI) / 180)) });
const ll = (x: number, y: number) => {
  const p = at(x, y);
  return [p.lon, p.lat] as const;
};
const taipei = (iso: string) => Date.parse(`${iso}+08:00`);
/** A Wednesday. */
const WED_10 = taipei('2026-12-16T10:00');

// R runs east underground along y = 0 (R1 … R5, 1 km apart); its short turn R-2 runs R1 → R3 only. G runs north, elevated, along
// x = 2000 and meets R at R3 / G2 (one complex: a 4-minute change). R1 has exit 1 at 300 m north of it; R5 exit 2 at 300 m south.
const R = ['R1', 'R2', 'R3', 'R4', 'R5'];
const G = ['G1', 'G2', 'G3', 'G4'];
const RUN = 120,
  DWELL = 30;
function metroJson(opts: { rLast?: number } = {}) {
  const st = (id: string, complex: string, x: number, y: number, line: string) => [
    id,
    complex,
    `${id}站`,
    `${id} Station`,
    ...ll(x, y),
    [line],
  ];
  const flat = (pts: (readonly [number, number])[]) => pts.flatMap(p => [p[0], p[1]]);
  const rPts = R.map((_, i) => ll(i * 1000, 0));
  const gPts = G.map((_, i) => ll(2000, (i - 1) * 1500));
  const all = 255;
  const day = [[300, 1500, 8, 8]];
  const last = opts.rLast ?? 1440;
  return {
    version: 1,
    lines: [
      ['R', '淡水信義線', 'Red', '#E3002C', 'TRTC'],
      ['G', '松山新店線', 'Green', '#008659', 'TRTC'],
      ['Y', '環狀線', 'Circular', '#FEDB00', 'NTMC'],
    ],
    stations: [
      ...R.map((id, i) => st(id, id === 'R3' ? 'G2' : id, i * 1000, 0, 'R')),
      ...G.map((id, i) => st(id, id === 'G2' ? 'G2' : id, 2000, (i - 1) * 1500, 'G')),
    ],
    shapes: [
      ['R', R, [0, 1, 2, 3, 4], flat(rPts)],
      ['G', G, [0, 1, 2, 3], flat(gPts)],
    ],
    patterns: [
      ['R-1:0', 'R', 0, 'n', R, R.slice(1).map(() => RUN), R.map((_, i) => (i === 0 || i === R.length - 1 ? 0 : DWELL))],
      ['R-2:0', 'R', 0, 'n', R.slice(0, 3), [RUN, RUN], [0, DWELL, 0]],
      ['G-1:0', 'G', 0, 'n', G, G.slice(1).map(() => RUN), G.map((_, i) => (i === 0 || i === G.length - 1 ? 0 : DWELL))],
    ],
    headways: [
      ['R-1:0', all, day],
      ['R-2:0', all, day],
      ['G-1:0', all, [[300, 1500, 6, 6]]],
    ],
    firstLast: [
      ...R.slice(0, 4).map(s => [s, 'R5', all, 360, last]),
      ...R.slice(0, 2).map(s => [s, 'R3', all, 360, last]),
      ...G.slice(0, 3).map(s => [s, 'G4', all, 360, 1440]),
    ],
    transfers: [
      ['R3', 'G2', 4, 0, 0],
      ['G2', 'R3', 4, 0, 0],
    ],
    exits: [
      ['R1', 'R1-E1', ...ll(0, 300), 0],
      ['R5', '2', ...ll(4000, -300), 1],
    ],
  };
}
const metro = (o?: { rLast?: number }) => parseMetroNetwork(metroJson(o)) as MetroNetwork;

// Buses: B runs north from beside R5 (a bus–rail change by walking); C runs along y = 2000 from x = 0 to x = 4000 (no rail there).
const ALL_DAY: RouteService = { first: '05:30', last: '23:00', peakHeadway: '0408', offPeakHeadway: '1010', note: null };
function busIndex(extra: { stops?: Record<string, [number, number]>; routes?: Record<string, string[]> } = {}): StaticIndex {
  const stops: Record<string, [number, number]> = {
    ...extra.stops,
    B0: [4100, 0],
    B1: [4100, 1500],
    B2: [4100, 3000],
    C0: [0, 2000],
    C1: [2000, 2000],
    C2: [4000, 2000],
  };
  const routes: Record<string, string[]> = { B: ['B0', 'B1', 'B2'], C: ['C0', 'C1', 'C2'], ...extra.routes };
  const locations: Record<string, StopLocation> = {};
  for (const [id, [x, y]] of Object.entries(stops))
    locations[`tpe:${id}`] = { id: `tpe:${id}`, name: id, address: '', bearing: '', ...at(x, y) };
  const sequences: Record<string, RouteVisit[]> = {};
  const visitsByLocation: Record<string, RouteVisit[]> = {};
  for (const [id, ss] of Object.entries(routes)) {
    const routeId = `tpe:${id}`;
    sequences[`${routeId}:0`] = ss.map((s, i) => {
      const v: RouteVisit = { routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId: `tpe:${s}`, name: s };
      (visitsByLocation[v.locationId] ??= []).push(v);
      return v;
    });
  }
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: Object.fromEntries(
      Object.keys(routes).map(id => [
        `tpe:${id}`,
        { id: `tpe:${id}`, name: id, departure: '', destination: '', operator: '', service: { 0: ALL_DAY } },
      ]),
    ),
    sequences,
    visitsByLocation,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}
const INDEX = busIndex();
const NET = buildTransitNetwork(INDEX, metro());
const rails = (legs: readonly Leg[]) => legs.filter((l): l is RailLeg => l.kind === 'rail');
const railPattern = (id: string) => NET.patterns.find(p => p.routeId === `metro:${id}`)!;

describe('rail in the network', () => {
  it('adds stations as stops and services as patterns, with running and dwell times', () => {
    expect(NET.ids).toContain('metro:R1');
    const p = railPattern('R-1:0');
    expect(p.rail?.line).toBe('R');
    // R1 → R5: four runs and three dwells.
    expect(p.at[4]).toBe(4 * RUN + 3 * DWELL);
    expect(NET.rail!.platformS[NET.indexOf.get('metro:R1')!]).toBe(PLATFORM_S.underground);
    expect(NET.rail!.platformS[NET.indexOf.get('metro:G3')!]).toBe(PLATFORM_S.underground); // G is an underground line
  });

  it('labels exits as signed at the station', () => {
    expect(railExitLabel('R1-E1')).toBe('1');
    expect(railExitLabel('M8')).toBe('M8');
    expect(railExitLabel('0')).toBe('');
  });

  it('draws a ride along the track', () => {
    const p = railPattern('R-1:0').rail!;
    const path = railPath(NET.rail!, 'R', p.stations, 1, 3);
    expect(path).toHaveLength(3);
    expect(path[0]![0]).toBeCloseTo(ll(1000, 0)[0], 6);
    expect(path[2]![0]).toBeCloseTo(ll(3000, 0)[0], 6);
  });
});

describe('rail access and egress', () => {
  const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
  const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;

  it('walks to the nearest exit, then adds the street-to-platform allowance', () => {
    expect(it0).toBeDefined();
    const walk = it0.legs[0] as WalkLeg;
    const ride = rails(it0.legs)[0]!;
    expect(ride.from.exit).toBe('1');
    expect(ride.from.station?.zh).toBe('R1');
    expect(walk.platformS).toBe(PLATFORM_S.underground);
    // 100 m to the exit (not 400 m to the building) plus three minutes down to the platform.
    expect((walk.arriveAt - walk.departAt) / 1000).toBeCloseTo(walkSeconds(100) + PLATFORM_S.underground, 0);
  });

  it('gets out by the exit nearest the destination, platform allowance included', () => {
    const last = it0.legs.at(-1) as WalkLeg;
    expect(last.from.kind === 'stop' && last.from.exit).toBe('2');
    expect((last.arriveAt - last.departAt) / 1000).toBeCloseTo(walkSeconds(100) + PLATFORM_S.underground, 0);
  });

  it('is always a timetable wait, with the direction the train runs to', () => {
    const ride = rails(it0.legs)[0]!;
    expect(ride.wait).toBe('headway');
    expect(ride.toward.zh).toBe('R5');
    expect(ride.stops).toBe(4);
    expect(ride.path.length).toBeGreaterThan(1);
  });
});

describe('a trip end at a station', () => {
  const lastRail = (legs: readonly Leg[]) => legs.at(-1)?.kind === 'rail';
  const firstRail = (legs: readonly Leg[]) => legs[0]?.kind === 'rail';
  const railOnly = (p: ReturnType<typeof plan>) =>
    p.itineraries.find(it => rails(it.legs).length === 1 && !it.legs.some(l => l.kind === 'bus'))!;

  it("to the station's own point: the ride is the last leg, no walk and no platform time after it", () => {
    const it0 = railOnly(plan(NET, { from: at(0, 400), to: at(4000, 0), departAt: WED_10 }));
    expect(lastRail(it0.legs)).toBe(true);
    const ride = rails(it0.legs)[0]!;
    expect(ride.to.station?.zh).toBe('R5');
    expect(ride.to.exit).toBeUndefined();
    expect(it0.arriveAt).toBe(ride.arriveAt);
  });

  it('to a point by an exit (within AT_STATION_M): ends at the station, by that exit', () => {
    const it0 = railOnly(plan(NET, { from: at(0, 400), to: at(4000, -330), departAt: WED_10 }));
    expect(lastRail(it0.legs)).toBe(true);
    expect(rails(it0.legs)[0]!.to.exit).toBe('2');
  });

  it('to a station by its id: ends there wherever its point is', () => {
    const it0 = railOnly(plan(NET, { from: at(0, 400), to: { ...at(4000, -200), station: 'R5' }, departAt: WED_10 }));
    expect(lastRail(it0.legs)).toBe(true);
    expect(rails(it0.legs)[0]!.to.station?.zh).toBe('R5');
    // One row for getting off and arriving.
    const names = { origin: '起點', originYou: false, destination: 'R5站', destinationStation: true };
    const steps = optionSteps(it0, INDEX, 'zh-Hant', names);
    expect(steps.filter(s => s.kind === 'place' && s.role !== 'origin')).toEqual([
      expect.objectContaining({
        role: 'destination',
        name: 'R5站',
        aria: expect.stringMatching(/^在 R5站 下車，預計約 \d\d:\d\d 抵達。$/),
      }),
    ]);
    const en = optionSteps(it0, INDEX, 'en', { ...names, destination: 'R5 Station' }).at(-1)!;
    expect(en.aria).toMatch(/^Get off at R5 Station, arriving about \d\d:\d\d$/);
  });

  it("to a station by its id: its complex's station in the same building counts (no change of line to reach it)", () => {
    const p = plan(NET, { from: at(0, 400), to: { ...at(2000, 0), station: 'G2' }, departAt: WED_10 });
    const it0 = p.itineraries[0]!;
    expect(lastRail(it0.legs)).toBe(true);
    expect(rails(it0.legs)).toHaveLength(1);
    expect(rails(it0.legs)[0]!.to.station?.zh).toBe('R3');
  });

  it('from a station by its id: the ride is the first leg, leaving when the trip does', () => {
    const it0 = railOnly(plan(NET, { from: { ...at(0, 200), station: 'R1' }, to: at(4000, -400), departAt: WED_10 }));
    expect(firstRail(it0.legs)).toBe(true);
    const ride = rails(it0.legs)[0]!;
    expect(ride.from.station?.zh).toBe('R1');
    expect(ride.from.exit).toBeUndefined();
    expect(ride.readyAt).toBe(WED_10);
  });

  it('from a plain point at the station (a fix, a place): the rider still goes down to the platform', () => {
    for (const [from, exit] of [
      [at(0, 0), undefined],
      [at(0, 280), '1'],
    ] as const) {
      const it0 = railOnly(plan(NET, { from, to: at(4000, -400), departAt: WED_10 }));
      const walk = it0.legs[0] as WalkLeg;
      expect(walk.kind).toBe('walk');
      expect(walk.platformS).toBe(PLATFORM_S.underground);
      const ride = rails(it0.legs)[0]!;
      expect(ride.from.station?.zh).toBe('R1');
      expect(ride.from.exit).toBe(exit);
      expect(ride.readyAt).toBeGreaterThanOrEqual(WED_10 + PLATFORM_S.underground * 1000);
    }
  });

  it("台北車站 (metro.json): an exit counts only for its own station, not the complex's station 400 m off", () => {
    const real = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url)).toString('utf8')));
    const net = buildTransitNetwork(INDEX, real as MetroNetwork);
    const st = (id: string) => real!.stationById.get(id)!;
    // A plain point there (the exit row's own `station` would make it a station end).
    const exitAt = (station: string, exit: string) => {
      const e = real!.exits.find(x => x.station === station && x.exit === exit)!;
      return { lat: e.lat, lon: e.lon };
    };
    const endsAt = (p: ReturnType<typeof plan>) =>
      p.itineraries.map(it => it.legs.at(-1)).flatMap(l => (l && l.kind === 'rail' ? [l.to.locationId] : []));
    // By exit M4 (BL12/R10's, 21 m from them): from 三重 on the Airport line the ride to A1 still walks on; from 中山 the red line ends there.
    const m4 = exitAt('BL12', 'M4');
    expect(endsAt(plan(net, { from: st('A2'), to: m4, departAt: WED_10 }))).not.toContain('metro:A1');
    const red = plan(net, { from: st('R11'), to: m4, departAt: WED_10 }).itineraries[0]!;
    expect(red.legs.at(-1)?.kind).toBe('rail');
    expect((red.legs.at(-1) as RailLeg).to.locationId).toBe('metro:R10');
    expect((red.legs.at(-1) as RailLeg).to.exit).toBe('M4');
    // By A1's own exit: a red or blue line ride to BL12/R10 walks on.
    const a1 = exitAt('A1', 'A1-E2');
    const ends = endsAt(plan(net, { from: st('R11'), to: a1, departAt: WED_10 }));
    expect(ends).not.toContain('metro:R10');
    expect(ends).not.toContain('metro:BL12');
  });

  it('台北車站 chosen by name: a trip there ends at any of its platforms, one from there starts at its pin’s building', () => {
    const real = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url)).toString('utf8')));
    const net = buildTransitNetwork(INDEX, real);
    const end = (id: string, anyPlatform = false) => {
      const s = real!.stationById.get(id)!;
      return { lat: s.lat, lon: s.lon, station: id, ...(anyPlatform ? { anyPlatform } : {}) };
    };
    const named = end('BL12', true);
    const best = (from: ReturnType<typeof end>, to: ReturnType<typeof end>) =>
      plan(net, { from, to, departAt: WED_10 }).itineraries[0]!.legs.map(l =>
        l.kind === 'walk' ? 'walk' : `${stopOf(l.from)}>${stopOf(l.to)}`,
      );
    const stopOf = (e: { locationId: string }) => e.locationId.replace('metro:', '');
    // Red line, blue line and Airport MRT: off at their own platforms, no walk between the buildings 400 m apart.
    expect(best(end('R16'), named)).toEqual(['R16>R10']);
    expect(best(end('BL18'), named)).toEqual(['BL18>BL12']);
    expect(best(end('A8'), named)).toEqual(['A8>A1']);
    expect(best(named, end('R16'))).toEqual(['R10>R16']);
    // But no one starts at both: the way to the other building's train is walked, and the plan says so.
    expect(best(named, end('A12'))).toEqual(['walk', 'A1>A12']);
    expect(best(end('A8'), end('BL12'))).toEqual(['A8>A1', 'walk']);
    // And the trip there ends at an exit of any of them.
    const n = (e: Parameters<typeof stationExits>[1]) => stationExits(net, e).length;
    expect(n(end('BL12'))).toBeGreaterThan(0);
    expect(n(named)).toBe(n(end('BL12')) + n(end('A1')));
    // Each counts for the trains to its own building: while on one, the other building's exits are not the way out.
    const of = new Set(stationExits(net, named).map(e => e.of.join()));
    expect([...of].sort()).toEqual(['metro:A1', 'metro:BL12,metro:R10']);
  });
  it('新埔 by name on the Circular line: the steps say its own station there, 新埔民生', () => {
    const real = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url)).toString('utf8')));
    const net = buildTransitNetwork(INDEX, real);
    const s = (id: string) => real!.stationById.get(id)!;
    const to = { lat: s('BL08').lat, lon: s('BL08').lon, station: 'BL08', anyPlatform: true };
    const steps = (from: string) => {
      const it0 = plan(net, { from: { lat: s(from).lat, lon: s(from).lon, station: from }, to, departAt: WED_10 }).itineraries[0]!;
      const names = { origin: '', originYou: false, destination: '捷運新埔站', destinationStation: true };
      return optionSteps(it0, INDEX, 'zh-Hant', names).flatMap(x => (x.kind === 'place' && x.role !== 'origin' ? [x.name] : []));
    };
    expect(steps('Y12')).toEqual(['新埔民生', '捷運新埔站']);
    expect(steps('BL10')).toEqual(['捷運新埔站']);
  });
  it('a point farther than AT_STATION_M from the building and every exit still walks to the exit', () => {
    const it0 = railOnly(plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 }));
    expect(it0.legs.at(-1)?.kind).toBe('walk');
  });
});

describe('rail wait', () => {
  it('is half the headway', () => {
    const w = railWait(railPattern('R-1:0').rail!, 0, WED_10)!;
    expect(w.headwayS).toBe(8 * 60);
    expect(w.waitS).toBe(4 * 60);
    expect(w.source).toBe('headway');
  });

  it('combines services sharing the track: the short turn is boarded at both frequencies', () => {
    // R-2 (R1 → R3) runs within R-1 (R1 → R5): from R1 to R2 either train will do, one every 4 minutes.
    const w = railWait(railPattern('R-2:0').rail!, 0, WED_10)!;
    expect(w.headwayS).toBe(4 * 60);
    expect(w.waitS).toBe(2 * 60);
    // The longest wait stays this service's own.
    expect(w.maxS).toBe(8 * 60);
    // The router takes the shared frequency for a ride inside the shared stretch, and says the trains run to the farthest end.
    const p = plan(NET, { from: at(0, 0), to: at(1000, 0), departAt: WED_10 });
    const ride = rails(p.itineraries[0]!.legs)[0]!;
    expect(ride.headwayS).toBe(4 * 60);
    expect(ride.toward.zh).toBe('R5');
  });

  it('works out the service day: before 04:00 belongs to the day before', () => {
    expect(railServiceTime(taipei('2026-12-17T00:30')).minute).toBe(1470);
    expect(railServiceTime(taipei('2026-12-17T00:30')).dayBit).toBe(1 << 2); // still Wednesday
    expect(railServiceTime(WED_10)).toEqual({ dayBit: 1 << 2, minute: 600 });
  });

  it('is through headwayWait, for the router and the active trip alike', () => {
    expect(headwayWait(railPattern('R-1:0'), 0, WED_10)?.waitS).toBe(4 * 60);
  });
});

describe('first and last trains', () => {
  it('offers no train after the last one towards that end', () => {
    const late = taipei('2026-12-17T00:10');
    expect(railWait(railPattern('R-1:0').rail!, 0, late)).toBeNull();
    const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: late });
    expect(p.itineraries.some(it => rails(it.legs).length)).toBe(false);
  });

  it('a last train earlier in the evening cuts off sooner', () => {
    const net = buildTransitNetwork(INDEX, metro({ rLast: 22 * 60 }));
    const p = plan(net, { from: at(0, 400), to: at(4000, -400), departAt: taipei('2026-12-16T22:10') });
    expect(p.itineraries.some(it => rails(it.legs).some(l => l.line === 'R'))).toBe(false);
  });

  it('before the first train, waits for it (no frequency to show)', () => {
    const w = railWait(railPattern('R-1:0').rail!, 0, taipei('2026-12-16T05:40'))!;
    expect(w.waitS).toBe(20 * 60);
    expect(w.headwayS).toBeUndefined();
    // Too far off: no train to plan with.
    expect(railWait(railPattern('R-1:0').rail!, 0, taipei('2026-12-16T04:30'))).toBeNull();
  });

  it('there is no train from the end of the line', () => {
    expect(railWait(railPattern('R-1:0').rail!, 4, WED_10)).toBeNull();
  });
});

describe('line changes', () => {
  const p = plan(NET, { from: at(0, 0), to: at(2000, 3000), departAt: WED_10 });
  const it0 = p.itineraries.find(it => rails(it.legs).length === 2)!;

  it('change inside the station by its published minutes, with no extra buffer', () => {
    expect(it0).toBeDefined();
    const [r, g] = rails(it0.legs);
    expect(r!.line).toBe('R');
    expect(g!.line).toBe('G');
    const change = it0.legs[it0.legs.indexOf(r!) + 1] as WalkLeg;
    expect(change.kind).toBe('walk');
    expect(change.change).toEqual({ estimated: false, throughGates: false });
    expect((change.arriveAt - change.departAt) / 1000).toBe(4 * 60);
    // The next train's wait starts when the change ends.
    expect(g!.readyAt).toBe(change.arriveAt);
    expect(it0.transfers).toBe(1);
  });

  it('shows as one station with the change block in the steps', () => {
    const steps = optionSteps(it0, INDEX, 'zh-Hant', { origin: '起點', originYou: false, destination: '終點' });
    const second = steps.filter(s => s.kind === 'ride')[1]!;
    expect(second.kind === 'ride' && second.change?.station).toBe(true);
    expect(second.kind === 'ride' && second.change?.walk?.min).toBe(4);
    expect(second.kind === 'ride' && second.ride.rail?.toward).toBe('G4');
    expect(second.kind === 'ride' && second.ride.when).toEqual({ kind: 'every', min: 6 });
    expect(second.kind === 'ride' && second.aria).toMatch(/G2 站內換車/);
  });
});

describe('bus and rail together', () => {
  it('changes between a train and a bus by walking, out through the station', () => {
    const p = plan(NET, { from: at(0, 0), to: at(4100, 3000), departAt: WED_10 });
    const mixed = p.itineraries.find(it => rails(it.legs).length && it.legs.some(l => l.kind === 'bus'));
    expect(mixed).toBeDefined();
    const i = mixed!.legs.findIndex(l => l.kind === 'rail');
    const walk = mixed!.legs[i + 1] as WalkLeg;
    expect(walk.kind).toBe('walk');
    expect(walk.platformS).toBe(PLATFORM_S.underground);
    expect(walk.change).toBeUndefined();
    // The fare: two rides, the train a metro ride (priced by the MRT tables when they are loaded).
    expect(fareLegs(NET, mixed!).map(l => l.mode)).toEqual(['metro', 'bus']);
  });

  it('a short trip along a bus route stays on the bus', () => {
    const p = plan(NET, { from: at(0, 2000), to: at(2000, 2000), departAt: WED_10 });
    const soonest = [...p.itineraries].sort((a, b) => a.arriveAt - b.arriveAt)[0]!;
    expect(rails(soonest.legs)).toHaveLength(0);
  });
});

describe('the plan sheet', () => {
  const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
  const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;

  it('shows a train as its line disc with a timetable frequency, never live', () => {
    const row = optionRow(it0, INDEX, 'zh-Hant');
    const ride = row.seq.find(s => s.kind === 'ride');
    expect(ride?.kind === 'ride' && ride.ride.routes).toEqual(['R']);
    expect(ride?.kind === 'ride' && ride.ride.rail?.colour).toBe('#E3002C');
    expect(ride?.kind === 'ride' && ride.ride.when?.kind).toBe('every');
    expect(row.aria).toMatch(/捷運 R 線往 R5/);
  });

  it('names stations and their exits in the steps', () => {
    const steps = optionSteps(it0, INDEX, 'en', { origin: 'Start', originYou: true, destination: 'End' });
    const ride = steps.find(s => s.kind === 'ride')!;
    expect(ride.kind === 'ride' && ride.fromStopName).toBe('R1');
    expect(ride.kind === 'ride' && ride.fromExit).toBe('1');
    const alight = steps.find(s => s.kind === 'place' && s.role === 'alight')!;
    expect(alight.kind === 'place' && alight.exit).toBe('2');
    expect(alight.kind === 'place' && alight.colour).toBe('#E3002C');
  });

  it('draws the ride in the line colour and the walks to the exits', () => {
    const lines = optionLines(it0, INDEX, () => undefined);
    const train = lines.find(l => l.colour);
    expect(train?.colour).toBe('#E3002C');
    const first = lines[0]!;
    expect(first.points[1]![1]).toBeCloseTo(at(0, 300).lat, 6);
  });
});

describe('the active trip on a train', () => {
  const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
  const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
  const dest = { name: 'End', ...at(4000, -400) };
  const fix = (x: number, y: number, t: number) => ({ ...at(x, y), at: WED_10 + t * 1000, accuracy: 10 });

  it('walks to the exit, waits in the station, then rides from the plan once a fix is away from it', () => {
    let s = startTrip(dest, it0, fix(0, 400, 0));
    expect(s.stage).toBe('walk');
    expect(tripTarget(s).lat).toBeCloseTo(at(0, 300).lat, 6); // the exit, not the building
    s = tripFix(s, fix(0, 305, 90), NET);
    expect(s.stage).toBe('wait');
    // Underground: the next fix comes up the line.
    s = tripFix(s, fix(2000, 0, 400), NET);
    expect(s.stage).toBe('ride');
    expect(s.onBus?.routeId).toBe(rails(it0.legs)[0]!.routeId);
  });

  it('shows the disc, the direction and a static count, no live rows', () => {
    let s = startTrip(dest, it0, fix(0, 305, 0));
    let v = tripView(s, [], INDEX, 'zh-Hant');
    expect(v.now.kind).toBe('wait');
    expect(v.now.kind === 'wait' && v.now.train?.toward).toBe('往 R5');
    expect(v.now.kind === 'wait' && v.now.train?.every).toBe('每 8 分');
    expect(tripSheetHtml(v, 'zh-Hant')).toContain('tp-disc');
    s = tripFix(s, fix(1000, 0, 300), NET);
    v = tripView(s, [], INDEX, 'zh-Hant');
    expect(v.now.kind).toBe('ride');
    if (v.now.kind !== 'ride') return;
    expect(v.now.badge).toBeNull();
    expect(v.now.train?.line).toBe('R');
    expect(v.now.exit).toBe('2');
    expect(v.now.strip).not.toContain('here');
    expect(tripSheetHtml(v, 'zh-Hant')).not.toContain('tp-live');
  });

  it('gets off near the get-off exit', () => {
    let s = startTrip(dest, it0, fix(0, 305, 0));
    s = tripFix(s, fix(2000, 0, 300), NET);
    // Up at the exit, then walking on (a fix every 20 s, slow for 45 s and more).
    for (let k = 0; k <= 4; k++) s = tripFix(s, fix(4000, -290 - k * 10, 900 + k * 20), NET);
    expect(s.stage).toBe('finalWalk');
  });
});

describe('the active trip to a station', () => {
  // R5: its building at y = 0, exit 2 300 m south of it, exit 3 200 m north.
  const json = metroJson();
  json.exits.push(['R5', '3', ...ll(4000, 200), 0]);
  const net = buildTransitNetwork(INDEX, parseMetroNetwork(json) as MetroNetwork);
  const to = { ...at(4000, 0), station: 'R5' };
  const fix = (x: number, y: number, t: number) => ({ ...at(x, y), at: WED_10 + t * 1000, accuracy: 10 });
  const dest = { name: 'R5 Station', ...to, exits: stationExits(net, to) };
  const it0 = plan(net, { from: at(0, 400), to, departAt: WED_10 }).itineraries.find(it => rails(it.legs).length === 1)!;
  const riding = () => tripFix(startTrip(dest, it0, fix(0, 305, 0)), fix(2000, 0, 300), net);

  it('knows the exits of its station, and only those', () => {
    expect(dest.exits.map(e => e.lat)).toEqual([at(0, -300).lat, at(0, 200).lat]);
    expect(stationExits(net, at(4000, -400))).toEqual([]);
  });
  it('is over once the rider is off the train and out of any exit, not sent back to the middle of the station', () => {
    for (const [exitY, step] of [
      [-300, -10],
      [200, 10],
    ] as const) {
      let s = riding();
      expect(s.stage).toBe('ride');
      const seen: string[] = [];
      for (let k = 0; k <= 4; k++) {
        s = tripFix(s, fix(4000, exitY + k * step, 900 + k * 20), net);
        seen.push(s.stage);
      }
      expect(s.stage).toBe('arrived');
      expect(seen).not.toContain('finalWalk');
      expect(remainingLegs(s)).toEqual([]);
    }
  });
  it('is not over while the train is still moving past an exit', () => {
    let s = riding();
    for (let k = 0; k <= 6; k++) s = tripFix(s, fix(3700 + k * 60, 0, 900 + k * 5), net);
    expect(['ride', 'getOff']).toContain(s.stage);
  });
  // A third exit, beside the track 170 m before the platforms: where a train held short of the station stands.
  const early = { ...dest, exits: [...dest.exits, at(3830, 20)] };
  /** A train up to x = 3830 with a fix every 5 s, held there for `holdS`. */
  const held = (start: TripState, holdS: number) => {
    let s = tripFix(start, fix(2000, 0, 300), net);
    let t = 400;
    for (let x = 3130; x <= 3830; x += 70) s = tripFix(s, fix(x, 0, (t += 5)), net);
    for (let k = 0; k < holdS / 5; k++) s = tripFix(s, fix(3830 + (k % 2) * 3, 0, (t += 5)), net);
    return { s, t };
  };
  it('is not over on a train held beside an exit, short of the station; it is once that train is in and the rider off it', () => {
    let { s, t } = held(startTrip(early, it0, fix(0, 305, 0)), 240);
    expect(['ride', 'getOff']).toContain(s.stage);
    for (const x of [3890, 3950, 4000]) s = tripFix(s, fix(x, 0, (t += 5)), net);
    expect(['ride', 'getOff']).toContain(s.stage);
    for (let k = 0; k < 11; k++) s = tripFix(s, fix(4000, k * 5, (t += 5)), net);
    expect(s.stage).toBe('arrived');
  });
  it('is over for a rider who walked to that exit and stands there', () => {
    let { s, t } = held(startTrip(early, it0, fix(0, 305, 0)), 20);
    for (let x = 3830; x >= 3770; x -= 6) s = tripFix(s, fix(x, 20, (t += 5)), net);
    expect(s.stage).toBe('arrived');
  });
  it('is over for a rider who comes up at an exit after no fix below ground and stands still', () => {
    let s = startTrip(dest, it0, fix(0, 305, 0));
    for (let k = 0; k <= 10; k++) s = tripFix(s, fix(4000, 200 + (k % 2) * 3, 900 + k * 5), net);
    expect(s.stage).toBe('arrived');
  });
  it('is over too when the first fix above ground is a poor one, or there was none before it', () => {
    const settle = (start: TripState) => {
      let s = start;
      [90, 60, 30, 10, 0, 3, 0, 3, 0, 3, 0, 3, 0, 3].forEach((off, k) => (s = tripFix(s, fix(4000 + off, 200, 900 + k * 5), net)));
      return s.stage;
    };
    expect(settle(startTrip(dest, it0, fix(0, 305, 0)))).toBe('arrived');
    expect(settle(startTrip(dest, it0, null))).toBe('arrived');
  });
  it('up at an exit with a poor first fix, then waiting at a bus stop beside it: the bus is next', () => {
    const rail = rails(it0.legs)[0]!;
    const bus = { ...rail, kind: 'bus', routeId: 'b', from: { ...rail.to, ...at(4000, 215) }, to: { ...rail.to, ...at(4000, 3000) } };
    const legs = [{ ...rail, to: { ...rail.to, exitAt: at(4000, 200) } }, bus] as Itinerary['legs'];
    let s = startTrip({ name: 'End', ...at(4000, 3050) }, { ...it0, legs }, fix(0, 305, 0));
    s = tripFix(s, fix(4080, 200, 900), null);
    for (let k = 1; k <= 14; k++) s = tripFix(s, fix(4000, 200 + (k % 2) * 3, 900 + k * 5), null);
    expect([s.stage, s.bus]).toEqual(['wait', 1]);
  });
  it('a trip that walks on by an exit beside the track does not leave a train held there either', () => {
    const walksOn = plan(net, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 }).itineraries.find(
      it => rails(it.legs).length === 1,
    )!;
    const legs = walksOn.legs.map(l => (l.kind === 'rail' ? { ...l, to: { ...l.to, exitAt: at(3830, 20) } } : l));
    const { s } = held(startTrip({ name: 'End', ...at(4000, -400) }, { ...walksOn, legs }, fix(0, 305, 0)), 240);
    expect(['ride', 'getOff']).toContain(s.stage);
  });
  it('off the train somewhere else: the walk goes to the nearest exit, and ends there', () => {
    let s = riding();
    for (let k = 0; k <= 8; k++) s = tripFix(s, fix(3000, 600 + k * 20, 900 + k * 20), net);
    expect(s.stage).toBe('finalWalk');
    expect(tripTarget(s).lat).toBeCloseTo(at(0, 200).lat, 6);
    s = tripFix(s, fix(4000, 230, 2000), net);
    expect(s.stage).toBe('arrived');
  });
  it('a trip to a place beyond the station still walks there', () => {
    const beyond = plan(net, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 }).itineraries.find(
      it => rails(it.legs).length === 1,
    )!;
    let s = tripFix(startTrip({ name: 'End', ...at(4000, -400) }, beyond, fix(0, 305, 0)), fix(2000, 0, 300), net);
    for (let k = 0; k <= 3; k++) s = tripFix(s, fix(4000, -290 - k * 10, 900 + k * 20), net);
    expect(s.stage).toBe('finalWalk');
  });
});

describe('the walk to a train, from where the rider is', () => {
  const it0 = plan(NET, { from: at(0, 1000), to: at(4000, -400), departAt: WED_10 }).itineraries.find(it => rails(it.legs).length === 1)!;
  const walk = (y: number) => {
    const s = startTrip({ name: 'End', ...at(4000, -400) }, it0, { ...at(0, y), at: WED_10, accuracy: 10 });
    expect(s.stage).toBe('walk');
    return s;
  };
  const shown = (s: ReturnType<typeof walk>, walks?: PlannerWalks) => {
    const from = new WalkNow().of(s, walks, NET);
    const steps = optionSteps(from.itinerary, INDEX, 'en', { origin: 'You', originYou: true, destination: 'End' });
    const { now } = tripView(from, [], INDEX, 'en', { now: WED_10, steps });
    if (now.kind !== 'walk') throw new Error(now.kind);
    const step = steps.find(x => x.kind === 'walk')!;
    return { distance: now.distance, minutes: now.minutes, step: step.kind === 'walk' ? step.min : null };
  };
  it('one time in "now" and in the first step, the way down to the platform in it', () => {
    const a = shown(walk(1000)); // where the plan starts
    expect(a.minutes).toBe(`~${a.step} min to the platform`);
    const b = shown(walk(600)); // 300 m from the exit
    expect(b.distance).toBe('~300 m');
    expect(b.minutes).toBe(`~${b.step} min to the platform`);
    expect(b.step).toBe(Math.round((walkSeconds(300) + PLATFORM_S.underground) / 60));
  });
  it('from a station: the way down is still in it', () => {
    const from = plan(NET, { from: { ...at(0, 0), station: 'R1' }, to: at(4000, -400), departAt: WED_10 }).itineraries.find(
      it => it.legs[0]!.kind === 'rail',
    )!;
    const s = startTrip({ name: 'End', ...at(4000, -400) }, from, { ...at(0, 110), at: WED_10, accuracy: 10 });
    const { now } = tripView(new WalkNow().of(s, undefined, NET), [], INDEX, 'en');
    const min = Math.round((walkSeconds(110) + PLATFORM_S.underground) / 60);
    expect(now.kind === 'walk' && now.minutes).toBe(`~${min} min to the platform`);
  });
  it('off a train to a bus: only the walk left, no platform', () => {
    const p = plan(NET, { from: at(0, 400), to: at(4100, 3000), departAt: WED_10 });
    const it1 = p.itineraries.find(it => it.legs.some((l, i) => l.kind === 'bus' && it.legs[i - 2]?.kind === 'rail'))!;
    const bus = it1.legs.findIndex(l => l.kind === 'bus');
    const planned = it1.legs[bus - 1] as WalkLeg;
    expect(planned.platformS).toBeGreaterThan(0);
    const s = { ...startTrip({ name: 'End', ...at(4100, 3000) }, it1, null), bus };
    const minutes = (x: typeof s) => {
      const { now } = tripView(new WalkNow().of(x, undefined, NET), [], INDEX, 'en');
      return now.kind === 'walk' ? now.minutes : now.kind;
    };
    const to = (it1.legs[bus] as BusLeg).from;
    expect(minutes({ ...s, last: { lat: to.lat - 100 / 111_195, lon: to.lon, at: WED_10 } })).toBe(
      `~${Math.round(walkSeconds(100) / 60)} min`,
    );
    expect(minutes(s)).not.toContain('platform');
  });
  it('along the walking map when it is there, for both', () => {
    const asked: number[] = [];
    const provider = {
      reachTimes: () => ({ target: [], s: [], walkOf: () => null as never }),
      walk: () => {
        asked.push(1);
        return { s: 480, m: 600, source: 'routed' as const, uncertaintyS: 60 };
      },
    };
    const walks: PlannerWalks = { targets: null, provider };
    const a = shown(walk(600), walks);
    expect(a.distance).toBe('~600 m');
    expect(a.step).toBe(Math.round((480 + PLATFORM_S.underground) / 60));
    expect(a.minutes).toBe(`~${a.step} min to the platform`);
    // Asked again only once the rider has moved on.
    const w = new WalkNow();
    asked.length = 0;
    const s = walk(600);
    w.of(s, walks, NET);
    w.of({ ...s, last: { ...at(0, 595), at: WED_10 + 5000 } }, walks, NET);
    expect(asked).toHaveLength(1);
    w.of({ ...s, last: { ...at(0, 580), at: WED_10 + 9000 } }, walks, NET);
    expect(asked).toHaveLength(2);
  });
});

describe('the active trip across trains', () => {
  const fix = (x: number, y: number, t: number, accuracy = 10) => ({ ...at(x, y), at: WED_10 + t * 1000, accuracy });

  it('moves on to the next train after a change inside the station, with no fix there', () => {
    const p = plan(NET, { from: at(0, 0), to: at(2000, 3000), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 2)!;
    const [r, g] = rails(it0.legs);
    let s = startTrip({ name: 'End', ...at(2000, 3000) }, it0, fix(0, 5, 0));
    s = tripFix(s, fix(1000, 0, 300), NET);
    expect(s.stage).toBe('getOff'); // R2: one stop before the change
    expect(s.onBus?.routeId).toBe(r!.routeId);
    // Underground through the change at R3 / G2; the next fix is up the green line at G3.
    s = tripFix(s, fix(2000, 1500, 900), NET);
    expect(s.stage === 'ride' || s.stage === 'getOff').toBe(true);
    expect(s.onBus?.routeId).toBe(g!.routeId);
    expect(it0.legs[s.bus]).toBe(g);
    expect(stopsLeft(s)).toBe(1);
  });

  it('a near fix at the change station does not jump ahead', () => {
    const p = plan(NET, { from: at(0, 0), to: at(2000, 3000), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 2)!;
    const [r] = rails(it0.legs);
    let s = startTrip({ name: 'End', ...at(2000, 3000) }, it0, fix(0, 5, 0));
    s = tripFix(s, fix(1000, 0, 300), NET);
    s = tripFix(s, fix(2000, 20, 600), NET);
    expect(s.onBus?.routeId).toBe(r!.routeId);
  });

  it('one stray fix from the platform is not a ride; two in a row are', () => {
    const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
    let s = startTrip({ name: 'End', ...at(4000, -400) }, it0, fix(0, 305, 0));
    expect(s.stage).toBe('wait');
    s = tripFix(s, fix(400, 300, 30, 40), NET); // a cell fix, off the station
    expect(s.stage).toBe('wait');
    s = tripFix(s, fix(0, 300, 60), NET); // back at the station: the stray is forgotten
    s = tripFix(s, fix(400, 300, 90, 40), NET);
    expect(s.stage).toBe('wait');
    s = tripFix(s, fix(600, 100, 120, 30), NET);
    expect(s.stage).toBe('ride');
  });

  it('a fix at vehicle speed is not taken as a bus at a station', () => {
    const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
    let s = startTrip({ name: 'End', ...at(4000, -400) }, it0, fix(0, 305, 0));
    // A taxi past the exit: fast, away, but a single fix and not along the line.
    s = tripFix(s, fix(0, 700, 20, 10), NET);
    expect(s.stage).toBe('wait');
    expect(s.onBus).toBeNull();
  });
});

describe('step 4 review fixes', () => {
  it('reports the walk to the exit, not to the station point', () => {
    const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
    const first = it0.legs[0] as WalkLeg;
    expect(first.straightM).toBeGreaterThan(90);
    expect(first.straightM).toBeLessThan(110);
    const last = it0.legs.at(-1) as WalkLeg;
    expect(last.straightM).toBeLessThan(110);
  });

  it('changes to a bus from the exit nearest it, and walks there', () => {
    // D0 is 650 m from R5's point but 350 m from its exit 2: only through the exit is it a change.
    const idx = busIndex({ stops: { D0: [4000, -650], D1: [4000, -3000] }, routes: { D: ['D0', 'D1'] } });
    const net = buildTransitNetwork(idx, metro());
    const p = plan(net, { from: at(0, 400), to: at(4000, -3000), departAt: WED_10 });
    const mixed = p.itineraries.find(it => rails(it.legs).length && it.legs.some(l => l.kind === 'bus'))!;
    expect(mixed).toBeDefined();
    const i = mixed.legs.findIndex(l => l.kind === 'rail');
    const rail = mixed.legs[i] as RailLeg;
    const walk = mixed.legs[i + 1] as WalkLeg;
    expect(rail.to.exit).toBe('2');
    expect(walk.straightM).toBeGreaterThan(330);
    expect(walk.straightM).toBeLessThan(370);
  });

  it('caps the wait at the last train, which it names', () => {
    const net = buildTransitNetwork(INDEX, metro({ rLast: 22 * 60 }));
    const info = net.patterns.find(p => p.routeId === 'metro:R-1:0')!.rail!;
    const w = railWait(info, 0, taipei('2026-12-16T21:59:40'))!;
    expect(w.waitS).toBeLessThanOrEqual(50);
    expect(w.lastAt).toBe(taipei('2026-12-16T22:00'));
    const p = plan(net, { from: at(0, 400), to: at(4000, -400), departAt: taipei('2026-12-16T21:40') });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
    const r = rails(it0.legs)[0]!;
    expect(r.departAt).toBeLessThanOrEqual(taipei('2026-12-16T22:00:30'));
    expect(r.lastTrainAt).toBe(taipei('2026-12-16T22:00'));
    const ride = optionSteps(it0, INDEX, 'zh-Hant', { origin: '起點', originYou: false, destination: '終點' }).find(
      s => s.kind === 'ride',
    )!;
    expect(ride.kind === 'ride' && ride.ride.when).toMatchObject({ kind: 'last', clock: '22:00' });
    expect(ride.kind === 'ride' && ride.aria).toMatch(/末班車 22:00/);
  });

  it('a sharing service counts only while it runs at this station', () => {
    // R-2 shares R1 → R3 with R-1; after R-1's last train R-2 still runs alone, at its own frequency.
    const net = buildTransitNetwork(INDEX, metro({ rLast: 22 * 60 }));
    const info = net.patterns.find(p => p.routeId === 'metro:R-2:0')!.rail!;
    expect(railWait(info, 0, taipei('2026-12-16T21:00'))!.headwayS).toBe(4 * 60);
    expect(railWait(info, 0, taipei('2026-12-16T22:30'))).toBeNull(); // R-2's own last is 22:00 too
  });

  it('charges one metro fare for a change inside the paid area', () => {
    const p = plan(NET, { from: at(0, 0), to: at(2000, 3000), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 2)!;
    const legs = fareLegs(NET, it0);
    expect(legs.map(l => l.mode)).toEqual(['metro']);
    // The joined ride runs through the stations of both lines: R1 → R3, changing to G2 inside the gates, on to G4.
    expect(legs[0]).toMatchObject({ stopIds: ['R1', 'R2', 'R3', 'G2', 'G3', 'G4'], boarding: 0, alighting: 5, lines: ['R', 'G'] });
    // One operator's table prices it as one R1 → G4 fare; with R and G in two operators' tables it is a through fare (unknown).
    const one = { id: 'OP', updatedAt: '', stations: ['G2', 'G3', 'G4', 'R1', 'R2', 'R3'] };
    const fares = Array.from({ length: 15 }, () => 30);
    const oneOp = fareRegistry([metroFareScheme({ snapshot: '', operators: [{ ...one, fares }] })]);
    expect(itineraryFare(oneOp, NET, it0, DEFAULT_RIDER).total.amount).toEqual({ min: 30, max: 30 });
    const twoOps = fareRegistry([
      metroFareScheme({
        snapshot: '',
        operators: [
          { id: 'G', updatedAt: '', stations: ['G2', 'G3', 'G4'], fares: [20, 25, 20] },
          { id: 'R', updatedAt: '', stations: ['R1', 'R2', 'R3'], fares: [20, 25, 20] },
        ],
      }),
    ]);
    expect(itineraryFare(twoOps, NET, it0, DEFAULT_RIDER).legs[0]!.fare.reasons).toEqual(['throughFare']);
    // No metro fare table: unknown, never NT$0.
    const q = fareQuote(itineraryFare(fareRegistry([]), NET, it0, DEFAULT_RIDER));
    expect(q.kind).toBe('unknown');
    expect(fareRowText(q, 'en')).toBeNull();
    expect(fareRowText({ kind: 'partial', min: 0, max: 0, unknownRides: 1 }, 'zh-Hant')).toBeNull();
    expect(fareSummaryText({ kind: 'partial', min: 0, max: 0, unknownRides: 1 }, 'zh-Hant')).toBe('1 段車資未知');
  });

  it('times a ride the same way the network and the station sheet do (dwell included)', () => {
    const p = plan(NET, { from: at(0, 0), to: at(3000, 0), departAt: WED_10 });
    const r = rails(p.itineraries.find(it => rails(it.legs).length === 1)!.legs)[0]!;
    // R1 → R4: three runs, dwell at R2 and R3.
    expect((r.arriveAt - r.departAt) / 1000).toBe(3 * RUN + 2 * DWELL);
  });
});

describe('the trip sheet on trains', () => {
  const fix = (x: number, y: number, t: number) => ({ ...at(x, y), at: WED_10 + t * 1000, accuracy: 10 });

  it('names the next train and its direction, with no walker for a change inside the station', () => {
    const p = plan(NET, { from: at(0, 0), to: at(2000, 3000), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 2)!;
    let s = startTrip({ name: 'End', ...at(2000, 3000) }, it0, fix(0, 5, 0));
    s = tripFix(s, fix(1000, 0, 300), NET);
    const v = tripView(s, [], INDEX, 'zh-Hant');
    expect(v.now.kind === 'getOff' && v.now.next).toMatchObject({ kind: 'bus', inStation: true, train: { toward: '往 G4' } });
    const html = tripSheetHtml(v, 'zh-Hant');
    expect(html).toContain('接著轉乘 捷運 G 線往 G4');
    expect(html).toContain('tp-ntoward');
    expect(html).not.toContain('🚶');
    // One station to go: no lone ring of a strip.
    expect(v.now.kind === 'getOff' && v.now.strip).toEqual([]);
  });

  it('draws the riding strip in the line colour, the frequency with the plan icon', () => {
    const p = plan(NET, { from: at(0, 400), to: at(4000, -400), departAt: WED_10 });
    const it0 = p.itineraries.find(it => rails(it.legs).length === 1)!;
    let s = startTrip({ name: 'End', ...at(4000, -400) }, it0, fix(0, 305, 0));
    const wait = tripSheetHtml(tripView(s, [], INDEX, 'en'), 'en');
    expect(wait).toContain('pl-ic is-every');
    expect(wait).toContain('role="group"');
    expect(wait).not.toContain('↻');
    s = tripFix(s, fix(1000, 0, 300), NET);
    const ride = tripSheetHtml(tripView(s, [], INDEX, 'zh-Hant'), 'zh-Hant');
    expect(ride).toContain('--tp-line:#E3002C');
    expect(ride).toContain('tp-count');
  });
});

describe('branches sharing a trunk', () => {
  // O runs K1 → K3 together, then splits: O-1 to KA (east), O-2 to KB (north). 10 minutes each: every 5 on the trunk.
  function branchMetro() {
    const st = (id: string, x: number, y: number) => [id, id, `${id}站`, `${id} Station`, ...ll(x, y), ['O']];
    const pts: Record<string, [number, number]> = {
      K1: [0, -5000],
      K2: [1000, -5000],
      K3: [2000, -5000],
      KA: [3000, -5000],
      KB: [2000, -4000],
    };
    const all = 255;
    const run = (ids: string[]) => ids.slice(1).map(() => RUN);
    const dw = (ids: string[]) => ids.map((_, i) => (i === 0 || i === ids.length - 1 ? 0 : DWELL));
    const a = ['K1', 'K2', 'K3', 'KA'],
      b = ['K1', 'K2', 'K3', 'KB'];
    return parseMetroNetwork({
      version: 1,
      lines: [['O', '中和新蘆線', 'Orange', '#F8B61C', 'TRTC']],
      stations: Object.entries(pts).map(([id, [x, y]]) => st(id, x, y)),
      shapes: [
        ['O', a, [0, 1, 2, 3], a.flatMap(id => ll(...pts[id]!))],
        ['O', b, [0, 1, 2, 3], b.flatMap(id => ll(...pts[id]!))],
      ],
      patterns: [
        ['O-1:0', 'O', 0, 'n', a, run(a), dw(a)],
        ['O-2:0', 'O', 0, 'n', b, run(b), dw(b)],
      ],
      headways: [
        ['O-1:0', all, [[300, 1500, 10, 10]]],
        ['O-2:0', all, [[300, 1500, 10, 10]]],
      ],
      firstLast: [...a.slice(0, 3).map(s => [s, 'KA', all, 360, 1440]), ...b.slice(0, 3).map(s => [s, 'KB', all, 360, 1440])],
      transfers: [],
      exits: [],
    }) as MetroNetwork;
  }

  it('boards either branch on the trunk: both ends, the combined frequency', () => {
    const net = buildTransitNetwork(INDEX, branchMetro());
    const p = plan(net, { from: at(0, -5000), to: at(2000, -5000), departAt: WED_10 });
    const r = rails(p.itineraries.find(it => rails(it.legs).length === 1)!.legs)[0]!;
    expect(r.headwayS).toBe(5 * 60);
    expect(r.toward.zh.split('/').sort()).toEqual(['KA', 'KB']);
  });

  it('replay trains: each branch at its own frequency, the trunk carrying both branches’ trains', () => {
    const net = buildTransitNetwork(INDEX, branchMetro());
    const from = taipei('2026-12-16T04:00') / 1000;
    const trains = railTrips(net, from, from + 86400);
    const count = (pred: (id: string) => boolean) =>
      trains.filter(t => pred(net.patterns[t.pattern]!.rail!.patternId) && t.at[0]! < taipei('2026-12-16T08:00') / 1000).length;
    // 06:00 to 08:00 every 10 min: 12 per branch, and the trunk those 24, not more.
    expect(count(id => id === 'O-1:0')).toBe(12);
    expect(count(id => id === 'O-2:0')).toBe(12);
    expect(count(id => id.includes('+'))).toBe(24);
  });

  it('past the split, only its own branch', () => {
    const net = buildTransitNetwork(INDEX, branchMetro());
    const p = plan(net, { from: at(0, -5000), to: at(3000, -5000), departAt: WED_10 });
    const r = rails(p.itineraries.find(it => rails(it.legs).length === 1)!.legs)[0]!;
    expect(r.headwayS).toBe(10 * 60);
    expect(r.toward.zh).toBe('KA');
  });
});

describe('walking transfers with the MRT', () => {
  it('a walk graph made before the stations joined keeps the build’s walks to and from them', () => {
    const bus = buildTransitNetwork(INDEX);
    const n = bus.ids.length;
    // An empty graph for the bus stops only (prepared before the MRT loaded).
    const net = withWalkTransfers(NET, { at: new Int32Array(n + 1), to: [], s: [] });
    const r5 = NET.indexOf.get('metro:R5')!,
      b0 = NET.indexOf.get('tpe:B0')!;
    const edges = Array.from(net.transferTo.subarray(net.transfersAt[r5]!, net.transfersAt[r5 + 1]!));
    expect(edges).toContain(b0);
    expect(net.transferEnds?.straightM.length).toBe(net.transferTo.length);
    const p = plan(net, { from: at(0, 0), to: at(4100, 3000), departAt: WED_10 });
    expect(p.itineraries.some(it => rails(it.legs).length && it.legs.some(l => l.kind === 'bus'))).toBe(true);
  });
});

describe('replay benchmark trains', () => {
  it('runs one train every headway from the first train, and none after the last', () => {
    const p = railPattern('R-1:0');
    const pi = NET.patterns.indexOf(p);
    const from = taipei('2026-12-16T04:00') / 1000;
    const trains = railTrips(NET, from, from + 86400).filter(t => t.pattern === pi);
    expect(trains[0]!.at[0]).toBe(taipei('2026-12-16T06:00') / 1000);
    const gap = trains[1]!.at[0]! - trains[0]!.at[0]!;
    expect(gap).toBe(headwayWait(p, 0, WED_10)!.headwayS);
    // The short turn R-2 runs its own 8 minutes, not the 4 a rider at R1 sees with R-1's trains too (those are R-1's own trips).
    const short = railPattern('R-2:0');
    const st = railTrips(NET, from, from + 86400).filter(t => t.pattern === NET.patterns.indexOf(short));
    expect(st[1]!.at[0]! - st[0]!.at[0]!).toBe(8 * 60);
    expect(headwayWait(short, 0, WED_10)!.headwayS).toBe(4 * 60);
    // Rides as the timetable runs them; never past the last train.
    expect(trains[0]!.at[4]! - trains[0]!.at[0]!).toBe(p.at[4]! - p.at[0]!);
    expect(trains.at(-1)!.at[0]).toBeLessThanOrEqual(taipei('2026-12-17T00:00') / 1000);
    expect(trains.every(t => t.observed === 0)).toBe(true);
  });
});

// A scheduled coach (`kl:K`, no published headway, a timetable) from beside R1 to beside G3, a straight run on the map: on paper it
// beats R then G a little, with as many changes (coach then G, or R then G).
const COACH_TRIPS = [602, 632, 662]; // 10:02, 10:32, 11:02 at K0
function coachIndex(withTimetable = true, rideMin = 9): StaticIndex {
  const base = busIndex({ stops: { K0: [60, 0], K1: [2060, 1500] } });
  const routeId = 'kl:K';
  const seq: RouteVisit[] = ['K0', 'K1'].map((s, i) => ({
    routeId,
    direction: 0,
    stopId: `kl:K:${i}`,
    seq: i,
    locationId: `tpe:${s}`,
    name: s,
  }));
  return {
    ...base,
    routes: { ...base.routes, [routeId]: { id: routeId, name: 'K', departure: '', destination: '', operator: '' } },
    sequences: { ...base.sequences, [`${routeId}:0`]: seq },
    ...(withTimetable
      ? {
          intercity: {
            regions: ['kl'],
            builds: {},
            live: {},
            timetable: {
              [`${routeId}:0`]: {
                trips: COACH_TRIPS.map(m => ({ days: 127, at: [m, m + rideMin], sub: 'K' })),
                headways: [],
                noService: [],
              },
            },
          },
        }
      : {}),
  };
}

describe('a scheduled coach beside the MRT', () => {
  const NET_K = buildTransitNetwork(coachIndex(), metro());
  const coach = (net = NET_K) => net.patterns.find(p => p.routeId === 'kl:K')!;
  // An express run, well under its usual 9 minutes, so that the coach is the faster option.
  const NET_FAST = buildTransitNetwork(coachIndex(true, 1), metro());
  const FROM = at(0, 0),
    TO = at(2000, 3000);
  const rides = (it: Itinerary) => it.legs.filter(l => l.kind !== 'walk');

  it('rides by the published times, which measured ratios leave alone', () => {
    const net = buildTransitNetwork(coachIndex(), metro());
    expect(coach(net).at[1]).toBe(9 * 60);
    const rt = { global: new Float64Array(12).fill(2), routes: new Map() };
    expect(coach(timedNetwork(net, rt, 2)).at[1]).toBe(9 * 60);
    // A trip whose times jump a day is a mistake, not a typical one.
    const bad = coachIndex();
    bad.intercity!.timetable['kl:K:0']!.trips.push(...[1, 2, 3, 4].map(() => ({ days: 127, at: [602, 602 + 1449], sub: 'K' })));
    expect(coach(buildTransitNetwork(bad, metro())).at[1]).toBe(9 * 60);
    // No timetable: the estimate, scaled.
    const bare = buildTransitNetwork(coachIndex(false), metro());
    expect(coach(timedNetwork(bare, rt, 2)).at[1]).toBeCloseTo(2 * coach(bare).at[1]!);
  });

  it('waits for the next timetabled departure at the stop, not a guessed headway', () => {
    expect(headwayWait(coach(), 0, WED_10)).toEqual({ waitS: 120, maxS: 120, source: 'timetable', tripAt: [602, 611] });
    expect(headwayWait(coach(), 0, taipei('2026-12-16T10:05'))!.waitS).toBe(27 * 60);
    // At the second stop, by that stop's own times.
    expect(headwayWait(coach(), 1, taipei('2026-12-16T10:05'))!.waitS).toBe(6 * 60);
    // The last trip has gone: no coach today.
    expect(headwayWait(coach(), 0, taipei('2026-12-16T11:10'))).toBeNull();
    // Without a timetable, the old guess (and its "?").
    const bare = buildTransitNetwork(coachIndex(false), metro());
    expect(headwayWait(coach(bare), 0, WED_10)!.source).toBe('unknown');
  });

  it('rides the trip it waited for, not the typical one', () => {
    const idx = coachIndex(true, 1);
    // The 10:02 is stuck in the morning traffic: 6 minutes, where the others take 1.
    idx.intercity!.timetable['kl:K:0']!.trips[0]!.at = [602, 608];
    const net = buildTransitNetwork(idx, metro());
    expect(coach(net).at[1]).toBe(60);
    const ride = (h: string) =>
      plan(net, { from: at(60, 0), to: at(2060, 1500), departAt: taipei(`2026-12-16T${h}`) })
        .itineraries.flatMap(it => it.legs)
        .find((l): l is BusLeg => l.kind === 'bus' && l.routeId === 'kl:K')!;
    expect((ride('10:30').arriveAt - ride('10:30').departAt) / 60_000).toBe(1);
    expect((ride('10:00').arriveAt - ride('10:00').departAt) / 60_000).toBe(6);
  });

  it('reaches a stop the trip leaves untimed after the ones before it', () => {
    const idx = coachIndex(true, 1);
    // A third stop 1.5 km on with no published time, and a slow 10:02.
    idx.locations['tpe:K2'] = { ...idx.locations['tpe:K1']!, id: 'tpe:K2', name: 'K2', ...at(2060, 3000) };
    const seq = idx.sequences['kl:K:0']!;
    seq.push({ ...seq[1]!, stopId: 'kl:K:2', seq: 2, locationId: 'tpe:K2', name: 'K2' });
    idx.intercity!.timetable['kl:K:0']!.trips.forEach((t, i) => (t.at = [t.at[0]!, t.at[0]! + (i ? 1 : 12), null]));
    const net = buildTransitNetwork(idx);
    const leg = plan(net, { from: at(60, 0), to: at(2060, 3000), departAt: WED_10 })
      .itineraries.flatMap(it => it.legs)
      .find((l): l is BusLeg => l.kind === 'bus' && l.routeId === 'kl:K')!;
    const k = coach(net);
    expect((leg.arriveAt - leg.departAt) / 1000).toBeCloseTo(12 * 60 + k.at[2]! - k.at[1]!);
  });

  it('a timetabled ride shows its departure time, not "?"', () => {
    const p = plan(NET_FAST, { from: FROM, to: TO, departAt: WED_10 });
    const leg = p.itineraries.flatMap(it => it.legs).find((l): l is BusLeg => l.kind === 'bus' && l.routeId === 'kl:K')!;
    expect(leg.wait).toBe('timetable');
    // The trip's first ride: minutes to the departure, as the route page shows them; a later ride: the clock time.
    const first = rideOf(leg, coachIndex(), 'zh-Hant', 0, true, WED_10);
    expect(first.when).toEqual({ kind: 'sched', min: 2, clock: '10:02' });
    expect(rideSpoken(first, 'zh-Hant')).toBe('搭 K，依時刻表約 2 分後到站');
    expect(rideSpoken(rideOf(leg, coachIndex(), 'en', 0, true, WED_10), 'en')).toBe('Take K, in about 2 min by the timetable');
    expect(rideOf(leg, coachIndex(), 'zh-Hant', 0, true, leg.departAt - 20_000).when).toEqual({ kind: 'sched', min: 0, clock: '10:02' });
    expect(rideOf(leg, coachIndex(), 'zh-Hant', 0, false, WED_10).when).toEqual({ kind: 'at', clock: '10:02', listed: true });
    // More than an hour off: the clock time, not a long count of minutes.
    expect(rideOf(leg, coachIndex(), 'zh-Hant', 0, true, leg.departAt - 90 * 60_000).when).toEqual({
      kind: 'at',
      clock: '10:02',
      listed: true,
    });
  });

  it('keeps the all-rail option with as many changes beside a coach a little faster', () => {
    const p = plan(NET_FAST, { from: FROM, to: TO, departAt: WED_10 });
    const fastest = p.itineraries[0]!;
    expect(rides(fastest).map(l => l.routeId)).toEqual(['kl:K', 'metro:G-1:0']);
    const train = p.itineraries.find(allRail)!;
    expect(train).toBeDefined();
    expect(train.transfers).toBe(fastest.transfers);
    expect(train.arriveAt - fastest.arriveAt).toBeGreaterThan(0);
    expect(train.arriveAt - fastest.arriveAt).toBeLessThan(RAIL_KEEP_S * 1000);
    // And the plan sheet shows it, not hidden as a near-duplicate.
    expect(presentPlan(p, coachIndex(), 'zh-Hant').options.some(o => allRail(o.itinerary))).toBe(true);
  });

  it('gives the train a place on a full sheet only when it arrives close to the soonest option', () => {
    const p = plan(NET_FAST, { from: FROM, to: TO, departAt: WED_10 });
    const bus = p.itineraries[0]!;
    const train = p.itineraries.find(allRail)!;
    // Three bus options 2 min apart, each walking 500 m less than the one before (so none hides as a near-duplicate), all faster than the train.
    const wi = bus.legs.findIndex(l => l.kind === 'walk');
    const buses = [0, 2, 4].map(m => ({
      ...bus,
      arriveAt: bus.arriveAt + m * 60_000,
      legs: bus.legs.map((l, k) =>
        k === wi && l.kind === 'walk'
          ? { ...l, straightM: l.straightM + (4 - m) * 250, ...(l.walk ? { walk: { ...l.walk, m: l.walk.m + (4 - m) * 250 } } : {}) }
          : l,
      ),
    }));
    const shown = (trainMin: number, its = buses) =>
      presentPlan(
        { ...p, itineraries: [...its, { ...train, arriveAt: bus.arriveAt + trainMin * 60_000 }] },
        coachIndex(),
        'zh-Hant',
      ).options.map(o => o.itinerary);
    // 30 min slower: the three faster buses stay.
    expect(shown(30)).toEqual(buses);
    // Within RAIL_KEEP_S: it takes the slowest bus's place.
    const close = shown(8);
    expect(close).toHaveLength(3);
    expect(allRail(close[2]!)).toBe(true);
    expect(close.slice(0, 2)).toEqual(buses.slice(0, 2));
    // Never in place of an option with fewer changes.
    const direct = buses.map(it => ({ ...it, transfers: train.transfers - 1 }));
    expect(shown(8, direct)).toEqual(direct);
  });

  it('a faster option with fewer changes still drops the train trip', () => {
    // The coach runs on to beside G4: a direct ride beats R then G outright.
    const idx = coachIndex();
    const net = buildTransitNetwork(
      {
        ...idx,
        locations: { ...idx.locations, 'tpe:K1': { ...idx.locations['tpe:K1']!, ...at(2060, 3000) } },
      },
      metro(),
    );
    const p = plan(net, { from: FROM, to: TO, departAt: WED_10 });
    expect(rides(p.itineraries[0]!).map(l => l.routeId)).toEqual(['kl:K']);
    expect(p.itineraries.some(allRail)).toBe(false);
  });
});

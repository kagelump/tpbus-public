// core/planner: the on-device bus journey planner. A small synthetic network checks the router's choices and the legs it
// returns; the bundled Taipei seed checks it plans real trips in reasonable time.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { distM } from '../src/core/geo';
import { accessLocations, liveArrivals, liveWait, type LiveArrival } from '../src/core/planner/live';
import { buildTransitNetwork, stopsNear, walkSeconds, withWalkTransfers } from '../src/core/planner/network';
import { candidateKey, plan, unsure, type BusLeg, type PlannerWalks, type WalkLeg } from '../src/core/planner/router';
import { headwayWait, parseHeadway, publishesWindow, taipeiLocal, type WaitProvider } from '../src/core/planner/timing';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const LAT0 = 25,
  LON0 = 121.5;
/** Metres east and north of (LAT0, LON0) to lat/lon. */
const at = (x: number, y: number) => ({ lat: LAT0 + y / 111_195, lon: LON0 + x / (111_195 * Math.cos((LAT0 * Math.PI) / 180)) });

const ALL_DAY: RouteService = { first: '05:30', last: '23:00', peakHeadway: '0408', offPeakHeadway: '1020', note: null };

interface RouteDef {
  stops: string[];
  service?: RouteService;
  alightOnly?: string[];
}
function index(stops: Record<string, [number, number]>, routes: Record<string, RouteDef>): StaticIndex {
  const locations: Record<string, StopLocation> = {};
  for (const [id, [x, y]] of Object.entries(stops))
    locations[`tpe:${id}`] = { id: `tpe:${id}`, name: id, address: '', bearing: '', ...at(x, y) };
  const sequences: Record<string, RouteVisit[]> = {};
  const visitsByLocation: Record<string, RouteVisit[]> = {};
  for (const [id, def] of Object.entries(routes)) {
    const routeId = `tpe:${id}`;
    sequences[`${routeId}:0`] = def.stops.map((s, i) => {
      const v: RouteVisit = { routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId: `tpe:${s}`, name: s };
      if (def.alightOnly?.includes(s)) v.alightOnly = true;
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
      Object.entries(routes).map(([id, def]) => [
        `tpe:${id}`,
        { id: `tpe:${id}`, name: id, departure: '', destination: '', operator: '', service: { 0: def.service ?? ALL_DAY } },
      ]),
    ),
    sequences,
    visitsByLocation,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

// An L: route H runs east along y = 0 to X, route V runs north from X. Route D also goes from near H0 to near the top of V, the long
// way round (west, north, then east), with no change.
const STOPS: Record<string, [number, number]> = {
  H0: [0, 0],
  H1: [600, 0],
  H2: [1200, 0],
  H3: [1800, 0],
  X: [2400, 0],
  V1: [2400, 600],
  V2: [2400, 1200],
  V3: [2400, 1800],
  V4: [2400, 2400],
  D0: [-50, 50],
  D1: [-900, 600],
  D2: [-900, 1800],
  D3: [-900, 3000],
  D4: [600, 3600],
  D5: [2400, 3600],
  D6: [2450, 2450],
};
const NET = buildTransitNetwork(
  index(STOPS, {
    H: { stops: ['H0', 'H1', 'H2', 'H3', 'X'] },
    V: { stops: ['X', 'V1', 'V2', 'V3', 'V4'] },
    D: { stops: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'] },
  }),
);
/** Wednesday 2026-12-09, 10:00 in Taipei (off-peak). */
const WED_10 = Date.UTC(2026, 11, 9, 2, 0);
const FROM = at(-100, -100);
const TO = at(2400, 2450);

const buses = (legs: { kind: string }[]) => legs.filter((l): l is BusLeg => l.kind === 'bus');

describe('buildTransitNetwork', () => {
  it('keeps each route direction as a pattern, with positions as displayed occurrences', () => {
    const v = NET.patterns.find(p => p.routeId === 'tpe:V')!;
    expect(Array.from(v.stops, s => NET.ids[s])).toEqual(['tpe:X', 'tpe:V1', 'tpe:V2', 'tpe:V3', 'tpe:V4']);
    expect(v.at[0]).toBe(0);
    expect(v.at[4]).toBeGreaterThan(v.at[1]! * 3);
  });
  it('times the first hop by its length, like the others', () => {
    const v = NET.patterns.find(p => p.routeId === 'tpe:V')!;
    expect(v.at[1]).toBeCloseTo(v.at[2]! - v.at[1]!, 0); // both 600 m
    // An express that runs 13 km before its second stop is not there in a minute, nor at a city bus's pace.
    const far = buildTransitNetwork(index({ A: [0, 0], B: [13_000, 0], C: [13_600, 0] }, { E: { stops: ['A', 'B', 'C'] } }));
    expect(far.patterns[0]!.at[1]! / 60).toBeGreaterThan(15);
    expect(far.patterns[0]!.at[1]! / 60).toBeLessThan(30);
  });
  it('links stops a short walk apart as transfers, and only those', () => {
    const s = NET.indexOf.get('tpe:V4')!;
    const to = Array.from(NET.transferTo.subarray(NET.transfersAt[s], NET.transfersAt[s + 1]), t => NET.ids[t]);
    expect(to).toEqual(['tpe:D6']);
    expect(stopsNear(NET, FROM.lat, FROM.lon, 200).map(n => NET.ids[n.stop])).toEqual(['tpe:H0', 'tpe:D0']);
  });
});

describe('plan', () => {
  const result = plan(NET, { from: FROM, to: TO, departAt: WED_10 });

  it('finds the change at X, and the slower ride with no change, sooner first', () => {
    expect(result.empty).toBeUndefined();
    expect(result.itineraries.map(i => [i.transfers, buses(i.legs).map(b => b.routeId)])).toEqual([
      [1, ['tpe:H', 'tpe:V']],
      [0, ['tpe:D']],
    ]);
    const [fast, direct] = result.itineraries;
    expect(fast!.arriveAt).toBeLessThan(direct!.arriveAt);
  });

  it('returns legs in order, end to end, keyed for the journey controller', () => {
    const it0 = result.itineraries[0]!;
    expect(it0.legs.map(l => l.kind)).toEqual(['walk', 'bus', 'bus', 'walk']);
    for (let i = 1; i < it0.legs.length; i++) expect(it0.legs[i]!.departAt).toBeGreaterThanOrEqual(it0.legs[i - 1]!.arriveAt);
    const [h, v] = buses(it0.legs);
    expect(candidateKey(h!)).toEqual({ routeId: 'tpe:H', direction: 0, boarding: 0, alighting: 4 });
    expect(candidateKey(v!)).toEqual({ routeId: 'tpe:V', direction: 0, boarding: 0, alighting: 4 });
    expect(h!.wait).toBe('headway');
    // Off-peak 10–20 minutes: half of 15 on average, at most 20.
    expect((h!.departAt - h!.readyAt) / 1000).toBe(450);
    expect(h!.maxWaitS).toBe(1200);
    // The change at X carries the transfer buffer as waiting time.
    expect((v!.departAt - v!.readyAt) / 1000).toBe(60 + 450);
    expect(it0.departAt).toBe(WED_10);
    expect(it0.walkS + it0.waitS + it0.rideS).toBeCloseTo((it0.arriveAt - it0.departAt) / 1000, 6);
  });

  it('uses a live wait where the provider has one, and says so', () => {
    const live: WaitProvider = (p, pos, readyAt) => (p.routeId === 'tpe:D' ? { waitS: 30, source: 'live' } : headwayWait(p, pos, readyAt));
    const r = plan(NET, { from: FROM, to: TO, departAt: WED_10 }, { wait: live });
    const d = r.itineraries.find(i => buses(i.legs).some(b => b.routeId === 'tpe:D'))!;
    expect(buses(d.legs)[0]!.wait).toBe('live');
  });

  it('respects maxTransfers', () => {
    const r = plan(NET, { from: FROM, to: TO, departAt: WED_10, maxTransfers: 0 });
    expect(r.itineraries.map(i => i.transfers)).toEqual([0]);
  });

  it('plans nothing when no bus runs, and says why', () => {
    const threeAm = Date.UTC(2026, 11, 8, 19, 0); // 03:00 Wednesday in Taipei
    expect(plan(NET, { from: FROM, to: TO, departAt: threeAm })).toEqual({ itineraries: [], empty: 'noRoute' });
    expect(plan(NET, { from: at(-5000, -5000), to: TO, departAt: WED_10 }).empty).toBe('noStopsNearOrigin');
  });

  it('offers a walk for a short trip, and drops rides that would not beat it', () => {
    const r = plan(NET, { from: at(0, 0), to: at(400, 0), departAt: WED_10 });
    expect(r.itineraries.map(i => i.legs.map(l => l.kind))).toEqual([['walk']]);
  });

  it('never boards at a set-down-only stop', () => {
    const net = buildTransitNetwork(
      index(STOPS, { H: { stops: ['H0', 'H1', 'H2', 'H3', 'X'], alightOnly: ['H0'] }, V: { stops: ['X', 'V1', 'V2', 'V3', 'V4'] } }),
    );
    const r = plan(net, { from: at(0, 0), to: TO, departAt: WED_10 });
    const boarded = r.itineraries.flatMap(i => buses(i.legs).map(b => `${b.routeId}@${b.from.locationId}`));
    expect(boarded.length).toBeGreaterThan(0);
    expect(boarded).not.toContain('tpe:H@tpe:H0');
  });
});

describe('the same bus at two stops', () => {
  // The rider stands at H1; H0 is 600 m back, H2 600 m on. Live times are whole minutes, the ride between an estimate.
  const line = buildTransitNetwork(index(STOPS, { H: { stops: ['H0', 'H1', 'H2', 'H3', 'X'] } }));
  const boards = (mins: (number | null)[], from = at(600, 0)) => {
    const rows = mins.flatMap((m, i) =>
      m === null
        ? []
        : [{ routeId: 'tpe:H', stopId: `tpe:H:${i}`, status: 'eta', etaSeconds: m * 60, sourceUpdatedAt: WED_10 } as LiveArrival],
    );
    const r = plan(line, { from, to: at(2400, 0), departAt: WED_10 }, { wait: liveWait(rows, WED_10) });
    return r.itineraries.flatMap(i => buses(i.legs).map(b => `${b.from.locationId} ${(b.departAt - WED_10) / 60_000}`));
  };
  it('is boarded where the rider stands, not a walk back, though it is due there a little later than the ride takes', () => {
    expect(boards([10, 13, 15])).toEqual(['tpe:H1 13']);
    expect(boards([10, 15, 17])).toEqual(['tpe:H1 15']);
  });
  it('is not walked on for either, when the next stop is given the same minute', () => {
    expect(boards([null, 13, 13])).toEqual(['tpe:H1 13']);
  });
  it('is still walked for when it is a sooner bus: one that has left the nearer stop', () => {
    expect(boards([null, 25, 12])).toEqual(['tpe:H2 12', 'tpe:H1 25']); // the shorter walk stands beside it
  });
});

describe('the same bus at the rider’s stop and the next one', () => {
  // The rider stands at H1, H2 is 250 m on. G goes from beside them back to H0, a stop of H before theirs.
  const stops: Record<string, [number, number]> = { G0: [250, 30], H0: [-900, 0], H1: [250, 0], H2: [500, 0], H3: [3000, 0], X: [5000, 0] };
  const net = buildTransitNetwork(index(stops, { H: { stops: ['H0', 'H1', 'H2', 'H3', 'X'] }, G: { stops: ['G0', 'H0'] } }));
  const boards = (h1: number, h2: number) => {
    const row = (stopId: string, etaSeconds: number) =>
      ({ routeId: stopId.slice(0, 5), stopId, status: 'eta', etaSeconds, sourceUpdatedAt: WED_10 }) as LiveArrival;
    const rows = [row('tpe:H:1', h1), row('tpe:H:2', h2), row('tpe:G:0', 120)];
    const r = plan(net, { from: at(250, 0), to: at(5000, 0), departAt: WED_10 }, { wait: liveWait(rows, WED_10) });
    return r.itineraries.flatMap(i => buses(i.legs).map(b => b.from.locationId));
  };
  it('is boarded at theirs, also when a second ride could start before it', () => {
    expect(boards(600, 610)).toEqual(['tpe:H1']);
  });
});

describe('a direct bus of unknown times beside a long wait', () => {
  const hours: RouteService = { first: '05:40', last: '22:00', peakHeadway: null, offPeakHeadway: null, note: null };
  const network = (service: RouteService) =>
    buildTransitNetwork(
      index(
        { A: [0, 0], Z: [5000, 0], A2: [0, 80], Z2: [5000, 80] },
        { coach: { stops: ['A', 'Z'] }, city: { stops: ['A2', 'Z2'], service } },
      ),
    );
  const got = (coachMin: number, opts = {}, net = network(hours)) => {
    const wait: WaitProvider = (p, pos, readyAt, ctx) =>
      p.routeId === 'tpe:coach'
        ? { waitS: Math.max(0, WED_10 + coachMin * 60_000 - readyAt) / 1000, source: 'timetable' }
        : headwayWait(p, pos, readyAt, ctx);
    const r = plan(net, { from: at(0, 0), to: at(5000, 0), departAt: WED_10 }, { wait, ...opts });
    return r.itineraries.map(i => [buses(i.legs)[0]!.routeId, unsure(i)]);
  };
  it('is listed after a coach that comes much later than it might', () => {
    expect(got(43)).toEqual([
      ['tpe:coach', false],
      ['tpe:city', true],
    ]);
  });
  it('is not listed when nothing says that it runs at that hour', () => {
    expect(got(43, {}, network({ ...hours, first: null, last: null }))).toEqual([['tpe:coach', false]]);
  });
  it('goes by the hours of the day: a public holiday has the weekend ones', () => {
    const route = { ...hours, holidayFirst: null, holidayLast: null };
    const [p] = network(route).patterns.filter(x => x.routeId === 'tpe:city');
    expect(publishesWindow(p!, WED_10)).toBe(true);
    expect(publishesWindow(p!, Date.parse('2026-12-25T10:00:00+08:00'))).toBe(false); // a Friday
  });
  it('is not listed beside a coach that comes soon, nor for a time to be there by', () => {
    expect(got(12)).toEqual([['tpe:coach', false]]);
    expect(got(43, { noGuessBeside: true })).toEqual([['tpe:coach', false]]);
  });
});

describe('a bus from door to door', () => {
  // `fast` is a short walk (300 m, inside SHORT_ACCESS_M) from both ends; `door` stops at both, and takes a longer way.
  const net = (detour: number) =>
    buildTransitNetwork(
      index(
        { A: [0, 0], M: [2500, detour], Z: [5000, 0], FA: [300, 0], FZ: [4700, 0] },
        { door: { stops: ['A', 'M', 'Z'] }, fast: { stops: ['FA', 'FZ'] } },
      ),
    );
  const wait: WaitProvider = () => ({ waitS: 600, source: 'headway' });
  const got = (detour: number) => plan(net(detour), { from: at(0, 0), to: at(5000, 0), departAt: WED_10 }, { wait }).itineraries;
  const by = (its: ReturnType<typeof got>, r: string) => its.find(i => buses(i.legs)[0]?.routeId === `tpe:${r}`);

  it('is offered beside a sooner one with as many rides and a longer walk', () => {
    const its = got(3000);
    const [door, fast] = [by(its, 'door')!, by(its, 'fast')!];
    expect(fast.arriveAt).toBeLessThan(door.arriveAt);
    expect(door.arriveAt - fast.arriveAt).toBeLessThan((fast.walkS - door.walkS) * 1000);
  });
  it('is not when it comes later by more than the walking it saves', () => {
    expect(by(got(9000), 'fast')).toBeDefined();
    expect(by(got(9000), 'door')).toBeUndefined();
  });
});

describe('a ride away and back', () => {
  // The bus from the airport passes the start on its way to Z. Its times are known at the airport only.
  const net = buildTransitNetwork(
    index(
      { S: [0, 0], S2: [20, 20], M: [0, -2000], AIR: [0, -4000], AIR2: [20, -4000], Z: [0, 3000] },
      { out: { stops: ['S', 'M', 'AIR'] }, back: { stops: ['AIR2', 'S2', 'Z'] } },
    ),
  );
  const known: WaitProvider = (p, pos, readyAt, ctx) =>
    p.routeId === 'tpe:back' && pos === 1 ? { waitS: 2700, maxS: 3600, guess: true, source: 'unknown' } : headwayWait(p, pos, readyAt, ctx);
  const routes = (from: { lat: number; lon: number }) =>
    plan(net, { from, to: at(0, 3010), departAt: WED_10 }, { wait: known }).itineraries.map(i => buses(i.legs).map(b => b.routeId));

  it('is not offered for a bus that comes past the start: it is waited for there', () => {
    expect(routes(at(0, 0))).toEqual([['tpe:back']]);
  });
  it('is no reason to leave out a bus that passes too far from the start to walk to', () => {
    expect(routes(at(0, -2000))).toEqual([['tpe:out', 'tpe:back']]);
  });
});

describe('a change far out of the way', () => {
  // A to Z is 40 km. Coaches meet at a hub behind A and at one far up the island.
  const got = (hub: number) =>
    plan(
      buildTransitNetwork(
        index({ A: [0, 0], HUB: [0, hub], Z: [0, 40_000] }, { up: { stops: ['A', 'HUB'] }, down: { stops: ['HUB', 'Z'] } }),
      ),
      { from: at(0, 0), to: at(0, 40_000), departAt: WED_10 },
      { wait: () => ({ waitS: 600, source: 'headway' }) },
    ).itineraries.map(i => buses(i.legs).map(b => b.routeId));
  it('is not offered: hours up the island and back', () => {
    expect(got(200_000)).toEqual([]);
  });
  it('is fine by a hub behind the start, or some way past the destination', () => {
    expect(got(-30_000)).toEqual([['tpe:up', 'tpe:down']]);
    expect(got(75_000)).toEqual([['tpe:up', 'tpe:down']]);
  });
});

describe('which routes and options', () => {
  it('leaves sightseeing buses out of the network', () => {
    const idx = index({ A: [0, 0], B: [600, 0] }, { T: { stops: ['A', 'B'] }, R: { stops: ['A', 'B'] } });
    idx.routes['tpe:T']!.name = '臺北觀光巴士藍線';
    expect(buildTransitNetwork(idx).patterns.map(p => p.routeId)).toEqual(['tpe:R']);
  });
  it('names the other routes between the same two stops', () => {
    const net = buildTransitNetwork(
      index(STOPS, {
        H: { stops: ['H0', 'H1', 'H2', 'H3', 'X'] },
        H2: { stops: ['H0', 'H1', 'H2', 'H3', 'X'] },
        V: { stops: ['X', 'V1', 'V2', 'V3', 'V4'] },
      }),
    );
    const legs = buses(plan(net, { from: FROM, to: TO, departAt: WED_10 }).itineraries[0]!.legs);
    expect(legs.map(l => [l.routeId, l.alsoRoutes])).toEqual([
      ['tpe:H', ['tpe:H2']],
      ['tpe:V', undefined],
    ]);
  });
  it('leaves out other routes that do not run that day, whose last bus has gone, or that the live feed says have stopped', () => {
    const idx = index(
      { A: [0, 0], B: [3000, 0] },
      Object.fromEntries(['R', 'Weekday', 'Weekend', 'Early', 'Stopped'].map(r => [r, { stops: ['A', 'B'] }])),
    );
    const every = { peakHeadway: '1010', offPeakHeadway: '1010', holidayPeakHeadway: null, holidayOffPeakHeadway: null, note: null };
    const daily = { first: '06:00', last: '22:00', holidayFirst: '06:00', holidayLast: '22:00', ...every };
    const none = { first: null, last: null, holidayFirst: null, holidayLast: null, ...every };
    idx.routes['tpe:R']!.service = { 0: { ...daily, peakHeadway: '0505', offPeakHeadway: '0505' } };
    idx.routes['tpe:Weekday']!.service = { 0: { ...none, first: '06:00', last: '22:00' } };
    idx.routes['tpe:Weekend']!.service = { 0: { ...none, holidayFirst: '06:00', holidayLast: '22:00' } };
    idx.routes['tpe:Early']!.service = { 0: { ...daily, last: '09:00', holidayLast: '09:00' } };
    idx.routes['tpe:Stopped']!.service = { 0: daily };
    const net = buildTransitNetwork(idx);
    const others = (departAt: number, wait?: WaitProvider) => {
      const p = plan(net, { from: at(0, 0), to: at(3000, 0), departAt }, { wait });
      const b = p.itineraries.flatMap(it => buses(it.legs)).find(l => l.routeId === 'tpe:R')!;
      return (b.alsoRoutes ?? []).map(r => r.slice(4)).sort();
    };
    expect(others(WED_10)).toEqual(['Stopped', 'Weekday']);
    expect(others(WED_10 + 3 * 86_400_000)).toEqual(['Stopped', 'Weekend']); // Saturday
    const row = { routeId: 'tpe:Stopped', stopId: idx.sequences['tpe:Stopped:0']![0]!.stopId, status: 'not_in_service', etaSeconds: null };
    expect(others(WED_10, liveWait([{ ...row, sourceUpdatedAt: WED_10 } as LiveArrival], WED_10))).toEqual(['Weekday']);
  });
});

describe('walks by the walking graph', () => {
  // A stand-in for core/walking's provider: every walk takes twice the straight-line estimate, and is "routed".
  const slow = (m: number) => ({ s: 2 * walkSeconds(m), m: m * 1.3, source: 'routed' as const, uncertaintyS: 30 });
  const walks: PlannerWalks = {
    targets: null,
    provider: {
      reachTimes(p, _t, maxS, o) {
        const hits = stopsNear(NET, p.lat, p.lon, 2000)
          .map(h => ({ ...h, w: slow(h.m) }))
          .filter(h => h.w.s <= maxS && (!o?.maxM || h.w.m <= o.maxM));
        return { target: hits.map(h => h.stop), s: hits.map(h => h.w.s), walkOf: k => hits[k]!.w };
      },
      walk: (a, b, maxS) => {
        const w = slow(distM(a.lat, a.lon, b.lat, b.lon));
        return maxS !== undefined && w.s > maxS ? null : w;
      },
    },
  };
  it('times the first and last walks by the graph, and puts its numbers on the leg', () => {
    const plain = plan(NET, { from: FROM, to: TO, departAt: WED_10 }).itineraries[0]!;
    const routed = plan(NET, { from: FROM, to: TO, departAt: WED_10 }, { walks }).itineraries[0]!;
    const first = routed.legs[0] as WalkLeg;
    expect(first.walk?.source).toBe('routed');
    expect((first.arriveAt - first.departAt) / 1000).toBeCloseTo(first.walk!.s, 0);
    expect(first.straightM).toBeCloseTo((plain.legs[0] as WalkLeg).straightM, 0);
    expect(routed.walkS).toBeGreaterThan(plain.walkS * 1.5);
  });
  it("replaces the straight-line transfers with the graph's, keeping only served stops", () => {
    const s = NET.ids.length;
    const x = NET.indexOf.get('tpe:X')!,
      v1 = NET.indexOf.get('tpe:V1')!;
    const at = new Int32Array(s + 1).fill(0);
    for (let i = x + 1; i <= s; i++) at[i] = 1;
    const net = withWalkTransfers(NET, { at, to: [v1], s: [123] });
    expect(Array.from(net.transferTo)).toEqual([v1]);
    expect(Array.from(net.transferS)).toEqual([123]);
    expect(net.transfersAt[x + 1]! - net.transfersAt[x]!).toBe(1);
    expect(net.transferWalk).toBeUndefined();
  });
  it("puts the graph's metres on a change's walk", () => {
    // Route A runs east, route B north from a stop across the street from A's last: the change is a short walk.
    const NET2 = buildTransitNetwork(
      index(
        { A0: [0, 0], A1: [600, 0], A2: [1200, 0], B0: [1260, 80], B1: [1260, 700], B2: [1260, 1300] },
        {
          A: { stops: ['A0', 'A1', 'A2'] },
          B: { stops: ['B0', 'B1', 'B2'] },
        },
      ),
    );
    // Every served stop to every other served stop within 600 m, routed, at 1.5x the straight line.
    const n = NET2.ids.length;
    const at0 = new Int32Array(n + 1),
      to: number[] = [],
      s: number[] = [],
      m: number[] = [];
    for (let a = 0; a < n; a++) {
      at0[a] = to.length;
      for (const { stop, m: d } of stopsNear(NET2, NET2.lat[a]!, NET2.lon[a]!, 600)) {
        if (stop === a) continue;
        to.push(stop);
        m.push(d * 1.5);
        s.push(walkSeconds(d) + 30);
      }
    }
    at0[n] = to.length;
    const net = withWalkTransfers(NET2, { at: at0, to, s, m, straight: new Uint8Array(to.length) });
    expect(net.transferWalk?.m.length).toBe(net.transferTo.length);
    const changes = plan(net, { from: at(-20, 0), to: at(1260, 1320), departAt: WED_10 }).itineraries.flatMap(
      i => i.legs.filter((l, k) => l.kind === 'walk' && k > 0 && k < i.legs.length - 1) as WalkLeg[],
    );
    expect(changes.length).toBeGreaterThan(0);
    for (const w of changes) {
      expect(w.walk?.source).toBe('routed');
      expect(w.walk!.m).toBeCloseTo(w.straightM * 1.5, 0);
      expect((w.arriveAt - w.departAt) / 1000).toBeCloseTo(w.walk!.s, 0);
    }
  });
});

describe('headwayWait', () => {
  const pattern = NET.patterns.find(p => p.routeId === 'tpe:H')!;
  it('reads Taipei local time', () => {
    expect(taipeiLocal(WED_10)).toEqual({ minute: 600, weekday: 3 });
    expect(parseHeadway('0408')).toEqual([4, 8]);
    expect(parseHeadway('依時刻表')).toBeNull();
  });
  it('uses the peak headway at weekday peaks, off-peak otherwise', () => {
    const peak = Date.UTC(2026, 11, 9, 0, 0); // 08:00 Wednesday
    const sat = Date.UTC(2026, 11, 12, 0, 0); // 08:00 Saturday
    expect(headwayWait(pattern, 0, peak)).toEqual({ waitS: 180, maxS: 480, headwayS: 360, source: 'headway' });
    expect(headwayWait(pattern, 0, sat)).toEqual({ waitS: 450, maxS: 1200, headwayS: 900, source: 'headway' });
  });
  it('waits for the first bus when it is close, and gives up when it is not', () => {
    const t0510 = Date.UTC(2026, 11, 8, 21, 10); // 05:10
    expect(headwayWait(pattern, 0, t0510)).toEqual({ waitS: 20 * 60, source: 'headway' });
    expect(headwayWait(pattern, 0, Date.UTC(2026, 11, 8, 19, 0))).toBeNull(); // 03:00
    expect(headwayWait(pattern, 0, Date.UTC(2026, 11, 9, 15, 30))).toBeNull(); // 23:30, last bus gone
  });
  it('keeps running past midnight when the last bus is after it', () => {
    const late = { ...pattern, service: { ...ALL_DAY, first: '06:00', last: '01:00' } };
    expect(headwayWait(late, 0, Date.UTC(2026, 11, 9, 16, 30))?.source).toBe('headway'); // 00:30
    expect(headwayWait(late, 0, Date.UTC(2026, 11, 9, 17, 30))).toBeNull(); // 01:30
  });
  it('skips weekend-only routes on weekdays, by their note', () => {
    const weekendOnly = { ...pattern, service: { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: '平常日停駛' } };
    expect(headwayWait(weekendOnly, 0, WED_10)).toBeNull();
    expect(headwayWait(weekendOnly, 0, Date.UTC(2026, 11, 12, 2, 0))?.source).toBe('unknown'); // Saturday
  });
  it('plans weekends from the holiday window, and skips routes on days they publish no window for', () => {
    const SAT_10 = Date.UTC(2026, 11, 12, 2, 0);
    const weekdayOnly = { ...pattern, service: { ...ALL_DAY, holidayFirst: null, holidayLast: null } };
    expect(headwayWait(weekdayOnly, 0, WED_10)?.source).toBe('headway');
    expect(headwayWait(weekdayOnly, 0, SAT_10)).toBeNull();
    const weekendOnly = { ...pattern, service: { ...ALL_DAY, first: null, last: null, holidayFirst: '06:00', holidayLast: '22:00' } };
    expect(headwayWait(weekendOnly, 0, WED_10)).toBeNull();
    expect(headwayWait(weekendOnly, 0, SAT_10)?.source).toBe('headway');
    // A later first bus at weekends, and the holiday headway.
    const both = { ...pattern, service: { ...ALL_DAY, holidayFirst: '10:30', holidayLast: '22:00', holidayOffPeakHeadway: '2030' } };
    expect(headwayWait(both, 0, SAT_10)).toEqual({ waitS: 30 * 60, source: 'headway' });
    expect(headwayWait(both, 0, SAT_10 + 3600_000)).toEqual({ waitS: 750, maxS: 1800, headwayS: 1500, source: 'headway' });
    // Branches that disagreed on the window, and indexes cached before the holiday fields: the weekday window every day.
    const varied = { ...weekdayOnly, service: { ...weekdayOnly.service, varies: ['holidayFirst' as const] } };
    expect(headwayWait(varied, 0, SAT_10)?.source).toBe('headway');
    expect(headwayWait(pattern, 0, SAT_10)?.source).toBe('headway');
  });
  it('after midnight, plans a bus still on its late service by the day before', () => {
    // Weekday-only, running until 00:30: Saturday 00:15 is still Friday's service; Saturday 06:30 is not.
    const weekdayLate = { ...pattern, service: { ...ALL_DAY, first: '06:00', last: '00:30', holidayFirst: null, holidayLast: null } };
    expect(headwayWait(weekdayLate, 0, Date.UTC(2026, 11, 11, 16, 15))?.source).toBe('headway'); // Sat 00:15
    expect(headwayWait(weekdayLate, 0, Date.UTC(2026, 11, 11, 22, 30))).toBeNull(); // Sat 06:30
    // A later weekend last bus: Monday 00:15 is Sunday's service.
    const sundayLate = { ...pattern, service: { ...ALL_DAY, last: '23:00', holidayFirst: '06:00', holidayLast: '00:30' } };
    expect(headwayWait(sundayLate, 0, Date.UTC(2026, 11, 13, 16, 15))?.source).toBe('headway'); // Mon 00:15
  });
  it('after midnight, never plans a late window that only today has', () => {
    // Weekend last bus 00:30, weekday 23:00: Saturday 00:15 follows Friday (done at 23:00), not Saturday's own late night.
    const late = { ...pattern, service: { ...ALL_DAY, last: '23:00', holidayFirst: '06:00', holidayLast: '00:30' } };
    expect(headwayWait(late, 0, Date.UTC(2026, 11, 11, 16, 15))).toBeNull(); // Sat 00:15
  });
  it('plans a public holiday on a weekday as a weekend day: its hours, no peak, and the night after it', () => {
    const at = (s: string) => Date.parse(`2026-12-${s}:00+08:00`);
    const s = { ...ALL_DAY, first: '06:00', last: '23:00', holidayFirst: '08:00', holidayLast: '00:30', holidayOffPeakHeadway: '2020' };
    const p = { ...pattern, service: { ...s, peakHeadway: '0404', offPeakHeadway: '1010', holidayPeakHeadway: null } };
    const every = (when: string) => headwayWait(p, 0, at(when))?.headwayS;
    expect([every('24T08:30'), every('25T08:30'), every('25T12:00')]).toEqual([240, 1200, 1200]);
    expect(headwayWait(p, 0, at('25T06:30'))).toBeNull();
    expect(headwayWait(p, 0, at('26T00:10'))).not.toBeNull();
    expect(headwayWait(p, 0, at('25T00:10'))).toBeNull(); // still Thursday's
    expect(headwayWait({ ...pattern, service: { ...ALL_DAY, holidayFirst: null, holidayLast: null } }, 0, at('25T10:00'))).toBeNull();
  });
  it('plans a weekend with a frequency but no hours of its own by the weekday hours', () => {
    const service = { ...ALL_DAY, holidayFirst: null, holidayLast: null, holidayPeakHeadway: '2020', holidayOffPeakHeadway: '3030' };
    const sat = (s: typeof service) => headwayWait({ ...pattern, service: s }, 0, Date.UTC(2026, 11, 12, 2, 0));
    expect(sat(service)?.headwayS).toBe(1800);
    expect(sat({ ...service, holidayPeakHeadway: '20', holidayOffPeakHeadway: '30' })).not.toBeNull(); // as 綠2左 publishes them
  });
  it('bounds a weekend with only one published holiday end by the weekday one', () => {
    const half = { ...pattern, service: { ...ALL_DAY, first: '06:00', last: '22:00', holidayFirst: '06:30', holidayLast: null } };
    expect(headwayWait(half, 0, Date.UTC(2026, 11, 11, 19, 0))).toBeNull(); // Sat 03:00
    expect(headwayWait(half, 0, Date.UTC(2026, 11, 12, 14, 30))).toBeNull(); // Sat 22:30
    expect(headwayWait(half, 0, Date.UTC(2026, 11, 12, 2, 0))?.source).toBe('headway'); // Sat 10:00
  });
  it('marks a route with no published headway as unknown', () => {
    const none = { ...pattern, service: { ...ALL_DAY, peakHeadway: null, offPeakHeadway: null } };
    // Hourly as far as anyone knows, and most of an hour's wait: half would be a bet that one comes soon.
    expect(headwayWait(none, 0, WED_10)).toEqual({ waitS: 2700, maxS: 3600, guess: true, source: 'unknown' });
    expect(headwayWait({ ...none, measuredHeadwayMin: 255 }, 0, WED_10)?.maxS).toBe(255 * 60); // seen once a day: planned as that
  });
});

describe('a bus nobody can say the time of', () => {
  const NONE: RouteService = { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null };
  // `direct` publishes nothing; `slow` publishes a headway and goes a long way round.
  const net = buildTransitNetwork(
    index(
      { A: [0, 0], M: [1500, 15000], Z: [3000, 0] },
      {
        direct: { stops: ['A', 'Z'], service: { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null } },
        slow: { stops: ['A', 'M', 'Z'], service: ALL_DAY },
      },
    ),
  );
  const its = plan(net, { from: at(-50, 0), to: at(3050, 0), departAt: WED_10 }).itineraries;
  const by = (r: string) => its.find(it => buses(it.legs)[0]?.routeId === `tpe:${r}`)!;

  it('is marked, and hides no option whose times are known', () => {
    expect(buses(by('direct').legs)[0]).toMatchObject({ wait: 'unknown', guess: true });
    expect(unsure(by('direct'))).toBe(true);
    expect(by('direct').arriveAt).toBeLessThan(by('slow').arriveAt); // by the guess alone
    expect(unsure(by('slow'))).toBe(false);
  });
  it('drops none that is only a few minutes later than its longest wait', () => {
    const arrivals = (extraMin: number) => {
      const wait: WaitProvider = p =>
        p.routeId === 'tpe:direct'
          ? { waitS: 600, maxS: 600, guess: true, source: 'unknown' }
          : { waitS: 600 + extraMin * 60, source: 'timetable' };
      const line = { stops: ['A', 'Z'] };
      const same = buildTransitNetwork(index({ A: [0, 0], Z: [3000, 0] }, { direct: line, slow: line }));
      const its = plan(same, { from: at(-50, 0), to: at(3050, 0), departAt: WED_10 }, { wait }).itineraries;
      return its.flatMap(it => buses(it.legs).map(b => b.routeId));
    };
    expect(arrivals(4)).toEqual(['tpe:direct', 'tpe:slow']);
    expect(arrivals(6)).toEqual(['tpe:direct']);
  });
  it('does drop one that is hours longer, however sure its times', () => {
    const far = buildTransitNetwork(
      index(
        { A: [0, 0], M: [1500, 60_000], Z: [3000, 0] },
        { direct: { stops: ['A', 'Z'], service: NONE }, slow: { stops: ['A', 'M', 'Z'] } },
      ),
    );
    const got = plan(far, { from: at(-50, 0), to: at(3050, 0), departAt: WED_10 }).itineraries;
    expect(got.filter(it => buses(it.legs).length).map(it => buses(it.legs)[0]!.routeId)).toEqual(['tpe:direct']);
  });
});

describe('liveWait', () => {
  it("takes a departure the live site lists as a timetable's, and one already gone as gone", () => {
    const p = NET.patterns.find(x => x.routeId === 'tpe:R1') ?? NET.patterns[0]!;
    const row = { routeId: p.routeId, stopId: p.stopIds[0]!, status: 'eta', etaSeconds: null, tier: 'scheduled' } as const;
    const wait = (scheduledAt: number, site: boolean, last = false) =>
      liveWait(
        [{ ...row, scheduledAt, fallback: 'none', ...(site ? { siteListed: true } : {}), ...(last ? { last: true } : {}) } as never],
        WED_10,
        (_p, _pos, _at, ctx) => ({
          waitS: ctx?.goneAt ? 1 : 2,
          source: 'unknown',
          guess: true,
        }),
      )(p, 0, WED_10);
    expect(wait(WED_10 + 600_000, true)).toEqual({ waitS: 600, maxS: 600, source: 'timetable' });
    expect(wait(WED_10 - 60_000, true)).toMatchObject({ waitS: 1, guess: true });
    // The day's last: said so, and nothing to wait for once it has gone.
    expect(wait(WED_10 + 600_000, true, true)).toMatchObject({ waitS: 600, last: true });
    expect(wait(WED_10 - 60_000, true, true)).toBeNull();
    expect(wait(WED_10 + 600_000, false)).toMatchObject({ waitS: 2, guess: true }); // the app's own timetable: already the fallback's
    expect(wait(WED_10 + 4 * 3600_000, true)).toMatchObject({ waitS: 2 }); // too far off to plan with
  });
  const h = NET.patterns.find(p => p.routeId === 'tpe:H')!;
  const row = (o: Partial<LiveArrival>): LiveArrival => ({
    routeId: 'tpe:H',
    stopId: 'tpe:H:0',
    status: 'eta',
    etaSeconds: 300,
    sourceUpdatedAt: WED_10 - 20_000,
    ...o,
  });
  const wait = (o: Partial<LiveArrival>, readyAt = WED_10 + 60_000) => liveWait([row(o)], WED_10)(h, 0, readyAt);

  it('waits for the live bus when the rider gets there first', () => {
    // The bus is due 300 s after a clock 20 s ago; the rider is there in 60 s: 220 s to wait.
    expect(wait({})).toEqual({ waitS: 220, source: 'live' });
  });
  it('falls back to the headway, and says so, when the row cannot be planned with', () => {
    const headway = { waitS: 450, maxS: 1200, headwayS: 900, source: 'headway' };
    expect(wait({}, WED_10 + 600_000)?.source).toBe('headway'); // the bus will have gone
    expect(wait({ sourceUpdatedAt: WED_10 - 10 * 60_000 })).toEqual(headway); // stale
    expect(wait({ status: 'not_departed', etaSeconds: null })).toEqual(headway);
    expect(wait({ predictionExpiresAt: WED_10 - 1 })).toEqual(headway); // overdue held estimate
    expect(wait({ tier: 'scheduled' })).toEqual(headway);
    expect(wait({ stopId: 'tpe:H:1' })).toEqual(headway); // no row for this stop
  });
  it('waits for the bus after a missed live one, one headway behind it, and flags a close call', () => {
    // The live bus is due at +280 s; the rider is there at +600 s: the next is about one headway (900 s) behind, at +1180 s.
    expect(wait({}, WED_10 + 600_000)).toEqual({ waitS: 580, maxS: 1200, headwayS: 900, source: 'headway' });
    // There 30 s before the bus: a live wait, but tight.
    expect(wait({}, WED_10 + 250_000)).toEqual({ waitS: 30, source: 'live', tight: true });
  });
  it('takes the stop out when the route does not run there now', () => {
    expect(wait({ status: 'last_bus_gone', etaSeconds: null })).toBeNull();
    expect(wait({ status: 'not_in_service', etaSeconds: null })).toBeNull();
    // Last night's row, read in the morning, says nothing.
    expect(wait({ status: 'last_bus_gone', etaSeconds: null, sourceUpdatedAt: WED_10 - 8 * 3600_000 })?.source).toBe('headway');
  });
  it('plans with it end to end, and fills a missing row clock from the result', () => {
    const rows = liveArrivals({
      sourceUpdatedAt: WED_10,
      arrivals: [{ ...row({ routeId: 'tpe:D', stopId: 'tpe:D:0', etaSeconds: 400 }), sourceUpdatedAt: null } as never],
    });
    expect(rows[0]!.sourceUpdatedAt).toBe(WED_10);
    const r = plan(NET, { from: FROM, to: TO, departAt: WED_10 }, { wait: liveWait(rows, WED_10) });
    const d = r.itineraries.find(i => buses(i.legs).some(b => b.routeId === 'tpe:D'))!;
    const leg = buses(d.legs)[0]!;
    expect(leg.wait).toBe('live');
    expect(leg.departAt).toBe(WED_10 + 400_000);
  });
  it('lists the boarding sides near the origin to fetch first', () => {
    expect(accessLocations(NET, FROM, 200)).toEqual(['tpe:H0', 'tpe:D0']);
  });
});

describe('the bundled Taipei seed', () => {
  const seed = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))).toString()) as StaticIndex;
  const net = buildTransitNetwork(seed);
  it('plans Taipei Main Station to Taipei 101 by bus', () => {
    const r = plan(net, { from: { lat: 25.0478, lon: 121.517 }, to: { lat: 25.034, lon: 121.5645 }, departAt: WED_10 });
    expect(r.itineraries.length).toBeGreaterThan(0);
    const best = r.itineraries[0]!;
    expect(buses(best.legs).length).toBeGreaterThan(0);
    const minutes = (best.arriveAt - best.departAt) / 60_000;
    expect(minutes).toBeGreaterThan(15);
    expect(minutes).toBeLessThan(75);
  });
});

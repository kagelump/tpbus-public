// core/trip (Ryan's v2 active-trip design of 2026-12-11): the stages a started trip moves through from the rider's fixes and the
// bus feed, the buses a waiting rider can take, and which bus the rider got on.
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type BusLeg, type Itinerary, type RideLeg } from '../src/core/planner/router';
import type { LiveArrival } from '../src/core/planner/live';
import type { Batch, BusFix, VehicleKey } from '../src/core/prediction/types';
import { BoardingDetector } from '../src/core/trip/boarding';
import { ARRIVING_S, busRows, rowsAsPlanned, tripCandidates } from '../src/core/trip/buses';
import {
  armedFrom,
  armedReady,
  armTrip,
  currentBus,
  maybePast,
  patternOf,
  remainingLegs,
  tripActivate,
  startTrip,
  stopsLeft,
  tripBoarded,
  tripFix,
  tripReplan,
  tripStood,
  TRIP,
  type TripFix,
  type TripState,
} from '../src/core/trip/trip';
import { beyondEnd, comesByFirst } from '../src/core/trip/past';
import { distM } from '../src/core/geo';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const LAT0 = 25,
  LON0 = 121.5;
/** Metres east and north of (LAT0, LON0) to lat/lon. */
const at = (x: number, y = 0) => ({ lat: LAT0 + y / 111_195, lon: LON0 + x / (111_195 * Math.cos((LAT0 * Math.PI) / 180)) });
const SVC: RouteService = { first: '00:00', last: '23:59', peakHeadway: '0810', offPeakHeadway: '0810', note: null };

function index(
  stops: Record<string, number | [number, number]>,
  routes: Record<string, string[]>,
  service: Record<string, RouteService | null> = {},
) {
  const locations: Record<string, StopLocation> = {};
  for (const [id, x] of Object.entries(stops))
    locations[`tpe:${id}`] = { id: `tpe:${id}`, name: id, address: '', bearing: '', ...(typeof x === 'number' ? at(x) : at(...x)) };
  const sequences: Record<string, RouteVisit[]> = {};
  const visitsByLocation: Record<string, RouteVisit[]> = {};
  for (const [id, list] of Object.entries(routes)) {
    const routeId = `tpe:${id}`;
    sequences[`${routeId}:0`] = list.map((s, i) => {
      const v: RouteVisit = { routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId: `tpe:${s}`, name: s };
      (visitsByLocation[v.locationId] ??= []).push(v);
      return v;
    });
  }
  const idx: StaticIndex = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: Object.fromEntries(
      Object.keys(routes).map(id => [
        `tpe:${id}`,
        {
          id: `tpe:${id}`,
          name: id,
          departure: '',
          destination: '',
          operator: '',
          ...(service[id] === null ? {} : { service: { 0: service[id] ?? SVC } }),
        },
      ]),
    ),
    sequences,
    visitsByLocation,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
  return idx;
}

// One street, west to east. Routes A and B both run S0 → S4 (B skips S2); C turns off before S4.
const STOPS = { S0: 0, S1: 500, S2: 1000, S3: 1500, S4: 2000, S5: 2500 };
const NET = buildTransitNetwork(
  index(STOPS, { A: ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'], B: ['S0', 'S1', 'S3', 'S4'], C: ['S0', 'S1', 'S2'] }, { B: null }),
);
const NETS = {
  bend: buildTransitNetwork(
    index(
      { M0: 0, M1: 500, M2: 1000, M3: 2000, M4: 3000, M5: [3000, 1000], M6: [2000, 1000], M7: [1500, 200], M8: [300, 200], M9: [0, 900] },
      { M: ['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'] },
    ),
  ),
};
const T0 = Date.UTC(2026, 11, 11, 3, 0); // 11:00 Taipei, a Friday: off-peak

const fix = (x: number, t: number, accuracy = 8): TripFix => ({ ...at(x), at: t, accuracy });

/** Metres east of S3. */
const distOf = (s: TripState) => distM(at(1500).lat, at(1500).lon, s.last!.lat, s.last!.lon);

function tripTo(destX: number, fromX = -200): TripState {
  const p = plan(NET, { from: at(fromX), to: at(destX), departAt: T0 });
  const it = p.itineraries.find(i => i.legs.some(l => l.kind === 'bus'));
  if (!it) throw new Error('no bus option');
  return startTrip({ name: 'Place', ...at(destX) }, it, null);
}

describe('tripCandidates and busRows', () => {
  const cands = tripCandidates(NET, 'tpe:S0', 'tpe:S4');
  it('lists every route direction from the stop to the same get-off stop, by occurrence', () => {
    expect(cands.map(c => [c.routeId, c.boarding, c.alighting])).toEqual(
      expect.arrayContaining([
        ['tpe:A', 0, 4],
        ['tpe:B', 0, 3],
      ]),
    );
    expect(cands.some(c => c.routeId === 'tpe:C')).toBe(false);
  });

  const row = (routeId: string, etaSeconds: number | null, extra: Partial<LiveArrival> = {}): LiveArrival => ({
    routeId,
    stopId: `${routeId}:0`,
    status: 'eta',
    etaSeconds,
    sourceUpdatedAt: T0,
    ...extra,
  });

  it('puts live minutes first, then frequency, then unknown', () => {
    const rows = busRows(NET, cands, [row('tpe:A', 360)], T0);
    expect(rows.map(r => [r.routeId, r.time])).toEqual([
      ['tpe:A', { kind: 'live', min: 6 }],
      ['tpe:B', { kind: 'none' }], // B publishes no frequency
    ]);
    const rowsNoLive = busRows(NET, cands, [], T0);
    expect(rowsNoLive[0]).toMatchObject({ routeId: 'tpe:A', time: { kind: 'every', min: 9 } });
  });

  it('reads 進站 for a bus about to arrive, counting the row age', () => {
    const rows = busRows(NET, cands, [row('tpe:A', ARRIVING_S + 30)], T0 + 40_000);
    expect(rows[0]!.time).toEqual({ kind: 'arriving' });
  });

  it("shows a departure the city's site lists, not the app's own timetable row", () => {
    const at = T0 + 20 * 60_000;
    const listed = row('tpe:A', null, { tier: 'scheduled', scheduledAt: at });
    expect(busRows(NET, cands, [{ ...listed, siteListed: true }], T0).find(r => r.routeId === 'tpe:A')!.time).toEqual({
      kind: 'listed',
      at,
    });
    expect(busRows(NET, cands, [{ ...listed, siteListed: true, last: true }], T0).find(r => r.routeId === 'tpe:A')!.last).toBe(true);
    expect(busRows(NET, cands, [listed], T0).find(r => r.routeId === 'tpe:A')!.time.kind).toBe('every');
    // Some minutes late it still stands, but below a bus on its way.
    const late = busRows(
      NET,
      cands,
      [{ ...listed, siteListed: true }, row('tpe:B', 300, { sourceUpdatedAt: at + 5 * 60_000 })],
      at + 5 * 60_000 - 1,
    );
    expect(late.at(-1)).toMatchObject({ routeId: 'tpe:A', time: { kind: 'listed', at } });
  });

  it('never shows a stale live time as live', () => {
    const rows = busRows(NET, cands, [row('tpe:A', 300, { sourceUpdatedAt: T0 - 10 * 60_000 })], T0);
    expect(rows[0]!.time.kind).toBe('every');
  });

  it('keeps a route whose "last bus gone" row is old (last night\'s)', () => {
    const rows = busRows(NET, cands, [row('tpe:A', null, { status: 'last_bus_gone', sourceUpdatedAt: T0 - 10 * 3600_000 })], T0);
    expect(rows.map(r => r.routeId)).toContain('tpe:A');
  });

  it('leaves out a route the feed says has stopped for the day', () => {
    const rows = busRows(NET, cands, [row('tpe:A', null, { status: 'last_bus_gone' })], T0);
    expect(rows.map(r => r.routeId)).toEqual(['tpe:B']);
  });
});

describe('trip stages', () => {
  it('walks to the stop, waits, rides, warns before the get-off stop, walks on and arrives', () => {
    let s = tripTo(2150);
    expect(s.stage).toBe('walk');
    const leg = currentBus(s)!;
    expect(leg.from.locationId).toBe('tpe:S0');
    const getOffX = STOPS[leg.to.locationId.slice(4) as keyof typeof STOPS];
    let t = T0;
    s = tripFix(s, fix(-100, (t += 60_000)), NET);
    expect(s.stage).toBe('walk');
    s = tripFix(s, fix(-10, (t += 60_000)), NET);
    expect(s.stage).toBe('wait');
    // Leaves the stop at bus speed: riding, the route not known yet.
    s = tripFix(s, fix(100, (t += 120_000)), NET);
    s = tripFix(s, fix(200, (t += 10_000)), NET);
    expect(s.stage).toBe('ride');
    expect(s.onBus?.routeId).toBeNull();
    expect(stopsLeft(s)).toBeNull();
    // The feed names the bus: route A.
    s = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: 'tpe:X-1' });
    expect(s.onBus?.routeId).toBe('tpe:A');
    expect(stopsLeft(s)).toBe(4);
    for (const x of [500, 1000]) s = tripFix(s, fix(x, (t += 60_000)), NET);
    expect(s.stage).toBe('ride');
    expect(stopsLeft(s)).toBe(2);
    s = tripFix(s, fix(1500, (t += 60_000)), NET);
    expect(s.stage).toBe('getOff');
    expect(getOffX).toBe(2000);
    s = tripFix(s, fix(2000, (t += 60_000)), NET); // the bus at the stop
    for (let i = 1; i <= 5; i++) s = tripFix(s, fix(2000 + i * 12, (t += 10_000)), NET); // off, walking on
    expect(s.stage).toBe('finalWalk');
    s = tripFix(s, fix(2140, t + 60_000), NET);
    expect(s.stage).toBe('arrived');
    expect(remainingLegs(s)).toEqual([]);
  });

  describe('where the trip ends at the get-off stop or beside it', () => {
    const pole = { poles: [{ id: 'tpe:S4', ...at(2000) }] };
    /** On board to `via`, then `seconds` around `x` with a fix every `every` seconds. */
    const standing = (x: number, end: object, seconds: number, { via = x, every = 1, accuracy = 8, jump = 1 } = {}) => {
      const start = tripTo(2000, -5);
      let s = tripFix({ ...start, destination: { ...start.destination, ...end } }, fix(-5, T0), NET);
      s = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: null });
      let t = T0;
      for (const y of [500, 1000, 1500, via]) s = tripFix(s, fix(y, (t += 60_000)), NET);
      for (let i = 1; i <= seconds / every; i++) s = tripFix(s, fix(x + (i % 2) * jump, (t += every * 1000), accuracy), NET);
      return s.stage;
    };
    it.each([
      ['a stop', pole],
      ['a place', { place: true }],
    ])('standing at the stop for 20 s is being there: %s', (_, end) => {
      expect(standing(2005, end, 15)).toBe('getOff');
      expect(standing(2005, end, 25)).toBe('arrived');
      expect(standing(2005, end, 25, { every: 5 })).toBe('arrived');
      expect(standing(2005, end, 25, { jump: 6 })).toBe('arrived'); // a position that jumps is no bus
    });
    it('a light before or after the stop is not, nor a poor position', () => {
      expect(standing(1960, pole, 40)).toBe('getOff');
      expect(standing(2060, pole, 30, { via: 2002 })).toBe('getOff');
      expect(standing(2005, pole, 30, { accuracy: 60 })).toBe('getOff');
    });
    it('nor a stop with more to go: a place farther on, a change, a train', () => {
      const far = { place: true, doors: undefined, ...at(2600) };
      expect(standing(2005, far, 30)).toBe('getOff');
      const start = tripTo(2000, -5);
      const last = fix(2000, T0);
      const s: TripState = { ...start, stage: 'getOff', destination: { ...start.destination, ...pole }, last, stood: T0, atPole: true };
      expect(tripStood(s, T0 + 30_000).stage).toBe('arrived');
      expect(tripStood({ ...s, stage: 'walk' }, T0 + 30_000).stage).toBe('walk');
      const stoodWith = (o: Partial<TripState>) => tripFix({ ...s, stood: null, ...o }, fix(2001, T0 + 1000), NET).stood;
      expect(stoodWith({})).toBe(T0 + 1000);
      const legs = s.itinerary.legs;
      const bus = legs.find(l => l.kind === 'bus')!;
      expect(stoodWith({ itinerary: { ...s.itinerary, legs: [...legs, bus] } })).toBeNull();
      const rail = { ...bus, kind: 'rail' } as unknown as RideLeg;
      expect(stoodWith({ itinerary: { ...s.itinerary, legs: legs.map(l => (l === bus ? rail : l)) } })).toBeNull();
    });
  });

  it('a route that comes by its last stop before: a wait there ends nothing', () => {
    // Out past D, round a block and back to it.
    const net = buildTransitNetwork(index({ A: 0, B: 500, C: [1000, 40], E: 1500, F: [1500, 400], G: [900, 400], D: 1000 }, { L: ['A', 'B', 'C', 'E', 'F', 'G', 'D'] })); // prettier-ignore
    const leg = plan(net, { from: at(0), to: at(1000), departAt: T0 }).itineraries.flatMap(i => i.legs).find(l => l.kind === 'bus') as BusLeg; // prettier-ignore
    const loop = { ...leg, alighting: 6, to: { ...leg.to, ...at(1000), locationId: 'tpe:D' } };
    const start = tripTo(2000, -5);
    const stood = (l: RideLeg) => {
      const s: TripState = { ...start, destination: { name: 'D', ...at(1000), place: true }, itinerary: { ...start.itinerary, legs: [l] }, bus: 0, stage: 'getOff', last: fix(1000, T0) }; // prettier-ignore
      return tripFix(s, fix(1001, T0 + 1000), net).stood;
    };
    expect(stood(loop)).toBeNull();
    expect(stood({ ...loop, boarding: 4 })).toBe(T0 + 1000); // boarded after it came by
  });

  it('on a bus nobody has named, "next stop" waits for the stop before it, where stops are close', () => {
    // Stops 300 m apart, and a point the bus only drives past just before the last.
    const ids = ['P0', 'P1', 'P2', 'P3', '虛擬站', 'P4', 'P5'];
    const net = buildTransitNetwork(index({ P0: 0, P1: 300, P2: 600, P3: 900, 虛擬站: 1100, P4: 1200, P5: 1500 }, { P: ids }));
    const it = plan(net, { from: at(-100), to: at(1200), departAt: T0 }).itineraries.find(i => i.legs.some(l => l.kind === 'bus'))!;
    let s = startTrip({ name: 'Place', ...at(1200) }, it, null);
    let t = T0;
    const stageAt = (x: number) => (s = tripFix(s, fix(x, (t += 10_000)), net)).stage;
    for (const x of [-20, 0, 0, 100, 200]) stageAt(x);
    expect([s.stage, s.onBus?.routeId]).toEqual(['ride', null]);
    // 500 m from the get-off stop P4 is 200 m short of P3.
    const riding = s;
    expect([400, 600, 710, 780, 830, 860].map(stageAt)).toEqual(['ride', 'ride', 'ride', 'ride', 'ride', 'ride']);
    expect([880, 960, 1100].map(stageAt)).toEqual(['getOff', 'getOff', 'getOff']);
    // Few positions: the next one could be beyond both stops.
    s = riding;
    expect([600, 780].map(stageAt)).toEqual(['ride', 'getOff']);
  });
  it('...and where the next stop is far, comes 500 m before it', () => {
    const net = buildTransitNetwork(index({ P0: 0, P1: 300, P2: 2300, P3: 2600 }, { P: ['P0', 'P1', 'P2', 'P3'] }));
    const it = plan(net, { from: at(-100), to: at(2300), departAt: T0 }).itineraries.find(i => i.legs.some(l => l.kind === 'bus'))!;
    let s = startTrip({ name: 'Place', ...at(2300) }, it, null);
    let t = T0;
    const stageAt = (x: number) => (s = tripFix(s, fix(x, (t += 10_000)), net)).stage;
    expect([-20, 0, 0, 100, 200, 500, 1000, 1700, 1850].map(stageAt).slice(-4)).toEqual(['ride', 'ride', 'ride', 'getOff']);
  });

  describe('past the get-off stop', () => {
    // Off at S3 (1500), with S4 and S5 after it on the route.
    const riding = () => {
      const s = tripBoarded(tripFix(tripTo(2150, -5), fix(-5, T0), NET), {
        routeId: 'tpe:A',
        direction: 0,
        boarding: 0,
        alighting: 3,
        vehicle: null,
      });
      const legs = s.itinerary.legs.map(l => (l.kind === 'bus' ? { ...l, to: { ...l.to, ...at(1500), locationId: 'tpe:S3' } } : l));
      return { ...s, itinerary: { ...s.itinerary, legs } } as TripState;
    };
    /** From `from` metres along at `mps`, a position every `every` seconds. */
    const go = (
      s: TripState,
      from: number,
      mps: number,
      seconds: number,
      o: { every?: number; accuracy?: number; noise?: number; after?: number } = {},
    ) => {
      const { every = 1, accuracy = 8, noise = 0, after = 0 } = o;
      const out: TripState[] = [];
      let seed = 7;
      const jump = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
      const t = s.last!.at + after;
      for (let k = every; k <= seconds; k += every) out.push((s = tripFix(s, fix(from + mps * k + jump(), t + k * 1000, accuracy), NET)));
      return out;
    };
    const toStop = () => go(riding(), 0, 8, 186).at(-1)!;

    it('a bus that drives on: past it for sure after 150 m, with the next stop and the way back, also at the next light', () => {
      expect(toStop()).toMatchObject({ stage: 'getOff', past: null });
      const on = go(toStop(), 1488, 8, 60);
      const sure = on.find(s => s.past?.sure)!;
      expect(distOf(sure)).toBeGreaterThan(145);
      expect(distOf(sure)).toBeLessThan(200);
      expect(sure).toMatchObject({ stage: 'getOff', past: { next: { pos: 4 } } });
      expect(sure.past!.next!.backM).toBeCloseTo(500, -1);
      expect(stopsLeft(sure)).toBe(0);
      const light = go(sure, 1660, 0, 60).at(-1)!;
      expect([light.stage, light.past?.sure]).toEqual(['getOff', true]);
      expect(on.at(-1)!.past).toMatchObject({ sure: true });
      // Past S4: the next is S5, the last one.
      expect(go(light, 1660, 8, 60).at(-1)!.past!.next).toMatchObject({ pos: 5 });
    });
    it('a phone locked meanwhile: past it at once or within seconds, for sure once it has seen the bus drive', () => {
      const asleep = go(riding(), 0, 8, 60).at(-1)!;
      const on = go(asleep, 2100, 8, 20, { after: 5 * 60_000 });
      expect(on.findIndex(s => s.past)).toBeLessThan(6);
      expect(on.find(s => s.past)!.past!.sure).toBe(false);
      expect(on.at(-1)).toMatchObject({ stage: 'getOff', past: { sure: true, next: { pos: 5 } } });
      // A short silence cannot have hidden it.
      expect(go(asleep, 2100, 8, 20).some(s => s.past)).toBe(false);
    });
    it('poor positions say it only as "past your stop", and back at the stop it is no longer behind', () => {
      const poor = go(toStop(), 1488, 8, 40, { accuracy: 28 });
      expect(poor.at(-1)!.past).toBeTruthy();
      const none = go(toStop(), 1488, 8, 40, { accuracy: 60 });
      expect(none.some(s => s.past)).toBe(false);
      const sure = go(toStop(), 1488, 8, 40).at(-1)!;
      expect(go(sure, 1800, -8, 38).at(-1)!.past).toBeNull();
    });
    it('a rider who walks on got off, also with a position every second that jumps', () => {
      for (const every of [1, 2, 5])
        for (const noise of [0, 2, 5]) {
          const walk = go(toStop(), 1500, 1.35, 90, { every, noise });
          expect(walk.some(s => s.past?.sure)).toBe(false);
          expect(walk.find(s => s.stage === 'finalWalk')).toBeTruthy();
        }
    });
    it('carried past, the ride ends with a walk, not with a long light', () => {
      const sure = go(toStop(), 1488, 8, 40).at(-1)!;
      const held = go(sure, 1808, 0, 80).at(-1)!;
      expect(held.stage).toBe('getOff');
      const off = go(held, 1808, -1.35, 90);
      expect(off.at(-1)!.stage).toBe('finalWalk');
      expect(off.at(-1)!.past).toBeNull();
    });
    /** A bus that moves `m` metres at `mps`, stands `still` seconds, and again. */
    const queue = (s: TripState, from: number, m: number, mps: number, still: number, seconds: number) => {
      let x = from;
      const t = s.last!.at;
      for (let k = 1; k <= seconds; k++) {
        if ((k - 1) % Math.round(m / mps + still) < m / mps) x += mps;
        s = tripFix(s, fix(x, t + k * 1000), NET);
      }
      return s;
    };
    it('a bus in a queue is not a walk: on the way, short of the stop and past it', () => {
      for (const [m, mps, still] of [
        [25, 5, 25],
        [16, 4, 15],
        [28, 7, 30],
      ] as const) {
        const way = go(riding(), 0, 8, 80).at(-1)!;
        expect(queue(way, 640, m, mps, still, 240)).toMatchObject({ stage: 'ride' });
        const near = go(riding(), 0, 8, 178).at(-1)!;
        expect(queue(near, 1424, m, mps, still, 240)).toMatchObject({ stage: 'getOff' });
        const past = go(toStop(), 1488, 8, 40).at(-1)!;
        expect(queue(past, 1808, m, mps, still, 240)).toMatchObject({ stage: 'getOff', past: { sure: true } });
      }
    });
    it('off at the stop with the phone locked, then still where the trip goes: off, not past the stop', () => {
      const there = (s: TripState, x: number) =>
        go({ ...s, destination: { name: 'D', ...at(x) } }, x, 0, 60, { after: 5 * 60_000 }).at(-1)!;
      const off = go(toStop(), 1500, 0, 8).at(-1)!;
      expect(there(off, 1700).stage).toBe('arrived');
      // Standing anywhere else tells nothing.
      expect(go(off, 1700, 0, 200, { after: 5 * 60_000 }).at(-1)).toMatchObject({ stage: 'getOff', past: { sure: false } });
      // At the next boarding stop: waiting there.
      const bus = off.itinerary.legs[off.bus]!;
      const second = {
        ...bus,
        boarding: 4,
        alighting: 5,
        from: { ...at(1700), locationId: 'tpe:X' },
        to: { ...at(2500), locationId: 'tpe:S5' },
      };
      const change = { ...off, itinerary: { ...off.itinerary, legs: [bus, second] }, bus: 0 } as unknown as TripState;
      expect(go(change, 1700, 0, 60, { after: 5 * 60_000 }).at(-1)).toMatchObject({ stage: 'wait', bus: 1 });
    });
    it('off at the stop, a short walk to where the trip goes, and standing there: off, however short', () => {
      for (const far of [10, 25, 30, 40, 60]) {
        const off = go(toStop(), 1500, 0, 5).at(-1)!;
        const there = go({ ...off, destination: { name: 'D', ...at(1500 + far) } }, 1500, 1.35, far / 1.35, { noise: 0.3 }).at(-1)!;
        expect(go(there, 1500 + far, 0, 70, { noise: 0.3 }).at(-1)!.stage).toBe('arrived');
      }
    });
    it('in a queue with positions that jump by some metres: still on the bus', () => {
      let s = go(riding(), 0, 8, 80).at(-1)!;
      let x = 640,
        seed = 3;
      const jump = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 10;
      const t = s.last!.at;
      for (let k = 1; k <= 600 && x < 900; k++) {
        if ((k - 1) % 30 < 5) x += 5;
        s = tripFix(s, { ...at(x + jump(), jump()), at: t + k * 1000, accuracy: 8 }, NET);
      }
      expect(s.stage).toBe('ride');
    });
    it('a crawl, then a silence while the bus drives on: the way in it is no walk', () => {
      const crawl = go(go(riding(), 0, 8, 30).at(-1)!, 240, 1.3, 60).at(-1)!;
      expect(crawl).toMatchObject({ stage: 'ride', slow: { walked: true } });
      expect(tripFix(crawl, fix(1100, crawl.last!.at + 120_000), NET)).toMatchObject({ stage: 'getOff', slow: null });
    });
    it('one stray position beyond the stop counts for seconds only, and not against a later one', () => {
      const asleep = go(riding(), 0, 8, 60).at(-1)!;
      const t = asleep.last!.at + 60_000;
      const stray = tripFix(asleep, fix(1800, t), NET);
      expect([maybePast(stray, t), maybePast(stray, t + 21_000)]).toEqual(['checking', 'maybe']);
      expect(maybePast(tripFix(stray, fix(1000, t + 5000, 50), NET), t + 5000)).toBeNull();
      // Too far on at first, then truly past it: told all the same.
      const past = go(tripFix(asleep, fix(2300, t + 60_000), NET), 1800, 0, 20).at(-1)!;
      expect(past.past).toBeTruthy();
      expect(go(past, 1800, 8, 30).at(-1)!.past?.sure).toBe(true);
      // Nearer the stop with each position: a bus that comes to it from there.
      let back = stray;
      for (const [k, x] of [1760, 1720, 1690].entries()) back = tripFix(back, fix(x, t + (k + 1) * 10_000), NET);
      expect(maybePast(back, t + 31_000)).toBeNull();
    });
    describe('put away before the ride', () => {
      const legs = (s: TripState) =>
        s.itinerary.legs.map(l => (l.kind === 'bus' ? { ...l, to: { ...l.to, ...at(1500) }, alighting: 3 } : l));
      const waiting = (x: number) => {
        const s = tripFix(tripTo(2150, x), fix(x, T0), NET);
        return { ...s, itinerary: { ...s.itinerary, legs: legs(s) } } as TripState;
      };
      for (const from of [0, -200, -600])
        it(`${-from} m from the boarding stop, and taken out beyond the get-off one: past it within 20 s`, () => {
          const s = waiting(from);
          expect(s.stage).toBe(from ? 'walk' : 'wait');
          const on = go(s, 1650, 8, 20, { after: 8 * 60_000 });
          expect(on.some(n => n.stage === 'getOff' && !n.past && !maybePast(n, n.last!.at))).toBe(false);
          expect(on.at(-1)).toMatchObject({ stage: 'getOff', past: {} });
        });
      it('taken out during the ride: on it, not past', () => {
        const on = go(waiting(-600), 700, 8, 20, { after: 125_000 }).at(-1)!;
        expect(on.stage).toBe('ride');
        expect(on.past ?? null).toBeNull();
      });
      it('a silence too short for the ride, or a rider not on its road or on foot: no ride', () => {
        expect(go(waiting(-600), 1650, 8, 20, { after: 30_000 }).at(-1)!.stage).toBe('walk');
        expect(go(waiting(-600), 1650, 1.3, 40, { after: 8 * 60_000 }).at(-1)!.stage).toBe('walk');
        let s = waiting(-600);
        for (let k = 0; k <= 20; k++) s = tripFix(s, { ...at(1650 + 8 * k, 600), at: T0 + 8 * 60_000 + k * 1000, accuracy: 8 }, NET);
        expect(s.stage).toBe('walk');
      });
      it('cycling back to the boarding stop from farther down the route: no ride', () => {
        const back = go(waiting(200), 600, -5, 119, { after: 200_000 });
        expect(back.map(n => n.stage)).not.toContain('ride');
        expect(back.at(-1)!.stage).toBe('wait');
      });
      it('back at the boarding stop after a silence: nothing was hidden', () => {
        const back = go(go(waiting(0), 400, 1.2, 5, { after: 8 * 60_000 }).at(-1)!, 20, 0, 5, { after: 60_000 }).at(-1)!;
        expect(back.unseen).toBe(false);
      });
    });
    it('a bus that came by the stop before the end of the ride, then a long light: still on it', () => {
      const drivenBy = { ...go(riding(), 0, 8, 75).at(-1)!, atPole: true, atGetOff: true };
      expect(go(drivenBy, 600, 0, 120, { noise: 1 }).at(-1)!.stage).toBe('ride');
    });
    it('a light just past the stop: not off for a minute', () => {
      const at70 = go(go(toStop(), 1500, 0, 5).at(-1)!, 1500, 8, 9).at(-1)!;
      expect(go(at70, 1572, 0, 70).at(-1)!.stage).toBe('getOff');
      expect(go(at70, 1572, 0, 110).at(-1)!.stage).toBe('finalWalk');
    });
    it('another bus than the one it was judged by: judged anew', () => {
      const sure = go(toStop(), 1488, 8, 40).at(-1)!;
      expect(sure.past?.sure).toBe(true);
      const other = tripBoarded(sure, { routeId: 'tpe:B', direction: 0, boarding: 0, alighting: 2, vehicle: { plate: 'x' } as never });
      expect(other.onBus?.routeId).toBe('tpe:B');
      expect(other.past).toBeNull();
    });
    it('seen on the way after all: the stop is still ahead', () => {
      const sure = { ...go(riding(), 0, 8, 60).at(-1)!, past: { sure: false }, unseen: true } as TripState;
      const s = go(sure, 480, 8, 5).at(-1)!;
      expect([s.past, s.unseen]).toEqual([null, false]);
    });
    it('a ride that comes by its stop first says so', () => {
      const m = patternOf(NETS.bend, 'tpe:M', 0)!;
      expect(comesByFirst(NETS.bend, m, 0, 3, 80)).toBe(false);
      expect(comesByFirst(NETS.bend, m, 0, NETS.bend.patterns[m]!.stops.length - 1, 1300)).toBe(true);
    });
    it('a way back that comes near the road before the stop says nothing', () => {
      // M: out along the street, and back 200 m beside it. Off at M3 (2000), asleep, seen near both legs.
      const f = { ...at(1900, 100), at: T0, accuracy: 5 };
      const net = NETS.bend;
      const m = patternOf(net, 'tpe:M', 0)!;
      expect(beyondEnd(net, m, 0, 3, { ...f, ...at(2600) })).toMatchObject({ next: { pos: 4 } });
      expect(beyondEnd(net, m, 0, 3, { ...f, ...at(700, 110) })).toBeNull();
      expect(beyondEnd(net, m, 0, 9, { ...f, ...at(0, 1200) })).toBeNull(); // the route's end
    });
  });

  it('approaching a stop is not reaching it: no early "get off next"', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    s = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: null });
    let t = T0;
    for (const x of [500, 1000]) s = tripFix(s, fix(x, (t += 60_000)), NET);
    s = tripFix(s, fix(1390, (t += 60_000)), NET); // 110 m short of S3
    expect([s.stage, stopsLeft(s)]).toEqual(['ride', 2]);
    s = tripFix(s, fix(1530, t + 20_000), NET); // past S3
    expect([s.stage, stopsLeft(s)]).toEqual(['getOff', 1]);
  });

  describe('after a gap in the fixes', () => {
    const riding = (to = 'A', alighting = 4) =>
      tripBoarded(tripFix(tripTo(2150, -5), fix(-5, T0), NET), {
        routeId: `tpe:${to}`,
        direction: 0,
        boarding: 0,
        alighting,
        vehicle: null,
      });
    it('says "get off next" as soon as the rider is seen past the stop before, not at the stop itself', () => {
      let s = tripFix(riding(), fix(500, T0 + 60_000), NET);
      s = tripFix(s, fix(1700, T0 + 180_000), NET); // S2 and S3 went by unseen
      expect([s.stage, stopsLeft(s)]).toEqual(['getOff', 1]);
      // Between S2 and S3: two stops left, and the next fixes go on from there.
      s = tripFix(tripFix(riding(), fix(500, T0 + 60_000), NET), fix(1250, T0 + 180_000), NET);
      expect([s.stage, stopsLeft(s)]).toEqual(['ride', 2]);
      s = tripFix(s, fix(1390, T0 + 185_000), NET);
      expect([s.stage, stopsLeft(s)]).toEqual(['ride', 2]);
    });
    it('also when the bus is named only after stops have gone by', () => {
      let s = tripFix(riding(), fix(1700, T0 + 90_000), NET);
      expect([s.stage, stopsLeft(s)]).toEqual(['getOff', 1]);
      s = tripFix(riding('B', 3), fix(700, T0 + 10_000), NET);
      expect([s.stage, stopsLeft(s)]).toEqual(['ride', 2]);
    });
    it('goes by a gap of half a minute, and not by a place the bus had no time to reach', () => {
      const s = tripFix(riding(), fix(500, T0 + 60_000), NET);
      expect(stopsLeft(tripFix(s, fix(1250, T0 + 90_000), NET))).toBe(2);
      expect(stopsLeft(tripFix(s, fix(1750, T0 + 60_000 + 10_000), NET))).toBe(3);
      expect(stopsLeft(tripFix(s, fix(1750, T0 + 60_000 + 26_000), NET))).toBe(1);
    });
    it('is not led ahead by a way back that comes near where the road bends off its own line', () => {
      // Out along the street with a bend 200 m off it, and back 9 stops later along that bend.
      const net = NETS.bend;
      let s = tripBoarded(
        { ...tripFix(tripTo(2150, -5), fix(-5, T0), NET) },
        { routeId: 'tpe:M', direction: 0, boarding: 0, alighting: 9, vehicle: null },
      );
      s = tripFix(s, fix(500, T0 + 60_000), net);
      s = tripFix(s, { ...at(750, 200), at: T0 + 100_000, accuracy: 8 }, net);
      expect(stopsLeft(s)).toBe(8);
      // Nor after a while off the line at a bus's pace: the time does not count, only the way.
      let t = tripBoarded(tripFix(tripTo(2150, -5), fix(-5, T0), NET), {
        routeId: 'tpe:M',
        direction: 0,
        boarding: 0,
        alighting: 9,
        vehicle: null,
      });
      t = tripFix(t, fix(500, T0 + 60_000), net);
      t = tripFix(t, { ...at(620, 400), at: T0 + 90_000, accuracy: 8 }, net);
      for (let i = 1; i <= 20; i++) t = tripFix(t, { ...at(620, 400 + i * 25), at: T0 + 90_000 + i * 10_000, accuracy: 8 }, net);
      t = tripFix(t, { ...at(750, 200), at: T0 + 300_000, accuracy: 8 }, net);
      expect(stopsLeft(t)).toBe(8);
    });
    it('claims nothing at the stop where two legs meet, or away from the route', () => {
      let s = tripFix(riding(), fix(500, T0 + 60_000), NET);
      expect(stopsLeft(tripFix(s, fix(1480, T0 + 180_000), NET))).toBe(1); // at S3 itself, as without a gap
      expect(stopsLeft(tripFix(s, { ...at(1700, 200), at: T0 + 180_000, accuracy: 8 }, NET))).toBe(3);
      // With no gap, a fix between two stops moves nothing.
      s = tripFix(s, fix(1250, T0 + 70_000), NET);
      expect(stopsLeft(s)).toBe(3);
    });
    it('takes the earlier of two passes of the same road, 20 m apart', () => {
      const net = buildTransitNetwork(
        index({ P0: 0, P1: 600, P2: 1200, P3: [650, 20], P4: [50, 20], P5: [-600, 20] }, { L: ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'] }),
      );
      let s = tripBoarded(tripFix(tripTo(2150, -5), fix(-5, T0), NET), {
        routeId: 'tpe:L',
        direction: 0,
        boarding: 0,
        alighting: 5,
        vehicle: null,
      });
      s = tripFix(s, fix(300, T0 + 60_000), net);
      s = tripFix(s, { ...at(900, 14), at: T0 + 180_000, accuracy: 8 }, net); // nearer the way back, by less than fixes err
      expect(stopsLeft(s)).toBe(4);
    });
  });

  it('boards from the walk when GPS never placed the rider at the stop', () => {
    let s = tripTo(2150);
    let t = T0;
    s = tripFix(s, fix(-100, (t += 10_000)), NET); // 100 m from the stop: near, not at
    s = tripFix(s, fix(-70, (t += 30_000)), NET);
    expect(s.stage).toBe('walk');
    s = tripFix(s, fix(100, (t += 25_000)), NET);
    s = tripFix(s, fix(200, t + 10_000), NET);
    expect(s.stage).toBe('ride');
  });

  it('stays on the bus while it is held at a light short of the get-off stop', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    s = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: null });
    let t = T0;
    for (const x of [500, 1000, 1500, 1900]) s = tripFix(s, fix(x, (t += 60_000)), NET);
    // 50 m short of the stop, barely moving, for two minutes.
    for (let i = 0; i < 12; i++) s = tripFix(s, fix(1950 + i, (t += 10_000)), NET);
    expect(s.stage).toBe('getOff');
  });

  it('moves on when the rider got off somewhere else and walks away', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    s = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: null });
    let t = T0;
    for (const x of [500, 1000]) s = tripFix(s, fix(x, (t += 60_000)), NET);
    // Off at S2, walking north (away from the route) for two minutes.
    for (let i = 1; i <= 12; i++) s = tripFix(s, { ...at(1000, i * 13), at: (t += 10_000), accuracy: 8 }, NET);
    expect(s.stage).toBe('finalWalk');
  });

  it('a quiet re-plan at the same stop keeps the rider waiting through GPS drift', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    s = { ...s, last: fix(-45, T0 + 1000) }; // drifted outside the at-stop radius
    expect(tripReplan(s, s.itinerary).stage).toBe('wait');
  });

  it('does not take a bus from a traffic stop or a slow drift away from the stop', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    expect(s.stage).toBe('wait');
    // A bus-speed jump that stays near the stop (a GPS jitter or pulling forward at the light).
    s = tripFix(s, fix(60, T0 + 10_000), NET);
    expect(s.stage).toBe('wait');
    // Walking away, 1.5 m/s, past the stop's reach.
    for (let i = 1; i <= 20; i++) s = tripFix(s, fix(60 + i * 15, T0 + 10_000 + i * 10_000), NET);
    expect(s.stage).toBe('wait');
  });

  it('does not take a walker whose positions jump about for a rider, a position a second', () => {
    // Repeatable noise, about as far off as the accuracy says.
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const jump = (m: number) => m * 0.66 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    // Good positions jump anew each second; worse ones drift, about 20 s in one direction.
    for (const [accuracy, drift] of [
      [5, 0],
      [10, 0],
      [10, 0.95],
      [20, 0.95],
    ] as const)
      for (let walk = 0; walk < 10; walk++) {
        let [x, y] = [jump(accuracy), jump(accuracy)];
        const next = (was: number) => drift * was + Math.sqrt(1 - drift ** 2) * jump(accuracy);
        let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
        for (let i = 1; i <= 240; i++) {
          [x, y] = [next(x), next(y)];
          const f = { ...at(i * 1.3 + x, y), at: T0 + i * 1000, accuracy };
          s = tripFix(s, f, NET);
          if (i % 20 === 0) s = tripReplan(s, s.itinerary); // as each reading of the stop's times does
        }
        expect(s.stage, `accuracy ${accuracy}, walk ${walk}`).toBe('wait');
      }
  });

  it('still sees a bus leave as soon as it is away from the stop, at any rate of positions', () => {
    for (const every of [1, 3, 10, 20])
      for (const accuracy of [5, 20]) {
        let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
        let t = 0;
        while (s.stage === 'wait' && t < 120) {
          t += every;
          s = tripFix(s, fix(t * 7, T0 + t * 1000, accuracy), NET);
          if (t % 20 === 0) s = tripReplan(s, s.itinerary);
        }
        expect(s.stage).toBe('ride');
        // 150 m at 7 m/s, and the next position after that.
        expect(t, `every ${every} s, accuracy ${accuracy}`).toBeLessThanOrEqual(150 / 7 + every + 1);
      }
  });

  it('and a slow one, or one that stops every half minute, with poor positions', () => {
    const rides = { steady: (t: number) => 5 * t, stopping: (t: number) => 100 * Math.floor(t / 30) + 10 * Math.min(10, t % 30) };
    for (const [name, x] of Object.entries(rides))
      for (const accuracy of [10, 20, 35])
        for (const every of [1, 5]) {
          let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
          let t = 0;
          while (s.stage === 'wait' && t < 300) s = tripFix(s, fix(x((t += every)), T0 + t * 1000, accuracy), NET);
          expect(x(t), `${name}, accuracy ${accuracy}, every ${every} s`).toBeLessThanOrEqual(
            accuracy > 20 && name === 'steady' ? 1500 : 200,
          );
        }
  });

  it('ignores inaccurate and out-of-order fixes', () => {
    let s = tripTo(2150);
    s = tripFix(s, fix(0, T0 + 60_000, TRIP.maxAccuracyM + 1), NET);
    expect(s.stage).toBe('walk');
    s = tripFix(s, fix(-50, T0 + 60_000), NET);
    const before = s;
    expect(tripFix(s, fix(0, T0 + 30_000), NET)).toBe(before);
  });

  it('switches the leg to the route the rider actually took, keeping the get-off stop', () => {
    let s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    s = tripBoarded(s, { routeId: 'tpe:B', direction: 0, boarding: 0, alighting: 3, vehicle: null });
    const leg = currentBus(s) as BusLeg;
    expect([leg.routeId, leg.alighting, leg.to.locationId]).toEqual(['tpe:B', 3, 'tpe:S4']);
    expect(s.stage).toBe('ride');
    expect(stopsLeft(s)).toBe(3);
  });

  it('re-plans silently only before boarding', () => {
    const s = tripFix(tripTo(2150, -5), fix(-5, T0), NET);
    const other: Itinerary = { ...s.itinerary, arriveAt: s.itinerary.arriveAt - 10 * 60_000 };
    expect(tripReplan(s, other).itinerary).toBe(other);
    const riding = tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 4, vehicle: null });
    expect(tripReplan(riding, other)).toBe(riding);
  });
});

describe('BoardingDetector', () => {
  const cands = tripCandidates(NET, 'tpe:S0', 'tpe:S4');
  const report = (vehicle: VehicleKey, routeId: string, x: number, t: number): BusFix => ({
    vehicle,
    source: 'tpe',
    routeId,
    pathId: null,
    dir: 0,
    ...at(x),
    speedMps: 8,
    azDeg: 90,
    t,
    status: 'normal',
  });
  const poll = (fixes: BusFix[], receivedAt: number): Batch => ({ source: 'tpe', publishedAt: receivedAt, receivedAt, fixes, dropped: {} });

  it('names the route whose bus moves with the rider, not another candidate', () => {
    const d = new BoardingDetector(cands);
    for (let s = 0; s <= 60; s++) d.rider({ ...at(s * 8), at: T0 + s * 1000, accuracy: 8 });
    expect(d.wantsFeeds(T0 + 60_000)).toEqual(['tpe']);
    let m = null;
    for (const s of [0, 20, 40])
      m = d.batch(
        poll([report('tpe:B-1', 'tpe:B', s * 8, T0 + s * 1000), report('tpe:A-1', 'tpe:A', 1500, T0 + s * 1000)], T0 + (s + 15) * 1000),
      );
    expect(m?.candidate.routeId).toBe('tpe:B');
    expect(m?.vehicle).toBe('tpe:B-1');
    expect(d.wantsFeeds(T0 + 70_000)).toEqual([]);
  });

  it("ignores another city's poll (it would use up the poll budget)", () => {
    const d = new BoardingDetector(cands);
    for (let s = 0; s <= 60; s++) d.rider({ ...at(s * 8), at: T0 + s * 1000, accuracy: 8 });
    const ntpc = (t: number): Batch => ({ source: 'ntpc', publishedAt: t, receivedAt: t, fixes: [], dropped: {} });
    for (let i = 0; i < 40; i++) d.batch(ntpc(T0 + i * 1000));
    expect(d.wantsFeeds(T0 + 60_000)).toEqual(['tpe']);
  });

  it('names nothing while the rider stands at the stop', () => {
    const d = new BoardingDetector(cands);
    for (let s = 0; s <= 60; s++) d.rider({ ...at(0), at: T0 + s * 1000, accuracy: 8 });
    expect(d.wantsFeeds(T0 + 60_000)).toEqual([]);
    for (const s of [0, 20, 40]) d.batch(poll([report('tpe:A-1', 'tpe:A', 0, T0 + s * 1000)], T0 + (s + 15) * 1000));
    expect(d.match).toBeNull();
  });
});

describe('armed trip (trip detail)', () => {
  const armed = (departAt: number | null = null, fromX = -900) => {
    const s = tripTo(2100, fromX);
    return armTrip(s.destination, s.itinerary, { origin: at(fromX), departAt }, null, T0);
  };
  it('holds a plan from elsewhere with no fix and no guidance, all of it on the map', () => {
    const s = armed();
    expect(s.stage).toBe('armed');
    expect(s.last).toBeNull();
    expect(currentBus(s)?.from.locationId).toBe('tpe:S0');
    expect(remainingLegs(s)).toEqual(s.itinerary.legs);
    expect(armedReady(s, T0)).toBe(false);
    // A quiet re-plan never touches an armed trip.
    expect(tripReplan(s, s.itinerary)).toBe(s);
  });
  it('is in position near the first stop or at the chosen start, not anywhere else', () => {
    const s = armed();
    expect(tripFix(s, fix(-3000, T0), NET).armed?.inPlace).toBe(false);
    expect(tripFix(s, fix(-890, T0), NET).armed?.inPlace).toBe(true); // at the chosen start
    const near = tripFix(s, fix(-80, T0), NET);
    expect(near.armed?.inPlace).toBe(true);
    expect(near.stage).toBe('armed'); // the fix alone never activates: the controller checks the time too
    expect(armedReady(near, T0)).toBe(true);
    // Set off from the start toward the stop: still in position (on the way). Gone elsewhere since: not.
    const atStart = tripFix(s, fix(-890, T0), NET);
    expect(tripFix(atStart, fix(-500, T0 + 60_000), NET).armed?.inPlace).toBe(true);
    expect(tripFix(atStart, fix(-3000, T0 + 60_000), NET).armed?.inPlace).toBe(false);
    expect(tripFix(near, fix(-3000, T0 + 60_000), NET).armed?.inPlace).toBe(false);
  });
  it('takes only a recent fix at Start: an old one near the first stop does not start guidance', () => {
    const s = tripTo(2100, -900);
    const old = armTrip(s.destination, s.itinerary, { origin: at(-900), departAt: null }, fix(5, T0), T0 + TRIP.armFixMaxAgeMs + 1);
    expect([old.last, old.armed?.inPlace]).toEqual([null, false]);
    const fresh = armTrip(s.destination, s.itinerary, { origin: at(-900), departAt: null }, fix(5, T0), T0 + 1000);
    expect(fresh.armed?.inPlace).toBe(true);
  });
  it('waits for a later departure until shortly before its first ride', () => {
    const later = T0 + 2 * 3_600_000;
    const p = plan(NET, { from: at(-900), to: at(2100), departAt: later });
    const it = p.itineraries.find(i => i.legs.some(l => l.kind === 'bus'))!;
    let s = armTrip({ name: 'Place', ...at(2100) }, it, { origin: at(-900), departAt: later }, null, T0);
    s = tripFix(s, fix(-80, T0), NET);
    expect(armedReady(s, T0)).toBe(false);
    const from = armedFrom(s);
    // The earlier of the plan's own start (a long walk to the stop) and TRIP.armLeadMs before the first ride.
    expect(from).toBe(Math.min(it.departAt, currentBus(s)!.departAt - TRIP.armLeadMs));
    expect(from).toBeLessThanOrEqual(it.departAt);
    expect(armedReady(s, from - 1)).toBe(false);
    expect(armedReady(s, from)).toBe(true);
  });
  it('activates into the walk (or straight to waiting at the stop), from its last fix', () => {
    const away = tripActivate(tripFix(armed(), fix(-890, T0), NET), T0);
    expect(away.stage).toBe('walk');
    expect(away.armed).toBeUndefined();
    const there = tripActivate(tripFix(armed(), fix(5, T0), NET), T0);
    expect(there.stage).toBe('wait');
    // A fix this old no longer says where the rider is: walking, from wherever they are now.
    expect(tripActivate(tripFix(armed(), fix(5, T0), NET), T0 + TRIP.armFixMaxAgeMs + 1).stage).toBe('walk');
    // No fix at all ("Start now" with poor location): walking to the first stop.
    expect(tripActivate(armed(), T0).stage).toBe('walk');
    // Only an armed trip activates.
    const active = tripTo(2100);
    expect(tripActivate(active, T0)).toBe(active);
  });
});

describe('rowsAsPlanned', () => {
  const every = { routeId: 'tpe:A', direction: 0 as const, boarding: 0, alighting: 1, time: { kind: 'every' as const, min: 35 } };
  const leg = (o: object) => ({ kind: 'bus', routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 1, ...o }) as unknown as RideLeg;
  it("keeps the plan's own time until the stop has answered, never a frequency for the last bus", () => {
    const at = T0 + 14 * 60_000;
    const planned = (wait: string) => rowsAsPlanned([every], leg({ wait, departAt: at, last: true }), T0);
    expect(planned('timetable')).toEqual([{ ...every, time: { kind: 'listed', at }, last: true }]);
    expect(planned('live')).toEqual([{ ...every, time: { kind: 'updating' }, last: true }]);
    expect(planned('headway')).toEqual([every]);
    expect(rowsAsPlanned([every], leg({ wait: 'live', departAt: T0 - 1 }), T0)).toEqual([every]);
  });
});

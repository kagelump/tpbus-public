// @vitest-environment happy-dom
// features/plan/controller and view: the planner sheet's session (trip setup, headway plan first, then the live pass) and its HTML.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ASKED,
  PlanController,
  type Here,
  type PlanControllerDeps,
  type PlanTrip,
  type PlanView,
} from '../src/features/plan/controller';
import { planSheetHtml, PlanSheetView, type PlanSheetActions, type PlanSheetUi } from '../src/features/plan/view';
import { optionShape, pickOption, type OptionRow } from '../src/features/plan/model';
import { fareRegistry } from '../src/core/fares/engine';
import type { FareScheme } from '../src/core/fares/scheme';
import type { PlanEndpoint } from '../src/core/navigation';
import type { ArrivalsResult, RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { WalkGraph } from '../src/core/walking/graph';
import { WalkKind, encodeWalkPack, readWalkPack } from '../src/core/walking/pack';
import { routedWalks } from '../src/core/walking/provider';
import type { CityDays } from '../src/core/planner/departures';
import { parseRideTimes, RATIO_SCALE, RIDE_BANDS, RIDE_BUCKETS, rideBucket, type RideTimes } from '../src/core/planner/ride-times';

const T0 = Date.UTC(2026, 11, 9, 2, 0); // Wednesday 10:00 in Taipei
const ALL_DAY: RouteService = { first: '05:30', last: '23:00', peakHeadway: '0408', offPeakHeadway: '1020', note: null };
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / 100_900 });

/** One route east along four stops 600 m apart. */
function index(): StaticIndex {
  const ids = ['A', 'B', 'C', 'D'];
  const locations: Record<string, StopLocation> = {};
  ids.forEach((id, i) => (locations[`tpe:${id}`] = { id: `tpe:${id}`, name: `${id}站`, address: '', bearing: '', ...at(i * 600) }));
  const seq: RouteVisit[] = ids.map((id, i) => ({
    routeId: 'tpe:R',
    direction: 0,
    stopId: `tpe:R:${i}`,
    seq: i,
    locationId: `tpe:${id}`,
    name: `${id}站`,
  }));
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: { 'tpe:R': { id: 'tpe:R', name: '綠1', departure: '', destination: '', operator: '', service: { 0: ALL_DAY } } },
    sequences: { 'tpe:R:0': seq },
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

const DEST: PlanEndpoint = { kind: 'place', name: '目的地', poiId: 'n1', ...at(1850) };
const YOU_AT = at(-50);
const TRIP: PlanTrip = { from: { kind: 'you' }, to: DEST, departAt: null };
const FRESH: Here = { kind: 'fresh', ...YOU_AT };
const liveOk = async (): Promise<ArrivalsResult> =>
  ({
    provider: 'test',
    simulated: true,
    sourceUpdatedAt: T0,
    arrivals: [{ routeId: 'tpe:R', stopId: 'tpe:R:0', status: 'eta', etaSeconds: 240 } as never],
  }) as unknown as ArrivalsResult;

function controller(over: Partial<PlanControllerDeps> = {}, clock = { now: T0 }) {
  const idx = index();
  return new PlanController({
    index: () => idx,
    lang: () => 'zh-Hant',
    now: () => clock.now,
    arrivals: liveOk,
    here: () => FRESH,
    waitForFix: async () => FRESH,
    online: () => true,
    ...over,
  });
}

describe('a public holiday', () => {
  const HOLIDAY = Date.UTC(2026, 11, 25, 2, 0); // Friday 10:00 in Taipei
  it('is said of a plan: that a bus may not run, or that the city buses go by weekend times', async () => {
    const on = async (t: number, city: string) => {
      const idx = JSON.parse(JSON.stringify(index()).replaceAll('tpe:', `${city}:`)) as StaticIndex;
      const c = controller({ index: () => idx, online: () => false }, { now: t });
      await c.start(TRIP);
      expect(c.view.get().rows.length).toBeGreaterThan(0);
      return c.view.get().holiday;
    };
    expect(await on(HOLIDAY, 'thb')).toBe('unsure');
    expect(await on(HOLIDAY, 'tpe')).toBe('weekend');
    for (const city of ['thb', 'tpe']) expect(await on(HOLIDAY - 24 * 3600_000, city)).toBeNull();
  });
  it('leaves out a city bus without weekend service', async () => {
    const idx = index();
    idx.routes['tpe:R']!.service = { 0: { ...ALL_DAY, holidayFirst: null, holidayLast: null } };
    const rides = async (now: number) => {
      const c = controller({ index: () => idx, online: () => false }, { now });
      await c.start(TRIP);
      return c.view.get().itineraries.filter(it => it.legs.some(l => l.kind === 'bus')).length;
    };
    expect(await rides(HOLIDAY - 24 * 3600_000)).toBe(1);
    expect(await rides(HOLIDAY)).toBe(0);
  });
});

describe('a bus the live feed says does not run today', () => {
  /** 950 (every 5 minutes) and 208 (every 20) both from A to D, then 紅9 or 紅10 on from D to E. */
  const two = () => {
    const idx = index();
    const seq = idx.sequences['tpe:R:0']!;
    idx.locations['tpe:E'] = { id: 'tpe:E', name: 'E站', address: '', bearing: '', ...at(5000) };
    const route = (id: string, headway: string, stops: RouteVisit[]) => {
      idx.routes[id] = {
        ...idx.routes['tpe:R']!,
        id,
        name: id.slice(4),
        service: { 0: { ...ALL_DAY, peakHeadway: headway, offPeakHeadway: headway } },
      };
      idx.sequences[`${id}:0`] = stops.map((v, i) => ({ ...v, routeId: id, stopId: `${id}:${i}`, seq: i }));
    };
    const on = [seq[3]!, { ...seq[3]!, locationId: 'tpe:E', name: 'E站' }];
    route('tpe:950', '0505', seq);
    route('tpe:208', '2020', seq);
    route('tpe:9', '0505', on);
    route('tpe:10', '2020', on);
    delete idx.routes['tpe:R'];
    delete idx.sequences['tpe:R:0'];
    return idx;
  };
  const FAR: PlanEndpoint = { kind: 'place', name: '遠處', poiId: 'n9', ...at(5050) };
  const feed =
    (off: string[], asked: string[][] = []): PlanControllerDeps['arrivals'] =>
    async ids => {
      asked.push(ids);
      const idx = two();
      const arrivals = Object.values(idx.sequences)
        .flat()
        .filter(v => ids.includes(v.locationId!))
        .map(v => ({ ...v, status: off.includes(v.routeId) ? 'not_in_service' : 'not_departed', etaSeconds: null }));
      return { provider: 'test', simulated: true, sourceUpdatedAt: T0, arrivals } as unknown as ArrivalsResult;
    };
  const routes = (c: PlanController) => [
    ...new Set(
      c.view.get().itineraries.flatMap(it => it.legs.flatMap(l => (l.kind === 'bus' ? [l.routeId, ...(l.alsoRoutes ?? [])] : []))),
    ),
  ];
  const plans = {
    'leaving now': { departAt: null },
    'leaving later today': { departAt: T0 + 3 * 3600_000 },
    'arriving by a time today': { departAt: T0 + 3 * 3600_000, arrive: true as const },
  };
  for (const [name, when] of Object.entries(plans))
    it(`is left out, also after a change: ${name}`, async () => {
      const idx = two();
      const trip = { from: TRIP.from, to: FAR, ...when };
      const all = controller({ index: () => idx, arrivals: feed([]) });
      await all.start(trip);
      expect(routes(all)).toEqual(expect.arrayContaining(['tpe:950', 'tpe:9']));
      const c = controller({ index: () => idx, arrivals: feed(['tpe:950', 'tpe:9']) });
      const shown: string[][] = [];
      if (when.departAt) c.view.subscribe(() => shown.push(routes(c)));
      await c.start(trip);
      expect(routes(c).sort()).toEqual(['tpe:10', 'tpe:208']);
      expect(shown.flat()).not.toContain('tpe:950'); // not even for a moment
    });
  it('is planned as published for another day, and when the feed fails', async () => {
    const idx = two();
    const tomorrow = controller({ index: () => idx, arrivals: feed(['tpe:950', 'tpe:9']) });
    await tomorrow.start({ from: TRIP.from, to: FAR, departAt: T0 + 24 * 3600_000 });
    expect(routes(tomorrow)).toContain('tpe:950');
    const failed = controller({ index: () => idx, arrivals: () => Promise.reject(new Error('down')) });
    await failed.start({ from: TRIP.from, to: FAR, departAt: T0 + 3 * 3600_000 });
    expect(routes(failed)).toContain('tpe:950');
  });
  /** 950 and 紅9 off; the first `pending` answers lack them, as when one city's feed is still on its way. */
  const slowly = (pending: number, asked: string[][] = []): PlanControllerDeps['arrivals'] => {
    const full = feed(['tpe:950', 'tpe:9'], asked);
    return async ids => {
      const res = await full(ids);
      return asked.length > pending ? res : { ...res, arrivals: [], sourcePending: true };
    };
  };
  const LATER: PlanTrip = { from: TRIP.from, to: FAR, departAt: T0 + 3 * 3600_000 };
  it('is asked about again while a feed is still on its way', async () => {
    vi.useFakeTimers();
    try {
      const idx = two();
      for (const trip of [LATER, { ...LATER, arrive: true as const }]) {
        const c = controller({ index: () => idx, arrivals: slowly(3) });
        void c.start(trip);
        await vi.advanceTimersByTimeAsync(12_000);
        expect(routes(c).sort()).toEqual(['tpe:10', 'tpe:208']);
      }
      const asked: string[][] = [];
      const never = controller({ index: () => idx, arrivals: slowly(1000, asked) });
      void never.start(LATER);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(routes(never)).toContain('tpe:950');
      expect(asked.length).toBeLessThan(10);
    } finally {
      vi.useRealTimers();
    }
  });
  it('is asked about in a plan made again for data that came in meanwhile', async () => {
    vi.useFakeTimers();
    try {
      for (const trip of [LATER, { ...LATER, arrive: true as const }, { ...LATER, departAt: null }]) {
        // A route that was there at first is gone from the index that comes in: 950 takes its place.
        let idx = two();
        idx.routes['tpe:77'] = {
          ...idx.routes['tpe:950']!,
          id: 'tpe:77',
          name: '77',
          service: { 0: { ...ALL_DAY, peakHeadway: '0202', offPeakHeadway: '0202' } },
        };
        idx.sequences['tpe:77:0'] = idx.sequences['tpe:950:0']!.map(v => ({
          ...v,
          routeId: 'tpe:77',
          stopId: v.stopId.replace('950', '77'),
        }));
        delete idx.routes['tpe:950'];
        delete idx.sequences['tpe:950:0'];
        const answer = feed(['tpe:950', 'tpe:9']);
        const c = controller({
          index: () => idx,
          arrivals: async ids => {
            await new Promise(r => setTimeout(r, 300));
            idx = two();
            return answer(ids);
          },
        });
        void c.start(trip);
        await vi.advanceTimersByTimeAsync(12_000);
        expect(routes(c).sort()).toEqual(['tpe:10', 'tpe:208']);
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('is left out by each of two plans made while the feed answers', async () => {
    vi.useFakeTimers();
    try {
      for (const trip of [LATER, { ...LATER, arrive: true as const }]) {
        const idx = two();
        let rideTimes = (_: RideTimes | null) => {};
        let departures = (_: CityDays | null) => {};
        const answer = feed(['tpe:950', 'tpe:9']);
        const c = controller({
          index: () => idx,
          rideTimes: () => new Promise(r => (rideTimes = r)),
          departures: () => new Promise(r => (departures = r)),
          arrivals: async ids => (await new Promise(r => setTimeout(r, 4000)), answer(ids)),
        });
        void c.start(trip);
        await vi.advanceTimersByTimeAsync(5500); // shown without the feed's word
        rideTimes({ global: new Float64Array(RIDE_BUCKETS).fill(1), routes: new Map() });
        departures({ tpe: new Map(), ntpc: new Map() });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(routes(c).sort()).toEqual(['tpe:10', 'tpe:208']);
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not hold a plan back for a feed that does not answer, and takes the bus out when it does', async () => {
    vi.useFakeTimers();
    try {
      const idx = two();
      let answer = () => {};
      const c = controller({
        index: () => idx,
        arrivals: ids => new Promise(r => (answer = () => void feed(['tpe:950', 'tpe:9'])(ids).then(r))),
      });
      const done = c.start({ from: TRIP.from, to: FAR, departAt: T0 + 3 * 3600_000 });
      await vi.advanceTimersByTimeAsync(3000);
      await done;
      expect(routes(c)).toContain('tpe:950');
      answer();
      await vi.advanceTimersByTimeAsync(100);
      expect(routes(c)).not.toContain('tpe:950');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the last way there', () => {
  /** Leaving at `T0` + `min`, with the route's last bus 25 minutes after `T0`. */
  const ending = (clock: { now: number }) => {
    const idx = index();
    idx.routes['tpe:R']!.service = { 0: { ...ALL_DAY, last: '10:25' } };
    return controller({ index: () => idx, online: () => false }, clock);
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('stays on screen, and turns from "leave by" to "leave now" when that time comes', async () => {
    const clock = { now: T0 };
    const c = ending(clock);
    void c.start(TRIP);
    await vi.advanceTimersByTimeAsync(2000);
    const { lastStart } = c.view.get();
    expect(lastStart).toMatchObject({ now: false });
    expect(lastStart!.at).toBeGreaterThan(T0);
    clock.now = lastStart!.at;
    await vi.advanceTimersByTimeAsync(lastStart!.at - T0);
    expect(c.view.get().lastStart).toEqual({ at: lastStart!.at, now: true });
    clock.now += 10 * 60_000;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(c.view.get().lastStart).toEqual({ at: lastStart!.at, now: true });
  });
});

/**
 * Another city, no headways and no timetables: route 79 A→C, then 305 C→E, the only way there; and routes nobody would ride from A
 * (`idle` of them, off the other way).
 */
function otherCity(idle = 40): StaticIndex {
  const locations: Record<string, StopLocation> = {};
  const stop = (id: string, x: number) =>
    (locations[`txg:${id}`] = { id: `txg:${id}`, name: `${id}站`, address: '', bearing: '', ...at(x) });
  ['A', 'B', 'C', 'D', 'E'].forEach((id, i) => stop(id, i * 1500));
  stop('W', -3000);
  const routes: StaticIndex['routes'] = {};
  const sequences: StaticIndex['sequences'] = {};
  const route = (name: string, ids: string[]) => {
    routes[`txg:${name}`] = { id: `txg:${name}`, name, departure: '', destination: '', operator: '' };
    sequences[`txg:${name}:0`] = ids.map((id, i) => ({
      routeId: `txg:${name}`,
      direction: 0,
      stopId: `txg:${name}:${id}`,
      seq: i,
      locationId: `txg:${id}`,
      name: `${id}站`,
    }));
  };
  route('79', ['A', 'B', 'C']);
  route('305', ['C', 'D', 'E']);
  for (let i = 0; i < idle; i++) route(`idle${i}`, ['A', 'W']);
  return { ...index(), locations, routes, sequences };
}
const CITY_TRIP: PlanTrip = { from: { kind: 'you' }, to: { kind: 'place', name: '車站', poiId: 'n2', ...at(6050) }, departAt: null };
const nothing = async (): Promise<ArrivalsResult> => ({ provider: 'test', simulated: true, sourceUpdatedAt: null, arrivals: [] }) as never;
const row = (route: string, stop: string, etaSeconds: number) =>
  ({ routeId: `txg:${route}`, stopId: `txg:${route}:${stop}`, status: 'eta', etaSeconds, sourceUpdatedAt: T0, tier: 'mid' }) as const;

describe('PlanController with live sites asked one direction at a time', () => {
  /** Sites that answer with `answers` once asked about their pattern. */
  const sites = (answers: Record<string, ReturnType<typeof row>>, held: string[] = []) => {
    const asked: string[][] = [];
    const here = new Set(held);
    return {
      asked,
      sites: {
        canAsk: () => true,
        ask: async (keys: string[]) => {
          asked.push(keys);
          keys.forEach(k => here.add(k));
        },
        rows: () => Object.entries(answers).flatMap(([k, a]) => (here.has(k) ? [a] : [])),
      },
    };
  };
  const whens = (c: PlanController) =>
    c.view
      .get()
      .itineraries[0]!.legs.filter(l => l.kind === 'bus')
      .map(l => l.wait);

  it('asks only about the buses that make the trip, and plans with their times', async () => {
    const idx = otherCity();
    const s = sites({ 'txg:79:0': row('79', 'A', 120), 'txg:305:0': row('305', 'C', 30 * 60) });
    const c = controller({ index: () => idx, arrivals: nothing, sites: s.sites });
    const done = c.start(CITY_TRIP);
    expect(c.view.get().rows[0]).toMatchObject({ durationText: expect.stringMatching(/^約 \d+ 分＋候車$/), arriveText: '' });
    await done;
    expect(s.asked.flat().sort()).toEqual(['txg:305:0', 'txg:79:0']);
    const v = c.view.get();
    expect(v.liveNote).toBe('updated');
    expect(whens(c)).toEqual(['live', 'live']);
    expect(v.rows[0]!.durationText).not.toContain('候車');
    expect(v.rows[0]!.arriveText).toMatch(/ 到$/);
  });

  it('keeps "＋候車" where only one of the buses has a time', async () => {
    const idx = otherCity();
    const s = sites({ 'txg:79:0': row('79', 'A', 120) });
    const c = controller({ index: () => idx, arrivals: nothing, sites: s.sites });
    await c.start(CITY_TRIP);
    expect(whens(c)).toEqual(['live', 'unknown']);
    expect(c.view.get().rows[0]!.durationText).toContain('＋候車');
  });

  it("does not hold the city's own times back for the other sites", async () => {
    const idx = otherCity(0);
    let answer!: () => void;
    const s = sites({ 'txg:305:0': row('305', 'C', 30 * 60) });
    const c = controller({
      index: () => idx,
      arrivals: async () => ({ provider: 'test', simulated: true, sourceUpdatedAt: T0, arrivals: [row('79', 'A', 120)] }) as never,
      sites: { ...s.sites, ask: k => new Promise(r => (answer = () => (void s.sites.ask(k), r()))) },
    });
    const done = c.start(CITY_TRIP);
    await vi.waitFor(() => expect(c.view.get().status).toBe('live'));
    expect(c.view.get().liveNote).toBe('updating');
    expect(whens(c)).toEqual(['live', 'unknown']);
    answer();
    await done;
    expect(whens(c)).toEqual(['live', 'live']);
    expect(c.view.get().liveNote).toBe('updated');
  });

  it('says so when no site answered, also with the city feed down', async () => {
    const idx = otherCity();
    for (const arrivals of [nothing, () => Promise.reject(new Error('down'))]) {
      const c = controller({ index: () => idx, arrivals, sites: sites({}).sites });
      await c.start(CITY_TRIP);
      expect(c.view.get().liveNote).toBe('failed');
      expect(c.view.get().rows[0]!.durationText).toContain('＋候車');
    }
  });

  it('late at night, asks about the buses with no published hours before ruling them out', async () => {
    const idx = otherCity();
    const night = Date.UTC(2026, 11, 9, 15, 10); // 23:10
    const at23 = (r: ReturnType<typeof row>) => ({ ...r, sourceUpdatedAt: night }) as never;
    const s = sites({ 'txg:79:0': at23(row('79', 'A', 120)), 'txg:305:0': at23(row('305', 'C', 30 * 60)) });
    const c = controller({ index: () => idx, arrivals: nothing, sites: s.sites }, { now: night });
    await c.start(CITY_TRIP);
    expect(s.asked.flat().sort()).toEqual(['txg:305:0', 'txg:79:0']);
    expect(whens(c)).toEqual(['live', 'live']);
  });

  it('asks about the options shown first, and not about routes whose published hours are over', async () => {
    const idx = otherCity(0);
    const add = (name: string, service: RouteService) => {
      idx.routes[`txg:${name}`] = { ...idx.routes['txg:79']!, id: `txg:${name}`, name, service: { 0: service } };
      idx.sequences[`txg:${name}:0`] = ['A', 'E'].map((id, seq) => ({
        ...idx.sequences['txg:79:0']![0]!,
        routeId: `txg:${name}`,
        stopId: `txg:${name}:${id}`,
        seq,
        locationId: `txg:${id}`,
      }));
    };
    for (let i = 0; i < 20; i++) add(`over${i}`, { ...ALL_DAY, last: '09:00' });
    add('runs', ALL_DAY);
    const s = sites({ 'txg:runs:0': row('runs', 'A', 300) });
    const c = controller({ index: () => idx, arrivals: nothing, sites: s.sites });
    await c.start(CITY_TRIP);
    expect(s.asked[0]![0]).toBe('txg:runs:0');
    expect(s.asked.flat().filter(k => k.includes('over'))).toEqual([]);
    expect(whens(c)).toEqual(['live']);
  });

  it("keeps the rider's option on screen while a plan on the way lacks it", async () => {
    const idx = otherCity(0);
    // A second way there with a frequency; the city's times rule it out, then nothing brings it back.
    idx.routes['txg:slow'] = { ...idx.routes['txg:79']!, id: 'txg:slow', name: 'slow', service: { 0: ALL_DAY } };
    idx.sequences['txg:slow:0'] = ['A', 'E'].map((id, seq) => ({
      ...idx.sequences['txg:79:0']![0]!,
      routeId: 'txg:slow',
      stopId: `txg:slow:${id}`,
      seq,
      locationId: `txg:${id}`,
    }));
    let city!: () => void;
    let answer!: () => void;
    const s = sites({ 'txg:305:0': row('305', 'C', 30 * 60) });
    const c = controller({
      index: () => idx,
      arrivals: () =>
        new Promise(
          r =>
            (city = () =>
              r({
                sourceUpdatedAt: T0,
                arrivals: [row('79', 'A', 60), { ...row('slow', 'A', 0), status: 'last_bus_gone', etaSeconds: null }],
              } as never)),
        ),
      sites: { ...s.sites, ask: k => new Promise(r => (answer = () => (void s.sites.ask(k), r()))) },
    });
    const done = c.start(CITY_TRIP);
    const mine = c.view.get().rows.find(r => r.key.includes('slow'))!.key;
    c.select(mine);
    city();
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(c.view.get().selectedKey).toBe(mine);
    expect(c.view.get().rows.map(r => r.key)).toContain(mine);
    // The walking map comes in meanwhile: planned again, and still held.
    (c as unknown as { replanWithWalks(): void }).replanWithWalks();
    expect(c.view.get().selectedKey).toBe(mine);
    answer();
    await done;
    expect(c.view.get().rows.map(r => r.key)).not.toContain(mine);
    expect(c.view.get().optionGone).toBe(true);
  });

  it('keeps the options on screen while the first live times rule out every one and a site is still to answer', async () => {
    const T = Date.UTC(2026, 11, 9, 15, 10); // 23:10
    const idx = otherCity(0);
    delete idx.sequences['txg:305:0'];
    idx.sequences['txg:79:0']!.at(-1)!.locationId = 'txg:E'; // 79 goes all the way
    idx.routes['txg:79'] = { ...idx.routes['txg:79']!, service: { 0: { ...ALL_DAY, last: '23:50' } } };
    // No published hours: ruled out at night until its site shows it running.
    idx.routes['txg:coach'] = { id: 'txg:coach', name: 'coach', departure: '', destination: '', operator: '' };
    idx.sequences['txg:coach:0'] = idx.sequences['txg:79:0']!.map(v => ({
      ...v,
      routeId: 'txg:coach',
      stopId: v.stopId.replace('79', 'coach'),
    }));
    let answer!: () => void;
    const s = sites({ 'txg:coach:0': { ...row('coach', 'A', 300), sourceUpdatedAt: T } });
    const c = controller({
      index: () => idx,
      now: () => T,
      arrivals: async () =>
        ({
          sourceUpdatedAt: T,
          arrivals: [{ ...row('79', 'A', 0), status: 'last_bus_gone', etaSeconds: null, sourceUpdatedAt: T }],
        }) as never,
      sites: {
        ...s.sites,
        canAsk: k => k.includes('coach'),
        ask: k => new Promise(r => (answer = () => (void s.sites.ask(k), r()))),
      },
    });
    const done = c.start(CITY_TRIP);
    const mine = c.view.get().rows.find(r => r.key.includes('79'))!.key;
    c.select(mine);
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(c.view.get()).toMatchObject({ selectedKey: mine, liveNote: 'updating', first: null });
    answer();
    await done;
    expect(c.view.get().selectedKey).toContain('coach');
    expect(c.view.get()).toMatchObject({ selectedByUser: false, optionGone: true, liveNote: 'updated' });
  });

  it('asks about at most MAX_ASKED directions a plan', async () => {
    const idx = otherCity(0);
    for (let i = 0; i < 40; i++) {
      const name = `twin${i}`;
      idx.routes[`txg:${name}`] = { ...idx.routes['txg:79']!, id: `txg:${name}`, name };
      idx.sequences[`txg:${name}:0`] = idx.sequences['txg:79:0']!.map(v => ({
        ...v,
        routeId: `txg:${name}`,
        stopId: v.stopId.replace('79', name),
      }));
    }
    const s = sites({});
    const c = controller({ index: () => idx, arrivals: nothing, sites: s.sites });
    await c.start(CITY_TRIP);
    expect(new Set(s.asked.flat()).size).toBe(s.asked.flat().length);
    expect(s.asked.flat().length).toBe(MAX_ASKED);
  });
});

describe('PlanController', () => {
  it('shows the headway plan at once, then the live one, asking only for the stops near the origin', async () => {
    let asked: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller({
      arrivals: async ids => {
        asked = ids;
        await gate;
        return liveOk();
      },
    });
    const done = c.start(TRIP);
    const first = c.view.get();
    expect(first.status).toBe('ready');
    expect(first.liveNote).toBe('updating');
    expect(first.rows[0]!.seq.find(i => i.kind === 'ride')).toMatchObject({ ride: { when: { kind: 'every' } } });
    expect(first.from?.name).toBe('你的位置');
    expect(asked).toEqual(['tpe:A', 'tpe:B']);
    release();
    await done;
    const v = c.view.get();
    expect(v.status).toBe('live');
    expect(v.liveNote).toBe('updated');
    expect(v.rows[0]!.seq.find(i => i.kind === 'ride')).toMatchObject({ ride: { routes: ['綠1'], when: { kind: 'live', min: 4 } } });
    expect(v.rows[0]!.aria).toContain('搭 綠1，4 分後到站（即時），在 A站 上車');
    expect(v.steps.some(s => s.kind === 'ride')).toBe(true);
    expect(v.selectedKey).toBe(v.rows[0]!.key);
    // No fare data: the fare line stays hidden.
    expect(v.fareSummary).toBeNull();
    expect(v.rows[0]!.fareText).toBeNull();
  });

  it('plans again with measured ride times once they are in', async () => {
    let give!: (rt: RideTimes) => void;
    const c = controller({ rideTimes: () => new Promise(r => (give = r)) });
    await c.start(TRIP);
    const rideS = (it: PlanView['itineraries'][number]) => {
      const l = it.legs.find(x => x.kind === 'bus')!;
      return l.arriveAt - l.departAt;
    };
    const before = rideS(c.view.get().itineraries[0]!);
    // Route R runs twice as slow as estimated at this hour.
    const ratios = new Array(RIDE_BUCKETS).fill(0);
    ratios[rideBucket(T0)] = 2 * RATIO_SCALE;
    const b64 = (a: number[]) => Buffer.from(Uint8Array.from(a)).toString('hex');
    give(
      parseRideTimes({
        v: 1,
        bands: RIDE_BANDS.map(([a, b]) => [a, b]),
        global: new Array(RIDE_BUCKETS).fill(RATIO_SCALE),
        p: { 'tpe:R:0': [4, b64([RATIO_SCALE, RATIO_SCALE, RATIO_SCALE]), b64(ratios), b64(new Array(RIDE_BUCKETS).fill(0))] },
      })!,
    );
    await new Promise(r => setTimeout(r, 0));
    expect(rideS(c.view.get().itineraries[0]!)).toBeCloseTo(2 * before, -3);
    expect(c.network()).toBe(c.network()); // one timed network per time bucket, reused
  });

  it('asks for missing ride times again at the next plan only, not at every network() call', async () => {
    let asks = 0;
    const c = controller({ rideTimes: async () => (asks++, null) });
    await c.start(TRIP);
    await new Promise(r => setTimeout(r, 0));
    for (let i = 0; i < 5; i++) c.network();
    expect(asks).toBe(1);
    await c.start(TRIP);
    expect(asks).toBe(2);
  });

  it('waits for the published departures, plans with them, and asks again only after a failure or for another day', async () => {
    const idx = index();
    idx.routeIdByPath = { 'tpe:P1': 'tpe:R' };
    idx.routes['tpe:R']!.service = { 0: { ...ALL_DAY, peakHeadway: null, offPeakHeadway: null } };
    const asked: string[] = [];
    let answer: CityDays | null = null;
    const c = controller({
      index: () => idx,
      online: () => false,
      departures: async ({ at, have }) => (asked.push([new Date(at).toISOString().slice(0, 10), ...Object.keys(have)].join(' ')), answer),
    });
    const wait = () => c.view.get().itineraries[0]!.legs.find(l => l.kind === 'bus')!.wait;
    const settle = () => new Promise(r => setTimeout(r, 0));
    const far = { ...TRIP, departAt: T0 + 3600_000 };
    await c.start(far);
    expect(wait()).toBe('unknown');
    for (let i = 0; i < 3; i++) c.network();
    answer = { tpe: new Map([[1, [{ source: 'weekly', items: [{ kind: 'departure', time: '11:40', last: false }] }]]]) };
    await c.start(far);
    await settle();
    expect(wait()).toBe('timetable');
    expect(asked).toEqual(['2026-12-09', '2026-12-09']);
    // One city's failed: only the other is asked for, and the one in still counts.
    answer = { ntpc: new Map() };
    await c.start(far);
    await settle();
    expect(wait()).toBe('timetable');
    await c.start(far);
    expect(asked).toEqual(['2026-12-09', '2026-12-09', '2026-12-09 tpe']);
    await c.start({ ...TRIP, departAt: T0 + 25 * 3600_000 });
    expect(asked.at(-1)).toBe('2026-12-10');
  });

  it('loads each day once for a plan of tomorrow, priced and used beside the network of now', async () => {
    const asked: string[] = [];
    const c = controller({
      fareOf: undefined,
      loadFares: async () => fareRegistry([]),
      departures: async ({ at }) => (asked.push(new Date(at).toISOString().slice(0, 10)), { tpe: new Map(), ntpc: new Map() }),
    });
    let plans = 0;
    c.view.subscribe(() => plans++);
    await c.start({ ...TRIP, departAt: T0 + 25 * 3600_000 });
    for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
    const settled = plans;
    c.network();
    for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
    expect(asked).toEqual(['2026-12-10', '2026-12-09']);
    expect(plans).toBe(settled); // today's departures say nothing about tomorrow's plan
  });

  it("says at night that nothing runs, with the first departure of the morning by that day's timetable", async () => {
    const night = Date.UTC(2026, 11, 9, 18, 30); // Thursday 02:30 in Taipei
    const asked: string[] = [];
    const seen: string[] = [];
    const c = controller(
      {
        departures: async ({ at }) => (
          asked.push(new Date(at + 8 * 3600_000).toISOString().slice(0, 10)),
          { tpe: new Map(), ntpc: new Map() }
        ),
      },
      { now: night },
    );
    c.view.subscribe(v => seen.push(`${v.status} ${v.plan?.empty ?? ''} ${v.first?.clock ?? ''}`.trim()));
    await c.start(TRIP);
    const v = c.view.get();
    expect(v.first).toMatchObject({ clock: '05:30', day: '', stop: 'A站', ride: { routes: ['綠1'] } });
    expect(seen.filter(s => s.includes('noRoute')).every(s => s.endsWith('05:30'))).toBe(true); // never the bare "nothing" first
    expect(new Set(asked)).toEqual(new Set(['2026-12-10']));
    const html = planSheetHtml(v, 'zh-Hant', UI);
    expect(html).toContain('約 05:30');
    expect(html).toContain('data-act="first"');
    // The evening before, that is tomorrow.
    const evening = controller({}, { now: night - 2.6 * 3600_000 });
    await evening.start(TRIP);
    expect(planSheetHtml(evening.view.get(), 'zh-Hant', UI)).toContain('明天約 05:');
    expect(html).toContain('依時刻表約 05:30');
    await c.start({ ...TRIP, departAt: v.first!.leaveAt });
    expect(c.view.get().first).toBeNull();
    const opened = c.selected()!.itinerary.legs.find(l => l.kind === 'bus')!;
    expect([opened.routeId, opened.from.locationId]).toEqual(['tpe:R', 'tpe:A']); // the button opens the ride it named
    expect(c.view.get().rows.length).toBeGreaterThan(0);
  });

  describe("at night, when tonight's departures come in during the search for the morning", () => {
    const night = Date.UTC(2026, 11, 9, 14, 45); // Wednesday 22:45 in Taipei
    const real = globalThis.setTimeout;
    // The waits for data that is late (seconds) end at once.
    beforeEach(() => void vi.stubGlobal('setTimeout', (f: () => void, ms = 0) => real(f, ms >= 1000 ? 1 : ms)));
    afterEach(() => void vi.unstubAllGlobals());

    /** R by its hours (until `last`); S publishes none, but the city lists its 23:10, given on the `giveAt`-th pause of a search. */
    function setup(last: string, over: Partial<PlanControllerDeps>) {
      const idx = index();
      const r = idx.routes['tpe:R']!;
      r.service = { 0: { ...ALL_DAY, last } };
      const none = { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null };
      idx.routes['tpe:S'] = { ...r, id: 'tpe:S', name: '綠2', service: { 0: none } };
      idx.sequences['tpe:S:0'] = idx.sequences['tpe:R:0']!.map((v, i) => ({ ...v, routeId: 'tpe:S', stopId: `tpe:S:${i}` }));
      idx.routeIdByPath = { 'tpe:P1': 'tpe:S' };
      let give!: (d: CityDays) => void;
      const tonight = new Promise<CityDays>(res => (give = res));
      const gate = { giveIn: Infinity };
      const c = controller(
        {
          index: () => idx,
          departures: ({ at }) => (at < Date.UTC(2026, 11, 9, 20) ? tonight : Promise.resolve({ tpe: new Map(), ntpc: new Map() })),
          pause: async () => {
            if (--gate.giveIn === 0)
              give({
                tpe: new Map([[1, [{ source: 'weekly', items: [{ kind: 'departure', time: '23:10', last: false }] }]]]),
                ntpc: new Map(),
              });
            await new Promise(res => real(res, 0));
          },
          ...over,
        },
        { now: night },
      );
      const shown = () => ({ first: c.view.get().first, best: c.view.get().rows[0]?.aria ?? '' });
      return { c, gate, shown };
    }

    it("shows tonight's bus after the live pass", async () => {
      const gone = [0, 1, 2].map(i => ({ routeId: 'tpe:R', stopId: `tpe:R:${i}`, status: 'last_bus_gone', etaSeconds: null }));
      const { c, gate, shown } = setup('23:00', {
        arrivals: async () => ({ provider: 'test', simulated: true, sourceUpdatedAt: night, arrivals: gone }) as unknown as ArrivalsResult,
      });
      gate.giveIn = 3;
      await c.start(TRIP);
      expect(gate.giveIn).toBeLessThanOrEqual(0);
      expect(c.view.get().status).toBe('live');
      expect(shown()).toMatchObject({ first: null, best: expect.stringContaining('綠2') });
    });

    /** S stops for the night by the live feed; R runs again in the morning. */
    const stopped = async () =>
      ({
        provider: 'test',
        simulated: true,
        sourceUpdatedAt: night,
        arrivals: [0, 1, 2].map(i => ({ routeId: 'tpe:S', stopId: `tpe:S:${i}`, status: 'not_in_service', etaSeconds: null })),
      }) as unknown as ArrivalsResult;

    it('names no bus that the live times say has stopped for tonight, nor plans the later trip on it', async () => {
      const idx = index();
      const r = idx.routes['tpe:R']!;
      r.service = { 0: { ...ALL_DAY, last: '20:00' } };
      idx.routes['tpe:S'] = { ...r, id: 'tpe:S', name: '綠2', service: { 0: { ...ALL_DAY, first: '23:50', last: '23:59' } } };
      idx.sequences['tpe:S:0'] = idx.sequences['tpe:R:0']!.map((v, i) => ({ ...v, routeId: 'tpe:S', stopId: `tpe:S:${i}` }));
      let arrive!: (a: ArrivalsResult) => void;
      const c = controller({ index: () => idx, arrivals: () => new Promise(res => (arrive = res)) }, { now: night });
      const run = c.start(TRIP);
      while (c.view.get().status !== 'ready') await new Promise(res => real(res, 5));
      expect(c.view.get().first?.ride.routes).toEqual(['綠2']);
      const leaveAt = c.view.get().first!.leaveAt;
      arrive(await stopped());
      await run;
      expect(c.view.get().first).toMatchObject({ clock: '05:30' });
      expect(c.view.get().first!.ride.routes).not.toContain('綠2');
      await c.start({ ...TRIP, departAt: leaveAt });
      expect(
        c.view
          .get()
          .rows.map(x => x.aria)
          .join(),
      ).not.toContain('綠2');
    });

    it('names one when only the live times take the long way of tonight away', async () => {
      const late: CityDays = {
        tpe: new Map([[1, [{ source: 'weekly', items: [{ kind: 'departure', time: '01:00', last: false }] }]]]),
        ntpc: new Map(),
      };
      const days: PlanControllerDeps['departures'] = async ({ at }) =>
        at < Date.UTC(2026, 11, 9, 20) ? late : { tpe: new Map(), ntpc: new Map() };
      const without = setup('20:00', { departures: days, online: () => false });
      await without.c.start(TRIP);
      expect(without.shown()).toMatchObject({ first: null, best: expect.stringContaining('綠2') });
      const { c, shown } = setup('20:00', { departures: days, arrivals: stopped });
      await c.start(TRIP);
      expect(shown().first).toMatchObject({ clock: '05:30' });
    });

    it("shows tonight's bus after another plan of the same trip", async () => {
      let timed!: (rt: null | RideTimes) => void;
      const { c, gate, shown } = setup('20:00', { online: () => false, rideTimes: () => new Promise(res => (timed = res)) });
      await c.start(TRIP);
      expect(shown().first).toMatchObject({ clock: '05:30' });
      gate.giveIn = 3;
      const none = new Array(RIDE_BUCKETS).fill(RATIO_SCALE);
      timed(parseRideTimes({ v: 1, bands: RIDE_BANDS.map(([a, b]) => [a, b]), global: none, p: {} })!);
      await new Promise(res => real(res, 60));
      expect(gate.giveIn).toBeLessThanOrEqual(0);
      expect(shown()).toMatchObject({ first: null, best: expect.stringContaining('綠2') });
    });
  });

  it('keeps the headway plan when the live arrivals fail, and says so', async () => {
    const c = controller({ arrivals: () => Promise.reject(new Error('offline')) });
    await c.start(TRIP);
    expect(c.view.get().status).toBe('ready');
    expect(c.view.get().liveNote).toBe('failed');
    expect(c.view.get().rows.length).toBeGreaterThan(0);
  });

  it('plans offline from frequencies without asking for live arrivals', async () => {
    let asked = false;
    const c = controller({
      online: () => false,
      arrivals: async () => {
        asked = true;
        return liveOk();
      },
    });
    await c.start(TRIP);
    expect(asked).toBe(false);
    expect(c.view.get().liveNote).toBe('offline');
  });

  it('drops a superseded run, and forgets everything on release', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller({
      arrivals: async () => {
        await gate;
        return liveOk();
      },
    });
    const run = c.start(TRIP);
    c.release();
    release();
    await run;
    expect(c.view.get().status).toBe('idle');
  });

  it('never plans from nowhere: no fix asks for a start, a denied one says so', async () => {
    const c = controller({ here: () => ({ kind: 'none', denied: false }) });
    await c.start(TRIP);
    expect(c.view.get()).toMatchObject({ status: 'blocked', problem: 'noLocation', rows: [] });
    const d = controller({ here: () => ({ kind: 'none', denied: true }) });
    await d.start(TRIP);
    expect(d.view.get().problem).toBe('locationDenied');
  });

  it('waits for a fix on its way, then plans', async () => {
    let resolve!: (h: Here) => void;
    const c = controller({ here: () => ({ kind: 'locating' }), waitForFix: () => new Promise(r => (resolve = r)) });
    const run = c.start(TRIP);
    expect(c.view.get().status).toBe('locating');
    resolve(FRESH);
    await run;
    expect(c.view.get().status).toBe('live');
  });

  it('uses an older fix, labelled with its time', async () => {
    const c = controller({ here: () => ({ kind: 'last', ...YOU_AT, at: T0 - 20 * 60_000 }) });
    await c.start(TRIP);
    const v = c.view.get();
    expect(v.from?.name).toBe('你上次的位置（09:40）');
    expect(v.notice).toEqual({ kind: 'lastFix', at: '09:40' });
    expect(v.rows.length).toBeGreaterThan(0);
    // Too old: not used.
    const d = controller({ here: () => ({ kind: 'last', ...YOU_AT, at: T0 - 31 * 60_000 }) });
    await d.start(TRIP);
    expect(d.view.get().problem).toBe('noLocation');
  });

  it('asks for a missing end, and refuses the same place twice', async () => {
    const c = controller();
    await c.start({ ...TRIP, to: null });
    expect(c.view.get().problem).toBe('noDestination');
    await c.start({ ...TRIP, from: null });
    expect(c.view.get().problem).toBe('noOrigin');
    await c.start({ from: DEST, to: { ...DEST, name: '別名' }, departAt: null });
    expect(c.view.get().problem).toBe('same');
    await c.start({ from: { kind: 'pin', name: '', ...at(1840) }, to: DEST, departAt: null });
    expect(c.view.get().problem).toBe('same');
  });

  it('calls a very close trip a walk, keeping only what beats it', async () => {
    const c = controller();
    await c.start({ from: { kind: 'pin', name: '', ...at(1700) }, to: DEST, departAt: null });
    const v = c.view.get();
    expect(v.close).toBe(true);
    expect(v.rows.every(r => r.seq.every(i => i.kind === 'walk'))).toBe(true);
  });

  it('plans a leave-at trip from frequencies only, every time approximate', async () => {
    const c = controller();
    const departAt = T0 + 3 * 3600_000;
    await c.start({ ...TRIP, departAt });
    const v = c.view.get();
    expect(v.trip.departAt).toBe(departAt);
    expect(v.liveNote).toBeNull();
    expect(v.rows[0]!.seq.some(i => i.kind === 'ride' && i.ride.when?.kind === 'live')).toBe(false);
    // No ride reads as live, and the one clock time (the destination) is approximate.
    const rides = v.steps.filter(s => s.kind === 'ride');
    expect(rides.length).toBeGreaterThan(0);
    expect(rides.every(s => s.kind === 'ride' && s.ride.when?.kind !== 'live')).toBe(true);
    const times = v.steps.flatMap(s => (s.kind === 'place' && s.time ? [s.time] : []));
    expect(times).toHaveLength(1);
    expect(times[0]!.startsWith('約')).toBe(true);
  });

  it('turns a chosen time that is near or past into now, saying so when it passed', async () => {
    const c = controller();
    await c.start({ ...TRIP, departAt: T0 + 2 * 60_000 });
    expect(c.view.get().trip.departAt).toBeNull();
    expect(c.view.get().notice).toBeNull();
    await c.start({ ...TRIP, departAt: T0 - 60_000 });
    expect(c.view.get().trip.departAt).toBeNull();
    expect(c.view.get().notice).toEqual({ kind: 'timePassed' });
  });

  it('swaps the ends, pinning an older fix so it never poses as live', async () => {
    const c = controller();
    await c.start(TRIP);
    expect(c.swapped()).toEqual({ from: DEST, to: { kind: 'you' }, departAt: null });
    const d = controller({ here: () => ({ kind: 'last', ...YOU_AT, at: T0 - 60_000 }) });
    await d.start(TRIP);
    expect(d.swapped()).toEqual({ from: DEST, to: { kind: 'pin', name: '', ...YOU_AT }, departAt: null });
    await d.start({ ...TRIP, to: null });
    expect(d.swapped()).toBeNull();
  });

  it('notices the rider moving away from a plan from their location', async () => {
    const c = controller();
    await c.start(TRIP);
    expect(c.movedFrom(at(50))).toBe(false);
    expect(c.movedFrom(at(400))).toBe(true);
  });

  it('refreshes an old depart-now plan on return, keeping the option shown', async () => {
    const clock = { now: T0 };
    const c = controller({}, clock);
    await c.start(TRIP);
    const key = c.view.get().selectedKey;
    clock.now = T0 + 30_000;
    expect(await c.refresh()).toBe(false);
    clock.now = T0 + 2 * 60_000;
    expect(await c.refresh()).toBe(true);
    expect(c.view.get().selectedKey).toBe(key);
    expect(c.view.get().notice).toBeNull();
  });

  it('keeps no verdict from a refresh that a newer trip overtook', async () => {
    const clock = { now: T0 };
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    let gateNext = false;
    const c = controller(
      {
        arrivals: async () => {
          if (gateNext) {
            gateNext = false;
            await gate;
          }
          return liveOk();
        },
      },
      clock,
    );
    await c.start(TRIP, 'gone-option');
    clock.now = T0 + 2 * 60_000;
    gateNext = true;
    const refreshing = c.refresh();
    await new Promise(r => setTimeout(r, 0));
    // The rider picks another destination while the refresh's live pass is out: that is the trip now.
    await c.start({ ...TRIP, to: { kind: 'place', name: '別處', poiId: 'n2', ...at(1150) } });
    release();
    await refreshing;
    expect(c.view.get().trip.to).toMatchObject({ poiId: 'n2' });
    expect(c.view.get().notice).toBeNull();
    expect(c.view.get().optionGone).toBe(false);
  });

  it('holds an option only once the rider picks it', async () => {
    const c = controller();
    await c.start(TRIP);
    const key = c.view.get().selectedKey!;
    expect(c.view.get().selectedByUser).toBe(false);
    c.select(key);
    expect(c.view.get()).toMatchObject({ selectedKey: key, selectedByUser: true, optionGone: false });
  });

  it("comes back to the rider's option by its rides, and says so when it is gone", async () => {
    const c = controller();
    // Back with a boarding the plan now makes a stop later: the same rides, so the same option.
    await c.start(TRIP, 'w|tpe:R:0:1-3|w');
    const key = c.view.get().rows[0]!.key;
    expect(key).not.toBe('w|tpe:R:0:1-3|w');
    expect(c.view.get()).toMatchObject({ selectedKey: key, selectedByUser: true, optionGone: false });
    // Its route no longer serves the trip: the best option, said beside the other notice.
    const d = controller({ here: () => ({ kind: 'last', ...YOU_AT, at: T0 - 20 * 60_000 }) });
    await d.start(TRIP, 'w|tpe:X:0:0-3|w');
    const v = d.view.get();
    expect(v).toMatchObject({ selectedKey: v.rows[0]!.key, selectedByUser: false, optionGone: true, notice: { kind: 'lastFix' } });
    const html = planSheetHtml(v, 'zh-Hant', UI);
    expect(html).toContain('原本的選項現在不適用了');
    expect(html).toContain('可能已經不準');
  });

  it("holds the rider's option through the timetable pass, giving it up only when the live pass lacks it too", async () => {
    // A second, hourly route S from B straight to D, where R goes round by X: the timetable never offers it; a live S bus soon at B
    // makes R then S the best.
    const two = (): StaticIndex => {
      const idx = index();
      const r = idx.sequences['tpe:R:0']!;
      const x: RouteVisit = { ...r[2]!, stopId: 'tpe:R:x', locationId: 'tpe:X', name: 'X站' };
      return {
        ...idx,
        locations: {
          ...idx.locations,
          'tpe:X': { ...idx.locations['tpe:C']!, id: 'tpe:X', name: 'X站', lat: idx.locations['tpe:C']!.lat + 0.008 },
        },
        routes: {
          ...idx.routes,
          'tpe:S': {
            ...idx.routes['tpe:R']!,
            id: 'tpe:S',
            name: '藍2',
            service: { 0: { ...ALL_DAY, peakHeadway: '6060', offPeakHeadway: '6060' } },
          },
        },
        sequences: {
          'tpe:R:0': [r[0]!, r[1]!, r[2]!, x, r[3]!].map((v, i) => ({ ...v, seq: i })),
          'tpe:S:0': [r[1]!, r[3]!].map((v, i) => ({ ...v, routeId: 'tpe:S', seq: i, stopId: `tpe:S:${i}` })),
        },
      };
    };
    const live = async (): Promise<ArrivalsResult> =>
      ({
        provider: 'test',
        simulated: true,
        sourceUpdatedAt: T0,
        arrivals: [
          { routeId: 'tpe:R', stopId: 'tpe:R:0', status: 'eta', etaSeconds: 240 },
          { routeId: 'tpe:S', stopId: 'tpe:S:0', status: 'eta', etaSeconds: 600 },
        ],
      }) as unknown as ArrivalsResult;
    const KEY = 'w|tpe:R:0:0-1|tpe:S:0:0-1|w';
    for (const fails of [false, true]) {
      const idx = two();
      let gate: Promise<void> = Promise.resolve();
      const c = controller({
        index: () => idx,
        arrivals: async () => {
          await gate;
          if (fails) throw new Error('offline');
          return live();
        },
      });
      await c.start(TRIP);
      c.showAll(); // S is a similar option the sheet hides otherwise
      let release!: () => void;
      gate = new Promise<void>(r => (release = r));
      // Back (or a refresh) to the option the rider chose: the timetable pass has no S bus.
      const back = c.start(TRIP, KEY);
      await new Promise(r => setTimeout(r, 0));
      let v = c.view.get();
      expect(v.liveNote).toBe('updating');
      expect(v.rows.some(r => r.key === KEY)).toBe(false);
      expect(v).toMatchObject({ selectedByUser: true, optionGone: false });
      release();
      await back;
      v = c.view.get();
      if (fails) expect(v).toMatchObject({ liveNote: 'failed', selectedByUser: false, optionGone: true });
      else expect(v).toMatchObject({ liveNote: 'updated', selectedKey: KEY, selectedByUser: true, optionGone: false });
    }
  });

  it('refreshes an option the app picked without calling it gone', async () => {
    const clock = { now: T0 };
    const c = controller({}, clock);
    await c.start(TRIP, 'w|tpe:X:0:0-3|w');
    c.select(c.view.get().rows[0]!.key); // the rider takes the one offered
    clock.now = T0 + 2 * 60_000;
    await c.refresh();
    expect(c.view.get()).toMatchObject({ selectedByUser: true, optionGone: false });
    const d = controller({}, clock);
    await d.start(TRIP);
    clock.now = T0 + 4 * 60_000;
    await d.refresh();
    expect(d.view.get()).toMatchObject({ selectedByUser: false, optionGone: false });
  });

  it('waits for the stop catalog when opened before it is in, and not once closed', async () => {
    vi.useFakeTimers();
    try {
      let idx: StaticIndex | undefined;
      const c = controller({ index: () => idx as StaticIndex });
      const done = c.start(TRIP);
      await vi.advanceTimersByTimeAsync(1000);
      expect(c.view.get()).toMatchObject({ status: 'loading', rows: [] });
      idx = index();
      await vi.advanceTimersByTimeAsync(1000);
      await done;
      expect(c.view.get().status).toBe('live');
      expect(c.view.get().rows).toHaveLength(1);
      // Closed while waiting: the wait ends without a plan.
      idx = undefined;
      const closed = c.start(TRIP);
      c.release();
      await vi.advanceTimersByTimeAsync(1000);
      await closed;
      expect(c.view.get().status).toBe('idle');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prices the plan once fares load, and tries again after a failed load', async () => {
    let calls = 0;
    let fail = true;
    const reg = fareRegistry([]); // no scheme: every ride is unknown, which the row leaves out and the timeline says
    const c = controller({
      loadFares: async () => {
        calls++;
        if (fail) throw new Error('feed down');
        return reg;
      },
    });
    await c.start(TRIP);
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(c.view.get().fareSummary).toBeNull();
    fail = false;
    await c.start(TRIP);
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toBe(2);
    await c.start(TRIP);
    expect(calls).toBe(2); // loaded once
    expect(c.view.get().rows[0]!.fareText).toBeNull();
    expect(c.view.get().fareSummary).toBe('車資未知');
  });

  /** A price from the route's first stop to its last, and no other price: a ride counted on the wrong stop list has none. */
  const priced = (nt: number): FareScheme => ({
    id: 'test',
    version: '1',
    authorities: ['tpe'],
    transfers: [],
    passes: [],
    legFare: leg => {
      const from = leg.stopIds[leg.boarding],
        to = leg.stopIds[leg.alighting];
      const known = from === 'tpe:R:0' && to === 'tpe:R:3';
      return known
        ? { status: 'exact', price: { min: nt, max: nt }, reasons: [], provenance: null }
        : { status: 'unknown', reasons: ['noFareData'], provenance: null };
    },
  });
  const perStop = priced(15);
  /** The index with one more stop before the ride's first: every position moves by one. */
  const longer = (): StaticIndex => {
    const i = index();
    i.locations['tpe:Z'] = { ...i.locations['tpe:A']!, id: 'tpe:Z', name: 'Z站', ...at(-5000) };
    const seq = i.sequences['tpe:R:0']!;
    i.sequences['tpe:R:0'] = [{ ...seq[0]!, stopId: 'tpe:R:z', locationId: 'tpe:Z', name: 'Z站' }, ...seq].map((v, n) => ({
      ...v,
      seq: n,
    }));
    return i;
  };

  it('keeps the fare when a fresh index replaces the one the fares were loaded with', async () => {
    let idx = index();
    let loads = 0;
    let lang: 'zh-Hant' | 'en' = 'zh-Hant';
    const c = controller({ index: () => idx, lang: () => lang, loadFares: async () => (loads++, fareRegistry([perStop])) });
    await c.start(TRIP);
    await new Promise(r => setTimeout(r, 0));
    expect(c.view.get().rows[0]!.fareText).toBe('$15');
    // The fresh index comes in under the plan shown: a redraw prices the same rides on the stop lists they were planned on.
    idx = longer();
    lang = 'en';
    c.relabel();
    expect(c.view.get().rows[0]!.fareText).toBe('NT$15');
    expect(c.view.get().fareSummary).toBe('NT$15 · adult, card · other tickets differ');
    // Planned again on the fresh index: the fares already in price it.
    await c.start(TRIP);
    expect(c.view.get().rows[0]!.fareText).toBe('NT$15');
    expect(loads).toBe(1);
  });

  it('prices the plan when the index was replaced while the fares were loading', async () => {
    let idx = index();
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller({ index: () => idx, loadFares: async () => (await gate, fareRegistry([perStop])) });
    await c.start(TRIP);
    idx = longer();
    release();
    await new Promise(r => setTimeout(r, 0));
    expect(c.view.get().rows[0]!.fareText).toBe('$15');
  });

  it('loads day-old fares again with the next plan, keeping the old ones if that fails', async () => {
    const clock = { now: T0 };
    let loads = 0;
    const c = controller(
      {
        loadFares: async () => {
          if (++loads === 2) throw new Error('feed down');
          return fareRegistry([priced(loads === 1 ? 15 : 16)]);
        },
      },
      clock,
    );
    await c.start(TRIP);
    await new Promise(r => setTimeout(r, 0));
    clock.now = T0 + 24 * 3600_000;
    await c.start(TRIP);
    await new Promise(r => setTimeout(r, 0));
    expect(loads).toBe(2);
    expect(c.view.get().rows[0]!.fareText).toBe('$15');
    // The next plan asks once more; the new prices replace the old, and are kept.
    for (let i = 0; i < 2; i++) {
      await c.start(TRIP);
      await new Promise(r => setTimeout(r, 0));
      expect(loads).toBe(3);
      expect(c.view.get().rows[0]!.fareText).toBe('$16');
    }
  });

  it('keeps the shown option when the live pass moves its boarding by a stop', () => {
    expect(optionShape('w|tpe:R:0:3-9|w|ntpc:9:1:0-4|w')).toBe('tpe:R:0|ntpc:9:1');
    expect(optionShape('w|tpe:R:0:4-9|w|ntpc:9:1:0-4')).toBe(optionShape('w|tpe:R:0:3-9|w|ntpc:9:1:0-4|w'));
  });

  it('matches a train ride by its line and direction, whichever service runs', () => {
    expect(optionShape('w|metro:R-3:1:1:4-9|w')).toBe('metro:R:1');
    expect(optionShape('w|metro:R-1:1:1:2-7|w')).toBe(optionShape('w|metro:R-3:1:1:4-9|w'));
    expect(optionShape('metro:A-x:0:A21:0:0-5')).toBe('metro:A:0');
    expect(optionShape('w|metro:R-3:0:0:4-9|w')).not.toBe(optionShape('w|metro:R-3:1:1:4-9|w'));
    expect(optionShape('w|metro:BL-1:0:0:1-3|w')).not.toBe(optionShape('w|metro:BR-1:0:0:1-3|w'));
  });

  it("selects a new plan's best unless the rider chose, and says when the rider's choice is gone", () => {
    const keys = ['w|tpe:S:0:0-3|w', 'w|tpe:R:0:0-3|w'];
    // The app's pick: a new plan moves to its best; the same plan (reworded, priced) keeps it.
    expect(pickOption(keys, 'w|tpe:R:0:0-3|w', false, false)).toEqual({ key: keys[0], gone: false });
    expect(pickOption(keys, 'w|tpe:R:0:0-3|w', false, true)).toEqual({ key: keys[1], gone: false });
    expect(pickOption(keys, 'w|tpe:R:0:1-3|w', false, false)).toEqual({ key: keys[0], gone: false });
    // The rider's: by key, else by rides, else the best and gone.
    expect(pickOption(keys, 'w|tpe:R:0:0-3|w', true, false)).toEqual({ key: keys[1], gone: false });
    expect(pickOption(keys, 'w|tpe:R:0:1-3|w', true, false)).toEqual({ key: keys[1], gone: false });
    expect(pickOption(keys, 'w|tpe:X:0:0-3|w', true, false)).toEqual({ key: keys[0], gone: true });
    expect(pickOption([], 'w|tpe:X:0:0-3|w', true, false)).toEqual({ key: null, gone: false });
    expect(pickOption(keys, null, false, false)).toEqual({ key: keys[0], gone: false });
  });
});

const ROW: OptionRow = {
  key: 'k',
  label: null,
  labelText: '',
  minutes: 10,
  durationText: '約 10 分',
  arriveText: '10:10 到',
  fareText: null,
  seq: [],
  aria: '',
};

const UI: PlanSheetUi = { timePanel: null, maps: { target: 'apple', named: true }, now: T0 };

describe('planSheetHtml', () => {
  const base: PlanView = {
    trip: TRIP,
    from: { ...YOU_AT, name: '你的位置', you: true },
    to: { lat: 25, lon: 121.52, name: '目的地', you: false },
    status: 'loading',
    problem: null,
    notice: null,
    liveNote: null,
    close: false,
    plannedAt: T0,
    plan: null,
    first: null,
    rows: [],
    itineraries: [],
    hidden: 0,
    showAll: false,
    selectedKey: null,
    selectedByUser: false,
    optionGone: false,
    steps: [],
    fareSummary: null,
    withMetro: false,
    gaps: { metro: null, busOnly: false },
    holiday: null,
    lastStart: null,
  };
  it('says above the options that they may be the last ways there, and when to leave', () => {
    const at = Date.parse('2026-12-24T23:49:30+08:00');
    const ready = { ...base, status: 'ready' as const, rows: [ROW] };
    const html = (now: boolean, lang: 'en' | 'zh-Hant', ms = at) => planSheetHtml({ ...ready, lastStart: { at: ms, now } }, lang, UI);
    expect(html(true, 'en')).toContain('Maybe the last way there tonight. Leave now.</p>');
    expect(html(true, 'zh-Hant')).toContain('這可能是今晚最後的走法，請現在出發。');
    expect(html(false, 'en')).toContain('Maybe the last way there tonight. Leave by 23:49.');
    expect(html(false, 'zh-Hant', at - 8 * 3600_000)).toContain('這可能是今天最後的走法，請在 15:49 前出發。');
    expect(planSheetHtml(ready, 'en', UI)).not.toContain('last way');
  });
  it('says above the options that buses may differ on a public holiday', () => {
    const v = { ...base, status: 'ready' as const, rows: [ROW], holiday: 'unsure' as const };
    expect(planSheetHtml(v, 'en', UI)).toMatch(/Public holiday: some buses may run less often or not at all\.<\/p><ol class="pl-options"/);
    expect(planSheetHtml(v, 'zh-Hant', UI)).toContain('國定假日，部分公車可能減班或停駛。');
    expect(planSheetHtml({ ...v, holiday: 'weekend' }, 'en', UI)).toContain(
      '<p class="pl-gap">Public holiday: buses are planned on weekend times.</p>',
    );
    expect(planSheetHtml({ ...v, holiday: null }, 'en', UI)).not.toContain('holiday');
    const first = { leaveAt: T0, ride: { routes: ['90'], colorIndex: 0, when: null }, day: '', clock: '05:31', stop: 'A', arrive: '' };
    const night = planSheetHtml({ ...v, rows: [], plan: { itineraries: [], empty: 'noRoute' }, first }, 'en', UI);
    expect(night).toContain('Public holiday');
  });
  it('says which metro is missing above the options, and where there are none, that only buses were looked at', () => {
    const gaps = { metro: 'khh' as const, busOnly: true };
    const at = (hhmm: string) => ({ ...UI, now: Date.parse(`2026-12-09T${hhmm}:00+08:00`) });
    const ready = { ...base, status: 'ready' as const, withMetro: true, gaps };
    const row = { ...ROW, closingText: '92 末班 22:45 發車，可能已經過站' };
    const some = planSheetHtml({ ...ready, rows: [row] }, 'zh-Hant', UI);
    expect(some).toMatch(/只查公車。高雄捷運和輕軌還沒加入搭巴啦！<\/p><ol class="pl-options"/);
    expect(some).toContain('可能已經過站</span></button>');
    // From or to a city whose metro was looked at too, only what is missing.
    const mixed = planSheetHtml({ ...ready, gaps: { metro: 'khh', busOnly: false }, rows: [row] }, 'en', UI);
    expect(mixed).toMatch(/<p class="pl-gap">Kaohsiung's MRT/);
    expect(mixed).not.toContain('Buses only');
    const empty: PlanView = { ...ready, plan: { itineraries: [], empty: 'noRoute' } };
    expect(planSheetHtml(empty, 'en', at('23:33'))).toMatch(/No bus route found.*The Kaohsiung MRT may still be running/s);
    // In the small hours no metro runs.
    expect(planSheetHtml(empty, 'en', at('03:00'))).not.toContain('MRT');
    const first = { leaveAt: T0, ride: { routes: ['90'], colorIndex: 0, when: null }, day: '', clock: '05:31', stop: 'A', arrive: '' };
    const night = planSheetHtml({ ...empty, first }, 'en', at('23:33'));
    expect(night).toMatch(/No good bus there at this hour<\/p><p class="pl-state-line">The Kaohsiung MRT may still/);
    const taipei = planSheetHtml({ ...empty, first, gaps: { metro: null, busOnly: false } }, 'en', at('23:33'));
    expect(taipei).toContain('No good way there at this hour');
    expect(taipei).not.toContain('Kaohsiung');
  });
  it('shows the from / to box, swap and the time chip, and that it is planning', () => {
    const html = planSheetHtml(base, 'zh-Hant', UI);
    expect(html).toMatch(/data-end="from"[^>]*aria-label="出發地：你的位置，按兩下更改"/);
    expect(html).toMatch(/data-end="to"[^>]*aria-label="目的地：目的地，按兩下更改"/);
    const where = planSheetHtml(
      { ...base, trip: { ...base.trip, to: { kind: 'place', name: '目的地', lat: 25, lon: 121.52, where: '寶橋路 · 新店區' } } },
      'zh-Hant',
      UI,
    );
    expect(where).toMatch(/data-end="to"[^>]*aria-label="目的地：目的地，寶橋路 · 新店區，按兩下更改"/);
    expect(where).toContain('目的地<small>寶橋路 · 新店區</small>');
    const odd = planSheetHtml({ ...base, trip: { ...base.trip, to: { ...DEST, where: '<b>"x"' } } }, 'zh-Hant', UI);
    expect(odd).not.toContain('<b>"x"');
    expect(html).toContain('對調出發地和目的地');
    expect(html).toContain('現在出發 ▾');
    expect(html).toContain('規劃路線中');
    expect(html).toContain('到 目的地 的路線');
  });
  it('disables swap with an empty end, and asks for it', () => {
    const v: PlanView = { ...base, trip: { ...TRIP, to: null }, to: null, status: 'blocked', problem: 'noDestination' };
    const html = planSheetHtml(v, 'zh-Hant', UI);
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('要去哪裡？');
    expect(html).toContain('data-act="pick-to"');
  });
  it('asks for a start when there is no location, offering settings when denied', () => {
    const v: PlanView = { ...base, from: null, status: 'blocked', problem: 'locationDenied' };
    const html = planSheetHtml(v, 'zh-Hant', UI);
    expect(html).toContain('不知道你的位置');
    expect(html).toContain('到系統設定開啟定位');
    expect(html).toMatch(/data-end="from"[^>]*>.*選擇出發地/s);
    expect(planSheetHtml({ ...v, problem: 'noLocation' }, 'en', UI)).toContain('Turn on location');
  });
  it('from your location far outside the area, says so instead of the 1 km line', () => {
    const empty = { status: 'ready' as const, plan: { itineraries: [], empty: 'noStopsNearOrigin' as const } };
    const far: PlanView = { ...base, ...empty, from: { lat: 30.33, lon: 130.5, name: '你的位置', you: true } }; // Yakushima
    const html = planSheetHtml(far, 'zh-Hant', UI);
    expect(html).toContain('你的位置不在服務範圍內');
    expect(html).toContain('data-act="pick-from"');
    expect(html).not.toContain('1 公里內');
    expect(planSheetHtml(far, 'en', UI)).toContain('Your location is outside the service area');
    // A chosen start, or your location in the area, keeps the 1 km line.
    expect(planSheetHtml({ ...far, from: { ...far.from!, you: false } }, 'zh-Hant', UI)).toContain('出發地 1 公里內沒有公車站');
    expect(planSheetHtml({ ...base, ...empty }, 'zh-Hant', UI)).toContain('出發地 1 公里內沒有公車站');
    // Swapped: your far location is the destination.
    const swapped: PlanView = {
      ...base,
      status: 'ready',
      plan: { itineraries: [], empty: 'noStopsNearDestination' },
      from: { lat: 25, lon: 121.52, name: '目的地', you: false },
      to: { lat: 30.33, lon: 130.5, name: '你的位置', you: true },
    };
    const sw = planSheetHtml(swapped, 'zh-Hant', UI);
    expect(sw).toContain('你的位置不在服務範圍內');
    expect(sw).toContain('data-act="pick-to"');
  });
  it('labels the times as Taipei time only when the phone keeps another time zone', () => {
    const tz = vi.spyOn(Date.prototype, 'getTimezoneOffset');
    try {
      tz.mockReturnValue(-480);
      expect(planSheetHtml(base, 'zh-Hant', UI)).not.toContain('pl-tz');
      tz.mockReturnValue(-540); // Tokyo
      expect(planSheetHtml(base, 'zh-Hant', UI)).toContain('<span class="pl-tz">台北時間</span>');
      expect(planSheetHtml(base, 'en', UI)).toContain('Taipei time');
    } finally {
      tz.mockRestore();
    }
  });
  it('explains an empty plan, and marks the shown option', async () => {
    expect(planSheetHtml({ ...base, status: 'ready', plan: { itineraries: [], empty: 'noStopsNearDestination' } }, 'en', UI)).toContain(
      'No bus stops within 1 km of this place',
    );
    expect(planSheetHtml({ ...base, status: 'ready', plan: { itineraries: [], empty: 'noRoute' } }, 'zh-Hant', UI)).toContain(
      '搭巴啦沒有捷運資料',
    );
    // The puzzled bus buddy shows only when no bus was found, not when a stop is too far.
    expect(planSheetHtml({ ...base, status: 'ready', plan: { itineraries: [], empty: 'noRoute' } }, 'en', UI)).toContain('mascot-puzzled');
    expect(planSheetHtml({ ...base, status: 'ready', plan: { itineraries: [], empty: 'noStopsNearDestination' } }, 'en', UI)).not.toContain(
      'mascot',
    );
    const c = controller({ arrivals: () => Promise.reject(new Error('x')) });
    await c.start(TRIP);
    const html = planSheetHtml(c.view.get(), 'zh-Hant', UI);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('綠1');
    expect(html).toContain('沒有即時到站');
    expect(html).not.toContain('票價');
    // The selected option's timeline and its Start hand-off.
    expect(html).toContain('class="pl-steps"');
    expect(html).toMatch(/class="pl-start"[^>]*aria-label="開始，搭 綠1，[^"]*">.*<span>開始<\/span>.*綠1/s);
    // The final walk hands both ends to Apple Maps; the first, short one does not.
    expect(html.match(/class="pl-maps"/g)).toHaveLength(1);
    expect(html).toContain('https://maps.apple.com/?saddr=25.000000,121.517839&amp;daddr=25.000000,121.518335&amp;dirflg=w');
    expect(html).toContain('>在 Apple 地圖開啟 ↗</a>');
    expect(html).toContain('在 Apple 地圖開啟從');
    // The head and ✕ stay out of the scrolling list; Start is pinned below it. The option header is two lines: duration and label,
    // then arrival and fare.
    const scroll = html.indexOf('class="pl-scroll"');
    expect(html.indexOf('class="pl-close"')).toBeLessThan(scroll);
    expect(html.indexOf('class="pl-time-chip')).toBeGreaterThan(scroll);
    expect(html).toMatch(/<\/div><div class="pl-foot"><button type="button" class="pl-start"/);
    expect(html).toMatch(/class="pl-top"[^>]*><b class="pl-dur">[^<]*<\/b>.*?<\/span><span class="pl-sub"[^>]*><span class="pl-arrive">/s);
  });
  it('shows Start on a plan from elsewhere too, and hands over the first ride (a train too)', async () => {
    const c = controller({ arrivals: () => Promise.reject(new Error('x')) });
    await c.start(TRIP);
    const v = c.view.get();
    const elsewhere: PlanView = { ...v, from: { ...v.from!, you: false } };
    expect(planSheetHtml(elsewhere, 'zh-Hant', UI)).toContain('<span>開始</span>');
    // A plan that starts by train: Start hands over the train (the trip arms at its station).
    const rail = { colour: '#0070bd', pale: false, toward: '頂埔', express: false };
    const firstRide = elsewhere.steps.findIndex(s => s.kind === 'ride');
    const trainFirst: PlanView = {
      ...elsewhere,
      steps: elsewhere.steps.map((s, i) =>
        i === firstRide && s.kind === 'ride' ? { ...s, ride: { ...s.ride, routes: ['BL'], rail } } : s,
      ),
    };
    const calls: string[] = [];
    const el = document.createElement('div');
    const view = new PlanSheetView(
      el,
      { start: s => void calls.push(s.ride.routes[0]!) } as Partial<PlanSheetActions> as PlanSheetActions,
      { maps: () => UI.maps, now: () => T0 },
    );
    view.render(trainFirst, 'zh-Hant');
    el.querySelector<HTMLElement>('.pl-start')!.click();
    expect(calls).toEqual(['BL']);
  });
  it('names the other routes of a ride on a tap, and keeps them open, and the focus there, as the sheet updates', async () => {
    const c = controller();
    await c.start(TRIP);
    const v = c.view.get();
    const at = v.steps.findIndex(s => s.kind === 'ride');
    const withRoutes = (routes: string[]): PlanView => ({
      ...v,
      steps: v.steps.map((s, i) => (i === at && s.kind === 'ride' ? { ...s, ride: { ...s.ride, routes } } : s)),
    });
    const el = document.createElement('div');
    document.body.append(el);
    const view = new PlanSheetView(el, {} as PlanSheetActions, { maps: () => UI.maps, now: () => T0 });
    view.render(withRoutes(['1', '2', '3', '4', '5']), 'en');
    const others = () => el.querySelector<HTMLDetailsElement>('details.pl-others')!;
    expect([others().open, others().querySelector('summary')!.textContent, others().querySelector('p')!.textContent]).toEqual([
      false,
      'or 2 other routes',
      '4, 5',
    ]);
    others().open = true;
    others().querySelector('summary')!.focus();
    // One of them has stopped running meanwhile.
    view.render(withRoutes(['1', '2', '3', '5']), 'en');
    expect([others().open, others().querySelector('p')!.textContent]).toEqual([true, '5']);
    expect(document.activeElement).toBe(others().querySelector('summary'));
    el.remove();
  });
  it('plans to be there by a time: each card leads with when to leave, and no live time is used', async () => {
    const c = controller();
    const by = T0 + 90 * 60_000; // 11:30
    await c.start({ ...TRIP, departAt: by, arrive: true });
    const v = c.view.get();
    expect([v.status, v.trip.departAt, v.trip.arrive]).toEqual(['ready', by, true]);
    expect(v.itineraries.some(it => it.legs.some(l => l.kind === 'bus' && l.wait === 'live'))).toBe(false);
    expect(v.itineraries.length).toBeGreaterThan(0);
    for (const it of v.itineraries) {
      expect(it.arriveAt).toBeLessThanOrEqual(by);
      expect(it.departAt).toBeGreaterThan(T0);
    }
    expect(v.rows[0]!.durationText).toMatch(/^1[01]:\d\d 出發 · 11:\d\d 到$/);
    expect(v.rows[0]!.arriveText).toMatch(/^約 \d+ 分$/);
    expect(planSheetHtml(v, 'zh-Hant', UI)).toContain('11:30 前抵達 ▾');
    expect(planSheetHtml(v, 'en', UI)).toContain('Arrive by 11:30 ▾');
    // Too long for a line in large text: it breaks between the two times only.
    expect(planSheetHtml(v, 'en', UI)).toMatch(/is-open"><span>\d\d:\d\d 出發 ·<\/span> <span>\d\d:\d\d 到<\/span>/);
    // The day's last bus is marked on the card, for a later ride without a time of its own too.
    const lastRide = (when: null | undefined) =>
      v.rows.map(r => ({
        ...r,
        seq: r.seq.map(i =>
          i.kind === 'ride' ? { ...i, ride: { ...i.ride, last: true as const, ...(when === null ? { when } : {}) } } : i,
        ),
      }));
    for (const when of [undefined, null])
      expect(planSheetHtml({ ...v, rows: lastRide(when) }, 'en', UI)).toMatch(
        /class="pl-seq"[^\n]*<span class="last-bus" aria-hidden="true">Last bus</,
      );
    const open = v.itineraries.map(it => ({ ...it, legs: it.legs.map(l => (l.kind === 'bus' ? { ...l, guess: true as const } : l)) }));
    expect(planSheetHtml({ ...v, itineraries: open }, 'en', UI)).toContain('The wait is unknown, so you might not get there in time');
    expect(planSheetHtml({ ...v, itineraries: [...v.itineraries, ...open] }, 'en', UI)).toContain(
      'Where the wait is unknown, you might not',
    );
    expect(planSheetHtml(v, 'en', UI)).toContain('Allows for the longest waits, so you may arrive early');
    // Both ways round, the time is kept.
    expect(c.swapped()).toMatchObject({ departAt: by, arrive: true });
    // Too soon to be there.
    await c.start({ ...TRIP, departAt: T0 + 60_000, arrive: true });
    const none = planSheetHtml(c.view.get(), 'en', UI);
    expect(none).toContain('No way to arrive by 10:01');
    expect(none).toContain('Too soon: even leaving now may not get you there in time.');
    expect(none).toContain('data-act="now"');
  });
  it('does not start a trip on a second tap on Done, whose place Start takes', async () => {
    const c = controller();
    await c.start(TRIP);
    vi.useFakeTimers({ toFake: ['performance'] });
    const el = document.createElement('div');
    const start = vi.fn();
    const view = new PlanSheetView(el, { start, setDepartAt: () => {} } as Partial<PlanSheetActions> as PlanSheetActions, {
      maps: () => UI.maps,
      now: () => T0,
    });
    const tap = (sel: string) => el.querySelector<HTMLElement>(sel)?.click();
    const ready = c.view.get();
    view.render(ready, 'en');
    tap('.pl-time-chip');
    expect(el.querySelector('.pl-stale')!.hasAttribute('inert')).toBe(true); // the old time's options
    tap('.pl-time-done');
    view.render(ready, 'en');
    tap('.pl-start');
    vi.advanceTimersByTime(1500);
    view.render({ ...ready, status: 'loading' }, 'en');
    view.render(ready, 'en'); // the new time's trips
    tap('.pl-start');
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(900);
    tap('.pl-start'); // tapping on and on
    vi.advanceTimersByTime(900);
    tap('.pl-start');
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1100);
    tap('.pl-start');
    expect(start).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('sets when to leave or when to be there in the time panel, keeping a time the rider chose between the two', async () => {
    const c = controller();
    await c.start(TRIP);
    const el = document.createElement('div');
    const set: unknown[][] = [];
    const view = new PlanSheetView(
      el,
      { setDepartAt: (...a: unknown[]) => void set.push(a) } as Partial<PlanSheetActions> as PlanSheetActions,
      {
        maps: () => UI.maps,
        now: () => T0,
      },
    );
    view.render(c.view.get(), 'en');
    const tap = (sel: string) => el.querySelector<HTMLElement>(sel)!.click();
    tap('.pl-time-chip');
    expect([...el.querySelectorAll('.pl-seg-btn')].map(b => b.textContent)).toEqual(['Leave now', 'Leave at', 'Arrive by']);
    // Done takes Start's place at the sheet's bottom, in sight whatever the panel's height.
    expect([...el.querySelectorAll('.pl-foot button')].map(b => b.className)).toEqual(['pl-time-done']);
    tap('[data-mode="by"]');
    expect(el.querySelector('.pl-time-input')!.getAttribute('aria-label')).toBe('Arrival time');
    tap('[data-shift="15"]');
    expect(el.querySelector('[data-mode="by"]')!.getAttribute('aria-checked')).toBe('true');
    const at = T0 + 90 * 60_000; // 15 minutes on, an hour for the trip, 15 more
    tap('.pl-time-done');
    tap('.pl-time-chip');
    tap('[data-mode="by"]');
    tap('[data-mode="at"]');
    tap('.pl-time-done');
    // The line above the cards keeps its element (it is read out as it changes), with the look of what it says now.
    expect(el.querySelector('.pl-live-note')!.className).toBe('pl-live-note');
    view.render({ ...c.view.get(), trip: { ...TRIP, departAt: at, arrive: true } }, 'en');
    expect(el.querySelector('.pl-live-note')!.className).toBe('pl-live-note is-arrive');
    view.render(c.view.get(), 'en');
    // Chosen for arriving, then turned to leaving: it stays.
    tap('.pl-time-chip');
    tap('[data-mode="by"]');
    tap('[data-shift="15"]');
    tap('[data-mode="at"]');
    tap('.pl-time-done');
    expect(set).toEqual([
      [at, true],
      [T0 + 15 * 60_000, false], // a suggested time is suggested anew
      [at, false],
    ]);
  });
  it('says MRT before the first train of the steps, and not before the next', async () => {
    const c = controller();
    await c.start(TRIP);
    const v = c.view.get();
    const rail = { colour: '#0070bd', pale: false, toward: '頂埔', express: false };
    const ride = v.steps.find(s => s.kind === 'ride')! as Extract<PlanView['steps'][number], { kind: 'ride' }>;
    const train = (first: boolean): PlanView['steps'][number] => ({
      ...ride,
      ride: { ...ride.ride, routes: ['BL'], rail },
      ...(first ? { firstTrain: true as const } : {}),
    });
    const html = planSheetHtml({ ...v, steps: [train(true), train(false)] }, 'zh-Hant', UI);
    expect(html.match(/class="pl-mrt"/g)).toHaveLength(1);
  });
  it('shows Start for a leave-at trip too (it arms), and says its waits are frequencies', async () => {
    const c = controller();
    await c.start({ ...TRIP, departAt: T0 + 86_400_000 });
    const html = planSheetHtml(c.view.get(), 'zh-Hant', UI);
    expect(html).toContain('class="pl-start"');
    expect(html).toContain('明天 週四 10:00 出發');
    expect(html).toContain('pl-time-chip is-set');
  });
  it('opens the time panel with seven day chips and a native time field', () => {
    const html = planSheetHtml(base, 'zh-Hant', { ...UI, timePanel: { departAt: T0 + 86_400_000 + 30 * 60_000 } });
    expect(html.match(/class="pl-day"/g)).toHaveLength(7);
    expect(html).toMatch(/data-day="1" aria-checked="true" aria-label="明天，星期四，12 月 10 日"/);
    expect(html).toContain('type="time" class="pl-time-input" value="10:30"');
    expect(planSheetHtml(base, 'en', { ...UI, timePanel: { departAt: null } })).not.toContain('pl-day');
  });
  it('shows notices', () => {
    expect(planSheetHtml({ ...base, notice: { kind: 'lastFix', at: '09:40' } }, 'zh-Hant', UI)).toContain(
      '用的是 09:40 的位置，可能已經不準。',
    );
    expect(planSheetHtml({ ...base, notice: { kind: 'moved' } }, 'zh-Hant', UI)).toContain('data-act="replan"');
  });
  it('shows a fare when there is one', () => {
    const v = { ...base, status: 'ready' as const, plan: { itineraries: [] }, rows: [{ ...ROW, fareText: '$30' }] };
    expect(planSheetHtml(v, 'zh-Hant', UI)).toContain('<span class="pl-fare">$30</span>');
    const u = { ...v, rows: [{ ...ROW, fareText: null }] };
    // No fare (or an unknown one: fareRowText gives null) shows nothing on the row.
    expect(planSheetHtml(u, 'zh-Hant', UI)).not.toContain('pl-fare');
  });
  it('says on the card that a listed bus about to leave might be missed, in place of any label', () => {
    const when = { kind: 'sched' as const, min: 2, clock: '13:00', tight: true as const };
    const row = (w: typeof when | (Omit<typeof when, 'tight'> & { tight?: true })) => ({
      ...ROW,
      labelText: '最快',
      seq: [{ kind: 'ride' as const, ride: { routes: ['F815'], colorIndex: 0, when: w } }],
    });
    const v = { ...base, status: 'ready' as const, plan: { itineraries: [] }, rows: [row(when)] };
    expect(planSheetHtml(v, 'zh-Hant', UI)).toContain('<span class="pl-label is-tight">可能趕不上</span>');
    expect(planSheetHtml(v, 'en', UI)).toContain('>Might miss it</span>');
    expect(planSheetHtml(v, 'zh-Hant', UI)).not.toContain('最快');
    const sure = planSheetHtml({ ...v, rows: [row({ kind: 'sched', min: 9, clock: '13:07' })] }, 'zh-Hant', UI);
    expect(sure).toContain('<span class="pl-label">最快</span>');
  });
  it('offers the similar options it hid', () => {
    const v = { ...base, status: 'ready' as const, plan: { itineraries: [] }, rows: [ROW], hidden: 2 };
    expect(planSheetHtml(v, 'zh-Hant', UI)).toContain('另有 2 個選項');
    expect(planSheetHtml({ ...v, showAll: true }, 'zh-Hant', UI)).not.toContain('另有');
  });
  it('escapes the place name', () => {
    expect(planSheetHtml({ ...base, to: { ...base.to!, name: '<b>x</b>' } }, 'en', UI)).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('PlanController with the walking map', () => {
  /** A footway along the route's street, from behind the rider to past the destination. */
  const walkway = () => {
    const xs = [-300, 0, 600, 1200, 1800, 2400];
    const nodes = xs.map(x => [at(x).lat, at(x).lon] as [number, number]);
    const edges = xs.slice(1).map((_, i) => ({ u: i, v: i + 1, flags: WalkKind.Footway }));
    return routedWalks(new WalkGraph(readWalkPack(encodeWalkPack({ nodes, edges })), { minComponentNodes: 2 }));
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
  };

  it('waits for the walking map on the way rather than show straight-line walks that will change', async () => {
    let loads = 0;
    const c = controller({
      online: () => false,
      walks: async () => {
        loads++;
        return walkway();
      },
      pause: () => Promise.resolve(),
    });
    const done = c.start(TRIP);
    expect(c.view.get().status).toBe('loading');
    await done;
    const v = c.view.get();
    expect(v.status).toBe('ready');
    expect(v.liveNote).toBe('offline');
    const walks = v.steps.filter(s => s.kind === 'walk');
    expect(walks.length).toBeGreaterThan(0);
    expect(walks.every(w => w.aria.includes('依步道地圖') && !w.aria.includes('直線'))).toBe(true);
    // A second plan uses the map at once, without loading it again.
    await c.start({ ...TRIP, departAt: null });
    expect(c.view.get().steps.find(s => s.kind === 'walk')?.aria).toContain('依步道地圖');
    expect(loads).toBe(1);
  });

  it('gives one time for a very close walk: along the walking map, or the estimate until it is in', async () => {
    vi.useFakeTimers();
    try {
      // 150 m apart, 350 m on foot: up a side street, along and back down.
      const [a, b] = [at(1700), at(1850)];
      const north = (p: { lat: number; lon: number }): [number, number] => [p.lat + 100 / 111_320, p.lon];
      const nodes: [number, number][] = [[a.lat, a.lon], north(a), north(b), [b.lat, b.lon]];
      const edges = [0, 1, 2].map(u => ({ u, v: u + 1, flags: WalkKind.Footway }));
      const around = routedWalks(new WalkGraph(readWalkPack(encodeWalkPack({ nodes, edges })), { minComponentNodes: 2 }));
      let give!: (p: typeof around) => void;
      const c = controller({ online: () => false, walks: () => new Promise(r => (give = r)), pause: () => Promise.resolve() });
      const minutes = () => {
        const text = planSheetHtml(c.view.get(), 'zh-Hant', UI).replace(/ aria-label="[^"]*出發時間[^"]*"/g, '');
        return [...new Set([...text.matchAll(/(?:約 |~)(\d+)(?: 分|<)/g)].map(m => Number(m[1])))];
      };
      const done = c.start({ from: { kind: 'pin', name: '', ...a }, to: DEST, departAt: null });
      await vi.advanceTimersByTimeAsync(2500);
      await done;
      expect(minutes()).toEqual([3]);
      give(around);
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(minutes()).toEqual([5]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('plans with straight walks when the walking map is slow, then again along it once it is in', async () => {
    vi.useFakeTimers();
    try {
      let give!: (p: ReturnType<typeof walkway>) => void;
      const c = controller({ online: () => false, walks: () => new Promise(r => (give = r)), pause: () => Promise.resolve() });
      const done = c.start(TRIP);
      await vi.advanceTimersByTimeAsync(2500);
      await done;
      expect(c.view.get().steps.find(s => s.kind === 'walk')?.aria).toContain('直線');
      give(walkway());
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(c.view.get().steps.find(s => s.kind === 'walk')?.aria).toContain('依步道地圖');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for a slow walking map once per session, not before every plan', async () => {
    vi.useFakeTimers();
    try {
      const c = controller({ online: () => false, walks: () => new Promise(() => {}), pause: () => Promise.resolve() });
      const done = c.start(TRIP);
      await vi.advanceTimersByTimeAsync(0);
      expect(c.view.get().status).toBe('loading');
      await vi.advanceTimersByTimeAsync(2500);
      await done;
      expect(c.view.get().status).toBe('ready');
      // Another trip in the same session plans at once.
      const again = c.start({ ...TRIP, to: { kind: 'place', name: '別處', poiId: 'n2', ...at(1150) } });
      await vi.advanceTimersByTimeAsync(0);
      expect(c.view.get().status).toBe('ready');
      await again;
      // A new session waits again.
      c.release();
      const next = c.start(TRIP);
      await vi.advanceTimersByTimeAsync(0);
      expect(c.view.get().status).toBe('loading');
      await vi.advanceTimersByTimeAsync(2500);
      await next;
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps straight walks when the walking map fails to load', async () => {
    const c = controller({ online: () => false, walks: () => Promise.reject(new Error('404')), pause: () => Promise.resolve() });
    await c.start(TRIP);
    await settle();
    const v = c.view.get();
    expect(v.status).toBe('ready');
    expect(v.steps.find(s => s.kind === 'walk')?.aria).toContain('直線');
  });

  it('does not replan a released session when the map arrives', async () => {
    let give!: (p: ReturnType<typeof walkway>) => void;
    const c = controller({ online: () => false, walks: () => new Promise(r => (give = r)), pause: () => Promise.resolve() });
    const run = c.start(TRIP);
    c.release();
    give(walkway());
    await run;
    await settle();
    expect(c.view.get().status).toBe('idle');
  });

  it('does not replan an older trip onto a newer one that is blocked', async () => {
    let give!: (p: ReturnType<typeof walkway>) => void;
    const c = controller({ online: () => false, walks: () => new Promise(r => (give = r)), pause: () => Promise.resolve() });
    const first = c.start(TRIP);
    await c.start({ ...TRIP, to: null });
    give(walkway());
    await first;
    await settle();
    expect(c.view.get().status).toBe('blocked');
    expect(c.view.get().rows).toEqual([]);
  });

  it('plans with live arrivals and the walking map when the map lands during the live pass', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller({
      arrivals: async () => {
        await gate;
        return liveOk();
      },
      walks: async () => walkway(),
      pause: () => Promise.resolve(),
    });
    const done = c.start(TRIP);
    await settle();
    // The map is in while the arrivals are pending: walks along the map, the live note still "updating".
    expect(c.view.get().liveNote).toBe('updating');
    expect(c.view.get().steps.find(s => s.kind === 'walk')?.aria).toContain('依步道地圖');
    release();
    await done;
    const v = c.view.get();
    expect(v.status).toBe('live');
    expect(v.steps.find(s => s.kind === 'walk')?.aria).toContain('依步道地圖');
  });

  it('after a failed MRT load, plans the next trip at once, and again with the MRT when it lands', async () => {
    let calls = 0;
    let land!: (m: null) => void;
    const c = controller({
      metro: () => {
        calls++;
        return calls === 1 ? Promise.resolve(null) : new Promise(r => (land = r));
      },
    });
    await c.start(TRIP);
    expect(c.view.get().status).not.toBe('loading');
    // The next plan does not sit out the MRT's wait again.
    const t = Date.now();
    await c.start({ ...TRIP });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(calls).toBe(2);
    land(null);
  });
});

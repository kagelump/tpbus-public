// features/trip/controller: an armed trip (a plan from somewhere else, or for later) holds its detail and the first stop's live times,
// guides nothing, and becomes active by itself once the rider is in position and the time has come, or on "Start now".
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan } from '../src/core/planner/router';
import type { TripFix } from '../src/core/trip/trip';
import type { ArrivalsResult, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { TripController } from '../src/features/trip/controller';

const LAT0 = 25,
  LON0 = 121.5;
const at = (x: number) => ({ lat: LAT0, lon: LON0 + x / (111_195 * Math.cos((LAT0 * Math.PI) / 180)) });
const STOPS = { S0: 0, S1: 500, S2: 1000, S3: 1500 };
const locations: Record<string, StopLocation> = {};
for (const [id, x] of Object.entries(STOPS)) locations[`tpe:${id}`] = { id: `tpe:${id}`, name: id, address: '', bearing: '', ...at(x) };
const seq: RouteVisit[] = Object.keys(STOPS).map((s, i) => ({
  routeId: 'tpe:A',
  direction: 0,
  stopId: `tpe:A:${i}`,
  seq: i + 1,
  locationId: `tpe:${s}`,
  name: s,
}));
const SVC = { first: '00:00', last: '23:59', peakHeadway: '0810', offPeakHeadway: '0810', note: null };
const INDEX = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: { 'tpe:A': { id: 'tpe:A', name: 'A', departure: '', destination: '', operator: '', service: { 0: SVC } } },
  sequences: { 'tpe:A:0': seq },
  visitsByLocation: Object.fromEntries(seq.map(v => [v.locationId, [v]])),
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;
const NET = buildTransitNetwork(INDEX);
const T0 = Date.UTC(2026, 11, 11, 3, 0);
const DEST = { name: 'Place', ...at(1600) };

function setup(departAt: number | null = null, net = NET) {
  let now = T0;
  let current: TripFix | null = null;
  const fixFns: ((f: TripFix) => void)[] = [];
  const timers: { at: number; fn: () => void }[] = [];
  const asked: string[][] = [];
  const ended: number[] = [];
  const c = new TripController({
    index: () => INDEX,
    network: () => net,
    lang: () => 'en',
    now: () => now,
    arrivals: ids => {
      asked.push(ids);
      return Promise.resolve({ arrivals: [], fetchedAt: now } as unknown as ArrivalsResult);
    },
    fix: () => current,
    onFix: fn => {
      fixFns.push(fn);
      return () => fixFns.splice(fixFns.indexOf(fn), 1);
    },
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => timers.splice(timers.indexOf(t), 1);
    },
    ended: () => void ended.push(now),
  });
  const p = plan(net, { from: at(-600), to: DEST, departAt: departAt ?? T0 });
  const it = p.itineraries.find(i => i.legs.some(l => l.kind === 'bus'))!;
  const steps = () => [];
  c.start(DEST, it, { arm: { origin: at(-600), departAt }, steps });
  return {
    c,
    it,
    ended,
    asked,
    move(x: number) {
      current = { ...at(x), at: now, accuracy: 8 };
      for (const f of fixFns.slice()) f(current);
    },
    async tick(ms: number) {
      now += ms;
      for (const t of timers.splice(0).filter(t => t.at <= now)) t.fn();
      await Promise.resolve();
    },
  };
}

describe('TripController armed', () => {
  it('starts armed, shows the first stop with its arrivals asked for, and guides nothing', async () => {
    const t = setup();
    await Promise.resolve();
    expect(t.c.armed).toBe(true);
    expect(t.c.view.get()?.now.kind).toBe('armed');
    expect(t.asked[0]).toEqual(['tpe:S0']);
    expect(t.c.feeds()).toEqual([]);
    t.move(-3000); // far from it all
    expect(t.c.armed).toBe(true);
  });
  it('activates by itself once the rider reaches the first stop', () => {
    const t = setup();
    t.move(-20);
    expect(t.c.armed).toBe(false);
    expect(t.c.trip?.stage).toBe('wait');
    expect(t.c.view.get()?.now.kind).toBe('wait');
  });
  it('Start now activates from wherever the rider is', () => {
    const t = setup();
    t.c.startNow();
    expect(t.c.trip?.stage).toBe('walk');
  });
  it('a later departure waits in position until the first ride is close', async () => {
    const later = T0 + 3_600_000;
    const t = setup(later);
    t.move(-20);
    expect(t.c.armed).toBe(true);
    const v = t.c.view.get()!;
    if (v.now.kind !== 'armed') throw new Error(v.now.kind);
    expect(v.now.reason).toBe('later');
    await Promise.resolve();
    expect(t.asked).toEqual([]); // no arrivals read for a bus an hour away
    // The poll comes back every 20 s; the time arrives with the rider still standing there (no new fix).
    for (let i = 0; i < 200 && t.c.armed; i++) await t.tick(20_000);
    expect(t.c.armed).toBe(false);
    // Its fix is an hour old by then: walking until a fresh one places the rider at the stop.
    expect(t.c.trip?.stage).toBe('walk');
    t.move(-20);
    expect(t.c.trip?.stage).toBe('wait');
  });
  describe('with a rare listed bus', () => {
    // Listed at 11:20 and 13:30 (T0 is 11:00).
    const net = {
      ...NET,
      patterns: NET.patterns.map(p => ({
        ...p,
        service: { ...p.service!, peakHeadway: null, offPeakHeadway: null },
        departures: { dayAt: T0 - 11 * 3_600_000, leave: Float64Array.of(680, 810), outMin: Float64Array.of(0, 0), windows: [] },
      })),
    };
    /** Minutes the trip arrives later than planned, `min` further on with the rider at `x`. */
    const run = () => {
      const t = setup(null, net);
      expect(t.it.arriveAt).toBeLessThan(T0 + 40 * 60_000);
      const after = async (min: number, x: number) => {
        await t.tick(min * 60_000);
        t.move(x);
        await t.tick(20_000);
        for (let i = 0; i < 5; i++) await Promise.resolve();
        return Math.round((t.c.trip!.itinerary.arriveAt - t.it.arriveAt) / 60_000);
      };
      return { t, after };
    };
    it('waits on for it in the last minutes, and a little after, before turning to the next', async () => {
      const { t, after } = run();
      t.move(-20);
      expect(await after(17, -20)).toBe(0); // 11:17
      expect(await after(4, -20)).toBe(0); // 11:21, it may just be late
      expect(await after(11, -20)).toBe(130); // 11:33
    });
    it('walking, keeps it only while the rider can be about in time for it', async () => {
      const near = run();
      near.t.c.startNow();
      expect(await near.after(17, -150)).toBe(0);
      expect(near.t.c.trip?.stage).toBe('walk');
      const far = run();
      far.t.c.startNow();
      expect(await far.after(17, -600)).toBe(130);
    });
  });
  it('ends by itself long after its time when nobody went', async () => {
    const t = setup();
    t.move(-5000);
    for (let i = 0; i < 400 && t.c.trip; i++) await t.tick(20_000);
    expect(t.c.trip).toBeNull();
    expect(t.ended).toHaveLength(1);
    expect(t.ended[0]! - t.it.arriveAt).toBeGreaterThan(60 * 60_000);
  });
});

describe('TripController, a started trip never seen arriving', () => {
  it('is over an hour after the arrival it shows, with no fix since the start', async () => {
    const t = setup();
    t.c.startNow();
    for (let i = 0; i < 400 && t.c.trip; i++) await t.tick(20_000);
    expect(t.c.trip).toBeNull();
    expect(t.ended).toHaveLength(1);
    expect(t.ended[0]! - t.it.arriveAt).toBeGreaterThan(60 * 60_000);
    expect(t.ended[0]! - t.it.arriveAt).toBeLessThan(3 * 60 * 60_000);
  });
  it('goes on for a rider still waiting, whose arrival moves on', async () => {
    const t = setup();
    t.c.startNow();
    for (let i = 0; i < 100; i++) {
      await t.tick(60_000);
      t.move(-20);
      for (let k = 0; k < 5; k++) await Promise.resolve();
    }
    expect(t.c.trip?.stage).toBe('wait');
    expect(t.ended).toEqual([]);
  });
  it('not while the rider may be on a late bus boarded unseen: it is over three hours after its time', async () => {
    const t = setup();
    t.move(-20);
    for (let i = 0; i < 1000 && t.c.trip; i++) await t.tick(20_000);
    expect(t.ended).toHaveLength(1);
    // (Of the plan it made again from the stop, some minutes sooner.)
    expect(t.ended[0]! - t.it.arriveAt).toBeGreaterThan(2.7 * 60 * 60_000);
  });
  it('a bus held up on the way: its arrival moves on, and the walk after it still ends at the place', async () => {
    const t = setup();
    const shown = () => t.c.view.get()!.arrive;
    t.move(-20);
    await t.tick(10_000);
    t.move(100);
    for (const x of [200, 300, 400, 500, 600, 700]) {
      await t.tick(10_000);
      t.move(x);
    }
    expect(t.c.trip?.stage).toBe('ride');
    const before = shown();
    for (let i = 0; i < 240; i++) {
      await t.tick(20_000);
      t.move(700 + (i % 2));
    }
    expect(t.c.trip?.stage).toMatch(/ride|getOff/);
    const [h, m] = shown().slice(1).split(':').map(Number) as [number, number];
    const [h0, m0] = before.slice(1).split(':').map(Number) as [number, number];
    expect(h * 60 + m - (h0 * 60 + m0)).toBeGreaterThan(70);
    for (const x of [800, 900, 1000, 1100, 1200, 1300, 1400, 1490]) {
      await t.tick(10_000);
      t.move(x);
    }
    for (let x = 1495; t.c.trip && t.c.trip.stage !== 'arrived' && x < 1620; x += 10) {
      await t.tick(10_000);
      t.move(x);
    }
    expect(t.c.view.get()?.now.kind).toBe('arrived');
  });
});

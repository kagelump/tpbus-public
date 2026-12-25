// A started trip stays current: nothing is asked while the phone is locked and everything at once after it, the bus that pulled in keeps
// its times until the rider's position says whether they are on it, and what is left of a ride goes down, by the clock too.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMetroNetwork } from '../src/core/metro';
import { buildTransitNetwork } from '../src/core/planner/network';
import { railPath } from '../src/core/planner/rail';
import { plan, type RailLeg } from '../src/core/planner/router';
import { rideLeft } from '../src/core/trip/ride-left';
import { startTrip, tripFix, type TripFix, type TripState } from '../src/core/trip/trip';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';
import { TripController } from '../src/features/trip/controller';
import type { PresenceEvent } from '../src/ports';

const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / (111_195 * Math.cos((25 * Math.PI) / 180)) });
/** One road, a stop every 500 m; S (the rider's) is the second. */
const N = 12;
const stops = Array.from({ length: N }, (_, i) => `S${i}`);
const visits = stops.map((s, i) => ({ routeId: 'tpe:A', direction: 0, stopId: `A:${i}`, seq: i + 1, locationId: `tpe:${s}`, name: s }));
const indexOf = (service: object) =>
  ({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      stops.map((s, i) => [`tpe:${s}`, { id: `tpe:${s}`, name: s, address: '', bearing: 'E', ...at(500 * (i - 1)) }]),
    ),
    routes: { 'tpe:A': { id: 'tpe:A', name: 'A', departure: '', destination: '', operator: '', ...service } },
    sequences: { 'tpe:A:0': visits },
    visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v]])),
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  }) as unknown as StaticIndex;
/** No published frequency: with no live time, nothing is known. */
const SILENT = indexOf({});
const EVERY = indexOf({ service: { 0: { first: '00:00', last: '23:59', peakHeadway: '1818', offPeakHeadway: '1818', note: null } } });
/** A second route, B, along the same stops. */
const TWO = {
  ...EVERY,
  routes: { ...EVERY.routes, 'tpe:B': { ...EVERY.routes['tpe:A'], id: 'tpe:B', name: 'B' } },
  sequences: { ...EVERY.sequences, 'tpe:B:0': visits.map(v => ({ ...v, routeId: 'tpe:B', stopId: `B:${v.seq}` })) },
  visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v, { ...v, routeId: 'tpe:B', stopId: `B:${v.seq}` }]])),
} as unknown as StaticIndex;
const T0 = Date.UTC(2026, 11, 11, 3, 0);
const MIN = 60_000;

/** `feed`: the minutes to the next bus at S, the age of that word (ms), or null for a failure. */
async function start(index: StaticIndex, feed: (now: number) => { min: number; age?: number } | null, end = N - 1, x0 = 0) {
  const net = buildTransitNetwork(index);
  let now = T0;
  let fix: TripFix | null = { ...at(x0), at: now, accuracy: 8 };
  let onFix: (f: TripFix) => void = () => {};
  let timers: { at: number; fn: () => void }[] = [];
  let hidden = false;
  let followed = true;
  let tell: (e: PresenceEvent) => void = () => {};
  let asked = 0;
  let buzzed = 0;
  const to = at(500 * (end - 1));
  const c = new TripController({
    index: () => index,
    network: () => net,
    lang: () => 'en',
    now: () => now,
    arrivals: () => {
      asked++;
      const f = feed(now);
      if (!f) return Promise.reject(Error('offline'));
      const row: Partial<Arrival> = { routeId: 'tpe:A', stopId: 'A:1', status: 'eta', etaSeconds: f.min * 60 };
      return Promise.resolve({ arrivals: [{ ...row, sourceUpdatedAt: now - (f.age ?? 0) }], fetchedAt: now } as unknown as ArrivalsResult);
    },
    fix: () => fix,
    carriedPast: () => void buzzed++,
    following: () => followed,
    onFix: fn => ((onFix = fn), () => {}),
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(x => x !== t));
    },
    presence: { hidden: () => hidden, subscribe: fn => ((tell = fn), () => {}) },
  });
  const settle = async () => {
    for (let k = 0; k < 8; k++) await Promise.resolve();
  };
  c.start({ name: 'There', ...to }, plan(net, { from: at(x0), to, departAt: now }).itineraries[0]!);
  await settle();
  /** `ms` later, the clock moving in steps of 10 s, with a fix at `x` metres along at each (null: none). */
  const pass = async (ms: number, x: ((s: number) => number) | null, accuracy: (s: number) => number = () => 8) => {
    const from = now;
    while (now < from + ms) {
      now += 10_000;
      if (x) onFix((fix = { ...at(x((now - from) / 1000)), at: now, accuracy: accuracy((now - from) / 1000) }));
      const due = timers.filter(t => t.at <= now);
      timers = timers.filter(t => t.at > now);
      for (const t of due) t.fn();
      await settle();
    }
  };
  const row = () => {
    const n = c.view.get()!.now;
    return n.kind === 'wait' || n.kind === 'walk' ? n.rows[0]?.time : undefined;
  };
  return {
    c,
    pass,
    settle,
    row,
    now: () => now,
    asked: () => asked,
    buzzed: () => buzzed,
    follow: (v: boolean) => (followed = v),
    show: (v: boolean) => {
      hidden = !v;
      tell(v ? 'visible' : 'hidden');
    },
  };
}
const still = () => 0;

describe('a locked phone', () => {
  it('asks for nothing, then at once; until the answer, the last time counted down, with its age', async () => {
    const t = await start(SILENT, now => ({ min: Math.round(15 - (now - T0) / MIN) }));
    await t.pass(MIN, still);
    expect(t.row()).toEqual({ kind: 'live', min: 14 });
    t.show(false);
    const before = t.asked();
    await t.pass(4 * MIN, null);
    expect(t.asked()).toBe(before);
    t.show(true);
    expect(t.asked()).toBe(before + 1);
    expect(t.row()).toMatchObject({ kind: 'old', min: 10, ageMin: 4 });
    await t.settle();
    expect(t.row()).toEqual({ kind: 'live', min: 10 });
    await t.pass(MIN, still); // and goes on asking, once each time
    expect(t.asked()).toBe(before + 4);
  });
  it('past ten minutes, or with its bus due meanwhile, it is updating; never empty', async () => {
    const t = await start(SILENT, now => ({ min: Math.round(25 - (now - T0) / MIN) }));
    t.show(false);
    await t.pass(12 * MIN, null);
    t.show(true);
    expect(t.row()).toEqual({ kind: 'updating' });
    const soon = await start(EVERY, () => ({ min: 2 }));
    soon.show(false);
    await soon.pass(4 * MIN, null);
    soon.show(true);
    expect(soon.row()).toEqual({ kind: 'updating' });
  });
  it('without a signal it stays old, then says that it is updating, or the frequency', async () => {
    for (const [index, end] of [
      [SILENT, 'updating'],
      [EVERY, 'every'],
    ] as const) {
      let on = true;
      const t = await start(index, () => (on ? { min: 25 } : null));
      on = false;
      await t.pass(5 * MIN, still);
      expect(t.row()).toMatchObject({ kind: 'old', min: 20, ageMin: 5 });
      await t.pass(6 * MIN, still);
      expect(t.row()?.kind).toBe(end);
    }
  });
});

describe('at the last stop', () => {
  const END = 500 * (N - 2);
  /** On board to the last stop at 10 m/s, and there. */
  const ride = async (end = N - 1) => {
    const t = await start(EVERY, () => ({ min: 0 }), end);
    await t.pass(10_000, still);
    t.c.aboard();
    await t.pass(50 * (end - 1) * 1000, s => 10 * s);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'getOff', title: 'Get off here' });
    return t;
  };
  it('a phone that lies still sends no position: there all the same', async () => {
    const t = await ride();
    await t.pass(40_000, null);
    expect(t.c.view.get()!.now.kind).toBe('arrived');
  });
  it('a bus that only waits there and drives on: past the stop, and the trip stays open', async () => {
    const t = await ride(9);
    const from = 4_000;
    await t.pass(35_000, () => from);
    expect(t.c.view.get()!.now.kind).toBe('arrived');
    await t.pass(40_000, s => from + 10 * s);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'getOff', past: {} });
    expect(t.buzzed()).toBe(1);
    await t.pass(3 * MIN, () => from + 400);
    expect(t.c.view.get()?.now.kind).toBe('getOff');
    await t.pass(4 * 60 * MIN, null);
    expect(t.c.view.get()).toBeNull(); // still ends by itself when left open for hours
  });
  it('the same after a poor position at the stop', async () => {
    const t = await ride(9);
    const from = 4_000;
    await t.pass(
      60_000,
      () => from,
      s => (s === 30 ? 60 : 8),
    );
    expect(t.c.view.get()!.now.kind).toBe('arrived');
    await t.pass(30_000, s => from + 10 * s);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'getOff', past: {} });
  });
  it('off there and on foot along the route: no word of having passed it', async () => {
    const t = await ride(9);
    const from = 4_000;
    await t.pass(30_000, () => from);
    expect(t.c.view.get()!.now.kind).toBe('arrived');
    for (let k = 0; k < 6 && t.c.view.get(); k++) {
      const x = from + 25 * k;
      await t.pass(10_000, s => x + 2.5 * s); // hurrying: past 120 m before the trip closes
      expect(t.c.view.get()?.now.kind ?? 'arrived').toBe('arrived');
    }
    expect(t.buzzed()).toBe(0);
  });
  it('off there: the trip closes', async () => {
    const t = await ride();
    await t.pass(35_000, () => END);
    expect(t.c.view.get()!.now.kind).toBe('arrived');
    await t.pass(100_000, s => END - 1.3 * s);
    expect(t.c.view.get()).toBeNull();
  });
  it('not while the position is not followed: the last one may be old', async () => {
    const t = await ride();
    t.follow(false);
    await t.pass(40_000, null);
    expect(t.c.view.get()!.now.kind).toBe('getOff');
  });
  it('not by a position from before the phone was locked: the bus may have gone on', async () => {
    const t = await ride();
    t.show(false);
    await t.pass(2 * MIN, null);
    t.show(true);
    await t.pass(40_000, null);
    expect(t.c.view.get()!.now.kind).toBe('getOff');
  });
});

describe('getting on', () => {
  it('a bus whose old time runs out has not left the rider behind: nothing newer says so', async () => {
    for (const min of [2.5, 2.75, 3, 3.25, 3.5, 4]) {
      const t = await start(EVERY, now => ({ min, age: now - T0 }));
      for (let i = 0; i < 48; i++) {
        await t.pass(10_000, still);
        const { now } = t.c.view.get()!;
        expect('note' in now ? now.note : undefined, `${min} min`).toBeUndefined();
      }
    }
  });

  /** The awaited bus due in 2 min from T0; the next one 18 min after it. */
  const feed = (now: number) => ({ min: Math.max(0, (now - T0) / MIN <= 2.4 ? 2 - (now - T0) / MIN : 20 - (now - T0) / MIN) });
  const arrive = (t: Awaited<ReturnType<typeof start>>) => t.c.trip!.itinerary.arriveAt;

  it('on the bus that pulled in, the trip keeps its times, and shows its route and what is left before it is named', async () => {
    const t = await start(EVERY, feed);
    await t.pass(2 * MIN, still);
    expect(t.row()?.kind).toBe('arriving');
    const due = arrive(t);
    await t.pass(MIN, still); // the feed has gone on, the bus is at a light just past the stop
    expect(t.row()?.kind).toBe('arriving');
    expect(arrive(t) - due).toBeLessThan(MIN);
    const held = arrive(t);
    await t.pass(40_000, s => 5 * s);
    const v = t.c.view.get()!;
    if (v.now.kind !== 'ride') throw new Error(v.now.kind);
    expect(v.now.badge?.label).toBe('A');
    expect(v.now.stops).toMatch(/^~(9|10) stops$/);
    expect(v.now.minutes).toMatch(/^~\d+ min$/);
    expect(arrive(t)).toBe(held);
  });
  it('left behind at the stop, it goes on to the next bus and says that one has left', async () => {
    const t = await start(EVERY, feed);
    await t.pass(2 * MIN, still);
    const due = arrive(t);
    await t.pass(2.5 * MIN, still);
    expect(arrive(t) - due).toBeLessThan(MIN);
    await t.pass(1.5 * MIN, still);
    expect(t.row()).toMatchObject({ kind: 'live' });
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'wait', note: 'That bus has left' });
    expect(arrive(t) - due).toBeGreaterThan(15 * MIN);
    await t.pass(4 * MIN, still);
    expect(t.c.view.get()!.now).not.toHaveProperty('note');
  });
  it('a stray position along the road is not the ride', async () => {
    const t = await start(EVERY, feed);
    await t.pass(2 * MIN, still);
    for (let i = 0; i < 6; i++) await t.pass(20_000, s => (s > 10 ? 130 : 0));
    expect(t.c.trip!.stage).toBe('wait');
    await t.pass(3 * MIN, still);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'wait', note: 'That bus has left' });
  });
  it('unlocked on the bus at a red light, it waits to see it move', async () => {
    const t = await start(EVERY, feed);
    await t.pass(2 * MIN, still);
    const due = arrive(t);
    t.show(false);
    await t.pass(5 * MIN, null);
    t.show(true);
    await t.pass(50_000, () => 420);
    expect(arrive(t)).toBe(due);
    await t.pass(40_000, s => 420 + 6 * s);
    expect(t.c.trip!.stage).toBe('ride');
    expect(arrive(t)).toBe(due);
  });
  it('walking off along the road is not riding', async () => {
    const t = await start(EVERY, feed);
    await t.pass(2 * MIN, still);
    await t.pass(2 * MIN, s => 1.3 * s);
    expect(t.c.trip!.stage).not.toBe('ride');
  });
  it('walking off along the road is not riding, though the positions jump about and get better', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let r = seed;
      const noise = () => ((r = (r * 16807) % 2147483647) / 2147483647 - 0.5) * 16;
      const t = await start(EVERY, feed);
      await t.pass(2 * MIN, still);
      await t.pass(
        150_000,
        s => 1.3 * s + noise(),
        s => (s < 90 ? 25 : 8),
      );
      expect(t.c.trip!.stage, `seed ${seed}`).not.toBe('ride');
    }
  });
  it('locked with two buses that would do: unlocked on board, it does not claim which', async () => {
    const t = await start(TWO, feed);
    await t.pass(2 * MIN, still);
    expect(t.row()?.kind).toBe('arriving');
    t.show(false);
    await t.pass(5 * MIN, null);
    t.show(true);
    await t.pass(40_000, s => 1600 + 8 * s);
    const { now } = t.c.view.get()!;
    if (now.kind !== 'ride') throw new Error(now.kind);
    expect(now.badge).toBeFalsy();
  });
  it('locked as it came: unlocked far along the road, the rider is on it; still at the stop, it has left', async () => {
    for (const [x, stage] of [
      [1600, 'ride'],
      [0, 'wait'],
    ] as const) {
      const t = await start(EVERY, feed);
      await t.pass(2 * MIN, still);
      const due = arrive(t);
      t.show(false);
      await t.pass(5 * MIN, null);
      t.show(true);
      await t.pass(40_000, s => x && x + 8 * s);
      expect(t.c.trip!.stage).toBe(stage);
      if (x) expect(arrive(t)).toBe(due);
      else expect(t.c.view.get()!.now).toMatchObject({ note: 'That bus has left' });
    }
  });
  it('a bus held up on its last metres shows the feed’s own time', async () => {
    const t = await start(EVERY, now => ({ min: now - T0 < 2.2 * MIN ? Math.max(0, 2 - (now - T0) / MIN) : 3 }));
    await t.pass(2 * MIN, still);
    expect(t.row()?.kind).toBe('arriving');
    await t.pass(MIN, still);
    expect(t.row()).toEqual({ kind: 'live', min: 3 });
  });
});

it('driven past the stop, the trip says so and buzzes once; not again after a lock', async () => {
  const t = await start(EVERY, now => ({ min: Math.max(0, Math.round(2 - (now - T0) / MIN)) }), 9);
  await t.pass(2 * MIN, still);
  await t.pass(450_000, s => 9.6 * s); // the get-off stop, S9, is at 4000
  await t.settle();
  const v = t.c.view.get()!;
  expect(t.c.trip).toMatchObject({ stage: 'getOff', past: { sure: true } });
  expect(v.now).toMatchObject({
    title: 'You’ve passed S9',
    past: { short: 'Passed your stop, get off at the next one', note: 'Get off at the next stop, S10. About 9\u00a0min walk back.' },
  });
  expect(v.arrive).toBe('');
  expect(t.buzzed()).toBe(1);
  t.show(false);
  await t.pass(MIN, null);
  t.show(true);
  await t.pass(20_000, () => 4400);
  expect(t.buzzed()).toBe(1);
});

it('unlocked beyond the stop, with one position and no more: checks for 20 s, then says that it may be passed', async () => {
  const t = await start(EVERY, now => ({ min: Math.max(0, Math.round(2 - (now - T0) / MIN)) }), 9);
  await t.pass(2 * MIN, still);
  await t.pass(150_000, s => 9.6 * s);
  t.show(false);
  await t.pass(6 * MIN, null);
  t.show(true);
  const title = () => (t.c.view.get()!.now as { title?: string }).title;
  await t.pass(10_000, () => 4400);
  expect(title()).toBe('Checking where you are…');
  await t.pass(10_000, null);
  expect(title()).toBe('Checking where you are…');
  await t.pass(20_000, null);
  expect(title()).toBe('You may have passed your stop');
  expect(t.buzzed()).toBe(0);
});

it('locked at the boarding stop, or on the walk there, and unlocked past the get-off stop: says so', async () => {
  for (const x0 of [0, -300]) {
    const t = await start(EVERY, () => ({ min: 14 }), 9, x0);
    await t.pass(MIN, () => x0);
    expect(t.c.trip!.stage).toBe(x0 ? 'walk' : 'wait');
    t.show(false);
    await t.pass(12 * MIN, null);
    t.show(true);
    await t.settle();
    // At a light first: nothing tells yet, and the walk or wait at the boarding stop may be long over.
    await t.pass(30_000, () => 4400);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'wait', title: 'Checking where you are…', rows: [] });
    await t.pass(50_000, s => 4400 + 8 * s);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'getOff', title: expect.stringMatching(/past your stop|passed/) });
  }
});
it('looking at it now and then from where the rider stays: the times show, never "Checking"', async () => {
  const t = await start(EVERY, () => ({ min: 14 }), 9, -300);
  await t.pass(MIN, () => -300);
  for (const x of [-301, -340, -301]) {
    t.show(false);
    await t.pass(4 * MIN, null);
    t.show(true);
    await t.settle();
    await t.pass(10_000, () => x);
    expect(t.c.view.get()!.now).not.toHaveProperty('title');
    expect(t.row()).toBeTruthy();
  }
});
it('unlocked there on foot: checks for a minute at most, then plans from there', async () => {
  const t = await start(EVERY, () => ({ min: 14 }), 9, -300);
  await t.pass(MIN, () => -300);
  t.show(false);
  await t.pass(12 * MIN, null);
  t.show(true);
  await t.settle();
  await t.pass(90_000, () => 4400);
  expect(t.c.view.get()!.now).not.toMatchObject({ title: 'Checking where you are…' });
});

describe('what is left of a ride', () => {
  const metro = parseMetroNetwork(JSON.parse(readFileSync('public/geo/metro.json').toString('utf8')))!;
  const net = buildTransitNetwork({ ...SILENT, routes: {}, sequences: {}, visitsByLocation: {}, locations: {} }, metro);
  /** On board from the first station of a line to its last. */
  const ride = (p: (typeof net.patterns)[number]) => {
    const last = p.stops.length - 1;
    const end = (k: number) => ({ kind: 'stop' as const, locationId: '', lat: net.lat[p.stops[k]!]!, lon: net.lon[p.stops[k]!]! });
    const path = railPath(net.rail!, p.rail!.line, p.rail!.stations, 0, last);
    const leg = {
      kind: 'rail',
      routeId: p.routeId,
      direction: p.direction,
      boarding: 0,
      alighting: last,
      from: end(0),
      to: end(last),
      path,
    };
    const times = { readyAt: T0, departAt: T0, arriveAt: T0 + p.at[last]! * 1000 };
    const itinerary = { departAt: T0, arriveAt: times.arriveAt, transfers: 0, walkS: 0, waitS: 0, rideS: 0, legs: [{ ...leg, ...times }] };
    const onBus = { routeId: p.routeId, direction: p.direction, boarding: 0, alighting: last, vehicle: null };
    const s = startTrip({ name: '', ...end(last) }, itinerary as never, null);
    return { s: { ...s, stage: 'ride', onBus, reached: 0 } as TripState, leg: itinerary.legs[0] as unknown as RailLeg, path };
  };

  it('a train is placed along its track by the first position, on every line', () => {
    let checked = 0;
    for (const p of net.patterns) {
      if (!p.rail || p.stops.length < 3) continue;
      const { s, path } = ride(p);
      const off = (k: number, [lon, lat]: readonly [number, number]) =>
        Math.hypot(lon - net.lon[p.stops[k]!]!, lat - net.lat[p.stops[k]!]!);
      const on: number[] = [];
      for (let k = 0; k < p.stops.length; k++) {
        const m = path.map(q => off(k, q));
        on.push(m.indexOf(Math.min(...m)));
      }
      for (let k = 0; k + 2 < p.stops.length; k++) {
        if (on[k + 1]! <= on[k]! + 1) continue;
        const [lon, lat] = path[(on[k]! + on[k + 1]!) >> 1]!;
        expect(tripFix(s, { lat, lon, at: T0 + MIN, accuracy: 30 }, net).reached, `${p.routeId} after station ${k}`).toBe(k);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('goes down by the clock without a position, marked so, and never says that the rider is there', () => {
    const p = net.patterns.find(p => p.rail?.line === 'R' && p.stops.length > 10)!;
    const { s, leg, path } = ride(p);
    const seen = tripFix(s, { lon: path[0]![0], lat: path[0]![1], at: T0, accuracy: 20 }, net);
    const all = p.stops.length - 1;
    expect(rideLeft(net, leg, seen, T0)).toEqual({
      stops: all,
      stopsAbout: false,
      minutes: Math.round((leg.arriveAt - T0) / MIN),
      minutesAbout: false,
    });
    const third = rideLeft(net, leg, seen, T0 + (p.at[3]! + 20) * 1000)!;
    expect(third).toMatchObject({ stops: all - 3, stopsAbout: true, minutesAbout: true });
    expect(third.minutes).toBeLessThan((leg.arriveAt - T0) / MIN - 4);
    expect(rideLeft(net, leg, seen, leg.arriveAt + 30 * MIN)).toMatchObject({ stops: 1, minutes: 1, stopsAbout: true });
  });
});

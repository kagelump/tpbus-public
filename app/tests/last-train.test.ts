// @vitest-environment happy-dom
// After Start, the day's last train or bus leaves without the rider: the trip says so and offers a new plan, with no arrival time. And a
// station's name says which of its two buildings. On the real MRT network (metro.json) and a bus with a last departure.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { distM } from '../src/core/geo';
import type { Lang } from '../src/core/i18n';
import { isSecondBuilding, parseMetroNetwork } from '../src/core/metro';
import { buildTransitNetwork, SAME_STATION_M } from '../src/core/planner/network';
import { plan, type Itinerary, type PlanEnd, type RailLeg } from '../src/core/planner/router';
import type { TripFix } from '../src/core/trip/trip';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';
import { NAMED_TWICE, optionSteps } from '../src/features/plan/model';
import { TripController } from '../src/features/trip/controller';
import { tripMessage } from '../src/features/trip/model';
import { tripPillHtml, tripSheetHtml, TripSheetView } from '../src/features/trip/view';

const metro = parseMetroNetwork(JSON.parse(readFileSync('public/geo/metro.json').toString('utf8')))!;
const st = (id: string) => {
  const { lat, lon } = metro.stationById.get(id)!;
  return { lat, lon };
};
const north = (p: { lat: number; lon: number }, m: number) => ({ lat: p.lat + m / 111_195, lon: p.lon });
const clock = (time: string) => Date.parse(`2026-12-16T${time.length > 5 ? time : `${time}:00`}+08:00`);

/** One bus route past two stops, 05:00 to 23:00 by the timetable, every 10 minutes. */
const STOPS = { P: { lat: 25.2, lon: 121.7 }, Q: { lat: 25.23, lon: 121.7 }, R: { lat: 25.4, lon: 121.9 }, S: { lat: 25.5, lon: 121.9 } };
const visits = ['P', 'Q'].map((s, i) => ({
  routeId: 'tpe:B',
  direction: 0,
  stopId: `tpe:B:${i}`,
  seq: i + 1,
  locationId: `tpe:${s}`,
  name: s,
}));
/** And an hourly coach, 15:05 to 19:05, whose next trip can be further off than the planner waits. */
const coach = ['R', 'S'].map((s, i) => ({ routeId: 'kl:C', direction: 0, stopId: `kl:C:${i}`, seq: i, locationId: `tpe:${s}`, name: s }));
const SVC = { first: '05:00', last: '23:00', peakHeadway: '1010', offPeakHeadway: '1010', note: null };
const INDEX = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: Object.fromEntries(
    Object.entries(STOPS).map(([s, p]) => [`tpe:${s}`, { id: `tpe:${s}`, name: s, address: '', bearing: '', ...p }]),
  ),
  intercity: {
    live: {},
    timetable: {
      'kl:C:0': { trips: [905, 965, 1025, 1085, 1145].map(m => ({ days: 127, at: [m, m + 20], sub: '' })), headways: [], noService: [] },
    },
  },
  routes: {
    'kl:C': { id: 'kl:C', name: 'C', departure: '', destination: '', operator: '' },
    'tpe:B': { id: 'tpe:B', name: 'B', departure: '', destination: '', operator: '', service: { 0: SVC } },
  },
  sequences: { 'tpe:B:0': visits, 'kl:C:0': coach },
  visitsByLocation: Object.fromEntries([...visits, ...coach].map(v => [v.locationId, [v]])),
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;
const NET = buildTransitNetwork(INDEX, metro);

function start(
  from: PlanEnd,
  to: PlanEnd,
  hhmm: string,
  o: {
    arm?: boolean;
    departAt?: number;
    live?: { due: string; until: string };
    /** What the feed says of the bus at P (null: nothing); a throw: it does not answer. */
    feed?: (at: (time: string) => boolean) => Partial<Arrival> | null;
    pick?: (it: Itinerary) => boolean;
    lang?: Lang;
  } = {},
) {
  let now = clock(hhmm);
  let fix: TripFix | null = null;
  let onFix: (f: TripFix) => void = () => {};
  let timers: { at: number; fn: () => void }[] = [];
  const lang = o.lang ?? 'en';
  const c = new TripController({
    index: () => INDEX,
    network: () => NET,
    lang: () => lang,
    now: () => now,
    arrivals: () => {
      if (o.feed) {
        try {
          const says = o.feed(time => now >= clock(time));
          const row = { routeId: 'tpe:B', stopId: 'tpe:B:0', etaSeconds: null, sourceUpdatedAt: now, ...says };
          return Promise.resolve({ arrivals: says ? [row] : [], fetchedAt: now } as unknown as ArrivalsResult);
        } catch (e) {
          return Promise.reject(e as Error);
        }
      }
      if (!o.live) return Promise.resolve({ arrivals: [], fetchedAt: now } as unknown as ArrivalsResult);
      // A live time for the bus at P, with no newer row from `until` on.
      const sourceUpdatedAt = Math.min(now, clock(o.live.until));
      const etaSeconds = (clock(o.live.due) - sourceUpdatedAt) / 1000;
      const row = { routeId: 'tpe:B', stopId: 'tpe:B:0', status: 'eta', etaSeconds, sourceUpdatedAt };
      return Promise.resolve({ arrivals: [row], fetchedAt: now } as unknown as ArrivalsResult);
    },
    fix: () => fix,
    onFix: fn => ((onFix = fn), () => {}),
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(x => x !== t));
    },
  });
  const it = plan(NET, { from, to, departAt: o.departAt ?? now }).itineraries.find(o.pick ?? (i => i.legs.some(l => l.kind !== 'walk')))!;
  expect(it, 'a plan').toBeTruthy();
  c.start({ name: 'There', ...to }, it, {
    steps: (i, l, you) => optionSteps(i, INDEX, l, { origin: 'Here', originYou: you, destination: 'There' }),
    ...(o.arm ? { arm: { origin: from, departAt: o.departAt ?? null } } : {}),
  });
  /** Until `to`, polls every 20 s, with a fix at `p` each time (null: none comes). */
  const until = async (to: string | number, p: { lat: number; lon: number } | null, accuracy = 10) => {
    const end = typeof to === 'number' ? to : clock(to);
    while (now < end) {
      now += 20_000;
      if (p) onFix((fix = { ...p, at: now, accuracy }));
      const due = timers.filter(t => t.at <= now);
      timers = timers.filter(t => t.at > now);
      for (const t of due) t.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    return c.view.get()!;
  };
  return { c, it, until, sleep: (to: number) => void (now = to) };
}
const station = (id: string): PlanEnd => ({ ...st(id), station: id });
const last = (it: Itinerary) => (it.legs.find(l => l.kind === 'rail') as RailLeg).lastTrainAt!;

describe('the last train', () => {
  it('stays behind: first the walk may miss it, then it has gone; no arrival time either way', async () => {
    const t = start(station('A1'), station('A12'), '23:20');
    expect(last(t.it)).toBe(clock('23:38'));
    const near = north(st('A1'), 700);
    let v = await t.until('23:22', near);
    expect([v.now.kind, v.arrive === '', v.late]).toEqual(['walk', false, undefined]);
    v = await t.until('23:35', near);
    expect([v.now.kind, v.arrive, v.late]).toEqual(['walk', '', 'You might miss the last train']);
    const end = v.steps.at(-1)!;
    expect(end).toMatchObject({ kind: 'place', role: 'destination', time: null, aria: 'There' });
    v = await t.until('23:41', near);
    expect(v.now).toMatchObject({ kind: 'missed', title: 'Last train has left', train: { line: 'A' } });
    expect([v.arrive, v.steps]).toEqual(['', []]);
    // Planned again, in the sheet; no time in the pill.
    expect(tripPillHtml(v, 'en')).not.toMatch(/\d\d:\d\d/);
    expect(tripSheetHtml(v, 'en')).toContain('data-act="again"');
    expect(tripSheetHtml(v, 'en')).toContain('last 23:38');
  });
  it('still on the platform after it left (a fix says so); with no fix since, the rider may be on it', async () => {
    const seen = start(station('A1'), station('A12'), '23:20');
    await seen.until('23:37', st('A1'));
    expect(seen.c.trip!.stage).toBe('wait');
    expect(seen.c.view.get()!.now.kind).toBe('wait');
    expect((await seen.until('23:42', st('A1'))).now.kind).toBe('missed');

    const silent = start(station('A1'), station('A12'), '23:20');
    await silent.until('23:30', st('A1'));
    const v = await silent.until('23:59', null);
    expect(v.now.kind).toBe('wait');
    expect(v.arrive).toMatch(/^~00:\d\d$/);
  });
  it('caught, it is not missed: on board after its time, the arrival stands', async () => {
    const t = start(station('A1'), station('A12'), '23:20');
    await t.until('23:37', st('A1'));
    const path = (t.it.legs.find(l => l.kind === 'rail') as RailLeg).path;
    const mid = path[Math.floor(path.length / 3)]!;
    const v = await t.until('23:50', { lon: mid[0]!, lat: mid[1]! });
    expect(v.now.kind).toMatch(/ride|getOff/);
    expect(v.arrive).toMatch(/^~00:\d\d$/);
  });
  it('missed, or never seen arriving, the trip ends by itself in the night', async () => {
    const hour = 3_600_000;
    for (const p of [st('A1'), null, north(st('A12'), 400)]) {
      const t = start(station('A1'), station('A12'), '23:20');
      await t.until('23:30', st('A1'));
      await t.until(clock('23:59'), p);
      expect(t.c.trip).not.toBeNull();
      await t.until(clock('23:59') + 4 * hour, p);
      expect(t.c.trip).toBeNull();
    }
  });
  describe('held up on board', () => {
    const minute = 60_000;
    /** On an Airport line train a third of the way along, at the plan's time for that. */
    const ride = async () => {
      const t = start(station('A1'), station('A12'), '12:00');
      const rail = t.it.legs.find(l => l.kind === 'rail') as RailLeg;
      await t.until(rail.departAt - 20_000, st('A1'));
      const i = Math.floor(rail.path.length / 3);
      const at = (k: number) => ({ lon: rail.path[k]![0]!, lat: rail.path[k]![1]! });
      await t.until(rail.departAt + (rail.arriveAt - rail.departAt) / 3, at(i));
      expect(t.c.trip!.stage).toBe('ride');
      const arrives = () => {
        const [h, m] = t.c.view.get()!.arrive.slice(1).split(':');
        return Number(h) * 60 + Number(m);
      };
      const late = () => arrives() - Math.floor((t.it.arriveAt / minute + 480) % 1440);
      const stopNear = (id: string) =>
        rail.path.reduce(
          (b, _, k) => (distM(at(k).lat, at(k).lon, st(id).lat, st(id).lon) < distM(at(b).lat, at(b).lon, st(id).lat, st(id).lon) ? k : b),
          0,
        );
      return { ...t, at, i, late, stopNear };
    };
    it('the arrival moves with the train while fixes come, and holds without', async () => {
      const t = await ride();
      expect(Math.abs(t.late())).toBeLessThanOrEqual(4);
      const before = t.late();
      const due = t.it.arriveAt;
      await t.until(due, t.at(t.i));
      const held = t.late();
      expect(held).toBeGreaterThan(before + 15);
      await t.until(due + 40 * minute, t.at(t.i));
      expect(Math.abs(t.late() - held - 40)).toBeLessThanOrEqual(1);
      const last = t.late();
      await t.until(due + 70 * minute, null);
      expect(t.late() - last).toBeLessThanOrEqual(1);
      expect(t.c.trip!.stage).toBe('ride');
    });
    it('over an hour late it still says "get off", and ends three hours after it last moved', async () => {
      const t = await ride();
      let now = t.it.arriveAt + 200 * minute;
      // It creeps on, 600 m or more each 20 minutes.
      const end = t.stopNear('A11');
      for (let k = t.i, at = t.it.arriveAt; at < now; at += 20 * minute) {
        const from = t.at(k);
        while (k < end - 40 && distM(t.at(k).lat, t.at(k).lon, from.lat, from.lon) < 600) k++;
        await t.until(at, t.at(k));
        t.i = k;
      }
      expect(t.c.trip?.stage).toBe('ride');
      for (let k = t.i; k <= end; k++) await t.until((now += 20_000), t.at(k));
      expect(t.c.view.get()!.now.kind).toBe('getOff');
      await t.until(now + 175 * minute, t.at(end));
      expect(t.c.trip).not.toBeNull();
      await t.until(now + 185 * minute, t.at(end));
      expect(t.c.trip).toBeNull();
    });
    it('got off unseen, the rider moving about their day does not keep the trip', async () => {
      const t = start(station('A1'), station('A12'), '09:00');
      await t.until('09:12', st('A1'));
      await t.until('10:30', null);
      const opens = [6000, 1500, 6000, 1500, 6000, 1500];
      let now = clock('10:30');
      for (const [i, m] of opens.entries()) {
        t.sleep((now += (i ? 5 : 0) * 60 * minute));
        await t.until((now += 3 * minute), north(st('A12'), m));
      }
      expect(t.c.trip).toBeNull();
    });
    it('with no fix it goes on as long, and a phone that slept past that says first where it is', async () => {
      const t = await ride();
      await t.until(t.it.arriveAt + 170 * minute, null);
      expect(t.c.trip?.stage).toBe('ride');
      const asleep = await ride();
      asleep.sleep(asleep.it.arriveAt + 200 * minute);
      await asleep.until(asleep.it.arriveAt + 200 * minute + 40_000, null);
      expect(asleep.c.trip).not.toBeNull();
      await asleep.until(asleep.it.arriveAt + 205 * minute, asleep.at(asleep.stopNear('A8')));
      expect(asleep.c.trip?.stage).toMatch(/ride|getOff/);
      await t.until(t.it.arriveAt + 190 * minute, null);
      expect(t.c.trip).toBeNull();
    });
  });
  it('an armed trip, away from its start', async () => {
    const t = start(station('A1'), station('A12'), '23:20', { arm: true });
    const far = north(st('A1'), 5000);
    expect((await t.until('23:30', far)).now.kind).toBe('armed');
    expect((await t.until('23:41', far)).now.kind).toBe('missed');
  });
  /** A point along the ride's track. */
  const along = (it: Itinerary, share: number) => {
    const path = (it.legs.find(l => l.kind === 'rail') as RailLeg).path;
    const p = path[Math.floor(path.length * share)]!;
    return { lon: p[0]!, lat: p[1]! };
  };
  it('first fixes since below ground on the way of the train: on it, never "gone", waited for or walked to', async () => {
    for (const from of [st('A1'), st('BL12')]) {
      const t = start({ ...from, station: from.lat === st('A1').lat ? 'A1' : 'BL12' }, station('A12'), '23:16');
      await t.until('23:20', from);
      await t.until('23:50', null);
      expect(t.c.view.get()!.now.kind).not.toBe('missed');
      for (const [i, time] of ['23:50:20', '23:50:40', '23:51:20'].entries()) {
        const v = await t.until(time, along(t.it, 0.4 + i * 0.02), 65);
        expect([v.now.kind === 'missed', v.late]).toEqual([false, undefined]);
      }
    }
  });
  it('an armed trip with no fix, or none since before it left, or one on its way: not said', async () => {
    const blind = start(station('A1'), station('A12'), '23:20', { arm: true });
    expect((await blind.until('23:45', null)).now.kind).toBe('armed');
    const silent = start(station('A1'), station('A12'), '23:20', { arm: true });
    await silent.until('23:24', north(st('A1'), 3000));
    expect((await silent.until('23:45', null)).now.kind).toBe('armed');
    expect((await silent.until('23:46', along(silent.it, 0.4))).now.kind).not.toBe('missed');
  });
  it('in silence after it left, the last fix decides: a warned rider stays warned, one in time may be on it', async () => {
    const warned = start(station('A1'), station('A12'), '23:20');
    const why = 'You might miss the last train';
    expect((await warned.until('23:29', st('BL12'))).late).toBe(why);
    let v = await warned.until('23:55', null);
    expect([v.late, v.now.kind, v.arrive]).toEqual([why, 'walk', '']);
    expect((await warned.until('23:56', st('BL12'))).now.kind).toBe('missed');

    const inTime = start(station('A1'), station('A12'), '23:20');
    expect((await inTime.until('23:22', north(st('A1'), 700))).late).toBeUndefined();
    v = await inTime.until('23:55', null);
    expect([v.late, v.now.kind]).toEqual([undefined, 'walk']);
    expect(v.arrive).toMatch(/^~00:\d\d$/);
  });
  it('of the line changed to, along the same streets: a rider still waiting for the first one is not on it', async () => {
    const t = start(station('G13'), station('BL16'), '00:36');
    let v = await t.until('00:47', st('G13'));
    expect([v.arrive, v.late]).toEqual(['', 'You might miss the last train from Ximen']);
    for (const time of ['00:48', '00:49']) {
      v = await t.until(time, st('G13'));
      expect([time, v.arrive, v.late]).toEqual([time, '', 'The last train from Ximen has left']);
    }
    // Then the last one of the first line as well.
    v = await t.until('00:51', st('G13'));
    expect([v.now.kind, v.arrive]).toEqual(['missed', '']);
  });
  it('of the line changed to, under way where both lines go: not said to have left, and then caught', async () => {
    const t = start(station('G13'), station('BL22'), '00:36');
    await t.until('00:44', st('G13'));
    const path = (t.it.legs.filter(l => l.kind === 'rail').at(-1) as RailLeg).path;
    const at = (share: number) => path.map(([lon, lat]) => ({ lon, lat }))[Math.floor(path.length * share)]!;
    await t.until('00:48', null);
    // Past the first stop, but still by the way of the first line.
    expect((await t.until('00:48:20', at(0.18))).late).toBe('You might miss the last train from Ximen');
    const v = await t.until('00:49:20', at(0.3));
    expect([v.late, v.arrive]).toEqual([undefined, expect.stringMatching(/^~01:\d\d$/)]);
  });
  it('a warning that comes a moment after the last fix stays in silence', async () => {
    const t = start(station('A1'), station('A12'), '23:20');
    await t.until('23:27', north(st('A1'), 500));
    let warned = false;
    for (let m = 28; m < 59; m++) {
      const v = await t.until(`23:${m}`, null);
      if (warned) expect([m, v.arrive]).toEqual([m, '']);
      warned ||= v.arrive === '';
    }
  });
  it('of the line changed to, caught with no fix below ground: a fix on its way brings the arrival back', async () => {
    const pick = (i: Itinerary) => i.legs.map(l => (l.kind === 'rail' ? l.line : '')).join('') === 'RA';
    const t = start(station('R16'), station('A12'), '23:05', { pick });
    const why = 'You might miss the last train from Taipei Main (Airport MRT)';
    expect((await t.until('23:20', north(st('R16'), 600))).late).toBe(why);
    await t.until('23:21', st('R16'));
    // Below ground nobody knows: it is not said to have left.
    expect((await t.until('23:51', null)).late).toBe(why);
    const path = (t.it.legs.filter(l => l.kind === 'rail').at(-1) as RailLeg).path;
    for (const [i, time] of ['23:51:20', '23:51:40', '23:52:20'].entries()) {
      const p = path[Math.floor(path.length * (0.4 + i * 0.02))]!;
      const v = await t.until(time, { lon: p[0]!, lat: p[1]! });
      expect(v.late).toBeUndefined();
      expect(v.arrive).toMatch(/^~00:\d\d$/);
    }
  });
  it('of the line changed to: a late start says where it may be missed, in the walk and on board', async () => {
    const pick = (i: Itinerary) => i.legs.map(l => (l.kind === 'rail' ? l.line : '')).join('') === 'RA';
    const t = start(station('R16'), station('A12'), '23:00', { pick });
    const v = await t.until('23:20', north(st('R16'), 600));
    expect([v.arrive, v.late]).toEqual(['', 'You might miss the last train from Taipei Main (Airport MRT)']);
    // Its pill over a plan has no room for the station.
    expect(tripMessage(v)).toBe('You might miss the last train from Taipei Main (Airport MRT)');
    expect(tripMessage(v, true)).toBe('You might miss the last train');
    // Left already: said as it is, with the way there still shown.
    const late = await t.until('23:42', north(st('R16'), 600));
    expect([late.now.kind, late.arrive, late.late]).toEqual(['walk', '', 'The last train from Taipei Main (Airport MRT) has left']);
    expect(tripMessage(late, true)).toBe('A later last train has left');
  });
});

it('no "first train" once it has left: the next one’s frequency, and an arrival by it', async () => {
  const t = start(station('A1'), station('A12'), '05:20');
  const rail = t.it.legs.find(l => l.kind === 'rail') as RailLeg;
  expect(rail.headwayS, 'the plan waits for the first train').toBeUndefined();
  const at = (v: { now: { kind: string } }) => (v.now as { train?: { every: string } }).train?.every;
  const first = new Date(rail.departAt + 8 * 3_600_000).toISOString().slice(11, 16);
  expect(at(await t.until(first, st('A1')))).toBe('first train');
  const later = new Date(rail.departAt + 5 * 60_000 + 8 * 3_600_000).toISOString().slice(11, 16);
  const v = await t.until(later, st('A1'));
  expect(at(v)).toMatch(/^every \d+ min$/);
  expect(v.arrive).not.toBe(`~${new Date(t.it.arriveAt + 8 * 3_600_000).toISOString().slice(11, 16)}`);
});

it('a long wait on the platform stays in the arrival on board', async () => {
  const t = start(station('A1'), station('A12'), '10:30');
  const minutes = (v: { arrive: string }) => Number(v.arrive.slice(1, 3)) * 60 + Number(v.arrive.slice(4));
  const planned = minutes(t.c.view.get()!);
  const waited = minutes(await t.until('10:46', st('A1')));
  expect(waited).toBeGreaterThan(planned + 3);
  // Past the next station a few minutes later.
  const v = await t.until('10:52', st('A2'));
  expect(v.now.kind).toMatch(/ride|getOff/);
  expect(Math.abs(minutes(v) - waited)).toBeLessThanOrEqual(3);
});

describe('the last bus', () => {
  it('set for tomorrow, tonight’s last bus is not the one', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { arm: true, departAt: clock('08:00') + 86_400_000 });
    expect((await t.until('23:30', north(STOPS.P, 400))).now.kind).toBe('armed');
  });
  it('with no fix since it left: the rider may be on it', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50');
    await t.until('22:58', STOPS.P);
    expect((await t.until('23:10', null)).now.kind).toBe('wait');
  });
  it('gone while the rider stays at the stop, by the feed: said two minutes on, not as it pulls out', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { feed: at => (at('23:01') ? { status: 'last_bus_gone' } : null) });
    expect(t.it.legs.some(l => l.kind === 'bus')).toBe(true);
    expect((await t.until('23:00', STOPS.P)).now.kind).toBe('wait');
    const v = await t.until('23:06', STOPS.P);
    expect(v.now).toMatchObject({ kind: 'missed', title: 'Last bus has left', badge: { label: 'B' } });
    expect(v.arrive).toBe('');
  });
  it('past its time with nothing to show that it left: late, or gone; for half an hour, and then only "may have"', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50');
    const v = await t.until('23:04', STOPS.P);
    expect(v.now).toMatchObject({ kind: 'wait', rows: [{ timeText: 'Due ~23:00', last: true }] });
    expect(v).toMatchObject({ late: 'Last bus may be late or gone', arrive: '' });
    expect((await t.until('23:29', STOPS.P)).now.kind).toBe('wait');
    // At no moment on the way does the trip look well again.
    for (let at = clock('23:29'); at <= clock('23:35'); at += 20_000) {
      const w = await t.until(at, STOPS.P);
      expect(w.arrive).toBe('');
      expect(tripMessage(w)).toMatch(/^Last bus may/);
    }
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'missed', title: 'Last bus may have left', note: 'It was due about 23:00' });
  });
  it('late, and then seen pulling in and out: gone', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { live: { due: '23:15', until: '23:15' } });
    await t.until('23:15', STOPS.P);
    expect((await t.until('23:23', STOPS.P)).now).toMatchObject({ kind: 'missed', title: 'Last bus has left' });
  });
  it('the bus before the last seen, and the feed says that one has still to set out: not gone', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', {
      feed: at => (at('22:58') ? { status: 'not_departed' } : at('22:57') ? { status: 'eta', etaSeconds: 30 } : null),
    });
    for (const time of ['23:04', '23:20']) expect((await t.until(time, STOPS.P)).now.kind, time).toBe('wait');
    expect((await t.until('23:34', STOPS.P)).now).toMatchObject({ kind: 'missed', title: 'Last bus may have left' });
  });
  it('said to be gone by a feed that then falls silent: still gone', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', {
      feed: at => {
        if (at('23:05')) throw new Error('offline');
        return at('23:01') ? { status: 'last_bus_gone' } : null;
      },
    });
    for (const time of ['23:04', '23:10', '23:40'])
      expect((await t.until(time, STOPS.P)).now, time).toMatchObject({ kind: 'missed', title: 'Last bus has left' });
  });
  it('the same with a bus seen after the last one’s time, and a feed that then falls silent: not said to have left', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', {
      feed: at => {
        if (at('23:06')) throw new Error('offline');
        return at('23:02') ? { status: 'not_departed' } : at('23:00') ? { status: 'eta', etaSeconds: 30 } : null;
      },
    });
    for (const time of ['23:06', '23:12', '23:25']) expect((await t.until(time, STOPS.P)).now.kind, time).toBe('wait');
    expect((await t.until('23:34', STOPS.P)).now).toMatchObject({ kind: 'missed', title: 'Last bus may have left' });
  });
  it('one odd "gone" earlier in the evening is not about the last bus', async () => {
    const t = start(STOPS.P, STOPS.Q, '21:28', { feed: at => (at('21:30') && !at('21:31') ? { status: 'last_bus_gone' } : null) });
    expect(await t.until('23:10', STOPS.P)).toMatchObject({ now: { kind: 'wait' }, late: 'Last bus may be late or gone' });
  });
  it('overdue, and then said to be gone: no arrival time in between', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { feed: at => (at('23:10') ? { status: 'last_bus_gone' } : null) });
    await t.until('23:09', STOPS.P);
    for (let at = clock('23:09'); at <= clock('23:14'); at += 20_000) expect((await t.until(at, STOPS.P)).arrive).toBe('');
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'missed', title: 'Last bus has left' });
  });
  it('worked out to be gone, not said by the feed: late, or gone', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { feed: at => (at('23:01') ? { status: 'last_bus_gone', inferred: true } : null) });
    expect(await t.until('23:20', STOPS.P)).toMatchObject({ now: { kind: 'wait' }, late: 'Last bus may be late or gone' });
  });
  it('set for tomorrow once tonight’s last bus is overdue: nothing said of that one', async () => {
    const t = start(STOPS.P, STOPS.Q, '23:05', { arm: true, departAt: clock('08:00') + 86_400_000 });
    const v = await t.until('23:12', STOPS.P);
    expect(v.late).toBeUndefined();
    expect(v.arrive).not.toBe('');
  });
  it('a live bus after the timetable’s last, its times no longer coming in: not gone before it is due', async () => {
    const t = start(STOPS.P, STOPS.Q, '22:50', { live: { due: '23:15', until: '23:01' } });
    for (const time of ['23:03', '23:10', '23:16']) expect((await t.until(time, STOPS.P)).now.kind, time).toBe('wait');
    expect((await t.until('23:18', STOPS.P)).late).toBe('Last bus may be late or gone');
    // Half an hour from the later of the two times.
    expect((await t.until('23:40', STOPS.P)).now).toMatchObject({ kind: 'wait', rows: [{ timeText: 'Due ~23:15' }] });
    expect((await t.until('23:48', STOPS.P)).now.kind).toBe('missed');
  });
  it('an hourly coach just missed is not the last one; the last one is', async () => {
    const t = start(STOPS.R, STOPS.S, '15:00');
    expect(t.it.legs.find(l => l.kind === 'bus')).toMatchObject({ routeId: 'kl:C', wait: 'timetable' });
    for (const time of ['15:09', '15:14', '15:40']) expect((await t.until(time, STOPS.R)).now.kind, time).toBe('wait');
    const end = start(STOPS.R, STOPS.S, '19:00');
    // Half an hour over its time it may still be coming, and is listed.
    expect((await end.until('19:34', STOPS.R)).now).toMatchObject({ kind: 'wait', rows: [{ timeText: 'Due ~19:05', last: true }] });
    expect((await end.until('19:38', STOPS.R)).now).toMatchObject({ kind: 'missed', title: 'Last bus may have left' });
  });
  it('before the day’s first bus: not gone', async () => {
    const t = start(STOPS.P, STOPS.Q, '04:40');
    expect((await t.until('04:55', STOPS.P)).now.kind).toBe('wait');
  });
});

it('Plan again asks the screen for it', () => {
  const sheet = document.createElement('div');
  const view = new TripSheetView(sheet, document.createElement('div'), { end: () => {} });
  let asked = 0;
  view.again = () => void asked++;
  view.render({ place: 'X', arrive: '', steps: [], now: { kind: 'missed', title: 'Last bus has left', place: 'P' } }, 'en');
  sheet.querySelector<HTMLElement>('[data-act="again"]')!.click();
  expect(asked).toBe(1);
});

describe('which building of a station', () => {
  it('is said for every second building that shares the other one’s name', () => {
    const name = (n: string) => n.replace(/站$/, '');
    const shared = metro.stations.filter(
      s =>
        isSecondBuilding(s.id) &&
        metro.stations.some(
          o =>
            o.complex === s.complex &&
            !isSecondBuilding(o.id) &&
            name(o.nameZh) === name(s.nameZh) &&
            distM(o.lat, o.lon, s.lat, s.lon) > SAME_STATION_M,
        ),
    );
    expect(Object.keys(NAMED_TWICE).sort()).toEqual(shared.map(s => `metro:${s.id}`).sort());
  });
  it('in the plan’s steps and after Start, in both languages; the metro line’s building keeps the plain name', async () => {
    const names = (it: Itinerary, lang: Lang) =>
      optionSteps(it, INDEX, lang, { origin: 'Here', originYou: false, destination: 'There' }).flatMap(s =>
        s.kind === 'ride' ? [s.fromStopName] : s.kind === 'place' && s.role === 'alight' ? [s.name] : [],
      );
    const out = start(station('A1'), station('A12'), '10:30');
    expect(names(out.it, 'zh-Hant')[0]).toBe('台北車站（機場捷運）');
    expect(names(out.it, 'en')[0]).toBe('Taipei Main (Airport MRT)');
    const v = await out.until('10:32', st('A1'));
    expect(v.now).toMatchObject({ kind: 'wait', place: 'Taipei Main (Airport MRT)' });
    expect(names(start(station('BL12'), station('BL18'), '10:30').it, 'zh-Hant')[0]).toBe('台北車站');
  });
});

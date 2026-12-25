// features/plan/model: the planner sheet's option rows and map lines, from a hand-built plan.
import { describe, expect, it } from 'vitest';
import {
  firstOption,
  farYouEnd,
  clampLeaveAt,
  dayChip,
  defaultLeaveAt,
  endMarks,
  endpointName,
  fareRowText,
  fareQuote,
  fareSummaryText,
  leaveAtFrom,
  leaveAtParts,
  leaveAtText,
  mapsWalkUrl,
  optionLines,
  optionMarks,
  optionRow,
  optionShape,
  optionSteps,
  presentPlan,
  walkSpoken,
  type PlanStep,
} from '../src/features/plan/model';
import { planStepsHtml } from '../src/features/plan/view';
import type { BusLeg, Itinerary, WalkLeg } from '../src/core/planner/router';
import type { TripFare } from '../src/core/fares/types';
import type { EncodedPattern } from '../src/core/geometry/roadshapes';
import { hashIds } from '../src/core/geometry/roadshapes';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const T0 = Date.UTC(2026, 11, 9, 2, 0); // 10:00 in Taipei
const loc = (id: string, lon: number): StopLocation => ({
  id,
  name: `${id}站`,
  nameEn: `${id} Stop`,
  address: '',
  bearing: '',
  lat: 25,
  lon,
});
const LOCS = { A: loc('A', 121.5), B: loc('B', 121.51), C: loc('C', 121.52) };
const visit = (locationId: string, i: number): RouteVisit => ({
  routeId: 'tpe:R1',
  direction: 0,
  stopId: `s${i}`,
  seq: i,
  locationId,
  name: '',
});
const INDEX: Pick<StaticIndex, 'routes' | 'locations' | 'sequences'> = {
  routes: { 'tpe:R1': { id: 'tpe:R1', name: '信義幹線', nameEn: 'Xinyi Main Line', departure: '', destination: '', operator: '' } },
  locations: LOCS,
  sequences: { 'tpe:R1:0': [visit('A', 0), visit('B', 1), visit('C', 2)] },
};
const end = (l: StopLocation) => ({ kind: 'stop' as const, locationId: l.id, lat: l.lat, lon: l.lon });
const walk = (from: WalkLeg['from'], to: WalkLeg['to'], a: number, b: number): WalkLeg => ({
  kind: 'walk',
  from,
  to,
  straightM: 200,
  departAt: T0 + a * 60_000,
  arriveAt: T0 + b * 60_000,
});
function trip(wait: BusLeg['wait']): Itinerary {
  const bus: BusLeg = {
    kind: 'bus',
    routeId: 'tpe:R1',
    direction: 0,
    boarding: 0,
    alighting: 2,
    from: end(LOCS.A),
    to: end(LOCS.C),
    readyAt: T0 + 4 * 60_000,
    departAt: T0 + 6 * 60_000,
    arriveAt: T0 + 20 * 60_000,
    wait,
    ...(wait === 'headway' ? { maxWaitS: 600, headwayS: 600 } : {}),
  };
  return {
    departAt: T0,
    arriveAt: T0 + 24 * 60_000,
    legs: [
      walk({ kind: 'origin', lat: 25, lon: 121.499 }, end(LOCS.A), 0, 4),
      bus,
      walk(end(LOCS.C), { kind: 'destination', lat: 25, lon: 121.521 }, 20, 24),
    ],
    transfers: 0,
    walkS: 480,
    waitS: 120,
    rideS: 840,
  };
}

describe('optionRow', () => {
  it('says what the rider does, in Chinese by default, with the live bus as a countdown', () => {
    expect(optionRow(trip('live'), INDEX, 'zh-Hant', 'fastest')).toEqual({
      key: 'w|tpe:R1:0:0-2|w',
      label: 'fastest',
      labelText: '最快',
      minutes: 24,
      durationText: '約 24 分',
      arriveText: '10:24 到',
      fareText: null,
      seq: [
        { kind: 'walk', min: 4 },
        { kind: 'ride', ride: { routes: ['信義幹線'], colorIndex: 0, when: { kind: 'live', min: 6, tight: false } } },
        { kind: 'walk', min: 4 },
      ],
      aria: '最快，約 24 分，10:24 到。步行約 4 分（直線約 200 公尺，為估計）；搭 信義幹線，6 分後到站（即時），在 A站 上車；步行約 4 分（直線約 200 公尺，為估計）',
    });
  });
  it('gives a headway wait as a frequency, never a countdown, and flags a guessed one', () => {
    const row = optionRow(trip('headway'), INDEX, 'en');
    const ride = row.seq.find(i => i.kind === 'ride');
    expect(ride).toEqual({ kind: 'ride', ride: { routes: ['Xinyi Main Line'], colorIndex: 0, when: { kind: 'every', min: 10 } } });
    expect(row.aria).toContain('about every 10 min (not a live time)');
    const guessed = trip('unknown');
    guessed.legs = guessed.legs.map(l => (l.kind === 'bus' ? { ...l, maxWaitS: 3600, guess: true as const } : l));
    const guess = optionRow(guessed, INDEX, 'zh-Hant');
    expect(guess.seq.find(i => i.kind === 'ride')).toMatchObject({ ride: { when: { kind: 'unknown' } } });
    expect(guess.aria).toContain('搭 信義幹線，班距未公布，在 A站 上車');
  });
  it('leaves a guessed wait out of the time: "＋候車", and no arrival time anywhere', () => {
    const it = trip('unknown');
    // The guess is 45 minutes of a 69-minute total.
    const late = (l: Itinerary['legs'][number]) => ({ ...l, departAt: l.departAt + 43 * 60_000, arriveAt: l.arriveAt + 43 * 60_000 });
    it.legs = it.legs.map((l, i) => (i === 0 ? l : l.kind === 'bus' ? { ...late(l), maxWaitS: 3600, guess: true as const } : late(l)));
    it.arriveAt += 43 * 60_000;
    const zh = optionRow(it, INDEX, 'zh-Hant');
    expect(zh).toMatchObject({ minutes: 22, durationText: '約 22 分＋候車', arriveText: '', unknownText: '班距未公布' });
    expect(zh.aria).toMatch(/^約 22 分，另加候車時間，抵達時間不明。/);
    expect(zh.aria).not.toMatch(/\d:\d\d/);
    const en = optionRow(it, INDEX, 'en');
    expect(en.durationText).toBe('About 22 min + wait');
    expect(en.aria).toMatch(/^about 22 min plus waiting time, arrival time unknown\. /);
    const names = { origin: 'X', originYou: false, destination: '目的地' };
    expect(optionSteps(it, INDEX, 'zh-Hant', names).at(-1)).toMatchObject({
      role: 'destination',
      time: null,
      aria: '目的地，抵達時間不明',
    });
    expect(optionSteps(it, INDEX, 'en', { ...names, destination: 'Z' }).at(-1)).toMatchObject({
      time: null,
      aria: 'Z, arrival time unknown',
    });
  });
  it('gives the first departure of the morning no arrival time when a later wait is a guess', () => {
    const it = change();
    const [first, second] = it.legs.filter((l): l is BusLeg => l.kind === 'bus');
    const arrive = () => firstOption({ leaveAt: it.departAt, ride: first!, itinerary: it }, INDEX, 'en', it.departAt).arrive;
    expect(arrive()).toMatch(/^\d\d:\d\d$/);
    second!.guess = true;
    expect(arrive()).toBe('');
  });
  it('puts a bus leaving now with an unknown wait later on after every known option, and folds none with the known ones', () => {
    const guessed = (t: Itinerary): Itinerary => ({
      ...t,
      legs: t.legs.map(l => (l.kind === 'bus' ? { ...l, maxWaitS: 3600, guess: true as const } : l)),
    });
    const later = (t: Itinerary, min: number): Itinerary => ({ ...t, arriveAt: t.arriveAt + min * 60_000 });
    const known = [later(trip('headway'), 60), later(trip('headway'), 80)];
    const arrivals = (leaving: Itinerary, its = known) =>
      presentPlan({ itineraries: its, leaving }, INDEX, 'en').options.map(o => (o.row.arriveText ? 'known' : 'open'));
    expect(arrivals(guessed(trip('live')))).toEqual(['known', 'known', 'open']);
    expect(arrivals(trip('live'), [guessed(trip('unknown'))])).toEqual(['open', 'known']);
    // As like as two can be, but for the wait.
    const p = presentPlan({ itineraries: [trip('headway'), guessed(trip('unknown'))] }, INDEX, 'en');
    expect([p.options.length, p.hidden]).toEqual([2, 0]);
  });
  it('calls no option the best that an unknown wait would beat even at its longest', () => {
    const open = trip('unknown');
    open.legs = open.legs.map(l => (l.kind === 'bus' ? { ...l, maxWaitS: 3600, guess: true as const } : l));
    const after = (min: number): Itinerary => ({ ...trip('headway'), transfers: 0, arriveAt: open.arriveAt + min * 60_000 });
    const best = (min: number) => presentPlan({ itineraries: [after(min), open] }, INDEX, 'en').options.map(o => !!o.row.best);
    expect(best(30)).toEqual([true, false]);
    expect(best(90)).toEqual([false, false]);
  });
  it('says no clock time for a later bus after an unknown wait', () => {
    const it = change();
    const [first, second] = it.legs.filter((l): l is BusLeg => l.kind === 'bus');
    Object.assign(second!, { wait: 'timetable', headwayS: undefined });
    const whenOfSecond = () => {
      const s = optionSteps(it, INDEX, 'zh-Hant', { origin: 'X', originYou: false, destination: 'Z' });
      return s.filter((x): x is Extract<PlanStep, { kind: 'ride' }> => x.kind === 'ride')[1]!.ride.when;
    };
    expect(whenOfSecond()).toMatchObject({ kind: 'at', listed: true });
    const before = optionRow(it, INDEX, 'en').minutes;
    first!.guess = true;
    expect(whenOfSecond()).toBeNull();
    // Nor is the wait for it counted: it was worked out from the guess.
    const waits = [first!, second!].reduce((ms, l) => ms + l.departAt - l.readyAt, 0);
    expect(optionRow(it, INDEX, 'en').minutes).toBe(Math.round((it.arriveAt - it.departAt - waits) / 60_000));
    expect(optionRow(it, INDEX, 'en').minutes).toBeLessThan(before);
  });
  it('puts options with an unknown wait after every known one, hides no known one behind them, and claims no "fastest" they could beat', () => {
    const known = trip('headway');
    const shift = (t: Itinerary, min: number): Itinerary => ({ ...t, arriveAt: t.arriveAt + min * 60_000 });
    const open = trip('unknown');
    open.legs = open.legs.map(l => (l.kind === 'bus' ? { ...l, maxWaitS: 3600, guess: true as const } : l));
    // By the guess it arrives sooner than the known one, and close enough to pass for the same option.
    const p = presentPlan({ itineraries: [open, { ...shift(known, 4), transfers: 1 }] }, INDEX, 'en');
    expect(p.options.map(o => o.row.arriveText)).toEqual(['Arrive 10:28', '']);
    expect(p.options.map(o => o.row.label)).not.toContain('fastest');
  });
  it('puts one with an unknown wait first when it is over five minutes sooner than every known one at its longest wait, and calls none the best', () => {
    // At its longest wait (60 minutes for the 2 counted) it arrives 58 minutes later: 11:22.
    const open = trip('unknown');
    open.legs = open.legs.map(l => (l.kind === 'bus' ? { ...l, maxWaitS: 3600, guess: true as const } : l));
    const later = (min: number, transfers = 1): Itinerary => ({
      ...trip('headway'),
      transfers,
      arriveAt: open.arriveAt + min * 60_000,
    });
    const shown = (its: Itinerary[]) => presentPlan({ itineraries: its }, INDEX, 'en').options.map(o => [o.row.arriveText, o.row.best]);
    expect(shown([open, later(64), later(80, 0)])).toEqual([
      ['', undefined],
      ['Arrive 11:28', undefined],
      ['Arrive 11:44', undefined],
    ]);
    // With no known one, a bus the rider may miss stays second, below what Start takes.
    const leaving = { ...open, legs: open.legs.map(l => (l.kind === 'bus' ? { ...l, tight: true } : l)) };
    const none = presentPlan(
      { itineraries: [open, { ...open, transfers: 1, arriveAt: open.arriveAt + 20 * 60_000 }], leaving },
      INDEX,
      'en',
    );
    expect(none.options.map(o => o.itinerary === leaving)).toEqual([false, true, false]);
    expect(shown([open, later(62)])[0]).toEqual(['Arrive 11:26', true]);
    expect(shown([open, later(64), later(20)])[0]).toEqual(['Arrive 10:44', true]); // not sooner than all of them
  });
});

/** Two buses, changing at B by walking 300 m to C (on a second route), then a short walk. */
function change(): Itinerary {
  const t = (m: number) => T0 + m * 60_000;
  const legs: Itinerary['legs'] = [
    walk({ kind: 'origin', lat: 25, lon: 121.499 }, end(LOCS.A), 0, 3),
    {
      kind: 'bus',
      routeId: 'tpe:R1',
      direction: 0,
      boarding: 0,
      alighting: 1,
      from: end(LOCS.A),
      to: end(LOCS.B),
      readyAt: t(3),
      departAt: t(5),
      arriveAt: t(12),
      wait: 'live',
    },
    { ...walk(end(LOCS.B), end(LOCS.C), 12, 17), straightM: 300 },
    {
      kind: 'bus',
      routeId: 'tpe:R2',
      direction: 1,
      boarding: 4,
      alighting: 9,
      from: end(LOCS.C),
      to: end(LOCS.A),
      readyAt: t(17),
      departAt: t(21),
      arriveAt: t(35),
      wait: 'headway',
      maxWaitS: 480,
      headwayS: 480,
    },
    walk(end(LOCS.A), { kind: 'destination', lat: 25, lon: 121.501 }, 35, 37),
  ];
  return { departAt: t(0), arriveAt: t(37), legs, transfers: 1, walkS: 600, waitS: 360, rideS: 1260 };
}
const INDEX2 = {
  ...INDEX,
  routes: { ...INDEX.routes, 'tpe:R2': { id: 'tpe:R2', name: '307', nameEn: '307', departure: '', destination: '', operator: '' } },
};

describe('optionSteps', () => {
  it("marks the start as the rider's own location only when it is", () => {
    const start = (originYou: boolean) =>
      optionSteps(change(), INDEX2, 'zh-Hant', { origin: '起點', originYou, destination: '目的地' })[0] as { you?: boolean };
    expect(start(true).you).toBe(true);
    expect(start(false)).not.toHaveProperty('you');
  });
  it('lays a trip out as a rail of places, walks and rides, with the change folded into the ride it leads to', () => {
    const steps = optionSteps(change(), INDEX2, 'zh-Hant', { origin: '你的位置', originYou: true, destination: '目的地' });
    expect(steps.map(s => s.kind)).toEqual(['place', 'walk', 'ride', 'ride', 'place', 'walk', 'place']);
    const [first, second] = steps.filter((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride');
    expect([first!.routeId, first!.fromLocationId, first!.ride.when, first!.change]).toEqual([
      'tpe:R1',
      'A',
      { kind: 'live', min: 5, tight: false },
      null,
    ]);
    // The change: get off at B, walk about 5 min to C, then 307 every 8 min (a frequency, never a countdown).
    expect(second!.change).toEqual({
      alightName: 'B站',
      alightAria: '在 B站 下車',
      walk: { min: 5, aria: '步行約 5 分（直線約 300 公尺，為估計）' },
      fromColor: 0,
    });
    expect(second!.ride).toEqual({ routes: ['307'], colorIndex: 1, when: { kind: 'every', min: 8 } });
    expect(second!.aria).toContain('約每 8 分一班（不是即時到站時間）');
    // Only the destination carries a time, and it is approximate.
    const places = steps.filter((s): s is Extract<PlanStep, { kind: 'place' }> => s.kind === 'place');
    expect(places.map(p => [p.role, p.time])).toEqual([
      ['origin', null],
      ['alight', null],
      ['destination', '約 10:37'],
    ]);
  });
  it('a walk between a train and a bus names the station exit, out and in, and the change has a heading', () => {
    const it0 = change();
    const exits = (out: number, exit: string) =>
      it0.legs.map((l, i) => {
        if (i !== out) return l;
        const b = l as BusLeg;
        const train = { ...b, kind: 'rail', line: 'BL', colour: '#0070c0', toward: { zh: '南港', en: 'Nangang' }, path: [] };
        return { ...train, ...(out === 1 ? { to: { ...b.to, exit } } : { from: { ...b.from, exit } }) };
      }) as Itinerary['legs'];
    const steps = (legs: Itinerary['legs'], lang: 'en' | 'zh-Hant') =>
      optionSteps({ ...it0, legs }, INDEX2, lang, { origin: 'A', originYou: true, destination: 'D' });
    const second = (legs: Itinerary['legs'], lang: 'en' | 'zh-Hant') =>
      steps(legs, lang).filter((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride')[1]!;
    const off = exits(1, '5');
    expect(second(off, 'zh-Hant').change).toMatchObject({ alightExit: '5' });
    expect(second(off, 'zh-Hant').change).toMatchObject({ alightAria: '在 B站 下車，5 號出口' });
    expect(second(off, 'en').aria).toMatch(/^Take /);
    const html = planStepsHtml(steps(off, 'en'), 'en', { timePanel: null, maps: { target: 'google' }, now: T0 } as never);
    expect(html).toMatch(/Change here<\/p>.*Get off at [^<]+, exit 5<.*<span class="pl-exit" aria-hidden="true">5<.*Walk about 5 min/s);
    expect(second(exits(3, '2'), 'en').fromExit).toBe('2');
  });
  it('says which side of the road a bus is boarded on, as the stop page does, but not at a change at one pole', () => {
    const index = {
      ...INDEX2,
      locations: { ...LOCS, A: { ...LOCS.A, bearing: 'E' }, C: { ...LOCS.C } },
      visitsByLocation: { A: [visit('A', 0)] },
      sequences: { 'tpe:R1:0': ['A', 'B', 'C'].map((id, i) => ({ ...visit(id, i), name: `${id}站`, nameEn: `${id} Stop` })) },
    };
    const names = { origin: '起點', originYou: true, destination: '目的地' };
    const rides = (lang: 'zh-Hant' | 'en') =>
      optionSteps(change(), index, lang, names).filter((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride');
    expect(rides('zh-Hant').map(s => s.side)).toEqual(['往東 · 下一站 B站', undefined]);
    expect(rides('zh-Hant')[0]!.aria).toContain('在 A站 上車，往東，下一站 B站');
    expect(rides('en')[0]!.side).toBe('Eastbound · next stop B Stop');
  });
  it("names the day's first bus by its time, with the clock mark, not as a frequency", () => {
    const it0 = change();
    for (const wait of ['headway', 'unknown'] as const) {
      const { maxWaitS: _m, headwayS: _h, ...bus } = it0.legs[3] as BusLeg;
      const legs = [...it0.legs.slice(0, 3), { ...bus, wait }, it0.legs[4]!];
      const steps = optionSteps({ ...it0, legs }, INDEX2, 'en', { origin: 'A', originYou: false, destination: 'B' });
      const ride = steps.filter((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride')[1]!;
      expect(ride.ride.when).toEqual({ kind: 'at', clock: '10:21', listed: true });
      expect(ride.aria).toContain('about 10:21 by the timetable');
    }
  });
  it('shows interchangeable routes, a tight live bus, and a later live bus as an estimated clock time', () => {
    const it0 = change();
    const [b1, , b2] = [it0.legs[1], it0.legs[2], it0.legs[3]] as [BusLeg, unknown, BusLeg];
    const legs = [...it0.legs];
    legs[1] = { ...b1, tight: true, alsoRoutes: ['tpe:R2'] };
    legs[3] = { ...b2, wait: 'live' };
    const steps = optionSteps({ ...it0, legs }, INDEX2, 'zh-Hant', { origin: '你的位置', originYou: true, destination: '目的地' });
    const rides = steps.filter((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride');
    expect(rides[0]!.ride).toEqual({ routes: ['信義幹線', '307'], colorIndex: 0, when: { kind: 'live', min: 5, tight: true } });
    expect(rides[0]!.aria).toContain('搭 信義幹線 或 307，5 分後到站（即時），可能趕不上');
    expect(rides[1]!.ride.when).toEqual({ kind: 'at', clock: '10:21' });
  });
});

describe('presentPlan', () => {
  it('labels what each option is best at and hides a near-duplicate', () => {
    const direct = trip('live'); // arrives 10:24, no change
    const slower = { ...change() }; // 10:37, one change
    const twin = { ...trip('headway'), arriveAt: direct.arriveAt + 60_000 }; // a minute later, same shape: hidden
    // To be there by a time the next day: the day it leaves, when that is another.
    const DAY = 86_400_000;
    const day = (by: number, lang: 'zh-Hant' | 'en') =>
      presentPlan({ itineraries: [direct], arriveBy: by }, INDEX2, lang, false, undefined, undefined, direct.departAt).options[0]!.row;
    expect(day(direct.departAt + DAY, 'zh-Hant').durationText).toMatch(/^今天 \d\d:\d\d 出發 · /);
    expect(day(direct.departAt + DAY, 'en').durationText).toMatch(/^Leave today \d\d:\d\d · arrive /);
    expect(day(direct.departAt + DAY, 'en').aria).toContain('leave today ');
    expect(day(direct.departAt + 3600_000, 'zh-Hant').durationText).toMatch(/^\d\d:\d\d 出發/);
    const p = presentPlan({ itineraries: [slower, twin, direct] }, INDEX2, 'zh-Hant');
    expect(p.options.map(o => [o.row.minutes, o.row.label])).toEqual([
      [24, 'fastest'],
      [37, null],
    ]);
    expect(p.hidden).toBe(1);
    expect(presentPlan({ itineraries: [slower, twin, direct] }, INDEX2, 'zh-Hant', true).options).toHaveLength(3);
  });
  it('keeps the walk of a very short trip beside a bus like it, and beside three sooner ones', () => {
    const at = (min: number, it: Itinerary) => ({ ...it, arriveAt: T0 + min * 60_000 });
    const leg: WalkLeg = { ...(trip('live').legs[0] as WalkLeg), departAt: T0, arriveAt: T0 + 9 * 60_000, straightM: 240 };
    const walk = at(9, { ...trip('live'), legs: [leg], transfers: 0 });
    const shown = (its: Itinerary[], always?: Itinerary) =>
      presentPlan({ itineraries: its }, INDEX2, 'zh-Hant', false, undefined, always).options.map(o => o.itinerary);
    const bus = at(7, trip('live'));
    expect(shown([bus, walk])).toEqual([bus]);
    expect(shown([bus, walk], walk)).toEqual([bus, walk]);
    const far = at(30, walk);
    const buses = [at(5, change()), at(12, trip('live')), at(19, trip('live'))];
    expect(shown([...buses, far])).toEqual(buses);
    expect(shown([...buses, far], far)).toEqual([buses[0], buses[1], far]);
  });
  it('calls no option the fastest while a sooner one is folded away as similar', () => {
    const direct = trip('live'); // arrives 10:24, no change
    const sooner = { ...change(), arriveAt: direct.arriveAt - 4 * 60_000 }; // 4 minutes sooner with a change: folded into it
    const later = { ...change(), arriveAt: direct.arriveAt + 15 * 60_000 };
    const plan = { itineraries: [sooner, direct, later] };
    const p = presentPlan(plan, INDEX2, 'zh-Hant');
    expect(p.hidden).toBe(1);
    expect(p.options.map(o => o.itinerary)).toEqual([direct, later]);
    expect(p.options.map(o => o.row.label)).not.toContain('fastest');
    const all = presentPlan(plan, INDEX2, 'zh-Hant', true).options;
    expect(all.find(o => o.row.label === 'fastest')?.itinerary).toBe(sooner);
  });
  it('puts a bus about to leave second, under a key of its own, with no label for it and no "fastest" above it', () => {
    const later = (min: number, it: Itinerary) => ({ ...it, arriveAt: it.arriveAt + min * 60_000 });
    const itineraries = [later(70, trip('headway')), later(90, change()), later(140, trip('live')), later(160, trip('live'))];
    const leaving = trip('headway');
    const p = presentPlan({ itineraries, leaving }, INDEX2, 'zh-Hant');
    expect(p.options.map(o => o.itinerary)).toEqual([itineraries[0], leaving, ...p.options.slice(2).map(o => o.itinerary)]);
    expect(p.options).toHaveLength(4);
    const keys = p.options.map(o => o.row.key);
    expect(keys[1]).not.toBe(keys[0]);
    expect(optionShape(keys[1]!)).not.toBe(optionShape(keys[0]!));
    expect(p.options[1]!.row.label).toBeNull();
    expect(p.options.map(o => o.row.label)).not.toContain('fastest');
  });
});

describe('optionRow', () => {
  describe('the first option', () => {
    const at = (min: number, walkMin: number, it: Itinerary) => ({ ...it, arriveAt: T0 + min * 60_000, walkS: walkMin * 60 });
    /** Far enough apart on the ground that none is folded away. */
    const far = (it: Itinerary, straightM: number) => ({
      ...it,
      legs: it.legs.map((l, i) => (i === 0 ? { ...l, straightM } : l)) as Itinerary['legs'],
    });
    const shown = (...itineraries: Itinerary[]) => presentPlan({ itineraries }, INDEX2, 'en').options;
    it('is the one with much less walking when it arrives a few minutes later; the fastest keeps its label', () => {
      const walked = far(at(42, 17, trip('live')), 1200);
      const bus = far(at(46, 2, trip('live')), 100);
      const p = shown(walked, bus);
      expect(p.map(o => o.itinerary)).toEqual([bus, walked]);
      expect(p.map(o => [o.row.best, o.row.label])).toEqual([
        [true, 'leastWalking'],
        [undefined, 'fastest'],
      ]);
      expect(p[0]!.row.aria).toMatch(/^Best, Least walking, about 46 min/);
    });
    it('stays the fastest when the walk saved is short, or the time lost is long', () => {
      const fast = far(at(42, 7, trip('live')), 900);
      const nearly = far(at(44, 3, change()), 100);
      const late = far(at(48, 1, change()), 50);
      for (const other of [nearly, late]) {
        const p = shown(other, fast);
        expect(p.map(o => o.itinerary)).toEqual([fast, other]);
        expect([p[0]!.row.best, p[0]!.row.label]).toEqual([true, 'fastest']);
      }
    });
    const tight = (it: Itinerary): Itinerary => ({ ...it, legs: it.legs.map(l => (l.kind === 'bus' ? { ...l, tight: true } : l)) });
    it('leaves a place in the list to the easiest one, in the order of time, with the labels it earns', () => {
      const soon = far(at(40, 22, change()), 1400);
      const next = far(at(47, 10, change()), 700);
      const direct = far(at(55, 28, trip('live')), 1900);
      const easy = (min: number, walkMin = 2, it = trip('headway')) => far(at(min, walkMin, it), 60);
      const p = presentPlan({ itineraries: [soon, next, direct, easy(78)] }, INDEX2, 'en');
      expect(p.options.map(o => [Math.round((o.itinerary.arriveAt - T0) / 60_000), o.row.label])).toEqual([
        [40, 'fastest'],
        [47, null],
        [78, 'leastWalking'], // that it is direct shows on the card
      ]);
      expect(p.hidden).toBe(1);
      const last = (it: Itinerary) => shown(soon, next, direct, it).at(-1)!.itinerary;
      expect(last(easy(86))).toBe(direct); // over 45 minutes later than the soonest
      expect(last(easy(78, 6))).toBe(direct); // four minutes less on foot than the one with 10
      expect(last(easy(78, 2, change()))).toBe(direct); // a change more than the direct one
      // Soonest of those with about the least walking, and one they can catch before one they may miss.
      expect(shown(soon, next, direct, easy(80, 2.5), easy(62, 3)).at(-1)!.itinerary.walkS).toBe(180);
      expect(shown(soon, next, direct, tight(easy(60)), easy(78)).at(-1)!.itinerary).toEqual(easy(78));
    });
    it('has more changes than another only when each saves five minutes, sooner and on foot together', () => {
      const direct = far(at(42, 22, trip('live')), 1400);
      const first = (min: number, walkMin: number, transfers: number) => {
        const other = { ...far(at(min, walkMin, change()), 100), transfers };
        const p = shown(other, direct);
        expect(p).toHaveLength(2); // the other keeps its place, with no "Best"
        expect(p.map(o => !!o.row.best)).toEqual([true, false]);
        return p[0]!.itinerary === other;
      };
      expect(first(41, 19, 2)).toBe(false); // two changes for one minute and three on foot
      expect(first(41, 17, 1)).toBe(true);
      expect(first(41, 17, 2)).toBe(false);
      expect(first(41, 12, 2)).toBe(true);
      expect(first(38, 18, 1)).toBe(true); // four minutes sooner and four on foot
      expect(first(39, 21, 1)).toBe(false);
      expect(first(36, 21, 2)).toBe(true); // over five minutes sooner: the direct one is no choice beside it
    });
    it('walks least of those with equal changes, against the soonest one that is out for its changes', () => {
      const train = { kind: 'rail', line: 'R', colour: '#e3002c', toward: { zh: '淡水', en: 'Tamsui' }, path: [] };
      const byBus = far(at(42, 19, change()), 1300);
      const legs = byBus.legs.map(l => (l.kind === 'bus' ? { ...l, ...train } : l)) as unknown as Itinerary['legs'];
      const soonest = { ...byBus, legs }; // all by train: never folded into a bus trip
      const middle = far(at(43, 12, trip('live')), 900);
      const easy = far(at(44, 8, trip('live')), 100);
      expect(shown(soonest, middle, easy)[0]!.itinerary).toBe(easy);
    });
    it('walks least when the soonest is out for its changes and the next one walks more than it', () => {
      const soonest = far(at(42, 13.5, change()), 700);
      const direct = far(at(43, 17, trip('live')), 1300);
      const easy = far(at(43, 9, change()), 100);
      expect(shown(soonest, direct, easy)[0]!.itinerary).toBe(easy);
    });
    it('is never one on a guessed wait, or one the rider may miss, for its shorter walk', () => {
      const fast = far(at(42, 17, trip('headway')), 1200);
      const bus = (over: Partial<BusLeg>) => {
        const it0 = far(at(44, 2, trip('live')), 100);
        return { ...it0, legs: it0.legs.map(l => (l.kind === 'bus' ? { ...l, ...over } : l)) };
      };
      expect(shown(fast, bus({ wait: 'unknown' }))[0]!.itinerary).toBe(fast);
      expect(shown(fast, bus({ tight: true }))[0]!.itinerary).toBe(fast);
      expect(shown(fast, bus({}))[0]!.itinerary).not.toBe(fast);
    });
    it('is one the rider can catch, before a bus they may miss, unless it walks much further', () => {
      const run = far(tight(at(42, 10, trip('live'))), 700);
      const safe = far(at(43, 9, change()), 100);
      const p = shown(run, safe);
      expect(p.map(o => [o.itinerary, o.row.best, o.row.label])).toEqual([
        [safe, true, 'leastWalking'],
        [run, undefined, 'fastest'],
      ]);
      expect(shown(run, far(at(43, 15, change()), 100))[0]!.itinerary).toBe(run);
    });
    it('is never hidden, as similar, behind one they may miss', () => {
      const run = far(tight(at(42, 5, trip('live'))), 300);
      const safe = far(at(43, 5, change()), 300);
      expect(shown(run, safe).map(o => [o.itinerary, o.row.best])).toEqual([
        [safe, true],
        [run, undefined],
      ]);
    });
    it('goes by walking when they may miss every one, and is not called the best then', () => {
      const long = far(tight(at(29, 20, trip('live'))), 1200);
      const short = far(tight(at(30, 11, trip('live'))), 100);
      const p = shown(long, short);
      expect(p.map(o => [o.itinerary, o.row.best])).toEqual([
        [short, undefined],
        [long, undefined],
      ]);
    });
    it('is within minutes of the fastest even when that one is folded away', () => {
      const fastest = far(at(42, 10, change()), 700);
      const direct = far(at(46, 10, trip('live')), 700);
      const late = far(at(50, 2, trip('live')), 100);
      const p = presentPlan({ itineraries: [fastest, direct, late] }, INDEX2, 'en');
      expect([p.hidden, p.options[0]!.itinerary]).toEqual([1, direct]);
      expect(presentPlan({ itineraries: [fastest, direct, late] }, INDEX2, 'en', true).options[0]!.itinerary).toBe(direct);
    });
    it('is always among those shown, and an only option is not called the best', () => {
      const walked = [40, 41, 42].map((min, i) => far(at(min, 20, i ? change() : trip('live')), 1500 - i * 400));
      const door = far({ ...at(45, 2, change()), transfers: 2 }, 20);
      expect(shown(...walked, door)[0]!.itinerary).toBe(door);
      expect(shown(trip('live'))[0]!.row).not.toHaveProperty('best');
    });
  });
  it('gives no label, shown or spoken, to a listed bus the rider may miss', () => {
    const it = trip('timetable');
    const tight = { ...it, legs: it.legs.map(l => (l.kind === 'bus' ? { ...l, tight: true } : l)) };
    const spoken = (x: Itinerary) => optionRow(x, INDEX, 'zh-Hant', 'fastest');
    expect([spoken(it).labelText, spoken(it).aria.startsWith('最快')]).toEqual(['最快', true]);
    expect([spoken(tight).label, spoken(tight).labelText, spoken(tight).aria.startsWith('約')]).toEqual([null, '', true]);
  });
});

describe('optionLines', () => {
  it('draws a bus leg along its road shape between its stops, and walks as straight lines', () => {
    // Shape points: A, a bend, B, C (1e-5 degree deltas); stops at vertices 0, 2, 3.
    const shape: EncodedPattern = {
      h: hashIds(['A', 'B', 'C']),
      p: [12150000, 2500000, 500, 10, 500, -10, 1000, 0],
      s: [0, 2, 1],
    };
    const lines = optionLines(trip('live'), INDEX, k => (k === 'tpe:R1:0' ? shape : undefined));
    expect(lines.map(l => [l.kind, l.colorIndex, l.points.length])).toEqual([
      ['planLeg', 4, 2],
      ['planLeg', 0, 4],
      ['planLeg', 4, 2],
    ]);
    expect(lines[1]!.points[1]).toEqual([121.505, 25.0001]);
  });
  it('falls back to stop to stop when no shape matches the route', () => {
    const lines = optionLines(trip('live'), INDEX, () => ({ h: 1, p: [0, 0, 1, 1], s: [0, 1, 0] }));
    expect(lines[1]!.points).toEqual([
      [121.5, 25],
      [121.51, 25],
      [121.52, 25],
    ]);
  });
});

describe('trip setup helpers', () => {
  const NOW = Date.UTC(2026, 11, 9, 2, 3); // Wednesday 10:03 in Taipei
  it('words fares for the row and the timeline, with nothing on rows without fare data', () => {
    expect(fareRowText(null, 'zh-Hant')).toBeNull();
    expect(fareRowText({ kind: 'known', total: 30 }, 'zh-Hant')).toBe('$30');
    expect(fareRowText({ kind: 'range', min: 15, max: 30 }, 'en')).toBe('NT$15–30');
    expect(fareRowText({ kind: 'partial', min: 15, max: 15, unknownRides: 1 }, 'zh-Hant')).toBeNull();
    expect(fareRowText({ kind: 'unknown' }, 'zh-Hant')).toBeNull();
    expect(fareSummaryText({ kind: 'unknown' }, 'zh-Hant')).toBe('車資未知');
    expect(fareSummaryText({ kind: 'unknown' }, 'en')).toBe('Fare unknown');
    expect(fareSummaryText({ kind: 'known', total: 30 }, 'zh-Hant')).toBe('$30 · 全票・電子票證 · 其他票種票價不同');
    expect(fareSummaryText({ kind: 'range', min: 15, max: 30, maybeLess: true }, 'zh-Hant')).toBe(
      '$15–30 · 全票・電子票證 · 其他票種票價不同 · 可能有轉乘優惠',
    );
    expect(fareSummaryText({ kind: 'partial', min: 15, max: 15, unknownRides: 1 }, 'en')).toBe(
      'Known fares NT$15 · fare unknown for 1 ride',
    );
    expect(fareSummaryText({ kind: 'partial', min: 15, max: 15, unknownRides: 2 }, 'zh-Hant')).toBe('已知車資 $15 · 另 2 段車資未知');
    // The known part may itself be a range (a fare zone, 0 with a transfer discount): never only its low end.
    const range = { kind: 'partial', min: 15, max: 30, unknownRides: 1 } as const;
    expect(fareRowText(range, 'en')).toBeNull();
    expect(fareSummaryText(range, 'en')).toBe('Known fares NT$15–30 · fare unknown for 1 ride');
    expect(fareSummaryText(range, 'zh-Hant')).toBe('已知車資 $15–30 · 另 1 段車資未知');
    expect(fareSummaryText({ ...range, min: 0, max: 7 }, 'en')).toBe('Known fares NT$0–7 · fare unknown for 1 ride');
  });
  it("reads the fare engine's answer as one figure, a range, the known part or nothing", () => {
    const t = (total: TripFare['total'], possible: TripFare['possible'] = []): TripFare =>
      ({ rider: { fareClass: 'adult', payment: 'card' }, legs: [], total, applied: [], possible }) as TripFare;
    expect(fareQuote(t({ status: 'exact', amount: { min: 30, max: 30 }, known: { min: 30, max: 30 }, unknownLegs: 0 }))).toEqual({
      kind: 'known',
      total: 30,
    });
    expect(fareQuote(t({ status: 'estimated', amount: { min: 15, max: 30 }, known: { min: 15, max: 30 }, unknownLegs: 0 }))).toEqual({
      kind: 'range',
      min: 15,
      max: 30,
    });
    expect(
      fareQuote(
        t({ status: 'partial', known: { min: 15, max: 15 }, unknownLegs: 1 }, [
          { kind: 'transfer', leg: 1, rule: 'x' } as TripFare['possible'][0],
        ]),
      ),
    ).toEqual({ kind: 'partial', min: 15, max: 15, unknownRides: 1, maybeLess: true });
    expect(fareQuote(t({ status: 'partial', known: { min: 15, max: 30 }, unknownLegs: 1 }))).toEqual({
      kind: 'partial',
      min: 15,
      max: 30,
      unknownRides: 1,
    });
    expect(fareQuote(t({ status: 'unknown', known: { min: 0, max: 0 }, unknownLegs: 2 }))).toEqual({ kind: 'unknown' });
  });
  it('builds walking links with both ends, or only the end when the start is the rider', () => {
    const w = { from: { lat: 25.1, lon: 121.5 }, to: { lat: 25.2, lon: 121.6 }, fromName: 'A', toName: 'B' };
    expect(mapsWalkUrl(w, 'apple')).toBe('https://maps.apple.com/?saddr=25.100000,121.500000&daddr=25.200000,121.600000&dirflg=w');
    expect(mapsWalkUrl({ ...w, from: null }, 'google')).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=25.200000,121.600000&travelmode=walking',
    );
  });
  it('reads leave-at times in Taipei time, whatever the device zone', () => {
    expect(defaultLeaveAt(NOW)).toBe(Date.UTC(2026, 11, 9, 2, 20));
    const t = leaveAtFrom(1, '08:30', NOW)!;
    expect(t).toBe(Date.UTC(2026, 11, 10, 0, 30));
    expect(leaveAtParts(t, NOW)).toEqual({ dayOffset: 1, hhmm: '08:30' });
    expect(leaveAtFrom(0, '25:00', NOW)).toBeNull();
    expect(leaveAtText(null, NOW, 'zh-Hant')).toBe('現在出發');
    expect(leaveAtText(t, NOW, 'zh-Hant')).toBe('明天 週四 08:30 出發');
    expect(leaveAtText(leaveAtFrom(0, '18:40', NOW), NOW, 'en')).toBe('Leave today 18:40');
    expect(dayChip(2, NOW, 'zh-Hant')).toEqual({ text: '週五', label: '星期五，12 月 11 日' });
    expect(clampLeaveAt(NOW - 1000, NOW)).toBe(NOW);
    expect(clampLeaveAt(NOW + 30 * 86_400_000, NOW)).toBe(Date.UTC(2026, 11, 15, 15, 59));
  });
  it('names trip ends, marking an estimated point', () => {
    expect(endpointName({ kind: 'you' }, 'en')).toBe('Your location');
    expect(endpointName({ kind: 'pin', name: '', lat: 0, lon: 0 }, 'zh-Hant')).toBe('地圖上的位置');
    expect(endpointName({ kind: 'place', name: '忠孝東路四段122號', lat: 0, lon: 0, approx: true }, 'zh-Hant')).toBe(
      '約略位置 · 忠孝東路四段122號',
    );
  });
  it('shows walks as minutes, and says every metre figure as straight-line to screen readers', () => {
    const steps = optionSteps(trip('live'), INDEX, 'zh-Hant', { origin: '你的位置', originYou: true, destination: '目的地' });
    const walks = steps.filter((s): s is Extract<PlanStep, { kind: 'walk' }> => s.kind === 'walk');
    expect(walks.every(w => /直線約 \d+ 公尺，為估計/.test(w.aria))).toBe(true);
    // The final walk offers the maps app; the first (short) one does not.
    expect(walks.map(w => !!w.maps)).toEqual([false, true]);
  });
});

describe('walkSpoken', () => {
  it('calls a straight-line walk an estimate, and a mapped walk by its length along the walkways', () => {
    expect(walkSpoken(5, { straightM: 300 }, 'zh-Hant')).toBe('步行約 5 分（直線約 300 公尺，為估計）');
    const routed = { straightM: 300, walk: { s: 380, m: 450, source: 'routed' as const, uncertaintyS: 60 } };
    expect(walkSpoken(6, routed, 'zh-Hant')).toBe('步行約 6 分（約 450 公尺，依步道地圖）');
    expect(walkSpoken(6, routed, 'en')).toBe('Walk about 6 min (about 450 m along mapped walkways)');
    // A walk the map could not route stays a straight-line estimate.
    expect(walkSpoken(6, { ...routed, walk: { ...routed.walk, source: 'straight' } }, 'zh-Hant')).toContain('直線');
  });
});

describe('farYouEnd (your location far outside the area)', () => {
  const SHILIN = { lat: 25.0935, lon: 121.526, you: false };
  const YAKUSHIMA = { lat: 30.33, lon: 130.5, you: true };
  it('is the end that is your location outside greater Taipei and far from the other end', () => {
    expect(farYouEnd(YAKUSHIMA, SHILIN)).toBe('from');
    expect(farYouEnd(SHILIN, YAKUSHIMA)).toBe('to'); // swapped
    expect(farYouEnd({ lat: 22.99, lon: 120.2, you: true }, SHILIN)).toBe('from'); // Tainan
  });
  it('is not a chosen end, your location in the area, or a missing end', () => {
    expect(farYouEnd({ ...YAKUSHIMA, you: false }, SHILIN)).toBeNull();
    expect(farYouEnd({ lat: 25.047, lon: 121.517, you: true }, SHILIN)).toBeNull(); // Taipei Main
    expect(farYouEnd(null, SHILIN)).toBeNull();
    expect(farYouEnd(YAKUSHIMA, null)).toBeNull();
  });
});

describe('the marks of a trip on the map', () => {
  /** A trip over rides from stop to stop. */
  const rides = (...pairs: [StopLocation, StopLocation][]): Itinerary => {
    const it = trip('headway'),
      bus = it.legs.find((l): l is BusLeg => l.kind === 'bus')!;
    return { ...it, legs: pairs.map(([a, b]) => ({ ...bus, from: end(a), to: end(b) })) };
  };
  const D = loc('D', 121.5202), // 20 m past C: the same stop
    E: StopLocation = { ...loc('E', 121.521), name: LOCS.C.name, nameEn: LOCS.C.nameEn }; // 100 m past C, the same name
  const index = { locations: { ...LOCS, D, E } };
  const drawn = (it: Itinerary) => optionMarks(it, index, 'en').map(h => [h.points[0]![0], h.label, h.colorIndex]);

  it("names where the rider boards and gets off, in the ride's colour", () => {
    const marks = optionMarks(rides([LOCS.A, LOCS.C]), index, 'en');
    expect(marks.map(h => [h.kind, h.label])).toEqual([
      ['planStop', 'A Stop'],
      ['planStop', 'C Stop'],
    ]);
    expect(new Set(marks.map(h => h.colorIndex)).size).toBe(1);
    expect(optionMarks(rides([LOCS.A, LOCS.C]), index, 'zh-Hant').map(h => h.label)).toEqual(['A站', 'C站']);
  });
  it('draws a change at one stop once, in the colour of the ride boarded there', () => {
    const [a, change, b] = drawn(rides([LOCS.A, LOCS.C], [D, LOCS.B]));
    expect([a![1], change![1], b![1]]).toEqual(['A Stop', 'D Stop', 'B Stop']);
    expect(change![2]).toBe(b![2]);
    expect(change![2]).not.toBe(a![2]);
  });
  it('names a change between two poles of one name once', () => {
    expect(drawn(rides([LOCS.A, LOCS.C], [E, LOCS.B])).map(m => m[1])).toEqual(['A Stop', '', 'C Stop', 'B Stop']);
  });
  it('marks both lines of an interchange whose tracks end apart, under one name', () => {
    const [bus] = rides([LOCS.A, LOCS.C]).legs as BusLeg[];
    const rail = (from: StopLocation, to: StopLocation, path: [number, number][], colour: string) =>
      ({ ...bus, kind: 'rail', from: end(from), to: end(to), path, colour }) as unknown as Itinerary['legs'][number];
    const it = rides([LOCS.A, LOCS.C]);
    it.legs = [
      rail(
        LOCS.A,
        LOCS.C,
        [
          [121.5, 25],
          [121.52, 25.0005],
        ],
        '#c48c31',
      ),
      rail(
        LOCS.C,
        LOCS.B,
        [
          [121.519, 25],
          [121.51, 25],
        ],
        '#e3002c',
      ),
    ];
    expect(optionMarks(it, index, 'en').map(h => [h.points[0], h.label, h.colour])).toEqual([
      [[121.5, 25], 'A Stop', '#c48c31'],
      [[121.52, 25.0005], '', '#c48c31'],
      [[121.519, 25], 'C Stop', '#e3002c'],
      [[121.51, 25], 'B Stop', '#e3002c'],
    ]);
  });
  it('gives every mark its own id', () => {
    const ids = optionMarks(rides([LOCS.A, LOCS.C], [D, LOCS.B], [E, LOCS.A]), index, 'en').map(h => h.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("marks the known ends; a start at the rider's own location is not drawn", () => {
    const kinds = (hs: ReturnType<typeof endMarks>) => hs.map(h => [h.kind, h.selected]);
    expect(kinds(endMarks({ lat: 25, lon: 121.5 }, { lat: 25, lon: 121.6 }))).toEqual([
      ['planStart', true],
      ['planDestination', undefined],
    ]);
    expect(kinds(endMarks({ lat: 25, lon: 121.5, you: true }, null))).toEqual([['planStart', false]]);
    expect(endMarks(null, null)).toEqual([]);
  });
});

// core/planner/departures and the waits timing.ts reads from them: which way each branch the cities list runs, and what a bus that runs
// a few times a day costs a rider who might miss it.
import { describe, expect, it } from 'vitest';
import { withDepartures, type CityDays } from '../src/core/planner/departures';
import { buildTransitNetwork, type Pattern } from '../src/core/planner/network';
import { plan, type BusLeg, type Itinerary } from '../src/core/planner/router';
import { liveWait } from '../src/core/planner/live';
import { headwayWait, listedNext, type WaitContext } from '../src/core/planner/timing';
import { busRows, tripCandidates } from '../src/core/trip/buses';
import { taipeiServiceDay, type CityDay, type TimetableItem } from '../src/core/timetable';
import type { Direction, Route, RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const taipei = (hhmm: string, date = '2026-12-23') => Date.parse(`${date}T${hhmm}:00+08:00`);
const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / 100_778 });
const window = (first: string, last: string): RouteService => ({ first, last, peakHeadway: null, offPeakHeadway: null, note: null });

interface Def {
  name?: string;
  ends?: [string, string];
  /** Stops of the way out; the way back is the same stops reversed, unless `loop`. */
  stops: [name: string, x: number, y?: number][];
  loop?: boolean;
  service: [RouteService, RouteService?];
  /** Branch number → its name. */
  branches: Record<number, string>;
}
function index(defs: Record<string, Def>): StaticIndex {
  const locations: Record<string, StopLocation> = {};
  const sequences: Record<string, RouteVisit[]> = {};
  const visitsByLocation: Record<string, RouteVisit[]> = {};
  const routes: Record<string, Route> = {};
  const routeIdByPath: Record<string, string> = {};
  for (const [id, d] of Object.entries(defs)) {
    const routeId = `ntpc:${id}`;
    const labels: Record<string, { zh: string; en: string }> = {};
    for (const [n, zh] of Object.entries(d.branches)) {
      routeIdByPath[`ntpc:P${n}`] = routeId;
      labels[`ntpc:P${n}`] = { zh, en: '' };
    }
    const [departure, destination] = d.ends ?? [d.stops[0]![0], d.stops.at(-1)![0]];
    routes[routeId] = {
      id: routeId,
      name: d.name ?? id,
      departure,
      destination,
      operator: '',
      service: { 0: d.service[0], 1: d.service[1] ?? d.service[0] },
      servicePaths: { parentPageId: '', paths: {}, labels },
    };
    for (const dir of (d.loop ? [0] : [0, 1]) as Direction[])
      sequences[`${routeId}:${dir}`] = (dir ? [...d.stops].reverse() : d.stops).map(([name, x, y], i) => {
        const locationId = `ntpc:${name}`;
        locations[locationId] = { id: locationId, name, address: '', bearing: '', ...at(x, y) };
        const v: RouteVisit = { routeId, direction: dir, stopId: `${routeId}:${dir}:${i}`, seq: i + 1, locationId, name };
        (visitsByLocation[locationId] ??= []).push(v);
        return v;
      });
  }
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes,
    sequences,
    visitsByLocation,
    routeIdByPath,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}
const leaves = (...times: string[]): TimetableItem[] => times.map(time => ({ kind: 'departure', time, last: false }));
const city = (branches: Record<number, TimetableItem[]>): CityDays => ({
  ntpc: new Map(Object.entries(branches).map(([n, items]) => [Number(n), [{ source: 'weekly', items }]])) as CityDay,
});
function network(defs: Record<string, Def>, branches: Record<number, TimetableItem[]>, now = taipei('10:00')) {
  const idx = index(defs);
  return withDepartures(buildTransitNetwork(idx), idx, city(branches), taipeiServiceDay(now));
}
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`;
const leaving = (net: { patterns: Pattern[] }, id: string, dir: Direction) => {
  const p = net.patterns.find(x => x.routeId === `ntpc:${id}` && x.direction === dir)!;
  return p.departures ? [...p.departures.leave].map(clock) : null;
};
const LINE: Def['stops'] = [
  ['三芝國中', 0],
  ['中途', 3000],
  ['新光醫院', 6000],
];

describe('withDepartures', () => {
  it('reads the direction from the first and last departures the route publishes for it', () => {
    const net = network(
      { F137: { stops: LINE, service: [window('08:00', '13:50'), window('09:40', '15:10')], branches: { 1: 'F137', 2: 'F137' } } },
      { 1: leaves('08:00', '09:50', '13:50'), 2: leaves('09:40', '11:10', '15:10') },
    );
    expect(leaving(net, 'F137', 0)).toEqual(['08:00', '09:50', '13:50']);
    expect(leaving(net, 'F137', 1)).toEqual(['09:40', '11:10', '15:10']);
  });

  it.each([
    ['內科10(錦繡-內科)', '內科10(內科-錦繡)', '內科通勤專車10', ['錦繡', '內湖科技園區']],
    ['內科19(捷市政府-內科)', '內科19(內科-捷市政府)', '內科通勤專車19', ['捷運市政府站', '內湖科技園區']],
    ['內科2往內湖科技園區', '內科2往中和', '內科通勤專車2', ['中和', '內湖科技園區']],
    ['通勤27去程半', '通勤27返程半', '通勤27', ['新北投', '市政府']],
    ['南軟雙和(上午)(北客)', '南軟雙和(下午)(北客)', '南軟通勤專車雙和線', ['土城', '南港']],
    ['952三芝國中', '952新光醫院', '952', ['板橋', '南崁']],
  ])('reads it from the branch name where the times fit both ways: %s, %s', (out, back, name, ends) => {
    // The commuter routes publish one window for both ways: out in the morning, back in the evening.
    const net = network(
      { R: { name, ends: ends as [string, string], stops: LINE, service: [window('06:30', '18:30')], branches: { 1: out, 2: back } } },
      { 1: leaves('06:30', '07:10'), 2: leaves('18:00', '18:30') },
    );
    expect(leaving(net, 'R', 0)).toEqual(['06:30', '07:10']);
    expect(leaving(net, 'R', 1)).toEqual(['18:00', '18:30']);
  });

  it('goes by the listed departures at weekends and holidays, where only a weekday frequency is published', () => {
    const service = {
      ...window('06:00', '22:00'),
      peakHeadway: '1015',
      offPeakHeadway: '2030',
      holidayFirst: '06:00',
      holidayLast: '22:00',
    };
    const wait = (date: string, more: Partial<RouteService> = {}, time = '12:05') => {
      const defs = { 208: { stops: LINE, loop: true, service: [{ ...service, ...more }] as [RouteService], branches: { 1: '208' } } };
      const net = network(defs, { 1: leaves('06:00', '12:00', '12:40', '13:20', '22:00') }, taipei('10:00', date));
      const w = headwayWait(net.patterns[0]!, 0, taipei(time, date))!;
      return [w.source, w.waitS / 60];
    };
    expect(wait('2026-12-24')).toEqual(['headway', 12.5]);
    for (const date of ['2026-12-25', '2026-12-26']) {
      expect(wait(date)).toEqual(['timetable', 35]);
      expect(wait(date, { holidayOffPeakHeadway: '4040' })).toEqual(['headway', 20]);
    }
  });

  it('takes a name that says out or back over the times, and 往返 for a round trip', () => {
    const service: Def['service'] = [window('06:00', '20:00'), window('07:00', '21:00')];
    const net = network(
      { R: { stops: LINE, service, branches: { 1: 'R返程', 2: 'R去程' } }, Q: { stops: LINE, service, branches: { 3: 'Q往返' } } },
      { 1: leaves('06:00', '20:00'), 2: leaves('07:00', '21:00'), 3: leaves('09:00', '10:00') },
    );
    expect(leaving(net, 'R', 0)).toEqual(['07:00', '21:00']);
    expect(leaving(net, 'R', 1)).toEqual(['06:00', '20:00']);
    expect(leaving(net, 'Q', 0)).toEqual(['09:00', '10:00']);
    expect(leaving(net, 'Q', 1)).toHaveLength(2);
  });

  it('sends a branch that names no direction out and back: the return passes after the whole way out', () => {
    const net = network(
      { 618: { stops: LINE, service: [window('06:00', '14:45')], branches: { 1: '618', 2: '618延三芝國中' } } },
      { 1: leaves('06:00', '14:45'), 2: leaves('10:00') },
    );
    const [out, back] = [net.patterns.find(p => p.direction === 0)!, net.patterns.find(p => p.direction === 1)!];
    expect(leaving(net, '618', 0)).toEqual(['06:00', '10:00', '14:45']);
    expect(back.departures!.leave[0]).toBeCloseTo(6 * 60 + out.at.at(-1)! / 60);
    expect(back.departures!.outMin[0]).toBeCloseTo(out.at.at(-1)! / 60);
  });

  it('does not count a round trip twice where its two halves are listed too, nor buses for dogs', () => {
    const times = leaves('06:00', '22:00');
    const net = network(
      {
        紅26: {
          stops: LINE,
          service: [window('06:00', '22:00')],
          branches: { 1: '紅26', 2: '紅26去(車機)', 3: '紅26返(車機)', 4: '紅26狗狗公車' },
        },
      },
      { 1: times, 2: times, 3: times, 4: leaves('10:00') },
    );
    expect(leaving(net, '紅26', 0)).toEqual(['06:00', '22:00']);
    expect(leaving(net, '紅26', 1)).toEqual(['06:00', '22:00']);
  });
});

describe('headwayWait with published departures', () => {
  const half = leaves(...Array.from({ length: 27 }, (_, i) => clock(6 * 60 + i * 30))); // 06:00 to 19:00
  const loop = (service = window('06:00', '19:00')): Record<string, Def> => ({
    1: { stops: LINE, loop: true, service: [service], branches: { 1: '1' } },
  });
  const of = (items: TimetableItem[], hhmm: string, pos = 0, service?: RouteService, ctx?: WaitContext) => {
    const p = network(loop(service), { 1: items }).patterns[0]!;
    return headwayWait(p, pos, taipei(hhmm), ctx);
  };
  const timetabled = (min: number) => ({ waitS: min * 60, maxS: min * 60, listed: true, source: 'timetable' });
  const theLast = (min: number) => ({ ...timetabled(min), last: true });

  it('waits for the next bus listed, a scheduled time', () => {
    expect(of(half, '10:05')).toEqual(timetabled(25));
    expect(of(leaves('08:00', '18:00'), '16:30')).toMatchObject({ waitS: 90 * 60, source: 'timetable' });
  });
  it('charges half the gap for a bus the rider may just miss, and says how often it runs', () => {
    expect(of(half, '10:20')).toEqual({ waitS: 15 * 60, maxS: 30 * 60, headwayS: 30 * 60, listed: true, source: 'headway' });
    // Due in two minutes: too close to count on, so the one after.
    expect(of(half, '10:28')).toEqual(timetabled(32));
  });
  it('names a rare bus, and the last one, however soon it leaves; after another ride only with ten minutes in hand', () => {
    const rare = leaves('10:20', '14:20');
    const late = window('08:00', '19:00');
    expect(of(rare, '10:12')).toEqual(timetabled(8));
    expect(of(rare, '10:18')).toBeNull(); // too close to count on, and the next is four hours off
    expect(of(rare, '10:05', 0, undefined, { rides: 1 })).toEqual(timetabled(15));
    expect(of(leaves('10:20', '12:20'), '10:12', 0, undefined, { rides: 1 })).toEqual(theLast(128));
    expect(of(leaves('08:00', '10:20'), '10:12', 0, late)).toEqual(theLast(8));
    expect(of(leaves('08:00', '10:20'), '10:12', 0, late, { rides: 1 })).toBeNull();
  });
  it('waits for the listed bus after the live one the rider misses, not that one again or a whole gap after it', () => {
    const items = leaves('10:20', '10:50', '14:50');
    const p = network(loop(), { 1: items }).patterns[0]!;
    const missed = (hhmm: string, ready: string) => {
      const now = taipei('10:10');
      const row = { routeId: p.routeId, stopId: p.stopIds[0]!, status: 'eta' as const, sourceUpdatedAt: now };
      return liveWait([{ ...row, etaSeconds: (taipei(hhmm) - now) / 1000 }], now)(p, 0, taipei(ready));
    };
    expect(missed('10:20', '10:22')).toEqual(timetabled(28));
    expect(missed('10:12', '10:14')).toEqual(timetabled(36)); // running early: still the 10:20
    expect(missed('10:25', '10:26')).toEqual(timetabled(24));
  });
  it('counts buses after midnight as the end of the day', () => {
    const night = leaves('00:10', '06:00', '23:40');
    expect(of(night, '23:45')).toEqual(theLast(25));
    expect(of(night, '05:50')).toEqual(timetabled(10));
    const p = network(loop(), { 1: night }).patterns[0]!; // of the 23rd
    expect(headwayWait(p, 0, taipei('00:02', '2026-12-24'))).toEqual(theLast(8));
    expect(headwayWait(p, 0, taipei('00:02', '2026-12-23'))?.source).not.toBe('timetable');
    const w: TimetableItem[] = [{ kind: 'window', start: '22:00', end: '00:30', min: 20, max: 40 }];
    expect(of(w, '23:45')).toMatchObject({ headwayS: 30 * 60, source: 'headway' });
  });
  it('allows for a bus running ahead of its estimated time along the route', () => {
    const p = network(loop(), { 1: half }).patterns[0]!;
    const rideMin = p.at[2]! / 60;
    const wait = headwayWait({ ...p, at: p.at.map(x => (x * 60) / rideMin) }, 2, taipei('10:25'))!; // an hour from the start
    // The 09:30 is estimated here at 10:30, but may come up to 12 minutes before that.
    expect(wait.waitS).toBe(35 * 60);
  });
  it('has nothing after the last one, or when the next is hours away', () => {
    expect(of(leaves('08:00', '10:00'), '10:30', 0, window('08:00', '19:00'))).toBeNull();
    expect(of(leaves('06:30', '18:30'), '10:30', 0, window('06:30', '18:30'))).toBeNull();
  });
  it('uses the frequency windows listed', () => {
    const w: TimetableItem[] = [{ kind: 'window', start: '09:00', end: '12:00', min: 20, max: 40 }];
    expect(of(w, '10:00')).toEqual({ waitS: 15 * 60, maxS: 40 * 60, headwayS: 30 * 60, source: 'headway' });
    expect(of(w, '08:30')).toEqual(timetabled(30)); // when it starts, a time like any other
    expect(of(w, '13:00')).toBeNull();
  });
  it('leaves a route that publishes its headway alone, and guesses on another day', () => {
    const p = network(loop(), { 1: half }).patterns[0]!;
    const every: Pattern = { ...p, service: { ...p.service!, offPeakHeadway: '1020' } };
    expect(headwayWait(every, 0, taipei('10:05'))).toMatchObject({ waitS: 450, source: 'headway' });
    expect(headwayWait(p, 0, taipei('10:05', '2026-12-24'))?.source).toBe('unknown');
  });
});

describe('the rows of a rider waiting at the stop', () => {
  const defs: Record<string, Def> = {
    F1: { stops: LINE, loop: true, service: [window('06:00', '20:00')], branches: { 1: 'F1' } },
    F2: { stops: LINE, loop: true, service: [window('06:00', '20:00')], branches: { 2: 'F2' } },
    F3: { stops: LINE, loop: true, service: [window('06:00', '20:00')], branches: { 3: 'F3' } },
  };
  const rows = (branches: Record<number, TimetableItem[]>, hhmm: string) => {
    const net = network(defs, branches);
    return busRows(net, tripCandidates(net, 'ntpc:三芝國中', 'ntpc:新光醫院'), [], taipei(hhmm)).map(r => [r.routeId.slice(5), r.time]);
  };
  const window30: TimetableItem[] = [{ kind: 'window', start: '09:00', end: '12:00', min: 20, max: 40 }];

  it('name the next listed bus, soonest first, and a frequency only where one is listed', () => {
    expect(rows({ 1: leaves('10:40', '14:00'), 2: leaves('10:10', '10:40'), 3: window30 }, '10:00')).toEqual([
      ['F2', { kind: 'listed', at: taipei('10:10') }],
      ['F3', { kind: 'every', min: 30 }],
      ['F1', { kind: 'listed', at: taipei('10:40') }],
    ]);
  });
  it('keep a rare bus while it may just be late, then drop it', () => {
    const last = { 1: leaves('08:00', '10:00'), 2: leaves('10:05', '10:12'), 3: window30 };
    expect(rows(last, '10:08')).toContainEqual(['F1', { kind: 'listed', at: taipei('10:00'), was: true }]);
    // Not above one on its way; and a frequent route is on to its next.
    expect(rows(last, '10:08')[0]).toEqual(['F2', { kind: 'listed', at: taipei('10:12') }]);
    // The day's last one for half an hour: nothing says that it has gone, and no other comes.
    expect(rows(last, '10:11').map(r => r[0])).toEqual(['F2', 'F1', 'F3']);
    expect(rows(last, '10:29').map(r => r[0])).toContain('F1');
    expect(rows(last, '10:31').map(r => r[0])).not.toContain('F1');
    const more = { ...last, 1: leaves('08:00', '10:00', '12:30') };
    expect(rows(more, '10:11').find(r => r[0] === 'F1')).toEqual(['F1', { kind: 'listed', at: taipei('12:30') }]);
  });
  it('leave a route that publishes its headway, or another day, to the headway', () => {
    const p = network(defs, { 1: leaves('10:40') }).patterns.find(x => x.routeId === 'ntpc:F1')!;
    expect(listedNext({ ...p, service: { ...p.service!, offPeakHeadway: '1020' } }, 0, taipei('10:00'))).toBeUndefined();
    expect(listedNext(p, 0, taipei('10:00', '2026-12-24'))).toBeUndefined();
  });
});

describe('planning with a bus that rarely runs', () => {
  // A stop served by a bus every half hour and by one that runs three times a day, a little faster; as 862 and F137 to 三芝.
  const straight: Def['stops'] = [
    ['醫院', -9000],
    ['車站', 0],
    ['中途', 3000],
    ['三芝', 9000],
  ];
  const winding: Def['stops'] = [
    ['車站', 0],
    ['山路', 3000, 1500],
    ['三芝', 9000],
  ];
  const defs: Record<string, Def> = {
    862: { stops: winding, loop: true, service: [window('06:00', '20:00')], branches: { 1: '862' } },
    F137: { stops: straight, loop: true, service: [window('09:40', '15:10')], branches: { 2: 'F137' } },
  };
  const lists = { 1: leaves('06:00', '09:30', '10:00', '10:30', '11:00', '20:00'), 2: leaves('09:40', '11:10', '15:10') };
  const req = { from: at(0), to: at(9000), departAt: taipei('10:18') };
  const firstBus = (net: Parameters<typeof plan>[0]) => plan(net, req).itineraries[0]!.legs.find(l => l.kind === 'bus') as BusLeg;

  it('puts the regular bus first, with the departures or without', () => {
    expect(firstBus(network(defs, lists)).routeId).toBe('ntpc:862');
    const guessed = buildTransitNetwork(index(defs));
    guessed.patterns.forEach(p => (p.measuredHeadwayMin = p.routeId === 'ntpc:862' ? 30 : 255));
    expect(firstBus(guessed).routeId).toBe('ntpc:862');
  });
  it('boards where the rider walks least for the same bus, whatever second they leave', () => {
    // The listed times of the first two stops differ by a rounding error.
    const line: Def['stops'] = [
      ['火車站', 0],
      ['市場', 512],
      ['灣潭', 9000],
    ];
    const net = network(
      { F815: { stops: line, loop: true, service: [window('06:20', '15:50')], branches: { 1: 'F815' } } },
      { 1: leaves('13:00') },
    );
    for (let s = 0; s < 120; s++)
      for (const x of [0, 520]) {
        const p = plan(net, { from: at(x), to: at(9000), departAt: taipei('12:45') + s * 1000 + s * 7 });
        const bus = p.itineraries[0]!.legs.find(l => l.kind === 'bus') as BusLeg;
        expect([s, x, bus.boarding]).toEqual([s, x, x ? 1 : 0]);
      }
  });
  it('keeps a rare bus about to leave as the last chance, marked tight, and only when nothing surer goes', () => {
    const { F137, 862: regular } = defs;
    const soon = { ...req, departAt: taipei('09:55') };
    const lone = network({ F137: F137! }, { 2: leaves('09:40', '15:10') });
    // Due at the station a minute or two after the rider gets there, and the next is five hours off.
    const reach = lone.patterns[0]!.at[1]! / 60;
    const departAt = taipei('09:40') + (reach - 2) * 60_000;
    const bus = plan(lone, { ...soon, departAt }).itineraries[0]!.legs.find(l => l.kind === 'bus') as BusLeg;
    expect(bus).toMatchObject({ routeId: 'ntpc:F137', wait: 'timetable', tight: true });
    // Gone by its estimate: no way.
    expect(plan(lone, { ...soon, departAt: departAt + 3 * 60_000 }).itineraries).toEqual([]);
    const both = network({ F137: F137!, 862: regular! }, { 1: leaves('10:00', '10:30'), 2: leaves('09:40', '15:10') });
    const all = plan(both, { ...soon, departAt }).itineraries.flatMap(it => it.legs.filter(l => l.kind === 'bus')) as BusLeg[];
    expect(all.map(l => l.routeId)).toEqual(['ntpc:862']);
    // 862 gets there about as soon: nothing worth running for.
    expect(plan(both, { ...soon, departAt }).leaving).toBeUndefined();
  });
  it('offers one about to leave beside its next departure, apart, when that is over an hour later', () => {
    const go = (...times: string[]) => {
      const net = network({ F137: defs.F137! }, { 2: leaves(...times) });
      const departAt = taipei('09:40') + (net.patterns[0]!.at[1]! / 60 - 2) * 60_000;
      const p = plan(net, { ...req, departAt });
      const bus = (it?: Itinerary) => it?.legs.find(l => l.kind === 'bus') as BusLeg | undefined;
      return { sure: p.itineraries.map(it => bus(it)!), now: bus(p.leaving) };
    };
    const late = go('09:40', '11:50');
    expect(late.sure).toHaveLength(1);
    expect(late.sure[0]!.tight).toBeUndefined();
    expect(late.now).toMatchObject({ routeId: 'ntpc:F137', wait: 'timetable', tight: true });
    expect((late.sure[0]!.departAt - late.now!.departAt) / 60_000).toBeCloseTo(130);
    expect(go('09:40', '10:35').now).toBeUndefined();
  });
  it('does not put a bus about to leave beside a walk the rider can count on', () => {
    // Two stops 1.1 km apart: a 20-minute walk, and the day's last bus due in 2 minutes.
    const near: Def = {
      stops: [
        ['甲站', 0],
        ['乙站', 1100],
      ],
      service: [window('15:00', '15:00'), window('15:30', '15:30')],
      branches: { 5: '甲站-乙站' },
    };
    const net = network({ near }, { 5: leaves('15:00') });
    const go = (hhmm: string, x: number) => plan(net, { from: at(0), to: at(x), departAt: taipei(hhmm) });
    const trip = (hhmm: string, x: number) => go(hhmm, x).itineraries.map(it => it.legs.map(l => l.kind));
    expect(trip('14:58', 1100)).toEqual([['walk']]);
    // It stands apart, as it saves over ten minutes on foot.
    expect(go('14:58', 1100).leaving?.legs.find(l => l.kind === 'bus')).toMatchObject({ tight: true });
    // The same bus with time in hand is offered, so it is only the hurry that leaves it out above.
    expect(trip('14:50', 1100).flat()).toContain('bus');
    expect(go('14:50', 1100).leaving).toBeUndefined();
  });
  it('still offers the rare one when it is the only way', () => {
    const { F137 } = defs;
    const bus = firstBus(network({ F137: F137! }, { 2: lists[2] }));
    expect(bus).toMatchObject({ routeId: 'ntpc:F137', wait: 'timetable' });
    expect((bus.departAt - bus.readyAt) / 60_000).toBeGreaterThan(60);
  });
});

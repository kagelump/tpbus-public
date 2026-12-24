// core/planner/arrive-by: the latest ways to be somewhere by a time, from timetables and frequencies.
import { describe, expect, it } from 'vitest';
import { leaveAt, planArriveBy } from '../src/core/planner/arrive-by';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, unsure, type Itinerary } from '../src/core/planner/router';
import { headwayWait, type WaitProvider } from '../src/core/planner/timing';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / 100_775 });
const taipei = (hhmm: string) => Date.parse(`2026-12-09T${hhmm}:00+08:00`); // a Wednesday
const MIN = 60_000;

const STOPS: Record<string, [x: number, y: number]> = {
  a: [0, 0],
  b: [4000, 0],
  c: [8000, 0],
  far: [0, 700],
  d: [30_000, 0],
  c2: [8000, 60],
};
const locations: Record<string, StopLocation> = {};
for (const [id, [x, y]] of Object.entries(STOPS))
  locations[`tpe:${id}`] = { id: `tpe:${id}`, name: id, address: '', bearing: '', ...at(x, y) };
const seq = (routeId: string, ids: string[]): RouteVisit[] =>
  ids.map((s, i) => ({ routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i, locationId: `tpe:${s}`, name: s }));
const often: RouteService = { first: '05:30', last: '23:00', peakHeadway: '1010', offPeakHeadway: '2020', note: null };
function network(routes: Record<string, { ids: string[]; service: RouteService }>) {
  const index: StaticIndex = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: Object.fromEntries(
      Object.entries(routes).map(([id, r]) => [
        id,
        { id, name: id, departure: '', destination: '', operator: '', service: { 0: r.service } },
      ]),
    ),
    sequences: Object.fromEntries(Object.entries(routes).map(([id, r]) => [`${id}:0`, seq(id, r.ids)])),
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
  return buildTransitNetwork(index);
}
const NET = network({ 'tpe:Often': { ids: ['a', 'b', 'c'], service: often } });
const REQ = { from: at(0, -150), to: at(8000, -80) };
const on =
  (net = NET) =>
  () =>
    Promise.resolve({ net });
/** The answer of a search nothing stopped. */
const arrive = async (...a: Parameters<typeof planArriveBy>) => (await planArriveBy(...a))!;
/** When it arrives with the longest wait for every bus. */
const latest = (it: Itinerary, net = NET, wait: WaitProvider = headwayWait) => leaveAt(it, it.departAt, net, wait, true)!.arriveAt;
const rides = (it: Itinerary) => it.legs.filter(l => l.kind !== 'walk').map(l => l.routeId);

describe('a trip to be there by a time', () => {
  it('leaves as late as it can and is still in time with the longest wait', async () => {
    const by = taipei('14:00');
    const p = await arrive(REQ, by, taipei('10:00'), on());
    const it0 = p.itineraries[0]!;
    expect(p.arriveBy).toBe(by);
    expect(rides(it0)).toEqual(['tpe:Often']);
    expect(latest(it0)).toBeLessThanOrEqual(by);
    expect(by - latest(it0)).toBeLessThan(2 * MIN);
    // It arrives, with an ordinary wait, half the 20 minutes between buses sooner than that.
    expect(Math.round((latest(it0) - it0.arriveAt) / MIN)).toBe(10);
    // The same trip is what the planner gives for that departure.
    const forward = plan(NET, { ...REQ, departAt: it0.departAt }).itineraries.find(x => rides(x).length)!;
    expect([rides(forward), forward.arriveAt]).toEqual([rides(it0), it0.arriveAt]);
    expect(it0.departAt % MIN).toBe(0);
    expect(it0.legs.every((l, i) => !i || l.departAt >= it0.legs[i - 1]!.arriveAt)).toBe(true);
  });

  it('is at the stop in good time for a bus that leaves at a time of its own', async () => {
    // One bus an hour, at the hour, that says no longest wait.
    const hourly: WaitProvider = (p, pos, readyAt, ctx) => {
      const w = headwayWait(p, pos, readyAt, ctx);
      const hour = 60 * MIN;
      return w && { waitS: (Math.ceil((readyAt + 3 * MIN) / hour) * hour - readyAt) / 1000, source: 'timetable' };
    };
    const p = await arrive(REQ, taipei('14:55'), taipei('10:00'), on(), hourly);
    const it0 = p.itineraries[0]!;
    const bus = it0.legs.find(l => l.kind === 'bus')!;
    expect(bus).toMatchObject({ departAt: taipei('14:00') });
    const inHand = (taipei('14:00') - (bus.kind === 'bus' ? bus.readyAt : 0)) / MIN;
    expect(inHand).toBeGreaterThanOrEqual(5);
    expect(inHand).toBeLessThan(6);
    expect(it0.arriveAt).toBeLessThanOrEqual(taipei('14:55'));
  });

  it('never leaves in the past: too soon to be in time, there is no way', async () => {
    const p = await arrive(REQ, taipei('14:00'), taipei('13:52'), on());
    expect(p).toMatchObject({ itineraries: [], empty: 'noRoute' });
    const soon = await arrive(REQ, taipei('14:00'), taipei('12:55') + 20_000, on());
    expect(soon.itineraries[0]!.departAt).toBeGreaterThan(taipei('12:55'));
  });

  it('finds none before the first bus', async () => {
    const p = await arrive(REQ, taipei('05:20'), taipei('01:00'), on());
    expect([p.itineraries.length, p.empty]).toEqual([0, 'noRoute']);
  });

  it('keeps a way that leaves sooner only for fewer changes or a shorter walk, and walks to a place close by', async () => {
    const net = network({
      'tpe:Often': { ids: ['a', 'b', 'c'], service: often },
      'tpe:Slow': { ids: ['far', 'b', 'c2'], service: { ...often, offPeakHeadway: '3030' } },
    });
    const p = await arrive(REQ, taipei('14:00'), taipei('10:00'), on(net));
    expect(p.itineraries.map(rides)).toEqual([['tpe:Often']]); // 700 m further, less often
    const near = await arrive({ from: at(0), to: at(500) }, taipei('14:00'), taipei('10:00'), on());
    const walk = near.itineraries[0]!;
    expect(walk.legs.map(l => l.kind)).toEqual(['walk']);
    expect(taipei('14:00') - walk.arriveAt).toBeLessThan(MIN);
  });

  /** The latest minute to leave at which a plan from there is in time with the longest waits, by trying every one. */
  const everyMinute = (net: typeof NET, by: number, from: number, wait: WaitProvider = headwayWait) => {
    for (let t = by; t >= from; t -= MIN)
      for (const x of plan(net, { ...REQ, departAt: t }, { wait }).itineraries) {
        const slow = leaveAt(x, t, net, wait, true);
        if (slow && slow.arriveAt <= by) return t;
      }
    return null;
  };

  it('leaves for a bus the city lists, never at a time none leaves', async () => {
    const net = network({
      'tpe:Listed': { ids: ['a', 'b', 'c'], service: { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null } },
    });
    const leave = [12 * 60, 13 * 60 + 5, 14 * 60 + 20];
    const p0 = net.patterns[0]!;
    p0.departures = { dayAt: taipei('00:00'), leave, outMin: leave.map(() => 0), windows: [] } as never;
    const p = await arrive(REQ, taipei('14:10'), taipei('10:00'), on(net));
    const bus = p.itineraries[0]!.legs.find(l => l.kind === 'bus')!;
    expect(bus.departAt).toBe(taipei('13:05'));
    expect(p.itineraries[0]!.departAt).toBeLessThan(taipei('13:05'));
    expect(p.itineraries[0]!.departAt).toBeGreaterThan(taipei('12:45'));
  });

  it('still catches the last bus after the longest wait for the one before', async () => {
    const net = network({
      'tpe:First': { ids: ['a', 'b'], service: often },
      'tpe:Second': { ids: ['b', 'c'], service: { ...often, last: '21:00' } },
    });
    const p = await arrive(REQ, taipei('23:00'), taipei('19:00'), on(net));
    const it0 = p.itineraries[0]!;
    expect(rides(it0)).toEqual(['tpe:First', 'tpe:Second']);
    expect(latest(it0, net)).toBeLessThanOrEqual(taipei('23:00'));
    const second = leaveAt(it0, it0.departAt, net, headwayWait, true)!.legs.filter(l => l.kind === 'bus')[1]!;
    expect(second.kind === 'bus' && second.readyAt).toBeLessThanOrEqual(taipei('21:01'));
  });

  it('is in time whatever the waits, also where buses start to come more often on the way', () => {
    const net = network({ 'tpe:First': { ids: ['a', 'b'], service: often }, 'tpe:Second': { ids: ['b', 'c'], service: often } });
    for (let leave = taipei('16:00'); leave < taipei('17:00'); leave += 5 * MIN) {
      const x = plan(net, { ...REQ, departAt: leave }).itineraries.find(i => rides(i).length === 2)!;
      const [one, two] = x.legs.filter(l => l.kind === 'bus');
      const by = latest(x, net);
      const after = x.legs.slice(x.legs.indexOf(two!)).reduce((ms, l) => ms + l.arriveAt - l.departAt, 0);
      const between = x.legs.slice(x.legs.indexOf(one!), x.legs.indexOf(two!)).reduce((ms, l) => ms + l.arriveAt - l.departAt, 0);
      const ready = one!.kind === 'bus' ? one!.readyAt : 0;
      for (let t = ready; t <= ready + headwayWait(net.patterns[0]!, 0, ready)!.maxS! * 1000; t += MIN) {
        const second = t + between;
        expect(second + headwayWait(net.patterns[1]!, 0, second)!.maxS! * 1000 + after).toBeLessThanOrEqual(by);
      }
    }
  });

  it('follows a trip as the planner made it, the time to cross at a change included', () => {
    const net = network({ 'tpe:First': { ids: ['a', 'b'], service: often }, 'tpe:Second': { ids: ['b', 'c'], service: often } });
    const x = plan(net, { ...REQ, departAt: taipei('12:46') }).itineraries.find(i => rides(i).length === 2)!;
    expect(x.legs.filter(l => l.kind === 'bus').map(l => l.bufferS)).toEqual([undefined, 60]);
    expect(leaveAt(x, x.departAt, net, headwayWait)).toEqual(x);
  });

  it('finds a rare bus hours before', async () => {
    const service = { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null };
    const net = network({ 'tpe:Rare': { ids: ['a', 'b', 'c'], service } });
    const leave = [9 * 60, 11 * 60, 18 * 60];
    net.patterns[0]!.departures = { dayAt: taipei('00:00'), leave, outMin: leave.map(() => 0), windows: [] } as never;
    const p = await arrive(REQ, taipei('16:30'), taipei('08:00'), on(net));
    expect(p.itineraries[0]!.legs.find(l => l.kind === 'bus')!.departAt).toBe(taipei('11:00'));
    // And says when the one it leaves for is the day's last.
    const late = await arrive(REQ, taipei('19:00'), taipei('08:00'), on(net));
    expect(late.itineraries[0]!.legs.find(l => l.kind === 'bus')).toMatchObject({ departAt: taipei('18:00'), last: true });
    expect(p.itineraries[0]!.legs.find(l => l.kind === 'bus')).not.toHaveProperty('last');
  });

  it.each(['07:05', '09:10', '14:00', '17:10', '19:45', '23:30'])('leaves as late as trying every minute finds, for %s', async hhmm => {
    const by = taipei(hhmm);
    const from = by - 150 * MIN;
    const p = await arrive(REQ, by, from, on());
    const want = everyMinute(NET, by, from);
    expect(p.itineraries[0]?.departAt ?? null).toBe(want);
  });

  it('for the early morning, finds the last bus of the evening before', async () => {
    const day = 24 * 60 * MIN;
    const p = await arrive(REQ, taipei('05:00') + day, taipei('22:00'), on());
    expect(rides(p.itineraries[0]!)).toEqual(['tpe:Often']);
    expect(p.itineraries[0]!.departAt).toBeGreaterThan(taipei('22:00'));
  });

  /** A network of these routes, those with minutes of the day listed leaving then only. */
  const listed = (routes: Record<string, { ids: string[]; leave?: number[] }>, dayAt = taipei('00:00')) => {
    const service = { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null };
    const net = network(
      Object.fromEntries(Object.entries(routes).map(([id, r]) => [id, { ids: r.ids, service: r.leave ? service : often }])),
    );
    for (const p of net.patterns) {
      const leave = routes[p.routeId]!.leave;
      if (leave) p.departures = { dayAt, leave: Float64Array.from(leave), outMin: new Float64Array(leave.length), windows: [] };
    }
    return net;
  };

  it('keeps the only coach, of the evening before, for every deadline of the morning', async () => {
    const coach = taipei('20:30') - 24 * 60 * MIN;
    const wait: WaitProvider = (_p, _pos, readyAt) =>
      readyAt <= coach && coach - readyAt < 30 * MIN ? { waitS: (coach - readyAt) / 1000, source: 'timetable' } : null;
    for (let by = taipei('05:00'); by <= taipei('09:30'); by += 15 * MIN) {
      const p = await arrive(REQ, by, coach - 3 * 60 * MIN, on(), wait);
      expect(p.itineraries.map(it => it.legs.find(l => l.kind === 'bus')!.departAt)).toEqual([coach]);
    }
  });

  it('shows a rare bus without a change beside the later way with one', async () => {
    const net = network({
      'tpe:One': { ids: ['a', 'b'], service: often },
      'tpe:Two': { ids: ['b', 'c'], service: often },
      'tpe:Direct': { ids: ['a', 'b', 'c2'], service: often },
    });
    const wait: WaitProvider = p => {
      const s = (p.routeId === 'tpe:Direct' ? 95 : 2) * 60;
      return { waitS: s, maxS: s, headwayS: s, source: 'headway' };
    };
    const p = await arrive(REQ, taipei('14:00'), taipei('09:00'), on(net), wait);
    expect(p.itineraries.map(rides)).toEqual([['tpe:One', 'tpe:Two'], ['tpe:Direct']]);
    expect(p.itineraries[0]!.departAt - p.itineraries[1]!.departAt).toBeGreaterThan(45 * MIN);
  });

  it('looks further back for a listed bus when nobody knows when the later one comes', async () => {
    const service = { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null };
    const net = network({ 'tpe:Listed': { ids: ['a', 'c'], service }, 'tpe:Unknown': { ids: ['a', 'b', 'c2'], service } });
    const listedBus = net.patterns.find(p => p.routeId === 'tpe:Listed')!;
    listedBus.departures = { dayAt: taipei('00:00'), leave: Float64Array.of(11 * 60 + 45), outMin: new Float64Array(1), windows: [] };
    const p = await arrive(REQ, taipei('14:00'), taipei('09:00'), on(net));
    expect(p.itineraries.map(it => [rides(it)[0], unsure(it)])).toEqual([
      ['tpe:Unknown', true],
      ['tpe:Listed', false],
    ]);
  });

  // Departures in minutes of the day, of two variants of one coach line: the planner shows only the sooner at a time.
  it.each([
    { a: [260, 270, 355], b: [205, 230, 285] },
    { a: [260, 280, 345, 355], b: [285] },
    { a: [215, 225, 290], b: [275, 330] },
    { a: [230, 260, 270], b: [315] }, // a start at 04:30 is too late for 05:50 and one at 03:45 finds nothing: 04:22 is between
    { a: [230, 315], b: [245, 255, 270] },
  ])('never leaves sooner for a later deadline, on a coach line of two variants: $a and $b', async ({ a, b }) => {
    const net = listed({ 'tpe:A': { ids: ['a', 'd'], leave: a }, 'tpe:B': { ids: ['a', 'd'], leave: b } });
    let before = 0;
    for (let by = taipei('04:30'); by <= taipei('07:30'); by += 5 * MIN) {
      const p = await arrive({ ...REQ, to: at(30_000, -80) }, by, taipei('01:30'), on(net));
      const leaves = Math.max(0, ...p.itineraries.map(it => it.departAt));
      expect(leaves).toBeGreaterThanOrEqual(before);
      before = leaves;
    }
    // In the end the last coach of the day, the usual time in hand before it: not one before it.
    const last = taipei('00:00') + Math.max(...a, ...b) * MIN;
    expect(last - before).toBeLessThanOrEqual(10 * MIN);
  });

  it.each(['05:30', '07:00', '19:00', '23:40'])('never leaves sooner for a later deadline, from %s on', async hhmm => {
    const net = network({
      'tpe:Often': { ids: ['a', 'b', 'c'], service: often },
      'tpe:First': { ids: ['a', 'b'], service: { ...often, first: '06:10', last: '21:30' } },
      'tpe:Second': { ids: ['b', 'c2'], service: { ...often, first: '05:10', peakHeadway: '0508', offPeakHeadway: '3040' } },
    });
    let before = 0;
    for (let by = taipei(hhmm); by <= taipei(hhmm) + 90 * MIN; by += 5 * MIN) {
      const p = await arrive(REQ, by, taipei(hhmm) - 12 * 60 * MIN, on(net));
      const leaves = Math.max(0, ...p.itineraries.map(it => it.departAt));
      expect(leaves).toBeGreaterThanOrEqual(before);
      before = leaves;
    }
    expect(before).toBeGreaterThan(0);
  });

  it('stops when told to', async () => {
    let asked = 0;
    const p = await planArriveBy(REQ, taipei('14:00'), taipei('10:00'), async () => (++asked < 2 ? { net: NET } : null));
    expect([p, asked]).toEqual([null, 2]);
  });
});

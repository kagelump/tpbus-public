// core/planner/arrive-by: the latest ways to be somewhere by a time, from timetables and frequencies.
import { describe, expect, it } from 'vitest';
import { arrivesByLatest, planArriveBy } from '../src/core/planner/arrive-by';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type Itinerary } from '../src/core/planner/router';
import { headwayWait, type WaitProvider } from '../src/core/planner/timing';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / 100_775 });
const taipei = (hhmm: string) => Date.parse(`2026-12-09T${hhmm}:00+08:00`); // a Wednesday
const MIN = 60_000;

const STOPS: Record<string, [x: number, y: number]> = { a: [0, 0], b: [4000, 0], c: [8000, 0], far: [0, 700], c2: [8000, 60] };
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
const rides = (it: Itinerary) => it.legs.filter(l => l.kind !== 'walk').map(l => l.routeId);

describe('a trip to be there by a time', () => {
  it('leaves as late as it can and is still in time with the longest wait', async () => {
    const by = taipei('14:00');
    const p = await planArriveBy(REQ, by, taipei('10:00'), on());
    const it0 = p.itineraries[0]!;
    expect(p.arriveBy).toBe(by);
    expect(rides(it0)).toEqual(['tpe:Often']);
    expect(arrivesByLatest(it0)).toBeLessThanOrEqual(by);
    expect(by - arrivesByLatest(it0)).toBeLessThan(2 * MIN);
    // It arrives, with an ordinary wait, half the 20 minutes between buses sooner than that.
    expect(Math.round((arrivesByLatest(it0) - it0.arriveAt) / MIN)).toBe(10);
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
    const p = await planArriveBy(REQ, taipei('14:55'), taipei('10:00'), on(), hourly);
    const it0 = p.itineraries[0]!;
    const bus = it0.legs.find(l => l.kind === 'bus')!;
    expect(bus).toMatchObject({ departAt: taipei('14:00') });
    const inHand = (taipei('14:00') - (bus.kind === 'bus' ? bus.readyAt : 0)) / MIN;
    expect(inHand).toBeGreaterThanOrEqual(5);
    expect(inHand).toBeLessThan(6);
    expect(it0.arriveAt).toBeLessThanOrEqual(taipei('14:55'));
  });

  it('never leaves in the past: too soon to be in time, there is no way', async () => {
    const p = await planArriveBy(REQ, taipei('14:00'), taipei('13:52'), on());
    expect(p).toMatchObject({ itineraries: [], empty: 'noRoute' });
    const soon = await planArriveBy(REQ, taipei('14:00'), taipei('12:55') + 20_000, on());
    expect(soon.itineraries[0]!.departAt).toBeGreaterThan(taipei('12:55'));
  });

  it('finds none before the first bus', async () => {
    const p = await planArriveBy(REQ, taipei('05:20'), taipei('01:00'), on());
    expect([p.itineraries.length, p.empty]).toEqual([0, 'noRoute']);
  });

  it('keeps a way that leaves sooner only for fewer changes or a shorter walk, and walks to a place close by', async () => {
    const net = network({
      'tpe:Often': { ids: ['a', 'b', 'c'], service: often },
      'tpe:Slow': { ids: ['far', 'b', 'c2'], service: { ...often, offPeakHeadway: '3030' } },
    });
    const p = await planArriveBy(REQ, taipei('14:00'), taipei('10:00'), on(net));
    expect(p.itineraries.map(rides)).toEqual([['tpe:Often']]); // 700 m further, less often
    const near = await planArriveBy({ from: at(0), to: at(500) }, taipei('14:00'), taipei('10:00'), on());
    const walk = near.itineraries[0]!;
    expect(walk.legs.map(l => l.kind)).toEqual(['walk']);
    expect(taipei('14:00') - walk.arriveAt).toBeLessThan(MIN);
  });
});

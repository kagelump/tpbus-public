// The night's last bus of a route that publishes only its hours and a frequency (New Taipei's BL15: 05:40 to 00:10, every 8 to 12 min): the
// plan and the started trip name it, and the plan says that it is the last way there.
import { describe, expect, it, vi } from 'vitest';
import { lastStart, mayBeLast } from '../src/core/planner/last-way';
import { liveWait, type LiveArrival } from '../src/core/planner/live';
import { buildTransitNetwork, type TransitNetwork } from '../src/core/planner/network';
import { plan, type BusLeg, type Plan } from '../src/core/planner/router';
import { headwayWait, lastBusNear } from '../src/core/planner/timing';
import { busRows, tripCandidates } from '../src/core/trip/buses';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { optionSteps, presentPlan } from '../src/features/plan/model';
import { whenHtml } from '../src/features/plan/ride-view';

const late = vi.hoisted(() => ({ on: false }));
vi.mock('../src/core/late-routes', () => ({ runsLate: () => late.on }));

const taipei = (hhmm: string, date = '2026-12-25') => Date.parse(`${date}T${hhmm}:00+08:00`);
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / 100_778 });
const BL15: RouteService = { first: '05:40', last: '00:10', peakHeadway: '0812', offPeakHeadway: '0812', note: null };

/** Routes along the same four stops, 3 km apart, the third of them 8 min along. */
function city(services: Record<string, RouteService>): { index: StaticIndex; net: TransitNetwork } {
  const locations: Record<string, StopLocation> = {};
  const sequences: Record<string, RouteVisit[]> = {};
  const routes: StaticIndex['routes'] = {};
  for (const [name, service] of Object.entries(services)) {
    const routeId = `ntpc:${name}`;
    routes[routeId] = { id: routeId, name, departure: '', destination: '', operator: '', service: { 0: service } };
    sequences[`${routeId}:0`] = ['A', 'B', 'C', 'D'].map((stop, i) => {
      const locationId = `ntpc:${stop}`;
      locations[locationId] = { id: locationId, name: stop, address: '', bearing: '', ...at(i * 3000) };
      return { routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId, name: stop };
    });
  }
  const index: StaticIndex = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes,
    sequences,
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
  const net = buildTransitNetwork(index);
  for (const p of net.patterns) (p as { at: unknown }).at = p.at.map((_, i) => i * 240);
  return { index, net };
}
const live = (sourceUpdatedAt: number, etaSeconds: number): LiveArrival =>
  ({
    routeId: 'ntpc:BL15',
    stopId: 'ntpc:BL15:2',
    direction: 0,
    status: 'eta',
    etaSeconds,
    sourceUpdatedAt,
    tier: 'live',
  }) as unknown as LiveArrival;
const request = (departAt: number) => ({ from: at(6000), to: at(9000), departAt });
const bus = (p: Plan) => p.itineraries[0]?.legs.find((l): l is BusLeg => l.kind === 'bus');

describe('the last bus by published hours', () => {
  it('is named from half an hour before it is due at the stop, not from further off', () => {
    const p = city({ BL15 }).net.patterns[0]!;
    expect(headwayWait(p, 2, taipei('00:05'))).toMatchObject({ headwayS: 600, lastAt: taipei('00:18') });
    expect(headwayWait(p, 2, taipei('23:49', '2026-12-24'))!.lastAt).toBe(taipei('00:18'));
    expect(headwayWait(p, 2, taipei('23:40', '2026-12-24'))!.lastAt).toBeUndefined();
    // And at the stop for a while after, for one that runs late.
    expect(lastBusNear(p, 2, taipei('00:25'))).toBe(taipei('00:18'));
    expect(lastBusNear(p, 2, taipei('00:55'))).toBeUndefined();
  });

  it('is not named where buses run on after the hours, or run all night by them', () => {
    const all = city({ N: { ...BL15, first: '00:01', last: '23:59' } }).net.patterns[0]!;
    expect(headwayWait(all, 2, taipei('23:55', '2026-12-24'))?.lastAt).toBeUndefined();
    late.on = true;
    expect(headwayWait(city({ BL15 }).net.patterns[0]!, 2, taipei('00:05'))!.lastAt).toBeUndefined();
    expect(lastBusNear(city({ BL15 }).net.patterns[0]!, 2, taipei('00:05'))).toBeUndefined();
    late.on = false;
  });

  it('stands in the plan in place of the frequency, and beside a live time', () => {
    const { index, net } = city({ BL15 });
    const p = plan(net, request(taipei('00:05')));
    expect(bus(p)!.lastBusAt).toBe(taipei('00:18'));
    const row = presentPlan(p, index, 'zh-Hant').options[0]!.row;
    expect(row.seq.find(i => i.kind === 'ride')).toMatchObject({ ride: { when: { kind: 'lastBus', clock: '00:18', soon: true } } });
    expect(row.aria).toContain('末班公車約 00:18 到站');
    expect(whenHtml({ kind: 'lastBus', clock: '00:18', soon: true }, 'en', 'row')).toContain('last ~00:18');

    const soon = plan(net, request(taipei('00:05')), { wait: liveWait([live(taipei('00:05'), 600)], taipei('00:05')) });
    expect(bus(soon)).toMatchObject({ wait: 'live', lastBusAt: taipei('00:18') });
    const names = { origin: 'o', originYou: true, destination: 'd', destinationStop: false };
    const steps = optionSteps(soon.itineraries[0]!, index, 'en', names);
    expect(steps.find(s => s.kind === 'ride')).toMatchObject({ later: 'Last bus ~00:18' });
  });

  it('is the latest of the routes that do the ride, and none where one of them runs on', () => {
    const ride = (other: Partial<RouteService>) => bus(plan(city({ BL15, X: { ...BL15, ...other } }).net, request(taipei('00:05'))))!;
    expect(ride({ last: '00:15' })).toMatchObject({ alsoRoutes: [expect.any(String)], lastBusAt: taipei('00:23') });
    expect(ride({ last: '01:30' }).lastBusAt).toBeUndefined();
  });

  it('is on the started trip at the stop', () => {
    const { net } = city({ BL15 });
    const rows = (hhmm: string, arrivals: LiveArrival[] = [], came?: string) =>
      busRows(
        net,
        tripCandidates(net, 'ntpc:C', 'ntpc:D'),
        arrivals,
        taipei(hhmm),
        'read',
        came ? new Map([['ntpc:BL15:0', taipei(came)]]) : undefined,
      );
    expect(rows('00:01')).toMatchObject([{ time: { kind: 'every', min: 10 }, lastAt: taipei('00:18') }]);
    expect(rows('00:12')).toMatchObject([{ time: { kind: 'listed', at: taipei('00:18') }, last: true }]);
    expect(rows('00:12', [live(taipei('00:12'), 300)])).toMatchObject([{ time: { kind: 'live', min: 5 }, lastAt: taipei('00:18') }]);
    // Seen at the stop when it was due: that was it.
    expect(rows('00:17', [], '00:16')).toEqual([]);
  });
});

describe('the last way there', () => {
  const { net } = city({ BL15 });
  const later = async (departAt: number) => plan(net, request(departAt));
  it('is found by planning again for a few minutes later', async () => {
    const start = (hhmm: string) => lastStart(taipei(hhmm), later);
    expect(await start('00:11')).toBe(taipei('00:11'));
    expect(await start('00:03')).toBe(taipei('00:13'));
    expect(await lastStart(taipei('22:00', '2026-12-24'), later)).toBeNull();
    expect(await lastStart(taipei('00:11'), async () => null)).toBeNull(); // another plan took over
  });
  it('is not looked for while a ride runs on, nor where one can walk', async () => {
    expect(mayBeLast((await later(taipei('00:05'))).itineraries)).toBe(true);
    expect(mayBeLast((await later(taipei('22:00', '2026-12-24'))).itineraries)).toBe(false);
    expect(mayBeLast(plan(net, { ...request(taipei('00:05')), to: at(6500) }).itineraries)).toBe(false);
    expect(mayBeLast([])).toBe(false);
  });
});

// Late at night: a route that publishes no hours is not planned on, one that does still is, and a trip with no way to go now names the
// first departure of the morning instead (core/planner/first).
import { describe, expect, it } from 'vitest';
import type { IntercityTimetable } from '../src/core/intercity';
import { beats, firstMorningRide, mayWait } from '../src/core/planner/first';
import { hopeful, liveWait, tonightWait, type LiveArrival } from '../src/core/planner/live';
import type { Pattern, TransitNetwork } from '../src/core/planner/network';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type PlanRequest } from '../src/core/planner/router';
import { headwayWait, lastDue } from '../src/core/planner/timing';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const taipei = (hhmm: string, date = '2026-12-24') => Date.parse(`${date}T${hhmm}:00+08:00`);
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / 100_778 });
const hhmm = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(11, 16);
const hours = (first: string | null, last: string | null, headway: string | null = null): RouteService => ({
  first,
  last,
  peakHeadway: headway,
  offPeakHeadway: headway,
  note: null,
});

/** Routes along the same four stops, 3 km apart. */
function network(services: Record<string, RouteService>): TransitNetwork {
  const locations: Record<string, StopLocation> = {};
  const sequences: Record<string, RouteVisit[]> = {};
  const routes: StaticIndex['routes'] = {};
  for (const [name, service] of Object.entries(services)) {
    const routeId = `tpe:${name}`;
    routes[routeId] = { id: routeId, name, departure: '', destination: '', operator: '', service: { 0: service } };
    sequences[`${routeId}:0`] = ['A', 'B', 'C', 'D'].map((stop, i) => {
      const locationId = `tpe:${stop}`;
      locations[locationId] = { id: locationId, name: stop, address: '', bearing: '', ...at(i * 3000) };
      return { routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId, name: stop };
    });
  }
  return buildTransitNetwork({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes,
    sequences,
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  });
}
const pattern = (service: RouteService) => network({ R: service }).patterns[0]!;
const timetable = (...trips: (number | null)[][]): IntercityTimetable => ({
  trips: trips.map(t => ({ sub: '', at: t, days: 0b1111111 })),
  headways: [],
  noService: [],
});

describe('a route near its published last departure', () => {
  const far = (p: Pattern, min: number): Pattern => ({ ...p, at: p.at.map((_, i) => i * min * 60) as unknown as Pattern['at'] });
  it('still has its live site asked while its last bus, too close to plan on, may be running late', () => {
    const p = far(pattern(hours('05:45', '22:00')), 20); // the last bus passes the third stop at 22:40
    const ask = (hhmm: string) => hopeful(headwayWait, () => true)(p, 2, taipei(hhmm));
    expect(headwayWait(p, 2, taipei('22:32'))).toBeNull();
    expect(ask('22:32')).toMatchObject({ waitS: 0, guess: true });
    expect(ask('22:39')).toMatchObject({ waitS: 0, guess: true });
    expect(ask('22:45')).toBeNull();
  });
  it('that reaches a stop after midnight is still to come there, and was due by the hours and the ride', () => {
    const p = far(pattern(hours('05:45', '23:45', '1010')), 18); // passes the third stop at 00:21
    expect(headwayWait(p, 2, taipei('00:05'))).toMatchObject({ source: 'headway' });
    expect(headwayWait(p, 2, taipei('00:25'))).toBeNull();
    expect(lastDue(p, 2, taipei('00:25'))).toEqual({ at: taipei('00:21'), last: true });
    expect(lastDue(pattern(hours(null, null)), 0, taipei('23:10'))).toBeNull(); // publishes no hours: no telling
  });
  it('has no bus after it, and none that would leave after it', () => {
    const p = pattern(hours('05:00', '00:20', '2030')); // the 212 night bus
    expect(headwayWait(p, 0, taipei('00:25'))).toBeNull();
    // Ten minutes along: the last one passes at 00:30, sooner than half the usual gap.
    const along = far(p, 10);
    expect(headwayWait(along, 1, taipei('00:22'))).toMatchObject({ waitS: 8 * 60, maxS: 8 * 60, headwayS: 25 * 60 });
    expect(headwayWait(along, 1, taipei('00:26'))).toBeNull(); // it may have passed already
    expect(headwayWait(along, 1, taipei('00:26'), { lastChance: true })).toMatchObject({ waitS: 4 * 60, tight: true });
    expect(headwayWait(along, 1, taipei('00:26'), { lastChance: true, rides: 1 })).toBeNull();
    expect(headwayWait(along, 1, taipei('00:15'))).toMatchObject({ waitS: 12.5 * 60 });
  });
  it('offers none after it to a rider who just misses a live bus', () => {
    const p = far(pattern(hours('06:00', '22:30', '1520')), 20); // the last one passes the second stop at 22:50
    const missed = (bus: string, ready: string, ctx = {}) => {
      const now = taipei('22:35');
      const row = { routeId: p.routeId, stopId: p.stopIds[1]!, status: 'eta' as const, sourceUpdatedAt: now };
      return liveWait([{ ...row, etaSeconds: (taipei(bus) - now) / 1000 }], now)(p, 1, taipei(ready), ctx);
    };
    expect(missed('22:36', '22:37')).toMatchObject({ waitS: 13 * 60, maxS: 13 * 60 }); // the 22:50, not one at 22:53
    expect(missed('22:42', '22:43')).toBeNull(); // that was the last one
    expect(missed('22:44', '22:45', { lastChance: true })).toBeNull();
  });
  it('without a headway either', () => {
    const p = pattern(hours('06:00', '22:00'));
    expect(headwayWait(p, 0, taipei('21:50'))).toMatchObject({ waitS: 10 * 60, guess: true });
    expect(headwayWait(p, 0, taipei('21:58'))).toBeNull();
    expect(headwayWait(p, 0, taipei('22:01'))).toBeNull();
  });
  it('still counts the last bus until its time for a rider at the stop', () => {
    const p = pattern(hours('06:00', '22:00', '1010'));
    expect(headwayWait(p, 0, taipei('21:59'), { anyLeft: true })).toMatchObject({ waitS: 60, source: 'headway' });
    expect(headwayWait(p, 0, taipei('22:01'), { anyLeft: true })).toBeNull();
  });
});

describe('a route that publishes no hours', () => {
  const p = pattern(hours(null, null));
  it('is guessed at hourly by day, and not planned on at night', () => {
    for (const t of ['07:00', '10:00', '18:00', '22:10'])
      expect(headwayWait(p, 0, taipei(t))).toMatchObject({ source: 'unknown', guess: true });
    for (const t of ['23:00', '00:25', '02:30', '04:55']) expect(headwayWait(p, 0, taipei(t))).toBeNull();
  });

  it('counts the bus from its first stop, and never against a stop far along a long route by day', () => {
    const long: Pattern = { ...p, at: p.at.map((_, i) => i * 2 * 3600) as unknown as Pattern['at'] };
    expect(headwayWait(long, 1, taipei('00:30'))).toBeNull(); // it left at 22:30, and the next guessed one after 23:00
    expect(headwayWait(long, 1, taipei('06:30'))).toBeNull(); // it left at 04:30
    expect(headwayWait(long, 3, taipei('07:00'))).not.toBeNull();
  });

  it('is not planned on where its timetable is empty, but is after the last timed stop of a night coach', () => {
    const coach = (tt: IntercityTimetable): Pattern => ({ ...p, timetable: { tt, seq: [0, 1, 2, 3] } }) as unknown as Pattern;
    expect(headwayWait(coach(timetable()), 1, taipei('02:00'))).toBeNull();
    expect(headwayWait(coach(timetable()), 1, taipei('10:00'))).toMatchObject({ guess: true });
    const night = coach(timetable([135, 145, null, null]));
    expect(headwayWait(night, 0, taipei('02:00'))).toMatchObject({ source: 'timetable', waitS: 15 * 60 });
    expect(headwayWait(night, 2, taipei('02:05'))).toMatchObject({ guess: true });
    expect(headwayWait(night, 2, taipei('03:30'))).toBeNull();
  });
});

describe('a night bus that publishes its hours', () => {
  it('is planned on as before, with a headway or without', () => {
    expect(headwayWait(pattern(hours('23:30', '05:00', '3030')), 0, taipei('02:30'))).toMatchObject({ source: 'headway' });
    expect(headwayWait(pattern(hours('23:30', '05:00')), 0, taipei('02:30'))).toMatchObject({ source: 'unknown' });
  });
});

describe('a bus the live feed says has stopped for the night', () => {
  const p = pattern(hours('00:00', '23:59', '1010'));
  const row = (at: number, over: Partial<LiveArrival> = {}) =>
    [
      { routeId: p.routeId, stopId: p.stopIds[0], status: 'last_bus_gone', etaSeconds: null, sourceUpdatedAt: at, ...over },
    ] as LiveArrival[];
  it('is not waited for there before morning, and is after it', () => {
    for (const now of [taipei('23:30', '2026-12-23'), taipei('00:30')]) {
      const wait = tonightWait(row(now), now);
      expect(wait(p, 0, taipei('01:30'))).toBeNull();
      expect(wait(p, 1, taipei('01:30'))).not.toBeNull();
      expect(wait(p, 0, taipei('05:20'))).not.toBeNull();
    }
  });
  it('takes nothing from an old row, a bus on its way, or one read in the morning or by day', () => {
    const now = taipei('00:30');
    for (const rows of [row(now - 3600_000), row(now, { status: 'eta', etaSeconds: 60 })])
      expect(tonightWait(rows, now)(p, 0, taipei('01:30'))).not.toBeNull();
    for (const t of ['04:30', '15:00']) expect(tonightWait(row(taipei(t)), taipei(t))(p, 0, taipei(t) + 3600_000)).not.toBeNull();
  });
});

describe('the first ride of the morning', () => {
  const req = (t: string, date?: string): PlanRequest => ({ from: at(-50), to: at(9050), departAt: taipei(t, date) });
  const look = async (net: TransitNetwork, r: PlanRequest) => {
    const now = plan(net, r);
    return { now, first: await firstMorningRide(now, r, async () => ({ net })) };
  };

  it('is named when nothing runs, with a time to leave that finds it', async () => {
    const net = network({ day: hours('05:20', '23:00', '1010'), unlisted: hours(null, null) });
    for (const r of [req('02:30'), req('23:50', '2026-12-23')]) {
      const { now, first } = await look(net, r);
      expect(now.empty).toBe('noRoute');
      expect(first!.ride).toMatchObject({ routeId: 'tpe:day' });
      expect(hhmm(first!.ride.departAt)).toBe('05:20');
      const then = plan(net, { ...r, departAt: first!.leaveAt });
      expect(then.itineraries[0]!.legs.find(l => l.kind === 'bus')).toMatchObject({ routeId: 'tpe:day' });
      expect(Math.abs(then.itineraries[0]!.arriveAt - first!.itinerary.arriveAt)).toBeLessThan(60_000);
    }
  });

  it('never names a guess, nor looks by day or where a way goes now', async () => {
    expect((await look(network({ unlisted: hours(null, null) }), req('02:30'))).first).toBeNull();
    expect((await look(network({ day: hours('16:00', '23:00', '1010') }), req('10:00'))).first).toBeNull();
    const net = network({ night: hours('23:30', '05:00', '3030'), day: hours('05:20', '23:00', '1010') });
    expect((await look(net, req('02:30'))).first).toBeNull();
  });

  it('is better than a night tour that arrives after it, not than one that arrives before', async () => {
    const net = network({ day: hours('05:20', '23:00', '1010') });
    const r = req('02:30');
    const first = (await look(net, r)).first!;
    const tour = (arrive: string) => ({ itineraries: [{ ...first.itinerary, departAt: r.departAt, arriveAt: taipei(arrive) }] });
    expect(mayWait(tour('04:00'), r.departAt)).toBe(false);
    expect(mayWait(tour('05:00'), r.departAt)).toBe(true);
    expect(beats(first, tour('05:00'))).toBe(false);
    expect(beats(first, tour('09:00'))).toBe(true);
    expect(await firstMorningRide(tour('05:00'), r, async () => ({ net }))).toBeNull();
  });
});

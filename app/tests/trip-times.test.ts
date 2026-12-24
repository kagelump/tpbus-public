// The waiting rows of buses with only a published timetable (coaches, other cities' buses): core/planner/timing `listedNext`.
import { describe, expect, it } from 'vitest';
import type { IntercityTimetable } from '../src/core/intercity';
import { buildTransitNetwork, type Pattern } from '../src/core/planner/network';
import { listedAfter } from '../src/core/planner/timing';
import { busRows, tripCandidates } from '../src/core/trip/buses';
import type { StaticIndex } from '../src/core/types';

/** Thursday 2026-12-24, Taipei time. */
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(2026, 11, 24, h! - 8, m);
};
const min = (hhmm: string) => (at(hhmm) - at('00:00')) / 60_000;
const trips = (...times: string[]): IntercityTimetable => ({
  trips: times.map(t => ({ days: 127, at: [min(t), min(t) + 20], sub: '' })),
  headways: [],
  noService: [],
});
const rows = (timetables: Record<string, IntercityTimetable>, hhmm: string) => {
  const ids = Object.keys(timetables);
  const visits = ids.map(r =>
    ['P', 'Q'].map((s, i) => ({ routeId: `hua:${r}`, direction: 0, stopId: `${r}:${i}`, seq: i, locationId: `hua:${s}`, name: s })),
  );
  const net = buildTransitNetwork({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      ['P', 'Q'].map((s, i) => [`hua:${s}`, { id: `hua:${s}`, name: s, address: '', bearing: '', lat: 23.98 + i * 0.05, lon: 121.6 }]),
    ),
    routes: Object.fromEntries(ids.map(r => [`hua:${r}`, { id: `hua:${r}`, name: r, departure: '', destination: '', operator: '' }])),
    sequences: Object.fromEntries(ids.map((r, i) => [`hua:${r}:0`, visits[i]])),
    visitsByLocation: Object.fromEntries(['P', 'Q'].map((s, i) => [`hua:${s}`, visits.map(v => v[i])])),
    intercity: { live: {}, timetable: Object.fromEntries(ids.map(r => [`hua:${r}:0`, timetables[r]])) },
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  } as unknown as StaticIndex);
  return busRows(net, tripCandidates(net, 'hua:P', 'hua:Q'), [], at(hhmm)).map(r => [
    r.routeId.slice(4),
    r.time.kind === 'listed' ? { kind: 'listed', at: new Date(r.time.at + 8 * 3600_000).toISOString().slice(11, 16) } : r.time,
    ...(r.last ? ['last'] : []),
  ]);
};
const listed = (t: string) => ({ kind: 'listed', at: t });

describe('waiting for buses that only have a timetable', () => {
  it('each names its next one, soonest first, and the last of the day', () => {
    const two = { 1139: trips('19:54', '20:30'), 1129: trips('18:50', '19:50'), 1128: trips('12:00', '21:55') };
    expect(rows(two, '19:46')).toEqual([
      ['1129', listed('19:50'), 'last'],
      ['1139', listed('19:54')],
      ['1128', listed('21:55'), 'last'],
    ]);
  });
  it('a bus some minutes late stays, below one that is due, for a tenth of the gap to the next, at most ten minutes', () => {
    const one = { 1061: trips('19:20', '20:20', '23:59'), 1062: trips('19:40', '23:58') };
    expect(rows(one, '19:26')).toEqual(
      [
        ['1061', listed('19:20')],
        ['1062', listed('19:40')],
      ].sort((a, b) => (a[0]! > b[0]! ? 1 : -1)),
    );
    expect(rows(one, '19:27')).toEqual([
      ['1062', listed('19:40')],
      ['1061', listed('20:20')],
    ]);
    expect(rows(one, '19:50')[0]).toEqual(['1062', listed('19:40')]);
    expect(rows(one, '19:51')).toEqual([['1061', listed('20:20')]]); // 1062's next is over three hours off
  });
  it('a frequent one is on to its next at once', () => {
    expect(rows({ 5: trips('19:20', '19:25', '19:30', '19:35') }, '19:26')).toEqual([['5', listed('19:30')]]);
  });
  it('a frequency where the timetable gives one now, nothing where it has no time for the stop, no row once the day is over', () => {
    const window: IntercityTimetable = {
      trips: [],
      headways: [{ days: 127, start: 360, end: 1320, min: 10, max: 20, sub: '' }],
      noService: [],
    };
    const untimed: IntercityTimetable = { trips: [{ days: 127, at: [null, min('20:00')], sub: '' }], headways: [], noService: [] };
    expect(rows({ 1: window, 2: untimed, 3: trips('08:00') }, '19:00')).toEqual([
      ['1', { kind: 'every', min: 15 }],
      ['2', { kind: 'none' }],
    ]);
  });
});

it('names the bus after a coach, but not past one whose time at this stop is not published', () => {
  const after = (...more: IntercityTimetable['trips']) => {
    const tt: IntercityTimetable = { ...trips(), trips: [...trips('21:20', '21:50').trips, ...more] };
    const next = listedAfter({ timetable: { tt, seq: [0, 1] }, at: [0, 1200] } as unknown as Pattern, 1, at('21:38'), at('21:30'));
    return next && [next.at - at('22:10'), next.last];
  };
  expect(after()).toEqual([0, true]);
  expect(after({ days: 127, at: [min('21:35'), null], sub: '' })).toBeNull(); // about 21:55 here
});

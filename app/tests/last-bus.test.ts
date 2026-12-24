// The day's last bus (core/last-bus): when it is sure, where each source says it, and the 「末班」 / "Last bus" tag on every screen.
import { describe, expect, it } from 'vitest';
import type { IntercityTimetable } from '../src/core/intercity';
import { departuresAt } from '../src/core/intercity-schedule';
import { intercityArrivals, type IntercityLive } from '../src/core/intercity-arrivals';
import {
  dayOver,
  lastBusOf,
  lastHasLeft,
  lastListedAt,
  lastMayCome,
  lastOnTheWay,
  onDay,
  taipeiDayNumber,
  type StopSays,
} from '../src/core/last-bus';
import { runsLate } from '../src/core/late-routes';
import late from '../src/core/late-routes.json';
import { liveWait } from '../src/core/planner/live';
import type { Pattern } from '../src/core/planner/network';
import { presentLocation } from '../src/core/present';
import { etaLabel } from '../src/core/status';
import type { Arrival, ArrivalsResult, RouteService, RouteVisit, StaticIndex } from '../src/core/types';
import { parseArrivals, type Feed, type RawEta } from '../src/data/taipei-parse';
import { rideOf, rideSpoken } from '../src/features/plan/model';
import { homeEtas } from '../src/ui/home-sheet';
import { renderCardsHtml } from '../src/ui/cards';

const taipei = (hhmm: string, date = '2026-12-22') => Date.parse(`${date}T${hhmm}:00+08:00`); // a Tuesday
const hours = (first: string | null, last: string | null, o: Partial<RouteService> = {}): RouteService => ({
  first,
  last,
  peakHeadway: null,
  offPeakHeadway: null,
  note: null,
  ...o,
});

describe('dayOver', () => {
  const today = taipeiDayNumber(taipei('12:00'));
  const dep = (hhmm: string, day = today) => {
    const [h, m] = hhmm.split(':').map(Number);
    return { at: onDay(day, h! * 60 + m!), day };
  };
  it('is true from the last departure of the day on, not while another is listed', () => {
    const day = [dep('06:00'), dep('22:00'), dep('06:00', today + 1)];
    expect(dayOver(day, taipei('21:59'))).toBe(false);
    expect(dayOver(day, taipei('22:00'))).toBe(true);
    expect(dayOver(day, taipei('02:00', '2026-12-23'))).toBe(true);
    expect(dayOver(day, taipei('06:00', '2026-12-23'))).toBe(true); // the list ends there
  });
  it('does not take a time just before the first departure for the last of the night', () => {
    const day = [dep('22:00', today - 1), dep('06:02'), dep('22:00')];
    expect(lastListedAt(day, taipei('06:00'))).toBe(false);
    expect(lastListedAt(day, taipei('22:00', '2026-12-21'))).toBe(true);
  });
  it('is never true for a route that runs all night, nor before any departure', () => {
    expect(dayOver([dep('00:10'), dep('23:40'), dep('00:10', today + 1)], taipei('23:50'))).toBe(false);
    expect(dayOver([dep('06:00')], taipei('05:00'))).toBe(false);
    expect(dayOver([], taipei('05:00'))).toBe(false);
  });
});

describe('lastHasLeft', () => {
  it('waits fifteen minutes after the published last departure, past midnight too', () => {
    expect(lastHasLeft(hours('06:00', '22:00'), taipei('22:14'))).toBe(false);
    expect(lastHasLeft(hours('06:00', '22:00'), taipei('22:15'))).toBe(true);
    expect(lastHasLeft(hours('06:00', '22:00'), taipei('05:59'))).toBe(true);
    expect(lastHasLeft(hours('06:00', '22:00'), taipei('06:10'))).toBe(false); // the morning's service has begun
    expect(lastHasLeft(hours('06:00', '22:00'), taipei('06:30'))).toBe(false);
    expect(lastHasLeft(hours('06:00', '00:20'), taipei('00:25'))).toBe(false);
    expect(lastHasLeft(hours('06:00', '00:20'), taipei('00:35'))).toBe(true);
  });
  it('goes by the weekend hours at weekends, and by both on a weekday holiday', () => {
    const s = hours('06:00', '22:00', { holidayFirst: '07:00', holidayLast: '20:00' });
    expect(lastHasLeft(s, taipei('21:00', '2026-12-19'))).toBe(true); // Saturday
    expect(lastHasLeft(s, taipei('21:00'))).toBe(false);
    expect(lastHasLeft(s, taipei('21:00', '2026-12-25'))).toBe(false); // a Friday off
    expect(lastHasLeft(s, taipei('22:20', '2026-12-25'))).toBe(true);
  });
  it('says no where an end of the hours is missing', () => {
    expect(lastHasLeft(undefined, taipei('23:59'))).toBe(false);
    expect(lastHasLeft(hours('06:00', null), taipei('23:59'))).toBe(false);
    expect(lastHasLeft(hours(null, null), taipei('23:59'))).toBe(false);
  });
});

describe('lastOnTheWay', () => {
  const last = (...says: StopSays[]) => lastOnTheWay(i => says[i]!, says.length - 1);
  it('is the bus with none behind it back to the first stop', () => {
    expect(last('none', 'none', 30, 120, 400)).toBe(true);
    expect(last('none', 'unknown', 30, 'unknown', 400)).toBe(true);
    expect(last('none', 100, 90, 200)).toBe(true); // rounded times
  });
  it('is not while another is behind it, still to leave, or may be', () => {
    expect(last('none', 200, 'none', 60, 300)).toBe(false);
    expect(last('none', 900, 60, 300)).toBe(false);
    expect(last('coming', 'none', 60, 300)).toBe(false);
    expect(last(10, 60, 300)).toBe(false); // just leaving the first stop, which says nothing of the next one
    expect(last('unknown', 60)).toBe(false);
    expect(last(60)).toBe(false);
    expect(last('none', 'none')).toBe(false);
  });
});

describe('lastBusOf', () => {
  const of = (over: boolean, ...says: StopSays[]) => lastBusOf(over, says.length, i => says[i]!);
  it('says a stop’s last bus is gone when none is on its way there', () => {
    const b = of(true, 'none', 'unknown', 'none', 'unknown', 40, 'unknown');
    expect([0, 1, 2, 3, 4, 5].map(b.isGone)).toEqual([true, true, true, false, false, false]); // the bus due at the fifth may be before the fourth
    expect([0, 1, 2, 3, 4, 5].map(b.isLast)).toEqual([false, false, false, false, true, false]);
  });
  it('says nothing before the last departure, or with no word from the feed at all', () => {
    expect(of(false, 'none', 40).isLast(1)).toBe(false);
    expect(of(false, 'none', 'unknown').isGone(1)).toBe(false);
    expect(of(true, 'unknown', 'unknown').isGone(1)).toBe(false);
  });
});

it('the list of routes that run late is of known form, from about a week of nights', () => {
  expect(late.nights.length).toBeGreaterThanOrEqual(7);
  expect(late.routes.every(k => /^(tpe|ntpc):R\d+:[01]$/.test(k))).toBe(true);
  expect(runsLate(late.routes[0]!)).toBe(true);
  expect(runsLate('tpe:R1:0')).toBe(false);
});

/** One Taipei route direction of four stops, last departure 22:00. */
const cityIndex = (routeId = 'tpe:R1'): StaticIndex => {
  const visits: RouteVisit[] = [0, 1, 2, 3].map(i => ({
    routeId,
    stopId: `tpe:S${i}`,
    direction: 0,
    seq: i,
    locationId: `tpe:L${i}`,
    name: `站${i}`,
  }));
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 25 + i / 100, lon: 121.5, bearing: '' }]),
    ),
    routes: {
      [routeId]: { id: routeId, name: '1', departure: '甲', destination: '乙', operator: '', service: { 0: hours('06:00', '22:00') } },
    },
    visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v]])),
    sequences: { [`${routeId}:0`]: visits },
    stats: { visits: 4, droppedVisits: 0, syntheticLocations: 0 },
  };
};
const arrivalsAt = (hhmm: string, estimates: (number | null)[], routeId = 'tpe:R1') => {
  const eta: Feed<RawEta> = {
    EssentialInfo: { UpdateTime: `2026/12/22 ${hhmm}:00` },
    BusInfo: estimates.flatMap((e, i) =>
      e === null ? [] : [{ RouteID: Number(routeId.slice(5)), StopID: i, EstimateTime: String(e), GoBack: '0' }],
    ) as RawEta[],
  };
  const idx = cityIndex(routeId);
  return parseArrivals(idx, Object.keys(idx.locations), eta, 'tpe', false, taipei(hhmm), undefined, undefined, undefined, runsLate);
};

describe('a city feed’s arrivals', () => {
  const said = (r: ArrivalsResult) => r.arrivals.map(a => (a.status === 'eta' ? (a.last ? 'last' : 'eta') : a.status));
  it('mark the last bus once the published last departure is gone and no other is behind', () => {
    expect(said(arrivalsAt('22:20', [-3, -3, 60, 300]))).toEqual(['last_bus_gone', 'last_bus_gone', 'last', 'last']);
    expect(said(arrivalsAt('22:05', [-3, -3, 60, 300]))).toEqual(['last_bus_gone', 'last_bus_gone', 'eta', 'eta']);
    expect(said(arrivalsAt('22:20', [-3, 60, -3, 60]))).toEqual(['last_bus_gone', 'last', 'last_bus_gone', 'eta']);
  });
  it('never mark a route seen running after its hours', () => {
    const id = late.routes.find(k => /^tpe:.*:0$/.test(k))!.slice(0, -2);
    expect(said(arrivalsAt('22:20', [-3, -3, 60, 300], id))).toEqual(['last_bus_gone', 'last_bus_gone', 'eta', 'eta']);
  });
  it('say the last bus is gone at a stop the feed left out, not that there is no data', () => {
    expect(said(arrivalsAt('22:20', [null, -3, 60, null]))).toEqual(['last_bus_gone', 'last_bus_gone', 'last', 'no_data']);
    expect(said(arrivalsAt('22:20', [-3, null, 60, null]))).toEqual(['last_bus_gone', 'no_data', 'last', 'no_data']);
    expect(said(arrivalsAt('21:00', [null, -3, 60, null]))).toEqual(['no_data', 'last_bus_gone', 'eta', 'no_data']);
    expect(said(arrivalsAt('23:50', [null, null, null, null]))).toEqual(Array(4).fill('no_data'));
  });
});

describe('a coach or another city’s arrivals', () => {
  const tt = (o: Partial<IntercityTimetable> = {}): IntercityTimetable => ({ trips: [], headways: [], noService: [], ...o });
  const trips = [20 * 60, 22 * 60].map(m => ({ days: 0b1111111, at: [m, m + 10, m + 20, m + 30], sub: '' }));
  const rowsAt = (hhmm: string, codes: (number | string | null)[], timetable: IntercityTimetable, service?: RouteService, feed = 'tc') => {
    const now = taipei(hhmm);
    const base = cityIndex('txg:R33');
    if (service) base.routes['txg:R33']!.service = { 0: service };
    else delete base.routes['txg:R33']!.service;
    const idx = {
      ...base,
      intercity: { regions: [], live: { 'txg:R33:0': [{}] }, timetable: { 'txg:R33:0': timetable } },
    } as unknown as StaticIndex;
    const live: IntercityLive = {
      state: 'ok',
      rows: codes.map(c => {
        const [code, info] = typeof c === 'string' ? [-1, c] : [c, '']; // a clock time: the site's own list
        return code === null ? [] : [{ code, info, plate: null, clock: now, feed }];
      }),
    };
    return intercityArrivals(idx, Object.keys(idx.locations), () => live, now);
  };
  const at = (...o: Parameters<typeof rowsAt>) =>
    rowsAt(...o).map(a => (a.status === 'eta' ? `${a.tier === 'scheduled' ? 'listed' : 'live'}${a.last ? ' last' : ''}` : a.status));
  it('mark the live last bus by the published hours where there is no timetable (Taichung’s 33 at 22:20)', () => {
    expect(at('22:20', [-3, 60, 300, 600], tt(), hours('05:45', '22:00'))).toEqual([
      'last_bus_gone',
      'live last',
      'live last',
      'live last',
    ]);
    // The site's mark is not believed while buses run, nor where nothing published says when they stop.
    expect(at('22:20', [-3, 60, 300, 600], tt())).toEqual(['no_data', 'live', 'live', 'live']);
    expect(at('21:20', [-3, 60, 300, 600], tt(), hours('05:45', '22:00'))).toEqual(['no_data', 'live', 'live', 'live']);
  });
  it('take Taichung’s mark for the site’s own word that the last bus has gone, so that the planner leaves the route out too', () => {
    const row = rowsAt('22:20', [-3, -3, -3, 120], tt(), hours('05:45', '22:00'))[2]!;
    expect(row).toMatchObject({ status: 'last_bus_gone', tier: 'mid', sourceUpdatedAt: taipei('22:20') });
    expect(row.inferred).toBeUndefined();
    const pattern = { routeId: 'txg:R33', direction: 0, stopIds: [row.stopId] } as unknown as Pattern;
    const guess = () => ({ waitS: 600, source: 'unknown' as const, guess: true as const });
    expect(liveWait([row], taipei('22:20'), guess)(pattern, 0, taipei('22:20'))).toBeNull();
  });
  it('do not take a feed’s "not departed" for the end of service where it has a word of its own for that', () => {
    expect(at('22:20', [-1, 60, 300, 600], tt(), hours('05:45', '22:00'), 'tb')[1]).toBe('live');
    expect(at('22:20', [-3, 60, 300, 600], tt(), hours('05:45', '22:00'), 'tb')[1]).toBe('live last');
  });
  it('mark the last trip listed, and no other', () => {
    expect(at('21:00', [null, null, null, null], tt({ trips }))).toEqual(Array(4).fill('listed last'));
    expect(at('19:00', [null, null, null, null], tt({ trips }))).toEqual(Array(4).fill('listed'));
    // A later trip timed only at its first stops still comes.
    const cut = [trips[0]!, { ...trips[1]!, at: [22 * 60, null, null, null] }];
    expect(at('19:00', [null, null, null, null], tt({ trips: cut }))).toEqual(Array(4).fill('listed'));
    // No trip is timed further along: a live clock time there cannot be told from the last.
    expect(departuresAt(tt({ trips: [{ ...trips[0]!, at: [20 * 60, null, null, null] }, cut[1]!] }), 2, taipei('19:00'))).toEqual([]);
    const headways = [{ days: 0b1111111, start: 22 * 60 + 30, end: 23 * 60, min: 10, max: 10, sub: '' }];
    expect(at('21:00', [null, null, null, null], tt({ trips, headways }))[0]).toBe('listed');
  });
  it('keep the last trip listed for half an hour past its time, as late or gone', () => {
    const none = [null, null, null, null];
    const words = (time: string, codes: (number | null)[], feed?: string) =>
      rowsAt(time, codes, tt({ trips }), undefined, feed).map(a => etaLabel(a, null, taipei(time), 'en').text);
    expect(words('22:01', none)[0]).toBe('Due soon');
    expect(words('22:02', none)[0]).toBe('Last bus late/gone');
    expect(words('22:30', none)).toEqual(['Last bus late/gone', 'Last bus late/gone', 'Last bus late/gone', 'Due soon']);
    expect(words('22:31', none)[0]).toBe('Last bus gone');
    // The site's own word that it has gone is one; Taichung's "none on its way" is not: its last bus may still have to set out.
    expect(words('22:20', [-3, -3, 60, 120], 'tb').slice(0, 2)).toEqual(['Last bus gone', 'Last bus gone']);
    expect(words('22:20', [null, -3, 60, 120], 'tb')[0]).toBe('Last bus gone');
    expect(words('22:20', [-3, -1, null, null])[0]).toBe('Last bus late/gone');
    // Between two trips the next one is what counts.
    expect(rowsAt('20:05', none, tt({ trips }))[0]).toMatchObject({ scheduledAt: taipei('22:00') });
  });
  it('do not say that a last bus has gone while Taichung’s site has lost it (its 33 at 22:22 on 2026-12-24)', () => {
    // Timed at the first stop only, as most are. The bus passed there at 22:02, and for six minutes the site had no word of it.
    const listed = tt({ trips: [{ ...trips[1]!, at: [22 * 60, null, null, null] }] });
    const said = (time: string, codes: (number | string | null)[], feed?: string) =>
      rowsAt(time, codes, listed, hours('05:45', '22:00'), feed).map(a => etaLabel(a, taipei(time), taipei(time), 'en').text);
    // The stops it had still to come to were marked as well; the one after them had lost its time, and had no bus.
    const late = 'Last bus late/gone';
    expect(said('22:22', [-3, -3, -3, -1])).toEqual([late, late, late, late]);
    // That stop too, once its estimated time is over, or where the next to say anything still lists a time to come.
    expect(said('22:03', [-3, -3, -1, -1])).toEqual([late, late, late, 'No data']);
    expect(said('22:01', [-3, -1, -1, '22:04'])).toEqual([late, late, late, '3 min']);
    expect(said('22:01', [-3, -1, -1, 300])).toEqual([late, 'No data', 'No data', '5 min']);
    expect(said('21:30', [-3, -1, -1, '22:05']).slice(0, 3)).toEqual(Array(3).fill('No data')); // by day
    expect(said('22:22', [-3, -3, -3, 60])).toEqual(['Last bus gone', 'Last bus gone', 'Last bus gone', '1 min']);
    expect(said('22:22', [-3, -3, -1, 180]).slice(0, 2)).toEqual(['Last bus gone', 'Last bus gone']); // at a stop the site never times
    expect(said('22:22', [-3, -1, -1, 180])[0]).toBe(late);
    expect(said('22:22', [-3, -3, -3, -3])).toEqual(Array(4).fill('Last bus gone')); // it has passed the last stop
    expect(said('22:05', [-3, 60, 120, 300])[0]).toBe(late); // that bus may be the one before it
    // The planner may still count on it; and before the morning's first bus the marks may be last night's.
    const row = (time: string, codes: number[]) => rowsAt(time, codes, listed, hours('05:45', '22:00'))[1]!;
    const pattern = { routeId: 'txg:R33', direction: 0, stopIds: [row('22:22', [-3, -3, -3, -1]).stopId] } as unknown as Pattern;
    const guess = () => ({ waitS: 600, source: 'unknown' as const, guess: true as const });
    const wait = (time: string, codes: number[]) => liveWait([row(time, codes)], taipei(time), guess)(pattern, 0, taipei(time));
    expect(wait('22:22', [-3, -3, -3, -1])).not.toBeNull();
    expect(wait('22:22', [-3, -3, -3, -3])).toBeNull();
    expect(row('05:35', [-3, -3, -3, -3]).status).toBe('no_data');
    expect(wait('05:35', [-3, -3, -3, -3])).not.toBeNull();
    // For half an hour after the first stop's time, and a minute and a half more for each stop on the way.
    expect(said('22:32', [-3, -3, -3, -1]).slice(0, 3)).toEqual(['Last bus gone', 'Last bus gone', late]);
    expect(said('22:22', [-3, -3, -3, -3], 'tb')).toEqual(Array(4).fill('Last bus gone'));
  });
  it('do not call a last bus late at a stop Taichung’s site never times, while it is still some way off', () => {
    const said = (time: string, codes: (number | string | null)[], timetable: IntercityTimetable) =>
      rowsAt(time, codes, timetable, hours('05:45', '22:00')).map(a => etaLabel(a, taipei(time), taipei(time), 'en').text);
    // Its own timetable has a time to come there, or the next stop's is still far off.
    expect(said('22:05', [-3, '22:10', -1, '22:30'], tt({ trips }))[2]).toBe('15 min');
    const first = tt({ trips: [{ ...trips[1]!, at: [22 * 60, null, null, null] }] });
    const headways = [{ days: 0b1111111, start: 20 * 60, end: 22 * 60, min: 10, max: 10, sub: '' }];
    for (const t of [first, tt(), tt({ headways })]) {
      expect(said('22:01', [-3, '22:06', -1, '22:09'], t)[2]).toBe('No data');
      expect(said('22:01', [-3, -3, -1, 240], t)[2]).toBe('No data');
      expect(said('22:04', [-3, -3, -1, '22:05'], t)[2]).toBe('Last bus late/gone');
    }
  });
  it('say how long ago the last bus was due, only where its time at that stop is published', () => {
    const overdue = (time: string, codes: (number | null)[], timetable: IntercityTimetable, service?: RouteService) =>
      rowsAt(time, codes, timetable, service).map(a => etaLabel(a, taipei(time), taipei(time), 'en').overdue);
    const none = [null, null, null, null];
    expect(overdue('22:25', none, tt({ trips }))).toEqual([25, 15, 5, undefined].map(m => m && `Due ${m} min ago by the timetable`));
    const first = tt({ trips: [{ ...trips[1]!, at: [22 * 60, null, null, null] }] });
    for (const t of [first, tt()])
      expect(overdue('22:10', [-3, -3, -3, -1], t, hours('05:45', '22:00'))).toEqual([
        'Due 10 min ago by the timetable',
        undefined,
        undefined,
        undefined,
      ]);
    expect(overdue('23:40', [-3, -3, -3, -3], tt(), hours('05:45', '22:00'))[0]).toBeUndefined(); // it has gone
    // The end of a frequency window is no bus's time.
    const headways = [{ days: 0b1111111, start: 20 * 60, end: 22 * 60, min: 10, max: 10, sub: '' }];
    expect(rowsAt('22:10', none, tt({ headways })).map(a => [a.status, a.scheduledAt])[0]).toEqual(['last_bus_gone', undefined]);
  });
  it('say nothing of a last trip that is timed only at its first stops, but not that it has gone', () => {
    const cut = [trips[0]!, { ...trips[1]!, at: [22 * 60, null, null, null] }];
    const said = (time: string) => etaLabel(rowsAt(time, [null, null, null, null], tt({ trips: cut }))[1]!, null, taipei(time), 'en').text;
    expect(['21:30', '22:12', '22:39', '22:41'].map(said)).toEqual([
      'No data',
      'Last bus late/gone',
      'Last bus late/gone',
      'Last bus gone',
    ]);
  });
  it('keep it past midnight as well, when the next one listed is the morning’s', () => {
    const day = taipeiDayNumber(taipei('12:00'));
    const listed = [
      { at: onDay(day, 23 * 60 + 50), day },
      { at: onDay(day + 1, 6 * 60), day: day + 1 },
    ];
    expect(lastMayCome(listed, taipei('00:05', '2026-12-23'))).toBe(true);
    expect(lastMayCome(listed, taipei('00:21', '2026-12-23'))).toBe(false);
    expect(lastMayCome(listed, taipei('23:49'))).toBe(false);
  });
});

describe('the tag', () => {
  const now = taipei('22:20');
  const row = (o: Partial<Arrival> = {}): Arrival => ({
    key: 'k',
    routeId: 'tpe:R1',
    stopId: 's',
    routeName: '1',
    destination: '乙',
    nextStop: null,
    locationId: 'L1',
    direction: 0,
    status: 'eta',
    etaSeconds: 480,
    last: true,
    ...o,
  });
  const result = (a: Arrival): ArrivalsResult => ({
    provider: 'tpe',
    simulated: false,
    arrivals: [a],
    sourceUpdatedAt: now,
    fetchedAt: now,
  });
  it('is on a stop’s card beside the time, and in its name', () => {
    const html = (a: Arrival, lang: 'zh-Hant' | 'en') =>
      renderCardsHtml(presentLocation({ result: result(a), locationId: 'L1', now, lang }), lang);
    expect(html(row(), 'zh-Hant')).toContain('<span class="last-bus" aria-hidden="true">末班</span>');
    expect(html(row(), 'zh-Hant')).toContain('8 分，末班車');
    expect(html(row(), 'en')).toContain('8 min, last bus');
    expect(html(row({ last: undefined }), 'zh-Hant')).not.toContain('末班');
    // Nothing timed: no tag beside a status.
    expect(html(row({ status: 'not_departed', etaSeconds: null }), 'zh-Hant')).not.toContain('last-bus');
  });
  it('is on the home card’s bus', () => {
    expect(homeEtas('L1', result(row()), now, 'en')![0]!.label!.last).toBe(true);
  });
  it('is on a plan’s ride, unless another route goes there as well', () => {
    const leg = { kind: 'bus', routeId: 'tpe:R1', direction: 0, wait: 'live', departAt: now + 480_000, last: true } as never;
    const index = { routes: { 'tpe:R1': { name: '1' }, 'tpe:R2': { name: '2' } } } as never;
    const ride = rideOf(leg, index, 'zh-Hant', 0, true, now);
    expect(ride.last).toBe(true);
    expect(rideSpoken(ride, 'zh-Hant')).toBe('搭 1，8 分後到站（即時），末班車');
    expect(rideOf({ ...(leg as object), alsoRoutes: ['tpe:R2'] } as never, index, 'zh-Hant', 0, true, now).last).toBeUndefined();
  });
});

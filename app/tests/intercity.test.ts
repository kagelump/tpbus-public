// The Taipei–Keelung intercity layer: the bundle overlay, the timetable at a stop, Keelung eBus rows and their change clock, the merge of
// live and timetable into rows with a tier, and the labels those rows get.
import { describe, expect, it } from 'vitest';
import {
  intercityBundle,
  isCityRow,
  isScheduledId,
  regionBundle,
  sourceOfId,
  withIntercity,
  withScheduled,
  type IntercityBundle,
  type IntercityLivePath,
  type IntercityTimetable,
} from '../src/core/intercity';
import { aaaBundle, bbbBundle, cityIndex as twoCities, klBundle } from './fixtures/sched-regions';
import { clockTimeNear, scheduledAt, taipeiClock, taipeiDay } from '../src/core/intercity-schedule';
import { parseKlDirection } from '../src/core/kl-eta';
import { KlSnapshots } from '../src/core/kl-snapshots';
import { intercityArrivals, KL_ETA_LEAD_S, type IntercityLive } from '../src/core/intercity-arrivals';
import { etaLabel, tierSuffix } from '../src/core/status';
import { nextDelay, PENDING_RETRY_MS } from '../src/data/poller';
import type { StaticIndex } from '../src/core/types';

/** Taipei wall-clock on 2026-12-10 (a Thursday), as ms epoch. */
const tpe = (h: number, m = 0, dayOffset = 0) => Date.UTC(2026, 11, 10 + dayOffset, h - 8, m);
const MON_FRI = 0b0111110;

const cityIndex = (): StaticIndex => ({
  version: 1,
  sources: ['tpe'],
  builtAt: 1,
  sourceUpdatedAt: 'x',
  locations: { 'tpe:L1': { id: 'tpe:L1', name: '市府', address: '', lat: 25.04, lon: 121.56, bearing: '' } },
  routes: { 'tpe:R1': { id: 'tpe:R1', name: '20', departure: '甲', destination: '乙', operator: '' } },
  visitsByLocation: {
    'tpe:L1': [{ routeId: 'tpe:R1', stopId: 'tpe:S1', direction: 0, seq: 3, locationId: 'tpe:L1', name: '市府' }],
  },
  stats: { visits: 1, droppedVisits: 0, syntheticLocations: 0 },
  sequences: {},
});

const timetable = (o: Partial<IntercityTimetable> = {}): IntercityTimetable => ({
  trips: [
    { days: MON_FRI, at: [510, 540], sub: '181301' }, // 08:30 at the first stop, 09:00 at the second
    { days: MON_FRI, at: [600, 630], sub: '181301' },
  ],
  headways: [],
  noService: [],
  ...o,
});

const bundle = (tt = timetable()): IntercityBundle => ({
  format: 'intercity/1',
  builtAt: '2026-12-10T00:00:00Z',
  timetableUpdatedAt: null,
  locations: {
    'tpe:L1': { id: 'tpe:L1', name: '市府', address: '', lat: 25.04, lon: 121.56, bearing: '' },
    'kl:L2': { id: 'kl:L2', name: '基隆', address: '', lat: 25.13, lon: 121.74, bearing: '' },
  },
  routes: { 'kl:R1813': { id: 'kl:R1813', name: '1813', departure: '基隆', destination: '台北', operator: '國光客運' } },
  sequences: {
    'kl:R1813:0': [
      { routeId: 'kl:R1813', stopId: 'kl:S1', direction: 0, seq: 0, locationId: 'tpe:L1', name: '市府' },
      { routeId: 'kl:R1813', stopId: 'kl:S2', direction: 0, seq: 1, locationId: 'kl:L2', name: '基隆' },
    ],
  },
  live: { 'kl:R1813:0': [{ path: 100, subRoute: '181301', seq: [0, 1] }] },
  timetable: { 'kl:R1813:0': tt },
});

describe('the intercity bundle', () => {
  it('reads only its own format', () => {
    expect(intercityBundle(bundle())).not.toBeNull();
    expect(intercityBundle({ ...bundle(), format: 'intercity/0' })).toBeNull();
    expect(intercityBundle({ format: 'intercity/1' })).toBeNull();
    expect(intercityBundle(null)).toBeNull();
  });

  it('lays its routes over the index: a shared kerb gets the intercity visit, a new stop its location, once', () => {
    const base = cityIndex();
    const idx = withIntercity(base, bundle());
    expect(idx.sources).toEqual(['tpe', 'kl']);
    expect(idx.visitsByLocation['tpe:L1']!.map(v => v.routeId)).toEqual(['tpe:R1', 'kl:R1813']);
    expect(idx.locations['kl:L2']?.name).toBe('基隆');
    expect(idx.sequences['kl:R1813:0']).toHaveLength(2);
    expect(idx.intercity?.live['kl:R1813:0']![0]!.path).toBe(100);
    expect(base.visitsByLocation['tpe:L1']).toHaveLength(1); // the input is not changed
    expect(withIntercity(idx, bundle())).toBe(idx); // already laid over
    expect(withIntercity(base, null)).toBe(base);
    expect(isCityRow({ routeId: 'kl:R1813' })).toBe(false);
    expect(isCityRow({ routeId: 'tpe:R1' })).toBe(true);
  });

  it("keeps a set-down-only stop in the route but out of that stop's departures", () => {
    const b = bundle();
    b.sequences['kl:R1813:0']![1] = { ...b.sequences['kl:R1813:0']![1]!, alightOnly: true };
    const idx = withIntercity(cityIndex(), b);
    expect(idx.sequences['kl:R1813:0']).toHaveLength(2);
    expect(idx.locations['kl:L2']?.name).toBe('基隆');
    expect(idx.visitsByLocation['kl:L2']).toBeUndefined();
    expect(idx.visitsByLocation['tpe:L1']!.map(v => v.routeId)).toEqual(['tpe:R1', 'kl:R1813']);
  });

  it('marks a stop where buses only set riders down as drop-off only, without changing the bundle', () => {
    const b = bundle();
    b.sequences['kl:R1813:0']![1] = { ...b.sequences['kl:R1813:0']![1]!, alightOnly: true };
    const idx = withIntercity(cityIndex(), b);
    expect(idx.locations['kl:L2']?.dropOffOnly).toBe(true);
    expect(idx.locations['tpe:L1']?.dropOffOnly).toBeUndefined(); // city buses board there
    expect(b.locations['kl:L2']?.dropOffOnly).toBeUndefined();
  });

  it('leaves a city stop unmarked even when only set-down visits reach it here', () => {
    const b = bundle();
    b.sequences['kl:R1813:0']![0] = { ...b.sequences['kl:R1813:0']![0]!, alightOnly: true };
    const city = cityIndex();
    city.visitsByLocation = {}; // its city visits not in this index
    expect(withIntercity(city, b).locations['tpe:L1']?.dropOffOnly).toBeUndefined();
  });

  it('clears the mark when a later bundle boards riders at that stop', () => {
    const a = bundle();
    a.sequences['kl:R1813:0']![1] = { ...a.sequences['kl:R1813:0']![1]!, alightOnly: true };
    const later: IntercityBundle = {
      ...bundle(),
      region: 'kee',
      routes: { 'kl:R1815': { id: 'kl:R1815', name: '1815', departure: '基隆', destination: '台北', operator: '國光客運' } },
      sequences: {
        'kl:R1815:1': [
          { routeId: 'kl:R1815', stopId: 'kl:S9', direction: 1, seq: 0, locationId: 'kl:L2', name: '基隆' },
          { routeId: 'kl:R1815', stopId: 'kl:S8', direction: 1, seq: 1, locationId: 'tpe:L1', name: '市府' },
        ],
      },
    };
    const once = withIntercity(cityIndex(), a);
    expect(once.locations['kl:L2']?.dropOffOnly).toBe(true);
    const both = withScheduled(once, [later]);
    expect(both.locations['kl:L2']?.dropOffOnly).toBeUndefined();
    expect(both.locations['kl:L2']?.name).toBe('基隆');
  });

  it('lists no departure at the stop where a coach ends its trip, and marks a stop that is only ever a terminus drop-off only', () => {
    const idx = withIntercity(cityIndex(), bundle()); // 1813 ends its trip at 基隆
    expect(idx.sequences['kl:R1813:0']).toHaveLength(2);
    expect(idx.visitsByLocation['kl:L2']).toBeUndefined();
    expect(idx.locations['kl:L2']?.dropOffOnly).toBe(true);
    const live = (): IntercityLive => ({ state: 'ok', rows: [[], [{ code: 360, info: '6分', plate: null, clock: tpe(8, 0) }]] });
    expect(intercityArrivals(idx, ['kl:L2'], live, tpe(8, 0))).toEqual([]);
    expect(intercityArrivals(idx, ['tpe:L1'], live, tpe(8, 0)).map(a => a.routeId)).toEqual(['kl:R1813']);
  });

  it('still lists a loop at the stop where it starts and ends, by kerb or by place', () => {
    for (const [lastId, lastName] of [
      ['tpe:L1', '市府'], // the same kerb
      ['kl:L3', '市府'], // the other kerb of the same place
    ]) {
      const b = bundle();
      b.locations['kl:L3'] = { id: 'kl:L3', name: '市府', address: '', lat: 25.041, lon: 121.561, bearing: '' };
      b.sequences['kl:R1813:0']!.push({
        routeId: 'kl:R1813',
        stopId: 'kl:S3',
        direction: 0,
        seq: 2,
        locationId: lastId!,
        name: lastName!,
      });
      const idx = withIntercity(cityIndex(), b);
      expect(idx.visitsByLocation['tpe:L1']!.map(v => v.stopId)).toEqual(
        lastId === 'tpe:L1' ? ['tpe:S1', 'kl:S1', 'kl:S3'] : ['tpe:S1', 'kl:S1'],
      );
      expect(idx.visitsByLocation['kl:L2']!.map(v => v.stopId)).toEqual(['kl:S2']); // mid-loop: boardable
      if (lastId === 'kl:L3') expect(idx.visitsByLocation['kl:L3']!.map(v => v.stopId)).toEqual(['kl:S3']);
    }
  });
});

describe('the timetable at a stop', () => {
  it('runs on a public holiday what its source says, and its weekday where it says nothing', () => {
    const [weekdays, weekend, sat] = [0b0111110, 0b1000001, 0b1000000];
    const trip = (at: number, days: number, hol?: 0 | 1) => ({ days, at: [at], sub: '', ...(hol === undefined ? {} : { hol }) });
    const at = (d: string, h: number) => Date.parse(`2026-12-${d}T${String(h).padStart(2, '0')}:00:00+08:00`);
    const hours = (d: string, trips: ReturnType<typeof trip>[]) => {
      const out: number[] = [];
      for (let t = at(d, 6); ;) {
        const s = scheduledAt({ trips, headways: [], noService: [] }, 0, t, 0);
        if (s.kind !== 'trip') return out;
        out.push((s.at - at(d, 0)) / 3600_000);
        t = s.at + 60_000;
      }
    };
    const said = [trip(480, weekdays, 0), trip(540, weekend, 1), trip(600, 0b1111111), trip(660, sat)];
    expect(hours('18', said)).toEqual([8, 10]); // Friday
    expect(hours('25', said)).toEqual([9, 10]); // Friday, Constitution Day
    expect(hours('26', said)).toEqual([9, 10, 11]); // Saturday
    expect(hours('25', [trip(480, weekdays), trip(540, weekend)])).toEqual([8]);
    const window = (days: number, hol: 0 | 1) => ({ days, hol, start: 420, end: 600, min: 10, max: 20, sub: '' });
    const tt = { trips: [], headways: [window(weekdays, 0), window(weekend, 1)].map((w, i) => ({ ...w, max: 20 + i })), noService: [] };
    expect(scheduledAt(tt, 0, at('18', 8))).toMatchObject({ kind: 'headway', max: 20 });
    expect(scheduledAt(tt, 0, at('25', 8))).toMatchObject({ kind: 'headway', max: 21 });
  });

  it('reads Taipei time whatever the device zone', () => {
    expect(taipeiDay(tpe(0, 30))).toMatchObject({ weekday: 4, date: '2026-12-10' });
    expect(taipeiClock(tpe(14, 5))).toBe('14:05');
    expect(clockTimeNear('14:50', tpe(14, 0))).toBe(tpe(14, 50));
    expect(clockTimeNear('23:50', tpe(0, 10))).toBe(tpe(23, 50, -1)); // early in the morning it was last night's
    expect(clockTimeNear('00:10', tpe(23, 50))).toBe(tpe(0, 10, 1)); // late at night it is tomorrow's
    expect(clockTimeNear('7分鐘', tpe(14, 0))).toBeNull();
  });

  it('gives the next trip at that stop, keeps a just-due one for a minute, then says the day is done', () => {
    const tt = timetable();
    expect(scheduledAt(tt, 0, tpe(8, 0))).toMatchObject({ kind: 'trip', at: tpe(8, 30) });
    expect(scheduledAt(tt, 1, tpe(8, 0))).toMatchObject({ kind: 'trip', at: tpe(9, 0) });
    expect(scheduledAt(tt, 0, tpe(8, 30) + 30_000)).toMatchObject({ kind: 'trip', at: tpe(8, 30) });
    expect(scheduledAt(tt, 0, tpe(8, 32))).toMatchObject({ kind: 'trip', at: tpe(10, 0) });
    expect(scheduledAt(tt, 0, tpe(8, 0))).toHaveProperty('trip', tt.trips[0]); // the trip itself, for its times further on
    expect(scheduledAt(tt, 0, tpe(11, 0))).toEqual({ kind: 'done' });
    expect(scheduledAt(tt, 0, tpe(9, 0, 2))).toEqual({ kind: 'none' }); // Saturday
    expect(scheduledAt({ ...tt, noService: ['2026-12-10'] }, 0, tpe(8, 0))).toEqual({ kind: 'none' });
    expect(scheduledAt(undefined, 0, tpe(8, 0))).toEqual({ kind: 'unknown' });
  });

  it('counts a trip past midnight on the day it left, and shifts a headway window to the stop', () => {
    const late = timetable({ trips: [{ days: MON_FRI, at: [1450, 1470], sub: 'x' }] }); // 00:10 and 00:30 after Thursday
    expect(scheduledAt(late, 1, tpe(0, 5, 1))).toMatchObject({ kind: 'trip', at: tpe(0, 30, 1) });
    const hw = timetable({ headways: [{ days: MON_FRI, start: 360, end: 480, min: 10, max: 20, sub: 'x' }] });
    // the trips put the second stop 30 min after the first, so the 06:00–08:00 window there runs 06:30–08:30
    expect(scheduledAt(hw, 1, tpe(8, 15))).toMatchObject({ kind: 'headway', min: 10, max: 20, until: tpe(8, 30) });
    expect(scheduledAt(hw, 0, tpe(8, 15))).toMatchObject({ kind: 'trip', at: tpe(8, 30) });
  });
});

const klBody = (time: number, rows: [number, string][]) =>
  JSON.stringify({ time, data: rows.map(([infoId, stopInfo], seq) => ({ seq, id: `S${seq}`, infoId, stopInfo, carNo: '' })) });

describe('Keelung eBus rows', () => {
  it('parses a direction, from text or parsed, and refuses an unusable answer', () => {
    const d = parseKlDirection(
      klBody(5000, [
        [420, '7分鐘'],
        [-1, '14:50'],
      ]),
      7,
    );
    expect(d).toMatchObject({
      path: 7,
      serverTime: 5000,
      rows: [
        { seq: 0, code: 420, info: '7分鐘' },
        { seq: 1, code: -1 },
      ],
    });
    expect(parseKlDirection(JSON.parse(klBody(1, [[60, '1分鐘']])), 7)?.rows).toHaveLength(1);
    expect(parseKlDirection('<html>', 7)).toBeNull();
    expect(parseKlDirection({ result: false, data: [] }, 7)).toBeNull();
  });

  it('judges a direction on the time its rows last changed: frozen rows age, not-departed rows follow the site clock', () => {
    const s = new KlSnapshots();
    const at = (time: number, rows: [number, string][]) => s.ingest(parseKlDirection(klBody(time, rows), 1)!, time);
    expect(at(1000, [[420, '7分鐘']]).clock).toBe(1000);
    expect(at(61_000, [[420, '7分鐘']]).clock).toBe(1000); // the same countdown a minute later: frozen
    expect(at(91_000, [[360, '6分鐘']]).clock).toBe(91_000);
    expect(at(30_000, [[999, 'old']]).clock).toBe(91_000); // an older answer is not newer data
    const n = new KlSnapshots();
    n.ingest(parseKlDirection(klBody(1000, [[-1, '尚未發車']]), 2)!, 1000);
    expect(n.ingest(parseKlDirection(klBody(500_000, [[-1, '尚未發車']]), 2)!, 500_000).clock).toBe(500_000);
  });
});

describe('intercity arrivals: live where it is usable, else the timetable, labelled', () => {
  const idx = withIntercity(cityIndex(), bundle());
  const now = tpe(8, 0);
  const ok = (code: number, info: string, clock = now - 30_000): IntercityLive => ({
    state: 'ok',
    rows: [[{ code, info, plate: null, clock }]],
  });
  const at = (live: IntercityLive, mode?: 'auto' | 'live' | 'schedule') =>
    intercityArrivals(idx, ['tpe:L1'], () => live, now, { mode })[0]!;

  it('a fresh countdown is a mid-tier live time; the city rows are not its to give', () => {
    const rows = intercityArrivals(idx, ['tpe:L1'], () => ok(300, '5分鐘'), now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      routeId: 'kl:R1813',
      stopId: 'kl:S1',
      status: 'eta',
      etaSeconds: 300 - KL_ETA_LEAD_S,
      tier: 'mid',
      key: 'kl|kl:R1813|kl:S1',
    });
    expect(rows[0]!.destination).toBe('台北');
  });

  it('a Keelung eBus countdown on a kl: route is shown 90 s sooner (it runs long), never below 0; another feed is left as it is', () => {
    expect(KL_ETA_LEAD_S).toBe(90);
    expect(at(ok(600, '10分鐘'))).toMatchObject({ etaSeconds: 510, tier: 'mid' });
    expect(at(ok(60, '1分鐘'))).toMatchObject({ etaSeconds: 0, tier: 'mid' });
    const other: IntercityLive = { state: 'ok', rows: [[{ code: 600, info: '10分', plate: null, clock: now - 30_000, feed: 'tb' }]] };
    expect(at(other)).toMatchObject({ etaSeconds: 600 });
    // the soonest bus is still picked on the feed's own numbers
    const two: IntercityLive = {
      state: 'ok',
      rows: [
        [
          { code: 900, info: '15分鐘', plate: null, clock: now - 30_000 },
          { code: 400, info: '7分鐘', plate: null, clock: now - 30_000 },
        ],
      ],
    };
    expect(at(two)).toMatchObject({ etaSeconds: 310 });
  });

  it('on a public holiday, a time Keelung eBus lists gives way to a timetable that says what runs then', () => {
    const holiday = Date.parse('2026-12-25T08:00:00+08:00');
    const key = 'kl:R1813:0';
    const marked = (hol?: 0 | 1) => {
      const tt = idx.intercity!.timetable[key]!;
      const trips = [
        { at: [505, 535], days: 0b0111110, sub: '1', ...(hol === undefined ? {} : { hol: 0 as const }) },
        { at: [520, 550], days: 0b1000001, sub: '1', ...(hol === undefined ? {} : { hol }) },
      ];
      return { ...idx, intercity: { ...idx.intercity!, timetable: { [key]: { ...tt, trips, headways: [], noService: [] } } } };
    };
    const first = (index: typeof idx, code: number, info: string, feed?: string, now = holiday) =>
      intercityArrivals(
        index,
        ['tpe:L1'],
        () => ({ state: 'ok', rows: [[{ code, info, plate: null, clock: now - 30_000, ...(feed ? { feed } : {}) }]] }),
        now,
      )[0]!;
    const clock = (time: string) => Date.parse(`2026-12-25T${time}:00+08:00`);
    expect(first(marked(1), -1, '08:25')).toMatchObject({ tier: 'scheduled', scheduledAt: clock('08:40') });
    expect(first(marked(1), -1, '08:25', 'tb')).toMatchObject({ scheduledAt: clock('08:25') });
    expect(first(marked(1), 300, '5分鐘')).toMatchObject({ tier: 'mid', etaSeconds: 300 - KL_ETA_LEAD_S });
    // by the day of the departure: the evening before lists the holiday's, and the night after still belongs to it
    const eve = Date.parse('2026-12-24T23:50:00+08:00'),
      after = Date.parse('2026-12-26T00:05:00+08:00');
    expect(first(marked(1), -1, '08:25', undefined, eve)).toMatchObject({ status: 'last_bus_gone' }); // tonight's
    expect(first(marked(1), -1, '23:55', undefined, eve)).toMatchObject({ scheduledAt: Date.parse('2026-12-24T23:55:00+08:00') });
    expect(first(marked(1), -1, '00:20', undefined, after).scheduledAt).not.toBe(Date.parse('2026-12-26T00:20:00+08:00'));
    expect(first(marked(), -1, '08:25')).toMatchObject({ scheduledAt: clock('08:25') });
  });

  it('"not departed" with a time is that scheduled time; without one, the timetable', () => {
    expect(at(ok(-1, '08:45'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 45), fallback: 'none' });
    expect(at(ok(-1, '尚未發車'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30), fallback: 'none' });
    expect(at(ok(-3, '末班已過'))).toMatchObject({ status: 'last_bus_gone', tier: 'mid' });
  });

  it("a site time that has gone is not a departure: the timetable's next trip, never a row stuck on 更新中", () => {
    // seen on the phone: 1813's first stop kept "07:05" over an hour on, while that bus counted down at the next stop
    expect(at(ok(-1, '07:58'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(7, 58) }); // 2 min late: still shown
    expect(at(ok(-1, '07:51'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(7, 51) }); // 9 min late: may still be at the kerb
    expect(at(ok(-1, '07:49'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30), fallback: 'none' }); // past the grace
    expect(at(ok(-1, '07:05'))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30), fallback: 'none' });
    expect(at(ok(-1, '07:05'), 'live')).toMatchObject({ status: 'not_departed', tier: 'mid' });
    // a future time on one path wins over a gone one on another
    const two: IntercityLive = {
      state: 'ok',
      rows: [
        [
          { code: -1, info: '07:05', plate: null, clock: now - 30_000 },
          { code: -1, info: '08:15', plate: null, clock: now - 30_000 },
        ],
      ],
    };
    expect(at(two)).toMatchObject({ scheduledAt: tpe(8, 15) });
  });

  it('a stale, failed or unreachable feed falls back to the timetable and says why', () => {
    expect(at(ok(300, '5分鐘', now - 10 * 60_000))).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30), fallback: 'stale' });
    expect(at({ state: 'failed' })).toMatchObject({ tier: 'scheduled', fallback: 'failed' });
    expect(at({ state: 'unavailable' })).toMatchObject({ tier: 'scheduled', fallback: 'unavailable' });
    expect(at({ state: 'none' })).toMatchObject({ tier: 'scheduled', fallback: 'none' });
    expect(at({ state: 'loading' })).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30), fallback: 'loading' });
  });

  it("a stale path never hides a fresh path's live time at the same stop", () => {
    const live: IntercityLive = {
      state: 'ok',
      rows: [
        [
          { code: 60, info: '1分鐘', plate: null, clock: now - 10 * 60_000 },
          { code: 400, info: '7分鐘', plate: null, clock: now - 20_000 },
        ],
      ],
    };
    expect(at(live)).toMatchObject({ tier: 'mid', etaSeconds: 400 - KL_ETA_LEAD_S });
  });

  it('tells a direction that nothing covers from one whose live feed has no row and no timetable', () => {
    const key = Object.keys(idx.intercity!.timetable)[0]!;
    const none = { [key]: { trips: [], headways: [], noService: [] } }; // as the region files say it
    const only = (live: Record<string, IntercityLivePath[]>, timetable = {}) => ({
      ...idx,
      intercity: { ...idx.intercity!, live, timetable },
    });
    const status = (i: StaticIndex, state: IntercityLive) => intercityArrivals(i, ['tpe:L1'], () => state, now)[0];
    expect(status(only({}), { state: 'none' })).toMatchObject({ status: 'no_data', fallback: 'nothing' });
    expect(status(only({ [key]: [] }, none), { state: 'none' })).toMatchObject({ status: 'no_data', fallback: 'nothing' });
    const fed = only({ [key]: idx.intercity!.live[key]! });
    expect(status(fed, { state: 'ok', rows: [] })).toMatchObject({ status: 'no_data', fallback: 'none' });
    expect(status(fed, { state: 'failed' })).toMatchObject({ status: 'no_data', fallback: 'failed' });
  });

  it("a dev build's switch forces one source", () => {
    let asked = 0;
    const rows = intercityArrivals(idx, ['tpe:L1'], () => (asked++, ok(300, '5分鐘')), now, { mode: 'schedule' });
    expect(asked).toBe(0);
    expect(rows[0]).toMatchObject({ tier: 'scheduled', scheduledAt: tpe(8, 30) });
    expect(at(ok(300, '5分鐘', now - 10 * 60_000), 'live')).toMatchObject({ tier: 'mid', etaSeconds: 300 - KL_ETA_LEAD_S });
    expect(at({ state: 'failed' }, 'live')).toMatchObject({ tier: 'mid', status: 'no_data' });
  });
});

describe('labels by tier', () => {
  const now = tpe(8, 0);
  const label = (o: object) => etaLabel({ status: 'eta', etaSeconds: null, ...o }, null, now, 'zh-Hant');

  it('a timetable time counts down in minutes under 2 h, then in whole hours, never as a clock time; a headway window its range', () => {
    expect(label({ tier: 'scheduled', scheduledAt: tpe(8, 20) })).toMatchObject({ kind: 'minutes', text: '20 分', tier: 'scheduled' });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(8, 45) })).toMatchObject({ text: '45 分', parts: { value: '45', unit: '分' } });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(9, 59) })).toMatchObject({ text: '119 分' });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(11, 20) })).toMatchObject({
      kind: 'minutes',
      text: '約 3 小時',
      parts: { prefix: '約', value: '3', unit: '小時' },
    });
    // Due: no GPS, so "soon", not 進站中; it sorts with the due rows. Two minutes late it waits for the next poll.
    const due = label({ tier: 'scheduled', scheduledAt: tpe(8, 0) + 30_000 });
    expect(due).toMatchObject({ kind: 'minutes', text: '即將到站', parts: { value: '即將', unit: '' }, sortKey: 30 });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(8, 0) - 60_000 })).toMatchObject({ text: '即將到站', sortKey: 0 });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(8, 0) - 180_000 })).toMatchObject({ kind: 'status', text: '更新中' });
    expect(etaLabel({ status: 'eta', etaSeconds: null, tier: 'scheduled', scheduledAt: tpe(10, 30) }, null, now, 'en')).toMatchObject({
      text: 'About 3 h',
      parts: { prefix: 'about', value: '3', unit: 'h' },
    });
    expect(label({ tier: 'scheduled', headway: { min: 5, max: 20 } })).toMatchObject({ text: '每 5–20 分', parts: { prefix: '每' } });
  });

  it('a live time keeps its tier, and the city feeds are the default that names leave unsaid', () => {
    const mid = etaLabel({ status: 'eta', etaSeconds: 300, sourceUpdatedAt: now, tier: 'mid' }, null, now, 'zh-Hant');
    expect(mid).toMatchObject({ kind: 'minutes', text: '5 分', tier: 'mid' });
    expect(etaLabel({ status: 'eta', etaSeconds: 300, sourceUpdatedAt: now }, null, now, 'zh-Hant').tier).toBe('high');
    expect(tierSuffix('high', 'en')).toBe('');
    expect(tierSuffix('mid', 'en')).toBe(', live, may lag');
    expect(tierSuffix('scheduled', 'zh-Hant')).toBe('，時刻表');
  });

  it('while the first live download is on its way, the timetable stands in with a spinner, or "loading" with none', () => {
    const e = label({ tier: 'scheduled', scheduledAt: tpe(8, 20), fallback: 'loading' });
    expect(e).toMatchObject({ kind: 'minutes', text: '20 分', pending: true });
    expect(tierSuffix(e.tier, 'en', e.pending)).toBe(', timetable, loading live times');
    expect(label({ status: 'not_in_service', tier: 'scheduled', fallback: 'loading' })).toMatchObject({
      kind: 'status',
      text: '載入中',
      pending: true,
    });
    expect(label({ tier: 'scheduled', scheduledAt: tpe(8, 20) }).pending).toBeUndefined();
  });

  it('a result still waiting on an intercity download is asked again in a couple of seconds', () => {
    const r = { provider: 'tpe' as const, simulated: false, arrivals: [], sourceUpdatedAt: now - 10_000, fetchedAt: now };
    expect(nextDelay({ ...r, intercityPending: true }, null, now, 0)).toBe(PENDING_RETRY_MS);
    expect(nextDelay(r, null, now, 0)).toBeGreaterThan(PENDING_RETRY_MS * 5);
  });
});

describe('the scheduled layer: ids and region bundles', () => {
  const cityIndex = twoCities;
  it('a scheduled id is any source that is not a city feed', () => {
    expect(isScheduledId('aaa:R1')).toBe(true);
    expect(isScheduledId('thb:L5')).toBe(true);
    expect(isScheduledId('kl:R1813')).toBe(true);
    expect(isScheduledId('tpe:R1')).toBe(false);
    expect(isScheduledId('ntpc:L1')).toBe(false);
    expect(isScheduledId('12345')).toBe(false); // no namespace: an old Taipei-only id
    expect(isCityRow({ routeId: 'aaa:R1' })).toBe(false);
    expect(isCityRow({ routeId: 'ntpc:R1' })).toBe(true);
    expect(sourceOfId('kee:L5')).toBe('kee');
  });

  it('a region file must name the region the manifest lists it as', () => {
    expect(regionBundle(aaaBundle(), 'aaa')).not.toBeNull();
    expect(regionBundle(aaaBundle(), 'bbb')).toBeNull();
    expect(regionBundle(klBundle(), 'aaa')).toBeNull(); // no `region`
    expect(regionBundle({ ...aaaBundle(), format: 'intercity/0' }, 'aaa')).toBeNull();
    expect(intercityBundle({ ...aaaBundle(), region: 5 })).toBeNull();
  });

  it('lays N bundles: routes, sequences, visits, location copies, merged timetables and sources', () => {
    const base = cityIndex();
    const before = structuredClone(base);
    const idx = withScheduled(base, [klBundle(), aaaBundle(), bbbBundle()]);
    expect(base).toEqual(before); // pure
    expect(idx.intercity?.regions).toEqual(['kl', 'aaa', 'bbb']);
    expect(idx.intercity?.builds.bbb?.builtAt).toBe('2026-12-11T00:00:00Z');
    expect(Object.keys(idx.routes).sort()).toEqual(['aaa:R1', 'bbb:R1', 'kl:R1813', 'thb:R9', 'tpe:R1']);
    expect(idx.sources).toEqual(['tpe', 'ntpc', 'kl', 'aaa', 'thb', 'bbb']);
    expect(Object.keys(idx.intercity!.live)).toEqual(['kl:R1813:0']);
    expect(Object.keys(idx.intercity!.timetable).sort()).toEqual(['aaa:R1:0', 'thb:R9:0']);
    // The shared kerb aaa:L1: aaa's own route, bbb's route through the copied record, and the coach both carry, listed once.
    expect(idx.visitsByLocation['aaa:L1']!.map(v => v.routeId)).toEqual(['aaa:R1', 'thb:R9', 'bbb:R1']);
    expect(idx.visitsByLocation['bbb:L1']!.map(v => v.routeId)).toEqual(['thb:R9', 'bbb:R1']);
    expect(idx.visitsByLocation['tpe:L1']!.map(v => v.routeId)).toEqual(['tpe:R1', 'kl:R1813']);
    expect(idx.locations['aaa:L1']).toEqual(aaaBundle().locations['aaa:L1']);
  });

  it('is idempotent per region and lays a new region over an overlaid index', () => {
    const one = withScheduled(cityIndex(), [klBundle(), aaaBundle()]);
    expect(withScheduled(one, [aaaBundle(), klBundle()])).toBe(one);
    const two = withScheduled(one, [aaaBundle(), bbbBundle()]);
    expect(two.intercity?.regions).toEqual(['kl', 'aaa', 'bbb']);
    expect(two.visitsByLocation['aaa:L1']!.filter(v => v.routeId === 'thb:R9')).toHaveLength(1);
    expect(withScheduled(cityIndex(), [aaaBundle(), aaaBundle()]).visitsByLocation['aaa:L1']).toHaveLength(2);
  });

  it('laid again from the bare index without a region, that region is gone and the shared coach stays once', () => {
    const all = withScheduled(cityIndex(), [klBundle(), aaaBundle(), bbbBundle()]);
    const dropped = withScheduled(cityIndex(), [klBundle(), bbbBundle()]);
    expect(all.routes['aaa:R1']).toBeDefined();
    expect(dropped.routes['aaa:R1']).toBeUndefined();
    expect(dropped.sequences['aaa:R1:0']).toBeUndefined();
    expect(dropped.visitsByLocation['aaa:L2']).toBeUndefined();
    expect(dropped.intercity!.timetable['aaa:R1:0']).toBeUndefined();
    expect(dropped.visitsByLocation['aaa:L1']!.map(v => v.routeId)).toEqual(['bbb:R1', 'thb:R9']);
    expect(dropped.intercity?.regions).toEqual(['kl', 'bbb']);
  });
});

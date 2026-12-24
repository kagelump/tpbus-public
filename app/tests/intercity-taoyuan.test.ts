// Taoyuan's bus site (tao.ibus.lhy.com.tw, feed `ty`): one `routeLive` answer per route direction, its `time` pairs read as countdowns,
// clock times and statuses, its rows mapped onto a pattern by stop id (a loop passes its first stop twice), stale GPS fixes left off,
// a failing site falling back to the timetable with Taoyuan named in the notice, and the city feeds untouched.
import { beforeAll, describe, expect, it } from 'vitest';
import { liveKey, withScheduled, type IntercityBundle, type IntercityLivePath } from '../src/core/intercity';
import { parseTyDirection, tyCode, tyServerTime, TY_SOON_S } from '../src/core/ty-eta';
import { tyRouteId } from '../src/core/live-feed-ids';
import { loadLiveFeedParser, byStop, IntercityService, type KlTransport } from '../src/services/intercity';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';
import { presentLocation } from '../src/core/present';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const T0 = Date.UTC(2026, 11, 13, 9, 24, 30); // 17:24:30 Taipei
const SERVER = '2026-12-13T17:24:30';

// Route 188, a loop from 中路微型轉運站 (2075) back to it: TDX RouteID 188, so the site's id is LHY1881.
const path: IntercityLivePath = { feed: 'ty', path: 1881, goback: 0, subRoute: '188', subs: ['188'], seq: [] };
const stops = ['2075', '9782', '4481', '2075'];
const visits = stops.map((sid, i) => ({
  routeId: 'tao:R188',
  stopId: `tao:S${sid}.0`,
  direction: 0 as const,
  seq: i,
  locationId: `tao:L${i}`,
  name: `站${i}`,
}));

type Row = [stopId: string, zh: string];
const body = (rows: Row[], o: { time?: string; vehicles?: unknown[]; key?: 'go' | 'back' } = {}) => ({
  [o.key ?? 'go']: rows.map(([stop_id, zh], i) => ({
    idx: i + 1,
    stop_id,
    time: [zh, 'x'],
    occurrence: 1,
    goBack: '1',
    routeId: 'LHY1881',
    bus_here: zh === '進站中' ? [{ car_no: 'KKA-3756', car_accessibility: 1 }] : [],
    next_sched: { time: '18:40', status: 'in_service_no_eta' },
  })),
  taiwanbus_id: '188',
  msg: 'success',
  status: 1,
  vehicles: {
    [o.key ?? 'go']: o.vehicles ?? [
      { plate: 'KKA-3756', lat: 25.00599, lon: 121.29457, gpsTime: '2026-12-13T09:24:20Z', posAgeS: 10, afterIdx: 2 },
      { plate: 'OLD-0001', lat: 25.01, lon: 121.3, posAgeS: 900, afterIdx: 1 },
    ],
  },
  server_time: o.time ?? SERVER,
});

describe('routeLive rows', () => {
  it('reads countdowns, arrival statuses, clock times and service statuses as the intercity codes', () => {
    expect(tyCode(['7分', '7 min'])).toEqual({ code: 420, info: '7分' });
    expect(tyCode(['進站中', 'At the stop'])).toEqual({ code: 0, info: '進站中' });
    expect(tyCode(['即將進站', 'Arriving soon'])).toEqual({ code: TY_SOON_S, info: '即將進站' });
    expect(tyCode(['18:40', '18:40'])).toEqual({ code: -1, info: '18:40' });
    expect(tyCode(['尚未發車', 'Not yet provided'])).toEqual({ code: -1, info: '尚未發車' });
    expect(tyCode(['末班已過', 'Last bus departed']).code).toBe(-3);
    expect(tyCode(['今日未營運', 'Not operating today']).code).toBe(-4);
    // the site has lost the bus: no time, not a status that could read as "not departed"
    expect(tyCode(['暫時失聯', 'Signal lost']).code).toBeNull();
    expect(tyCode(['路線偏離', 'Off route']).code).toBeNull();
    expect(tyCode(undefined).code).toBeNull();
  });

  it('reads the site clock as Taipei time unless it carries an offset', () => {
    expect(tyServerTime(SERVER)).toBe(T0);
    expect(tyServerTime('2026-12-13T09:24:30Z')).toBe(T0);
    expect(tyServerTime(T0 / 1000)).toBe(T0);
    expect(tyServerTime(T0)).toBe(T0);
    expect(tyServerTime('')).toBeNull();
    expect(tyServerTime('soon')).toBeNull();
  });

  it('keeps the rows in stop order under the given sub-route, with fresh buses only', () => {
    const d = parseTyDirection(
      body([
        ['2075', '18:40'],
        ['9782', '進站中'],
        ['4481', '4分'],
        ['2075', '9分'],
      ]),
      1881,
      '188',
    )!;
    expect(d.serverTime).toBe(T0);
    expect(d.rows.map(r => [r.seq, r.stopId, r.code, r.subRoute])).toEqual([
      [0, '2075', -1, '188'],
      [1, '9782', 0, '188'],
      [2, '4481', 240, '188'],
      [3, '2075', 540, '188'],
    ]);
    expect(d.rows[1]!.plate).toBe('KKA-3756');
    expect(d.buses).toEqual([{ plate: 'KKA-3756', lat: 25.00599, lon: 121.29457, stopId: '9782', seq: 1, subRoute: '188' }]);
  });

  it('reads a return direction under `back`, and refuses an error or an answer with no stops', () => {
    expect(parseTyDirection(body([['9782', '3分']], { key: 'back' }), 1682, '168')!.rows).toHaveLength(1);
    // an empty `go` beside the stops under `back`: the stops are read, and only `back`'s buses
    const both = {
      ...body([['9782', '3分']], { key: 'back', vehicles: [{ plate: 'B-1', lat: 25, lon: 121, posAgeS: 5, afterIdx: 1 }] }),
      go: [],
    };
    (both.vehicles as Record<string, unknown>).go = [{ plate: 'G-1', lat: 25, lon: 121, posAgeS: 5, afterIdx: 1 }];
    const d = parseTyDirection(both, 1682, '168')!;
    expect(d.rows).toHaveLength(1);
    expect(d.buses.map(b => b.plate)).toEqual(['B-1']);
    // a fix of unknown age is hidden
    expect(parseTyDirection(body([['9782', '3分']], { vehicles: [{ plate: 'X', lat: 25, lon: 121 }] }), 1881, '188')!.buses).toEqual([]);
    expect(parseTyDirection({ error: 'busy' }, 1881, '188')).toBeNull();
    expect(parseTyDirection({ go: [] }, 1881, '188')).toBeNull();
    expect(parseTyDirection('<html>', 1881, '188')).toBeNull();
    expect(parseTyDirection(JSON.stringify(body([['2075', '1分']])), 1881, '188')!.rows[0]!.code).toBe(60);
  });

  it('maps a loop onto its pattern by stop, the shared stop in order', () => {
    const d = parseTyDirection(
      body([
        ['2075', '18:40'],
        ['9782', '1分'],
        ['4481', '4分'],
        ['2075', '9分'],
        ['99999', '9分'], // a stop the pattern lacks (the site changed since the TDX snapshot)
      ]),
      1881,
      '188',
    )!;
    expect(byStop(visits, path, d.rows)).toEqual([0, 1, 2, 3, -1]);
  });

  it('names the site route id and holds each direction under its own key', () => {
    expect(tyRouteId(1881)).toBe('LHY1881');
    expect(liveKey(path)).toBe('ty:1881:0');
  });
});

const index = (): StaticIndex => {
  const base: StaticIndex = {
    version: 1,
    sources: ['tpe'],
    builtAt: 1,
    sourceUpdatedAt: 'x',
    locations: {},
    routes: {},
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
  };
  const b: IntercityBundle = {
    format: 'intercity/1',
    region: 'tao',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 25 + i / 100, lon: 121.3, bearing: '' }]),
    ),
    routes: { 'tao:R188': { id: 'tao:R188', name: '188', departure: '中路微型轉運站', destination: '中路微型轉運站', operator: '' } },
    sequences: { 'tao:R188:0': visits },
    live: { 'tao:R188:0': [path] },
    timetable: { 'tao:R188:0': { trips: [], headways: [], noService: [] } },
  };
  return withScheduled(base, [b]);
};
const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
const settle = () => new Promise(r => setTimeout(r, 0));
const answer = () =>
  body([
    ['2075', '18:40'],
    ['9782', '2分'],
    ['4481', '4分'],
    ['2075', '9分'],
  ]);

describe('IntercityService with a Taoyuan direction', () => {
  it('asks the site by route id, then shows its countdowns at the mapped stops', async () => {
    const asked: string[] = [];
    const transport: KlTransport = {
      fetchPath: async () => {
        throw new Error('not Keelung');
      },
      fetchFeed: async (feed, route, goback) => {
        asked.push(`${feed}:${route}:${goback}`);
        return { body: answer(), receivedAt: T0 };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const idx = index();
    expect((await svc.augment(empty(), idx, ['tao:L2'])).intercityPending).toBe(true);
    await settle();
    expect(asked).toEqual(['ty:1881:0']);
    const r = await svc.augment(empty(), idx, ['tao:L2']);
    expect(r.arrivals).toEqual([expect.objectContaining({ routeId: 'tao:R188', status: 'eta', etaSeconds: 240, tier: 'mid' })]);
    // The loop's first stop: the scheduled clock time of the next trip, not a live countdown.
    const first = await svc.augment(empty(), idx, ['tao:L0']);
    expect(first.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'none' });
  });

  it('shows the timetable, saying Taoyuan live times stopped, when the site fails; the stale rows age out', async () => {
    let ok = true;
    let now = T0;
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: now }),
      fetchFeed: async () => {
        if (!ok) throw new Error('ty HTTP 503');
        return { body: answer(), receivedAt: now };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => now }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['tao:L2']);
    await settle();
    ok = false;
    now = T0 + 10 * 60_000; // ten minutes on, the site down: the held rows are stale
    await svc.augment(empty(), idx, ['tao:L2']);
    await settle();
    const r = await svc.augment(empty(), idx, ['tao:L2']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'stale' });
    const notices = presentLocation({ result: r, locationId: 'tao:L2', now, lang: 'en' }).notices.map(n => n.text);
    expect(notices).toContain('Taoyuan bus live times are not updating; showing the timetable');
    expect(notices.some(t => t.includes('Keelung'))).toBe(false);
  });

  it('shows the timetable, marked unavailable, where the platform cannot reach the site', async () => {
    const transport: KlTransport = { fetchPath: async () => ({ body: {}, receivedAt: T0 }) };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const r = await svc.augment(empty(), index(), ['tao:L2']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'unavailable' });
  });

  it('leaves a city-only answer as it is while the Taoyuan site is down', async () => {
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: T0 }),
      fetchFeed: async () => {
        throw new Error('down');
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const city: Arrival = {
      key: 'tpe|1',
      routeId: '10',
      stopId: '20',
      routeName: '307',
      destination: '板橋',
      nextStop: null,
      locationId: 'L9',
      direction: 0,
      status: 'eta',
      etaSeconds: 120,
    };
    const res = { ...empty(), arrivals: [city] };
    expect(await svc.augment(res, index(), ['L9'])).toBe(res);
  });
});

// Hsinchu's bus sites (feeds `hz`, `hq`; core/hc-eta): the site route id built from a TDX SubRouteID and direction, one
// `getRouteDetails` answer read as the direction it was asked for (the answer can list both), its rows mapped onto the pattern by stop
// id, and a failing site falling back to the timetable with Hsinchu County named in the notice.
import { beforeAll, describe, expect, it } from 'vitest';
import { liveKey, withScheduled, type IntercityBundle, type IntercityLivePath } from '../src/core/intercity';
import { parseHcDirection } from '../src/core/hc-eta';
import { hcPath, hcRouteId, isHcFeed } from '../src/core/live-feed-ids';
import { loadLiveFeedParser, IntercityService, type KlTransport } from '../src/services/intercity';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { presentLocation } from '../src/core/present';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const T0 = Date.UTC(2026, 11, 15, 12, 4, 0); // 20:04 Taipei

// 快捷1號 (Hsinchu County), TDX SubRouteID 006101 (Direction 0) and 006102 (Direction 1); stop ids are TDX StopIDs (a 2026-12-15 answer).
const path: IntercityLivePath = { feed: 'hq', path: hcPath('006101'), goback: 0, subRoute: '006101', subs: ['006101'], seq: [] };
const goStops = ['292377', '292370', '292369'];
const backStops = ['292383', '291984', '292360'];
const visits = goStops.map((sid, i) => ({
  routeId: 'hsq:R快捷1號',
  stopId: `hsq:S${sid}.0`,
  direction: 0 as const,
  seq: i,
  locationId: `hsq:L${i}`,
  name: `站${i}`,
}));

type Row = [stopId: string, zh: string];
const side = (routeId: string, rows: Row[]) =>
  rows.map(([stop_id, zh], i) => ({
    idx: i + 1,
    stop_id,
    routeId,
    time: [zh, 'x'],
    carOnStop: 'N',
    car_no: zh.endsWith('分') || zh === '即將進站' ? '599-FT' : '',
    bus_here: i === 1 && zh === '即將進站' ? [{ car_no: '599-FT', car_accessibility: 0 }] : [],
    goBack: routeId.endsWith('_1') ? '1' : '2',
  }));
const answer = (go: Row[], back: Row[] = backStops.map(s => [s, '21:30'])) => ({
  go: side('HSQ006101_1', go),
  go_shape: [{ geometry: 'LINESTRING(121.012 24.825,121.013 24.826)' }],
  back: side('HSQ006102_2', back),
  back_shape: [{ geometry: 'LINESTRING(121.018 24.778,121.017 24.777)' }],
  taiwanbus_id: '00610',
  marquee: 0,
  msg: 'success',
  status: 1,
});

describe('Hsinchu site ids', () => {
  it('builds the site route id from the SubRouteID, letters included, and the direction', () => {
    expect(hcRouteId('hq', hcPath('006101'), 0)).toBe('HSQ006101_1');
    expect(hcRouteId('hq', hcPath('006102'), 1)).toBe('HSQ006102_2');
    expect(hcRouteId('hz', hcPath('0008A1'), 0)).toBe('HSZ0008A1_1');
    expect(hcRouteId('hz', hcPath('074302'), 1)).toBe('HSZ074302_2');
    expect(liveKey(path)).toBe(`hq:${hcPath('006101')}:0`);
    expect(isHcFeed('hz')).toBe(true);
    expect(isHcFeed('ty')).toBe(false);
    expect(isHcFeed(undefined)).toBe(false);
  });
});

describe('getRouteDetails rows', () => {
  it('reads the side of the asked route, in stop order, with countdowns, statuses and the plate of a bus at a stop', () => {
    const body = answer([
      [goStops[0]!, '末班已過'],
      [goStops[1]!, '即將進站'],
      [goStops[2]!, '4分'],
    ]);
    body.go.reverse(); // the rows' `idx` gives the order, not their place in the list
    const d = parseHcDirection(body, path.path, 'HSQ006101_1', '006101', T0)!;
    expect(d.rows.map(r => [r.seq, r.stopId, r.code, r.subRoute])).toEqual([
      [0, '292377', -3, '006101'],
      [1, '292370', 60, '006101'],
      [2, '292369', 240, '006101'],
    ]);
    expect(d.rows[1]!.plate).toBe('599-FT');
    expect(d.rows[2]!.plate).toBeNull(); // a plate on a predicted stop names the coming bus, not one standing there
    expect(d.serverTime).toBe(T0); // the site sends no clock: the answer's arrival time stands in
    expect(d.buses).toEqual([]);
  });

  it('reads the back side when that is the route asked for, and the only side when rows name no route', () => {
    const body = answer(goStops.map(s => [s, '5分']));
    expect(parseHcDirection(body, hcPath('006102'), 'HSQ006102_2', '006102', T0)!.rows.map(r => r.stopId)).toEqual(backStops);
    const bare = { go: [], back: [{ idx: 1, stop_id: '292383', time: ['3分', '3 min'] }] };
    expect(parseHcDirection(bare, hcPath('006102'), 'HSQ006102_2', '006102', T0)!.rows[0]!.code).toBe(180);
  });

  it('never reads rows that name another route as the one asked for', () => {
    const other = answer(goStops.map(s => [s, '5分']));
    expect(parseHcDirection(other, hcPath('009901'), 'HSQ009901_1', '009901', T0)).toBeNull();
  });

  it('builds Yunlin site ids the same way', () => {
    expect(hcRouteId('yl', hcPath('020401'), 0)).toBe('YUN020401_1');
    expect(isHcFeed('yl')).toBe(true);
  });

  it('turns down an answer with no stops, an error page or text that is not JSON', () => {
    expect(parseHcDirection({ go: [], back: [], msg: 'success', status: 1 }, 1, 'HSQ006101_1', '006101', T0)).toBeNull();
    expect(parseHcDirection('<html>', 1, 'HSQ006101_1', '006101', T0)).toBeNull();
    expect(parseHcDirection(null, 1, 'HSQ006101_1', '006101', T0)).toBeNull();
    expect(parseHcDirection(JSON.stringify(answer([[goStops[0]!, '1分']])), 1, 'HSQ006101_1', '006101', T0)!.rows[0]!.code).toBe(60);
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
    region: 'hsq',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 24.8 + i / 100, lon: 121, bearing: '' }]),
    ),
    routes: { 'hsq:R快捷1號': { id: 'hsq:R快捷1號', name: '快捷1號', departure: '縣政府', destination: '科學園區', operator: '' } },
    // The coach ends its trip at a kerb past the stops under test (nobody boards there).
    sequences: {
      'hsq:R快捷1號:0': [...visits, { ...visits[0]!, stopId: 'hsq:Send', seq: visits.length, locationId: 'hsq:Lend', name: '終點' }],
    },
    live: { 'hsq:R快捷1號:0': [path] },
    timetable: { 'hsq:R快捷1號:0': { trips: [], headways: [], noService: [] } },
  };
  return withScheduled(base, [b]);
};
const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
const settle = () => new Promise(r => setTimeout(r, 0));
const live = () =>
  answer([
    [goStops[0]!, '21:00'],
    [goStops[1]!, '即將進站'],
    [goStops[2]!, '4分'],
  ]);

describe('IntercityService with a Hsinchu County direction', () => {
  it('asks the County site for the direction, then shows its countdowns at the mapped stops', async () => {
    const asked: string[] = [];
    const transport: KlTransport = {
      fetchPath: async () => {
        throw new Error('not Keelung');
      },
      fetchFeed: async (feed, route, goback) => {
        asked.push(hcRouteId(feed, route, goback));
        return { body: live(), receivedAt: T0 };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const idx = index();
    expect((await svc.augment(empty(), idx, ['hsq:L2'])).intercityPending).toBe(true);
    await settle();
    expect(asked).toEqual(['HSQ006101_1']);
    const r = await svc.augment(empty(), idx, ['hsq:L2']);
    expect(r.arrivals).toEqual([expect.objectContaining({ routeId: 'hsq:R快捷1號', status: 'eta', etaSeconds: 240, tier: 'mid' })]);
  });

  it('shows the timetable, saying Hsinchu County live times stopped, when the site fails', async () => {
    let ok = true;
    let now = T0;
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: now }),
      fetchFeed: async () => {
        if (!ok) throw new Error('hq HTTP 502');
        return { body: live(), receivedAt: now };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => now }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['hsq:L2']);
    await settle();
    ok = false;
    now = T0 + 10 * 60_000;
    await svc.augment(empty(), idx, ['hsq:L2']);
    await settle();
    const r = await svc.augment(empty(), idx, ['hsq:L2']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'stale' });
    const notices = presentLocation({ result: r, locationId: 'hsq:L2', now, lang: 'en' }).notices.map(n => n.text);
    expect(notices).toContain('Hsinchu County bus live times are not updating; showing the timetable');
    expect(notices.some(t => t.includes('Keelung'))).toBe(false);
  });
});

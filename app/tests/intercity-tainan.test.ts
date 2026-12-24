// Tainan's bus site (2384.tainan.gov.tw, feed `tn`): the Keelung eBus vendor API asked by route id and goback, its rows mapped onto a
// pattern by stop id and sub-route (not by `seq`, which runs on across both directions there), its buses' positions read, and a
// platform that cannot reach it showing the timetable, as for Keelung eBus.
import { beforeAll, describe, expect, it } from 'vitest';
import { liveKey, withScheduled, type IntercityBundle, type IntercityLivePath } from '../src/core/intercity';
import { parseKlDirection } from '../src/core/kl-eta';
import { loadLiveFeedParser, byStop, IntercityService, type KlTransport } from '../src/services/intercity';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';
import { presentLocation } from '../src/core/present';
import { plainLabel, shortRouteName } from '../src/core/short-name';
import { disp } from '../src/ui/cards';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const T0 = Date.UTC(2026, 11, 12, 2, 0); // 10:00 Taipei, a Saturday

const path: IntercityLivePath = { feed: 'tn', path: 2105, goback: 1, subRoute: '210502', subs: ['210502'], seq: [] };
const visits = ['34845', '34846', '34858'].map((sid, i) => ({
  routeId: 'tnn:R105',
  stopId: `tnn:S${sid}.0`,
  direction: 0 as const,
  seq: i,
  locationId: `tnn:L${i}`,
  name: `站${i}`,
}));

/** A 2384 answer: rows (stop id, seconds or code, text) numbered from `from`, as the site numbers goback 1 after goback 0's stops. */
const body = (rows: [string, number, string][], o: { sub?: string; from?: number; time?: number } = {}) => ({
  result: true,
  time: o.time ?? T0 - 5000,
  data: rows.map(([id, infoId, stopInfo], i) => ({
    id,
    infoId: String(infoId),
    stopInfo,
    seq: String((o.from ?? 59) + i),
    subRouteId: o.sub ?? '210502',
    carNo: '',
  })),
  busData: [
    { carNo: '409-U9', lat: '23.014988', lon: '120.230018', stopId: '34846', seq: '60', locId: '210502_34846' },
    { carNo: 'X', lat: '0', lon: '0', stopId: '', seq: '' },
  ],
});

describe('2384 rows', () => {
  it('keeps the sub-route of each row and the GPS position of each running bus', () => {
    const d = parseKlDirection(
      body([
        ['34845', 660, '11分鐘'],
        ['34846', 700, '11分鐘'],
      ]),
      2105,
    )!;
    expect(d.rows.map(r => [r.stopId, r.code, r.subRoute])).toEqual([
      ['34845', 660, '210502'],
      ['34846', 700, '210502'],
    ]);
    expect(d.buses).toEqual([{ plate: '409-U9', lat: 23.014988, lon: 120.230018, stopId: '34846', seq: 60, subRoute: '210502' }]);
  });

  it('maps rows by stop id and sub-route, whatever their seq; a loop passes a stop twice in order', () => {
    const rows = [
      { stopId: '34845', subRoute: '210502' },
      { stopId: '34858', subRoute: '210502' },
      { stopId: '34846', subRoute: '299901' }, // another sub-route's row
      { stopId: '99999', subRoute: '210502' }, // a stop the pattern lacks
    ];
    expect(byStop(visits, path, rows)).toEqual([0, 2, -1, -1]);
    // a row naming no sub-route could be another branch's: not shown; a stop out of order still maps
    expect(byStop(visits, path, [{ stopId: '34846', subRoute: null }])).toEqual([-1]);
    expect(
      byStop(visits, path, [
        { stopId: '34858', subRoute: '210502' },
        { stopId: '34846', subRoute: '210502' },
      ]),
    ).toEqual([2, 1]);
    const loop = [...visits, { ...visits[0]!, seq: 3 }];
    expect(
      byStop(loop, path, [
        { stopId: '34845', subRoute: '210502' },
        { stopId: '34846', subRoute: '210502' },
        { stopId: '34845', subRoute: '210502' },
      ]),
    ).toEqual([0, 1, 3]);
  });

  it('holds each feed direction under its own key, apart from Keelung eBus paths', () => {
    expect(liveKey(path)).toBe('tn:2105:1');
    expect(liveKey({ path: 2105 })).toBe('2105');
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
    region: 'tnn',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 23 + i / 100, lon: 120.2, bearing: '' }]),
    ),
    routes: { 'tnn:R105': { id: 'tnn:R105', name: '105', departure: '甲', destination: '乙', operator: '' } },
    // The coach ends its trip at a kerb past the stops under test (nobody boards there).
    sequences: {
      'tnn:R105:0': [...visits, { ...visits[0]!, stopId: 'tnn:Send', seq: visits.length, locationId: 'tnn:Lend', name: '終點' }],
    },
    live: { 'tnn:R105:0': [path] },
    timetable: { 'tnn:R105:0': { trips: [], headways: [], noService: [] } },
  };
  return withScheduled(base, [b]);
};
const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
const settle = () => new Promise(r => setTimeout(r, 0));

describe('IntercityService with a Tainan direction', () => {
  it('asks 2384 by route and goback, then shows its countdowns at the mapped stops', async () => {
    const asked: string[] = [];
    const transport: KlTransport = {
      fetchPath: async () => {
        throw new Error('not Keelung');
      },
      fetchFeed: async (feed, route, goback) => {
        asked.push(`${feed}:${route}:${goback}`);
        return {
          body: body([
            ['34845', 660, '11分鐘'],
            ['34846', 700, '11分鐘'],
            ['34858', 840, '14分鐘'],
          ]),
          receivedAt: T0,
        };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const idx = index();
    const first = await svc.augment(empty(), idx, ['tnn:L2']);
    expect(first.intercityPending).toBe(true);
    await settle();
    expect(asked).toEqual(['tn:2105:1']);
    const r = await svc.augment(empty(), idx, ['tnn:L2']);
    expect(r.arrivals).toHaveLength(1);
    expect(r.arrivals[0]).toMatchObject({ routeId: 'tnn:R105', status: 'eta', etaSeconds: 840, tier: 'mid' });
  });

  it('shows the timetable, marked unavailable, where the transport cannot reach 2384', async () => {
    const transport: KlTransport = { fetchPath: async () => ({ body: {}, receivedAt: T0 }) };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const r = await svc.augment(empty(), index(), ['tnn:L2']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'unavailable' });
  });
});

describe('the fallback notice', () => {
  const row = (routeId: string, fallback: 'stale' | 'unavailable'): Arrival => ({
    key: routeId,
    routeId,
    stopId: `${routeId}:S`,
    routeName: '105',
    destination: '乙',
    nextStop: null,
    locationId: 'L',
    direction: 0,
    status: 'eta',
    etaSeconds: null,
    tier: 'scheduled',
    fallback,
  });
  const notices = (arrivals: Arrival[]) =>
    presentLocation({ result: { ...empty(), arrivals }, locationId: 'L', now: T0, lang: 'en' }).notices.map(n => n.text);

  it("names Tainan's site for Tainan rows, and each site once when both fell back", () => {
    expect(notices([row('tnn:R105', 'unavailable')])).toContain('No Tainan bus live times in this version; showing the timetable');
    const both = notices([row('tnn:R105', 'stale'), row('kl:R1813', 'stale')]);
    expect(both).toContain('Tainan bus live times are not updating; showing the timetable');
    expect(both).toContain('Keelung eBus live times are not updating; showing the timetable');
  });

  it('names the routes it is about when others at the stop still have live times', () => {
    const live: Arrival = { ...row('tpe:R1', 'stale'), routeName: '1', tier: 'mid', etaSeconds: 300, fallback: undefined };
    const coach = (n: string) => ({ ...row(`kl:R${n}`, 'stale'), routeName: n });
    expect(notices([live, coach('2088'), coach('1813')])).toContain(
      'Keelung eBus 1813, 2088: live times are not updating; showing the timetable',
    );
    const many = ['1813', '2088', '1579', '9006'].map(coach);
    const zh = presentLocation({ result: { ...empty(), arrivals: [live, ...many] }, locationId: 'L', now: T0, lang: 'zh-Hant' }).notices;
    expect(zh.map(n => n.text)).toContain('基隆客運（1579、1813、2088 等 4 條路線）即時資料暫停更新，顯示時刻表');
  });
});

describe('region route names keep their variant tag', () => {
  it('shows the tag small after a short name, and wraps it under a long one', () => {
    expect(shortRouteName('14(9人小巴)', true)).toMatchObject({ layout: 'postfix', text: '14', qualifier: '9人小巴' });
    expect(shortRouteName('黃7區間(不經枋子林)', true)).toMatchObject({ layout: 'postfix', text: '黃7區間', qualifier: '不經枋子林' });
    expect(shortRouteName('台灣好行北竿戰爭和平公園線(上午線)', true)).toMatchObject({
      layout: 'wrap',
      lines: ['台灣好行北竿戰爭和平公園線', '(上午線)'],
    });
    expect(plainLabel('14(9人小巴)', true)).toBe('14(9人小巴)');
  });
  it('leaves Taipei names as they were', () => {
    expect(shortRouteName('小9(台灣好行-北投竹子湖)')).toMatchObject({ layout: 'plain', text: '小9' });
    expect(disp('小9(台灣好行-北投竹子湖)', 'tpe:R10')).toBe('小9');
    expect(disp('14(9人小巴)', 'tnn:R14路 9人小巴 台南二中→慈濟高中')).toBe('14(9人小巴)');
  });
});

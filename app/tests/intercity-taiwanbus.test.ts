// TaiwanBus (feed `tb`, core/tb-eta): one `getRData` answer per direction (Hualien 301, TDX SubRouteID 030101, as answered at 21:52:36
// Taipei on 2026-12-15, trimmed to the fields read), its `ptime` texts read as countdowns, clock times and statuses, its wall clock dated
// by the receipt, rows mapped onto a pattern by stop id, and a failing site named in the notice.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liveKey, withScheduled, type IntercityBundle, type IntercityLivePath } from '../src/core/intercity';
import { parseTbDirection, tbCode, tbKey, tbPath, tbServerTime } from '../src/core/tb-eta';
import { IntercityService, type KlTransport } from '../src/services/intercity';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { presentLocation } from '../src/core/present';
import { TY_SOON_S } from '../src/core/ty-eta';

const hualien301 = JSON.parse(readFileSync(new URL('./fixtures/taiwanbus/hualien-030101.json', import.meta.url), 'utf8'));
const T0 = Date.UTC(2026, 11, 15, 13, 52, 37); // 21:52:37 Taipei

describe('getRData rows', () => {
  it('keys a direction by its TDX SubRouteID', () => {
    expect(tbKey(tbPath('030101'))).toBe('030101');
    expect(tbKey(tbPath('0312A2'))).toBe('0312A2');
  });

  it('reads countdowns, arrival statuses, clock times and service statuses as the intercity codes', () => {
    expect(tbCode('5分')).toEqual({ code: 300, info: '' });
    expect(tbCode('進站中').code).toBe(0);
    expect(tbCode('即將進站').code).toBe(TY_SOON_S);
    expect(tbCode('22:41')).toEqual({ code: -1, info: '22:41' });
    expect(tbCode('22:40發車')).toEqual({ code: -1, info: '22:40' });
    expect(tbCode('尚未發車')).toEqual({ code: -1, info: '' });
    expect(tbCode('末班車駛離').code).toBe(-3);
    expect(tbCode('今日未營運').code).toBe(-4);
    expect(tbCode('末班資訊').code).toBeNull();
    expect(tbCode(undefined).code).toBeNull();
  });

  it('dates the site clock by the receipt, across midnight too', () => {
    expect(tbServerTime('21:52:36', T0)).toBe(T0 - 1000);
    expect(tbServerTime('23:59:59', Date.UTC(2026, 11, 15, 16, 0, 1))).toBe(Date.UTC(2026, 11, 15, 15, 59, 59));
    expect(tbServerTime('00:00:01', Date.UTC(2026, 11, 15, 15, 59, 58))).toBe(Date.UTC(2026, 11, 15, 16, 0, 1));
    expect(tbServerTime('soon', T0)).toBeNull();
  });

  it('keeps the rows in stop order with TDX stop ids, and the plate only of the bus at a stop', () => {
    const d = parseTbDirection(hualien301, tbPath('030101'), '030101', T0)!;
    expect(d.rows).toHaveLength(26);
    expect(d.rows.slice(0, 3).map(r => r.stopId)).toEqual(['298840', '298839', '298837']); // TDX 030101's first stops
    expect(d.rows[0]).toMatchObject({ seq: 0, code: -1, info: '22:40', subRoute: '030101' });
    expect(d.rows[11]).toMatchObject({ code: 0, plate: 'EAA-289' });
    expect(d.rows[12]).toMatchObject({ code: TY_SOON_S, plate: null });
    expect(d.rows[13]!.code).toBe(180);
    expect(d.serverTime).toBe(T0 - 1000);
  });

  it('turns down an empty answer (a direction the site does not carry), a block page or text that is not JSON', () => {
    expect(parseTbDirection({ time: '21:52:36', data: [], cars: [] }, 1, 'x', T0)).toBeNull();
    expect(parseTbDirection('<html>Error Blocked Page</html>', 1, 'x', T0)).toBeNull();
    expect(parseTbDirection([], 1, 'x', T0)).toBeNull();
    expect(parseTbDirection(JSON.stringify(hualien301), 1, '030101', T0)!.rows).toHaveLength(26);
  });
});

const path: IntercityLivePath = { feed: 'tb', path: tbPath('030101'), goback: 0, subRoute: '030101', subs: ['030101'], seq: [] };
const stops = ['298840', '298817', '298815', '298813'];
const visits = stops.map((sid, i) => ({
  routeId: 'hua:R301',
  stopId: `hua:S${sid}.0`,
  direction: 0 as const,
  seq: i,
  locationId: `hua:L${i}`,
  name: `站${i}`,
}));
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
    region: 'hua',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 23.9 + i / 100, lon: 121.6, bearing: '' }]),
    ),
    routes: { 'hua:R301': { id: 'hua:R301', name: '301', departure: '花蓮轉運站', destination: '太魯閣', operator: '' } },
    sequences: { 'hua:R301:0': visits },
    live: { 'hua:R301:0': [path] },
    timetable: { 'hua:R301:0': { trips: [], headways: [], noService: [] } },
  };
  return withScheduled(base, [b]);
};
const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
const settle = () => new Promise(r => setTimeout(r, 0));

describe('IntercityService with a TaiwanBus direction', () => {
  it('asks the site for the direction, then shows its countdowns at the mapped stops', async () => {
    const asked: string[] = [];
    const transport: KlTransport = {
      fetchPath: async () => {
        throw new Error('not Keelung');
      },
      fetchFeed: async (feed, route) => {
        asked.push(`${feed}:${tbKey(route)}`);
        return { body: hualien301, receivedAt: T0 };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['hua:L3']);
    await settle();
    expect(asked).toEqual(['tb:030101']);
    expect(liveKey(path)).toBe(`tb:${tbPath('030101')}:0`);
    const r = await svc.augment(empty(), idx, ['hua:L3']);
    expect(r.arrivals).toEqual([expect.objectContaining({ routeId: 'hua:R301', status: 'eta', etaSeconds: 180, tier: 'mid' })]);
  });

  it('shows the timetable, naming the county, when the site fails', async () => {
    let ok = true;
    let now = T0;
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: now }),
      fetchFeed: async () => {
        if (!ok) throw new Error('tb HTTP 403');
        return { body: hualien301, receivedAt: now };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => now }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['hua:L3']);
    await settle();
    ok = false;
    now = T0 + 10 * 60_000;
    await svc.augment(empty(), idx, ['hua:L3']);
    await settle();
    const r = await svc.augment(empty(), idx, ['hua:L3']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'stale' });
    const notices = presentLocation({ result: r, locationId: 'hua:L3', now, lang: 'zh-Hant' }).notices.map(n => n.text);
    expect(notices).toContain('花蓮縣公車即時資料暫停更新，顯示時刻表');
  });
});

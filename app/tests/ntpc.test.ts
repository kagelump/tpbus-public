import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NTPC_BLOB } from '../src/config';
import {
  adaptNtpc,
  cleanEnglish,
  inferBearings,
  foldDuplicateLocations,
  DUPLICATE_RADIUS_M,
  headingVerdict,
  travelLegs,
  parseNtpcStatic,
  mergeIndexes,
} from '../src/data/ntpc';
import { sourceIndex } from '../src/data/static-index';
import { liveFeeds } from '../src/data/transit-feeds';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import { validateRefresh, missingSources } from '../src/data/cache';
import { groupPlaces } from '../src/core/group';
import type { RouteVisit, StaticIndex } from '../src/core/types';
import { remapFavorites, addFavoriteStop, emptyHomeStore } from '../src/core/home-store';

// Rows modelled on the real 967 data (route 18119 = 967; 18128 = 967直 shares the physical stops).
// The rows are the ntpcbus blob's RawRoute/RawStop shapes (numeric ids).
const route = (id: number, nameZh: string, over: Partial<RawRoute> = {}): RawRoute => ({
  Id: id,
  providerName: '三重客運',
  nameZh,
  nameEn: nameZh,
  departureZh: '體育大學行政教學大樓',
  departureEn: 'NTSU',
  destinationZh: '捷運市政府站',
  destinationEn: 'MRT Taipei City Hall Sta.',
  goFirstBusTime: '0510',
  goLastBusTime: '2130',
  ...over,
});
const stop = (id: number, routeId: number, seqNo: number, goBack: string, nameZh: string, over: Partial<RawStop> = {}): RawStop => ({
  Id: id,
  routeId,
  nameZh,
  nameEn: nameZh,
  seqNo,
  goBack,
  longitude: '121.5',
  latitude: '25.05',
  address: '',
  stopLocationId: 5000 + id,
  ...over,
});
const MD = {
  nameZh: '民權敦化路口',
  nameEn: 'Minquan Dunhua Intersection',
  address: '民權東路三段上近敦化北路同向(向東)',
  longitude: '121.5483',
  latitude: '25.0586',
  stopLocationId: 9001,
};
const routes: RawRoute[] = [route(18119, '967'), route(18119, '967', { pathAttributeName: '967繞駛' }), route(18128, '967直')];
const stops: RawStop[] = [
  stop(203865, 18119, 40, '0', '民權復興路口'),
  stop(203866, 18119, 41, '0', MD.nameZh, MD),
  stop(203867, 18119, 42, '0', '松山機場'),
  stop(203955, 18128, 21, '0', '民權復興路口'),
  stop(203956, 18128, 22, '0', MD.nameZh, MD),
  stop(203893, 18119, 70, '1', MD.nameZh, { ...MD, stopLocationId: 9002, address: '民權東路四段上近敦化北路同向(向西)' }),
];

describe('New Taipei adapter and parser', () => {
  const ix = parseNtpcStatic(routes, stops, 0);
  it('puts every id in the ntpc namespace and tags the source', () => {
    expect(ix.sources).toEqual(['ntpc']);
    for (const id of [
      ...Object.keys(ix.routes),
      ...Object.keys(ix.locations),
      ...Object.values(ix.sequences)
        .flat()
        .map(v => v.stopId),
    ])
      expect(id.startsWith('ntpc:')).toBe(true);
    expect(Object.keys(ix.routes).sort()).toEqual(['ntpc:R18119', 'ntpc:R18128']);
  });
  it('merges repeated route rows (path variants) into one route and keeps the variant names', () => {
    expect(ix.routes['ntpc:R18119']).toMatchObject({
      name: '967',
      operator: '三重客運',
      departure: '體育大學行政教學大樓',
      destination: '捷運市政府站',
    });
    expect(ix.routes['ntpc:R18119']!.service?.[0]).toMatchObject({ first: '05:10', last: '21:30' });
  });
  it('shares one physical location between routes that use the same stoplocationid', () => {
    expect(ix.locations['ntpc:L9001']).toMatchObject({ name: '民權敦化路口', lat: 25.0586, lon: 121.5483, bearing: 'E' });
    expect(ix.visitsByLocation['ntpc:L9001']!.map(v => v.routeId).sort()).toEqual(['ntpc:R18119', 'ntpc:R18128']);
    expect(ix.locations['ntpc:L9002']!.bearing).toBe('W'); // opposite side of the street is its own location
    expect(ix.stats.syntheticLocations).toBe(0);
  });
  it('orders each direction by sequence and takes direction from goback only', () => {
    expect(ix.sequences['ntpc:R18119:0']!.map(v => v.seq)).toEqual([40, 41, 42]);
    expect(ix.sequences['ntpc:R18119:1']!.map(v => v.name)).toEqual(['民權敦化路口']);
  });
  it('synthesizes a location from the stop row when stoplocationid is missing, and skips rows with unusable ids', () => {
    const a = adaptNtpc(routes, [
      ...stops,
      stop(NaN, 18119, 50, '0', '壞'),
      stop(203999, 18119, 51, '0', '無站位代碼', { stopLocationId: 0 }),
    ]);
    expect(a.stop.BusInfo.map(s => s.Id)).not.toContain(NaN);
    expect(a.stop.BusInfo.some(s => s.nameZh === '壞')).toBe(false);
    const withSynth = parseNtpcStatic(
      routes,
      [...stops, stop(203999, 18119, 51, '0', '無站位代碼', { stopLocationId: 0, latitude: '25.06', longitude: '121.55' })],
      0,
    );
    expect(withSynth.locations['ntpc:LS203999']).toMatchObject({ synthetic: true, lat: 25.06, lon: 121.55 });
  });
  it('refuses visibly truncated stop data instead of silently dropping routes', () => {
    expect(() => parseNtpcStatic(routes, [], 0)).toThrow(/incomplete/);
    expect(() => parseNtpcStatic([], stops, 0)).toThrow(/incomplete/);
    const many = Array.from({ length: 20 }, (_, i) => route(100 + i, `R${i}`));
    expect(() => parseNtpcStatic(many, [stop(1, 100, 0, '0', 'a')], 0)).toThrow(/incomplete/);
  });
  it('leaves the Taipei namespace untouched: parseStatic defaults to tpe and the same numbers do not collide', () => {
    const l: Feed<RawLoc> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ id: 9001, name: '台北站', address: '', lat: '25.0', lon: '121.5', bearing: 'N' }],
    };
    const r: Feed<RawRoute> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ Id: 18119, providerName: 'p', nameZh: '307', departureZh: 'a', destinationZh: 'b' }],
    };
    const s: Feed<RawStop> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ Id: 203866, routeId: 18119, nameZh: '台北站', seqNo: 1, goBack: '0', stopLocationId: 9001 }],
    };
    const tpe = parseStatic(l, s, r, 0);
    expect(tpe.sources).toEqual(['tpe']);
    expect(tpe.routes['tpe:R18119']).toBeDefined();
    const merged = mergeIndexes(tpe, ix);
    expect(merged.routes['tpe:R18119']!.name).toBe('307');
    expect(merged.routes['ntpc:R18119']!.name).toBe('967');
    expect(merged.locations['tpe:L9001']!.name).toBe('台北站');
    expect(merged.locations['ntpc:L9001']!.name).toBe('民權敦化路口');
  });
});

describe('mergeIndexes', () => {
  const a = parseNtpcStatic(routes, stops, 0);
  const b = {
    ...a,
    sources: ['tpe'],
    sourceUpdatedAt: '2026/11/18 10:00:00',
    locations: { 'tpe:L1': { id: 'tpe:L1', name: 'T', address: '', lat: 25, lon: 121.5, bearing: '' } },
    routes: {},
    visitsByLocation: {},
    sequences: {},
    stats: { visits: 7, droppedVisits: 1, syntheticLocations: 2 },
  } as StaticIndex;
  it('unions disjoint namespaces, adds stats, keeps the first index clock and lists both sources', () => {
    const m = mergeIndexes(b, a);
    expect(m.sources).toEqual(['tpe', 'ntpc']);
    expect(m.sourceUpdatedAt).toBe('2026/11/18 10:00:00');
    expect(m.stats.visits).toBe(7 + a.stats.visits);
    expect(m.stats.droppedVisits).toBe(1 + a.stats.droppedVisits);
    expect(m.stats.syntheticLocations).toBe(2);
    expect(Object.keys(m.locations)).toContain('tpe:L1');
    expect(Object.keys(m.locations)).toContain('ntpc:L9001');
  });
  it('treats an index with no `sources` as Taipei-only', () => {
    const { sources: _s, ...old } = b;
    expect(mergeIndexes(old as StaticIndex, a).sources).toEqual(['tpe', 'ntpc']);
  });
  it('groups a Taipei and a New Taipei boarding side of the same intersection name into one place', () => {
    const place = groupPlaces([
      { id: 'tpe:L5', name: '民權敦化路口', address: '', lat: 25.0587, lon: 121.5484, bearing: 'E' },
      { ...a.locations['ntpc:L9001']!, name: '民權敦化路口' },
    ]);
    expect(place).toHaveLength(1);
    expect(place[0]!.locations).toHaveLength(2);
  });
});

describe('refresh validation across sources', () => {
  const big = (sources?: string[], n = 2000, v = 9000): StaticIndex => ({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    ...(sources ? { sources } : {}),
    locations: Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, {} as never])),
    routes: {},
    visitsByLocation: {},
    sequences: {},
    stats: { visits: v, droppedVisits: 0, syntheticLocations: 0 },
  });
  it('accepts a refresh that adds a source even though counts grew far beyond 20%', () => {
    expect(validateRefresh(big(['tpe', 'ntpc'], 9000, 40000), big(undefined))).toBeNull();
    expect(validateRefresh(big(['tpe', 'ntpc'], 9000, 40000), big(['tpe']))).toBeNull();
  });
  it('rejects a refresh that silently loses a source the previous generation had', () => {
    expect(validateRefresh(big(['tpe']), big(['tpe', 'ntpc']))).toMatch(/lost source ntpc/);
  });
  it('still applies the ±20% rule when the sources are unchanged', () => {
    expect(validateRefresh(big(['tpe', 'ntpc'], 9000, 40000), big(['tpe', 'ntpc'], 2000, 9000))).toMatch(/shifted/);
    expect(validateRefresh(big(['tpe', 'ntpc'], 2100, 9500), big(['tpe', 'ntpc'], 2000, 9000))).toBeNull();
  });
  it('reports which wanted sources an index is missing (old caches/seeds are Taipei-only)', () => {
    expect(missingSources(big(undefined))).toEqual(['ntpc']);
    expect(missingSources(big(['tpe']))).toEqual(['ntpc']);
    expect(missingSources(big(['tpe', 'ntpc']))).toEqual([]);
    expect(missingSources(undefined)).toEqual(['ntpc']);
  });
});

describe('fetching static data from the ntpcbus blob', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** The live New Taipei static feed (data/transit-feeds.ts) built into its index (data/static-index.ts), as the provider does. */
  const fetchNtpcStatic = async () => sourceIndex('ntpc', (await liveFeeds().get('ntpc')!.static.fetch()).body);
  const feedOf = (rows: unknown) => ({ EssentialInfo: { UpdateTime: '2026/11/30 10:00:00' }, BusInfo: rows });
  const body = (name: string, rows: unknown) =>
    new Response(name.endsWith('GetStop.gz') ? gzipSync(JSON.stringify(feedOf(rows))) : JSON.stringify(feedOf(rows)));
  const stub = (handler: (u: string) => Response) => {
    const f = vi.fn(async (u: string) => handler(u));
    vi.stubGlobal('fetch', f);
    return f;
  };
  it('loads GetRoute and GetStop once each (gzip or plain JSON), nothing else, and parses them', async () => {
    const f = stub(u => body(u, u.endsWith('GetRoute.gz') ? routes : stops));
    const ix = await fetchNtpcStatic();
    expect(f.mock.calls.map(c => c[0]).sort()).toEqual([`${NTPC_BLOB}/GetRoute.gz`, `${NTPC_BLOB}/GetStop.gz`]);
    expect(f.mock.calls.some(c => /\/ntpc\/|GetStopLocation/.test(String(c[0])))).toBe(false);
    expect(NTPC_BLOB).toBe('https://tcgbusfs.blob.core.windows.net/ntpcbus');
    expect(ix.sources).toEqual(['ntpc']);
    expect(Object.keys(ix.routes)).toHaveLength(2);
  });
  it('rejects an HTTP error', async () => {
    stub(() => new Response('x', { status: 500 }));
    await expect(fetchNtpcStatic()).rejects.toThrow(/500/);
  });
  it('rejects a non-array payload', async () => {
    stub(u => body(u, { wrong: 'shape' }));
    await expect(fetchNtpcStatic()).rejects.toThrow(/unexpected payload/);
  });
  it('rejects a truncated stops payload as incomplete', async () => {
    stub(u =>
      body(u, u.endsWith('GetRoute.gz') ? Array.from({ length: 20 }, (_, i) => route(100 + i, `R${i}`)) : [stop(1, 100, 0, '0', 'a')]),
    );
    await expect(fetchNtpcStatic()).rejects.toThrow(/incomplete/);
  });
});

describe('blob adapter rules', () => {
  it('takes a location from the first stop row (name, address, coordinates, bearing parsed from the address), ignoring the row bearing and show coordinates', () => {
    const conflicting = { ...MD, bearing: 'W', showLat: '25.9', showLon: '121.9' } as Partial<RawStop>;
    const a = adaptNtpc(routes, [
      stop(1, 18119, 1, '0', MD.nameZh, conflicting),
      stop(2, 18128, 1, '0', '別名', { ...MD, nameZh: '別名', address: '某路(向南)' }),
    ]);
    expect(a.loc.BusInfo).toEqual([{ id: 9001, name: '民權敦化路口', address: MD.address, lat: '25.0586', lon: '121.5483', bearing: 'E' }]);
  });
  it('fills routeIdByPath and servicePaths from the same route rows, and omits routes without page ids', () => {
    const withPaths = [
      route(18119, '967', { NId: '0100096700', pathAttributeId: 5001, pathAttributeNId: '0100096701' }),
      route(18119, '967', { NId: '0100096700', pathAttributeId: 5002, pathAttributeNId: '0100096702', pathAttributeName: '967繞駛' }),
      route(18128, '967直', { pathAttributeId: 5003 }),
    ];
    const ix = parseNtpcStatic(withPaths, stops, 0);
    expect(ix.routeIdByPath).toEqual({ 'ntpc:P5001': 'ntpc:R18119', 'ntpc:P5002': 'ntpc:R18119', 'ntpc:P5003': 'ntpc:R18128' });
    expect(ix.routes['ntpc:R18119']!.servicePaths).toEqual({
      parentPageId: '0100096700',
      paths: { 'ntpc:P5001': '0100096701', 'ntpc:P5002': '0100096702' },
      // Official service names ride along for the reminder's service choice; a row without a name gets none.
      labels: { 'ntpc:P5002': { zh: '967繞駛', en: '' } },
    });
    expect(ix.routes['ntpc:R18128']!.servicePaths).toBeUndefined();
  });
  it('folds a New Taipei location that shares a number, name and position with a Taipei one onto tpe:L<n>, but not by number alone', () => {
    const v = { routeId: 'tpe:R7', stopId: 'tpe:S1', direction: 0 as const, seq: 1, locationId: 'tpe:L9001', name: MD.nameZh };
    const tpe = (name: string, lat: number): StaticIndex => ({
      version: 1,
      builtAt: 0,
      sourceUpdatedAt: 'x',
      sources: ['tpe'],
      locations: { 'tpe:L9001': { id: 'tpe:L9001', name, address: '', lat, lon: 121.5483, bearing: 'E' } },
      routes: {},
      visitsByLocation: { 'tpe:L9001': [{ ...v, name }] },
      sequences: {},
      stats: { visits: 1, droppedVisits: 0, syntheticLocations: 0 },
    });
    const nt = parseNtpcStatic(routes, stops, 0);
    const same = mergeIndexes(tpe(MD.nameZh, 25.0586), nt);
    expect(same.locations['ntpc:L9001']).toBeUndefined();
    expect(same.visitsByLocation['tpe:L9001']!.some(x => x.routeId === 'ntpc:R18119')).toBe(true);
    const other = mergeIndexes(tpe('另一個名字', 25.0586 + 0.0004), nt);
    expect(other.locations['ntpc:L9001']).toBeDefined();
    expect(other.locations['tpe:L9001']!.name).toBe('另一個名字');
  });
});

describe('TaipeiProvider static data with two sources', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock('../src/data/gunzip');
    vi.restoreAllMocks();
  });
  const load = async (taipeiBroken: boolean, ntpc: (u: string) => unknown) => {
    const L: Feed<RawLoc> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ id: 5, name: '台北站', address: '', lat: '25', lon: '121.5', bearing: 'N' }],
    };
    const R: Feed<RawRoute> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ Id: 7, providerName: 'p', nameZh: '7', departureZh: 'a', destinationZh: 'b' }],
    };
    const S: Feed<RawStop> = {
      EssentialInfo: { UpdateTime: '2026/11/18 10:00:00' },
      BusInfo: [{ Id: 1, routeId: 7, nameZh: '台北站', seqNo: 0, goBack: '0', stopLocationId: 5 }],
    };
    vi.resetModules();
    vi.doMock('../src/data/gunzip', () => ({
      fetchJsonGz: async (url: string) => {
        if (url.includes('/ntpcbus/')) return ntpc(url);
        if (taipeiBroken) throw new Error('taipei down');
        return url.includes('GetStopLocation') ? L : url.includes('GetStop.') ? S : R;
      },
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    return new (await import('../src/data/providers')).TaipeiProvider();
  };
  const ok = (u: string) => ({ EssentialInfo: { UpdateTime: 'x' }, BusInfo: u.endsWith('GetRoute.gz') ? routes : stops });
  const bad = () => {
    throw new Error('HTTP 502');
  };

  it('loadStatic merges both sources', async () => {
    const ix = await (await load(false, ok)).loadStatic();
    expect(ix.sources).toEqual(['tpe', 'ntpc']);
    expect(ix.routes['tpe:R7']).toBeDefined();
    expect(ix.routes['ntpc:R18119']).toBeDefined();
  });
  it('loadStatic still returns the Taipei index (marked Taipei-only) when New Taipei is down', async () => {
    const ix = await (await load(false, bad)).loadStatic();
    expect(ix.sources).toEqual(['tpe']);
    expect(Object.keys(ix.routes)).toEqual(['tpe:R7']);
  });
  it('loadStatic fails when Taipei fails: New Taipei alone is never presented as the whole index', async () => {
    await expect((await load(true, ok)).loadStatic()).rejects.toThrow(/taipei down/);
  });
});

describe('English name cleaning', () => {
  it('keeps the English part and drops a trailing Chinese note or a Chinese-only echo', () => {
    expect(cleanEnglish('Yingji Temple 本路線實施行駛外側車道依序進站載客')).toBe('Yingji Temple');
    expect(cleanEnglish('雙成裕合街口')).toBeUndefined();
    expect(cleanEnglish('  ')).toBeUndefined();
    expect(cleanEnglish(undefined)).toBeUndefined();
    expect(cleanEnglish('Zhongshan Rd. Sec. 2')).toBe('Zhongshan Rd. Sec. 2');
  });
  it('is applied to stops and routes, so the index falls back to Chinese instead of showing the note', () => {
    const ix = parseNtpcStatic(
      routes,
      [
        ...stops,
        stop(300, 18119, 60, '0', '集應廟', { nameEn: 'Yingji Temple 本路線實施行駛外側車道依序進站載客' }),
        stop(301, 18119, 61, '0', '雙成裕合街口', { nameEn: '雙成裕合街口' }),
      ],
      0,
    );
    expect(ix.sequences['ntpc:R18119:0']!.find(v => v.name === '集應廟')!.nameEn).toBe('Yingji Temple');
    expect(ix.sequences['ntpc:R18119:0']!.find(v => v.name === '雙成裕合街口')!.nameEn).toBeUndefined();
    expect(Object.values(ix.locations).find(l => l.name === '雙成裕合街口')!.nameEn).toBeUndefined();
  });
});

describe('bearing inference for sides without (向X)', () => {
  // A line of stops running due east, each ~100 m apart; addresses carry no direction.
  const one = [route(18119, '967')];
  const line = [0, 1, 2].map(i =>
    stop(900 + i, 18119, i, '0', `站${i}`, {
      address: '某路1號',
      longitude: String(121.5 + i * 0.001),
      latitude: '25.05',
      stopLocationId: 700 + i,
    }),
  );
  it('derives the travel direction from the next stop, and from the previous one at the end of the line', () => {
    const ix = parseNtpcStatic(one, [...line], 0);
    expect(ix.locations['ntpc:L700']!.bearing).toBe('E');
    expect(ix.locations['ntpc:L701']!.bearing).toBe('E');
    expect(ix.locations['ntpc:L702']!.bearing).toBe('E');
  });
  it('maps to the 8-way compass (northeast here)', () => {
    const ne = [0, 1].map(i =>
      stop(950 + i, 18119, i, '0', `斜${i}`, {
        address: '',
        longitude: String(121.5 + i * 0.001),
        latitude: String(25.05 + i * 0.0009),
        stopLocationId: 800 + i,
      }),
    );
    expect(parseNtpcStatic(one, ne, 0).locations['ntpc:L800']!.bearing).toBe('NE');
  });
  it('never overrides a bearing the address already gave, and leaves it empty when neighbours are under 15 m away', () => {
    const near = [0, 1].map(i =>
      stop(960 + i, 18119, i, '0', `近${i}`, {
        address: '',
        longitude: String(121.5 + i * 0.00002),
        latitude: '25.05',
        stopLocationId: 810 + i,
      }),
    );
    const ix = parseNtpcStatic(one, near, 0);
    expect(ix.locations['ntpc:L810']!.bearing).toBe('');
    const given = parseNtpcStatic(
      one,
      [
        stop(970, 18119, 0, '0', '甲', { address: '某路(向南)', stopLocationId: 820 }),
        stop(971, 18119, 1, '0', '乙', { longitude: '121.6', stopLocationId: 821 }),
      ],
      0,
    );
    expect(given.locations['ntpc:L820']!.bearing).toBe('S');
    expect(inferBearings(given)).toBe(0);
  });
});

describe('folding duplicate boarding sides across sources', () => {
  const tpeIndex = (bearing: string, lat = 25.0586, lon = 121.5483, name = '民權敦化路口'): StaticIndex => {
    const v = { routeId: 'tpe:R7', stopId: 'tpe:S1', direction: 0 as const, seq: 1, locationId: 'tpe:L5', name };
    return {
      version: 1,
      builtAt: 0,
      sourceUpdatedAt: 'x',
      sources: ['tpe'],
      locations: { 'tpe:L5': { id: 'tpe:L5', name, address: '', lat, lon, bearing } },
      routes: { 'tpe:R7': { id: 'tpe:R7', name: '7', departure: 'a', destination: 'b', operator: 'p' } },
      visitsByLocation: { 'tpe:L5': [v] },
      sequences: { 'tpe:R7:0': [v] },
      stats: { visits: 1, droppedVisits: 0, syntheticLocations: 0 },
    };
  };
  const ntpcIx = () => parseNtpcStatic(routes, stops, 0); // ntpc:L9001 = 民權敦化路口, bearing E, at 25.0586,121.5483
  it('puts New Taipei visits on the Taipei location of the same kerb and drops the duplicate location', () => {
    const m = mergeIndexes(tpeIndex('E'), ntpcIx());
    expect(m.locations['ntpc:L9001']).toBeUndefined();
    expect(m.visitsByLocation['ntpc:L9001']).toBeUndefined();
    expect(m.visitsByLocation['tpe:L5']!.map(v => v.routeId).sort()).toEqual(['ntpc:R18119', 'ntpc:R18128', 'tpe:R7']);
    expect(m.sequences['ntpc:R18119:0']!.find(v => v.stopId === 'ntpc:S203866')!.locationId).toBe('tpe:L5'); // sequences follow, so labels and next-stop joins stay consistent
    expect(m.locations['ntpc:L9002']).toBeDefined(); // the westbound side faces away, so it stays its own location
  });
  it('treats adjacent compass directions and unknown bearings as the same side, but not a perpendicular or opposite one', () => {
    expect(mergeIndexes(tpeIndex('NE'), ntpcIx()).locations['ntpc:L9001']).toBeUndefined();
    expect(mergeIndexes(tpeIndex(''), ntpcIx()).locations['ntpc:L9001']).toBeUndefined();
    expect(mergeIndexes(tpeIndex('W'), ntpcIx()).locations['ntpc:L9001']).toBeDefined();
    expect(mergeIndexes(tpeIndex('S'), ntpcIx()).locations['ntpc:L9001']).toBeDefined();
  });
  it('requires the same name and a position within the radius', () => {
    expect(mergeIndexes(tpeIndex('E', 25.0586, 121.5483, '另一站'), ntpcIx()).locations['ntpc:L9001']).toBeDefined();
    expect(mergeIndexes(tpeIndex('E', 25.0586 + 0.00015, 121.5483), ntpcIx()).locations['ntpc:L9001']).toBeUndefined(); // ~17 m: inside the radius
    expect(DUPLICATE_RADIUS_M).toBe(20);
    expect(mergeIndexes(tpeIndex('E', 25.0586 + 0.0004, 121.5483), ntpcIx()).locations['ntpc:L9001']).toBeDefined(); // ~44 m: outside
  });
  it('fills a missing Taipei bearing or English name from the folded location, and leaves the inputs untouched', () => {
    const t = tpeIndex(''),
      n = ntpcIx(),
      before = JSON.stringify([t, n]);
    const m = mergeIndexes(t, n);
    expect(m.locations['tpe:L5']!.bearing).toBe('E');
    expect(m.locations['tpe:L5']!.nameEn).toBe('Minquan Dunhua Intersection');
    expect(JSON.stringify([t, n])).toBe(before);
  });
  it('returns how many it folded', () => {
    const t = tpeIndex('E'),
      n = structuredClone(ntpcIx());
    expect(foldDuplicateLocations(t, n)).toBe(1);
  });
});

describe('folding by place number and travel heading (#306, #287)', () => {
  // A straight east-west road: stops every ~100 m along latitude 25.05. `at(k)` is the k-th stop's position from the west.
  const LAT = 25.05,
    at = (k: number) => ({ lat: LAT, lon: 121.55 + 0.001 * k });
  type Loc = { id: string; name: string; k: number; bearing?: string; dLat?: number };
  /** An index in namespace `ns` with the given locations and one route per entry of `runs` (location ids in travel order). */
  const index = (ns: string, locs: Loc[], runs: string[][]): StaticIndex => {
    const ix: StaticIndex = {
      version: 1,
      builtAt: 0,
      sourceUpdatedAt: 'x',
      sources: [ns],
      locations: {},
      routes: {},
      visitsByLocation: {},
      sequences: {},
      stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    };
    for (const l of locs) {
      const p = at(l.k);
      ix.locations[l.id] = { id: l.id, name: l.name, address: '', lat: p.lat + (l.dLat ?? 0), lon: p.lon, bearing: l.bearing ?? '' };
    }
    runs.forEach((run, r) => {
      const routeId = `${ns}:R${r + 1}`;
      ix.routes[routeId] = { id: routeId, name: String(r + 1), departure: 'a', destination: 'b', operator: 'p' };
      ix.sequences[`${routeId}:0`] = run.map((locationId, seq): RouteVisit => {
        const v = {
          routeId,
          stopId: `${ns}:S${r + 1}${seq}`,
          direction: 0 as const,
          seq,
          locationId,
          name: ix.locations[locationId]!.name,
        };
        (ix.visitsByLocation[locationId] ??= []).push(v);
        return v;
      });
    });
    return ix;
  };
  const west = { id: 'tpe:L1', name: '西站', k: 0 },
    east = { id: 'tpe:L3', name: '東站', k: 2 };
  /** Taipei: one eastbound route through `mid` (stop 1). */
  const tpe = (mid: Partial<Loc> = {}) => {
    const m = { id: 'tpe:L18071', name: '滬尾藝文園區', k: 1, bearing: 'E', ...mid };
    return index('tpe', [west, m, east], [['tpe:L1', m.id, 'tpe:L3']]);
  };
  const nw = { id: 'ntpc:L1', name: '西站', k: 0 },
    ne = { id: 'ntpc:L3', name: '東站', k: 2 };
  /** New Taipei: one route through `mid`, eastbound or westbound. */
  const ntpc = (mid: Partial<Loc> = {}, eastbound = true) => {
    const m = { id: 'ntpc:L18071', name: '滬尾藝文園區', k: 1, bearing: 'E', ...mid };
    const run = ['ntpc:L1', m.id, 'ntpc:L3'];
    return index('ntpc', [nw, m, ne], [eastbound ? run : run.reverse()]);
  };
  const folded = (a: StaticIndex, b: StaticIndex, id = 'ntpc:L18071') => mergeIndexes(a, b).locations[id] === undefined;

  it("reads each interior visit's legs in and out from the stops around it, and leaves the terminals out", () => {
    const h = travelLegs(tpe());
    expect(h.get('tpe:L18071')!.map(l => [Math.round(l.in!), Math.round(l.out!)])).toEqual([[90, 90]]);
    expect(h.has('tpe:L1')).toBe(false);
    expect(h.has('tpe:L3')).toBe(false);
  });
  it('folds a renamed side that keeps its number, as long as it is within 20 m and the buses go the same way', () => {
    const m = mergeIndexes(tpe(), ntpc({ name: '淡水藝文中心' }));
    expect(m.locations['ntpc:L18071']).toBeUndefined();
    expect(m.visitsByLocation['tpe:L18071']!.map(v => v.routeId).sort()).toEqual(['ntpc:R1', 'tpe:R1']);
    expect(m.locationAliases?.['ntpc:L18071']).toBe('tpe:L18071');
  });
  it('folds an equal number even when the declared sides disagree, if the buses go the same way', () => {
    expect(folded(tpe({ bearing: 'N' }), ntpc({ bearing: 'S' }))).toBe(true);
  });
  it('does not fold an equal number that is farther than 20 m away, or a different number with a different name', () => {
    expect(folded(tpe(), ntpc({ name: '淡水藝文中心', dLat: 0.0004 }))).toBe(false); // ~44 m
    expect(folded(tpe(), ntpc({ id: 'ntpc:L5', name: '淡水藝文中心' }), 'ntpc:L5')).toBe(false);
    // Synthetic ids (from a stop id, `LS<n>`) are no shared identity, even when equal.
    expect(folded(tpe({ id: 'tpe:LS7', name: '甲' }), ntpc({ id: 'ntpc:LS7', name: '乙' }), 'ntpc:LS7')).toBe(false);
  });
  it('never folds onto the opposite kerb, even with the same name, number and declared side', () => {
    expect(folded(tpe(), ntpc({}, false))).toBe(false);
    expect(folded(tpe(), ntpc({ id: 'ntpc:L5' }, false), 'ntpc:L5')).toBe(false);
  });
  it('falls back to the name and declared side when traffic cannot tell', () => {
    // Taipei's only visit at the side is a terminal: no legs.
    const term = index('tpe', [west, { id: 'tpe:L18071', name: '滬尾藝文園區', k: 1, bearing: 'E' }], [['tpe:L1', 'tpe:L18071']]);
    expect(folded(term, ntpc({ id: 'ntpc:L5' }), 'ntpc:L5')).toBe(true);
    expect(folded(term, ntpc({ id: 'ntpc:L5', bearing: 'W' }), 'ntpc:L5')).toBe(false);
    expect(folded(term, ntpc({ name: '淡水藝文中心', bearing: 'W' }))).toBe(true); // equal number with no legs on one side
  });
  it('folds onto an island stop served both ways', () => {
    const island = index(
      'tpe',
      [west, { id: 'tpe:L18071', name: '滬尾藝文園區', k: 1, bearing: 'E' }, east],
      [
        ['tpe:L1', 'tpe:L18071', 'tpe:L3'],
        ['tpe:L3', 'tpe:L18071', 'tpe:L1'],
      ],
    );
    expect(folded(island, ntpc({ bearing: 'W' }))).toBe(true);
  });
  it('does not split a side because one route turns off at the stop', () => {
    // New Taipei: two routes run east like Taipei's; a third comes in the other way and turns north at the stop.
    const north = { id: 'ntpc:L4', name: '北站', k: 1, dLat: 0.001 };
    const b = index(
      'ntpc',
      [nw, { id: 'ntpc:L18071', name: '滬尾藝文園區', k: 1 }, ne, north],
      [
        ['ntpc:L1', 'ntpc:L18071', 'ntpc:L3'],
        ['ntpc:L1', 'ntpc:L18071', 'ntpc:L3'],
        ['ntpc:L3', 'ntpc:L18071', 'ntpc:L4'],
      ],
    );
    expect(folded(tpe(), b)).toBe(true);
  });
  it('prefers the side with the equal number over a nearer one with the same name', () => {
    const a = index(
      'tpe',
      [west, { id: 'tpe:L18071', name: '滬尾藝文園區', k: 1, dLat: 0.0001 }, { id: 'tpe:L9', name: '滬尾藝文園區', k: 1 }, east],
      [
        ['tpe:L1', 'tpe:L18071', 'tpe:L3'],
        ['tpe:L1', 'tpe:L9', 'tpe:L3'],
      ],
    );
    expect(mergeIndexes(a, ntpc()).locationAliases?.['ntpc:L18071']).toBe('tpe:L18071');
  });
  it('compares leg in with leg in and leg out with leg out', () => {
    const L = (i: number | null, o: number | null) => ({ in: i, out: o });
    expect(headingVerdict([L(90, 90)], [L(80, 100)])).toBe('agree');
    expect(headingVerdict([L(90, 0)], [L(90, 90)])).toBe('agree'); // turns at the stop: the way in matches
    expect(headingVerdict([L(270, 270)], [L(90, 90)])).toBe('opposed');
    expect(headingVerdict([L(90, 90), L(270, 270)], [L(90, 90)])).toBe('opposed'); // half the visits go the other way
    expect(headingVerdict([L(90, 90), L(90, 90), L(270, 270)], [L(90, 90)])).toBe('unclear'); // an opposed visit blocks a majority
    expect(headingVerdict([L(0, 0)], [L(90, 90)])).toBe('unclear'); // the cross street
    expect(headingVerdict([L(null, 90)], [L(90, null)])).toBe('unclear'); // no comparable leg
    expect(headingVerdict([], [L(90, 90)])).toBe('unknown');
    expect(headingVerdict(undefined, [L(90, 90)])).toBe('unknown');
    expect(headingVerdict([L(350, 350)], [L(10, 10)])).toBe('agree'); // across north
  });
  it('keeps a favourite saved under a New Taipei side that now folds into the Taipei one', () => {
    // Before: the renamed side did not fold, so the user saved its New Taipei id.
    const before = { a: tpe(), b: ntpc({ name: '淡水藝文中心' }, false) };
    const old = mergeIndexes(before.a, before.b);
    expect(old.locations['ntpc:L18071']).toBeDefined();
    let fav = addFavoriteStop(emptyHomeStore(), 'ntpc:L18071', 1);
    fav = addFavoriteStop(fav, 'tpe:L1', 2);
    // After: this build folds it, and the favourite follows to the Taipei id, in the same place in the order.
    const m = mergeIndexes(tpe(), ntpc({ name: '淡水藝文中心' }));
    const next = remapFavorites(fav, m.locationAliases, id => Object.hasOwn(m.locations, id));
    expect(next.order).toEqual(['tpe:L18071', 'tpe:L1']);
    expect(next.order.every(id => m.locations[id])).toBe(true);
    expect(next.stops['tpe:L18071']!.addedAt).toBe(1);
  });
});

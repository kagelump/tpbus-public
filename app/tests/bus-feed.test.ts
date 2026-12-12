import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { toBatch, resolveRoute, fetchTpeBatch } from '../src/data/busfeeds/tpe';
import { toBatch as toBatchNtpc, resolveRoute as resolveNtpc, fetchNtpcBatch } from '../src/data/busfeeds/ntpc';
import { BASE, NTPC_BLOB } from '../src/data/providers';
import { missingPathSources, sourcesServing } from '../src/core/routepaths';
import { mergeIndexes } from '../src/data/ntpc';
import { parseStatic } from '../src/data/taipei-parse';

const row = (o: Record<string, string> = {}) => ({
  BusID: '409-FY',
  RouteID: '15183',
  GoBack: '0',
  Longitude: '121.533778',
  Latitude: '24.984612',
  Speed: '17',
  Azimuth: '353',
  DataTime: '2026-11-19 14:42:22',
  DutyStatus: '1',
  BusStatus: '0',
  ...o,
});
// Real shape of GetRoute rows: the branch id (pathAttributeId) differs from the route Id for most routes.
const routes = [
  { Id: 11152, pathAttributeId: 111520, providerName: 'x', nameZh: '承德幹線', departureZh: 'a', destinationZh: 'b' },
  { Id: 16111, pathAttributeId: 157462, providerName: 'x', nameZh: '307', departureZh: 'a', destinationZh: 'b' },
  { Id: 16111, pathAttributeId: 157463, providerName: 'x', nameZh: '307', departureZh: 'a', destinationZh: 'b' }, // one route, several branches
  { Id: 15183, pathAttributeId: 15183, providerName: 'x', nameZh: '905', departureZh: 'a', destinationZh: 'b' }, // the coincidence the old test used
];
const index = parseStatic(
  { EssentialInfo: { UpdateTime: '' } as any, BusInfo: [] },
  { EssentialInfo: { UpdateTime: '2026/11/19 14:00:00' } as any, BusInfo: [] },
  { EssentialInfo: { UpdateTime: '' } as any, BusInfo: routes as any },
);

describe('route identity (the feed keys buses by branch id, not route id)', () => {
  it('maps branch ids to route ids, many to one', () => {
    expect(index.routeIdByPath).toMatchObject({
      'tpe:P111520': 'tpe:R11152',
      'tpe:P157462': 'tpe:R16111',
      'tpe:P157463': 'tpe:R16111',
      'tpe:P15183': 'tpe:R15183',
    });
  });
  it('places a bus whose branch id is NOT its route id (this was ~60% of the fleet)', () => {
    const b = toBatch({ BusInfo: [row({ RouteID: '111520' }), row({ BusID: 'b', RouteID: '157463' })] }, 0, index);
    expect(b.fixes.map(f => f.routeId)).toEqual(['tpe:R11152', 'tpe:R16111']);
    expect(b.fixes[0]!.pathId).toBe('tpe:P111520');
  });
  it('keeps a bus on an unknown branch as raw GPS (no route) and counts it; drops RouteID 0', () => {
    const b = toBatch({ BusInfo: [row({ RouteID: '999999' }), row({ BusID: 'z', RouteID: '0' })] }, 0, index);
    expect(b.fixes).toHaveLength(1);
    expect(b.fixes[0]!.routeId).toBeNull();
    expect(b.dropped).toMatchObject({ unmappedRoute: 1, noRoute: 1 });
  });
  it('falls back to the old assumption only for an index that predates the map', () => {
    const old = { routes: index.routes };
    expect(resolveRoute(old, 15183)).toBe('tpe:R15183');
    expect(resolveRoute(old, 111520)).toBeNull();
  });
});

describe('toBatch', () => {
  it("reads the vehicle kind from CarType's documented codes only (low-floor 1, ordinary 0), else leaves it unknown", () => {
    const b = toBatch(
      {
        BusInfo: [
          row({ BusID: 'a', CarType: '1' }),
          row({ BusID: 'b', CarType: '0' }),
          row({ BusID: 'c', CarType: '6' }),
          row({ BusID: 'd' }),
        ],
      },
      0,
      index,
    );
    expect(b.fixes.map(f => f.lowFloor)).toEqual([true, false, undefined, undefined]);
    expect(b.fixes.map(f => 'lowFloor' in f)).toEqual([true, true, false, false]);
  });
  it('reads a row: Taipei local clock to UTC, km/h to m/s, namespaced ids, and the snapshot time', () => {
    const b = toBatch({ EssentialInfo: { UpdateTime: '2026/11/19 14:42:30' }, BusInfo: [row()] }, 5, index),
      f = b.fixes[0]!;
    expect(f).toMatchObject({ vehicle: 'tpe:409-FY', dir: 0, azDeg: 353, status: 'normal' });
    expect(f.speedMps!).toBeCloseTo(17 / 3.6, 6);
    expect(f.t).toBe(Date.UTC(2026, 10, 19, 6, 42, 22));
    expect(b.publishedAt).toBe(Date.UTC(2026, 10, 19, 6, 42, 30));
    expect(b.receivedAt).toBe(5);
  });
  it('skips rows that are not a bus on its route or have no usable data, and counts why', () => {
    const bad = [
      row({ BusStatus: '99' }),
      row({ BusStatus: '91' }),
      row({ GoBack: '2' }),
      row({ Latitude: '0' }),
      row({ Longitude: 'x' }),
      row({ DataTime: 'nope' }),
      row({ BusID: '' }),
    ];
    const b = toBatch({ BusInfo: [...bad, row({ BusStatus: '3' })] }, 0, index);
    expect(b.fixes).toHaveLength(1);
    expect(b.fixes[0]!.status).toBe('event');
    expect(b.dropped).toMatchObject({ status: 2, direction: 1, badRow: 4 });
  });
  it('keeps buses ending their duty (not proven to be off the road) but tags them; a stopped bus has no heading', () => {
    const b = toBatch({ BusInfo: [row({ DutyStatus: '2', Speed: '0', Azimuth: '0' })] }, 0, index);
    expect(b.fixes[0]).toMatchObject({ status: 'endingDuty', speedMps: 0, azDeg: null });
  });
  it('treats a missing speed as unknown rather than stopped', () => {
    expect(toBatch({ BusInfo: [row({ Speed: '' })] }, 0, index).fixes[0]!.speedMps).toBeNull();
  });
});

// ---- New Taipei: same feed format from the ntpcbus blob; its GetRoute also keys buses by branch id.
const ntpcRoutes = [
  { Id: 10511, pathAttributeId: 105110, providerName: 'x', nameZh: '639', departureZh: 'a', destinationZh: 'b' },
  { Id: 16849, pathAttributeId: 168493, providerName: 'x', nameZh: '307', departureZh: 'a', destinationZh: 'b' },
];
const ntpcIndex = parseStatic(
  { EssentialInfo: { UpdateTime: '' } as any, BusInfo: [] },
  { EssentialInfo: { UpdateTime: '2026/11/19 14:00:00' } as any, BusInfo: [] },
  { EssentialInfo: { UpdateTime: '' } as any, BusInfo: ntpcRoutes as any },
  0,
  'ntpc',
);
describe('New Taipei feed', () => {
  it('maps its branch ids to route ids in its own namespace', () => {
    expect(ntpcIndex.routeIdByPath).toEqual({ 'ntpc:P105110': 'ntpc:R10511', 'ntpc:P168493': 'ntpc:R16849' });
  });
  it('places buses under ntpc: ids and never mixes them with Taipei buses that share a plate or a number', () => {
    const b = toBatchNtpc(
        { EssentialInfo: { UpdateTime: '2026/11/19 16:24:05' }, BusInfo: [row({ BusID: '058-U7', RouteID: '168493', GoBack: '1' })] },
        7,
        ntpcIndex,
      ),
      f = b.fixes[0]!;
    expect(b.source).toBe('ntpc');
    expect(f).toMatchObject({ vehicle: 'ntpc:058-U7', source: 'ntpc', routeId: 'ntpc:R16849', pathId: 'ntpc:P168493', dir: 1 });
    expect(toBatch({ BusInfo: [row({ BusID: '058-U7' })] }, 0, index).fixes[0]!.vehicle).toBe('tpe:058-U7');
  });
  it('drops the odd rows seen in the real feed (GoBack 2 and blank) and keeps unknown branches as raw GPS', () => {
    const b = toBatchNtpc(
      {
        BusInfo: [
          row({ GoBack: '2' }),
          row({ GoBack: '' }),
          row({ BusID: 'z', RouteID: '999999' }),
          row({ BusID: 'ok', RouteID: '105110' }),
        ],
      },
      0,
      ntpcIndex,
    );
    expect(b.fixes.map(f => f.vehicle)).toEqual(['ntpc:z', 'ntpc:ok']);
    expect(b.dropped).toMatchObject({ direction: 2, unmappedRoute: 1 });
  });
  it("does not resolve a branch through the OTHER city's map", () => {
    const both = mergeIndexes(index, ntpcIndex);
    expect(resolveNtpc(both, 111520)).toBeNull(); // a Taipei branch id means nothing in New Taipei
    expect(resolveNtpc(both, 105110)).toBe('ntpc:R10511');
    expect(resolveRoute(both, 105110)).toBeNull();
  });
});
describe('missingPathSources', () => {
  it('names the cities whose branch map is absent, so live buses can wait for the refresh', () => {
    expect(missingPathSources({ sources: ['tpe', 'ntpc'], routeIdByPath: { 'tpe:P1': 'tpe:R1' } })).toEqual(['ntpc']);
    expect(missingPathSources({ sources: ['tpe', 'ntpc'], routeIdByPath: { 'tpe:P1': 'tpe:R1', 'ntpc:P2': 'ntpc:R2' } })).toEqual([]);
    expect(missingPathSources({ sources: ['tpe'] })).toEqual(['tpe']);
    expect(missingPathSources({})).toEqual(['tpe']);
  });
});

describe('sourcesServing', () => {
  const idx = {
    visitsByLocation: {
      A: [{ routeId: 'tpe:R1' }],
      B: [{ routeId: 'ntpc:R2' }],
      C: [{ routeId: 'tpe:R1' }, { routeId: 'ntpc:R9' }],
      D: [],
    },
  } as any;
  it('names only the cities whose routes visit the stop, so a one-city stop polls one feed', () => {
    expect(sourcesServing(idx, ['A'])).toEqual(['tpe']);
    expect(sourcesServing(idx, ['B'])).toEqual(['ntpc']);
    expect(sourcesServing(idx, ['A', 'B']).sort()).toEqual(['ntpc', 'tpe']);
    expect(sourcesServing(idx, ['C']).sort()).toEqual(['ntpc', 'tpe']);
  });
  it('is empty for a stop no route visits or one the index does not know', () => {
    expect(sourcesServing(idx, ['D'])).toEqual([]);
    expect(sourcesServing(idx, ['Z'])).toEqual([]);
  });
});

describe('fetchTpeBatch / fetchNtpcBatch: the container read (`?fixture` passes the bundled empty feeds)', () => {
  const EMPTY = readFileSync(new URL('../fixtures/blobbus/GetBusData.gz', import.meta.url));
  const idx = { routes: {}, routeIdByPath: {} } as never;
  afterEach(() => vi.unstubAllGlobals());

  it('reads the live blob by default and the given container when asked', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string) => (urls.push(u), new Response(EMPTY))),
    );
    await fetchTpeBatch(idx);
    await fetchNtpcBatch(idx);
    const tpe = await fetchTpeBatch(idx, undefined, '/fixtures/blobbus');
    await fetchNtpcBatch(idx, undefined, '/fixtures/ntpcbus');
    expect(urls).toEqual([
      `${BASE}/GetBusData.gz`,
      `${NTPC_BLOB}/GetBusData.gz`,
      '/fixtures/blobbus/GetBusData.gz',
      '/fixtures/ntpcbus/GetBusData.gz',
    ]);
    expect(tpe.fixes).toEqual([]);
  });

  it('the bundled feeds are one empty batch in the live format', () => {
    expect(JSON.parse(gunzipSync(EMPTY).toString())).toEqual({ EssentialInfo: { UpdateTime: '' }, BusInfo: [] });
    for (const f of ['blobbus/GetBusEvent.gz', 'ntpcbus/GetBusData.gz', 'ntpcbus/GetBusEvent.gz'])
      expect(readFileSync(new URL(`../fixtures/${f}`, import.meta.url))).toEqual(EMPTY);
  });
});

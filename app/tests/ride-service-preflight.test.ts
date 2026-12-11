import { describe, expect, it } from 'vitest';
import { rideServiceOrdersFromSnapshot, sameServicePaths, type PageOrder, type RideServiceSnapshot } from '../src/core/ride-service-order';
import {
  preflightRideService,
  RIDE_SERVICE_LIMITS,
  RidePageUnavailable,
  toStoredPage,
  type RideServiceIo,
  type StoredRidePage,
} from '../src/core/ride-service-preflight';
import { buildRouteDetail } from '../src/core/route-detail';
import type { RouteServicePaths } from '../src/core/types';
import { RideServiceOrders, type RideServiceOrdersDeps } from '../src/services/ride-service-orders';
import { MemoryKv, VirtualClock } from '../src/sim';
import { parseStatic, routeServicePaths, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';

const routeId = 'tpe:R11834';
const parent = '0100068800';
const regular = '0100068801';
const outbound = '0100068802';
const service = { parentPageId: parent, paths: { 'tpe:P11834': regular, 'tpe:P162545': outbound } };
const feed = <T>(BusInfo: T[]): Feed<T> => ({ EssentialInfo: { UpdateTime: '' }, BusInfo });
const stops = [1, 2, 3].map(id => ({ id: `${id}`, lon: 121 + id / 1000, lat: 25 }));
const page: PageOrder = [stops, [...stops].reverse()];
const outboundPage: PageOrder = [stops, null];
const NOW = Date.parse('2026-12-01T00:00:00Z');
const DAY = 24 * 3600_000;

const route = (row: (pathAttributeNId: string, i: number) => Partial<RawRoute> = () => ({})) => {
  const loc = feed<RawLoc>(stops.map((p, i) => ({ id: i + 1, name: `${i}`, lat: `${p.lat}`, lon: `${p.lon}`, bearing: '', address: '' })));
  const visits = feed<RawStop>(
    [stops, [...stops].reverse()].flatMap((sequence, direction) =>
      sequence.map((p, i) => ({
        Id: 100 * direction + i,
        routeId: 11834,
        nameZh: p.id,
        seqNo: i,
        goBack: `${direction}`,
        stopLocationId: Number(p.id),
      })),
    ),
  );
  const routes = feed<RawRoute>(
    [regular, outbound].map((pathAttributeNId, i) => ({
      Id: 11834,
      NId: parent,
      pathAttributeId: [11834, 162545][i],
      pathAttributeNId,
      providerName: '',
      nameZh: '688',
      departureZh: '甲',
      destinationZh: '丙',
      pathAttributeName: ['688', '688去程半'][i],
      ...row(pathAttributeNId, i),
    })),
  );
  const index = parseStatic(loc, visits, routes);
  index.builtAt = NOW - 2 * DAY; // older than the path-set lifetime: the preflight must refresh GetRoute
  return buildRouteDetail(index, routeId)!;
};

const bundleOf = (
  snapshot: string,
  paths = service,
  pages: Record<string, PageOrder> = { [parent]: page, [regular]: page, [outbound]: outboundPage },
) =>
  ({
    v: 1,
    snapshot,
    routes: { [routeId]: paths },
    pages: Object.fromEntries(Object.entries(pages).map(([id, order]) => [id, toStoredPage(order)])),
  }) satisfies RideServiceSnapshot;

function io(options: {
  paths?: 'live' | 'fail';
  live?: Record<string, PageOrder | 'network' | 'answered' | 'hang'>;
  cached?: Record<string, StoredRidePage>;
  bundle?: RideServiceSnapshot;
}): RideServiceIo & { stored: string[] } {
  const stored: string[] = [];
  return {
    stored,
    now: () => NOW,
    livePaths: async () => {
      if (options.paths === 'fail') throw new Error('offline');
      return { at: NOW, paths: { [routeId]: service } };
    },
    cachedPaths: async () => undefined,
    storePaths: () => {},
    livePage: async id => {
      const result = options.live?.[id] ?? 'network';
      if (result === 'hang') return new Promise(() => {});
      if (result === 'network') throw new Error('timeout');
      if (result === 'answered') throw new RidePageUnavailable('HTTP 500');
      return { at: NOW, order: result };
    },
    cachedPage: async id => options.cached?.[id],
    storePage: id => void stored.push(id),
    bundle: async () => options.bundle,
    // The deadline never passes unless a test says so.
    deadline: () => new Promise(() => {}),
  };
}

describe('ride service preflight tiers', () => {
  it('uses live pages and stores them for later preflights', async () => {
    const fake = io({ live: { [parent]: page, [regular]: page, [outbound]: outboundPage } });
    const { result, record } = await preflightRideService(route(), 0, fake);
    if ('reason' in result) throw new Error(result.reason);
    expect(result.sharedThrough).toBe(2);
    expect(result.evidence).toEqual({ tier: 'live', fetchedAt: NOW, parentPageId: parent, pageIds: [parent, regular, outbound] });
    expect(fake.stored.sort()).toEqual([parent, regular, outbound].sort());
    expect(record.paths.source).toBe('live');
  });

  it('falls back to a device cache younger than seven days and reports the oldest page time', async () => {
    const cached = { at: NOW - 3 * DAY, page: toStoredPage(page) };
    const fake = io({ live: { [parent]: page, [outbound]: outboundPage, [regular]: 'hang' }, cached: { [regular]: cached } });
    fake.deadline = () => new Promise(resolve => setTimeout(resolve, 5));
    const { result } = await preflightRideService(route(), 0, fake);
    if ('reason' in result) throw new Error(result.reason);
    expect(result.evidence).toMatchObject({ tier: 'cache', fetchedAt: NOW - 3 * DAY });
    const stale = io({ live: { [parent]: page, [outbound]: outboundPage }, cached: { [regular]: { ...cached, at: NOW - 8 * DAY } } });
    expect((await preflightRideService(route(), 0, stale)).result).toEqual({ reason: 'service-unavailable', detail: 'pages' });
  });

  it('uses the bundle only while its path set is identical and it is younger than 90 days', async () => {
    const fresh = bundleOf('2026-11-30T00:48:45.000Z');
    const { result } = await preflightRideService(route(), 0, io({ bundle: fresh }));
    if ('reason' in result) throw new Error(result.reason);
    expect(result.evidence).toMatchObject({ tier: 'bundle', snapshot: '2026-11-30T00:48:45.000Z' });
    // A changed branch list (another page for the same path) cannot be mixed with the current one.
    const changed = bundleOf('2026-11-30T00:48:45.000Z', {
      parentPageId: parent,
      paths: { ...service.paths, 'tpe:P162545': '0100068809' },
    });
    expect((await preflightRideService(route(), 0, io({ bundle: changed }))).result).toEqual({
      reason: 'service-unavailable',
      detail: 'pages',
    });
    const old = bundleOf(new Date(NOW - RIDE_SERVICE_LIMITS.bundleMaxAgeMs - DAY).toISOString());
    expect((await preflightRideService(route(), 0, io({ bundle: old }))).result).toEqual({
      reason: 'service-unavailable',
      detail: 'pages',
    });
  });

  it('takes the path set from the bundle when GetRoute is unreachable, and abstains without one', async () => {
    const fresh = bundleOf('2026-11-30T00:48:45.000Z');
    const { result, record } = await preflightRideService(route(), 1, io({ paths: 'fail', bundle: fresh }));
    expect(record.paths.source).toBe('bundle');
    expect(result).toMatchObject({ sharedThrough: 2, evidence: { tier: 'bundle' } });
    expect((await preflightRideService(route(), 1, io({ paths: 'fail' }))).result).toEqual({
      reason: 'service-unavailable',
      detail: 'paths',
    });
  });

  it('separates an official gap from a network failure', async () => {
    const answered = io({ live: { [parent]: page, [regular]: page, [outbound]: 'answered' } });
    expect((await preflightRideService(route(), 0, answered)).result).toEqual({ reason: 'service-incomplete', detail: 'page-unavailable' });
    const network = io({ live: { [parent]: page, [regular]: page, [outbound]: 'network' } });
    expect((await preflightRideService(route(), 0, network)).result).toEqual({ reason: 'service-unavailable', detail: 'pages' });
  });

  it('abstains without fetching pages when a branch has no usable page id', async () => {
    const fake = io({ live: { [parent]: page, [regular]: page, [outbound]: outboundPage } });
    fake.livePaths = async () => ({ at: NOW, paths: {} });
    let fetched = 0;
    fake.livePage = async () => {
      fetched++;
      throw new Error('unexpected');
    };
    expect((await preflightRideService(route(), 0, fake)).result).toEqual({ reason: 'service-incomplete', detail: 'missing-page-id' });
    expect(fetched).toBe(0);
  });

  it('abstains on a scheduled-layer route (not a city feed) without fetching', async () => {
    const fake = io({ live: { [parent]: page, [regular]: page, [outbound]: outboundPage } });
    let fetched = 0;
    fake.livePaths = async () => {
      fetched++;
      return { at: NOW, paths: {} };
    };
    expect((await preflightRideService({ ...route(), routeId: 'aaa:R1' }, 0, fake)).result).toEqual({
      reason: 'service-incomplete',
      detail: 'missing-page-id',
    });
    expect(fetched).toBe(0);
  });
});

describe('service page ids and snapshots', () => {
  it('accepts letter-bearing page ids and drops a route with a missing id', () => {
    const rows = (ids: (string | null)[]) =>
      ids.map((pathAttributeNId, i) => ({
        Id: 15200,
        NId: '0152000B00',
        pathAttributeId: 1520 + i,
        pathAttributeNId,
        providerName: '',
        nameZh: '內科快線1',
        departureZh: '',
        destinationZh: '',
      })) as unknown as RawRoute[];
    expect(routeServicePaths(rows(['0152000B01', '0152000B02']), 'tpe')).toEqual({
      'tpe:R15200': { parentPageId: '0152000B00', paths: { 'tpe:P1520': '0152000B01', 'tpe:P1521': '0152000B02' } },
    });
    expect(routeServicePaths(rows(['0152000B01', null]), 'tpe')).toEqual({});
    expect(routeServicePaths(rows(['0152000b01', '0152000B02']), 'tpe')).toEqual({});
  });

  it('keeps official service names, trimmed, beside the page ids', () => {
    const rows = [
      {
        Id: 10821,
        NId: '0111000500',
        pathAttributeId: 10821,
        pathAttributeNId: '0111000501',
        pathAttributeName: ' 紅5 ',
        pathAttributeEname: 'R5 ',
      },
      { Id: 10821, NId: '0111000500', pathAttributeId: 158419, pathAttributeNId: '0111000502', pathAttributeName: '紅5往陽明山' },
      { Id: 10821, NId: '0111000500', pathAttributeId: 158420, pathAttributeNId: '0111000504', pathAttributeName: '  ' },
    ] as unknown as RawRoute[];
    expect(routeServicePaths(rows, 'tpe')).toEqual({
      'tpe:R10821': {
        parentPageId: '0111000500',
        paths: { 'tpe:P10821': '0111000501', 'tpe:P158419': '0111000502', 'tpe:P158420': '0111000504' },
        labels: { 'tpe:P10821': { zh: '紅5', en: 'R5' }, 'tpe:P158419': { zh: '紅5往陽明山', en: '' } },
      },
    });
    // Names are presentation: a stored page set with or without them is the same path set.
    const { labels: _labels, ...bare } = routeServicePaths(rows, 'tpe')['tpe:R10821']!;
    expect(sameServicePaths(routeServicePaths(rows, 'tpe')['tpe:R10821'], bare)).toBe(true);
  });

  it('reads exact pages from a snapshot and never substitutes a missing one', () => {
    const snapshot = bundleOf('2026-11-30T00:48:45.000Z');
    expect(rideServiceOrdersFromSnapshot(snapshot, [parent, regular])).toEqual({ [parent]: page, [regular]: page });
    expect(rideServiceOrdersFromSnapshot(snapshot, [parent, '0100068809'])).toBeUndefined();
    expect(rideServiceOrdersFromSnapshot(snapshot, ['constructor'])).toBeUndefined();
    const malformed = { ...snapshot, pages: { ...snapshot.pages, [regular]: { go: [['x', 121, 25]], back: null } } } as RideServiceSnapshot;
    expect(rideServiceOrdersFromSnapshot(malformed, [regular])).toBeUndefined();
  });

  it('compares path sets exactly', () => {
    expect(sameServicePaths(service, { parentPageId: parent, paths: { 'tpe:P162545': outbound, 'tpe:P11834': regular } })).toBe(true);
    expect(sameServicePaths(service, { parentPageId: parent, paths: { 'tpe:P11834': regular } })).toBe(false);
    expect(sameServicePaths(service, { parentPageId: '0100068899', paths: service.paths })).toBe(false);
    expect(sameServicePaths(service, undefined)).toBe(false);
  });
});

/** An eBus service page as the server sends it (core/ride-service-order `parseRideServiceOrder` reads the embedded JSON). */
const pageHtml = (id: string, [go, back]: PageOrder) => {
  const dir = (order: PageOrder[number]) => order?.map(stop => ({ UniStopId: stop.id, Longitude: stop.lon, Latitude: stop.lat })) ?? null;
  return `<script>var routeJsonString = JSON.stringify(${JSON.stringify({ UniRouteId: id, GoDirStops: dir(go), BackDirStops: dir(back) })});</script>`;
};

describe('RideServiceOrders (services/ride-service-orders)', () => {
  function orders(pages: Record<string, PageOrder | number> = { [parent]: page, [regular]: page, [outbound]: outboundPage }) {
    const clock = new VirtualClock(NOW);
    const kv = new MemoryKv();
    const calls = { paths: 0, pages: [] as string[], bundle: 0, records: 0 };
    const deps: RideServiceOrdersDeps = {
      clock,
      scheduler: clock,
      kv,
      routePaths: async () => (calls.paths++, { [routeId]: service }),
      page: async id => {
        calls.pages.push(id);
        const answer = pages[id];
        return typeof answer === 'number' || !answer ? { status: answer ?? 404, data: '' } : { status: 200, data: pageHtml(id, answer) };
      },
      bundle: async () => {
        calls.bundle++;
        throw new Error('missing');
      },
      record: () => void calls.records++,
    };
    return { service: new RideServiceOrders(deps), deps, clock, kv, calls };
  }

  it('reads live pages, stores them, and reuses its downloads for ten minutes', async () => {
    const { service: s, clock, kv, calls } = orders();
    const result = await s.resolve(route(), 0);
    expect(result).toMatchObject({ sharedThrough: 2, evidence: { tier: 'live', fetchedAt: NOW } });
    expect(calls).toMatchObject({ paths: 1, bundle: 0, records: 1 });
    expect(calls.pages.sort()).toEqual([parent, regular, outbound].sort());
    expect([...kv.data.keys()].sort()).toEqual(
      ['ride-service:paths:tpe', ...[parent, regular, outbound].map(id => `ride-service:page:${id}`)].sort(),
    );
    await s.resolve(route(), 0);
    expect(calls.paths).toBe(1);
    expect(calls.pages).toHaveLength(3);
    clock.advance(10 * 60_000);
    await s.resolve(route(), 0);
    expect(calls.paths).toBe(2);
    expect(calls.pages).toHaveLength(6);
  });

  it('forgets a page the server had no usable answer for, and a bundle that failed to load', async () => {
    const { service: s, calls } = orders({ [parent]: page, [regular]: page, [outbound]: 500 });
    const asked = () => calls.pages.filter(id => id === outbound).length;
    expect(await s.resolve(route(), 0)).toEqual({ reason: 'service-incomplete', detail: 'page-unavailable' });
    const first = { outbound: asked(), bundle: calls.bundle };
    expect(first.bundle).toBeGreaterThan(0);
    expect(await s.resolve(route(), 0)).toEqual({ reason: 'service-incomplete', detail: 'page-unavailable' });
    expect(asked()).toBe(2 * first.outbound);
    expect(calls.bundle).toBe(2 * first.bundle);
    expect(calls.pages.filter(id => id === regular)).toHaveLength(1);
  });

  it('asks GetRoute again at once after a failure, and keeps a good answer', async () => {
    const { service: s, deps, calls } = orders();
    const answer = deps.routePaths;
    let fail = true;
    deps.routePaths = (source, signal) => (fail ? (calls.paths++, Promise.reject(new Error('offline'))) : answer(source, signal));
    expect(await s.resolve(route(), 0)).toEqual({ reason: 'service-unavailable', detail: 'paths' });
    expect(calls.paths).toBe(1);
    fail = false;
    expect(await s.resolve(route(), 0)).toMatchObject({ evidence: { tier: 'live' } });
    expect(calls.paths).toBe(2);
    await s.resolve(route(), 0);
    expect(calls.paths).toBe(2);
  });

  it('remembers at most 96 service pages, forgetting the oldest first', async () => {
    const { service: s, deps, calls } = orders();
    // GetRoute's answer is remembered for ten minutes, so each preflight changes the route's page ids inside that remembered answer.
    const answer: Record<string, RouteServicePaths> = {};
    deps.routePaths = async () => answer;
    deps.page = async id => (calls.pages.push(id), { status: 200, data: pageHtml(id, page) });
    const ids = (n: number) => ({
      parentPageId: `A${String(n).padStart(9, '0')}`,
      paths: { 'tpe:P11834': `B${String(n).padStart(9, '0')}` },
    });
    const preflight = (n: number) => ((answer[routeId] = ids(n)), s.resolve(route(), 0));
    for (let n = 0; n < 49; n++) await preflight(n); // 98 pages
    expect(calls.pages).toHaveLength(98);
    await preflight(48);
    expect(calls.pages).toHaveLength(98);
    await preflight(0);
    expect(calls.pages.slice(98).sort()).toEqual([ids(0).parentPageId, ids(0).paths['tpe:P11834']].sort());
  });

  it('gives up on GetRoute after ten seconds', async () => {
    const { service: s, deps, clock } = orders();
    let signal: AbortSignal | undefined;
    deps.routePaths = (_source, abort) =>
      new Promise((_, reject) => {
        signal = abort;
        abort.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const pending = s.resolve(route(), 0);
    await clock.advanceAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await clock.advanceAsync(1);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({ reason: 'service-unavailable', detail: 'paths' });
  });
});

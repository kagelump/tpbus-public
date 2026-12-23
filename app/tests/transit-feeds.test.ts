// The transit feeds registry (data/transit-feeds.ts) and the pure index builder (data/static-index.ts), step 4.2: what each feed downloads
// and returns, and that a provider over in-memory feeds needs no network (the shape a replayed session takes, step 4.7).
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NTPC_BLOB, TAIPEI_BLOB } from '../src/config';
import { FixtureProvider, TaipeiProvider } from '../src/data/providers';
import { repairEnglishNames } from '../src/data/english-names';
import { mergeIndexes, parseNtpcStatic } from '../src/data/ntpc';
import { mergeSources, sourceIndex, type StaticTables } from '../src/data/static-index';
import { parseStatic, parseTaipeiTime, type Feed, type RawEta, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import type { StaticIndex } from '../src/core/types';
import { createTransitFeeds, FEED_HOSTS, fixtureFeeds, liveFeeds, type SourceFeeds } from '../src/data/transit-feeds';
import { VirtualClock } from '../src/sim';

const fx = <T>(n: string): T => JSON.parse(readFileSync(new URL(`../public/fixtures/${n}.json`, import.meta.url), 'utf8')) as T;
const feed = <T>(rows: T[], updated = '2026/11/30 10:00:00'): Feed<T> => ({ EssentialInfo: { UpdateTime: updated }, BusInfo: rows });
const taipeiTables = (): StaticTables => ({ loc: fx('GetStopLocation'), stop: fx('GetStop'), route: fx('GetRoute') });
/** A small New Taipei network that passes the completeness check: two routes, each with stops. */
const ntpcTables = (): StaticTables => ({
  route: feed<RawRoute>([
    { Id: 18119, providerName: 'p', nameZh: '967', departureZh: '板橋', destinationZh: '台北' },
    { Id: 18128, providerName: 'p', nameZh: '967直', departureZh: '板橋', destinationZh: '台北' },
  ]),
  stop: feed<RawStop>(
    [18119, 18128].flatMap(routeId =>
      [0, 1].map(seqNo => ({
        Id: routeId * 10 + seqNo,
        routeId,
        nameZh: `站${seqNo}`,
        seqNo,
        goBack: '0',
        stopLocationId: 900 + seqNo,
        latitude: String(25 + seqNo / 100),
        longitude: '121.5',
        address: '某路(向北)',
      })),
    ),
  ),
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A merged index as mergeSources returns it: with the feeds' faulty English names repaired (data/english-names.ts). */
const repaired = (ix: StaticIndex): StaticIndex => (repairEnglishNames(ix), ix);

describe('createTransitFeeds', () => {
  const src = (id: 'tpe' | 'ntpc'): SourceFeeds => ({
    id,
    static: { fetch: () => Promise.reject(new Error('unused')) },
    eta: { fetch: () => Promise.reject(new Error('unused')) },
  });
  it('lists the sources in registration order and finds each by id', () => {
    const f = createTransitFeeds([src('ntpc'), src('tpe')], { simulated: false });
    expect(f.all().map(s => s.id)).toEqual(['ntpc', 'tpe']);
    expect(f.get('tpe')?.id).toBe('tpe');
    expect(f.simulated).toBe(false);
    expect(createTransitFeeds([src('tpe')], { simulated: true }).get('ntpc')).toBeUndefined();
  });
  it('refuses a source registered twice', () => {
    expect(() => createTransitFeeds([src('tpe'), src('tpe')], { simulated: false })).toThrow(/twice/);
  });
});

describe('liveFeeds', () => {
  const serve = (body: (url: string) => Response) => {
    const f = vi.fn(async (u: string | URL) => body(String(u)));
    vi.stubGlobal('fetch', f);
    return () => f.mock.calls.map(c => String(c[0])).sort();
  };
  it('reads both cities from the blob host, Taipei first', () => {
    expect(FEED_HOSTS).toEqual({ tpe: TAIPEI_BLOB, ntpc: NTPC_BLOB });
    const f = liveFeeds();
    expect(f.simulated).toBe(false);
    expect(f.all().map(s => s.id)).toEqual(['tpe', 'ntpc']);
  });
  it("Taipei's static feed downloads its three tables (gzip without Content-Encoding) and returns them as published", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const t = taipeiTables();
    const urls = serve(
      u => new Response(gzipSync(JSON.stringify(u.includes('GetStopLocation') ? t.loc : u.includes('GetStop.') ? t.stop : t.route))),
    );
    const s = await liveFeeds().get('tpe')!.static.fetch();
    expect(urls()).toEqual([`${TAIPEI_BLOB}/GetRoute.gz`, `${TAIPEI_BLOB}/GetStop.gz`, `${TAIPEI_BLOB}/GetStopLocation.gz`]);
    expect(s).toEqual({ source: 'tpe', body: t, receivedAt: 1_800_000_000_000 });
  });
  it("New Taipei's static feed downloads GetRoute and GetStop only, and rejects a payload without rows", async () => {
    const t = ntpcTables();
    const urls = serve(u => new Response(JSON.stringify(u.endsWith('GetRoute.gz') ? t.route : t.stop)));
    const s = await liveFeeds().get('ntpc')!.static.fetch();
    expect(urls()).toEqual([`${NTPC_BLOB}/GetRoute.gz`, `${NTPC_BLOB}/GetStop.gz`]);
    expect(s.body).toEqual({ route: t.route, stop: t.stop });
    serve(u => new Response(JSON.stringify(u.endsWith('GetRoute.gz') ? t.route : { BusInfo: 'x' })));
    await expect(liveFeeds().get('ntpc')!.static.fetch()).rejects.toThrow('New Taipei GetStop: unexpected payload');
  });
  it('an ETA feed returns the body unjudged with its receipt time, from the hosts it was given', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const eta = feed<RawEta>([{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }], 'garbage');
    const urls = serve(() => new Response(gzipSync(JSON.stringify(eta))));
    const f = liveFeeds({ tpe: 'https://a.test/t', ntpc: 'https://a.test/n' });
    expect(await f.get('ntpc')!.eta.fetch()).toEqual({ source: 'ntpc', body: eta, receivedAt: 1_800_000_000_000 });
    await f.get('tpe')!.eta.fetch();
    expect(urls()).toEqual(['https://a.test/n/GetEstimateTime.gz', 'https://a.test/t/GetEstimateTime.gz']);
  });
  it("the bus GPS and stop-event feeds read each city's container, stamped at receipt (step 4.7)", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const urls = serve(() => new Response(gzipSync(JSON.stringify({ BusInfo: [] }))));
    const f = liveFeeds({ tpe: 'https://a.test/t', ntpc: 'https://a.test/n' });
    expect(await f.get('tpe')!.gps!.fetch()).toEqual({ source: 'tpe', body: { BusInfo: [] }, receivedAt: 1_800_000_000_000 });
    await f.get('ntpc')!.gps!.fetch();
    await f.get('tpe')!.events!.fetch();
    await f.get('ntpc')!.events!.fetch();
    expect(urls()).toEqual([
      'https://a.test/n/GetBusData.gz',
      'https://a.test/n/GetBusEvent.gz',
      'https://a.test/t/GetBusData.gz',
      'https://a.test/t/GetBusEvent.gz',
    ]);
  });
  it('a failed download rejects', async () => {
    serve(() => new Response('x', { status: 503 }));
    await expect(liveFeeds().get('tpe')!.eta.fetch()).rejects.toThrow(/503/);
  });
});

describe('fixtureFeeds', () => {
  it('serves Taipei only, simulated, from fixtures/ next to the seed, each ETA stamped at receipt', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: URL) => {
        urls.push(u.href);
        return new Response(readFileSync(new URL(`../public/fixtures/${u.pathname.split('/').pop()}`, import.meta.url)));
      }),
    );
    const f = fixtureFeeds('http://app.test/base/seed-static.json.gz');
    expect(f.simulated).toBe(true);
    expect(f.all().map(s => s.id)).toEqual(['tpe']);
    const s = await f.get('tpe')!.static.fetch();
    expect(urls).toEqual([
      'http://app.test/base/fixtures/GetStopLocation.json',
      'http://app.test/base/fixtures/GetStop.json',
      'http://app.test/base/fixtures/GetRoute.json',
    ]);
    expect(s.body).toEqual(taipeiTables());
    vi.setSystemTime(1_800_000_030_000);
    expect(await f.get('tpe')!.eta.fetch()).toEqual({ source: 'tpe', body: fx('GetEstimateTime'), receivedAt: 1_800_000_030_000 });
  });

  it("stamps each ETA download with the clock it is given (DataCore's), not the device's", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: URL) => new Response(readFileSync(new URL(`../public/fixtures/${u.pathname.split('/').pop()}`, import.meta.url)))),
    );
    const clock = new VirtualClock(Date.UTC(2026, 0, 5, 1, 0, 0));
    const f = fixtureFeeds('http://app.test/seed-static.json.gz', () => clock.now());
    expect((await f.get('tpe')!.eta.fetch()).receivedAt).toBe(clock.now());
    clock.advance(30_000);
    expect((await f.get('tpe')!.eta.fetch()).receivedAt).toBe(Date.UTC(2026, 0, 5, 1, 0, 30));
  });

  it('rejects a missing fixture file with its name and HTTP status, like a live feed (not a JSON parse error)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<!doctype html>', { status: 404 })),
    );
    const f = fixtureFeeds('http://app.test/seed-static.json.gz');
    await expect(f.get('tpe')!.static.fetch()).rejects.toThrow(/fixture GetStopLocation: HTTP 404/);
    await expect(f.get('tpe')!.eta.fetch()).rejects.toThrow(/fixture GetEstimateTime: HTTP 404/);
  });
});

describe('static-index (pure builder)', () => {
  it("builds each source's index in its namespace, the same as its parser", () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const t = taipeiTables(),
      n = ntpcTables();
    expect(sourceIndex('tpe', t)).toEqual(parseStatic(t.loc!, t.stop, t.route));
    expect(sourceIndex('ntpc', n)).toEqual(parseNtpcStatic(n.route.BusInfo, n.stop.BusInfo));
    expect(sourceIndex('ntpc', n).sources).toEqual(['ntpc']);
  });
  it('refuses Taipei tables without a location table, and incomplete New Taipei tables', () => {
    expect(() => sourceIndex('tpe', { route: feed([]), stop: feed([]) })).toThrow(/no location table/);
    expect(() => sourceIndex('ntpc', { route: ntpcTables().route, stop: feed([]) })).toThrow(/incomplete/);
  });
  it('merges an additive source into the required one, or keeps the required one alone', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const tpe = sourceIndex('tpe', taipeiTables()),
      ntpc = sourceIndex('ntpc', ntpcTables());
    expect(mergeSources(tpe, ntpc)).toEqual(repaired(mergeIndexes(tpe, ntpc)));
    expect(mergeSources(tpe, null)).toEqual(repaired(structuredClone(tpe))); // a copy: same-kerb records fold into it (data/same-kerb.ts), never into the input
  });
});

describe('providers over in-memory feeds (no network)', () => {
  const T = parseTaipeiTime('2026/11/15 10:58:30');
  const memory = (tables: StaticTables, eta: Feed<RawEta>, calls: string[], id: 'tpe' | 'ntpc'): SourceFeeds => ({
    id,
    static: {
      fetch: async () => {
        calls.push(`${id} static`);
        return { source: id, body: tables, receivedAt: T };
      },
    },
    eta: {
      fetch: async () => {
        calls.push(`${id} eta`);
        return { source: id, body: eta, receivedAt: T };
      },
    },
  });
  it('TaipeiProvider builds the two-city index and polls each city once, from whatever feeds it is given', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T });
    vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')));
    const calls: string[] = [];
    const tpeEta = feed<RawEta>([{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }], '2026/11/15 10:58:25');
    const ntpcEta = feed<RawEta>([{ RouteID: 18119, StopID: 181190, EstimateTime: '120', GoBack: '0' }], '2026/11/15 10:58:20');
    const p = new TaipeiProvider(
      createTransitFeeds([memory(taipeiTables(), tpeEta, calls, 'tpe'), memory(ntpcTables(), ntpcEta, calls, 'ntpc')], {
        simulated: false,
      }),
    );
    const ix = await p.loadStatic();
    expect(ix.sources).toEqual(['tpe', 'ntpc']);
    expect(ix).toEqual(repaired(mergeIndexes(sourceIndex('tpe', taipeiTables()), sourceIndex('ntpc', ntpcTables()))));
    const ntpcSide = Object.keys(ix.visitsByLocation).find(id => ix.visitsByLocation[id]!.some(v => v.routeId === 'ntpc:R18119'))!;
    const r = await p.fetchArrivals(ix, [ntpcSide]);
    expect(r.arrivals.some(a => a.routeId === 'ntpc:R18119' && a.etaSeconds === 120)).toBe(true);
    expect(calls).toEqual(['ntpc static', 'tpe static', 'ntpc eta']); // a New Taipei-only side polls New Taipei only
  });
  it("TaipeiProvider judges its arrivals on the clock it is given (DataCore's), not the device's", async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')));
    const clock = new VirtualClock(T); // the device's Date is months away; nothing here fakes it
    const tpeEta = feed<RawEta>([{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }], '2026/11/15 10:58:25');
    // A near-term estimate (≤ 60 s) carries an expiry, which is judged against the provider's clock.
    const ntpcEta = feed<RawEta>([{ RouteID: 18119, StopID: 181190, EstimateTime: '45', GoBack: '0' }], '2026/11/15 10:58:20');
    const p = new TaipeiProvider(
      createTransitFeeds([memory(taipeiTables(), tpeEta, [], 'tpe'), memory(ntpcTables(), ntpcEta, [], 'ntpc')], { simulated: false }),
      { now: () => clock.now(), after: (ms, fn) => clock.after(ms, fn) },
    );
    const ix = await p.loadStatic();
    const ntpcSide = Object.keys(ix.visitsByLocation).find(id => ix.visitsByLocation[id]!.some(v => v.routeId === 'ntpc:R18119'))!;
    const r = await p.fetchArrivals(ix, [ntpcSide]);
    expect(r.arrivals.find(a => a.routeId === 'ntpc:R18119')).toMatchObject({ etaSeconds: 45 });
  });
  it('TaipeiProvider moves the stop pins the shipped fixes name, and only while the feed still has the coordinate they correct', async () => {
    const plain = sourceIndex('tpe', taipeiTables()),
      [id, l] = Object.entries(plain.locations)[0]!;
    const fixes = [
      { id, from: [l.lon, l.lat] as [number, number], to: [l.lon + 0.0001, l.lat] as [number, number] },
      { id: 'tpe:L404', from: [0, 0] as [number, number], to: [1, 1] as [number, number] },
    ];
    const p = new TaipeiProvider(createTransitFeeds([memory(taipeiTables(), feed([]), [], 'tpe')], { simulated: false }), {
      pinFixes: async () => fixes,
    });
    const ix = await p.loadStatic();
    expect(ix.locations[id]).toEqual({ ...l, lon: l.lon + 0.0001 });
    expect(ix.locations['tpe:L404']).toBeUndefined();
    const stale = new TaipeiProvider(createTransitFeeds([memory(taipeiTables(), feed([]), [], 'tpe')], { simulated: false }), {
      pinFixes: async () => [{ ...fixes[0]!, from: [l.lon + 1, l.lat] as [number, number] }],
    });
    expect((await stale.loadStatic()).locations[id]).toEqual(l);
  });
  it('TaipeiProvider over Taipei-only feeds serves Taipei alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T });
    const calls: string[] = [];
    const p = new TaipeiProvider(createTransitFeeds([memory(taipeiTables(), feed([]), calls, 'tpe')], { simulated: false }));
    const ix = await p.loadStatic();
    expect(ix.sources).toEqual(['tpe']);
    p.connectionRestored(); // no New Taipei gate to clear
    expect(calls).toEqual(['tpe static']);
    expect(() => new TaipeiProvider(createTransitFeeds([], { simulated: false }))).toThrow(/no Taipei source/);
  });
  it('FixtureProvider takes its source clock from each ETA receipt', async () => {
    const calls: string[] = [];
    const p = new FixtureProvider(createTransitFeeds([memory(taipeiTables(), fx('GetEstimateTime'), calls, 'tpe')], { simulated: true }));
    expect(await p.fetchFeed()).toMatchObject({ sourceUpdatedAt: T });
    expect(() => new FixtureProvider(createTransitFeeds([], { simulated: true }))).toThrow(/no Taipei source/);
  });
  it('neither provider mislabels its feeds: results from simulated feeds say so, and fixture results never come from live ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T });
    const one = (simulated: boolean) =>
      createTransitFeeds(
        [
          memory(
            taipeiTables(),
            feed<RawEta>([{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }], '2026/11/15 10:58:25'),
            [],
            'tpe',
          ),
        ],
        { simulated },
      );
    // A recorded session (step 4.7) runs on the live provider's rules, labelled simulated, as every result built from it is.
    for (const simulated of [true, false]) {
      const p = new TaipeiProvider(one(simulated)),
        ix = await p.loadStatic();
      expect(p.simulated).toBe(simulated);
      expect((await p.fetchArrivals(ix, Object.keys(ix.visitsByLocation))).simulated).toBe(simulated);
    }
    expect(() => new FixtureProvider(one(false))).toThrow(/live feeds/);
    expect(() => new FixtureProvider(liveFeeds())).toThrow(/live feeds/);
  });
});

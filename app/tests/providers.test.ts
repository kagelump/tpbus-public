// The two TransitProvider implementations' own contracts (#388): FixtureProvider (offline ?fixture data, always simulated) and
// TaipeiProvider.connectionRestored (#35 D5: back online clears both cities' ETA backoff). The registry (#374) must keep both.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE, FixtureProvider, NTPC_BLOB, TaipeiProvider } from '../src/data/providers';
import { parseStatic, parseTaipeiTime, type Feed, type RawEta } from '../src/data/taipei-parse';
import { BackoffError } from '../src/data/eta-gate';
import { createTransitFeeds } from '../src/data/transit-feeds';

const fx = <T>(n: string): T => JSON.parse(readFileSync(new URL(`../public/fixtures/${n}.json`, import.meta.url), 'utf8')) as T;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('FixtureProvider', () => {
  const make = (eta: () => Promise<Feed<RawEta>>) => {
    const load = vi.fn(async () => ({ loc: fx<never>('GetStopLocation'), stop: fx<never>('GetStop'), route: fx<never>('GetRoute') }));
    const feeds = createTransitFeeds(
      [
        {
          id: 'tpe',
          static: { fetch: async () => ({ source: 'tpe', body: await load(), receivedAt: Date.now() }) },
          eta: { fetch: async () => ({ source: 'tpe', body: await eta(), receivedAt: Date.now() }) },
        },
      ],
      { simulated: true },
    );
    return { p: new FixtureProvider(feeds), load };
  };
  it('says it is simulated, everywhere it is asked', () => {
    const { p } = make(async () => fx('GetEstimateTime'));
    expect({ id: p.id, simulated: p.simulated, coverage: p.coverage, attribution: p.attribution }).toEqual({
      id: 'fixture',
      simulated: true,
      coverage: '信義敦化周邊（模擬資料）',
      attribution: '模擬資料，非即時',
    });
  });
  it('builds a Taipei-only index from the fixture feeds, the same as parsing them directly', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const { p, load } = make(async () => fx('GetEstimateTime'));
    const ix = await p.loadStatic();
    expect(load).toHaveBeenCalledTimes(1);
    expect(ix).toEqual(parseStatic(fx('GetStopLocation'), fx('GetStop'), fx('GetRoute')));
    expect(Object.keys(ix.locations).every(id => id.startsWith('tpe:'))).toBe(true);
  });
  it('stamps each ETA download with the device clock, and keeps that stamp when the download is reused', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const eta = vi.fn(async () => fx<Feed<RawEta>>('GetEstimateTime'));
    const { p } = make(eta);
    const ix = await p.loadStatic();
    const feed = await p.fetchFeed();
    expect(feed.sourceUpdatedAt).toBe(1_800_000_000_000);
    const loc = Object.keys(ix.visitsByLocation).find(id => ix.visitsByLocation[id]!.length > 1)!;
    vi.setSystemTime(1_800_000_030_000);
    const r = p.arrivalsFrom(ix, [loc], feed);
    expect(r).toMatchObject({ provider: 'fixture', simulated: true, sourceUpdatedAt: 1_800_000_000_000 });
    expect(r.arrivals.length).toBe(ix.visitsByLocation[loc]!.length);
    expect(r.arrivals.every(a => a.locationId === loc)).toBe(true);
    const fresh = await p.fetchArrivals(ix, [loc]);
    expect(eta).toHaveBeenCalledTimes(2);
    expect(fresh).toMatchObject({ simulated: true, sourceUpdatedAt: 1_800_000_030_000 });
  });
  it('a route scope keeps only that route direction', async () => {
    const { p } = make(async () => fx('GetEstimateTime'));
    const ix = await p.loadStatic();
    const loc = Object.keys(ix.visitsByLocation).find(id => new Set(ix.visitsByLocation[id]!.map(v => v.routeId)).size > 1)!;
    const v = ix.visitsByLocation[loc]![0]!;
    const r = p.arrivalsFrom(ix, [loc], await p.fetchFeed(), { routeId: v.routeId, direction: v.direction });
    expect(r.arrivals.length).toBeGreaterThan(0);
    expect(r.arrivals.every(a => a.routeId === v.routeId && a.direction === v.direction)).toBe(true);
  });
});

describe('TaipeiProvider on a given clock (step 4.8)', () => {
  it("its gates' reuse window and backoff count on the clock it is given, not the device's", async () => {
    let now = parseTaipeiTime('2026/11/15 10:58:30');
    let up = false,
      downloads = 0;
    const body = {
      EssentialInfo: { UpdateTime: '2026/11/15 10:58:25' },
      BusInfo: [{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }],
    };
    const feed = {
      fetch: async () => {
        downloads++;
        if (!up) throw new TypeError('Failed to fetch');
        return { source: 'tpe' as const, body, receivedAt: now };
      },
    };
    const p = new TaipeiProvider(createTransitFeeds([{ id: 'tpe', static: feed as never, eta: feed }], { simulated: true }), {
      now: () => now,
    });
    const failed = (await p.fetchFeed().catch((e: BackoffError) => e)) as BackoffError;
    expect(failed).toBeInstanceOf(BackoffError);
    up = true;
    now += failed.retryAfterMs - 1;
    await expect(p.fetchFeed()).rejects.toBeInstanceOf(BackoffError); // a millisecond early on the given clock: no download
    expect(downloads).toBe(1);
    now += 1;
    await p.fetchFeed();
    expect(downloads).toBe(2);
    expect((await p.fetchFeed()).tpe?.BusInfo).toHaveLength(1); // reused at once
    expect(downloads).toBe(2);
  });
});

describe('TaipeiProvider.connectionRestored', () => {
  const T = parseTaipeiTime('2026/11/15 10:58:30');
  const tpeEta = {
    EssentialInfo: { UpdateTime: '2026/11/15 10:58:25' },
    BusInfo: [{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }],
  };
  const ntpcEta = {
    EssentialInfo: { UpdateTime: '2026/11/15 10:58:20' },
    BusInfo: [{ RouteID: 1, StopID: 1, EstimateTime: '90', GoBack: '0' }],
  };
  function net() {
    const s = { up: false, tpe: 0, ntpc: 0 };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string) => {
        if (u === `${BASE}/GetEstimateTime.gz`) s.tpe++;
        else if (u === `${NTPC_BLOB}/GetEstimateTime.gz`) s.ntpc++;
        else throw new TypeError(`unexpected ${u}`);
        if (!s.up) throw new TypeError('Failed to fetch');
        return new Response(gzipSync(JSON.stringify(u.startsWith(BASE) ? tpeEta : ntpcEta)));
      }),
    );
    return s;
  }
  it('lets both cities download on the next poll instead of waiting out the backoff earned offline', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T });
    const s = net();
    const p = new TaipeiProvider();
    await expect(p.fetchFeed()).rejects.toBeInstanceOf(BackoffError); // both down: the poll fails
    expect([s.tpe, s.ntpc]).toEqual([1, 1]);
    s.up = true;
    await expect(p.fetchFeed()).rejects.toBeInstanceOf(BackoffError); // still backing off: no download
    expect([s.tpe, s.ntpc]).toEqual([1, 1]);
    p.connectionRestored();
    const feed = await p.fetchFeed();
    expect([s.tpe, s.ntpc]).toEqual([2, 2]);
    expect(feed.tpe?.BusInfo).toHaveLength(1);
    expect(feed.ntpc?.estimates.size).toBe(1);
  });
  it('keeps the failure count: a city still down after a reconnect backs off longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T });
    net();
    const p = new TaipeiProvider();
    const first = await p.fetchFeed().catch((e: BackoffError) => e);
    p.connectionRestored();
    const second = await p.fetchFeed().catch((e: BackoffError) => e);
    expect(first).toBeInstanceOf(BackoffError);
    expect(second).toBeInstanceOf(BackoffError);
    expect((second as BackoffError).retryAfterMs).toBe(2 * (first as BackoffError).retryAfterMs);
  });
});

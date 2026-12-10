// @vitest-environment happy-dom
// The live downloads behind services/ride-service-orders (platform/ride-service-orders.ts): each city's GetRoute feed read into
// its service paths, the eBus service page over CapacitorHttp, and the bundled snapshot. fetch and CapacitorHttp are stubbed; the
// service's caches and tiers are tested in ride-service-preflight.test.ts.
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RideServiceSnapshot } from '../src/core/ride-service-order';
import type { Feed, RawRoute } from '../src/data/taipei-parse';

const httpGet = vi.fn();
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { get: (options: unknown) => httpGet(options) } }));
const { liveRideServiceDownloads: live } = await import('../src/platform/ride-service-orders');
const { FEED_HOSTS } = await import('../src/data/transit-feeds');

const row = (Id: number, path: number, NId: string, pathAttributeNId: string, pathAttributeName = ''): RawRoute => ({
  Id,
  NId,
  pathAttributeId: path,
  pathAttributeNId,
  pathAttributeName,
  providerName: '',
  nameZh: '688',
  departureZh: '甲',
  destinationZh: '丙',
});
const getRoute: Feed<RawRoute> = {
  EssentialInfo: { UpdateTime: '' },
  BusInfo: [
    row(11834, 11834, '0100068800', '0100068801', ' 688 '),
    row(11834, 162545, '0100068800', '0100068802', '688去程半'),
    row(11835, 11835, 'not-an-id', '0100068803'), // no usable page id: left out
  ],
};
const fetched: { url: string; signal?: AbortSignal | null }[] = [];
const serve = (body: unknown, { gzip = true, status = 200 } = {}) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      fetched.push({ url, signal: init?.signal });
      const bytes = Buffer.from(JSON.stringify(body));
      // Taipei's blob serves gzip bytes with no Content-Encoding, so the client inflates them itself.
      return new Response(gzip ? gzipSync(bytes) : bytes, { status });
    }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  httpGet.mockReset();
  fetched.length = 0;
});

describe('live ride service downloads (platform/ride-service-orders)', () => {
  it("reads a city's GetRoute feed into its service paths, under that city's ids", async () => {
    serve(getRoute);
    const caller = new AbortController(),
      signal = caller.signal;
    expect(await live.routePaths('tpe', signal)).toEqual({
      'tpe:R11834': {
        parentPageId: '0100068800',
        paths: { 'tpe:P11834': '0100068801', 'tpe:P162545': '0100068802' },
        labels: { 'tpe:P11834': { zh: '688', en: '' }, 'tpe:P162545': { zh: '688去程半', en: '' } },
      },
    });
    expect(fetched.map(f => f.url)).toEqual([`${FEED_HOSTS.tpe}/GetRoute.gz`]);
    caller.abort(); // the caller's signal reaches the download
    expect(fetched[0]?.signal?.aborted).toBe(true);

    serve(getRoute);
    expect(Object.keys(await live.routePaths('ntpc', signal))).toEqual(['ntpc:R11834']);
    expect(fetched.at(-1)!.url).toBe(`${FEED_HOSTS.ntpc}/GetRoute.gz`);
  });

  it('rejects when the feed fails or the caller aborts', async () => {
    serve(getRoute, { status: 503 });
    await expect(live.routePaths('tpe', new AbortController().signal)).rejects.toThrow(/HTTP 503/);

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
      ),
    );
    const abort = new AbortController();
    const pending = live.routePaths('tpe', abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow(/aborted/);
  });

  it('asks eBus for one service page as text over CapacitorHttp (eBus allows no browser CORS), with the timeout', async () => {
    httpGet.mockResolvedValue({ status: 200, data: '<html></html>', headers: {}, url: '' });
    expect(await live.page('0100068801', 8000)).toMatchObject({ status: 200, data: '<html></html>' });
    expect(httpGet).toHaveBeenCalledWith({
      url: 'https://ebus.gov.taipei/Route/StopsOfRoute',
      params: { routeid: '0100068801' },
      connectTimeout: 8000,
      readTimeout: 8000,
      responseType: 'text',
    });
  });

  it('loads the bundled snapshot from the app, gzipped or already inflated', async () => {
    const snapshot: RideServiceSnapshot = { v: 1, snapshot: '2026-12-01', routes: {}, pages: {} };
    serve(snapshot);
    expect(await live.bundle()).toEqual(snapshot);
    expect(fetched.map(f => f.url)).toEqual(['/geo/service-orders.json.gz']);
    serve(snapshot, { gzip: false });
    expect(await live.bundle()).toEqual(snapshot);
    serve('', { status: 404 });
    await expect(live.bundle()).rejects.toThrow(/HTTP 404/);
  });
});

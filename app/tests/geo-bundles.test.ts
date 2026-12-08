// services/geo-bundles (step 4.1): each test makes its own GeoBundles, so nothing is cached between tests (no module reset, no global
// fetch stub). The lane and road-shape cases moved here from lanes.test.ts and routeshapes-load.test.ts with their loaders.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { GeoBundles, MAX_LANE_SHARDS, timeoutSignal, type GeoBundlesDeps, type GeoResponse } from '../src/services/geo-bundles';
import { laneShard } from '../src/core/lane-shards';
import type { RoadBundle } from '../src/core/geometry/roadshapes';
import { FixtureAssets, MemoryLog } from '../src/sim';

type Answer = GeoResponse | 'throw';
const ok = (body: unknown): GeoResponse => ({ ok: true, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const notFound: GeoResponse = { ok: false, text: async () => '' };

/** A GeoBundles over `answer` (path → reply), recording every path fetched and every timing line. */
function make(answer: (path: string) => Answer | Promise<Answer>) {
  const paths: string[] = [],
    log = new MemoryLog();
  const deps: GeoBundlesDeps = {
    fetch: async path => {
      paths.push(path);
      const a = await answer(path);
      if (a === 'throw') throw new TypeError('Failed to fetch');
      return a;
    },
    log,
  };
  return { geo: new GeoBundles(deps), paths, log };
}
/** A GeoBundles over the sim's FixtureAssets: a path in the table answers its JSON, any other is a 404. */
function fromAssets(table: Record<string, unknown>) {
  const assets = new FixtureAssets(table);
  const geo = new GeoBundles({
    fetch: async path => {
      const v = await assets.json(path);
      return v === null ? notFound : ok(v);
    },
    log: new MemoryLog(),
  });
  return { geo, assets };
}

describe('GeoBundles: stop lanes', () => {
  const shardOf = (p: string) => +/\/geo\/lanes\/(\d+)\.json$/.exec(p)![1]!;
  /** Ids that land in distinct shards: idIn(i) is the first `tpe:L<n>` whose shard is i. */
  const idIn = (shard: number) => {
    for (let n = 0; ; n++) if (laneShard(`tpe:L${n}`) === shard) return `tpe:L${n}`;
  };
  const feature = (lid: string, k: 'in' | 'out', w?: number) => ({
    lid,
    k,
    ...(w ? { w } : {}),
    coords: [[121.5, 25] as [number, number]],
  });
  /** Every shard holds a two-branch lane for the first id of that shard, plus a 'w' lane on tpe:L6017's shard. */
  const lanes = (fail = new Set<number>()) =>
    make(p => {
      const i = shardOf(p);
      if (fail.has(i)) return 'throw';
      const id = idIn(i),
        features = [feature(id, 'out'), feature(id, 'in')];
      if (i === laneShard('tpe:L6017')) features.push(feature('tpe:L6017', 'out', 4.5));
      return ok({ license: 'ODbL', features });
    });

  it('fetches only the shards the ids fall in, once each, and groups branches by location id', async () => {
    const { geo, paths } = lanes();
    const a = idIn(3),
      b = idIn(40),
      m = await geo.lanesFor([a, b, 'tpe:L6017', 'tpe:nolanes']);
    const want = [...new Set([3, 40, laneShard('tpe:L6017'), laneShard('tpe:nolanes')])].sort((x, y) => x - y);
    expect(paths.map(shardOf).sort((x, y) => x - y)).toEqual(want);
    expect(m.get(a)).toEqual([
      { k: 'out', coords: [[121.5, 25]] },
      { k: 'in', coords: [[121.5, 25]] },
    ]);
    expect(m.get('tpe:L6017')).toEqual([{ k: 'out', coords: [[121.5, 25]], w: 4.5 }]);
    expect(m.has('tpe:nolanes')).toBe(false);
    expect([...m.keys()].sort()).toEqual([a, b, 'tpe:L6017'].sort());
  });
  it('shares one fetch between concurrent callers and serves later calls from the cache', async () => {
    const { geo, paths } = lanes();
    const a = idIn(5);
    await Promise.all([geo.lanesFor([a]), geo.lanesFor([a]), geo.lanesFor([a])]);
    await geo.lanesFor([a]);
    expect(paths).toEqual(['/geo/lanes/5.json']);
  });
  it('keeps at most MAX_LANE_SHARDS shards, evicting the least recently used', async () => {
    const { geo, paths } = lanes();
    const N = MAX_LANE_SHARDS;
    for (let i = 0; i < N; i++) await geo.lanesFor([idIn(i)]);
    await geo.lanesFor([idIn(0)]); // touch 0: now 1 is the oldest
    expect(paths).toHaveLength(N);
    await geo.lanesFor([idIn(N)]); // evicts 1
    await geo.lanesFor([idIn(0)]);
    expect(paths).toHaveLength(N + 1);
    expect((await geo.lanesFor([idIn(1)])).get(idIn(1))).toHaveLength(2);
    expect(paths.at(-1)).toBe('/geo/lanes/1.json');
  });
  it('a failed shard means no lanes for its ids (others still come back), and is retried on the next call', async () => {
    const fail = new Set([2]),
      { geo, paths } = lanes(fail);
    const a = idIn(2),
      b = idIn(9);
    const m = await geo.lanesFor([a, b]);
    expect(m.has(a)).toBe(false);
    expect(m.get(b)).toHaveLength(2);
    fail.clear();
    expect((await geo.lanesFor([a])).get(a)).toHaveLength(2);
    expect(paths.filter(p => p === '/geo/lanes/2.json')).toHaveLength(2);
  });
  it('an HTTP error or a bad body is "no lanes", not a throw', async () => {
    expect((await make(() => notFound).geo.lanesFor([idIn(1)])).size).toBe(0);
    expect((await make(() => ok('{not json')).geo.lanesFor([idIn(1)])).size).toBe(0);
    expect((await make(() => notFound).geo.lanesFor([])).size).toBe(0);
  });
  it('logs each shard fetch with its timings', async () => {
    const { geo, log } = lanes();
    await geo.lanesFor([idIn(7)]);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]!.label).toBe('fetch geo/lanes/7');
    expect(Object.keys(log.lines[0]!.extra!)).toEqual(['ttfb', 'body', 'parse', 'kb']);
  });
});

describe('GeoBundles: road shapes', () => {
  const bundle = (k: string): RoadBundle => ({ v: 1, patterns: { [k]: { h: 1, p: [0, 0], s: [0] } } });

  it('does not remember a failure: an HTTP error, a bad body and a network error are all retried on the next call', async () => {
    const answers: Answer[] = [notFound, ok({ nope: 1 }), 'throw', ok(bundle('c1'))];
    let calls = 0;
    const { geo } = make(() => answers[calls++]!);
    expect(await geo.cityShapes('x1')).toBeNull();
    expect(await geo.cityShapes('x1')).toBeNull();
    expect(await geo.cityShapes('x1')).toBeNull();
    expect(await geo.cityShapes('x1')).toMatchObject({ v: 1 });
    expect(calls).toBe(4);
  });
  it('caches a success (one request however many stops are opened)', async () => {
    const { geo, paths } = make(() => ok(bundle('c2')));
    await Promise.all([geo.cityShapes('x2'), geo.cityShapes('x2')]);
    await geo.cityShapes('x2');
    expect(paths).toHaveLength(1);
  });
  it('asks for the right file per city', async () => {
    const { geo, assets } = fromAssets({ '/geo/route-shapes.json': bundle('t'), '/geo/route-shapes-ntpc.json': bundle('n') });
    expect(Object.keys((await geo.cityShapes('tpe'))!.patterns)).toEqual(['t']);
    expect(Object.keys((await geo.cityShapes('ntpc'))!.patterns)).toEqual(['n']);
    expect(assets.requests).toEqual(['/geo/route-shapes.json', '/geo/route-shapes-ntpc.json']);
  });
  it('the learned overlay is null (not an error) when missing, per city, and never cached', async () => {
    const { geo, assets } = fromAssets({ '/geo/route-shapes-learned-ntpc.json': bundle('n') });
    expect(await geo.learnedOverlay('tpe')).toBeNull();
    expect(await geo.learnedOverlay('ntpc')).toMatchObject({ v: 1 });
    expect(await geo.learnedOverlay('ntpc')).toMatchObject({ v: 1 });
    expect(assets.requests).toEqual([
      '/geo/route-shapes-learned.json',
      '/geo/route-shapes-learned-ntpc.json',
      '/geo/route-shapes-learned-ntpc.json',
    ]);
    expect(await make(() => 'throw').geo.learnedOverlay('tpe')).toBeNull();
    expect(await make(() => ok({ v: 2, patterns: {} })).geo.learnedOverlay('tpe')).toBeNull();
  });
});

describe('GeoBundles: crossings and bus platforms', () => {
  const crossings = {
    license: 'ODbL',
    snapshot: 's',
    stripeWidthM: 0.5,
    features: [
      { id: 'near', coords: [[121.5, 25.0]] },
      { id: 'far', coords: [[121.6, 25.1]] },
    ],
  };
  const platforms = {
    license: 'ODbL',
    snapshot: 's',
    drawWidthM: 2,
    features: [
      { locs: ['tpe:L1'], coords: [] },
      { locs: ['tpe:L2', 'tpe:L3'], coords: [] },
    ],
  };

  it('loads each once, shared by every caller, and filters crossings by distance and platforms by location', async () => {
    const { geo, assets } = fromAssets({ '/geo/crossings.json': crossings, '/geo/bus-platforms.json': platforms });
    const [near, none] = await Promise.all([geo.crossingsNear([{ lon: 121.5005, lat: 25.0005 }]), geo.crossingsNear([])]);
    expect(near.map(f => (f as unknown as { id: string }).id)).toEqual(['near']);
    expect(none).toEqual([]);
    expect((await geo.platformsFor(['tpe:L3', 'tpe:L9'])).map(f => f.locs)).toEqual([['tpe:L2', 'tpe:L3']]);
    await geo.platforms();
    expect(await geo.crossings()).toMatchObject({ stripeWidthM: 0.5 });
    expect(assets.requests).toEqual(['/geo/crossings.json', '/geo/bus-platforms.json']);
  });
  it('a failure is "draw nothing" and is remembered for the session (no refetch)', async () => {
    const { geo, paths } = make(p => (p.includes('crossings') ? 'throw' : notFound));
    expect(await geo.crossingsNear([{ lon: 121.5, lat: 25 }])).toEqual([]);
    expect(await geo.platformsFor(['tpe:L1'])).toEqual([]);
    expect(await geo.crossings()).toBeNull();
    expect(await geo.platforms()).toBeNull();
    expect(paths).toEqual(['/geo/crossings.json', '/geo/bus-platforms.json']);
  });
  it('logs the fetch with its timings', async () => {
    const { geo, log } = make(() => ok(crossings));
    await geo.crossings();
    expect(log.lines.map(l => l.label)).toEqual(['fetch geo/crossings']);
  });
});

describe('GeoBundles: signals', () => {
  const state = { v: 2, intersections: [] };
  const directions = { v: 1, eps: 0, controllers: [] };

  it('caches a success: one fetch each, shared by concurrent callers', async () => {
    const { geo, assets } = fromAssets({ '/geo/signal-state.json': state, '/geo/signal-direction.json': directions });
    const [a, b] = await Promise.all([geo.signalState(), geo.signalState()]);
    expect(a).toMatchObject({ v: 2 });
    expect(b).toBe(a);
    await Promise.all([geo.signalDirections(), geo.signalDirections()]);
    expect(await geo.signalDirections()).toMatchObject({ v: 1, controllers: [] });
    expect(assets.requests).toEqual(['/geo/signal-state.json', '/geo/signal-direction.json']);
  });
  it('forgets a failure (HTTP error, network error, a body that does not validate) so the next call retries', async () => {
    const answers: Answer[] = [notFound, 'throw', ok({ v: 9 }), ok(state)];
    let calls = 0;
    const { geo } = make(() => answers[calls++]!);
    for (let i = 0; i < 3; i++) expect(await geo.signalState()).toBeNull();
    expect(await geo.signalState()).toMatchObject({ v: 2 });
    expect(calls).toBe(4);
    const dirAnswers: Answer[] = [notFound, 'throw', ok({ v: 1 }), ok(directions)];
    let dirCalls = 0;
    const d = make(() => dirAnswers[dirCalls++]!).geo;
    for (let i = 0; i < 3; i++) expect(await d.signalDirections()).toBeNull();
    expect(await d.signalDirections()).toMatchObject({ v: 1 });
    expect(dirCalls).toBe(4);
  });
});

describe('GeoBundles: one instance, one set of bundles', () => {
  it('two instances share nothing: each fetches its own copy', async () => {
    const table = { '/geo/crossings.json': { features: [] }, '/geo/route-shapes.json': { v: 1, patterns: {} } };
    const one = fromAssets(table),
      two = fromAssets(table);
    await one.geo.crossings();
    await one.geo.cityShapes('tpe');
    await one.geo.crossings();
    await two.geo.crossings();
    await two.geo.cityShapes('tpe');
    expect(one.assets.requests).toEqual(['/geo/crossings.json', '/geo/route-shapes.json']);
    expect(two.assets.requests).toEqual(['/geo/crossings.json', '/geo/route-shapes.json']);
  });
});

describe('GeoBundles: a failure before the first await', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  // Anything thrown before the fetch is under way (here AbortSignal.timeout itself) is a failure like a failed fetch. The bundles that
  // forget a failure must forget this one too, instead of caching the null for the session.
  const noTimeoutOnce = () =>
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => {
      throw new TypeError('AbortSignal.timeout is not a function');
    });
  const table = {
    '/geo/route-shapes.json': { v: 1, patterns: {} },
    '/geo/signal-state.json': { v: 2, intersections: [] },
    '/geo/signal-direction.json': { v: 1, eps: 0, controllers: [] },
  };

  it('road shapes retry on the next call', async () => {
    const { geo } = fromAssets(table);
    noTimeoutOnce();
    expect(await geo.cityShapes('tpe')).toBeNull();
    expect(await geo.cityShapes('tpe')).toMatchObject({ v: 1 });
  });
  it('signal state retries on the next call', async () => {
    const { geo } = fromAssets(table);
    noTimeoutOnce();
    expect(await geo.signalState()).toBeNull();
    expect(await geo.signalState()).toMatchObject({ v: 2 });
  });
  it('signal directions retry on the next call', async () => {
    const { geo } = fromAssets(table);
    noTimeoutOnce();
    expect(await geo.signalDirections()).toBeNull();
    expect(await geo.signalDirections()).toMatchObject({ v: 1 });
  });

  // The lanes, crossings and platforms start their fetch in a promise chain: a throw before it must not escape their callers.
  it('stop lanes: no lanes for the shard, no throw, and retried on the next call', async () => {
    const { geo, assets } = fromAssets({
      [`/geo/lanes/${laneShard('tpe:L1')}.json`]: { features: [{ lid: 'tpe:L1', k: 'out', coords: [] }] },
    });
    noTimeoutOnce();
    expect(await geo.lanesFor(['tpe:L1'])).toEqual(new Map());
    expect((await geo.lanesFor(['tpe:L1'])).get('tpe:L1')).toHaveLength(1);
    expect(assets.requests).toHaveLength(1);
  });
  it('crossings and platforms: null, no throw, and remembered for the session', async () => {
    const { geo, paths } = make(() => ok({ features: [] }));
    noTimeoutOnce();
    expect(await geo.crossingsNear([{ lon: 121.5, lat: 25 }])).toEqual([]);
    noTimeoutOnce();
    expect(await geo.platformsFor(['tpe:L1'])).toEqual([]);
    expect(await geo.crossings()).toBeNull();
    expect(await geo.platforms()).toBeNull();
    expect(paths).toEqual([]);
  });
  it('a fetch that throws synchronously is a failure, not a throw', async () => {
    const paths: string[] = [];
    const geo = new GeoBundles({
      fetch: path => {
        paths.push(path);
        throw new TypeError('Failed to fetch');
      },
      log: new MemoryLog(),
    });
    expect(await geo.lanesFor(['tpe:L1'])).toEqual(new Map());
    expect(await geo.crossings()).toBeNull();
    expect(await geo.platforms()).toBeNull();
    expect(await geo.crossings()).toBeNull();
    expect(paths.filter(p => !p.startsWith('/geo/lanes/'))).toEqual(['/geo/crossings.json', '/geo/bus-platforms.json']);
  });
});

describe('GeoBundles: a WebView without AbortSignal.timeout', () => {
  const native = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  beforeEach(() => {
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true, writable: true });
  });
  afterEach(() => {
    if (native) Object.defineProperty(AbortSignal, 'timeout', native);
    else delete (AbortSignal as { timeout?: unknown }).timeout;
    vi.useRealTimers();
  });

  it('every bundle still loads, each fetch with a signal', async () => {
    const signals: AbortSignal[] = [];
    const geo = new GeoBundles({
      fetch: async (path, init) => {
        signals.push(init.signal);
        const body = path.startsWith('/geo/lanes/')
          ? { features: [{ lid: 'tpe:L1', k: 'out', coords: [] }] }
          : path.includes('signal-state')
            ? { v: 2, intersections: [] }
            : path.includes('signal-direction')
              ? { v: 1, eps: 0, controllers: [] }
              : path.includes('route-shapes')
                ? { v: 1, patterns: {} }
                : { features: [] };
        return ok(body);
      },
      log: new MemoryLog(),
    });
    expect((await geo.lanesFor(['tpe:L1'])).get('tpe:L1')).toHaveLength(1);
    expect(await geo.cityShapes('tpe')).toMatchObject({ v: 1 });
    expect(await geo.learnedOverlay('tpe')).toMatchObject({ v: 1 });
    expect(await geo.crossings()).toMatchObject({ features: [] });
    expect(await geo.platforms()).toMatchObject({ features: [] });
    expect(await geo.signalState()).toMatchObject({ v: 2 });
    expect(await geo.signalDirections()).toMatchObject({ v: 1 });
    expect(signals).toHaveLength(7);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
  });
  it('the fallback signal aborts with a TimeoutError once its time is up', () => {
    vi.useFakeTimers();
    const s = timeoutSignal(20_000);
    vi.advanceTimersByTime(19_999);
    expect(s.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(s.aborted).toBe(true);
    expect((s.reason as DOMException).name).toBe('TimeoutError');
  });
});

// services/geo-bundles: the page's one holder of the geo bundles the app ships under public/geo (Phase 4 step 4.1,
// docs/architecture/migration-plan.md): stop lanes (sharded), road shapes per city and their GPS-refined overlay, crossings, bus
// platforms, signal states and per-approach signal directions. Each was a memoised promise at module level in data/; they are fields of
// one instance now, so a test (or a replayed session) gets a fresh set by making a new one.
//
// What 4.1 does not change: the fetches, their timeouts, what is cached and what a failure does are exactly as before, per bundle (see
// each method). The predictor's private model bundles (progress, dwell, signal phases, sim priors) keep their own loaders; the predictor
// reads the signal directions from here through its env (core/prediction/contract `PredictorEnv.geo`), so the two share one fetch.
//
// Files are fetched by shape (`GeoBundlesDeps.fetch`; services/ imports only core/ and ports/). Nothing here logs a place.

import type { RoadBundle } from '../core/geometry/roadshapes';
import type { PlatformFeature } from '../core/islands';
import { laneShard, type LaneBranch, type LaneFeature } from '../core/lane-shards';
import { normalizeDirBundle, type DirBundle } from '../core/signals/direction';
import { normalizeBundle, type SignalStateBundle } from '../core/signals/state';
import type { CrossingFeature } from '../core/street';
import type { Log } from '../ports';

/** What a fetch answers, as far as the bundles read it (a `Response` live). */
export interface GeoResponse {
  ok: boolean;
  text(): Promise<string>;
}
export interface GeoBundlesDeps {
  /** A file the app ships in public/, by its root-absolute path (`/geo/crossings.json`). Live: `fetch(asset(path), init)`. Like `fetch`,
   *  it reports a failure by rejecting; a synchronous throw is taken as a failure all the same. */
  fetch(path: string, init: { signal: AbortSignal }): Promise<GeoResponse>;
  /** The timing log (`perf.ts`'s `tlog` live). */
  log: Log;
}

export interface CrossingBundle {
  license: string;
  snapshot: string;
  stripeWidthM: number;
  features: CrossingFeature[];
}
export interface PlatformBundle {
  license: string;
  snapshot: string;
  source?: string;
  sha256?: string;
  drawWidthM: number;
  features: PlatformFeature[];
  stats?: { matchedLocations: number; boardingLocations: number; matchedPct: number };
}

type Shard = Map<string, LaneBranch[]>;
/** Lane shards kept in memory (about 100–140 KB of JSON each); least recently used first. A stop needs one or two. */
export const MAX_LANE_SHARDS = 8;

/** One city's road shapes (Taipei: route-shapes.json, New Taipei: route-shapes-ntpc.json), so a user only downloads what the app shows. */
const shapesPath = (source: string) => (source === 'tpe' ? '/geo/route-shapes.json' : `/geo/route-shapes-${source}.json`);
/** The optional GPS-refined overlay (observatory/obs/route_geometry.py, issue #102): same format, only the patterns whose lane geometry was learned. */
const learnedPath = (source: string) => (source === 'tpe' ? '/geo/route-shapes-learned.json' : `/geo/route-shapes-learned-${source}.json`);

/** A signal that aborts after `ms`: `AbortSignal.timeout` where the WebView has it, else an AbortController and a timer. Every geo fetch
 *  takes its timeout from here, so a WebView without `AbortSignal.timeout` still loads them. */
export function timeoutSignal(ms: number): AbortSignal {
  const native = (AbortSignal as { timeout?: (ms: number) => AbortSignal }).timeout;
  if (typeof native === 'function') return native.call(AbortSignal, ms);
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return c.signal;
}

export class GeoBundles {
  private readonly shards = new Map<number, Promise<Shard | null>>();
  private readonly shapes = new Map<string, Promise<RoadBundle | null>>();
  private crossingBundle: Promise<CrossingBundle | null> | null = null;
  private platformBundle: Promise<PlatformBundle | null> | null = null;
  private stateBundle: Promise<SignalStateBundle | null> | null = null;
  private directionBundle: Promise<DirBundle | null> | null = null;

  constructor(private readonly deps: GeoBundlesDeps) {}

  // ── Stop lanes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private fetchShard(i: number): Promise<Shard | null> {
    const { log } = this.deps,
      t0 = log.mark();
    // Started inside the chain, so anything thrown before the fetch is under way is caught below like a failed fetch.
    return Promise.resolve()
      .then(() => this.deps.fetch(`/geo/lanes/${i}.json`, { signal: timeoutSignal(15_000) }))
      .then(async r => {
        const th = log.mark();
        if (!r.ok) return null;
        const tx = await r.text(),
          tb = log.mark(),
          j = JSON.parse(tx) as { features: LaneFeature[] },
          m: Shard = new Map();
        for (const f of j.features)
          (m.get(f.lid) ?? m.set(f.lid, []).get(f.lid)!).push({ k: f.k, coords: f.coords, ...(f.w ? { w: f.w } : {}) });
        log.line(`fetch geo/lanes/${i}`, t0, {
          ttfb: Math.round(th - t0),
          body: Math.round(tb - th),
          parse: Math.round(log.mark() - tb),
          kb: Math.round(tx.length / 1024),
        });
        return m;
      })
      .catch(() => null);
  }

  /** One shard, shared by concurrent callers and kept in a small LRU. A failure is not remembered, so the next stop opened retries it. */
  private loadShard(i: number): Promise<Shard | null> {
    const { shards } = this;
    let p = shards.get(i);
    if (p) shards.delete(i);
    else {
      const q = (p = this.fetchShard(i));
      void q.then(s => {
        if (!s && shards.get(i) === q) shards.delete(i);
      });
    }
    shards.set(i, p);
    for (const k of shards.keys()) {
      if (shards.size <= MAX_LANE_SHARDS) break;
      shards.delete(k);
    }
    return p;
  }

  /** Lane branches of these location ids, fetching only the shards they fall in (core/lane-shards.ts). Each stop has 'out' branches (the
   *  roads buses take after it) and 'in' branches (the roads they arrive on). Ids with no lanes, or whose shard failed to load, are absent:
   *  failure means "draw no lane highlight". */
  async lanesFor(ids: string[]): Promise<Map<string, LaneBranch[]>> {
    const need = [...new Set(ids.map(id => laneShard(id)))],
      got = new Map(await Promise.all(need.map(async i => [i, await this.loadShard(i)] as const))),
      out = new Map<string, LaneBranch[]>();
    for (const id of ids) {
      const c = got.get(laneShard(id))?.get(id);
      if (c) out.set(id, c);
    }
    return out;
  }

  // ── Road shapes ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One city's shapes. Lazy and cached while it succeeds; ANY failure (network error, non-OK status, bad body) is forgotten so the next stop
   * opened retries, instead of leaving that city on stop-to-stop shapes for the whole session. Null means "not available right now".
   */
  cityShapes(source: string): Promise<RoadBundle | null> {
    const { shapes } = this,
      hit = shapes.get(source);
    if (hit) return hit;
    const p = (async () => {
      const t0 = this.deps.log.mark();
      try {
        const r = await this.deps.fetch(shapesPath(source), { signal: timeoutSignal(20_000) });
        if (!r.ok) return null;
        const tx = await r.text(),
          j = JSON.parse(tx) as RoadBundle;
        this.deps.log.line(`fetch geo${shapesPath(source)}`, t0, { kb: Math.round(tx.length / 1024) });
        return j?.v === 1 && j.patterns ? j : null;
      } catch {
        return null;
      }
    })();
    shapes.set(source, p);
    // Forgotten once settled, never from inside the load: a failure before its first await would otherwise run before `set` and be kept.
    void p.then(b => {
      if (!b && shapes.get(source) === p) shapes.delete(source);
    });
    return p;
  }

  /** The optional GPS-refined overlay for one city. Null = not available (404, network, bad body): never an error, and not remembered, so the
   *  next `need()` retries (data/routeshapes RoadShapeSet). Never delays the base bundle. */
  async learnedOverlay(source: string): Promise<RoadBundle | null> {
    try {
      const r = await this.deps.fetch(learnedPath(source), { signal: timeoutSignal(20_000) });
      if (!r.ok) return null;
      const j = JSON.parse(await r.text()) as RoadBundle;
      return j?.v === 1 && j.patterns ? j : null;
    } catch {
      return null;
    }
  }

  // ── Crossings and bus platforms ────────────────────────────────────────────────────────────────────────────────────────────────

  /** A whole-file bundle with the lanes' timing line. Lazy, cached; failure means "draw nothing", and is remembered for the session. */
  private fetchOnce<T>(path: string, label: string): Promise<T | null> {
    const { log } = this.deps,
      t0 = log.mark();
    // Started inside the chain, so anything thrown before the fetch is under way is a failure like any other (remembered, not thrown).
    return Promise.resolve()
      .then(() => this.deps.fetch(path, { signal: timeoutSignal(15_000) }))
      .then(async r => {
        const th = log.mark();
        if (!r.ok) return null;
        const tx = await r.text(),
          tb = log.mark(),
          j = JSON.parse(tx) as T;
        log.line(label, t0, {
          ttfb: Math.round(th - t0),
          body: Math.round(tb - th),
          parse: Math.round(log.mark() - tb),
          kb: Math.round(tx.length / 1024),
        });
        return j;
      })
      .catch(() => null);
  }

  /** Marked crossings. Lazy, cached; failure means "draw nothing". */
  crossings(): Promise<CrossingBundle | null> {
    return (this.crossingBundle ??= this.fetchOnce<CrossingBundle>('/geo/crossings.json', 'fetch geo/crossings'));
  }
  /** Marked crossings whose polyline has a vertex within `marginM` (~130 m) of the place's bounding box. */
  async crossingsNear(pts: { lon: number; lat: number }[], marginM = 130): Promise<CrossingFeature[]> {
    const b = await this.crossings();
    if (!b || !pts.length) return [];
    const dLat = marginM / 111195,
      dLon = marginM / (111195 * Math.cos((25.04 * Math.PI) / 180)),
      w = Math.min(...pts.map(p => p.lon)) - dLon,
      e = Math.max(...pts.map(p => p.lon)) + dLon,
      s = Math.min(...pts.map(p => p.lat)) - dLat,
      n = Math.max(...pts.map(p => p.lat)) + dLat;
    return b.features.filter(f => f.coords.some(([x, y]) => x >= w && x <= e && y >= s && y <= n));
  }

  /** Bus platforms (islands). Lazy, cached; failure means "draw nothing", never an error for the user. */
  platforms(): Promise<PlatformBundle | null> {
    return (this.platformBundle ??= this.fetchOnce<PlatformBundle>('/geo/bus-platforms.json', 'fetch geo/bus-platforms'));
  }
  async platformsFor(locationIds: string[]): Promise<PlatformFeature[]> {
    const b = await this.platforms();
    if (!b) return [];
    const want = new Set(locationIds);
    return b.features.filter(f => f.locs.some(l => want.has(l)));
  }

  // ── Signals ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Signal states for the map overlay. Lazy and cached while it succeeds; a failure is forgotten so the next call retries. Null: the
   *  overlay has nothing to draw. Independent of the ETA predictor's signal-phase.json. */
  signalState(): Promise<SignalStateBundle | null> {
    if (this.stateBundle) return this.stateBundle;
    const p = (async () => {
      const t0 = this.deps.log.mark();
      try {
        const r = await this.deps.fetch('/geo/signal-state.json', { signal: timeoutSignal(20_000) });
        if (!r.ok) return null;
        const tx = await r.text(),
          j = normalizeBundle(JSON.parse(tx));
        this.deps.log.line('fetch geo/signal-state', t0, { kb: Math.round(tx.length / 1024) });
        return j;
      } catch {
        return null;
      }
    })();
    this.stateBundle = p;
    void p.then(b => {
      if (!b && this.stateBundle === p) this.stateBundle = null;
    });
    return p;
  }

  /** The per-approach TSDM bundle (scripts/build_signal_directions.py), for the signal layer and the predictor's simulator. Lazy and cached
   *  while it succeeds; a failure is forgotten so the next call retries. Null: the older two-axis model draws everything. */
  signalDirections(): Promise<DirBundle | null> {
    if (this.directionBundle) return this.directionBundle;
    const p = (async () => {
      const t0 = this.deps.log.mark();
      try {
        const r = await this.deps.fetch('/geo/signal-direction.json', { signal: timeoutSignal(30_000) });
        if (!r.ok) return null;
        const tx = await r.text(),
          j = normalizeDirBundle(JSON.parse(tx));
        this.deps.log.line('fetch geo/signal-direction', t0, { kb: Math.round(tx.length / 1024) });
        return j;
      } catch {
        return null;
      }
    })();
    this.directionBundle = p;
    void p.then(b => {
      if (!b && this.directionBundle === p) this.directionBundle = null;
    });
    return p;
  }
}

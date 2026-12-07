import type { RoadBundle } from '../core/geometry/roadshapes';
import { nowMs, tlog } from '../perf';
import { asset } from './asset';

const bundles = new Map<string, Promise<RoadBundle | null>>();
/** One bundle per city (Taipei: route-shapes.json, New Taipei: route-shapes-ntpc.json), so a user only downloads what the app shows. */
const fileFor = (source: string) => asset(source === 'tpe' ? '/geo/route-shapes.json' : `/geo/route-shapes-${source}.json`);
/** Optional GPS-refined overlay (observatory/obs/route_geometry.py, issue #102): same format, only the patterns whose lane geometry was learned. Never required. */
const learnedFor = (source: string) =>
  asset(source === 'tpe' ? '/geo/route-shapes-learned.json' : `/geo/route-shapes-learned-${source}.json`);

/** `base` with every overlay pattern laid over it. The overlay keeps the base pattern's stop hash and stop order, so the provider's validation still decides if it is usable; an overlay pattern whose hash differs from the base is ignored (stale). */
export function mergeLearned(base: RoadBundle, overlay: RoadBundle | null): RoadBundle {
  if (!overlay?.patterns) return base;
  const patterns = { ...base.patterns };
  for (const [k, e] of Object.entries(overlay.patterns)) {
    const b = patterns[k];
    if (b && b.h === e.h && b.s.length === e.s.length) patterns[k] = e;
  }
  return { ...base, patterns };
}
/** The optional GPS-refined overlay for one city. Null = not available (404, network, bad body): never an error, and not remembered, so the next `need()` retries. Never delays the base bundle (see RoadShapeSet). */
export async function loadLearnedOverlay(source: string): Promise<RoadBundle | null> {
  try {
    const r = await fetch(learnedFor(source), { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const j = JSON.parse(await r.text()) as RoadBundle;
    return j?.v === 1 && j.patterns ? j : null;
  } catch {
    return null;
  }
}

/**
 * One city's shapes. Lazy and cached while it succeeds; ANY failure (network error, non-OK status, bad body) is forgotten so the next stop opened
 * retries, instead of leaving that city on stop-to-stop shapes for the whole session. Null means "not available right now".
 */
export function loadCityShapes(source: string): Promise<RoadBundle | null> {
  const hit = bundles.get(source);
  if (hit) return hit;
  const p = (async () => {
    const t0 = nowMs();
    try {
      const r = await fetch(fileFor(source), { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) {
        bundles.delete(source);
        return null;
      }
      const tx = await r.text(),
        j = JSON.parse(tx) as RoadBundle;
      tlog(`fetch geo${fileFor(source)}`, t0, { kb: Math.round(tx.length / 1024) });
      if (j?.v === 1 && j.patterns) return j;
      bundles.delete(source);
      return null;
    } catch {
      bundles.delete(source);
      return null;
    }
  })();
  bundles.set(source, p);
  return p;
}

/**
 * The road shapes for the cities that have loaded so far. `need()` asks for cities; each one that arrives (now or on a later retry) is merged and
 * `onChange` gets the combined bundle again, so a city that failed at first is picked up when it recovers without disturbing the others.
 */
export class RoadShapeSet {
  private bases = new Map<string, RoadBundle>();
  private overlays = new Map<string, RoadBundle>();
  private inflight = new Set<string>();
  private ovInflight = new Set<string>();
  constructor(
    private load: (source: string) => Promise<RoadBundle | null>,
    private onChange: (bundle: RoadBundle, loaded: string[]) => void,
    private loadOverlay?: (source: string) => Promise<RoadBundle | null>,
  ) {}
  get loaded(): string[] {
    return [...this.bases.keys()];
  }
  private publish() {
    let patterns: RoadBundle['patterns'] = {};
    for (const [src, b] of this.bases) patterns = { ...patterns, ...mergeLearned(b, this.overlays.get(src) ?? null).patterns };
    this.onChange({ v: 1, patterns }, this.loaded);
  }
  need(sources: readonly string[], withOverlay = true) {
    for (const src of sources) {
      if (!this.bases.has(src) && !this.inflight.has(src)) {
        this.inflight.add(src);
        void this.load(src).then(
          b => {
            this.inflight.delete(src);
            if (!b || this.bases.has(src)) return;
            this.bases.set(src, b);
            this.publish();
            if (withOverlay) this.wantOverlay(src);
          },
          () => {
            this.inflight.delete(src);
          },
        );
      } else if (withOverlay && this.bases.has(src)) this.wantOverlay(src);
    }
  }
  private wantOverlay(src: string) {
    if (!this.loadOverlay || this.overlays.has(src) || this.ovInflight.has(src)) return;
    this.ovInflight.add(src);
    void this.loadOverlay(src).then(
      o => {
        this.ovInflight.delete(src);
        if (!o || this.overlays.has(src)) return;
        this.overlays.set(src, o);
        this.publish();
      },
      () => {
        this.ovInflight.delete(src);
      },
    );
  }
}

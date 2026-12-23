// Road shapes per city as the route view and the predictor use them: `RoadShapeSet` combines the cities loaded so far and lays the
// GPS-refined overlay over each. The bundles themselves are fetched by services/geo-bundles (`cityShapes`, `learnedOverlay`; step 4.1).
import type { RoadBundle } from '../core/geometry/roadshapes';

/** `base` with every overlay pattern laid over it. The overlay keeps the base pattern's stop hash and stop order, so the provider's validation still decides if it is usable; an overlay pattern whose hash differs from the base is ignored (stale). */
export function mergeLearned(base: RoadBundle, overlay: RoadBundle | null): RoadBundle {
  if (!overlay?.patterns) return base;
  const patterns = { ...base.patterns };
  for (const [k, e] of Object.entries(overlay.patterns)) {
    const b = patterns[k];
    if (b && b.h === e.h && b.s.length === e.s.length) patterns[k] = { ...e, u: b.u }; // the learner writes only `h`
  }
  return { ...base, patterns };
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

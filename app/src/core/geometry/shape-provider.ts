import type { StaticIndex } from '../types';
import { RouteShape, shapeFromStops } from './route-shape';

/** The cap must exceed the patterns a busy viewport holds (hundreds at city zoom): an LRU smaller than a working set visited in order misses every time. */
/** Builds and caches route shapes from the static index. Only patterns somebody asks about are ever built. */
export class ShapeProvider {
  private cache = new Map<string, RouteShape | null>();
  constructor(
    private index: Pick<StaticIndex, 'locations' | 'sequences'>,
    private cap = 800,
  ) {}
  get(pattern: string): RouteShape | null {
    if (this.cache.has(pattern)) {
      const s = this.cache.get(pattern)!;
      this.cache.delete(pattern);
      this.cache.set(pattern, s);
      return s;
    } // LRU touch
    const seq = this.index.sequences[pattern];
    const shape =
      seq && seq.length >= 2
        ? shapeFromStops(
            pattern,
            seq.map(v => {
              const l = this.index.locations[v.locationId];
              return l && Number.isFinite(l.lat) && Number.isFinite(l.lon) ? { lat: l.lat, lon: l.lon } : null;
            }),
          )
        : null;
    this.cache.set(pattern, shape);
    if (this.cache.size > this.cap) this.cache.delete(this.cache.keys().next().value!);
    return shape;
  }
}

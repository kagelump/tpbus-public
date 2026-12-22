// Road-following route shapes as a shipped bundle (public/geo/route-shapes.json, built by scripts/build-route-shapes.mjs) and the provider
// that serves them to the predictor. A pattern's shape is only used if the stop list it was built for is still the live stop list.
import type { StaticIndex } from '../types';
import { RouteShape } from './route-shape';
import { ShapeProvider } from './shape-provider';

/** Quantisation of stored coordinates: 1e-5 degree is about 1.1 m. */
const Q = 1e5;
export interface EncodedPattern {
  /** FNV-1a hash of the stop location ids this shape was built for. */
  h: number;
  /** The same hash without the ids' city (`cityless`), on patterns of the two cities that share stops. */
  u?: number;
  /** [lon0, lat0, dlon1, dlat1, ...] in 1e-5 degree units (first point absolute, then deltas). */
  p: number[];
  /** Vertex index of each stop, stored as deltas. */
  s: number[];
  /** Pairs routed on roads / total pairs, so a mostly-chord pattern can be told apart. */
  q?: [number, number];
  /** Present on GPS-refined patterns (route_geometry.py): geometry version, share of the path learned, and the learned runs. Provenance only; the app does not read it. */
  g?: { gv: number; learned_frac: number; runs: { s0: number; s1: number; trips: number; med_m: number }[] };
}
export interface RoadBundle {
  v: 1;
  license?: string;
  snapshot?: string;
  patterns: Record<string, EncodedPattern>;
}

export function hashIds(ids: readonly string[]): number {
  let h = 0x811c9dc5;
  for (const id of ids) {
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x2c;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
/**
 * Taipei and New Taipei number their shared stops alike, and a stop's id carries the city whose feed lists it (Taipei's where both do):
 * the same stop goes from `ntpc:L430` to `tpe:L430` when Taipei's feed starts to list it.
 */
const cityless = (id: string) => id.replace(/^(tpe|ntpc):/, '');
export const citylessHash = (ids: readonly string[]) => hashIds(ids.map(cityless));
/** Whether this shape was built for these stops, in this order. */
export function fitsStops(e: EncodedPattern, stops: readonly { locationId?: string | null }[]): boolean {
  const ids = stops.map(v => v.locationId ?? '');
  return e.s.length === ids.length && (e.h === hashIds(ids) || e.u === citylessHash(ids));
}
export function encodePattern(
  pts: [number, number][],
  stopIdx: number[],
  ids: readonly string[],
  quality?: [number, number],
): EncodedPattern {
  const p: number[] = [];
  let lo = 0,
    la = 0;
  for (const [x, y] of pts) {
    const qx = Math.round(x * Q),
      qy = Math.round(y * Q);
    p.push(qx - lo, qy - la);
    lo = qx;
    la = qy;
  }
  let prev = 0;
  const s = stopIdx.map(i => {
    const d = i - prev;
    prev = i;
    return d;
  });
  return {
    h: hashIds(ids),
    ...(ids.some(id => cityless(id) !== id) ? { u: citylessHash(ids) } : {}),
    p,
    s,
    ...(quality ? { q: quality } : {}),
  };
}
const tokens = new WeakMap<EncodedPattern, string>();
/**
 * The geometry token of an encoded road shape: FNV-1a (32-bit, hex) over its point and stop-vertex integers, each folded as a 32-bit
 * two's-complement value. A renderer with its own copy of the shapes checks it before drawing a stretch by reference (contract §17), so a
 * shape rebuilt with the same stops (the same `h`) is never sliced at the wrong vertices. Mirrored in Swift (`RouteShapeStore.token`).
 */
export function routeShapeToken(e: EncodedPattern): string {
  const hit = tokens.get(e);
  if (hit) return hit;
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h = Math.imul(h ^ (v | 0), 0x01000193) >>> 0;
  };
  mix(e.p.length);
  mix(e.s.length);
  for (const v of e.p) mix(v);
  for (const v of e.s) mix(v);
  const token = h.toString(16).padStart(8, '0');
  tokens.set(e, token);
  return token;
}

export function decodePattern(e: EncodedPattern): { pts: { lat: number; lon: number }[]; stopIdx: number[] } {
  const pts: { lat: number; lon: number }[] = [];
  let lo = 0,
    la = 0;
  for (let i = 0; i + 1 < e.p.length; i += 2) {
    lo += e.p[i]!;
    la += e.p[i + 1]!;
    pts.push({ lon: lo / Q, lat: la / Q });
  }
  let prev = 0;
  return { pts, stopIdx: e.s.map(d => (prev += d)) };
}

/**
 * Keys of a learned (GPS-refined) overlay that must be dropped when the OSM base bundle is rebuilt. `mergeLearned` swaps in an overlay
 * pattern on a stop-hash match alone, so an overlay learned against the old base geometry would silently put that geometry back.
 * Stale = the base pattern's geometry (`p` or `s`) changed, the pattern left the base, or the overlay's stop hash no longer matches.
 * (A change of lane layout, data/route-shape-lanes.json, is checked by the build script: scripts/route-lane-tags.mjs staleLaneKeys.)
 */
export function staleOverlayKeys(oldBase: RoadBundle | null, newBase: RoadBundle, overlay: RoadBundle | null): string[] {
  const out: string[] = [];
  for (const [k, e] of Object.entries(overlay?.patterns ?? {})) {
    const n = newBase.patterns[k],
      o = oldBase?.patterns[k];
    if (!n || n.h !== e.h) out.push(k);
    else if (o && (JSON.stringify(o.p) !== JSON.stringify(n.p) || JSON.stringify(o.s) !== JSON.stringify(n.s))) out.push(k);
  }
  return out;
}

/** Road shapes where the bundle has one that matches the live stop list; the plain stop-to-stop shape otherwise. */
export class RoadShapeProvider {
  private cache = new Map<string, RouteShape | null>();
  private fallback: ShapeProvider;
  constructor(
    private index: Pick<StaticIndex, 'locations' | 'sequences'>,
    private bundle: RoadBundle,
    private cap = 800,
  ) {
    this.fallback = new ShapeProvider(index, cap);
  }
  /** How many of the index's patterns have a usable road shape (diagnostics). */
  coverage(): { roadPatterns: number; patterns: number } {
    let n = 0;
    for (const [k, seq] of Object.entries(this.index.sequences)) {
      const e = this.bundle.patterns[k];
      if (e && fitsStops(e, seq)) n++;
    }
    return { roadPatterns: n, patterns: Object.keys(this.index.sequences).length };
  }
  get(pattern: string): RouteShape | null {
    if (this.cache.has(pattern)) {
      const s = this.cache.get(pattern)!;
      this.cache.delete(pattern);
      this.cache.set(pattern, s);
      return s;
    }
    let shape: RouteShape | null = null;
    const e = this.bundle.patterns[pattern],
      seq = this.index.sequences[pattern];
    if (e && seq && fitsStops(e, seq)) {
      const d = decodePattern(e);
      if (d.pts.length >= 2 && d.stopIdx.length === seq.length) {
        shape = new RouteShape(pattern, d.pts, d.stopIdx, 'road');
        shape.roadShape = { key: pattern, token: routeShapeToken(e) };
      }
    }
    shape ??= this.fallback.get(pattern);
    this.cache.set(pattern, shape);
    if (this.cache.size > this.cap) this.cache.delete(this.cache.keys().next().value!);
    return shape;
  }
}

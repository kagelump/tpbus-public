// A route pattern as a path with a distance coordinate `s` (not core/routeshape.ts, which routes stop-to-stop paths over the OSM road
// graph for scripts/build-route-shapes.mjs) (metres from its start). Buses are modelled as progress along this path,
// which is what makes motion monotone, loops unambiguous and "N stops away" exact.
import { Frame, TO_RAD, clamp } from './frame';

export interface Candidate {
  s: number;
  lateralM: number;
  /** east/north metres from the path point to the fix, in this shape's frame */ dx: number;
  dy: number;
  /** compass degrees of the shape at s */ segHeading: number;
  /** signed: >0 means the point is left of the direction of travel */ signedLateral: number;
}

/** Scratch distances for RouteShape.project (grown on demand, shared: project never re-enters). */
let dist = new Float64Array(256);

export class RouteShape {
  readonly frame: Frame;
  readonly n: number;
  private xs: Float64Array;
  private ys: Float64Array;
  readonly cum: Float64Array;
  /** s of each stop, in the pattern's stop order. */
  readonly stopS: Float64Array;
  /** Set when the points are a road shape of the app's bundle, unchanged (RoadShapeProvider): its key and token (contract §17). */
  roadShape?: { key: string; token: string };
  constructor(
    readonly key: string,
    pts: { lat: number; lon: number }[],
    stopPtIndex: number[],
    readonly quality: 'stops' | 'stops+lanes' | 'learned' | 'road' = 'stops',
  ) {
    this.frame = new Frame(pts[0]!.lat, pts[0]!.lon);
    this.n = pts.length;
    this.xs = new Float64Array(pts.length);
    this.ys = new Float64Array(pts.length);
    this.cum = new Float64Array(pts.length);
    pts.forEach((p, i) => {
      this.xs[i] = this.frame.x(p.lon);
      this.ys[i] = this.frame.y(p.lat);
      if (i) this.cum[i] = this.cum[i - 1]! + Math.hypot(this.xs[i]! - this.xs[i - 1]!, this.ys[i]! - this.ys[i - 1]!);
    });
    this.stopS = Float64Array.from(stopPtIndex.map(i => this.cum[i]!));
  }
  /** The i-th vertex in this shape's local frame. */
  vertex(i: number): { x: number; y: number } {
    return { x: this.xs[i]!, y: this.ys[i]! };
  }
  get length() {
    return this.cum[this.n - 1]!;
  }
  private segAt(s: number): number {
    let lo = 0,
      hi = this.n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cum[mid]! <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  /** Position and heading at s (clamped to the path). Heading is the chord over +-15 m so it does not flip at every vertex. */
  pointAt(s: number): { x: number; y: number; heading: number; nx: number; ny: number } {
    const L = this.length,
      ss = clamp(s, 0, L),
      i = this.segAt(ss),
      seg = this.cum[i + 1]! - this.cum[i]!,
      u = seg > 0 ? (ss - this.cum[i]!) / seg : 0;
    const x = this.xs[i]! + (this.xs[i + 1]! - this.xs[i]!) * u,
      y = this.ys[i]! + (this.ys[i + 1]! - this.ys[i]!) * u;
    const a = this.raw(clamp(ss - 15, 0, L)),
      b = this.raw(clamp(ss + 15, 0, L));
    const dx = b.x - a.x,
      dy = b.y - a.y,
      len = Math.hypot(dx, dy) || 1;
    return { x, y, heading: (Math.atan2(dx, dy) / TO_RAD + 360) % 360, nx: -dy / len, ny: dx / len }; // normal points left of travel
  }
  private raw(s: number) {
    const i = this.segAt(s),
      seg = this.cum[i + 1]! - this.cum[i]!,
      u = seg > 0 ? (s - this.cum[i]!) / seg : 0;
    return { x: this.xs[i]! + (this.xs[i + 1]! - this.xs[i]!) * u, y: this.ys[i]! + (this.ys[i + 1]! - this.ys[i]!) * u };
  }
  /** Compass heading of the chord over [s - half, s + half] (clamped to the path). */
  chordHeading(s: number, half: number): number {
    const L = this.length,
      a = this.raw(clamp(s - half, 0, L)),
      b = this.raw(clamp(s + half, 0, L));
    return (Math.atan2(b.x - a.x, b.y - a.y) / TO_RAD + 360) % 360;
  }
  /** Distance at the start of the segment containing s. */
  segmentStart(s: number): number {
    return this.cum[this.segAt(s)]!;
  }
  /** Geographic vertices for a travel-ordered section of the path, including interpolated endpoints. */
  lineBetween(from: number, to: number): [number, number][] {
    const start = clamp(from, 0, this.length),
      end = clamp(to, 0, this.length);
    if (!(start < end)) return [];
    const lngLat = ({ x, y }: { x: number; y: number }): [number, number] => [this.frame.lon(x), this.frame.lat(y)];
    const line = [lngLat(this.raw(start))];
    for (let i = this.segAt(start) + 1; this.cum[i]! < end; i++) line.push(lngLat(this.vertex(i)));
    line.push(lngLat(this.raw(end)));
    return line;
  }
  /** Index of the last stop whose s is <= `s` (-1 before the first). */
  stopIndexAt(s: number): number {
    let lo = -1,
      hi = this.stopS.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.stopS[mid]! <= s + 0.5) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  /**
   * Local minima of distance to the path within [sLo, sHi]: one candidate per "pass" of the path by the point, so a loop's two legs stay
   * separate candidates instead of collapsing onto whichever is nearest.
   */
  project(lat: number, lon: number, sLo = 0, sHi = Infinity): Candidate[] {
    const px = this.frame.x(lon),
      py = this.frame.y(lat);
    const i0 = this.segAt(clamp(sLo, 0, this.length)),
      i1 = Number.isFinite(sHi) ? Math.min(this.n - 2, this.segAt(clamp(sHi, 0, this.length)) + 1) : this.n - 2;
    // Distances first, candidates only at the minima: this runs over a whole route for every next-bus question, and a candidate object per
    // segment was most of its cost.
    const m = i1 - i0 + 1;
    if (m <= 0) return [];
    if (dist.length < m) dist = new Float64Array(Math.max(m, dist.length * 2));
    for (let k = 0; k < m; k++) {
      const i = i0 + k,
        ax = this.xs[i]!,
        ay = this.ys[i]!,
        dx = this.xs[i + 1]! - ax,
        dy = this.ys[i + 1]! - ay,
        l2 = dx * dx + dy * dy,
        u = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
      dist[k] = Math.hypot(px - (ax + dx * u), py - (ay + dy * u)); // the same arithmetic as candidate(), so ties break the same way
    }
    const out: Candidate[] = [];
    for (let k = 0; k < m; k++) {
      const c = dist[k]!;
      // A vertex shared by two segments gives equal distances on both: keep the first of a flat run.
      if ((k === 0 || c < dist[k - 1]!) && (k === m - 1 || c <= dist[k + 1]!)) out.push(this.candidate(i0 + k, px, py));
    }
    return out;
  }
  /** Where segment i passes closest to (px, py), local metres. */
  private candidate(i: number, px: number, py: number): Candidate {
    const ax = this.xs[i]!,
      ay = this.ys[i]!,
      dx = this.xs[i + 1]! - ax,
      dy = this.ys[i + 1]! - ay,
      l2 = dx * dx + dy * dy,
      seg = Math.sqrt(l2);
    const u = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0,
      qx = ax + dx * u,
      qy = ay + dy * u,
      d = Math.hypot(px - qx, py - qy);
    const cross = dx * (py - ay) - dy * (px - ax); // > 0: point is left of the direction of travel
    return {
      s: this.cum[i]! + u * seg,
      lateralM: d,
      dx: px - qx,
      dy: py - qy,
      segHeading: (Math.atan2(dx, dy) / TO_RAD + 360) % 360,
      signedLateral: seg > 0 ? (cross > 0 ? d : -d) : d,
    };
  }
}

/** Build the stops-only shape for a pattern: stop coordinates in order, repeated points collapsed. Null if fewer than 2 distinct stops. */
export function shapeFromStops(key: string, stops: ({ lat: number; lon: number } | null)[]): RouteShape | null {
  const pts: { lat: number; lon: number }[] = [],
    idx: number[] = new Array(stops.length).fill(-1);
  stops.forEach((p, i) => {
    if (!p) return;
    const last = pts[pts.length - 1];
    if (!last || last.lat !== p.lat || last.lon !== p.lon) pts.push(p);
    idx[i] = pts.length - 1;
  });
  if (pts.length < 2) return null;
  // A stop without coordinates keeps the index aligned by sitting at its neighbours' mean path index (never shifts the stops after it).
  for (let i = 0; i < idx.length; i++)
    if (idx[i]! < 0) {
      let a = i - 1;
      while (a >= 0 && idx[a]! < 0) a--;
      let b = i + 1;
      while (b < idx.length && idx[b]! < 0) b++;
      idx[i] = a < 0 ? idx[b]! : b >= idx.length ? idx[a]! : Math.round((idx[a]! + idx[b]!) / 2);
    }
  return new RouteShape(key, pts, idx);
}

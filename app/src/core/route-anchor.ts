/**
 * Placing things along a route. A path is parameterised by distance `s` (metres) in a local east/north metre frame; anything tied to the
 * route (a junction it crosses, a signal head, a stop) is located as a distance along it, so "ahead of the bus" and "past the junction" are
 * plain comparisons of `s`, and a roadside point is offset from the route's own heading there rather than from a fixed compass bearing.
 */

export interface Pt {
  x: number;
  y: number;
}
/** A route path: its length and the point `s` metres along it (local metres, east x / north y). */
export interface AnchorPath {
  readonly length: number;
  pointAt(s: number): Pt;
}
/** Local metre frame for lon/lat (predictor `Frame` fits). */
export interface LocalFrame {
  x(lon: number): number;
  y(lat: number): number;
  lon(x: number): number;
  lat(y: number): number;
}

/** A polyline (local metres, travel order) as a path parameterised by arc length. */
export class PolylinePath implements AnchorPath {
  readonly length: number;
  private cum: Float64Array;
  constructor(private pts: Pt[]) {
    this.cum = new Float64Array(Math.max(1, pts.length));
    for (let i = 1; i < pts.length; i++) this.cum[i] = this.cum[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
    this.length = this.cum[this.cum.length - 1]!;
  }
  pointAt(s: number): Pt {
    const p = this.pts;
    if (p.length < 2) return p[0] ?? { x: 0, y: 0 };
    const t = Math.max(0, Math.min(this.length, s));
    let lo = 0,
      hi = p.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid]! <= t) lo = mid;
      else hi = mid;
    }
    const L = this.cum[hi]! - this.cum[lo]!,
      u = L > 0 ? (t - this.cum[lo]!) / L : 0;
    return { x: p[lo]!.x + (p[hi]!.x - p[lo]!.x) * u, y: p[lo]!.y + (p[hi]!.y - p[lo]!.y) * u };
  }
}

/** Grid cell for RouteAnchor's nearest-point index, metres. */
const CELL_M = 50;
/** Compass degrees of the vector (dx east, dy north). */
const compass = (dx: number, dy: number) => ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;

/** One pass of a route near a point: the distance along the route of its closest approach, and how close it came. */
export interface Pass {
  s: number;
  d: number;
}

/** A path sampled every `stepM` for nearest-point queries, with headings and roadside points read from the path itself. */
export class RouteAnchor {
  readonly length: number;
  private ss: Float64Array;
  private xs: Float64Array;
  private ys: Float64Array;
  /** Segment indices by grid cell (both ends' cells), so a nearest-point query reads a few cells instead of the whole route. */
  private grid = new Map<string, number[]>();
  constructor(
    readonly path: AnchorPath,
    readonly stepM = 5,
  ) {
    this.length = path.length;
    const n = Math.max(2, Math.ceil(path.length / stepM) + 1);
    this.ss = new Float64Array(n);
    this.xs = new Float64Array(n);
    this.ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = Math.min(path.length, i * stepM),
        p = path.pointAt(s);
      this.ss[i] = s;
      this.xs[i] = p.x;
      this.ys[i] = p.y;
    }
    for (let i = 0; i + 1 < n; i++)
      for (const k of new Set([this.cell(this.xs[i]!, this.ys[i]!), this.cell(this.xs[i + 1]!, this.ys[i + 1]!)])) {
        const list = this.grid.get(k);
        if (list) list.push(i);
        else this.grid.set(k, [i]);
      }
  }
  private cell = (x: number, y: number) => `${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`;
  /** Bounding box of the path, local metres: [x0, y0, x1, y1]. */
  bounds(): [number, number, number, number] {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let i = 0; i < this.xs.length; i++) {
      x0 = Math.min(x0, this.xs[i]!);
      x1 = Math.max(x1, this.xs[i]!);
      y0 = Math.min(y0, this.ys[i]!);
      y1 = Math.max(y1, this.ys[i]!);
    }
    return [x0, y0, x1, y1];
  }
  /**
   * Every pass of the route within `radiusM` of p, in travel order: one per stretch of the route that stays within the radius, at that
   * stretch's closest point. A route that crosses the same junction twice gets two passes.
   */
  passesNear(p: Pt, radiusM: number): Pass[] {
    // a segment within the radius has an end within radius + step of p, so its cell is within k cells of p's; other segments are skipped,
    // and a skipped index between two candidates ends a pass as an out-of-range segment would
    const k = Math.ceil((radiusM + this.stepM) / CELL_M),
      cx = Math.floor(p.x / CELL_M),
      cy = Math.floor(p.y / CELL_M),
      seen = new Set<number>();
    for (let gx = cx - k; gx <= cx + k; gx++)
      for (let gy = cy - k; gy <= cy + k; gy++) for (const i of this.grid.get(`${gx},${gy}`) ?? []) seen.add(i);
    const out: Pass[] = [];
    let best: Pass | null = null,
      prev = -2;
    for (const i of [...seen].sort((a, b) => a - b)) {
      if (best && i !== prev + 1) {
        out.push(best);
        best = null;
      }
      prev = i;
      const ax = this.xs[i]!,
        ay = this.ys[i]!,
        ux = this.xs[i + 1]! - ax,
        uy = this.ys[i + 1]! - ay,
        L2 = ux * ux + uy * uy,
        f = L2 ? Math.max(0, Math.min(1, ((p.x - ax) * ux + (p.y - ay) * uy) / L2)) : 0,
        d = Math.hypot(p.x - ax - f * ux, p.y - ay - f * uy);
      if (d <= radiusM) {
        const s = this.ss[i]! + (this.ss[i + 1]! - this.ss[i]!) * f;
        if (!best || d < best.d) best = { s, d };
      } else if (best) {
        out.push(best);
        best = null;
      }
    }
    if (best) out.push(best);
    return out;
  }
  /** Compass heading of the route from `a` to `b` metres (clamped to the route), or null where that chord is shorter than `minM`. */
  heading(a: number, b: number, minM = 5): number | null {
    const p = this.path.pointAt(Math.max(0, Math.min(this.length, a))),
      q = this.path.pointAt(Math.max(0, Math.min(this.length, b)));
    return Math.hypot(q.x - p.x, q.y - p.y) < minM ? null : compass(q.x - p.x, q.y - p.y);
  }
  /** A point `lateralM` to the right of travel at `s` (negative: left), with the route's heading there (chord over +-`halfM`). */
  roadside(s: number, lateralM: number, halfM = 10): Pt & { heading: number } {
    const at = Math.max(0, Math.min(this.length, s)),
      p = this.path.pointAt(at),
      h = this.heading(at - halfM, at + halfM, 0.5) ?? 0,
      r = ((h + 90) * Math.PI) / 180;
    return { x: p.x + lateralM * Math.sin(r), y: p.y + lateralM * Math.cos(r), heading: h };
  }
}

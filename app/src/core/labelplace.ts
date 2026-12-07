// Pure label placement for the stop view (no DOM, no MapLibre; everything is in screen px, y down).
// Each label's centre is chosen from a small ring of candidate spots around its pin by minimising a cost:
// covering lane highlights / the you-dot / the compass, long leaders, leaders that cross lanes, the wrong (non-kerb) side,
// touching other labels, and moving away from where it was last time. Obstacles are rasterised once into a coarse grid with a
// summed-area table, so every rectangle query is O(1). Deterministic: input order never matters, there is no randomness.
export interface Vec {
  x: number;
  y: number;
}
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface Circle extends Vec {
  r: number;
}
/** A polyline with a per-vertex half-width (px, already perspective-correct) and weight 0..1 (how much it must stay visible there). */
export interface Stroke {
  pts: Vec[];
  halfW: number[];
  w: number[];
}
export interface LabelIn {
  id: string;
  w: number;
  h: number;
  pin: Vec;
  /** unit vector (screen) of the preferred side, e.g. the kerb side */ prefer?: Vec;
}
/** `hardRects`/`hardDots` are never to be covered (compass, you-dot); `softDots` are mild (pins). `band` is where label centres' rectangles must stay. */
export interface Scene {
  band: Rect;
  strokes: Stroke[];
  softDots: Circle[];
  hardRects: Rect[];
  hardDots: Circle[];
}
export interface Placed {
  id: string;
  x: number;
  y: number;
  cost: number;
  feasible: boolean;
}
export interface Weights {
  occ: number;
  halo: number;
  leader: number;
  side: number;
  leaderCross: number;
  coversPin: number;
  moved: number;
  overlap: number;
  tight: number;
  leadersCross: number;
  crowd: number;
  leaderThru: number;
}
export interface PlaceOpts {
  cell: number;
  dirs: number;
  gaps: number[];
  halo: number;
  minGap: number;
  maxLeader: number;
  W: Weights;
}

export const DEFAULTS: PlaceOpts = {
  cell: 8,
  dirs: 16,
  gaps: [12, 32, 56, 88, 130, 180],
  halo: 12,
  minGap: 22,
  maxLeader: 180,
  W: {
    occ: 10,
    halo: 2,
    leader: 0.6,
    side: 0.4,
    leaderCross: 2,
    coversPin: 6,
    moved: 1.5,
    overlap: 20,
    tight: 1,
    leadersCross: 12,
    crowd: 0.8,
    leaderThru: 12,
  },
};
const CROWD_PX = 160,
  HARD = 1e6,
  LEADER_SAMPLE_PX = 2,
  LEADER_SKIP_PX = 12,
  LANE_CELL = 0.3;
const EPS = 1e-8,
  LANE_COVER = 0.25;

/** Occupancy grid over the band: values 0..1 (max of the obstacles' weights), plus a summed-area table for O(1) rectangle sums. */
export interface Occ {
  x0: number;
  y0: number;
  cell: number;
  nx: number;
  ny: number;
  v: Float32Array;
  sat: Float64Array;
}

export function buildOcc(scene: Scene, cell: number): Occ {
  const { band } = scene,
    nx = Math.max(1, Math.ceil((band.x1 - band.x0) / cell)),
    ny = Math.max(1, Math.ceil((band.y1 - band.y0) / cell));
  const v = new Float32Array(nx * ny),
    g = { x0: band.x0, y0: band.y0, cell, nx, ny, v, sat: new Float64Array((nx + 1) * (ny + 1)) };
  const mark = (ax: number, ay: number, bx: number, by: number, ra: number, rb: number, wa: number, wb: number) => {
    const rmax = Math.max(ra, rb) + 4,
      cx0 = Math.max(0, Math.floor((Math.min(ax, bx) - rmax - band.x0) / cell)),
      cx1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx) + rmax - band.x0) / cell));
    const cy0 = Math.max(0, Math.floor((Math.min(ay, by) - rmax - band.y0) / cell)),
      cy1 = Math.min(ny - 1, Math.floor((Math.max(ay, by) + rmax - band.y0) / cell));
    const dx = bx - ax,
      dy = by - ay,
      len2 = dx * dx + dy * dy;
    for (let j = cy0; j <= cy1; j++)
      for (let i = cx0; i <= cx1; i++) {
        const px = band.x0 + (i + 0.5) * cell,
          py = band.y0 + (j + 0.5) * cell;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const ex = px - (ax + t * dx),
          ey = py - (ay + t * dy),
          r = ra + (rb - ra) * t + 4; // compared squared below: no sqrt per cell
        if (ex * ex + ey * ey <= r * r) {
          const w = wa + (wb - wa) * t,
            k = j * nx + i;
          if (w > v[k]!) v[k] = w;
        }
      }
  };
  for (const s of scene.strokes) {
    if (s.pts.length === 1) {
      const p = s.pts[0]!;
      mark(p.x, p.y, p.x, p.y, s.halfW[0]!, s.halfW[0]!, s.w[0]!, s.w[0]!);
      continue;
    }
    for (let i = 0; i + 1 < s.pts.length; i++) {
      const a = s.pts[i]!,
        b = s.pts[i + 1]!;
      mark(a.x, a.y, b.x, b.y, s.halfW[i]!, s.halfW[i + 1]!, s.w[i]!, s.w[i + 1]!);
    }
  }
  for (const d of scene.softDots) mark(d.x, d.y, d.x, d.y, d.r, d.r, 0.6, 0.6);
  const W1 = nx + 1;
  for (let j = 0; j < ny; j++) {
    let row = 0;
    for (let i = 0; i < nx; i++) {
      row += v[j * nx + i]!;
      g.sat[(j + 1) * W1 + i + 1] = g.sat[j * W1 + i + 1]! + row;
    }
  }
  return g;
}

/** Distance (px) from each grid cell centre to the nearest obstacle: an occupied cell (value >= `thresh`) or a hard rect/dot. Two-pass chamfer (3-4 weights), so it is cheap enough to run on every placement. */
export function distanceField(g: Occ, scene: Scene, thresh = LANE_CELL): Float32Array {
  const { nx, ny, cell } = g,
    d = new Float32Array(nx * ny).fill(1e9),
    A = cell,
    B = cell * Math.SQRT2;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const px = g.x0 + (i + 0.5) * cell,
        py = g.y0 + (j + 0.5) * cell;
      if (
        g.v[j * nx + i]! >= thresh ||
        scene.hardRects.some(r => px >= r.x0 && px <= r.x1 && py >= r.y0 && py <= r.y1) ||
        scene.hardDots.some(c => (px - c.x) ** 2 + (py - c.y) ** 2 <= c.r * c.r)
      )
        d[j * nx + i] = 0;
    }
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= ny ? 1e9 : d[j * nx + i]!);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      d[j * nx + i] = Math.min(d[j * nx + i]!, at(i - 1, j) + A, at(i, j - 1) + A, at(i - 1, j - 1) + B, at(i + 1, j - 1) + B);
  for (let j = ny - 1; j >= 0; j--)
    for (let i = nx - 1; i >= 0; i--)
      d[j * nx + i] = Math.min(d[j * nx + i]!, at(i + 1, j) + A, at(i, j + 1) + A, at(i + 1, j + 1) + B, at(i - 1, j + 1) + B);
  return d;
}

/** Mean occupancy (0..1) of the grid cells under a rectangle (clipped to the band; 0 outside it). */
export function rectOcc(g: Occ, r: Rect): number {
  const i0 = Math.max(0, Math.floor((r.x0 - g.x0) / g.cell)),
    i1 = Math.min(g.nx, Math.ceil((r.x1 - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((r.y0 - g.y0) / g.cell)),
    j1 = Math.min(g.ny, Math.ceil((r.y1 - g.y0) / g.cell));
  if (i1 <= i0 || j1 <= j0) return 0;
  const W1 = g.nx + 1,
    s = g.sat[j1 * W1 + i1]! - g.sat[j0 * W1 + i1]! - g.sat[j1 * W1 + i0]! + g.sat[j0 * W1 + i0]!;
  return s / ((i1 - i0) * (j1 - j0));
}
const cellAt = (g: Occ, x: number, y: number): number => {
  const i = Math.floor((x - g.x0) / g.cell),
    j = Math.floor((y - g.y0) / g.cell);
  return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : g.v[j * g.nx + i]!;
};

const rectsHit = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const rectGap = (a: Rect, b: Rect) => {
  const gx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1),
    gy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
  return Math.sqrt(gx * gx + gy * gy);
};
const circleHitsRect = (c: Circle, r: Rect) => {
  const nx = Math.max(r.x0, Math.min(c.x, r.x1)),
    ny = Math.max(r.y0, Math.min(c.y, r.y1));
  return (c.x - nx) ** 2 + (c.y - ny) ** 2 < c.r * c.r;
};
const ccw = (a: Vec, b: Vec, c: Vec) => (c.y - a.y) * (b.x - a.x) - (b.y - a.y) * (c.x - a.x);
const segsCross = (a: Vec, b: Vec, c: Vec, d: Vec) => ccw(a, c, d) * ccw(b, c, d) < 0 && ccw(a, b, c) * ccw(a, b, d) < 0;

/** Does the segment a→b pass through the rectangle's interior (slab test)? Written out per axis: this runs in the innermost placement loop and must not allocate. */
function segHitsRect(a: Vec, b: Vec, r: Rect): boolean {
  let t0 = 0,
    t1 = 1;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  if (Math.abs(dx) < 1e-9) {
    if (a.x <= r.x0 || a.x >= r.x1) return false;
  } else {
    let ta = (r.x0 - a.x) / dx,
      tb = (r.x1 - a.x) / dx;
    if (ta > tb) {
      const t = ta;
      ta = tb;
      tb = t;
    }
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 >= t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (a.y <= r.y0 || a.y >= r.y1) return false;
  } else {
    let ta = (r.y0 - a.y) / dy,
      tb = (r.y1 - a.y) / dy;
    if (ta > tb) {
      const t = ta;
      ta = tb;
      tb = t;
    }
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 >= t1) return false;
  }
  return true;
}

interface Cand {
  x: number;
  y: number;
  r: Rect;
  unary: number;
  /** where this candidate's leader meets its rectangle (the point nearest the pin) */ lx: number;
  ly: number;
}

/** Place every label. `prev` = last run's centre − pin offsets per id (keeps labels from hopping on tiny camera moves). Output is in input order. */
export function placeLabels(labels: LabelIn[], scene: Scene, prev?: ReadonlyMap<string, Vec>, opts: Partial<PlaceOpts> = {}): Placed[] {
  const o: PlaceOpts = { ...DEFAULTS, ...opts, W: { ...DEFAULTS.W, ...opts.W } };
  if (!labels.length) return [];
  const { band } = scene,
    occ = buildOcc(scene, o.cell),
    W = o.W;
  const sorted = [...labels].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // ---- candidates + unary cost
  const previous: Cand[] = [];
  const cands: Cand[][] = sorted.map((L, i) => {
    const hw = L.w / 2,
      hh = L.h / 2,
      out: Cand[] = [],
      pinRect: Rect = { x0: L.pin.x - 6, y0: L.pin.y - 6, x1: L.pin.x + 6, y1: L.pin.y + 6 };
    const candidate = (cx: number, cy: number): Cand => {
      const r: Rect = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
      const gap = Math.hypot(Math.max(0, Math.max(r.x0 - L.pin.x, L.pin.x - r.x1)), Math.max(0, Math.max(r.y0 - L.pin.y, L.pin.y - r.y1)));
      let c =
        W.occ * rectOcc(occ, r) + W.halo * rectOcc(occ, { x0: r.x0 - o.halo, y0: r.y0 - o.halo, x1: r.x1 + o.halo, y1: r.y1 + o.halo });
      c += W.leader * Math.min(2, gap / o.maxLeader);
      if (L.prefer) {
        const dx = cx - L.pin.x,
          dy = cy - L.pin.y,
          len = Math.hypot(dx, dy) || 1;
        c += (W.side * (1 - (dx * L.prefer.x + dy * L.prefer.y) / len)) / 2;
      }
      // leader (pin → nearest point of the rect) crossing lane cells; the first px by the pin are the pin's own business
      const ex = Math.min(r.x1, Math.max(r.x0, L.pin.x)),
        ey = Math.min(r.y1, Math.max(r.y0, L.pin.y)),
        ll = Math.hypot(ex - L.pin.x, ey - L.pin.y);
      if (ll > LEADER_SKIP_PX) {
        let n = 0,
          hit = 0;
        for (let s = LEADER_SKIP_PX; s < ll; s += LEADER_SAMPLE_PX) {
          n++;
          if (cellAt(occ, L.pin.x + ((ex - L.pin.x) * s) / ll, L.pin.y + ((ey - L.pin.y) * s) / ll) >= LANE_CELL) hit++;
        }
        if (n) c += W.leaderCross * (hit / n);
      }
      for (const p of sorted)
        if (p !== L && rectsHit(r, { x0: p.pin.x - 8, y0: p.pin.y - 8, x1: p.pin.x + 8, y1: p.pin.y + 8 })) c += W.coversPin;
      if (rectsHit(r, pinRect)) c += W.coversPin; // sitting on its own pin hides the pin
      if (r.x0 < band.x0 - EPS || r.x1 > band.x1 + EPS || r.y0 < band.y0 - EPS || r.y1 > band.y1 + EPS) c += HARD;
      for (const h of scene.hardRects)
        if (rectsHit(r, h)) {
          c += HARD;
          break;
        }
      for (const d of scene.hardDots)
        if (circleHitsRect(d, r)) {
          c += HARD;
          break;
        }
      return { x: cx, y: cy, r, unary: c, lx: ex, ly: ey };
    };
    // Keep the generated candidates in the band even when the pin sits at an edge.
    const push = (x: number, y: number) => {
      const cx = Math.min(band.x1 - hw, Math.max(band.x0 + hw, x));
      const cy = Math.min(band.y1 - hh, Math.max(band.y0 + hh, y));
      // The caller stores pin-relative offsets. Score the same round-trip value on every run.
      out.push(candidate(L.pin.x + (cx - L.pin.x), L.pin.y + (cy - L.pin.y)));
    };
    for (let d = 0; d < o.dirs; d++) {
      const th = (d / o.dirs) * Math.PI * 2,
        ux = Math.cos(th),
        uy = Math.sin(th),
        t = Math.min(Math.abs(ux) < 1e-9 ? Infinity : hw / Math.abs(ux), Math.abs(uy) < 1e-9 ? Infinity : hh / Math.abs(uy));
      for (const g of o.gaps) push(L.pin.x + ux * (g + t), L.pin.y + uy * (g + t));
    }
    const offset = prev?.get(L.id);
    if (offset) previous[i] = candidate(L.pin.x + offset.x, L.pin.y + offset.y);
    return out;
  });

  // ---- pair cost
  const EA: Vec = { x: 0, y: 0 },
    EB: Vec = { x: 0, y: 0 }; // scratch leader endpoints, reused by every pair() call
  const pair = (i: number, a: Cand, j: number, b: Cand): number => {
    let c = 0;
    const ov = overlapArea(a.r, b.r);
    if (ov > EPS)
      c += HARD + W.overlap * (ov / Math.min((a.r.x1 - a.r.x0) * (a.r.y1 - a.r.y0), (b.r.x1 - b.r.x0) * (b.r.y1 - b.r.y0)) + 0.25);
    else c += W.tight * Math.max(0, 1 - rectGap(a.r, b.r) / o.minGap);
    const cx = a.x - b.x,
      cy = a.y - b.y;
    c += W.crowd * Math.max(0, 1 - Math.sqrt(cx * cx + cy * cy) / CROWD_PX); // mild pull toward an even spread
    const pi = sorted[i]!.pin,
      pj = sorted[j]!.pin;
    EA.x = a.lx;
    EA.y = a.ly;
    EB.x = b.lx;
    EB.y = b.ly;
    if (segsCross(pi, EA, pj, EB)) c += W.leadersCross;
    if (segHitsRect(pi, EA, b.r)) c += W.leaderThru; // my leader runs through the other pill …
    if (segHitsRect(pj, EB, a.r)) c += W.leaderThru; // … or its leader runs through mine
    return c;
  };

  // ---- assignment: most constrained first, then a few refinement sweeps
  const n = sorted.length,
    pick: number[] = new Array(n).fill(-1);
  const choose = (i: number): number => {
    let best = -1,
      bestC = Infinity;
    cands[i]!.forEach((c, k) => {
      let t = c.unary;
      for (let j = 0; j < n; j++) if (j !== i && pick[j]! >= 0) t += pair(i, c, j, cands[j]![pick[j]!]!);
      if (t < bestC - 1e-9) {
        bestC = t;
        best = k;
      }
    });
    return best;
  };
  const order = [...sorted.keys()].sort(
    (a, b) =>
      cands[a]!.filter(c => c.unary < 1).length - cands[b]!.filter(c => c.unary < 1).length || (sorted[a]!.id < sorted[b]!.id ? -1 : 1),
  );
  for (const i of order) pick[i] = choose(i);
  for (let sweep = 0; sweep < 3; sweep++) {
    let changed = false;
    for (const i of order) {
      const k = choose(i);
      if (k !== pick[i]) {
        pick[i] = k;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const fresh = pick.map((k, i) => cands[i]![k]!);
  let layout = fresh;
  if (sorted.every((_, i) => previous[i] !== undefined)) {
    const score = (arrangement: Cand[]) =>
      arrangement.reduce((total, c, i) => {
        let cost = c.unary;
        for (let j = 0; j < i; j++) cost += pair(i, c, j, arrangement[j]!);
        return total + cost;
      }, 0);
    // Pins affect the soft score but do not count as lane coverage.
    const lanes = scene.strokes.length ? buildOcc({ ...scene, softDots: [] }, o.cell) : null;
    const coversLane = (c: Cand) => lanes !== null && rectOcc(lanes, c.r) > LANE_COVER;
    const laneCount = (arrangement: Cand[]) => arrangement.filter(coversLane).length;
    const switchCost = (from: Cand, to: Cand) => W.moved * Math.min(1, Math.hypot(to.x - from.x, to.y - from.y) / 40);
    const freshScore = score(fresh),
      freshLaneCount = laneCount(fresh);
    // Compare complete arrangements against the same deterministic solve so the winner is a fixed point.
    const canKeep = (arrangement: Cand[]) =>
      laneCount(arrangement) <= freshLaneCount &&
      score(arrangement) <= freshScore + fresh.reduce((total, c, i) => total + switchCost(arrangement[i]!, c), EPS);
    if (canKeep(previous)) layout = previous;
    else {
      // A new obstacle can invalidate just one pill. Try relocating the conflicting pills while
      // keeping all other offsets, then apply the same whole-layout comparison to that repair.
      const repaired = [...previous];
      let changed = false;
      for (const i of order) {
        const old = repaired[i]!;
        if (old.unary < HARD / 2 && !coversLane(old) && !repaired.some((other, j) => j !== i && overlapArea(old.r, other.r) > EPS))
          continue;
        let best = old,
          bestScore = Infinity;
        for (const c of [old, ...cands[i]!]) {
          let cost = c.unary + switchCost(old, c) + (coversLane(c) ? HARD / 2 : 0);
          for (let j = 0; j < n; j++) if (j !== i) cost += pair(i, c, j, repaired[j]!);
          if (cost < bestScore - EPS) {
            best = c;
            bestScore = cost;
          }
        }
        repaired[i] = best;
        changed ||= best !== old;
      }
      if (changed && canKeep(repaired)) layout = repaired;
    }
  }
  const byId = new Map<string, Placed>();
  sorted.forEach((L, i) => {
    const c = layout[i]!;
    const clashes = layout.some((other, j) => j !== i && overlapArea(c.r, other.r) > EPS);
    byId.set(L.id, { id: L.id, x: c.x, y: c.y, cost: c.unary, feasible: c.unary < HARD / 2 && !clashes });
  });
  return labels.map(L => byId.get(L.id)!);
}

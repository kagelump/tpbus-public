// Street-furniture inference from OSM: marked (zebra) crossings and BRT median platforms near boarding points.
// Everything here is derived from OSM tags + geometry, never measured. Stripe widths and the BRT platform footprint are drawing assumptions.
import { project, distToSegment, axisDeg, axisDiff, type LocPoint, type PlatformFeature } from './islands';
type LL = [number, number];
type XY = [number, number];
const RAD = Math.PI / 180;
export interface RawRoad {
  id: number;
  tags: Record<string, string>;
  geometry: LL[];
}
export interface RawCrossing {
  id: string;
  tags: Record<string, string>;
  geometry: LL[];
} // 1 point = node, >=2 = way
export interface CrossingFeature {
  id: string;
  coords: LL[];
  src: 'way' | 'node';
}
const r6 = (c: LL): LL => [+c[0].toFixed(6), +c[1].toFixed(6)];

export const underground = (t: Record<string, string>) =>
  (t.tunnel && !['no', 'building_passage', 'avalanche_protector'].includes(t.tunnel)) ||
  t.location === 'underground' ||
  Number(t.layer) < 0 ||
  t.indoor === 'yes' ||
  !!t.level;
/** A *marked* crossing: explicit zebra/ladder markings, or the common `crossing=zebra|marked`, or `crossing_ref=zebra`. Unmarked/`no`/bare `yes` are not drawn. */
export function isMarkedCrossing(t: Record<string, string>): boolean {
  if (underground(t)) return false;
  const mk = t['crossing:markings'] ?? '',
    c = t.crossing ?? '';
  if (mk === 'no' || c === 'no' || c === 'unmarked') return false;
  return /^(zebra|ladder)/.test(mk) || /^zebra/.test(c) || c === 'marked' || t.crossing_ref === 'zebra';
}
/** Second-pass-only road classes: bus turnarounds / bus-only lanes are often mapped as highway=service, slip roads as *_link. Not drawn as visible roads, so
 *  they are only added to the lane graph for stops the first pass could not place (see build-street.mjs). */
export const FALLBACK_HIGHWAYS: ReadonlySet<string> = new Set([
  'service',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
]);
/**
 * A service way inside a bus terminal: tagged for buses (bus / psv = designated, yes, or the common misspelling `designed`). Terminals such
 * as 板橋公車站 map every bus bay as highway=service + service=parking_aisle, a subtype otherwise dropped as not for buses, so without
 * this a stop inside the terminal has no road to stand on.
 */
export const busTerminalWay = (t: Record<string, string>) => t.highway === 'service' && openToBuses(t);
/** The way is open to buses by an explicit bus (else psv) tag: designated, yes, or the misspelling `designed` seen at 板橋公車站. */
export const openToBuses = (t: Record<string, string>) => /^(designated|designed|yes)$/.test(t.bus ?? t.psv ?? '');
/** Surface roads that carry traffic (what a pedestrian crosses). */
export const CARRIAGEWAY = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'busway',
  'living_street',
]);
const MAJOR = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
export const roadWidthM = (t: Record<string, string>) => {
  const l = Number(t.lanes);
  const byClass =
    t.highway === 'trunk' || t.highway === 'primary' ? 14 : t.highway === 'secondary' ? 12 : t.highway === 'tertiary' ? 10 : 7;
  return Math.max(5, Math.min(30, Number.isFinite(l) && l > 0 ? l * 3.25 : byClass));
};

export class Grid<T> {
  // segment index, 60 m cells, segments are registered in every cell their bbox touches
  cells = new Map<string, T[]>();
  add(a: XY, b: XY, v: T) {
    for (let x = Math.floor(Math.min(a[0], b[0]) / 60); x <= Math.floor(Math.max(a[0], b[0]) / 60); x++)
      for (let y = Math.floor(Math.min(a[1], b[1]) / 60); y <= Math.floor(Math.max(a[1], b[1]) / 60); y++) {
        const k = `${x},${y}`;
        (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(v);
      }
  }
  near(p: XY, rings = 1): Set<T> {
    const s = new Set<T>(),
      cx = Math.floor(p[0] / 60),
      cy = Math.floor(p[1] / 60);
    for (let dx = -rings; dx <= rings; dx++)
      for (let dy = -rings; dy <= rings; dy++) for (const v of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) s.add(v);
    return s;
  }
}
interface Seg {
  a: XY;
  b: XY;
  t: Record<string, string>;
  id: number;
}
const roadGrid = (roads: RawRoad[], m: (c: LL) => XY, keep: (t: Record<string, string>) => boolean) => {
  const g = new Grid<Seg>();
  for (const r of roads) {
    if (!keep(r.tags) || underground(r.tags)) continue;
    const p = r.geometry.map(m);
    for (let i = 1; i < p.length; i++) g.add(p[i - 1]!, p[i]!, { a: p[i - 1]!, b: p[i]!, t: r.tags, id: r.id });
  }
  return g;
};
const nearestSeg = (g: Grid<Seg>, p: XY, maxD: number, rings = 1) => {
  let best: { s: Seg; d: number } | null = null;
  for (const s of g.near(p, rings)) {
    const d = distToSegment(p, s.a, s.b);
    if (d <= maxD && (!best || d < best.d)) best = { s, d };
  }
  return best;
};

/** Crossings within `radiusM` of any boarding point. Ways keep their OSM polyline; zebra-tagged nodes without a nearby way get a short segment perpendicular to the road they sit on. */
export function buildCrossings(
  raw: RawCrossing[],
  roads: RawRoad[],
  locs: LocPoint[],
  radiusM = 130,
  lat0 = 25.04,
  lon0 = 121.55,
): { features: CrossingFeature[]; stats: Record<string, number> } {
  const m = project(lat0, lon0),
    back = ([x, y]: XY): LL => [lon0 + x / (111195 * Math.cos(lat0 * RAD)), lat0 + y / 111195];
  const lg = new Grid<XY>();
  for (const l of locs) {
    const p = m([l.lon, l.lat]);
    lg.add(p, p, p);
  }
  const nearLoc = (p: XY) => {
    for (const q of lg.near(p, Math.ceil(radiusM / 60))) if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= radiusM) return true;
    return false;
  };
  const rg = roadGrid(roads, m, t => CARRIAGEWAY.has(t.highway ?? ''));
  const out: CrossingFeature[] = [],
    wayGrid = new Grid<{ a: XY; b: XY }>();
  const stats = { ways: 0, nodes: 0, nodesNoRoad: 0, nodesDeduped: 0 };
  for (const c of raw) {
    if (c.geometry.length < 2 || !isMarkedCrossing(c.tags)) continue;
    const p = c.geometry.map(m);
    const len = p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i]![0], q[1] - p[i]![1]), 0);
    if (len < 3 || len > 60 || !nearLoc(p[Math.floor(p.length / 2)]!)) continue;
    out.push({ id: c.id, coords: c.geometry.map(r6), src: 'way' });
    stats.ways++;
    for (let i = 1; i < p.length; i++) wayGrid.add(p[i - 1]!, p[i]!, { a: p[i - 1]!, b: p[i]! });
  }
  const seen = new Grid<XY>();
  for (const c of raw) {
    if (c.geometry.length !== 1 || !isMarkedCrossing(c.tags)) continue;
    const p = m(c.geometry[0]!);
    if (!nearLoc(p)) continue;
    let dup = false;
    for (const s of wayGrid.near(p))
      if (distToSegment(p, s.a, s.b) < 4) {
        dup = true;
        break;
      }
    for (const q of seen.near(p))
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 4) {
        dup = true;
        break;
      }
    if (dup) {
      stats.nodesDeduped++;
      continue;
    }
    const r = nearestSeg(rg, p, 8);
    if (!r) {
      stats.nodesNoRoad++;
      continue;
    }
    const dx = r.s.b[0] - r.s.a[0],
      dy = r.s.b[1] - r.s.a[1],
      L = Math.hypot(dx, dy) || 1,
      nx = -dy / L,
      ny = dx / L,
      h = roadWidthM(r.s.t) / 2 + 1; // across the road, slightly past the kerb
    out.push({ id: c.id, coords: [r6(back([p[0] - nx * h, p[1] - ny * h])), r6(back([p[0] + nx * h, p[1] + ny * h]))], src: 'node' });
    seen.add(p, p, p);
    stats.nodes++;
  }
  return { features: out, stats };
}

const hasBusLane = (t: Record<string, string>) =>
  t.highway === 'busway' || Object.keys(t).some(k => /^(bus|psv):lanes/.test(k) && /designated/.test(t[k]!)) || Number(t['lanes:bus']) > 0;
export const BRT = {
  maxOffsetM: 10,
  twoWayMaxOffsetM: 4,
  minLanes: 4,
  flankMinM: 4,
  flankMaxM: 40,
  flankAxisTol: 30,
  lenM: 30,
  widthM: 3.2,
  clusterM: 22,
};
/**
 * ASSUMPTION (product decision, not surveyed): a boarding point sitting in the middle of the carriageway on a bus lane stands on a BRT median platform.
 * (a) the nearest bus-lane way is a separate busway / one-way bus-lane carriageway within 6 m and a major carriageway flanks the stop on BOTH sides, or
 * (b) the nearest bus-lane way is a two-way road of >=4 lanes and the stop is within 4 m of its centreline.
 * Footprint: a 3.2 m x 30 m island aligned with the road, merged when two directions' stops share one island. Locations that already have a mapped OSM platform are skipped.
 */
export function inferBrtMedians(
  roads: RawRoad[],
  locs: LocPoint[],
  skip: Set<string>,
  lat0 = 25.04,
  lon0 = 121.55,
): { features: PlatformFeature[]; stats: Record<string, number> } {
  const m = project(lat0, lon0),
    back = ([x, y]: XY): LL => [lon0 + x / (111195 * Math.cos(lat0 * RAD)), lat0 + y / 111195];
  const bus = roadGrid(roads, m, hasBusLane),
    flank = roadGrid(roads, m, t => MAJOR.has(t.highway ?? ''));
  const stats = { candidates: 0, viaBusway: 0, viaCentreline: 0, notFlanked: 0, islands: 0 };
  type H = { l: LocPoint; p: XY; axis: number };
  const hits: H[] = [];
  for (const l of locs) {
    if (skip.has(l.id)) continue;
    const p = m([l.lon, l.lat]);
    const r = nearestSeg(bus, p, BRT.maxOffsetM);
    if (!r) continue;
    stats.candidates++;
    const ax = axisDeg(r.s.a, r.s.b),
      t = r.s.t,
      twoWay = t.highway !== 'busway' && t.oneway !== 'yes' && t.oneway !== '-1';
    if (twoWay) {
      if (r.d <= BRT.twoWayMaxOffsetM && Number(t.lanes) >= BRT.minLanes) {
        hits.push({ l, p, axis: ax });
        stats.viaCentreline++;
      }
      continue;
    }
    const rad = ax * RAD,
      nx = Math.cos(rad),
      ny = -Math.sin(rad);
    let left = false,
      right = false; // unit normal to the axis
    for (const s of flank.near(p, 1)) {
      if (s.id === r.s.id || axisDiff(axisDeg(s.a, s.b), ax) > BRT.flankAxisTol) continue;
      const d = distToSegment(p, s.a, s.b);
      if (d < BRT.flankMinM || d > BRT.flankMaxM) continue;
      const mid: XY = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
      if ((mid[0] - p[0]) * nx + (mid[1] - p[1]) * ny > 0) left = true;
      else right = true;
    }
    if (left && right) {
      hits.push({ l, p, axis: ax });
      stats.viaBusway++;
    } else stats.notFlanked++;
  }
  // merge hits that share one island (same axis, close together)
  const used = new Set<number>(),
    features: PlatformFeature[] = [];
  hits.forEach((_, i) => {
    if (used.has(i)) return;
    const grp = [i];
    used.add(i);
    for (let k = 0; k < grp.length; k++)
      hits.forEach((o, j) => {
        if (
          !used.has(j) &&
          axisDiff(o.axis, hits[grp[k]!]!.axis) < 20 &&
          Math.hypot(o.p[0] - hits[grp[k]!]!.p[0], o.p[1] - hits[grp[k]!]!.p[1]) <= BRT.clusterM
        ) {
          used.add(j);
          grp.push(j);
        }
      });
    const mem = grp.map(g => hits[g]!),
      cx = mem.reduce((s, q) => s + q.p[0], 0) / mem.length,
      cy = mem.reduce((s, q) => s + q.p[1], 0) / mem.length,
      ax = mem[0]!.axis,
      rad = ax * RAD,
      ux = Math.sin(rad),
      uy = Math.cos(rad);
    const along = mem.map(q => (q.p[0] - cx) * ux + (q.p[1] - cy) * uy),
      half = Math.max(BRT.lenM, Math.max(...along) - Math.min(...along) + 16) / 2,
      w = BRT.widthM / 2,
      vx = uy,
      vy = -ux;
    const c = (a: number, b: number): LL => r6(back([cx + ux * a + vx * b, cy + uy * a + vy * b]));
    features.push({
      id: `brt:${mem[0]!.l.id}`,
      kind: 'brt',
      coords: [c(-half, -w), c(half, -w), c(half, w), c(-half, w), c(-half, -w)],
      locs: [...new Set(mem.map(q => q.l.id))],
      closed: true,
    });
    stats.islands++;
  });
  return { features, stats };
}

/** k: 'out' = the road buses take after the stop, 'in' = the road they arrive on; both are listed starting AT the stop and running away from it. Fallback (compass-only) lanes are split the same way. */
export interface LaneFeature {
  lid: string;
  coords: LL[];
  way?: number;
  hw?: string;
  k?: 'in' | 'out';
  w?: number;
}
export const LANE = {
  visibleM: 15,
  maxDistM: 22,
  axisTolDeg: 40,
  backM: 60,
  aheadM: 450,
  minAheadM: 40,
  offsetOneWayM: 0,
  offsetTwoWayM: 6.5,
};
const BEAR: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
/**
 * The carriageway a boarding point's buses run on: of the road ways within 22 m whose direction of travel agrees with the stop's
 * compass bearing (one-way ways must agree with their own direction), the one whose right-hand kerb the stop stands at (|right offset - half width| smallest, left-of-centre penalised); a busway is then swapped for the closest visible (tertiary-or-larger) carriageway within 15 m of the stop, if any, since the app draws the busway as a light minor road. Returns that stretch of the way, oriented along travel (the app fades it out along its length) and
 * drawn as the whole carriageway: centred on a one-way road, the right-hand half (6.5 m right of the centreline) on a two-way road. Stylised, not surveyed.
 */
export function buildLanes(
  roads: RawRoad[],
  locs: LocPoint[],
  lat0 = 25.04,
  lon0 = 121.55,
): { features: LaneFeature[]; stats: Record<string, number> } {
  const m = project(lat0, lon0),
    back = ([x, y]: XY): LL => [lon0 + x / (111195 * Math.cos(lat0 * RAD)), lat0 + y / 111195];
  const g = new Grid<{ r: number; i: number }>(),
    ways = roads.filter(r => CARRIAGEWAY.has(r.tags.highway ?? '') && !underground(r.tags)).map(r => ({ r, p: r.geometry.map(m) }));
  ways.forEach((w, r) => {
    for (let i = 1; i < w.p.length; i++) g.add(w.p[i - 1]!, w.p[i]!, { r, i });
  });
  const jk = ([x, y]: XY) => `${Math.round(x * 2)},${Math.round(y * 2)}`,
    junc = new Map<string, Set<number>>(); // vertices of tertiary-or-larger roads, 0.5 m buckets → way ids
  ways.forEach((w, r) => {
    if (!MAJOR.has(w.r.tags.highway ?? '')) return;
    for (const q of w.p) {
      const k = jk(q);
      (junc.get(k) ?? junc.set(k, new Set()).get(k)!).add(r);
    }
  });
  const out: LaneFeature[] = [],
    stats = { located: 0, noBearing: 0, noRoad: 0, cutAtJunction: 0, busToVisible: 0, busToOpposite: 0 };
  for (const l of locs) {
    const b = BEAR[l.bearing];
    if (b === undefined) {
      stats.noBearing++;
      continue;
    }
    const p = m([l.lon, l.lat]),
      bx = Math.sin(b * RAD),
      by = Math.cos(b * RAD);
    let best: { r: number; i: number; d: number; fwd: boolean; cost: number } | null = null;
    for (const c of g.near(p, 1)) {
      const w = ways[c.r]!,
        a = w.p[c.i - 1]!,
        e = w.p[c.i]!,
        d = distToSegment(p, a, e);
      if (d > LANE.maxDistM) continue;
      const dot = (e[0] - a[0]) * bx + (e[1] - a[1]) * by,
        len = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1;
      if (Math.abs(dot) / len < Math.cos(LANE.axisTolDeg * RAD)) continue;
      const ow = w.r.tags.oneway === 'yes' || w.r.tags.highway === 'busway' ? 1 : w.r.tags.oneway === '-1' ? -1 : 0,
        fwd = dot > 0;
      if ((ow === 1 && !fwd) || (ow === -1 && fwd)) continue;
      // Kerb-side rule: a stop stands at the RIGHT edge of its own carriageway, so prefer the way whose half-width matches the stop's right-hand offset;
      // a way the stop is on the left of (or far from its edge) is another carriageway. A busway within 8 m wins outright: BRT buses run on it.
      const L = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1,
        side = (((p[0] - a[0]) * (e[1] - a[1]) - (p[1] - a[1]) * (e[0] - a[0])) / L) * (fwd ? 1 : -1); // + = right of travel
      const cost = Math.abs(side - roadWidthM(w.r.tags) / 2) + (side < -2 ? 30 : 0) + (w.r.tags.highway === 'busway' ? 12 : 0); // visible dark carriageways first; a busway (drawn narrow) only when nothing else fits
      if (!best || cost < best.cost) best = { r: c.r, i: c.i, d, fwd, cost };
    }
    // A busway is drawn as a light minor road, so it is not the visible road. Move to the closest visible (tertiary-or-larger) carriageway within
    // VISIBLE_M of the stop; one running the stop's way is preferred (6 m credit), but an opposite one-way carriageway still counts. No such road: keep the busway.
    if (best && ways[best.r]!.r.tags.highway === 'busway') {
      let alt: { r: number; i: number; d: number; fwd: boolean; cost: number } | null = null;
      for (const c of g.near(p, 1)) {
        const w = ways[c.r]!;
        if (!MAJOR.has(w.r.tags.highway ?? '')) continue;
        const a = w.p[c.i - 1]!,
          e = w.p[c.i]!,
          d = distToSegment(p, a, e);
        if (d > LANE.visibleM) continue;
        const dot = (e[0] - a[0]) * bx + (e[1] - a[1]) * by,
          len = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1;
        if (Math.abs(dot) / len < Math.cos(LANE.axisTolDeg * RAD)) continue;
        const ow = w.r.tags.oneway === 'yes' ? 1 : w.r.tags.oneway === '-1' ? -1 : 0,
          fwd = dot > 0,
          cost = d + ((ow === 1 && !fwd) || (ow === -1 && fwd) ? 6 : 0);
        if (!alt || cost < alt.cost) alt = { r: c.r, i: c.i, d, fwd, cost };
      }
      if (alt) {
        best = alt;
        stats.busToVisible++;
        if (alt.cost - alt.d > 0) stats.busToOpposite++;
      }
    }
    if (!best) {
      stats.noRoad++;
      continue;
    }
    const w = ways[best.r]!,
      oneWay = w.r.tags.oneway === 'yes' || w.r.tags.oneway === '-1' || w.r.tags.highway === 'busway',
      off = oneWay ? LANE.offsetOneWayM : LANE.offsetTwoWayM;
    const poly = best.fwd ? w.p : [...w.p].reverse(),
      segI = best.fwd ? best.i : w.p.length - best.i; // segment (segI-1 → segI) in travel order
    // arc position of the stop's projection, then take ±halfLen around it
    const cum = [0];
    for (let k = 1; k < poly.length; k++) cum.push(cum[k - 1]! + Math.hypot(poly[k]![0] - poly[k - 1]![0], poly[k]![1] - poly[k - 1]![1]));
    const a = poly[segI - 1]!,
      e = poly[segI]!,
      sl = cum[segI]! - cum[segI - 1]!,
      t = sl ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (e[0] - a[0]) + (p[1] - a[1]) * (e[1] - a[1])) / (sl * sl))) : 0,
      s0 = cum[segI - 1]! + t * sl;
    const at = (s: number): XY => {
      s = Math.max(0, Math.min(cum[cum.length - 1]!, s));
      let k = 1;
      while (k < cum.length - 1 && cum[k]! < s) k++;
      const f = (s - cum[k - 1]!) / (cum[k]! - cum[k - 1]! || 1);
      return [poly[k - 1]![0] + (poly[k]![0] - poly[k - 1]![0]) * f, poly[k - 1]![1] + (poly[k]![1] - poly[k - 1]![1]) * f];
    };
    let sEnd = s0 + LANE.aheadM;
    for (let k = 0; k < cum.length; k++) {
      if (cum[k]! < s0 + LANE.minAheadM || cum[k]! >= sEnd) continue;
      const ids = junc.get(jk(poly[k]!));
      if (ids && [...ids].some(id => id !== best!.r)) {
        sEnd = cum[k]!;
        stats.cutAtJunction++;
        break;
      }
    }
    const pts: XY[] = [at(s0 - LANE.backM)];
    for (let k = 0; k < cum.length; k++) if (cum[k]! > s0 - LANE.backM && cum[k]! < sEnd) pts.push(poly[k]!);
    pts.push(at(sEnd));
    const sh = pts.map((q, k) => {
      const u = pts[Math.min(k + 1, pts.length - 1)]!,
        v = pts[Math.max(k - 1, 0)]!,
        dx = u[0] - v[0],
        dy = u[1] - v[1],
        L = Math.hypot(dx, dy) || 1;
      return back([q[0] + (dy / L) * off, q[1] - (dx / L) * off]);
    }); // right of travel = (dy, -dx)
    if (sh.length >= 2) {
      out.push({ lid: l.id, coords: sh.map(r6), way: w.r.id, hw: w.r.tags.highway });
      stats.located++;
    }
  }
  return { features: out, stats };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Route-driven lanes: follow the road graph from the stop toward the NEXT stops of its routes (out) and back toward the PREVIOUS stops (in).
// ---------------------------------------------------------------------------------------------------------------------------------------
export interface Neighbors {
  nexts: LL[];
  prevs: LL[];
} // [lon,lat] of the closest next / previous stop >= 60 m away, one per distinct route direction
export const RLANE = {
  out: { maxM: 450, reachM: 35, lostM: 140 },
  in: { maxM: 220, reachM: 35, lostM: 100 },
  continuity: 25,
  wrongWayCost: 6,
  maxBranches: 3,
  angleW: 0.15,
  contraCost: 40,
  minProgressM: 15,
  overshootW: 1,
  bearingTolDeg: 60,
  hopSlackM: 3,
  hopTurnDeg: 60,
};
const angDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
const hdg = (a: XY, b: XY) => (Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD + 360) % 360;
interface Edge {
  a: XY;
  b: XY;
  from: string;
  to: string;
  way: number;
  name: string;
  tags: Record<string, string>;
  len: number;
  contra?: true;
}
interface Graph {
  grid: Grid<Edge>;
  outE: Map<string, Edge[]>;
  inE: Map<string, Edge[]>;
}

/** Length of a lane branch the client draws (TOKENS.lane.fadeLenM) and the fixed wash width (tune.washWidth) it falls back to; second-pass lanes use their road's width instead. */
const DRAWN_M = 180,
  WASH_M = 12.5;
export function buildRouteLanes(
  roads: RawRoad[],
  locs: LocPoint[],
  nb: Map<string, Neighbors>,
  lat0 = 25.04,
  lon0 = 121.55,
  extraHighways: ReadonlySet<string> = new Set(),
): { features: LaneFeature[]; stats: Record<string, number> } {
  const m = project(lat0, lon0),
    back = ([x, y]: XY): LL => [lon0 + x / (111195 * Math.cos(lat0 * RAD)), lat0 + y / 111195];
  const key = ([x, y]: XY) => `${Math.round(x * 2)},${Math.round(y * 2)}`;
  const GRAPH = (t: Record<string, string>) =>
    (CARRIAGEWAY.has(t.highway ?? '') || extraHighways.has(t.highway ?? '')) && t.highway !== 'busway' && !underground(t); // the busway is drawn light: never highlighted
  // Two graphs: the legal one, and a contraflow one that also lets buses run against one-way roads. Taipei has median contraflow bus lanes (e.g. westbound on
  // one-way-eastbound Xinyi Rd) that OSM often does not tag; the contraflow graph is only tried when route evidence finds no legal way (see below).
  const mk = (): Graph => ({ grid: new Grid<Edge>(), outE: new Map(), inE: new Map() }),
    G = mk(),
    GC = mk();
  const add = (g: Graph, e: Edge) => {
    (g.outE.get(e.from) ?? g.outE.set(e.from, []).get(e.from)!).push(e);
    (g.inE.get(e.to) ?? g.inE.set(e.to, []).get(e.to)!).push(e);
    g.grid.add(e.a, e.b, e);
  };
  for (const r of roads) {
    if (!GRAPH(r.tags)) continue;
    const p = r.geometry.map(m),
      ow = r.tags.oneway === 'yes' ? 1 : r.tags.oneway === '-1' ? -1 : 0;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1]!,
        b = p[i]!,
        len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!len) continue;
      const ka = key(a),
        kb = key(b),
        base = { way: r.id, name: r.tags.name ?? '', tags: r.tags, len };
      const fwd: Edge = { ...base, a, b, from: ka, to: kb },
        rev: Edge = { ...base, a: b, b: a, from: kb, to: ka };
      if (ow >= 0) {
        add(G, fwd);
        add(GC, fwd);
      } else add(GC, { ...fwd, contra: true });
      if (ow <= 0) {
        add(G, rev);
        add(GC, rev);
      } else add(GC, { ...rev, contra: true });
    }
  }
  const stats = {
      located: 0,
      noNeighbors: 0,
      noRoad: 0,
      outBranches: 0,
      inBranches: 0,
      contraflowBranches: 0,
      bestEffortBranches: 0,
      loopBranches: 0,
    },
    out: LaneFeature[] = [];
  const offOf = (t: Record<string, string>) => (t.oneway === 'yes' || t.oneway === '-1' ? LANE.offsetOneWayM : LANE.offsetTwoWayM);
  const walk = (g: Graph, start: Edge, s0: number, target: XY, dir: 'out' | 'in', cfg: { maxM: number; reachM: number; lostM: number }) => {
    // dir 'out': move along edges toward `target`; dir 'in': move AGAINST edges (back toward the previous stop). Returns vertices (with the road's offset) starting at the stop.
    const pts: { p: XY; off: number; wd: number }[] = [];
    let cur = start,
      total = 0,
      best = 1e9,
      first = true,
      node: string;
    const at = (e: Edge, s: number): XY => [e.a[0] + ((e.b[0] - e.a[0]) * s) / e.len, e.a[1] + ((e.b[1] - e.a[1]) * s) / e.len];
    pts.push({ p: at(cur, s0), off: offOf(cur.tags), wd: roadWidthM(cur.tags) });
    for (let guard = 0; guard < 400; guard++) {
      const endP = dir === 'out' ? cur.b : cur.a;
      node = dir === 'out' ? cur.to : cur.from;
      const segLen = first ? (dir === 'out' ? cur.len - s0 : s0) : cur.len;
      total += segLen;
      first = false;
      const tClose =
        ((target[0] - cur.a[0]) * (cur.b[0] - cur.a[0]) + (target[1] - cur.a[1]) * (cur.b[1] - cur.a[1])) / (cur.len * cur.len);
      if (
        distToSegment(target, cur.a, cur.b) <= cfg.reachM &&
        tClose > 0 &&
        tClose < 1 &&
        (dir === 'out' ? tClose * cur.len > (start === cur ? s0 : 0) : tClose * cur.len < (start === cur ? s0 : cur.len))
      ) {
        // the target is alongside this edge: end at its foot
        pts.push({ p: at(cur, tClose * cur.len), off: offOf(cur.tags), wd: roadWidthM(cur.tags) });
        break;
      }
      pts.push({ p: endP, off: offOf(cur.tags), wd: roadWidthM(cur.tags) });
      const dT = Math.hypot(endP[0] - target[0], endP[1] - target[1]);
      best = Math.min(best, dT);
      if (total >= cfg.maxM || dT <= cfg.reachM || dT > best + cfg.lostM) break;
      const cands = (dir === 'out' ? g.outE : g.inE).get(node)?.filter(e => !(dir === 'out' ? e.to === cur.from : e.from === cur.to)) ?? [];
      if (!cands.length) break;
      const toT = hdg(endP, target);
      let pick = cands[0]!,
        pc = Infinity;
      for (const e of cands) {
        const mv = dir === 'out' ? hdg(e.a, e.b) : hdg(e.b, e.a),
          c =
            angDiff(mv, toT) -
            (e.way === cur.way || (e.name && e.name === cur.name) ? RLANE.continuity : 0) +
            (e.contra && !cur.contra ? RLANE.contraCost : 0);
        if (c < pc) {
          pc = c;
          pick = e;
        }
      }
      cur = pick;
    }
    return pts;
  };
  const shift = (pts: { p: XY; off: number; wd: number }[], travelFlip: boolean): LL[] =>
    pts.map((q, k) => {
      // right of the bus's travel; 'in' branches are walked against travel, so flip the side
      const u = pts[Math.min(k + 1, pts.length - 1)]!.p,
        v = pts[Math.max(k - 1, 0)]!.p,
        dx = u[0] - v[0],
        dy = u[1] - v[1],
        L = Math.hypot(dx, dy) || 1,
        sg = travelFlip ? -1 : 1;
      return r6(back([q.p[0] + sg * (dy / L) * q.off, q.p[1] - sg * (dx / L) * q.off]));
    });
  for (const l of locs) {
    const n = nb.get(l.id);
    if (!n || (!n.nexts.length && !n.prevs.length)) {
      stats.noNeighbors++;
      continue;
    }
    const p = m([l.lon, l.lat]),
      seen = new Set<string>();
    let any = false;
    const branches = (g: Graph, dir: 'out' | 'in', targets: LL[], strict: boolean, loop = false) => {
      const res: { coords: LL[]; e: Edge; sig: string; wd: number }[] = [];
      for (const tll of targets) {
        if (res.length >= RLANE.maxBranches) break;
        const T = m(tll),
          toT = hdg(p, T);
        // start edge: within 22 m, kerb-side rule + agreement with the heading to the target (travel direction for 'out'; reversed for 'in')
        // The stop's compass bearing is the buses' travel direction AT the stop, and the start edge is always taken in travel direction (an 'in' walk goes
        // backward over it), so an edge more than bearingTolDeg off the bearing is a crossing road, not the stop's carriageway. Such edges only count when
        // no edge agrees with the bearing (or the stop has none). Without this, a median stop (left of its one-way carriageway, so charged the kerb-side
        // penalty) lost to the crossing road through the junction next to it (Minquan @ Songjiang: westbound island stop started on northbound Songjiang).
        const lb = BEAR[l.bearing];
        type Start = { e: Edge; s: number; cost: number };
        let bestE: Start | null = null,
          bestOff: Start | null = null;
        for (const e of g.grid.near(p, 1)) {
          const d = distToSegment(p, e.a, e.b);
          if (d > LANE.maxDistM) continue;
          const ang = angDiff(hdg(e.a, e.b), dir === 'out' ? toT : (toT + 180) % 360);
          const offBearing = lb !== undefined && angDiff(hdg(e.a, e.b), lb) > RLANE.bearingTolDeg;
          // `loop`: the target may lie behind the bus (a one-way loop or turnaround), so keep the stop's own carriageway even when it heads away.
          if (ang > 100 && !(loop && lb !== undefined && !offBearing)) continue;
          // A contraflow start must run the way the stop faces: an unmapped bus lane carries buses in the stop's own direction. Against the
          // bearing it is a one-way road walked backwards (Songshan Airport's one-way loop: an 'in' branch up the exit road, crossing the 'out' one).
          if (e.contra && offBearing) continue;
          // side is measured against the edge's infinite line, so it only means "kerb" when the stop is ALONGSIDE the edge: a stub that merely
          // ends near the stop (e.g. a side street leaving the junction diagonally) would otherwise look like a perfect kerb. Charge the overshoot.
          const side = ((p[0] - e.a[0]) * (e.b[1] - e.a[1]) - (p[1] - e.a[1]) * (e.b[0] - e.a[0])) / e.len,
            along = ((p[0] - e.a[0]) * (e.b[0] - e.a[0]) + (p[1] - e.a[1]) * (e.b[1] - e.a[1])) / e.len;
          const cost =
            Math.abs(side - roadWidthM(e.tags) / 2) +
            (side < -2 ? 30 : 0) +
            ang * RLANE.angleW +
            Math.max(0, -along, along - e.len) * RLANE.overshootW;
          const cur = offBearing ? bestOff : bestE;
          if (!cur || cost < cur.cost) {
            const t = Math.max(0, Math.min(e.len, ((p[0] - e.a[0]) * (e.b[0] - e.a[0]) + (p[1] - e.a[1]) * (e.b[1] - e.a[1])) / e.len));
            if (offBearing) bestOff = { e, s: t, cost };
            else bestE = { e, s: t, cost };
          }
        }
        bestE ??= bestOff;
        if (!bestE) continue;
        // The best-scoring edge may START (out) / END (in) well away from the stop, e.g. the loop of a bus turnaround whose first node is 20 m ahead of the stop:
        // the branch would then begin there and leave a gap between the stop and its highlight. Hop back (out) / ahead (in) over the connecting edges while the stop
        // lies outside the edge, so the branch starts at the stop's foot point on its own road.
        for (let hop = 0; hop < 3; hop++) {
          const e0: Edge = bestE.e,
            tUn = ((p[0] - e0.a[0]) * (e0.b[0] - e0.a[0]) + (p[1] - e0.a[1]) * (e0.b[1] - e0.a[1])) / e0.len;
          if (dir === 'out' ? tUn >= -RLANE.hopSlackM : tUn <= e0.len + RLANE.hopSlackM) break;
          let nx: Edge | null = null,
            nd = distToSegment(p, e0.a, e0.b);
          for (const c of ((dir === 'out' ? g.inE.get(e0.from) : g.outE.get(e0.to)) ?? []) as Edge[]) {
            if (dir === 'out' ? c.from === e0.to : c.to === e0.from) continue;
            const d = distToSegment(p, c.a, c.b);
            if (d > LANE.maxDistM || d >= nd) continue;
            if (lb !== undefined && angDiff(hdg(c.a, c.b), lb) > RLANE.bearingTolDeg) continue;
            if (angDiff(hdg(c.a, c.b), hdg(e0.a, e0.b)) > RLANE.hopTurnDeg) continue;
            nx = c;
            nd = d;
          } // only along a continuation of the road, never a sharp turn onto a side stub
          if (!nx) break;
          bestE = {
            e: nx,
            s: Math.max(0, Math.min(nx.len, ((p[0] - nx.a[0]) * (nx.b[0] - nx.a[0]) + (p[1] - nx.a[1]) * (nx.b[1] - nx.a[1])) / nx.len)),
            cost: bestE.cost,
          };
        }
        // 'out' uses the edge in its own direction; 'in' walks backward over an edge that, in the bus's direction, ENDS near the stop
        const pts = walk(g, bestE.e, bestE.s, T, dir, RLANE[dir]);
        if (pts.length < 2) continue;
        const e = pts[pts.length - 1]!.p;
        // strict: a branch that does not get closer to the stop it heads for is likely the wrong road (e.g. a one-way carriageway the buses run against)
        if (strict && Math.hypot(e[0] - T[0], e[1] - T[1]) > Math.hypot(p[0] - T[0], p[1] - T[1]) - RLANE.minProgressM) continue;
        const sig = `${dir}:${Math.round(e[0] / 30)},${Math.round(e[1] / 30)}`;
        if (seen.has(sig) || res.some(r => r.sig === sig)) continue; // branches that end in the same place are one road
        // mean width of the roads the branch runs on over the stretch that is actually drawn (the client cuts branches to DRAWN_M), so a branch that leaves a
        // narrow service road onto a wide street is not drawn as wide as only its first road
        let wsum = 0,
          lsum = 0;
        for (let i = 1; i < pts.length && lsum < DRAWN_M; i++) {
          const sl = Math.min(Math.hypot(pts[i]!.p[0] - pts[i - 1]!.p[0], pts[i]!.p[1] - pts[i - 1]!.p[1]), DRAWN_M - lsum);
          wsum += sl * pts[i]!.wd;
          lsum += sl;
        }
        res.push({ coords: shift(pts, dir === 'in'), e: bestE.e, sig, wd: lsum > 0 ? wsum / lsum : pts[0]!.wd });
      }
      return res;
    };
    for (const [dir, targets] of [
      ['out', n.nexts],
      ['in', n.prevs],
    ] as const) {
      // legal roads that get closer to the route's stops; else an unmapped contraflow bus lane; else (loops, turnarounds) the old best effort along legal roads;
      // else the same along the stop's own carriageway even though the stop it heads for lies behind (a one-way loop: the bus goes round it)
      let res = branches(G, dir, targets, true);
      if (!res.length && targets.length) {
        res = branches(GC, dir, targets, true);
        stats.contraflowBranches += res.length;
        if (!res.length) {
          res = branches(G, dir, targets, false);
          stats.bestEffortBranches += res.length;
          // loop mode only differs where the stop has a compass bearing (it keeps the carriageway that agrees with it)
          if (!res.length && BEAR[l.bearing] !== undefined) {
            res = branches(G, dir, targets, false, true);
            stats.loopBranches += res.length;
          }
        }
      }
      for (const r of res) {
        seen.add(r.sig);
        out.push({
          lid: l.id,
          coords: r.coords,
          way: r.e.way,
          hw: r.e.tags.highway,
          k: dir,
          ...(extraHighways.size ? { w: Math.min(WASH_M, Math.round((r.wd + 1) * 2) / 2) } : {}),
        });
        any = true;
        stats[dir === 'out' ? 'outBranches' : 'inBranches']++;
      }
    }
    if (any) stats.located++;
    else stats.noRoad++;
  }
  return { features: out, stats };
}
/** Compass-only fallback lanes (one polyline passing the stop) → an 'in' and an 'out' half that both start at the stop. */
export function splitAtStop(f: LaneFeature, stop: LL): LaneFeature[] {
  // nearest SEGMENT, so both halves begin exactly at the stop's foot point
  let si = 0,
    sd = Infinity,
    sf: LL = f.coords[0]!;
  for (let i = 1; i < f.coords.length; i++) {
    const a = f.coords[i - 1]!,
      b = f.coords[i]!,
      dx = b[0] - a[0],
      dy = b[1] - a[1],
      L = dx * dx + dy * dy,
      t = L ? Math.max(0, Math.min(1, ((stop[0] - a[0]) * dx + (stop[1] - a[1]) * dy) / L)) : 0,
      q: LL = [a[0] + t * dx, a[1] + t * dy],
      d = Math.hypot(stop[0] - q[0], stop[1] - q[1]);
    if (d < sd) {
      sd = d;
      si = i;
      sf = q;
    }
  }
  const out: LaneFeature[] = [],
    ahead = [sf, ...f.coords.slice(si)],
    behind = [sf, ...f.coords.slice(0, si).reverse()];
  if (ahead.length >= 2) out.push({ ...f, coords: ahead, k: 'out' });
  if (behind.length >= 2) out.push({ ...f, coords: behind, k: 'in' });
  return out;
}

/**
 * Lane branches for every stop: the normal pass on `roads`, then a second pass for the stops it could not place, on a graph that also has `serviceRoads` (service roads
 * and *_link ramps: bus turnarounds are often mapped that way). Second-pass features carry `w`, the highlight width in metres. A raw street file without
 * `serviceRoads` (legacy) simply gets no second pass.
 */
export function buildRouteLanesTwoPass(
  roads: RawRoad[],
  serviceRoads: RawRoad[] | undefined,
  locs: LocPoint[],
  nb: Map<string, Neighbors>,
): { features: LaneFeature[]; stats: Record<string, number> } {
  const rl = buildRouteLanes(roads, locs, nb),
    placed = new Set(rl.features.map(f => f.lid));
  const missing = locs.filter(l => {
    const n = nb.get(l.id);
    return !placed.has(l.id) && !!n && (n.nexts.length > 0 || n.prevs.length > 0);
  });
  const rl2 = serviceRoads
    ? buildRouteLanes([...roads, ...serviceRoads], missing, nb, undefined, undefined, FALLBACK_HIGHWAYS)
    : { features: [] as LaneFeature[], stats: {} as Record<string, number> };
  const got = new Set(rl2.features.map(f => f.lid)).size;
  return {
    features: [...rl.features, ...rl2.features],
    stats: {
      ...rl.stats,
      located: rl.stats.located! + got,
      noRoad: rl.stats.noRoad! - got,
      outBranches: rl.stats.outBranches! + (rl2.stats.outBranches ?? 0),
      inBranches: rl.stats.inBranches! + (rl2.stats.inBranches ?? 0),
      contraflowBranches: rl.stats.contraflowBranches! + (rl2.stats.contraflowBranches ?? 0),
      bestEffortBranches: rl.stats.bestEffortBranches! + (rl2.stats.bestEffortBranches ?? 0),
      loopBranches: rl.stats.loopBranches! + (rl2.stats.loopBranches ?? 0),
      secondPassAttempted: missing.length,
      secondPassPlaced: got,
      secondPassFeatures: rl2.features.length,
    },
  };
}

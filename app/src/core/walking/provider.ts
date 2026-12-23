// Walking times and paths for the journey planner and the map: the WalkProvider contract and its two providers.
//
// - `straightWalks()` is today's estimate (core/walk.ts): straight-line metres stretched by WALK_DETOUR. Always available; every
//   walk it gives says `source: 'straight'` and has a wide uncertainty, and the UI must label it approximate (never present a
//   straight connector as walking directions).
// - `routedWalks(graph)` walks the OSM pedestrian graph (graph.ts): real streets, sidewalks, crossings, stairs. Where a point is
//   off the graph (more than SNAP_MAX_M from any walkable way, islands of it not counted: WalkGraph.minComponentNodes), that one
//   walk falls back to the straight estimate and says so.
//
// A walk carries its ends rather than its line: `path(from, to)` recomputes the line on demand (one A* search, a few ms), so the
// router can hold thousands of walks without their geometry. Pure: no DOM, no network.
import { distM } from '../geo';
import { WALK_DETOUR, WALK_M_PER_MIN } from '../walk';
import { PACE_SPREAD, SIDE_SWITCH_S, SNAP_MAX_M, WALK_M_PER_S, type Snap, type WalkGraph } from './graph';
import { F_ONEWAY, WalkKind, metres } from './pack';

export interface WalkPoint {
  lat: number;
  lon: number;
}

/** Where a walk's numbers come from: the walking graph, or the straight-line estimate. */
export type WalkSource = 'routed' | 'straight';

export interface Walk {
  /** Seconds on foot, including expected waits at crossings and the time stairs and lifts take. */
  s: number;
  /** Metres walked (routed), or the straight line stretched by WALK_DETOUR (straight). */
  m: number;
  source: WalkSource;
  /** How many seconds `s` may be off either way: pace, signal waits, the bits off the mapped ways; wide for straight walks. */
  uncertaintyS: number;
  /** Street crossings on the way (routed only; 0 when unknown). */
  crossings: number;
  /** The way has stairs (routed only): matters for wheelchairs, prams and luggage. */
  steps: boolean;
  /** The walk's ends: `path(from, to)` gives its line. */
  from: WalkPoint;
  to: WalkPoint;
}

/** Points the provider has prepared to walk to (stops): snapped once, reused by every search. */
export interface WalkTargets {
  readonly size: number;
  readonly lat: ArrayLike<number>;
  readonly lon: ArrayLike<number>;
}

export interface ReachOptions {
  /** Walk from each target to the point instead (egress: from the last stop to the destination). One-way ways flip. */
  toPoint?: boolean;
  /** Leave out walks longer than this many metres (the router's short-walk pass: 350 m). */
  maxM?: number;
}

/** reach() as flat arrays: the router's hot path. Build a Walk only for the legs it keeps, with `walkOf`. */
export interface ReachTimes {
  target: Int32Array;
  s: Float32Array;
  m: Float32Array;
  /** 1 where that walk fell back to the straight estimate (the target is off the graph). */
  straight: Uint8Array;
  walkOf(k: number): Walk;
}

export interface WalkProvider {
  /** 'routed' when a walking graph is loaded; single walks may still fall back to 'straight'. */
  readonly source: WalkSource;
  /** Prepares points to walk to, in a fixed order: results name them by index. */
  targets(lat: ArrayLike<number>, lon: ArrayLike<number>): WalkTargets;
  /** targets(), a slice at a time: awaits `pause()` whenever a slice has run `sliceMs`, so a page stays responsive (~0.3 s in all). */
  targetsInSlices(lat: ArrayLike<number>, lon: ArrayLike<number>, pause: () => Promise<void>, sliceMs?: number): Promise<WalkTargets>;
  /** Every target within maxS seconds on foot of `point` (or to it, with `toPoint`), unordered. */
  reach(point: WalkPoint, targets: WalkTargets, maxS: number, opts?: ReachOptions): { target: number; walk: Walk }[];
  /** reach() as typed arrays. */
  reachTimes(point: WalkPoint, targets: WalkTargets, maxS: number, opts?: ReachOptions): ReachTimes;
  /** One walk, or null when it takes longer than maxS. */
  walk(from: WalkPoint, to: WalkPoint, maxS?: number): Walk | null;
  /** One walk with its line ([lon, lat] points, `from` first), or null when it takes longer than maxS. */
  path(from: WalkPoint, to: WalkPoint, maxS?: number): { walk: Walk; line: [number, number][] } | null;
}

/** Straight walks are rough: their time may be this share off either way. */
export const STRAIGHT_SPREAD = 0.4;
const DEFAULT_MAX_S = 3600;

/** The straight-line walk between two points (core/walk.ts's estimate). */
export function straightWalk(from: WalkPoint, to: WalkPoint): Walk {
  const m = distM(from.lat, from.lon, to.lat, to.lon) * WALK_DETOUR;
  const s = (m * 60) / WALK_M_PER_MIN;
  return { s, m, source: 'straight', uncertaintyS: s * STRAIGHT_SPREAD, crossings: 0, steps: false, from, to };
}

const TARGET_CELL_DEG = 0.005; // about 500 m

class PlainTargets implements WalkTargets {
  /** Targets bucketed by a coarse lat/lon grid, for "targets near a point". */
  private readonly cells = new Map<number, number[]>();
  constructor(
    readonly lat: ArrayLike<number>,
    readonly lon: ArrayLike<number>,
  ) {
    for (let i = 0; i < lat.length; i++) {
      const k = this.key(Math.floor(lat[i]! / TARGET_CELL_DEG), Math.floor(lon[i]! / TARGET_CELL_DEG));
      const list = this.cells.get(k);
      if (list) list.push(i);
      else this.cells.set(k, [i]);
    }
  }
  get size() {
    return this.lat.length;
  }
  private key(y: number, x: number) {
    return y * 100_000 + x;
  }
  /** Targets within maxM in a straight line of a point. */
  near(p: WalkPoint, maxM: number): number[] {
    const dLat = maxM / 111_195,
      dLon = maxM / (111_195 * Math.cos((p.lat * Math.PI) / 180));
    const out: number[] = [];
    const cellsAcross = ((2 * dLat) / TARGET_CELL_DEG + 1) * ((2 * dLon) / TARGET_CELL_DEG + 1);
    if (!(cellsAcross < this.cells.size)) {
      // a radius as wide as the data (or infinite): scan every target instead of every cell
      for (let i = 0; i < this.size; i++) if (metres(p.lat, p.lon, this.lat[i]!, this.lon[i]!) <= maxM) out.push(i);
      return out;
    }
    for (let y = Math.floor((p.lat - dLat) / TARGET_CELL_DEG); y <= Math.floor((p.lat + dLat) / TARGET_CELL_DEG); y++) {
      for (let x = Math.floor((p.lon - dLon) / TARGET_CELL_DEG); x <= Math.floor((p.lon + dLon) / TARGET_CELL_DEG); x++) {
        for (const i of this.cells.get(this.key(y, x)) ?? []) {
          if (metres(p.lat, p.lon, this.lat[i]!, this.lon[i]!) <= maxM) out.push(i);
        }
      }
    }
    return out;
  }
}

/** Targets within maxM in a straight line of a point. */
function nearTargets(t: WalkTargets, p: WalkPoint, maxM: number): number[] {
  if (t instanceof PlainTargets) return t.near(p, maxM);
  const out: number[] = [];
  for (let i = 0; i < t.size; i++) if (metres(p.lat, p.lon, t.lat[i]!, t.lon[i]!) <= maxM) out.push(i);
  return out;
}

/** The straight-line provider: today's estimate behind the WalkProvider contract. */
export function straightWalks(): WalkProvider {
  const one = (from: WalkPoint, to: WalkPoint, maxS = DEFAULT_MAX_S) => {
    const w = straightWalk(from, to);
    return w.s <= maxS ? w : null;
  };
  return {
    source: 'straight',
    targets: (lat, lon) => new PlainTargets(lat, lon),
    targetsInSlices: async (lat, lon) => new PlainTargets(lat, lon),
    reachTimes(point, targets, maxS, opts) {
      const capM = Math.min(opts?.maxM ?? Infinity, maxS * WALK_M_PER_S);
      const out = new ReachBuilder();
      for (const i of nearTargets(targets, point, capM / WALK_DETOUR)) {
        const t = { lat: targets.lat[i]!, lon: targets.lon[i]! };
        const walk = opts?.toPoint ? straightWalk(t, point) : straightWalk(point, t);
        if (walk.s <= maxS && walk.m <= capM) out.add(i, walk.s, walk.m, true, () => walk);
      }
      return out.done();
    },
    reach(point, targets, maxS, opts) {
      return reachList(this.reachTimes(point, targets, maxS, opts));
    },
    walk: one,
    path(from, to, maxS) {
      const walk = one(from, to, maxS);
      return walk
        ? {
            walk,
            line: [
              [from.lon, from.lat],
              [to.lon, to.lat],
            ],
          }
        : null;
    },
  };
}

class SnappedTargets extends PlainTargets {
  /** Snap of each target, or null when it is off the graph. */
  readonly snaps: (Snap | null)[];
  /** Targets on each edge. */
  readonly onEdge = new Map<number, number[]>();
  constructor(
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    private readonly graph: WalkGraph,
    now = true,
  ) {
    super(lat, lon);
    this.snaps = [];
    if (now) this.snapUpTo(lat.length);
  }
  /** Snaps the targets up to `end` (exclusive) not snapped yet. */
  snapUpTo(end: number) {
    for (let i = this.snaps.length; i < Math.min(end, this.lat.length); i++) {
      const s = this.graph.snap(this.lat[i]!, this.lon[i]!);
      this.snaps.push(s);
      if (!s) continue;
      const list = this.onEdge.get(s.edge);
      if (list) list.push(i);
      else this.onEdge.set(s.edge, [i]);
    }
  }
}

/** Runs `step(i)` for i in [0, n), awaiting `pause()` whenever a slice has taken `sliceMs`. */
export async function inSlices(n: number, step: (i: number) => void, pause: () => Promise<void>, sliceMs = 8): Promise<void> {
  let t = performance.now();
  for (let i = 0; i < n; i++) {
    step(i);
    if (performance.now() - t >= sliceMs) {
      await pause();
      t = performance.now();
    }
  }
}

/** Collects reach results into typed arrays. */
class ReachBuilder {
  private t: number[] = [];
  private s: number[] = [];
  private m: number[] = [];
  private st: number[] = [];
  private walks: (() => Walk)[] = [];
  add(target: number, s: number, m: number, straight: boolean, walk: () => Walk) {
    this.t.push(target);
    this.s.push(s);
    this.m.push(m);
    this.st.push(straight ? 1 : 0);
    this.walks.push(walk);
  }
  done(): ReachTimes {
    const walks = this.walks;
    return {
      target: Int32Array.from(this.t),
      s: Float32Array.from(this.s),
      m: Float32Array.from(this.m),
      straight: Uint8Array.from(this.st),
      walkOf: k => walks[k]!(),
    };
  }
}

const reachList = (r: ReachTimes) => Array.from(r.target, (target, k) => ({ target, walk: r.walkOf(k) }));

/** The routed provider over a loaded walking graph. */
export function routedWalks(graph: WalkGraph): WalkProvider {
  const straight = straightWalks();
  const p = graph.pack;
  const len = (e: number) => p.edgeLen[e]! / 10;
  const frac = (s: Snap) => (s.edgeM > 0 ? Math.min(1, s.along / s.edgeM) : 0);
  const oneway = (e: number) => (p.edgeFlags[e]! & F_ONEWAY) !== 0;
  const kindOf = (e: number) => p.edgeFlags[e]! & 15;
  const isCrossingKind = (k: number) => k >= WalkKind.Crossing && k <= WalkKind.CrossingUnmarked;

  /** Seconds from a settled node along edge e to a snap on it, or Infinity when one-way forbids it. */
  const along = (node: number, e: number, target: Snap, reverse: boolean): number => {
    const atU = node === p.edgeU[e];
    if (oneway(e) && atU === reverse) return Infinity;
    return (atU ? frac(target) : 1 - frac(target)) * graph.cost[e]! + target.offM / WALK_M_PER_S;
  };
  /**
   * Two snaps on opposite sides of the same major road: the walk must cross at a junction, not mid-block. Only the same edge is
   * known: a walk that leaves a centreline road at a junction may change sides there unseen (no wait or crossing counted).
   */
  const opposite = (a: Snap, b: Snap) => a.edge === b.edge && kindOf(a.edge) === WalkKind.MajorRoad && a.side * b.side < 0;
  /** Seconds between two snaps on the same edge without leaving it, or Infinity. */
  const direct = (a: Snap, b: Snap, reverse: boolean): number => {
    if (a.edge !== b.edge || opposite(a, b)) return Infinity;
    const towardV = frac(b) >= frac(a);
    if (oneway(a.edge) && towardV === reverse) return Infinity;
    return (a.offM + b.offM) / WALK_M_PER_S + Math.abs(frac(b) - frac(a)) * graph.cost[a.edge]!;
  };

  /**
   * The routed Walk to a target snap, read off the search just run: reached over `node` (or along the origin's own edge when
   * node is -1) in `s` seconds. Call before the next search.
   */
  const finish = (origin: Snap, target: Snap, node: number, s: number, from: WalkPoint, to: WalkPoint, reverse: boolean): Walk => {
    let m: number,
      spreadS = 0,
      crossings = 0,
      steps = false;
    /** Part of edge e walked (0..1): its spread scales, and a crossing or stairs count once half of it is walked. */
    const partial = (e: number, part: number) => {
      const k = kindOf(e);
      spreadS += graph.spreadOf(e) * part;
      if (part >= 0.5 && isCrossingKind(k)) crossings++;
      if (part >= 0.5 && k === WalkKind.Steps) steps = true;
    };
    if (node < 0) {
      const part = Math.abs(frac(origin) - frac(target));
      m = origin.offM + part * len(target.edge) + target.offM;
      partial(target.edge, part);
    } else {
      const d = graph.detailsTo(node);
      const et = target.edge;
      const tail = node === p.edgeU[et] ? frac(target) : 1 - frac(target);
      m = graph.metresTo(node) + tail * len(et) + target.offM;
      spreadS = d.spreadS;
      crossings = d.crossings;
      steps = d.steps;
      partial(origin.edge, d.seed === p.edgeU[origin.edge] ? frac(origin) : 1 - frac(origin));
      partial(et, tail);
      if (opposite(origin, target)) crossings++;
    }
    const offS = (origin.offM + target.offM) / WALK_M_PER_S;
    const uncertaintyS = spreadS + s * PACE_SPREAD + offS * 0.5;
    const ends = reverse ? { from: to, to: from } : { from, to };
    return { s, m, source: 'routed', uncertaintyS, crossings, steps, ...ends };
  };
  /** Two snaps on pieces of the graph that do not join (unmapped gates, a missing bridge): only the straight estimate can say. */
  const apart = (a: Snap, b: Snap) => graph.component[p.edgeU[a.edge]!] !== graph.component[p.edgeU[b.edge]!];
  /** Where a walk from (or to) a point may start: the nearest way, and one beside it when that way is a dead end there. */
  const starts = (at: WalkPoint): Snap[] => {
    const first = graph.snap(at.lat, at.lon);
    const next = first && graph.besideDeadEnd(at.lat, at.lon, first);
    return first ? (next ? [first, next] : [first]) : [];
  };
  /** Routed targets need their snaps: prepare them for targets another provider made (the straight one, before the pack loaded). */
  const snapped = new WeakMap<WalkTargets, SnappedTargets>();
  const own = (t: WalkTargets): SnappedTargets => {
    if (t instanceof SnappedTargets) return t;
    let st = snapped.get(t);
    if (!st) snapped.set(t, (st = new SnappedTargets(t.lat, t.lon, graph)));
    return st;
  };

  /** The walk between two snaps and its line, or null when it takes longer than maxS. */
  const between = (a: Snap, b: Snap, from: WalkPoint, to: WalkPoint, maxS: number) => {
    let best = direct(a, b, false),
      bestNode = best < Infinity ? -1 : -2;
    const eb = b.edge;
    const h = (x: number) => graph.nodeMetresTo(x, b.lat, b.lon) / WALK_M_PER_S;
    graph.search(
      a,
      maxS,
      false,
      (node, s) => {
        if (s + h(node) >= best) return true;
        if (node === p.edgeU[eb] || node === p.edgeV[eb]) {
          const c = s + along(node, eb, b, false) + (opposite(a, b) ? SIDE_SWITCH_S : 0);
          if (c < best) {
            best = c;
            bestNode = node;
          }
        }
        return false;
      },
      h,
    );
    if (bestNode === -2 || best > maxS) return null;
    return { walk: finish(a, b, bestNode, best, from, to, false), line: lineOf(graph, a, b, bestNode, from, to) };
  };

  const provider: WalkProvider = {
    source: 'routed',
    targets: (lat, lon) => new SnappedTargets(lat, lon, graph),
    async targetsInSlices(lat, lon, pause, sliceMs = 8) {
      const t = new SnappedTargets(lat, lon, graph, false);
      await inSlices(lat.length, i => t.snapUpTo(i + 1), pause, sliceMs);
      return t;
    },
    reachTimes(point, given, maxS, opts) {
      const origins = starts(point);
      if (!origins.length) return straight.reachTimes(point, given, maxS, opts);
      const targets = own(given);
      const reverse = !!opts?.toPoint;
      const capM = opts?.maxM ?? Infinity;
      const near = nearTargets(targets, point, Math.min(capM, maxS * WALK_M_PER_S));
      const nearMark = new Set(near);
      const best = new Map<number, Walk>();
      for (const origin of origins) {
        const bestS = new Map<number, number>();
        const bestNode = new Map<number, number>();
        for (const i of near) {
          const snap = targets.snaps[i];
          const d = snap ? direct(origin, snap, reverse) : Infinity;
          if (d <= maxS) {
            bestS.set(i, d);
            bestNode.set(i, -1);
          }
        }
        graph.search(
          origin,
          maxS,
          reverse,
          (node, s) => {
            for (let k = graph.adjAt[node]!; k < graph.adjAt[node + 1]!; k++) {
              const e = graph.adj[k]! >> 1;
              const list = targets.onEdge.get(e);
              if (!list) continue;
              for (const i of list) {
                if (!nearMark.has(i)) continue;
                const snap = targets.snaps[i]!;
                const c = s + along(node, e, snap, reverse) + (opposite(origin, snap) ? SIDE_SWITCH_S : 0);
                if (c <= maxS && c < (bestS.get(i) ?? Infinity)) {
                  bestS.set(i, c);
                  bestNode.set(i, node);
                }
              }
            }
            return false;
          },
          undefined,
          capM,
        );
        // details are read off the search now: the next search overwrites its state
        for (const [i, s] of bestS) {
          const was = best.get(i);
          if (was && was.s <= s) continue;
          const t = { lat: targets.lat[i]!, lon: targets.lon[i]! };
          const walk = finish(origin, targets.snaps[i]!, bestNode.get(i)!, s, point, t, reverse);
          if (walk.m <= capM) best.set(i, walk);
        }
      }
      const out = new ReachBuilder();
      for (const i of near) {
        const walk = best.get(i);
        if (walk) {
          out.add(i, walk.s, walk.m, false, () => walk);
          continue;
        }
        // off the graph, or on a piece of it the point's piece does not join: the straight estimate, labelled; else simply too far
        const snap = targets.snaps[i];
        if (snap && origins.some(o => !apart(o, snap))) continue;
        const t = { lat: targets.lat[i]!, lon: targets.lon[i]! };
        const w = reverse ? straightWalk(t, point) : straightWalk(point, t);
        if (w.s <= maxS && w.m <= capM) out.add(i, w.s, w.m, true, () => w);
      }
      return out.done();
    },
    reach(point, targets, maxS, opts) {
      return reachList(provider.reachTimes(point, targets, maxS, opts));
    },
    walk(from, to, maxS = DEFAULT_MAX_S) {
      return provider.path(from, to, maxS)?.walk ?? null;
    },
    path(from, to, maxS = DEFAULT_MAX_S) {
      const as = starts(from),
        bs = starts(to);
      if (!as.length || !bs.length) return straight.path(from, to, maxS);
      let best: { walk: Walk; line: [number, number][] } | null = null;
      for (const a of as)
        for (const b of bs) {
          const r = between(a, b, from, to, best ? best.walk.s : maxS);
          if (r && (!best || r.walk.s < best.walk.s)) best = r;
        }
      if (best) return best;
      return as.every(a => bs.every(b => apart(a, b))) ? straight.path(from, to, maxS) : null;
    },
  };
  return provider;
}

/** The [lon, lat] line of a routed walk: the point, its snap, the edges the search took, the target's snap, the target. */
function lineOf(graph: WalkGraph, a: Snap, b: Snap, node: number, from: WalkPoint, to: WalkPoint): [number, number][] {
  const p = graph.pack;
  const out: [number, number][] = [[from.lon, from.lat]];
  const push = (pts: [number, number][]) => {
    for (const pt of pts) {
      const last = out[out.length - 1]!;
      if (last[0] !== pt[0] || last[1] !== pt[1]) out.push(pt);
    }
  };
  push([[a.lon, a.lat]]);
  if (node < 0) {
    push(slice(graph.line(a.edge), a.along, b.along));
  } else {
    const t = graph.pathTo(node);
    const seedIsU = t.seed === p.edgeU[a.edge];
    push(slice(graph.line(a.edge), a.along, seedIsU ? 0 : Infinity));
    for (const entry of t.edges) {
      const line = graph.line(entry >> 1);
      push(entry & 1 ? line.reverse() : line);
    }
    const nodeIsU = node === p.edgeU[b.edge];
    push(slice(graph.line(b.edge), nodeIsU ? 0 : Infinity, b.along));
  }
  push([[b.lon, b.lat]]);
  push([[to.lon, to.lat]]);
  return out;
}

/** The part of a [lon, lat] line between two distances along it (Infinity: its end), from `fromM` toward `toM`. */
export function slice(line: [number, number][], fromM: number, toM: number): [number, number][] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1]! + metres(line[i - 1]![1], line[i - 1]![0], line[i]![1], line[i]![0]));
  const total = cum[cum.length - 1]!;
  const a = Math.min(total, Math.max(0, fromM)),
    b = Math.min(total, Math.max(0, toM));
  const at = (d: number): [number, number] => {
    let i = 1;
    while (i < line.length - 1 && cum[i]! < d) i++;
    const seg = cum[i]! - cum[i - 1]!;
    const t = seg > 0 ? (d - cum[i - 1]!) / seg : 0;
    const p = line[i - 1]!,
      q = line[i]!;
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  };
  const lo = Math.min(a, b),
    hi = Math.max(a, b);
  const pts: [number, number][] = [at(lo)];
  for (let i = 0; i < line.length; i++) if (cum[i]! > lo && cum[i]! < hi) pts.push(line[i]!);
  pts.push(at(hi));
  return a <= b ? pts : pts.reverse();
}

export { SNAP_MAX_M };

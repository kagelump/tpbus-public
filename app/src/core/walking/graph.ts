// The walking graph in memory: a walkpack (pack.ts) plus what searching it needs, built once on load: an adjacency list, each
// edge's time on foot, and a grid of edges for snapping a point to the nearest walkable way. Searches are Dijkstra (one origin to
// many stops, bounded by time) and A* (one point to another, with the path). Pure: no DOM, no network.
//
// Time on foot is length at WALK_M_PER_S, stretched for stairs and trails, plus a wait at each crossing (longest at signals) and a
// fixed cost for lifts. Each edge also carries a *spread*: how many seconds its time may be off (signal waits vary most), summed
// along a walk into its uncertainty.
import { WALK_M_PER_MIN } from '../walk';
import { F_BUSY, F_ONEWAY, WalkKind, metres, type WalkPack } from './pack';

/** The walking pace of core/walk.ts (4.5 km/h), in metres a second. */
export const WALK_M_PER_S = WALK_M_PER_MIN / 60;
/** Farthest a point may be from a walkable way and still snap to it. */
export const SNAP_MAX_M = 150;
/** A way ending this close to a point is a dead end there, and the next way may be this far from the point (besideDeadEnd)... */
const DEAD_END_M = 25;
/** ...if it is at most this much farther than the nearest. */
const BESIDE_M = 15;
/** Base uncertainty of any routed time, as a share of it (pace differs between people). */
export const PACE_SPREAD = 0.15;

/** Per kind: time factor on length, extra seconds per edge, and extra spread seconds per edge. */
const KIND_COST: Record<number, [factor: number, extraS: number, spreadS: number]> = {
  [WalkKind.Road]: [1, 0, 0],
  [WalkKind.Footway]: [1, 0, 0],
  [WalkKind.Steps]: [2.5, 0, 5],
  [WalkKind.Elevator]: [1, 40, 30],
  [WalkKind.Crossing]: [1, 10, 15],
  [WalkKind.CrossingSignals]: [1, 30, 30],
  [WalkKind.CrossingMarked]: [1, 6, 6],
  [WalkKind.CrossingUnmarked]: [1, 10, 10],
  [WalkKind.Trail]: [1.3, 0, 0],
  [WalkKind.Escalator]: [1, 0, 0],
  [WalkKind.MajorRoad]: [1, 0, 0],
};
/** The wait to cross a major road at a junction, for a walk between its two sides (signals are the norm on such roads). */
export const SIDE_SWITCH_S = 30;
export const isCrossing = (k: number) => k >= WalkKind.Crossing && k <= WalkKind.CrossingUnmarked;

/** Where a point meets the graph: on `edge`, `along` metres from its u end, `offM` from the point itself. */
export interface Snap {
  edge: number;
  along: number;
  /** The edge's measured shape length (may differ from the stored length by rounding). */
  edgeM: number;
  offM: number;
  /** Which side of the edge (seen from u toward v) the point is on: 1 left, -1 right, 0 on it (within 3 m). */
  side: -1 | 0 | 1;
  lat: number;
  lon: number;
}

const CELL_DEG = 0.002; // about 220 m north-south, 200 m east-west at Taipei's latitude

export class WalkGraph {
  readonly pack: WalkPack;
  /** Seconds to walk each edge. */
  readonly cost: Float32Array;
  /** Adjacency, CSR: entries of node x are adj[adjAt[x] .. adjAt[x + 1]), each edge * 2 + (1 when x is the edge's v end). */
  readonly adjAt: Uint32Array;
  readonly adj: Uint32Array;
  private readonly gridW: number;
  private readonly gridH: number;
  private readonly cellAt: Uint32Array;
  private readonly cellEdges: Uint32Array;
  private readonly lat0: number;
  private readonly lon0: number;
  // search state, reused between searches (stamp marks which entries belong to the current search)
  private stampNo = 0;
  private readonly stamp: Int32Array;
  private readonly best: Float32Array;
  private readonly via: Int32Array;
  private readonly metresAt: Float32Array;
  private readonly done: Int32Array;
  private readonly heap = new Heap();

  /** The connected piece of each node (pieces smaller than minComponentNodes are -1: islands). */
  readonly component: Int32Array;
  /** Edges in pieces with fewer nodes than this are never snapped to: an island (a campus whose gates are not mapped) would trap a walk. */
  readonly minComponentNodes: number;

  constructor(pack: WalkPack, opts: { minComponentNodes?: number } = {}) {
    this.pack = pack;
    this.minComponentNodes = opts.minComponentNodes ?? 200;
    const N = pack.nodes,
      E = pack.edges;
    this.cost = new Float32Array(E);
    const deg = new Uint32Array(N + 1);
    for (let e = 0; e < E; e++) {
      const f = pack.edgeFlags[e]!;
      const [factor, extra] = KIND_COST[f & 15] ?? KIND_COST[WalkKind.Road]!;
      const m = pack.edgeLen[e]! / 10;
      this.cost[e] = (m * factor * (f & F_BUSY ? 1.1 : 1)) / WALK_M_PER_S + extra;
      deg[pack.edgeU[e]!]!++;
      deg[pack.edgeV[e]!]!++;
    }
    this.adjAt = new Uint32Array(N + 1);
    for (let x = 0; x < N; x++) this.adjAt[x + 1] = this.adjAt[x]! + deg[x]!;
    this.adj = new Uint32Array(this.adjAt[N]!);
    const fill = this.adjAt.slice(0, N);
    for (let e = 0; e < E; e++) {
      this.adj[fill[pack.edgeU[e]!]!++] = e * 2;
      this.adj[fill[pack.edgeV[e]!]!++] = e * 2 + 1;
    }

    // Connected pieces (one-way edges count both ways here); small ones are islands.
    {
      const comp = new Int32Array(N).fill(-1);
      const sizes: number[] = [];
      const stack: number[] = [];
      for (let x0 = 0; x0 < N; x0++) {
        if (comp[x0] !== -1) continue;
        const c = sizes.length;
        let size = 0;
        comp[x0] = c;
        stack.push(x0);
        while (stack.length) {
          const x = stack.pop()!;
          size++;
          for (let k = this.adjAt[x]!; k < this.adjAt[x + 1]!; k++) {
            const a = this.adj[k]!;
            const y = a & 1 ? pack.edgeU[a >> 1]! : pack.edgeV[a >> 1]!;
            if (comp[y] === -1) {
              comp[y] = c;
              stack.push(y);
            }
          }
        }
        sizes.push(size);
      }
      for (let x = 0; x < N; x++) if (sizes[comp[x]!]! < this.minComponentNodes) comp[x] = -1;
      this.component = comp;
    }

    // Grid of edges by the cells their shape passes through.
    this.lat0 = pack.bbox.minLat - CELL_DEG;
    this.lon0 = pack.bbox.minLon - CELL_DEG;
    this.gridW = Math.ceil((pack.bbox.maxLon - this.lon0) / CELL_DEG) + 2;
    this.gridH = Math.ceil((pack.bbox.maxLat - this.lat0) / CELL_DEG) + 2;
    const cells = this.gridW * this.gridH;
    const count = new Uint32Array(cells + 1);
    const visit = (fn: (cell: number, e: number) => void) => {
      for (let e = 0; e < E; e++) {
        let last = -1;
        this.forEachPoint(e, (la, lo, i, pla, plo) => {
          // sample long segments so every cell they cross is listed
          const steps = i === 0 ? 1 : Math.max(1, Math.ceil(Math.max(Math.abs(la - pla), Math.abs(lo - plo)) / (CELL_DEG / 2)));
          for (let k = 1; k <= steps; k++) {
            const t = i === 0 ? 1 : k / steps;
            const c = this.cellOf(pla + (la - pla) * t, plo + (lo - plo) * t);
            if (c !== last && c >= 0) {
              fn(c, e);
              last = c;
            }
          }
        });
      }
    };
    visit(c => count[c + 1]!++);
    for (let c = 0; c < cells; c++) count[c + 1]! += count[c]!;
    this.cellAt = count;
    this.cellEdges = new Uint32Array(count[cells]!);
    const put = count.slice(0, cells);
    visit((c, e) => (this.cellEdges[put[c]!++] = e));

    this.stamp = new Int32Array(N);
    this.best = new Float32Array(N);
    this.via = new Int32Array(N);
    this.metresAt = new Float32Array(N);
    this.done = new Int32Array(N);
  }

  /** Bytes this graph holds beyond the pack itself. */
  get extraBytes(): number {
    return [
      this.cost,
      this.adjAt,
      this.adj,
      this.cellAt,
      this.cellEdges,
      this.stamp,
      this.best,
      this.via,
      this.metresAt,
      this.done,
      this.component,
    ]
      .map(a => a.byteLength)
      .reduce((x, y) => x + y, 0);
  }

  private cellOf(lat: number, lon: number): number {
    const x = Math.floor((lon - this.lon0) / CELL_DEG),
      y = Math.floor((lat - this.lat0) / CELL_DEG);
    if (x < 0 || y < 0 || x >= this.gridW || y >= this.gridH) return -1;
    return y * this.gridW + x;
  }

  /** Calls fn for each point of edge e from u to v, in degrees, with the previous point (the first point repeats itself). */
  forEachPoint(e: number, fn: (lat: number, lon: number, i: number, prevLat: number, prevLon: number) => void): void {
    const p = this.pack,
      sc = p.scale;
    let la = p.lat[p.edgeU[e]!]!,
      lo = p.lon[p.edgeU[e]!]!;
    let pla = la / sc,
      plo = lo / sc;
    fn(pla, plo, 0, pla, plo);
    let i = 1;
    for (let s = p.shapeAt[e]!; s < p.shapeAt[e + 1]!; s++) {
      la += p.shape[2 * s]!;
      lo += p.shape[2 * s + 1]!;
      fn(la / sc, lo / sc, i++, pla, plo);
      pla = la / sc;
      plo = lo / sc;
    }
    const v = p.edgeV[e]!;
    fn(p.lat[v]! / sc, p.lon[v]! / sc, i, pla, plo);
  }

  /** Edge e's shape from u to v as [lon, lat] points. */
  line(e: number): [number, number][] {
    const out: [number, number][] = [];
    this.forEachPoint(e, (la, lo) => out.push([lo, la]));
    return out;
  }

  /**
   * Another way to set off from a point whose nearest way (`first`) is mapped as a dead end right there, or null. A path into a building
   * ends at its door, a few steps from the pavement it opens onto, with nothing in the map to join them: by that path alone, a rider at
   * the door walks through the building and round the block to a stop across the pavement. So the next nearest way counts too: within
   * DEAD_END_M and hardly farther than the first.
   */
  besideDeadEnd(lat: number, lon: number, first: Snap): Snap | null {
    const p = this.pack,
      u = p.edgeU[first.edge]!,
      v = p.edgeV[first.edge]!;
    const deadEnd = (x: number) => this.adjAt[x + 1]! - this.adjAt[x]! === 1 && this.nodeMetresTo(x, lat, lon) <= DEAD_END_M;
    if (!deadEnd(u) && !deadEnd(v)) return null;
    // A way joined to the first is no other way out. A major road always counts, so that nothing beyond one is ever the next way.
    const joined = (e: number) => [p.edgeU[e]!, p.edgeV[e]!].some(x => x === u || x === v);
    const skip = (e: number) => e === first.edge || (joined(e) && (p.edgeFlags[e]! & 15) !== WalkKind.MajorRoad);
    return this.snap(lat, lon, Math.min(DEAD_END_M, first.offM + BESIDE_M), skip);
  }

  /** The nearest walkable way to a point, within maxM metres, or null. Ways on islands (minComponentNodes) and `skip`ped ones are left out. */
  snap(lat: number, lon: number, maxM = SNAP_MAX_M, skip?: (edge: number) => boolean): Snap | null {
    const kx = Math.cos((lat * Math.PI) / 180) * 111_195,
      ky = 111_195;
    const r = Math.ceil(maxM / (CELL_DEG * 111_195 * Math.cos((lat * Math.PI) / 180)));
    const cx = Math.floor((lon - this.lon0) / CELL_DEG),
      cy = Math.floor((lat - this.lat0) / CELL_DEG);
    const seen = new Set<number>();
    let bestD2 = maxM * maxM,
      bestE = -1;
    for (let y = Math.max(0, cy - r); y <= Math.min(this.gridH - 1, cy + r); y++) {
      for (let x = Math.max(0, cx - r); x <= Math.min(this.gridW - 1, cx + r); x++) {
        const c = y * this.gridW + x;
        for (let k = this.cellAt[c]!; k < this.cellAt[c + 1]!; k++) {
          const e = this.cellEdges[k]!;
          if (seen.has(e)) continue;
          seen.add(e);
          if (this.component[this.pack.edgeU[e]!] === -1 || skip?.(e)) continue;
          const d2 = this.edgeDist2(e, lat, lon, kx, ky);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestE = e;
          }
        }
      }
    }
    if (bestE < 0) return null;
    // the nearest point on the winning edge, its distance along the edge and the side
    let along = 0,
      eBest = Infinity,
      eAlong = 0,
      eLat = 0,
      eLon = 0,
      eCross = 0;
    this.forEachPoint(bestE, (la, lo, i, pla, plo) => {
      if (i === 0) return;
      const ax = (plo - lon) * kx,
        ay = (pla - lat) * ky,
        dx = (lo - plo) * kx,
        dy = (la - pla) * ky;
      const segLen2 = dx * dx + dy * dy;
      const t = segLen2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / segLen2)) : 0;
      const px = ax + dx * t,
        py = ay + dy * t;
      const d2 = px * px + py * py;
      const segLen = Math.sqrt(segLen2);
      if (d2 < eBest) {
        eBest = d2;
        eAlong = along + segLen * t;
        eLat = pla + (la - pla) * t;
        eLon = plo + (lo - plo) * t;
        eCross = dy * ax - dx * ay;
      }
      along += segLen;
    });
    const offM = Math.sqrt(eBest);
    const side = offM < 3 ? 0 : eCross > 0 ? 1 : -1;
    return { edge: bestE, along: eAlong, edgeM: along, offM, side, lat: eLat, lon: eLon };
  }

  /** Squared metres from a point to edge e's line (local flat projection: kx, ky metres per degree). */
  private edgeDist2(e: number, lat: number, lon: number, kx: number, ky: number): number {
    const p = this.pack,
      sc = p.scale;
    // work in scaled integers relative to the query point
    const qla = lat * sc,
      qlo = lon * sc;
    const fx = kx / sc,
      fy = ky / sc;
    let la = p.lat[p.edgeU[e]!]!,
      lo = p.lon[p.edgeU[e]!]!;
    let ax = (lo - qlo) * fx,
      ay = (la - qla) * fy;
    let best = Infinity;
    const end = p.shapeAt[e + 1]!;
    for (let sIdx = p.shapeAt[e]!; sIdx <= end; sIdx++) {
      if (sIdx < end) {
        la += p.shape[2 * sIdx]!;
        lo += p.shape[2 * sIdx + 1]!;
      } else {
        la = p.lat[p.edgeV[e]!]!;
        lo = p.lon[p.edgeV[e]!]!;
      }
      const bx = (lo - qlo) * fx,
        by = (la - qla) * fy;
      const dx = bx - ax,
        dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const px = ax + dx * t,
        py = ay + dy * t;
      const d2 = px * px + py * py;
      if (d2 < best) best = d2;
      ax = bx;
      ay = by;
    }
    return best;
  }

  /** May edge e be walked from its u end to its v end (forward) or back? `reverse` flips the question for searches run backwards. */
  private allowed(e: number, towardV: boolean, reverse: boolean): boolean {
    if (!(this.pack.edgeFlags[e]! & F_ONEWAY)) return true;
    return towardV !== reverse;
  }

  /**
   * Dijkstra (or A* with `heuristic`, a lower bound in seconds) from a snapped point, settling nodes up to maxS seconds.
   * `onSettle(node, s)` sees each node once, cheapest first, and may return true to stop. `reverse` searches toward the point
   * instead of away from it (one-way edges flip). Returns the number of nodes settled.
   */
  search(
    from: Snap,
    maxS: number,
    reverse: boolean,
    onSettle: (node: number, s: number) => boolean | void,
    heuristic?: (node: number) => number,
    maxM = Infinity,
  ): number {
    if (++this.stampNo === 0x7fffffff) {
      this.stamp.fill(0);
      this.done.fill(0);
      this.stampNo = 1;
    }
    const heap = this.heap;
    heap.clear();
    const p = this.pack;
    const off = from.offM / WALK_M_PER_S;
    const frac = from.edgeM > 0 ? Math.min(1, from.along / from.edgeM) : 0;
    const e0 = from.edge;
    const h = heuristic ?? (() => 0);
    const reach = (node: number, s: number, via: number, m: number) => {
      if (s > maxS || m > maxM) return;
      if (this.stamp[node] === this.stampNo && (this.best[node]! <= s || this.done[node] === this.stampNo)) return;
      this.stamp[node] = this.stampNo;
      this.best[node] = s;
      this.via[node] = via;
      this.metresAt[node] = m;
      heap.push(s + h(node), node);
    };
    const len0 = p.edgeLen[e0]! / 10;
    if (this.allowed(e0, false, reverse)) reach(p.edgeU[e0]!, off + frac * this.cost[e0]!, -1, from.offM + frac * len0);
    if (this.allowed(e0, true, reverse)) reach(p.edgeV[e0]!, off + (1 - frac) * this.cost[e0]!, -1, from.offM + (1 - frac) * len0);
    let settled = 0;
    while (heap.size) {
      const node = heap.popValue();
      if (this.done[node] === this.stampNo) continue;
      this.done[node] = this.stampNo;
      const s = this.best[node]!;
      settled++;
      if (onSettle(node, s)) break;
      for (let k = this.adjAt[node]!; k < this.adjAt[node + 1]!; k++) {
        const a = this.adj[k]!;
        const e = a >> 1,
          atV = a & 1;
        if (!this.allowed(e, !atV, reverse)) continue;
        reach(atV ? p.edgeU[e]! : p.edgeV[e]!, s + this.cost[e]!, a, this.metresAt[node]! + p.edgeLen[e]! / 10);
      }
    }
    return settled;
  }

  /** After a search: the adjacency entry (edge * 2 + 1 when it left from the v end) a node was reached over, or -1 at a seed. */
  arrivedOver(node: number): number {
    return this.stamp[node] === this.stampNo ? this.via[node]! : -1;
  }

  /** Seconds edge e's time may be off: signal waits vary most, busy roads with no sidewalk are slower to walk along. */
  spreadOf(e: number): number {
    const f = this.pack.edgeFlags[e]!;
    return (KIND_COST[f & 15]?.[2] ?? 0) + (f & F_BUSY ? this.pack.edgeLen[e]! / 10 / WALK_M_PER_S / 10 : 0);
  }

  /** After a search: the spread, crossings and stairs of the whole edges on the way to a node (not its seed edge). */
  detailsTo(node: number): { spreadS: number; crossings: number; steps: boolean; seed: number } {
    let spreadS = 0,
      crossings = 0,
      steps = false;
    const path = this.pathTo(node);
    for (const a of path.edges) {
      const e = a >> 1;
      const k = this.pack.edgeFlags[e]! & 15;
      spreadS += this.spreadOf(e);
      if (isCrossing(k)) crossings++;
      if (k === WalkKind.Steps) steps = true;
    }
    return { spreadS, crossings, steps, seed: path.seed };
  }

  /** After a search: metres walked to a node from the search's point (its snap distance included). */
  metresTo(node: number): number {
    return this.stamp[node] === this.stampNo ? this.metresAt[node]! : Infinity;
  }

  /** After a search: the best time to a node, or Infinity when the search did not reach it. */
  timeTo(node: number): number {
    return this.stamp[node] === this.stampNo ? this.best[node]! : Infinity;
  }

  /** After a search: the adjacency entries of the path to `node`, in walking order, and the node it started from. */
  pathTo(node: number): { edges: number[]; seed: number } {
    const p = this.pack;
    const edges: number[] = [];
    let x = node;
    for (let a = this.arrivedOver(x); a >= 0; a = this.arrivedOver(x)) {
      if (edges.length > p.nodes) throw new Error('walk path has a cycle');
      edges.push(a);
      x = a & 1 ? p.edgeV[a >> 1]! : p.edgeU[a >> 1]!; // the entry belongs to the node it left from
    }
    return { edges: edges.reverse(), seed: x };
  }

  /** Metres from node x to a point, for A*'s lower bound. */
  nodeMetresTo(x: number, lat: number, lon: number): number {
    const sc = this.pack.scale;
    return metres(this.pack.lat[x]! / sc, this.pack.lon[x]! / sc, lat, lon);
  }
}

/** A binary min-heap of (key, node) pairs on typed arrays, growing as needed. */
class Heap {
  private keys = new Float64Array(1024);
  private vals = new Int32Array(1024);
  size = 0;
  clear() {
    this.size = 0;
  }
  push(key: number, val: number) {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2);
      k.set(this.keys);
      this.keys = k;
      const v = new Int32Array(this.size * 2);
      v.set(this.vals);
      this.vals = v;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.keys[i] = this.keys[parent]!;
      this.vals[i] = this.vals[parent]!;
      i = parent;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }
  popValue(): number {
    const top = this.vals[0]!;
    const n = --this.size;
    if (n > 0) {
      const key = this.keys[n]!,
        val = this.vals[n]!;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1]! < this.keys[c]!) c++;
        if (this.keys[c]! >= key) break;
        this.keys[i] = this.keys[c]!;
        this.vals[i] = this.vals[c]!;
        i = c;
      }
      this.keys[i] = key;
      this.vals[i] = val;
    }
    return top;
  }
}

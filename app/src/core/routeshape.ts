// Road-following shapes for bus route patterns: shortest legal paths over the OSM road graph between consecutive stops.
// Used by scripts/build-route-shapes.mjs to produce public/geo/route-shapes.json; the live predictor matches GPS fixes to these shapes.
// Everything is derived from OSM geometry + the static stop sequences. Where no sensible road path exists the stop-to-stop chord is kept for that pair.
import { project, distToSegment } from './islands';
import { busTerminalWay, CARRIAGEWAY, openToBuses, FALLBACK_HIGHWAYS, Grid, underground, type RawRoad } from './street';
type LL = [number, number];
type XY = [number, number];
const RAD = Math.PI / 180;
const hdg = (a: XY, b: XY) => (Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD + 360) % 360;
const angDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
const BEAR: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

export const RSHAPE = {
  /** A stop snaps to road edges within this distance. */
  snapM: 25,
  snapAngleMax: 110,
  snapDistW: 1.5,
  snapAngleW: 0.2,
  bearingTolDeg: 60,
  bearingPenalty: 25,
  /** A routed pair is kept only if its path is at most `detourK` x the straight distance + `detourSlackM` (else the chord is kept for that pair). */
  detourK: 2.5,
  detourSlackM: 150,
  /** Cost multipliers: service roads (turnarounds, alleys) are a last resort; going against a one-way road (an unmapped contraflow bus lane) is very expensive. */
  serviceCost: 1.4,
  contraCost: 4,
  /**
   * Long-gap mode: a stop pair whose straight distance is at least `longGapM` is routed by approximate travel time instead of
   * distance, and may use tunnels/underpasses (which the short-hop graph never touches). Without this, the shortest path on a long gap
   * leaves the expressway for a slightly shorter local road, and highways broken at their tunnels cannot be followed at all.
   */
  longGapM: 3000,
  /** Cost per metre in long-gap mode: a rough travel-time ratio against a 50 km/h arterial. Other classes keep their normal multiplier. */
  longGapCost: { motorway: 0.55, trunk: 0.7, motorway_link: 0.8, trunk_link: 0.85 } as Record<string, number>,
  /** In long-gap mode the path must run at least this share of its length on motorway/trunk (links excluded), else the plain shortest path is used. */
  longGapMinMajorShare: 0.1,
  /** Douglas-Peucker tolerance for the stored shape. */
  simplifyM: 1.5,
  /** GPS evidence biases short paths towards the observed carriageway without changing road geometry. */
  observationWeight: 0.8,
  observationCapM: 35,
  /** A guided pair longer than this times the plain route, plus guidedDetourM metres, is replaced by the plain route. */
  guidedDetourK: 1.15,
  guidedDetourM: 60,
  /** A guided pair whose evidence lies this much farther from it than from the plain route falls back to the plain route. */
  hintFitMarginM: 2,
  /** Guided routing may join a dangling busway end to a junction this close (metres). */
  bridgeM: 30,
};

export interface ShapeStop {
  id: string;
  lat: number;
  lon: number;
  bearing?: string;
  /** A point buses drive past and nobody boards at (core/pass-by): the only kind that may lie in a tunnel. */
  passBy?: boolean;
}
export interface PatternShape {
  pts: LL[];
  /** vertex index of each stop, in stop order */ stopIdx: number[];
  stats: { pairs: number; routed: number; contra: number; chord: number; long: number };
}

interface Edge {
  from: number;
  to: number;
  a: XY;
  b: XY;
  len: number;
  way: number;
  contra: boolean;
  svc: boolean;
  /** A bus lane is designated in this directed edge’s direction. */ bus: boolean;
  /** OSM highway class */ hw: string;
  /** tunnel / underpass: routable only in long-gap mode or from a pass-by point inside one, never snapped to by a stop */ ug: boolean;
  /** access=private/no (and not open to buses): guided routing never uses it */ priv?: boolean;
  /** synthetic link joining a dangling busway end to the nearest junction: guided routing only, never snapped to */ bridge?: boolean;
  /** one-way bus-terminal bay (`busTerminalWay`): a stop snaps to it whatever the heading to the next stop */ bay?: boolean;
}
class Heap {
  // binary min-heap of [cost, node]
  private c: number[] = [];
  private n: number[] = [];
  get size() {
    return this.c.length;
  }
  push(cost: number, node: number) {
    let i = this.c.length;
    this.c.push(cost);
    this.n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.c[p]! <= cost) break;
      this.c[i] = this.c[p]!;
      this.n[i] = this.n[p]!;
      i = p;
    }
    this.c[i] = cost;
    this.n[i] = node;
  }
  pop(): [number, number] {
    const top: [number, number] = [this.c[0]!, this.n[0]!],
      lc = this.c.pop()!,
      ln = this.n.pop()!,
      len = this.c.length;
    if (len) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= len) break;
        if (k + 1 < len && this.c[k + 1]! < this.c[k]!) k++;
        if (this.c[k]! >= lc) break;
        this.c[i] = this.c[k]!;
        this.n[i] = this.n[k]!;
        i = k;
      }
      this.c[i] = lc;
      this.n[i] = ln;
    }
    return top;
  }
}

export class RoadRouter {
  private m: (c: LL) => XY;
  private back: (p: XY) => LL;
  private nodeId = new Map<string, number>();
  private nodeXY: XY[] = [];
  private edges: Edge[] = [];
  private out: number[][] = [];
  private grid = new Grid<number>();
  constructor(
    roads: RawRoad[],
    serviceRoads: RawRoad[] = [],
    /** Bus-terminal service ways (`busTerminalWay`), kept apart in street-raw.json because only route shapes use them. */
    terminalRoads: RawRoad[] = [],
    private lat0 = 25.04,
    private lon0 = 121.55,
  ) {
    this.m = project(lat0, lon0);
    this.back = ([x, y]) => [lon0 + x / (111195 * Math.cos(lat0 * RAD)), lat0 + y / 111195];
    const node = (p: XY) => {
      const k = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
      let id = this.nodeId.get(k);
      if (id === undefined) {
        id = this.nodeXY.length;
        this.nodeId.set(k, id);
        this.nodeXY.push(p);
        this.out.push([]);
      }
      return id;
    };
    const add = (e: Edge) => {
      const i = this.edges.length;
      this.edges.push(e);
      this.out[e.from]!.push(i);
      this.grid.add(e.a, e.b, i);
    };
    const ok = (t: Record<string, string>) => {
      const h = t.highway ?? '';
      return (
        (CARRIAGEWAY.has(h) || FALLBACK_HIGHWAYS.has(h)) &&
        (busTerminalWay(t) || !(h === 'service' && /parking_aisle|driveway|drive-through|emergency_access|alley/.test(t.service ?? '')))
      );
    };
    // Junctions (nodes shared by two or more roads) and the ends of busways, for bridging mapping gaps below.
    const waysAt = new Map<number, Set<number>>(),
      buswayEnds: { node: number; start: boolean; way: number; heading: number }[] = [];
    const usable = [...roads, ...serviceRoads, ...terminalRoads].filter(r => ok(r.tags));
    for (const r of usable)
      for (const q of r.geometry) {
        const id = node(this.m(q));
        if (!waysAt.has(id)) waysAt.set(id, new Set());
        waysAt.get(id)!.add(r.id);
      }
    for (const r of usable) {
      const p = r.geometry.map(this.m),
        // A one-way street with a contraflow bus lane (oneway:bus=no, 信義路) is two-way for a bus.
        busTwoWay =
          /^no$/.test(r.tags['oneway:bus'] ?? r.tags['oneway:psv'] ?? '') ||
          /opposite_lane|opposite_track/.test(`${r.tags.busway ?? ''} ${r.tags['busway:left'] ?? ''} ${r.tags['busway:right'] ?? ''}`),
        // An explicit oneway tag wins; a busway is one-way forward only when untagged (some are mapped oneway=-1 or oneway=no).
        ow = busTwoWay
          ? 0
          : r.tags.oneway === 'yes'
            ? 1
            : r.tags.oneway === '-1'
              ? -1
              : r.tags.oneway === 'no'
                ? 0
                : r.tags.highway === 'busway'
                  ? 1
                  : 0,
        svc = FALLBACK_HIGHWAYS.has(r.tags.highway ?? ''),
        hw = r.tags.highway ?? '',
        ug = !!underground(r.tags),
        priv = /^(private|no)$/.test(r.tags.access ?? '') && !openToBuses(r.tags),
        // A one-way bay inside a bus terminal: its mapped direction, not the heading to the next stop, says which way a bus stands on it.
        bay = busTerminalWay(r.tags) && ow !== 0;
      if (hw === 'busway' && ow === 1) {
        const first = node(p[0]!),
          last = node(p[p.length - 1]!);
        if (waysAt.get(first)?.size === 1) buswayEnds.push({ node: first, start: true, way: r.id, heading: hdg(p[0]!, p[1]!) });
        if (waysAt.get(last)?.size === 1)
          buswayEnds.push({ node: last, start: false, way: r.id, heading: hdg(p[p.length - 2]!, p[p.length - 1]!) });
      }
      const busLane = (direction: 'forward' | 'backward') =>
        hw === 'busway' ||
        /(?:^|\|)designated(?:\||$)/.test(r.tags[`bus:lanes:${direction}`] ?? r.tags[`psv:lanes:${direction}`] ?? '') ||
        (r.tags.oneway === 'yes' && /(?:^|\|)designated(?:\||$)/.test(r.tags['bus:lanes'] ?? r.tags['psv:lanes'] ?? ''));
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1]!,
          b = p[i]!,
          len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!len) continue;
        const ia = node(a),
          ib = node(b);
        add({
          from: ia,
          to: ib,
          a,
          b,
          len,
          way: r.id,
          svc,
          contra: ow === -1,
          bus: busLane('forward'),
          hw,
          ug,
          priv,
          bay,
        });
        add({
          from: ib,
          to: ia,
          a: b,
          b: a,
          len,
          way: r.id,
          svc,
          contra: ow === 1,
          bus: busLane('backward'),
          hw,
          ug,
          priv,
          bay,
        });
      }
    }
    // OSM sometimes leaves a busway end unconnected a few metres from the road it starts from or runs into (仁愛路's contraflow
    // busway at 東門圓環). Join such an end to the nearest road node within RSHAPE.bridgeM that continues it: the link points within
    // 60° of the busway's own heading there, and a legal road arrives at (start) or leaves from (end) that node within 60° of the link.
    const into = new Map<number, number[]>();
    this.edges.forEach((e, i) => {
      if (!e.contra) into.set(e.to, [...(into.get(e.to) ?? []), i]);
    });
    for (const { node: n, start, way, heading } of buswayEnds) {
      const p = this.nodeXY[n]!;
      let best = -1,
        bestD = RSHAPE.bridgeM;
      for (const [id, ways] of waysAt) {
        if (id === n || ways.has(way)) continue;
        const q = this.nodeXY[id]!,
          d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d >= bestD || d < 0.5) continue;
        const link = start ? hdg(q, p) : hdg(p, q);
        if (angDiff(link, heading) > 60) continue;
        const roads = start ? (into.get(id) ?? []) : this.out[id]!.filter(i => !this.edges[i]!.contra);
        if (!roads.some(i => this.edges[i]!.way !== way && angDiff(hdg(this.edges[i]!.a, this.edges[i]!.b), link) <= 60)) continue;
        bestD = d;
        best = id;
      }
      if (best < 0) continue;
      const [from, to] = start ? [best, n] : [n, best],
        a = this.nodeXY[from]!,
        b = this.nodeXY[to]!;
      add({
        from,
        to,
        a,
        b,
        len: bestD,
        way: -1,
        svc: false,
        contra: false,
        bus: true,
        hw: 'busway',
        ug: false,
        bridge: true,
      });
    }
  }
  get edgeCount() {
    return this.edges.length;
  }

  /** Edges a stop could stand on, best first. `toward` is the direction of travel we expect there. */
  private snap(stop: ShapeStop, p: XY, toward: number, allowContra: boolean, previous?: XY, guided = false) {
    const surface = this.snapOn(stop, p, toward, allowContra, false, previous, guided);
    // A pass-by point with no surface road in reach is in a tunnel (信義快速道路's, on the way to the freeway).
    return surface.length || !stop.passBy ? surface : this.snapOn(stop, p, toward, allowContra, true, previous, guided);
  }
  private snapOn({ bearing }: ShapeStop, p: XY, toward: number, allowContra: boolean, tunnels: boolean, previous?: XY, guided = false) {
    const lb = bearing ? BEAR[bearing] : undefined,
      res: { i: number; s: number; pen: number }[] = [];
    for (const i of this.grid.near(p, 1)) {
      const e = this.edges[i]!;
      if (e.contra && !allowContra) continue;
      if (e.ug !== tunnels || e.bridge || (guided && e.priv)) continue;
      const d = distToSegment(p, e.a, e.b);
      if (d > RSHAPE.snapM) continue; // hints choose among a stop's nearby carriageways; they never move a stop onto a farther road
      // Terminal bays run every which way (板橋公車站's bays are at right angles to the road out): there the bay's one-way direction is
      // the bus's heading, so neither the heading to the next stop nor the stop's kerb bearing rules a bay out or ranks it.
      const ang = e.bay ? 0 : angDiff(hdg(e.a, e.b), toward);
      if (ang > RSHAPE.snapAngleMax) continue;
      let pen =
        d * RSHAPE.snapDistW +
        ang * RSHAPE.snapAngleW +
        (!e.bay && lb !== undefined && angDiff(hdg(e.a, e.b), lb) > RSHAPE.bearingTolDeg ? RSHAPE.bearingPenalty : 0);
      if (e.svc) pen += 10;
      if (e.contra) pen += 20;
      const s = Math.max(0, Math.min(e.len, ((p[0] - e.a[0]) * (e.b[0] - e.a[0]) + (p[1] - e.a[1]) * (e.b[1] - e.a[1])) / e.len));
      const foot: XY = [e.a[0] + ((e.b[0] - e.a[0]) * s) / e.len, e.a[1] + ((e.b[1] - e.a[1]) * s) / e.len];
      if (previous && Math.hypot(foot[0] - previous[0], foot[1] - previous[1]) > 0.5) continue;
      res.push({ i, s, pen });
    }
    return res.sort((x, y) => x.pen - y.pen).slice(0, guided ? 16 : 4);
  }

  /** Shortest path from stop A to stop B along roads, or null if none within the detour limit. Result includes the foot points on the first and last road edge. */
  routePair(
    A: ShapeStop,
    B: ShapeStop,
    allowContra: boolean,
    observations?: LL[],
    previous?: XY,
  ): { pts: XY[]; len: number; contra: boolean } | null {
    const pa = this.m([A.lon, A.lat]),
      pb = this.m([B.lon, B.lat]);
    if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) < RSHAPE.longGapM)
      return this.routePairMode(A, B, allowContra, false, observations, previous);
    const r = this.routePairMode(A, B, allowContra, true);
    // A discount that only shaves a token stretch of motorway/trunk is not "following the expressway": it pulled buses onto side lanes beside
    // an urban trunk road (內科 services). Without a meaningful expressway share, keep the plain shortest path.
    if (r && r.major < RSHAPE.longGapMinMajorShare * r.len) return this.routePairMode(A, B, allowContra, false) ?? r;
    return r;
  }
  private routePairMode(
    A: ShapeStop,
    B: ShapeStop,
    allowContra: boolean,
    long: boolean,
    observations?: LL[],
    previous?: XY,
  ): { pts: XY[]; len: number; contra: boolean; major: number } | null {
    const pa = this.m([A.lon, A.lat]),
      pb = this.m([B.lon, B.lat]),
      straight = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]),
      cap = RSHAPE.detourK * straight + RSHAPE.detourSlackM,
      // search bound in cost units: the geometric cap scaled by the largest normal multiplier, so the discounts never cut the search short (a contraflow service edge, 1.4 x 4, can exceed it)
      bound =
        cap *
          (long
            ? Math.max(1, RSHAPE.serviceCost, RSHAPE.contraCost)
            : observations
              ? (RSHAPE.serviceCost + RSHAPE.observationWeight) * (allowContra ? RSHAPE.contraCost : 1)
              : 1) +
        100;
    const sa = this.snap(A, pa, hdg(pa, pb), allowContra, previous, !!observations),
      sb = this.snap(B, pb, hdg(pa, pb), allowContra, undefined, !!observations);
    if (!sa.length || !sb.length) return null;
    const tunnels = long || [sa[0]!, sb[0]!].some(c => this.edges[c.i]!.ug);
    const evidence = observations?.map(this.m) ?? [];
    // Compare directed road segments with the corresponding observed trajectory. Cap the penalty so sparse evidence cannot force a detour.
    const evidenceCost = (e: Edge) => {
      if (evidence.length < 2) return 0;
      const mid: XY = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
      let nearest = Infinity;
      for (let i = 1; i < evidence.length; i++) {
        const a = evidence[i - 1]!,
          b = evidence[i]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 50 || angDiff(hdg(e.a, e.b), hdg(a, b)) > 60) continue;
        nearest = Math.min(nearest, distToSegment(mid, a, b));
      }
      if (nearest > 60) return 0;
      return Math.max(
        0,
        (Math.min(nearest, RSHAPE.observationCapM) * RSHAPE.observationWeight) / RSHAPE.observationCapM -
          (e.bus && nearest < 20 ? 0.15 : 0),
      );
    };
    // multi-source Dijkstra: sources = end of each candidate edge of A, targets = start of each candidate edge of B
    const dist = new Map<number, number>(),
      prev = new Map<number, number>(),
      heap = new Heap(),
      seed = new Map<number, number>(); // seed: node -> index into sa
    sa.forEach((c, k) => {
      const e = this.edges[c.i]!,
        d = (e.len - c.s) * (1 + evidenceCost(e)) + c.pen;
      if (d < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, d);
        seed.set(e.to, k);
        prev.delete(e.to);
        heap.push(d, e.to);
      }
    });
    const targets = new Map<number, number>();
    sb.forEach((c, k) => {
      const e = this.edges[c.i]!,
        extra = c.s * (1 + evidenceCost(e)) + c.pen;
      const cur = targets.get(e.from);
      if (cur === undefined || extra < sb[cur]!.s * (1 + evidenceCost(this.edges[sb[cur]!.i]!)) + sb[cur]!.pen) targets.set(e.from, k);
    });
    let best = Infinity,
      bestNode = -1,
      bestK = -1,
      direct: { ka: number; kb: number; cost: number } | null = null;
    // A and B on the same edge, B ahead: no routing needed
    sa.forEach((a, ka) =>
      sb.forEach((b, kb) => {
        if (a.i === b.i && b.s > a.s) {
          const cost = (b.s - a.s) * (1 + evidenceCost(this.edges[a.i]!)) + a.pen + b.pen;
          if (!direct || cost < direct.cost) direct = { ka, kb, cost };
        }
      }),
    );
    if (direct) {
      best = (direct as { cost: number }).cost;
    }
    while (heap.size) {
      const [d, u] = heap.pop();
      if (d > (dist.get(u) ?? Infinity) + 1e-9) continue;
      if (d >= best || d > bound) break;
      const tk = targets.get(u);
      if (tk !== undefined) {
        const total = d + sb[tk]!.s * (1 + evidenceCost(this.edges[sb[tk]!.i]!)) + sb[tk]!.pen;
        if (total < best) {
          best = total;
          bestNode = u;
          bestK = tk;
          direct = null;
        }
      }
      for (const ei of this.out[u]!) {
        const e = this.edges[ei]!;
        if (e.contra && !allowContra) continue;
        if (e.ug && !tunnels) continue;
        if (observations ? e.priv : e.bridge) continue;
        const w = long ? (RSHAPE.longGapCost[e.hw] ?? (e.svc ? RSHAPE.serviceCost : 1)) : e.svc ? RSHAPE.serviceCost : 1;
        const nd = d + e.len * (w + evidenceCost(e)) * (e.contra ? RSHAPE.contraCost : 1);
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, ei);
          heap.push(nd, e.to);
        }
      }
    }
    const lenOf = (pts: XY[]) => {
      let l = 0;
      for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
      return l;
    };
    const foot = (c: { i: number; s: number }): XY => {
      const e = this.edges[c.i]!;
      return [e.a[0] + ((e.b[0] - e.a[0]) * c.s) / e.len, e.a[1] + ((e.b[1] - e.a[1]) * c.s) / e.len];
    };
    let pts: XY[];
    let usedContra: boolean;
    if (direct && bestNode < 0) {
      const d = direct as { ka: number; kb: number };
      pts = [foot(sa[d.ka]!), foot(sb[d.kb]!)];
      usedContra = this.edges[sa[d.ka]!.i]!.contra;
    } else if (bestNode >= 0) {
      const chain: number[] = [];
      let n = bestNode;
      while (prev.has(n)) {
        const ei = prev.get(n)!;
        chain.push(ei);
        n = this.edges[ei]!.from;
      }
      chain.reverse();
      const ka = seed.get(n)!,
        ea = this.edges[sa[ka]!.i]!,
        eb = this.edges[sb[bestK]!.i]!;
      pts = [foot(sa[ka]!), ea.b, ...chain.map(ei => this.edges[ei]!.b), foot(sb[bestK]!)];
      usedContra = ea.contra || eb.contra || chain.some(ei => this.edges[ei]!.contra);
    } else return null;
    const len = lenOf(pts);
    if (len > cap) return null;
    let major = 0;
    if (bestNode >= 0) {
      let n = bestNode;
      while (prev.has(n)) {
        const e = this.edges[prev.get(n)!]!;
        if (e.hw === 'motorway' || e.hw === 'trunk') major += e.len;
        n = e.from;
      }
    }
    return { pts, len, contra: usedContra, major };
  }

  /** Median distance (metres) from GPS evidence points to a path: how well the path follows where buses were seen. */
  private fitToEvidence(pts: XY[], ev: XY[]): number {
    const d = ev
      .map(p => {
        let best = Infinity;
        for (let i = 1; i < pts.length; i++) best = Math.min(best, distToSegment(p, pts[i - 1]!, pts[i]!));
        return best;
      })
      .sort((a, b) => a - b);
    return d[Math.floor(d.length / 2)]!;
  }

  /** Route a whole pattern. Pairs that cannot be routed keep the straight chord between their stops. */
  routePattern(stops: ShapeStop[], observations?: Record<number, LL[]>): PatternShape | null {
    if (stops.length < 2) return null;
    const out: XY[] = [],
      stopIdx: number[] = [],
      st = { pairs: 0, routed: 0, contra: 0, chord: 0, long: 0 };
    const push = (p: XY) => {
      const l = out[out.length - 1];
      if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 0.05) out.push(p);
    };
    push(this.m([stops[0]!.lon, stops[0]!.lat]));
    stopIdx.push(0);
    for (let k = 0; k + 1 < stops.length; k++) {
      const A = stops[k]!,
        B = stops[k + 1]!,
        pb = this.m([B.lon, B.lat]);
      st.pairs++;
      const pa = this.m([A.lon, A.lat]);
      if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) >= RSHAPE.longGapM) st.long++;
      const hints = observations?.[k];
      const short = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) < RSHAPE.longGapM;
      const previous = short && k > 0 && (hints || observations?.[k - 1]) ? out[out.length - 1] : undefined;
      let r = this.routePair(A, B, false, hints, previous),
        contra = false;
      // Observations choose among legal paths; they never justify contraflow. If the guided pair (or the carriageway the previous
      // guided pair ended on) leaves no legal path, drop both pairs' observations and route the pattern again before allowing it.
      // Observations choose among legal paths; they never justify contraflow. If the guided pair finds no legal path, retry this
      // pair alone: first without continuity (the previous guided pair may have ended on a carriageway with no legal way on),
      // then without its hints. A long-gap pair ignores both, so it goes straight to the contraflow fallback below.
      if (!r && short && previous) r = this.routePair(A, B, false, hints);
      if (!r && short && hints) r = this.routePair(A, B, false);
      // Hints and continuity choose among parallel carriageways of similar length; they never justify a detour (a stop on a
      // one-way bus bay whose exit leads the wrong way, or evidence pulled onto a side street). Compare with the plain route.
      if (r && (hints || previous)) {
        const plain = this.routePair(A, B, false);
        if (plain && r.len > plain.len * RSHAPE.guidedDetourK + RSHAPE.guidedDetourM) r = plain;
        // ...and a guided pair must follow its own evidence at least as well as the plain route does. Otherwise the hints came from
        // somewhere else (another carriageway's trips, a short-turn) and moved the line off the road buses use (281 on 松仁路).
        else if (plain && hints && hints.length >= 2) {
          const ev = hints.map(this.m);
          if (this.fitToEvidence(r.pts, ev) > this.fitToEvidence(plain.pts, ev) + RSHAPE.hintFitMarginM) r = plain;
        }
      }
      if (!r) {
        r = this.routePair(A, B, true, hints, previous) ?? ((hints || previous) && this.routePair(A, B, true)) ?? null;
        contra = !!r;
      }
      if (r) {
        st.routed++;
        if (contra) st.contra++;
        const a0 = out[out.length - 1]!;
        if (Math.hypot(a0[0] - r.pts[0]![0], a0[1] - r.pts[0]![1]) > 0.05) push(r.pts[0]!);
        for (let i = 1; i < r.pts.length; i++) push(r.pts[i]!);
      } else {
        st.chord++;
        push(pb);
      }
      stopIdx.push(out.length - 1);
    }
    if (out.length < 2) return null;
    return { ...simplify(out, stopIdx, RSHAPE.simplifyM, this.back), stats: st };
  }
}

/** Douglas-Peucker that never drops a stop's vertex. Returns [lon, lat] points and the remapped stop indices. */
function simplify(pts: XY[], stopIdx: number[], tol: number, back: (p: XY) => LL): { pts: LL[]; stopIdx: number[] } {
  const keep = new Uint8Array(pts.length);
  for (const i of stopIdx) keep[i] = 1;
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const rec = (lo: number, hi: number) => {
    if (hi <= lo + 1) return;
    let md = -1,
      mi = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment(pts[i]!, pts[lo]!, pts[hi]!);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > tol) {
      keep[mi] = 1;
      rec(lo, mi);
      rec(mi, hi);
    }
  };
  const kept: number[] = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) kept.push(i);
  for (let k = 0; k + 1 < kept.length; k++) rec(kept[k]!, kept[k + 1]!);
  const map = new Map<number, number>(),
    res: LL[] = [];
  for (let i = 0; i < pts.length; i++)
    if (keep[i]) {
      map.set(i, res.length);
      const ll = back(pts[i]!);
      res.push([+ll[0].toFixed(6), +ll[1].toFixed(6)]);
    }
  return { pts: res, stopIdx: stopIdx.map(i => map.get(i)!) };
}

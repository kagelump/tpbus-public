// What the map and cards draw for a TSDM controller (src/core/signals/direction.ts), as pure data: one head per bound approach with a state per movement,
// the kind of green (arrow lamp vs circular), an "edge" flag near uncertain changes, the stage strip for the junction card, and the movement a route takes.
import {
  angDiff,
  approaches,
  matchApproach,
  planContext,
  type PlanContext,
  type DirBundle,
  type DirController,
  type DirLight,
  type DirState,
  type Ind,
  type Move,
  type Tier,
} from './direction';
import { Frame } from '../geometry/frame';
import { PolylinePath, RouteAnchor, type LocalFrame } from '../route-anchor';

/** Model timing allowance added to the device-clock bound: the eps scan is flat over 0..4 s and bus GPS trails reality by 0-5 s. */
export const MODEL_U_S = 2;
export type HeadMove = 'L' | 'S' | 'R';
export const HEAD_MOVES: HeadMove[] = ['L', 'S', 'R'];
const MASK: Record<HeadMove | 'U', number> = { L: 1, S: 2, R: 4, U: 8 },
  TOL = 30,
  TAIPEI = 8 * 3600,
  DAY = 86400;
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** One piece of a movement's cycle: [start s, end s, state, green kind ('a' arrow lamp, 'c' circular green, '' otherwise)]. */
export type Seg = [number, number, DirLight, 'a' | 'c' | ''];

/** Per-stage view of one approach and movement: on (green), which kind, and any flashing indication. */
function stageServes(stage: Ind[], travel: number, move: HeadMove | '*'): { on: boolean; kind: 'a' | 'c' | ''; flash: DirLight | null } {
  const mine = stage.filter(i => angDiff(i[0], travel) <= TOL);
  let arrow = false,
    circ = false,
    fa = false,
    fr = false;
  for (const i of mine) {
    if (i[2] >= 2) {
      if (move === '*' || i[1] === 0 || (i[1] & MASK[move]) !== 0) {
        if (i[2] === 2) fa = true;
        else fr = true;
      }
      continue;
    }
    if (!(move === '*' || (i[1] & MASK[move]) !== 0 || i[2] === 1)) continue;
    if (i[2] === 1) circ = true;
    else arrow = true;
  }
  const fl: DirLight | null = fa ? 'flashing-amber' : fr ? 'flashing-red' : null;
  return { on: arrow || circ, kind: circ ? 'c' : arrow ? 'a' : '', flash: fl };
}

/** The movements an approach has at all (in any order and stage), in head order. A circular green serves L, S and R. */
export function approachMoves(c: DirController, travel: number): HeadMove[] {
  const has = new Set<HeadMove>();
  for (const stages of Object.values(c.o))
    for (const st of stages)
      for (const i of st) {
        if (angDiff(i[0], travel) > TOL || i[2] >= 2) continue;
        if (i[2] === 1) {
          has.add('L');
          has.add('S');
          has.add('R');
        } else for (const m of HEAD_MOVES) if (i[1] & MASK[m]) has.add(m);
      }
  return HEAD_MOVES.filter(m => has.has(m));
}

/** Movements the approach ever gets on a green arrow lamp: the head draws an arrow lamp for each. */
export function arrowLampMoves(c: DirController, travel: number): HeadMove[] {
  const has = new Set<HeadMove>();
  for (const stages of Object.values(c.o))
    for (const st of stages)
      for (const i of st) if (i[2] === 0 && angDiff(i[0], travel) <= TOL) for (const m of HEAD_MOVES) if (i[1] & MASK[m]) has.add(m);
  return HEAD_MOVES.filter(m => has.has(m));
}

/** Same states as direction.ts movementTimeline (which the parity tests pin), plus the green kind of each green piece. */
export function movementSegments(plan: [string, number, number, number[]], stages: Ind[][], travel: number, move: HeadMove): Seg[] {
  const gyr = plan[3],
    n = gyr.length / 3;
  const hasS = stages.some(st => st.some(i => angDiff(i[0], travel) <= TOL && i[2] <= 1 && ((i[1] & MASK.S) !== 0 || i[2] === 1)));
  const m: HeadMove | '*' = move === 'S' && !hasS ? '*' : move; // the stem of a T: its vehicles must turn (as movementTimeline)
  const v = stages.map(st => stageServes(st, travel, m));
  const segs: Seg[] = [];
  let a = 0;
  for (let k = 0; k < n; k++) {
    const g = gyr[3 * k]!,
      y = gyr[3 * k + 1]!,
      r = gyr[3 * k + 2]!,
      s = v[k]!;
    if (!s.on) segs.push([a, a + g + y + r, s.flash ?? 'red', '']);
    else if (v[(k + 1) % n]!.on) segs.push([a, a + g + y + r, 'green', s.kind]);
    else {
      segs.push([a, a + g, 'green', s.kind]);
      if (y) segs.push([a + g, a + g + y, 'amber', '']);
      if (r) segs.push([a + g + y, a + g + y + r, 'red', '']);
    }
    a += g + y + r;
  }
  const out: Seg[] = [];
  for (const s of segs) {
    if (s[1] <= s[0]) continue;
    const l = out[out.length - 1];
    if (l && l[2] === s[2] && l[3] === s[3] && l[1] === s[0]) l[1] = s[1];
    else out.push([...s]);
  }
  return out;
}

export interface MoveView {
  state: DirLight;
  kind: 'a' | 'c' | '';
  /** epoch ms of the next modelled change */ untilMs?: number;
  /** epoch ms the movement next flips between go (green, arrow or circular) and stop (see flipAt) */ flipMs?: number;
  /** that flip, or the last one, is within the timing uncertainty (a change of green kind does not count) */ flipEdge?: boolean;
  /** within the timing uncertainty of a change: draw the state, pulsing */ edge: boolean;
}
export interface ApproachView {
  /** diagram travel heading (the key into c.a / c.b) */ travel: number;
  /** real travel bearing (OSM) */ bearing: number;
  tier: Tier;
  reason: DirState['reason'];
  plan?: string;
  cycleS?: number;
  phase?: number;
  moves: Partial<Record<HeadMove, MoveView>>;
  /** movements this approach ever gets on an arrow lamp (the head's arrow lamps) */ arrowLamps: HeadMove[];
  /** per movement over one cycle (for the card's bar) */ segs: Partial<Record<HeadMove, Seg[]>>;
}

type Ctx = PlanContext;
export const controllerContext = (b: DirBundle, c: DirController, tMs: number): Ctx => planContext(b, c, tMs);

/** Apply the timing uncertainty to one movement: `edge` near a change; an amber too short to place confidently is folded into the green -> red change. */
export function edgeView(segs: Seg[], phase: number, cycle: number, tMs: number, uS: number): MoveView {
  const i = segs.findIndex(s => phase >= s[0] && phase < s[1]);
  if (i < 0) return { state: 'unknown', kind: '', edge: false };
  const at = (k: number) => segs[mod(k, segs.length)]!,
    cur = at(i);
  if (!Number.isFinite(uS)) return { state: 'unknown', kind: '', edge: false };
  let state = cur[2],
    kind = cur[3],
    end: number;
  if (cur[2] === 'amber' && cur[1] - cur[0] <= 2 * uS && segs.length > 1) {
    const mid = (cur[0] + cur[1]) / 2,
      prev = at(i - 1),
      next = at(i + 1);
    if (phase < mid) {
      state = prev[2];
      kind = prev[3];
      end = mid;
    } else {
      state = next[2];
      kind = next[3];
      end = cur[1] + (next[1] - next[0]);
    }
    return { state, kind, untilMs: tMs + (end - phase) * 1000, edge: true };
  }
  const sinceStart = phase - cur[0],
    toEnd = cur[1] - phase,
    wrapsFull = segs.length === 1;
  const same = (s: Seg) => s[2] === state && s[3] === kind;
  const prev = at(i - 1),
    next = at(i + 1);
  const sinceChange = sinceStart + (same(prev) ? prev[1] - prev[0] : 0);
  const toChange =
    toEnd + (same(next) ? next[1] - next[0] : next[2] === 'amber' && next[1] - next[0] <= 2 * uS ? (next[1] - next[0]) / 2 : 0);
  const edge = !wrapsFull && (toChange < uS || sinceChange < uS);
  return { state, kind, untilMs: wrapsFull ? undefined : tMs + toChange * 1000, edge };
}

/**
 * When a movement next flips between go and stop, as epoch ms, and whether that flip or the last one lies within the uncertainty `uS`
 * (undefined: it never flips in the cycle). Go is green of either kind, so an arrow running into a circular green is one green; an amber
 * short enough for edgeView to fold flips at its middle, as edgeView does.
 */
export function flipAt(segs: Seg[], phase: number, tMs: number, uS: number): { atMs: number; edge: boolean } | undefined {
  const parts: Array<[number, number, boolean]> = [];
  for (const s of segs)
    if (s[2] === 'amber' && s[1] - s[0] <= 2 * uS && segs.length > 1) {
      const mid = (s[0] + s[1]) / 2;
      parts.push([s[0], mid, true], [mid, s[1], false]);
    } else parts.push([s[0], s[1], s[2] === 'green']);
  const i = parts.findIndex(p => phase >= p[0] && phase < p[1]);
  if (i < 0) return undefined;
  const n = parts.length,
    go = parts[i]![2];
  let since = phase - parts[i]![0];
  for (let k = 1; k < n && parts[(i - k + n) % n]![2] === go; k++) since += parts[(i - k + n) % n]![1] - parts[(i - k + n) % n]![0];
  let acc = parts[i]![1] - phase;
  for (let k = 1; k < n; k++) {
    const p = parts[(i + k) % n]!;
    if (p[2] !== go) return { atMs: tMs + acc * 1000, edge: acc < uS || since < uS };
    acc += p[1] - p[0];
  }
  return undefined;
}

/** The head for one approach at instant tMs. `clockU` is the device-clock bound (s); Infinity makes everything unknown. */
export function approachView(
  b: DirBundle,
  c: DirController,
  tMs: number,
  travel: number,
  clockU: number,
  ctx: Ctx = controllerContext(b, c, tMs),
): ApproachView {
  const tier = c.a[String(travel)] ?? 'u',
    bearing = c.b?.[String(travel)] ?? travel;
  const base: ApproachView = {
    travel,
    bearing,
    tier,
    reason: ctx.reason,
    plan: ctx.pid,
    cycleS: ctx.plan?.[1],
    phase: ctx.phase,
    moves: {},
    segs: {},
    arrowLamps: arrowLampMoves(c, travel),
  };
  const moves = approachMoves(c, travel);
  if (ctx.reason === 'model') {
    if (tier === 'x') base.reason = 'gps-contradicted';
    else if (!Number.isFinite(clockU)) base.reason = 'clock-uncertain';
    else if (!ctx.stages!.some(stage => stage.some(i => angDiff(i[0], travel) <= TOL))) base.reason = 'approach-not-in-diagram';
  }
  if (base.reason !== 'model') {
    for (const m of moves) base.moves[m] = { state: 'unknown', kind: '', edge: false };
    return base;
  }
  for (const m of moves) {
    const segs = movementSegments(ctx.plan!, ctx.stages!, travel, m);
    base.segs[m] = segs;
    const mv = edgeView(segs, ctx.phase!, ctx.plan![1], tMs, clockU + MODEL_U_S),
      flip = flipAt(segs, ctx.phase!, tMs, clockU + MODEL_U_S);
    base.moves[m] = flip === undefined ? mv : { ...mv, flipMs: flip.atMs, flipEdge: flip.edge };
  }
  return base;
}

/** Every approach of a controller (sorted by real bearing). */
export function controllerView(b: DirBundle, c: DirController, tMs: number, clockU: number): ApproachView[] {
  const ctx = controllerContext(b, c, tMs);
  return approaches(c)
    .map(t => approachView(b, c, tMs, t, clockU, ctx))
    .sort((x, y) => x.bearing - y.bearing);
}

/** Earliest modelled change across the views (for the refresh timer). */
export function nextChange(views: ApproachView[]): number | null {
  let n: number | null = null;
  for (const v of views) for (const m of Object.values(v.moves)) if (m?.untilMs != null && (n == null || m.untilMs < n)) n = m.untilMs;
  return n;
}

/** Light codes in icon keys: g green, y amber, r red, f flashing amber, F flashing red, u unknown, - absent. */
export const LIGHT_CODE: Record<DirLight, string> = {
  green: 'g',
  amber: 'y',
  red: 'r',
  'flashing-amber': 'f',
  'flashing-red': 'F',
  unknown: 'u',
};
export interface HeadLamps {
  /** the circular lamp */ ball: DirLight;
  /** green arrow lamps lit (protected movements) */ arrows: HeadMove[];
}
/** A Taipei-style head: arrows light for movements green on an arrow; the ball is green when any movement runs on a circular green,
 *  else amber when any movement is amber, else red / flashing / unknown. Red ball + green arrow = a protected movement. */
export function headLamps(v: ApproachView): HeadLamps {
  const ms = HEAD_MOVES.map(m => v.moves[m]).filter((x): x is MoveView => !!x);
  const arrows = HEAD_MOVES.filter(m => v.moves[m]?.state === 'green' && v.moves[m]?.kind === 'a');
  const any = (s: DirLight) => ms.some(x => x.state === s);
  const ball: DirLight =
    !ms.length || ms.every(x => x.state === 'unknown')
      ? 'unknown'
      : ms.some(x => x.state === 'green' && x.kind === 'c')
        ? 'green'
        : any('amber')
          ? 'amber'
          : any('flashing-amber')
            ? 'flashing-amber'
            : any('flashing-red')
              ? 'flashing-red'
              : 'red';
  return { ball, arrows };
}
/** Icon key of a head: style (c chevrons | h realistic), tier, per-movement codes (L S R), the ball and lit arrows. Equal keys draw identically. */
export function headKey(v: ApproachView, style: 'c' | 'h', emphasis?: HeadMove): string {
  const em = emphasis ? `-m${emphasis}` : '';
  if (style === 'c') return `dc-${v.tier}-${HEAD_MOVES.map(m => (v.moves[m] ? LIGHT_CODE[v.moves[m]!.state] : '-')).join('')}${em}`;
  const l = headLamps(v);
  return `dh-${v.tier}-${HEAD_MOVES.map(m => (v.arrowLamps.includes(m) ? (l.arrows.includes(m) ? 'A' : 'o') : '-')).join('')}-${LIGHT_CODE[l.ball]}${em}`;
}
export function timedApproach(v: ApproachView): boolean {
  return (
    v.reason === 'model' && v.tier !== 'x' && Object.values(v.moves).some(move => !!move && ['red', 'amber', 'green'].includes(move.state))
  );
}

/** Junction pin tier: the best GPS evidence among the approaches (contradicted counts as none). */
export function junctionTier(c: DirController): 'v' | 'w' | 'u' {
  const t = Object.values(c.a);
  return t.includes('v') ? 'v' : t.includes('w') ? 'w' : 'u';
}
/** A controller TSDM can draw: it has a usable phase order and real (OSM) bearings for its approaches. */
export const dirCovers = (c: DirController) => Object.keys(c.o).length > 0 && !!c.b && Object.keys(c.b).length > 0;

export interface StageView {
  /** indications: real bearing, movement mask, kind */ inds: Array<{ bearing: number; mask: number; kind: 'a' | 'c' | 'fa' | 'fr' }>;
  start: number;
  green: number;
  end: number;
}
export interface JunctionView {
  reason: DirState['reason'];
  plan?: string;
  cycleS?: number;
  phase?: number;
  stages: StageView[];
  current: number;
  /** 0..1 through the current stage */ progress: number;
  nextPlanAtMs?: number;
}
/** The stage strip for the junction card: every stage of the order in force, drawn on the real approach bearings, and where the cycle is now. */
export function junctionView(b: DirBundle, c: DirController, tMs: number, clockU = 0): JunctionView {
  const ctx = controllerContext(b, c, tMs);
  const out: JunctionView = {
    reason: ctx.reason,
    plan: ctx.pid,
    cycleS: ctx.plan?.[1],
    phase: ctx.phase,
    stages: [],
    current: -1,
    progress: 0,
    nextPlanAtMs: nextPlanAt(c, tMs),
  };
  if (ctx.reason !== 'model') return out;
  const gyr = ctx.plan![3];
  let a = 0;
  ctx.stages!.forEach((st, k) => {
    const g = gyr[3 * k]!,
      y = gyr[3 * k + 1]!,
      r = gyr[3 * k + 2]!;
    out.stages.push({
      start: a,
      green: g,
      end: a + g + y + r,
      inds: st.map(i => ({
        bearing: c.b?.[String(snap(c, i[0]))] ?? i[0],
        mask: i[1],
        kind: i[2] === 0 ? 'a' : i[2] === 1 ? 'c' : i[2] === 2 ? 'fa' : 'fr',
      })),
    });
    if (Number.isFinite(clockU) && ctx.phase! >= a && ctx.phase! < a + g + y + r) {
      out.current = k;
      out.progress = (ctx.phase! - a) / Math.max(1, g + y + r);
    }
    a += g + y + r;
  });
  return out;
}
/** The approach key an indication heading belongs to (headings within the approach tolerance share one). */
const snap = (c: DirController, h: number) => approaches(c).find(x => angDiff(x, h) <= TOL) ?? h;

/** Epoch ms of the next scheduled plan change today (null when none is left today). */
export function nextPlanAt(c: DirController, tMs: number): number | undefined {
  const lf = tMs / 1000 + TAIPEI,
    dayN = Math.floor(lf / DAY),
    minute = Math.floor((lf - dayN * DAY) / 60),
    iso = mod(dayN + 3, 7) + 1;
  const rule = c.s.find(r => r[0].includes(iso));
  if (!rule) return undefined;
  let cur: string | null = null;
  for (const [m, p] of rule[1]) if (m <= minute) cur = p;
  for (const [m, p] of rule[1]) if (m > minute && p !== cur) return (dayN * DAY + m * 60 - TAIPEI) * 1000;
  return undefined;
}

/** The movement a vehicle makes from travel bearing `inB` to `outB` (both compass degrees): S within 35 degrees, U beyond 150, else L / R. */
export function turnOf(inB: number, outB: number): Move {
  const d = mod(outB - inB + 180, 360) - 180;
  return Math.abs(d) <= 35 ? 'S' : Math.abs(d) >= 150 ? 'U' : d < 0 ? 'L' : 'R';
}

export interface RouteUse {
  id: string;
  travel: number;
  move: Move;
  /** Metres along the route path of this pass (closest approach to the controller's point). */
  s: number;
}
/** How near a route must pass a controller's point to use it, and where the legs either side of it are read (metres from the pass). */
export const ROUTE_USE_RADIUS_M = 30,
  LEG_NEAR_M = 10,
  LEG_FAR_M = 40;
/**
 * Which approach and movement a route uses at each controller it passes, in travel order. Every pass counts (a route through the same
 * junction twice uses it twice). The inbound and outbound bearings are the route's own legs 10-40 m either side of the pass, not chords to
 * its closest point, which on a rounded turn sits mid-corner. Passes where the route starts or ends, and approaches that do not bind, are
 * skipped; two passes of one approach closer than 60 m (a route wavering at the edge of the radius) are one.
 */
export function routePasses(b: DirBundle, anchor: RouteAnchor, frame: LocalFrame, radiusM = ROUTE_USE_RADIUS_M): RouteUse[] {
  const [x0, y0, x1, y1] = anchor.bounds(),
    out: Array<RouteUse & { d: number }> = [];
  for (const c of b.controllers) {
    const p = { x: frame.x(c.lo), y: frame.y(c.la) };
    if (p.x < x0 - radiusM || p.x > x1 + radiusM || p.y < y0 - radiusM || p.y > y1 + radiusM || !dirCovers(c)) continue;
    for (const pass of anchor.passesNear(p, radiusM)) {
      const inB = anchor.heading(pass.s - LEG_FAR_M, pass.s - LEG_NEAR_M),
        outB = anchor.heading(pass.s + LEG_NEAR_M, pass.s + LEG_FAR_M);
      if (inB === null || outB === null) continue; // the route starts or ends here: no turn to read
      const ap = matchApproach(c, inB);
      if (ap === null) continue;
      const dup = out.find(u => u.id === c.id && u.travel === ap && Math.abs(u.s - pass.s) < 60);
      if (dup && dup.d <= pass.d) continue;
      if (dup) out.splice(out.indexOf(dup), 1);
      out.push({ id: c.id, travel: ap, move: turnOf(inB, outB), s: pass.s, d: pass.d });
    }
  }
  return out.sort((a, b) => a.s - b.s).map(({ id, travel, move, s }) => ({ id, travel, move, s }));
}
/** `routePasses` for route lines given as [lon, lat] points in travel order (each line is its own path; `s` is along that line). */
export function routeUses(b: DirBundle, lines: [number, number][][], radiusM = ROUTE_USE_RADIUS_M): RouteUse[] {
  const out: RouteUse[] = [];
  for (const line of lines) {
    if (line.length < 2) continue;
    const frame = new Frame(line[0]![1], line[0]![0]);
    out.push(
      ...routePasses(
        b,
        new RouteAnchor(new PolylinePath(line.map(([lon, lat]) => ({ x: frame.x(lon), y: frame.y(lat) })))),
        frame,
        radiusM,
      ),
    );
  }
  return out;
}
/** The selected route's passes by controller id. */
export const usesById = (uses: readonly RouteUse[]) => {
  const m = new Map<string, RouteUse[]>();
  for (const u of uses) m.set(u.id, [...(m.get(u.id) ?? []), u]);
  return m;
};

/** Map features for TSDM controllers. Heads stand ARM_M out along the arm the traffic arrives on and LATERAL_M to the right of it (near-side stop line). */
export const HEAD_ARM_M = 20,
  HEAD_LATERAL_M = 4;
const M_PER_DEG = 111_320,
  J_ICON = { v: 'sig-j-h', w: 'sig-j-m', u: 'sig-j-u' } as const;
export interface DirFeature {
  id: string;
  k: 'h' | 'j';
  icon: string;
  /** realistic head key (k = 'h') */ icon2?: string;
  /** route context: 1 the selected route uses this head, 0 not */ ru?: 0 | 1;
  /** diagram travel key of the head */ tr?: number;
  /** metres along the route of the pass this head is placed for (placed heads only) */ s?: number;
  /** placed heads: the countdown for the route's movement (see rideCountdown) */ cd?: RideCountdown;
  /** the head has a row of arrow lamps (it is taller) */ tall?: 0 | 1;
  hd: number;
  lon: number;
  lat: number;
}
/** Where a head the route uses stands instead of its junction-anchored spot: [lon, lat], or null to keep the default. */
export type HeadPlace = (c: DirController, use: RouteUse) => [number, number] | null;
export const dirId = (c: DirController) => `d:${c.id}`;
/** Junction pins (one per controller; their look depends only on the evidence tier, so they never need re-evaluation). */
export const dirJunctionFeatures = (cs: DirController[]): DirFeature[] =>
  cs.map(c => ({ id: dirId(c), k: 'j', icon: J_ICON[junctionTier(c)], hd: 0, lon: c.lo, lat: c.la }));
/**
 * Heads for the given controllers at tMs. `uses`: the selected route's passes per controller (null: no route). `place`: where a head the
 * route uses stands (the follow view puts it on the route's own exit); with it, a head gets one feature per pass, else one at its junction.
 */
export function dirHeadFeatures(
  b: DirBundle,
  cs: DirController[],
  tMs: number,
  clockU: number,
  uses: ReadonlyMap<string, readonly RouteUse[]> | null,
  place?: HeadPlace,
  onlyTimed = false,
): { features: DirFeature[] } {
  const features: DirFeature[] = [];
  for (const c of cs) {
    const cos = Math.cos((c.la * Math.PI) / 180),
      cUses = uses?.get(c.id) ?? [];
    for (const v of controllerView(b, c, tMs, clockU)) {
      if (onlyTimed && !timedApproach(v)) continue;
      const mine = cUses.filter(u => u.travel === v.travel);
      const arm = ((v.bearing + 180) * Math.PI) / 180,
        right = ((v.bearing + 90) * Math.PI) / 180,
        north = HEAD_ARM_M * Math.cos(arm) + HEAD_LATERAL_M * Math.cos(right),
        east = HEAD_ARM_M * Math.sin(arm) + HEAD_LATERAL_M * Math.sin(right),
        home: [number, number] = [c.lo + east / (M_PER_DEG * cos), c.la + north / M_PER_DEG];
      const push = (use: RouteUse | undefined, at: [number, number], s?: number) => {
        const cd = s !== undefined && use ? rideCountdown(v, use.move, tMs, nextPlanAt(c, tMs)) : null;
        const em = use && (use.move === 'L' || use.move === 'S' || use.move === 'R') && v.moves[use.move] ? use.move : undefined;
        features.push({
          id: dirId(c),
          k: 'h',
          icon: headKey(v, 'c', em),
          icon2: headKey(v, 'h', em),
          ru: uses ? (use ? 1 : 0) : undefined,
          tr: v.travel,
          ...(s === undefined ? {} : { s }),
          ...(cd ? { cd } : {}),
          tall: v.arrowLamps.length ? 1 : 0,
          hd: v.bearing,
          lon: at[0],
          lat: at[1],
        });
      };
      if (!place || !mine.length) push(mine[0], home);
      else for (const u of mine) push(u, place(c, u) ?? home, u.s);
    }
  }
  return { features };
}
/** Controllers whose point lies inside [w, s, e, n] (degrees). */
export const dirInBox = (cs: DirController[], box: [number, number, number, number]) =>
  cs.filter(c => c.lo >= box[0] && c.lo <= box[2] && c.la >= box[1] && c.la <= box[3]);

/** Follow view: a head the route uses stands on the road the bus leaves by, this far past the pass and this far right of the route there. */
export const RIDE_HEAD_PAST_M = 25,
  RIDE_HEAD_LATERAL_M = 9,
  /** How many of the route's next signals the follow view shows. */
  RIDE_HEADS_AHEAD = 3;
/**
 * Ride placement: after the junction on the route's own exit (so a turning bus sees its light on the road it turns into, not across on the
 * road it leaves), to the right of the route's heading there. A stylised spot, not a surveyed pole position.
 */
export const exitPlace =
  (anchor: RouteAnchor, frame: LocalFrame): HeadPlace =>
  (_c, u) => {
    const p = anchor.roadside(u.s + RIDE_HEAD_PAST_M, RIDE_HEAD_LATERAL_M);
    return [frame.lon(p.x), frame.lat(p.y)];
  };
/** Index of the first pass (in travel order) the bus at `busS` has not yet reached the middle of, or -1. */
export const firstAhead = (passes: readonly RouteUse[], busS: number) => passes.findIndex(u => u.s > busS);
/** The passes the bus has not yet reached the middle of: the next `n` from distance `busS`. */
export function passesAhead(passes: readonly RouteUse[], busS: number, n = RIDE_HEADS_AHEAD): RouteUse[] {
  const i = firstAhead(passes, busS);
  return i < 0 ? [] : passes.slice(i, i + n);
}

/** A countdown on a ride head: whole seconds to the route's movement flipping, whether it is go now, and whether the flip is uncertain. */
export interface RideCountdown {
  s: number;
  /** epoch ms of the flip (the count steps down at each whole second before it) */ atMs: number;
  go: boolean;
}
/** Longest countdown shown (a longer wait shows none). */
export const COUNTDOWN_MAX_S = 199;
/** Whole seconds shown for a change `untilMs` away from `nowMs`: rounded up, never under 1 (at the change the next count starts). */
export const countdownSeconds = (untilMs: number, nowMs: number) => Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
/**
 * Eligible timed plans include those with weak or no GPS evidence. Flashing, unknown and contradicted phases have no countdown.
 */
export function rideCountdown(v: ApproachView, move: Move, tMs: number, planAtMs?: number): RideCountdown | null {
  if (v.reason !== 'model' || v.tier === 'x' || (move !== 'L' && move !== 'S' && move !== 'R')) return null;
  const m = v.moves[move];
  if (!m || m.flipMs === undefined || (m.state !== 'green' && m.state !== 'red')) return null;
  if (planAtMs !== undefined && m.flipMs > planAtMs) return null;
  const s = countdownSeconds(m.flipMs, tMs);
  return s > COUNTDOWN_MAX_S ? null : { s, atMs: m.flipMs, go: m.state === 'green' };
}

// f(t, controller, travel heading, movement) -> green / amber / red (or flashing, or unknown) for every documented Taipei signal controller.
// Pure evaluation of public/geo/signal-direction.json (scripts/build_signal_directions.py); mirrors scripts/signal_directions.py, which the tests pin.
// Sources: the published weekly schedule and timing plans (cycle, offset, per-stage green/amber/all-red) and the movements each stage serves, read
// from the controller's PDF phase diagram. Clock: phase = (local seconds since midnight - offset - eps) mod cycle, stage 1 at phase 0.
// These are MODEL ESTIMATES from published plans, never observed controller state; anything not trusted is 'unknown'.

export type DirLight = 'green' | 'amber' | 'red' | 'flashing-amber' | 'flashing-red' | 'unknown';
export type Move = 'L' | 'S' | 'R' | 'U' | '*';
/** GPS evidence for an approach: v verified by bus crossings, w weak, u unverified (no buses), x contradicted (buses do not follow the plan) */
export type Tier = 'v' | 'w' | 'u' | 'x';
/** [travel heading deg (diagram, 8-way), movement mask L=1 S=2 R=4 U=8, kind 0 arrows | 1 circular green | 2 flashing yellow | 3 flashing red] */
export type Ind = [number, number, number];
export interface DirController {
  id: string;
  n: string;
  la: number;
  lo: number;
  /** [[ISO weekdays], [[start minute, plan id], ...]] */ s: Array<[number[], Array<[number, string]>]>;
  /** plan id -> [phase order, cycle s, offset s, flat g,y,r per stage] */ p: Record<string, [string, number, number, number[]]>;
  /** phase order -> per stage, the indications */ o: Record<string, Ind[][]>;
  /** diagram travel heading -> evidence tier */ a: Record<string, Tier>;
  /** diagram travel heading -> real travel bearing of the OSM road arm it binds to (diagrams are schematic) */ b?: Record<string, number>;
}
export interface DirBundle {
  v: 1;
  timezone: 'Asia/Taipei';
  eps: number;
  transitionCycles: number;
  /** when the published plans behind this bundle were fetched: provenance only, nothing is withheld by age */ snapshotFetchedAt?: string;
  nonStandardDays?: string[];
  calendarThrough?: string;
  controllers: DirController[];
}
export interface DirState {
  state: DirLight;
  reason:
    | 'model'
    | 'no-plan'
    | 'no-diagram'
    | 'approach-not-in-diagram'
    | 'plan-transition'
    | 'non-standard-day'
    | 'beyond-calendar'
    | 'gps-contradicted'
    | 'clock-uncertain';
  tier?: Tier;
  plan?: string;
  /** seconds into the cycle */ phase?: number;
  /** epoch ms when the modelled state next changes */ untilMs?: number;
}

const MASK: Record<Exclude<Move, '*'>, number> = { L: 1, S: 2, R: 4, U: 8 };
export const TAIPEI = 8 * 3600,
  DAY = 86400;
const APPROACH_TOL = 30,
  MATCH_MAX = 30,
  MATCH_MARGIN = 25;
export const mod = (a: number, n: number) => ((a % n) + n) % n;
export const angDiff = (a: number, b: number) => Math.abs(mod(a - b + 180, 360) - 180);

/** The last day's date string: calls on the same day reuse it (formatting a Date dominated counting a controller's usable minutes). */
let dateDay = NaN,
  dateStr = '';
export function local(tMs: number) {
  const lf = tMs / 1000 + TAIPEI,
    dayN = Math.floor(lf / DAY),
    sod = lf - dayN * DAY;
  if (dayN !== dateDay) {
    dateDay = dayN;
    dateStr = new Date(dayN * DAY * 1000).toISOString().slice(0, 10);
  }
  return { sod, dayN, iso: mod(dayN + 3, 7) + 1, date: dateStr };
}

export function planAt(c: DirController, iso: number, minute: number): [string | null, number] {
  const rule = c.s.find(r => r[0].includes(iso));
  let cur: string | null = null,
    start = 0;
  for (const [m, pid] of rule?.[1] ?? [])
    if (m <= minute) {
      cur = pid;
      start = m;
    }
  return [cur, start];
}

/** distinct travel headings served at this controller (any order, any stage) */
export function approaches(c: DirController): number[] {
  const hs: number[] = [];
  for (const st of Object.values(c.o))
    for (const stage of st) for (const [h] of stage) if (hs.every(x => angDiff(x, h) > APPROACH_TOL)) hs.push(h);
  return hs.sort((a, b) => a - b);
}

/** bind a real travel heading to a diagram approach via its real (OSM) bearing: nearest, within MATCH_MAX and unambiguous */
export function matchApproach(c: DirController, heading: number): number | null {
  const ds = approaches(c)
    .map(h => [angDiff(c.b?.[String(h)] ?? h, heading), h] as const)
    .sort((x, y) => x[0] - y[0]);
  if (!ds.length || ds[0]![0] > MATCH_MAX) return null;
  if (ds.length > 1 && ds[1]![0] - ds[0]![0] < MATCH_MARGIN) return null;
  return ds[0]![1];
}

const permits = (i: Ind, move: Move) => i[2] <= 1 && (move === '*' || (i[1] & MASK[move]) !== 0 || (i[2] === 1 && move !== 'U'));

/** Piecewise states over one cycle for one approach and movement: [[start, end, state], ...] covering [0, cycle). */
export function movementTimeline(
  plan: [string, number, number, number[]],
  stages: Ind[][],
  travel: number,
  move: Move,
): Array<[number, number, DirLight]> {
  const gyr = plan[3],
    n = gyr.length / 3;
  const mine = stages.map(st => st.filter(i => angDiff(i[0], travel) <= APPROACH_TOL));
  if (move === 'S' && !mine.some(st => st.some(i => permits(i, 'S')))) move = '*'; // e.g. the stem of a T: its vehicles must turn
  const on = mine.map(st => st.some(i => permits(i, move)));
  const segs: Array<[number, number, DirLight]> = [];
  let a = 0;
  for (let k = 0; k < n; k++) {
    const g = gyr[3 * k]!,
      y = gyr[3 * k + 1]!,
      r = gyr[3 * k + 2]!;
    if (!on[k]) {
      const fl = mine[k]!.filter(i => i[2] >= 2 && (move === '*' || i[1] === 0 || (i[1] & MASK[move as Exclude<Move, '*'>]) !== 0)).map(
        i => i[2],
      );
      segs.push([a, a + g + y + r, fl.includes(2) ? 'flashing-amber' : fl.includes(3) ? 'flashing-red' : 'red']);
    } else if (on[(k + 1) % n]) segs.push([a, a + g + y + r, 'green']);
    else {
      segs.push([a, a + g, 'green']);
      if (y) segs.push([a + g, a + g + y, 'amber']);
      if (r) segs.push([a + g + y, a + g + y + r, 'red']);
    }
    a += g + y + r;
  }
  const out: Array<[number, number, DirLight]> = [];
  for (const s of segs) {
    if (s[1] <= s[0]) continue;
    const l = out[out.length - 1];
    if (l && l[2] === s[2] && l[1] === s[0]) l[1] = s[1];
    else out.push([...s]);
  }
  return out;
}

export interface DirOptions {
  /** treat GPS-contradicted approaches as modelled anyway (research only) */ ignoreEvidence?: boolean;
}

export interface PlanContext {
  reason: DirState['reason'];
  pid?: string;
  plan?: [string, number, number, number[]];
  stages?: Ind[][];
  /** seconds into the cycle */ phase?: number;
}
/** Everything that does not depend on the approach: calendar, the plan in force, the transition guard, the diagram for its order, and the phase. reason 'model' = usable. */
export function planContext(b: DirBundle, c: DirController, tMs: number): PlanContext {
  const L = local(tMs);
  if (b.calendarThrough && L.date > b.calendarThrough) return { reason: 'beyond-calendar' };
  if (b.nonStandardDays?.includes(L.date)) return { reason: 'non-standard-day' };
  const minute = Math.floor(L.sod / 60),
    [pid, segStart] = planAt(c, L.iso, minute),
    plan = pid ? c.p[pid] : undefined;
  if (!pid || !plan) return { reason: 'no-plan' };
  const C = plan[1];
  const [prev] = segStart > 0 ? planAt(c, L.iso, segStart - 1) : planAt(c, mod(L.iso - 2, 7) + 1, 24 * 60 - 1);
  if (prev !== pid && L.sod - segStart * 60 < b.transitionCycles * C) return { reason: 'plan-transition', pid };
  const stages = c.o[plan[0]];
  if (!stages || stages.length * 3 !== plan[3].length) return { reason: 'no-diagram', pid };
  return { reason: 'model', pid, plan, stages, phase: mod(L.sod - plan[2] - b.eps, C) };
}

/** The light a vehicle travelling `heading` (compass deg) making `move` meets at controller `c` at instant `tMs`. */
export function directionState(
  b: DirBundle,
  c: DirController,
  tMs: number,
  heading: number,
  move: Move = 'S',
  opt: DirOptions = {},
): DirState {
  const x = planContext(b, c, tMs);
  if (x.reason !== 'model') return x.pid ? { state: 'unknown', reason: x.reason, plan: x.pid } : { state: 'unknown', reason: x.reason };
  const pid = x.pid!,
    plan = x.plan!,
    phase = x.phase!;
  const ap = matchApproach(c, heading);
  if (ap === null) return { state: 'unknown', reason: 'approach-not-in-diagram', plan: pid };
  const tier = c.a[String(ap)] ?? 'u';
  if (tier === 'x' && !opt.ignoreEvidence) return { state: 'unknown', reason: 'gps-contradicted', tier, plan: pid };
  const tl = movementTimeline(plan, x.stages!, ap, move);
  for (const [a0, a1, s] of tl)
    if (phase >= a0 && phase < a1) return { state: s, reason: 'model', tier, plan: pid, phase, untilMs: tMs + (a1 - phase) * 1000 };
  return { state: 'unknown', reason: 'no-plan', plan: pid };
}

/** Controllers within `radiusM` of a point, nearest first. */
export function controllersNear(b: DirBundle, lat: number, lon: number, radiusM = 60): DirController[] {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180),
    ky = 110574;
  return b.controllers
    .map(c => [Math.hypot((c.lo - lon) * kx, (c.la - lat) * ky), c] as const)
    .filter(([d]) => d <= radiusM)
    .sort((x, y) => x[0] - y[0])
    .map(([, c]) => c);
}

/** Structural check of a loaded bundle; malformed controllers are dropped rather than trusted. */
export function normalizeDirBundle(x: unknown): DirBundle | null {
  const o = x as DirBundle | null;
  if (!o || o.v !== 1 || !Array.isArray(o.controllers) || typeof o.eps !== 'number') return null;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const ok = (c: DirController) =>
    !!c &&
    typeof c.id === 'string' &&
    num(c.la) &&
    num(c.lo) &&
    Array.isArray(c.s) &&
    !!c.p &&
    !!c.o &&
    Object.values(c.p).every(
      p =>
        Array.isArray(p) &&
        num(p[1]) &&
        p[1] >= 20 &&
        p[1] <= 400 &&
        num(p[2]) &&
        Array.isArray(p[3]) &&
        p[3].length % 3 === 0 &&
        p[3].reduce((s, v) => s + v, 0) === p[1],
    );
  return { ...o, controllers: o.controllers.filter(ok) };
}

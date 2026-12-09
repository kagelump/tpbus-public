// A compiled view of direction.ts for one (controller, approach heading, movement): the light and the end of a red answered by array indexing.
//
// directionState() re-derives everything on each call: it scans the weekly schedule, re-matches the approach (sorting every diagram heading),
// rebuilds the movement timeline and scans it. A lane does that once per stable timing-plan window. Within a window (one plan in force, past
// its transition guard, on a standard calendar day) the light is a pure function of the whole second of the cycle, so it is tabulated:
//   state[k]  the light while floor(phase) = k            (plan boundaries are whole seconds, so floor(phase) decides it exactly)
//   red[k]    the "effective red" of TsdmProvider: red now AND red `guardS` s before and after, else unknown
//   rel[k]    seconds from k to the first non-red second (1..maxS), 0 when there is none (so: no release inside the search horizon)
// Anything the tables cannot answer exactly (outside a stable window, a window too close to the query, non-integer plan, an approach that
// is not modelled) falls back to directionState(), so a lane is always equal to the uncompiled model. direction-lane.test.ts pins that.
import {
  DAY,
  TAIPEI,
  directionState,
  local,
  matchApproach,
  mod,
  movementTimeline,
  planAt,
  type DirBundle,
  type DirController,
  type DirLight,
  type DirOptions,
  type Move,
} from './direction';

const LIGHTS: DirLight[] = ['green', 'amber', 'red', 'flashing-amber', 'flashing-red', 'unknown'];
const RED = LIGHTS.indexOf('red');
/** Shrink windows by this much (ms) so a query at the very edge takes the exact slow path, away from float rounding in `local`. */
const EDGE_MS = 2;

interface Tables {
  cycle: number;
  offset: number;
  state: Uint8Array;
  /** keyed `${guardS}|${maxS}` */ eff: Map<string, { red: Uint8Array; rel: Uint16Array }>;
}
interface Window {
  lo: number;
  hi: number;
  pid: string;
  tables: Tables | null;
}

export class DirLane {
  /** Matched diagram approach (computed once); null = not in the diagram. */
  readonly approach: number | null;
  private readonly tier: string;
  private readonly modelled: boolean;
  private win: Window | null = null;
  private byPlan = new Map<string, Tables | null>();
  constructor(
    private b: DirBundle,
    private c: DirController,
    private heading: number,
    private move: Move,
    private opt: DirOptions = {},
  ) {
    this.approach = matchApproach(c, heading);
    this.tier = this.approach === null ? 'u' : (c.a[String(this.approach)] ?? 'u');
    this.modelled = this.approach !== null && !(this.tier === 'x' && !opt.ignoreEvidence);
  }

  /** The uncompiled answer (reference semantics). */
  slow(tMs: number): DirLight {
    return directionState(this.b, this.c, tMs, this.heading, this.move, this.opt).state;
  }
  /** `slow` with the TsdmProvider clock guard: a red counts only if the model is red `guardS` s before and after too, else unknown. */
  slowEffective(tMs: number, guardS: number): DirLight {
    const st = this.slow(tMs);
    if (st !== 'red' || !guardS) return st;
    return this.slow(tMs - guardS * 1000) === 'red' && this.slow(tMs + guardS * 1000) === 'red' ? 'red' : 'unknown';
  }

  /** Stable-window lookup for `tMs`; null when the model is not usable there (the caller takes the slow path). */
  private window(tMs: number): Window | null {
    const w = this.win;
    if (w && tMs >= w.lo && tMs < w.hi) return w;
    const { b, c } = this;
    const L = local(tMs);
    if (b.calendarThrough && L.date > b.calendarThrough) return null;
    if (b.nonStandardDays?.includes(L.date)) return null;
    const minute = Math.floor(L.sod / 60),
      [pid, segStart] = planAt(c, L.iso, minute),
      plan = pid ? c.p[pid] : undefined;
    if (!pid || !plan) return null;
    const C = plan[1];
    const [prev] = segStart > 0 ? planAt(c, L.iso, segStart - 1) : planAt(c, mod(L.iso - 2, 7) + 1, 24 * 60 - 1);
    const guard = prev !== pid ? b.transitionCycles * C : 0;
    if (L.sod - segStart * 60 < guard) return null;
    // the plan in force ends at the next rule entry (or midnight, where the calendar checks run again)
    const rule = c.s.find(r => r[0].includes(L.iso));
    let next = 24 * 60;
    for (const [m] of rule?.[1] ?? []) if (m > segStart && m < next) next = m;
    const day0 = (L.dayN * DAY - TAIPEI) * 1000;
    const nw: Window = {
      lo: day0 + (segStart * 60 + guard) * 1000 + EDGE_MS,
      hi: day0 + next * 60 * 1000 - EDGE_MS,
      pid,
      tables: this.tables(pid),
    };
    if (!(tMs >= nw.lo && tMs < nw.hi)) return null; // within EDGE_MS of a boundary
    return (this.win = nw);
  }

  private tables(pid: string): Tables | null {
    if (this.byPlan.has(pid)) return this.byPlan.get(pid)!;
    const plan = this.c.p[pid]!,
      stages = this.c.o[plan[0]];
    let t: Tables | null = null;
    const C = plan[1];
    // the table is indexed by floor(phase): only exact when every boundary is a whole second and the cycle is
    if (
      this.modelled &&
      stages &&
      stages.length * 3 === plan[3].length &&
      Number.isInteger(C) &&
      plan[3].every(Number.isInteger) &&
      this.b.eps === Math.trunc(this.b.eps) &&
      Number.isInteger(plan[2])
    ) {
      const state = new Uint8Array(C).fill(LIGHTS.indexOf('unknown'));
      for (const [a0, a1, s] of movementTimeline(plan, stages, this.approach!, this.move)) state.fill(LIGHTS.indexOf(s), a0, a1);
      t = { cycle: C, offset: plan[2] + this.b.eps, state, eff: new Map() };
    }
    this.byPlan.set(pid, t);
    return t;
  }

  private effTables(t: Tables, guardS: number, maxS: number) {
    const key = `${guardS}|${maxS}`;
    let e = t.eff.get(key);
    if (e) return e;
    const C = t.cycle,
      s = t.state,
      red = new Uint8Array(C),
      rel = new Uint16Array(C);
    for (let k = 0; k < C; k++)
      red[k] = s[k] === RED && (!guardS || (s[mod(k - guardS, C)] === RED && s[mod(k + guardS, C)] === RED)) ? 1 : 0;
    // consecutive effective-red seconds from k, going round the cycle (all-red cycle: never ends)
    let anyOpen = -1;
    for (let k = 0; k < C; k++) if (!red[k]) anyOpen = k;
    if (anyOpen >= 0) {
      let run = 0;
      for (let i = 2 * C - 1; i >= 0; i--) {
        const k = i % C;
        run = red[k] ? run + 1 : 0;
        if (i < C) rel[k] = red[k] && run <= maxS ? run : 0; // first non-red is `run` s ahead
      }
    }
    e = { red, rel };
    t.eff.set(key, e);
    return e;
  }

  private phase(t: Tables, tMs: number): number {
    return Math.floor(mod(local(tMs).sod - t.offset, t.cycle));
  }

  /** Equal to directionState(...).state. */
  state(tMs: number): DirLight {
    if (!this.modelled) return 'unknown'; // whatever the calendar or plan says, an unmodelled approach is never coloured
    const t = this.window(tMs)?.tables;
    return t ? LIGHTS[t.state[this.phase(t, tMs)]!]! : this.slow(tMs);
  }

  /** Equal to slowEffective(tMs, guardS); `guardS` is whole seconds. */
  light(tMs: number, guardS: number): DirLight {
    if (!this.modelled) return 'unknown';
    const w = guardS === Math.trunc(guardS) ? this.window(tMs) : null;
    const t = w?.tables;
    if (!w || !t) return this.slowEffective(tMs, guardS);
    const k = this.phase(t, tMs),
      st = t.state[k]!;
    if (st !== RED || !guardS) return LIGHTS[st]!;
    if (tMs - guardS * 1000 < w.lo || tMs + guardS * 1000 >= w.hi) return this.slowEffective(tMs, guardS);
    return this.effTables(t, guardS, 0).red[k] ? 'red' : 'unknown';
  }

  /**
   * Seconds from `tMs` to the first second (1..maxS) at which `light(…, guardS)` is not red, when it is red at `tMs`; 0 when it is not red
   * at `tMs`; null when it stays red through the horizon. The reference is the per-second scan of slowEffective.
   */
  release(tMs: number, guardS: number, maxS: number): number | null {
    if (!this.modelled) return 0;
    const w = guardS === Math.trunc(guardS) && maxS === Math.trunc(maxS) ? this.window(tMs) : null;
    const t = w?.tables;
    if (!w || !t || tMs - guardS * 1000 < w.lo || tMs + (maxS + guardS) * 1000 >= w.hi) return this.slowRelease(tMs, guardS, maxS);
    const e = this.effTables(t, guardS, maxS),
      k = this.phase(t, tMs);
    if (!e.red[k]) return 0;
    return e.rel[k] || null;
  }
  slowRelease(tMs: number, guardS: number, maxS: number): number | null {
    if (this.slowEffective(tMs, guardS) !== 'red') return 0;
    for (let k = 1; k <= maxS; k++) if (this.slowEffective(tMs + k * 1000, guardS) !== 'red') return k;
    return null;
  }
}

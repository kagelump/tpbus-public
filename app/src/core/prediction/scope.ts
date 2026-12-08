// "Which buses belong to this view": enter/exit thresholds apart (hysteresis), judged on predicted route state, never on a raw row.
import type { Id } from '../types';
import type { ViewHost } from './view-host';
import type { Approach, Prediction, VehicleKey } from './types';

export type { BBox, ScopeSpec } from './contract';
import type { ScopeSpec } from './contract';
export interface ScopeMember {
  vehicle: VehicleKey;
  /** The boarding side this bus is heading for ('' for a pattern scope). */ locationId: Id | '';
  approach: Approach | null;
}
export const SCOPE = { enterStops: 6, enterMetres: 2000, exitStops: 8, exitMetres: 2600, passedExitM: 150, strikes: 2 };

/**
 * A silent bus's hide limit (product north star, "Single silent bus"; renderer contract §7): 1.5 × the longest of its last 3 report gaps,
 * kept between 90 s and 150 s, so a bus that reports every 90 s is not hidden between two reports; 90 s with no gap yet.
 */
export const HIDE = { minS: 90, maxS: 150, factor: 1.5, gaps: 3 };

/** The hide limit, seconds, of a bus with these reports (oldest first, source-clock `t` in ms). The silence since the newest is not a gap. */
export function hideLimitS(fixes: readonly { t: number }[]): number {
  let longest = 0;
  for (let i = fixes.length - 1, n = 0; i > 0 && n < HIDE.gaps; i--, n++) longest = Math.max(longest, fixes[i]!.t - fixes[i - 1]!.t);
  return Math.min(HIDE.maxS, Math.max(HIDE.minS, (HIDE.factor * longest) / 1000));
}

/** Whether a bus whose newest report is at `newestFixT` is silent past its hide limit at source time `now`. */
export function silentPastLimit(fixes: readonly { t: number }[], newestFixT: number, now: number): boolean {
  return now - newestFixT > hideLimitS(fixes) * 1000;
}

export class Scope {
  private members = new Map<VehicleKey, { loc: Id | ''; strikes: number }>();
  /** The bus never hidden for silence (the ridden one), or null. */
  pinned: VehicleKey | null = null;
  constructor(
    private p: ViewHost,
    readonly spec: ScopeSpec,
  ) {}
  /** Whether `pr`'s bus is silent past its hide limit at source time `now` (the prediction's own time when omitted); the pinned bus never is. */
  private silent(pr: Prediction, now: number | undefined): boolean {
    return pr.vehicle !== this.pinned && silentPastLimit(this.p.rawFixes(pr.vehicle), pr.newestFixT, now ?? pr.t);
  }
  /**
   * Current members at source time `t`, with a bus silent past its hide limit at source time `liveNow` (now, where `t` may lag it) left
   * out. Entering needs a closer bus than staying does, so a bus on the boundary does not flicker.
   */
  evaluate(t?: number, liveNow: number | undefined = t): ScopeMember[] {
    const out = this.collect(t, liveNow);
    // The pinned bus stays even when the predictor's own query left it out for its silence.
    const pin = this.pinned;
    if (pin && (this.spec.kind === 'route' || this.spec.kind === 'pattern') && !out.some(m => m.vehicle === pin)) {
      const pr = this.p.predict(pin, t, { clampPast: true }),
        spec = this.spec;
      if (pr?.pattern && (spec.kind === 'route' ? pr.pattern.startsWith(`${spec.routeId}:`) : pr.pattern === spec.pattern))
        out.push({ vehicle: pin, locationId: '', approach: null });
    }
    return out;
  }
  private collect(t: number | undefined, liveNow: number | undefined): ScopeMember[] {
    if (this.spec.kind === 'route') {
      const { routeId } = this.spec;
      return [...this.p.routeBuses(`${routeId}:0`, t), ...this.p.routeBuses(`${routeId}:1`, t)]
        .filter(pr => !this.silent(pr, liveNow))
        .map(({ vehicle }) => ({ vehicle, locationId: '', approach: null }));
    }
    if (this.spec.kind === 'bbox') {
      // every route-matched bus inside the box (the caller pads it, so a bus fades out beyond the screen edge rather than at it)
      const out = this.p
        .busesInBBox(this.spec.bounds(), t, { limit: this.spec.limit?.() })
        .filter(pr => !this.silent(pr, liveNow))
        .map(pr => ({ vehicle: pr.vehicle, locationId: '' as const, approach: null }));
      return out;
    }
    if (this.spec.kind === 'pattern') {
      const out = this.p
        .busesOnPattern(this.spec.pattern, t)
        .filter(pr => !this.silent(pr, liveNow))
        .map(pr => ({ vehicle: pr.vehicle, locationId: '' as const, approach: null }));
      this.members = new Map(out.map(m => [m.vehicle, { loc: '' as const, strikes: 0 }]));
      return out;
    }
    // Side assignment: the boarding side this bus reaches NEXT along its route (not the nearest by straight line, which flips on a turn at the intersection).
    const best = new Map<VehicleKey, { loc: Id; a: Approach }>();
    for (const loc of this.spec.locationIds)
      for (const a of this.p.busesApproaching(loc, t, {
        maxStops: SCOPE.exitStops + 1,
        maxMetres: SCOPE.exitMetres + 200,
        includePassedM: SCOPE.passedExitM + 100,
      })) {
        const cur = best.get(a.prediction.vehicle),
          rank = (x: Approach) => (x.metresAway >= 0 ? x.metresAway : 1e6 - x.metresAway);
        if (!cur || rank(a) < rank(cur.a)) best.set(a.prediction.vehicle, { loc, a });
      }
    const next = new Map<VehicleKey, { loc: Id | ''; strikes: number }>(),
      out: ScopeMember[] = [];
    for (const [vehicle, { loc, a }] of best) {
      const was = this.members.get(vehicle),
        pr = a.prediction;
      const staleDead = this.silent(pr, liveNow),
        passed = a.metresAway < -SCOPE.passedExitM;
      const inEnter = a.stopsAway <= SCOPE.enterStops && a.metresAway <= SCOPE.enterMetres && a.metresAway >= -SCOPE.passedExitM;
      const outExit = a.stopsAway > SCOPE.exitStops || a.metresAway > SCOPE.exitMetres;
      let keep: boolean,
        strikes = 0;
      if (was) {
        strikes = outExit ? was.strikes + 1 : 0;
        keep = !staleDead && !passed && strikes < SCOPE.strikes;
      } else keep = inEnter && !staleDead;
      if (keep) {
        next.set(vehicle, { loc, strikes });
        out.push({ vehicle, locationId: loc, approach: a });
      }
    }
    this.members = next;
    return out;
  }
}

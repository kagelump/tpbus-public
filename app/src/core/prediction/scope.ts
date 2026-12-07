// "Which buses belong to this view": enter/exit thresholds apart (hysteresis), judged on predicted route state, never on a raw row.
import type { Id } from '../types';
import type { ViewHost } from './view-host';
import type { Approach, VehicleKey } from './types';

export type { BBox, ScopeSpec } from './contract';
import type { ScopeSpec } from './contract';
export interface ScopeMember {
  vehicle: VehicleKey;
  /** The boarding side this bus is heading for ('' for a pattern scope). */ locationId: Id | '';
  approach: Approach | null;
}
export const SCOPE = { enterStops: 6, enterMetres: 2000, exitStops: 8, exitMetres: 2600, passedExitM: 150, staleExitS: 120, strikes: 2 };

export class Scope {
  private members = new Map<VehicleKey, { loc: Id | ''; strikes: number }>();
  constructor(
    private p: ViewHost,
    readonly spec: ScopeSpec,
  ) {}
  /** Current members at source time `t`. Entering needs a closer bus than staying does, so a bus on the boundary does not flicker. */
  evaluate(t?: number): ScopeMember[] {
    if (this.spec.kind === 'route') {
      const { routeId } = this.spec;
      return [...this.p.routeBuses(`${routeId}:0`, t), ...this.p.routeBuses(`${routeId}:1`, t)].map(({ vehicle }) => ({
        vehicle,
        locationId: '',
        approach: null,
      }));
    }
    if (this.spec.kind === 'bbox') {
      // every route-matched bus inside the box (the caller pads it, so a bus fades out beyond the screen edge rather than at it)
      const out = this.p
        .busesInBBox(this.spec.bounds(), t, { limit: this.spec.limit?.() })
        .filter(pr => !(pr.quality === 'stale' && pr.ageS > SCOPE.staleExitS))
        .map(pr => ({ vehicle: pr.vehicle, locationId: '' as const, approach: null }));
      return out;
    }
    if (this.spec.kind === 'pattern') {
      const out = this.p.busesOnPattern(this.spec.pattern, t).map(pr => ({ vehicle: pr.vehicle, locationId: '' as const, approach: null }));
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
      const staleDead = pr.quality === 'stale' && pr.ageS > SCOPE.staleExitS,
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

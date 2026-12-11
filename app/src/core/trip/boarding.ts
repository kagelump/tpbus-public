// Which bus the rider got on (the active trip, Ryan 2026-12-11: "figure that out ourselves based off bus info and phone gps info").
// One core/journey-vehicle matcher per candidate route direction: a bus of that route whose live reports keep landing where the rider
// was at the same moment, while the rider moves. The first candidate whose matcher names a bus is the route the rider is on. Bunched
// buses, a rider standing still, or contradicting reports name nothing (the matcher's rules), and the trip stays as it is. Pure.
import { JourneyVehicleMatcher } from '../journey-vehicle';
import type { Batch, SourceId, VehicleKey } from '../prediction/types';
import type { TripCandidate } from './buses';
import type { TripFix } from './trip';

export interface BoardingMatch {
  candidate: TripCandidate;
  vehicle: VehicleKey;
}

export class BoardingDetector {
  private readonly matchers: { candidate: TripCandidate; m: JourneyVehicleMatcher }[];
  private found: BoardingMatch | null = null;

  constructor(readonly candidates: readonly TripCandidate[]) {
    this.matchers = candidates.map(candidate => ({ candidate, m: new JourneyVehicleMatcher(candidate.routeId, candidate.direction) }));
  }

  get match(): BoardingMatch | null {
    return this.found;
  }

  rider(fix: TripFix): void {
    for (const x of this.matchers) x.m.rider(fix);
  }

  /** The cities whose GPS feed is worth polling now (the rider is moving and no bus is named yet). */
  wantsFeeds(now: number): SourceId[] {
    if (this.found) return [];
    const cities = new Set<SourceId>();
    for (const x of this.matchers) {
      const source = x.candidate.routeId.split(':', 1)[0];
      if (x.m.wantsReports(now) && (source === 'tpe' || source === 'ntpc')) cities.add(source);
    }
    return [...cities];
  }

  /** One poll of a city's bus positions. Returns the match when this poll made it. */
  batch(b: Batch): BoardingMatch | null {
    if (this.found) return null;
    for (const x of this.matchers) {
      x.m.batch(b);
      const v = x.m.vehicle;
      if (v) {
        this.found = { candidate: x.candidate, vehicle: v };
        return this.found;
      }
    }
    return null;
  }
}

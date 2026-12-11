// Section fares (分段收費), as the Taipei and New Taipei fare feeds publish them (PTX/TDX BusRouteFare, FarePricingType SectionFare).
//
// A route is cut into sections at fare boundaries. Each boundary is a *buffer zone* (緩衝區): a run of stops, per direction, from an
// origin stop to a destination stop. A stop inside the zone belongs to both sections, so a ride is charged one more section only when
// it boards before the zone and gets off after it (臺北市公共運輸處 / 公車聯營 fare rules: "若跨越分段點(或分段緩衝區)，應加收1段票").
// Boarding or getting off inside the zone never adds the section. The price per section depends on ticket class and payment.
//
// The feed is per branch (SubRouteID = GetRoute pathAttributeId); the app's stop sequence is per route direction. A ride that does not
// say which branch it is on is priced on every branch, and a disagreement becomes a range. Pure.
import type { Direction, Id } from '../types';
import type { FareClass, FareSource, Payment, Range } from './types';

export interface BufferZone {
  direction: Direction;
  /** The feed's SectionSequence: the boundary's order along the direction. */
  seq: number;
  /** Source stop ids (the app's `RouteVisit.stopId`) of the first and last stop of the zone. */
  from: Id;
  to: Id;
}
export type SectionPrices = Partial<Record<FareClass, Partial<Record<Payment, number>>>>;
export interface BranchFare {
  /** The branch id, namespaced like the app's `routeIdByPath` keys (`tpe:P155928`). */
  branchId: Id;
  free: boolean;
  /** The feed's FarePricingType. Only 'SectionFare' is priced; absent means section fares. */
  pricing?: string;
  /** NT$ per section. */
  prices: SectionPrices;
  zones: BufferZone[];
  /** Buffer zones at a turnaround (feed Direction 2): from the outbound side to the return side, so no one-direction ride crosses one.
   *  They only count toward the route's declared number of sections. */
  loopZones?: number;
}
export interface RouteFareTable {
  routeId: Id;
  branches: BranchFare[];
}
/** One authority's section-fare feed, parsed (data/fare-feed.ts). */
export interface SectionFareData {
  authority: string;
  routes: Record<Id, RouteFareTable>;
  source: FareSource;
}

/** Position of `id` in `stopIds` at or after `from`; -1 if absent. */
const posOf = (stopIds: readonly Id[], id: Id, from = 0): number => {
  for (let i = from; i < stopIds.length; i++) if (stopIds[i] === id) return i;
  return -1;
};

export interface SectionCount {
  /** Sections charged. A range when a zone could not be placed on the stop sequence. */
  sections: Range;
  /** Zones whose stops are not on this stop sequence (so whether the ride crosses them is unknown). */
  unplaced: number;
}

/** Sections charged for a ride from position `boarding` to `alighting` of a direction's stop sequence, on one branch. */
export function sectionsCrossed(
  zones: readonly BufferZone[],
  direction: Direction,
  stopIds: readonly Id[],
  boarding: number,
  alighting: number,
): SectionCount {
  let crossed = 0,
    unplaced = 0;
  for (const z of zones) {
    if (z.direction !== direction) continue;
    const o = posOf(stopIds, z.from);
    const d = o < 0 ? -1 : posOf(stopIds, z.to, o);
    if (o < 0 || d < 0) {
      unplaced++;
      continue;
    }
    if (boarding < o && alighting > d) crossed++;
  }
  return { sections: { min: 1 + crossed, max: 1 + crossed + unplaced }, unplaced };
}

/** The most sections any ride in a direction can be charged on a branch: its boundaries + 1. */
export const maxSections = (b: BranchFare, direction: Direction): number => 1 + b.zones.filter(z => z.direction === direction).length;

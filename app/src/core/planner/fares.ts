// A planned trip's fare: the router's itinerary turned into the fare engine's rides (core/fares). The router never reads fares;
// this only prices what it found, for the plan sheet to show. Pure.
import { tripFare, type FareRegistry } from '../fares/engine';
import { METRO_AUTHORITY } from '../fares/metro';
import type { FareLegInput, RiderProfile, TripFare } from '../fares/types';
import type { Id } from '../types';
import type { TransitNetwork } from './network';
import type { BusLeg, Itinerary, RideLeg } from './router';

const authorityOf = (routeId: Id): string => routeId.slice(0, Math.max(0, routeId.indexOf(':')));

/** Pattern index by `routeId:direction`, built once per network. */
const patternIndex = new WeakMap<TransitNetwork, Map<string, number>>();
function patternOf(net: TransitNetwork, leg: RideLeg) {
  let idx = patternIndex.get(net);
  if (!idx) {
    idx = new Map(net.patterns.map((p, i) => [`${p.routeId}:${p.direction}`, i] as const));
    patternIndex.set(net, idx);
  }
  const i = idx.get(`${leg.routeId}:${leg.direction}`);
  return i === undefined ? undefined : net.patterns[i];
}

/** The leg's other routes (`alsoRoutes`, 也可搭) as rides between the same two stops, so the fare covers whichever bus comes. */
function alternatives(net: TransitNetwork, leg: BusLeg): Pick<FareLegInput, 'alternatives'> {
  if (!leg.alsoRoutes?.length) return {};
  const board = net.indexOf.get(leg.from.locationId),
    alight = net.indexOf.get(leg.to.locationId);
  if (board === undefined || alight === undefined) return {};
  const out: NonNullable<FareLegInput['alternatives']> = [];
  for (const routeId of leg.alsoRoutes)
    for (const p of net.patterns) {
      if (p.routeId !== routeId) continue;
      const b = p.stops.indexOf(board);
      const a = b < 0 ? -1 : p.stops.indexOf(alight, b + 1);
      if (a < 0) continue;
      out.push({ authority: authorityOf(routeId), routeId, direction: p.direction, stopIds: p.stopIds, boarding: b, alighting: a });
      break;
    }
  return out.length ? { alternatives: out } : {};
}

/**
 * The fare engine's rides for an itinerary's rides, in order (walks cost nothing and are left out). A train is a `metro` ride, priced by
 * the MRT fare tables (core/fares/metro.ts) where they are loaded; the bus–MRT transfer rules see it either way. A train ride joined across
 * a change of line inside the paid area keeps its first line's `routeId` and `direction`, and its `stopIds` become the stations it rode
 * through, line after line (boarding 0, alighting the last): the fare is by where the rider entered and left the gates, and which
 * operators' lines they rode between.
 */
export function fareLegs(net: TransitNetwork, it: Itinerary): FareLegInput[] {
  const out: FareLegInput[] = [];
  // A change of line inside the paid area (no fare gates) is one MRT journey, one fare: the next train extends the last metro ride.
  let paidChange = false;
  for (const l of it.legs) {
    if (l.kind === 'walk') {
      paidChange = !!l.change && !l.change.throughGates;
      continue;
    }
    const prev = out[out.length - 1];
    if (l.kind === 'rail' && paidChange && prev?.mode === 'metro') {
      const next = patternOf(net, l)?.stopIds;
      // A line whose stations are not known leaves no stations at all, so the fare is unknown rather than the first line's alone.
      prev.stopIds =
        next?.length && prev.stopIds.length
          ? [...prev.stopIds.slice(prev.boarding, prev.alighting + 1), ...next.slice(l.boarding, l.alighting + 1)]
          : [];
      prev.lines = [...(prev.lines ?? []), l.line];
      prev.boarding = 0;
      prev.alighting = prev.stopIds.length - 1;
      prev.alightAt = l.arriveAt;
      paidChange = false;
      continue;
    }
    paidChange = false;
    if (l.kind === 'rail') {
      out.push({
        mode: 'metro',
        authority: METRO_AUTHORITY,
        routeId: l.routeId,
        direction: l.direction,
        stopIds: patternOf(net, l)?.stopIds ?? [],
        boarding: l.boarding,
        alighting: l.alighting,
        lines: [l.line],
        boardAt: l.departAt,
        alightAt: l.arriveAt,
      });
      continue;
    }
    out.push({
      mode: 'bus',
      authority: authorityOf(l.routeId),
      routeId: l.routeId,
      direction: l.direction,
      stopIds: patternOf(net, l)?.stopIds ?? [],
      boarding: l.boarding,
      alighting: l.alighting,
      boardAt: l.departAt,
      alightAt: l.arriveAt,
      ...alternatives(net, l),
    });
  }
  return out;
}

/** The itinerary's fare for a rider. Fare legs line up with the itinerary's rides in order. */
export const itineraryFare = (reg: FareRegistry, net: TransitNetwork, it: Itinerary, rider: RiderProfile): TripFare =>
  tripFare(reg, fareLegs(net, it), rider);

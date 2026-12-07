import { distM } from './geo';
import type { Direction, Id, Place, StaticIndex, StopLocation } from './types';
import type { RouteDetail, RouteStopVisit } from './route-detail';

const MAX_NEARBY_M = 300;

export type RouteContextMatch =
  { occurrence: number; kind: 'same' | 'samePlace' | 'nearby'; distanceM: number } | { occurrence: null; kind: 'none'; distanceM: null };

const noContext: RouteContextMatch = { occurrence: null, kind: 'none', distanceM: null };

function located(index: StaticIndex, id: Id | null): StopLocation | null {
  const stop = id ? index.locations[id] : null;
  return stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon) ? stop : null;
}

/** Accepts the raw sequence or the displayed sequence with explicit occurrence indices. */
export function matchContextAcrossDirections(
  index: StaticIndex,
  places: readonly Place[],
  fromLoc: Id | null,
  toSeq: readonly { locationId: Id | null; occurrence?: number }[],
): RouteContextMatch {
  const origin = located(index, fromLoc);
  if (!origin) return noContext;
  const place = places.find(p => p.locations.some(l => l.id === fromLoc));
  const members = new Set(place?.locations.map(l => l.id));
  let samePlace: RouteContextMatch = noContext;
  let nearby: RouteContextMatch = noContext;
  for (const [i, stop] of toSeq.entries()) {
    if (!stop) continue;
    const occurrence = stop.occurrence ?? i;
    if (stop.locationId === fromLoc) return { occurrence, kind: 'same', distanceM: 0 };
    const target = located(index, stop.locationId);
    if (!target || !stop.locationId) continue;
    const distanceM = distM(origin.lat, origin.lon, target.lat, target.lon);
    // Each fallback picks the closest qualifying stop. Ties retain sequence order, including repeated visits.
    if (members.has(stop.locationId)) {
      if (samePlace.distanceM === null || distanceM < samePlace.distanceM) samePlace = { occurrence, kind: 'samePlace', distanceM };
    } else if (distanceM <= MAX_NEARBY_M && (nearby.distanceM === null || distanceM < nearby.distanceM)) {
      nearby = { occurrence, kind: 'nearby', distanceM };
    }
  }
  return samePlace.kind === 'samePlace' ? samePlace : nearby;
}

/** If a source occurrence was supplied, both ids must agree. Do not turn a stale stop id into a location-only match. */
export function exactRouteContext(
  index: StaticIndex,
  stops: readonly RouteStopVisit[],
  locationId: Id | null,
  stopId?: Id | null,
): number | null {
  if (!located(index, locationId)) return null;
  return stops.find(s => s.locationId === locationId && (stopId === undefined || (!!stopId && s.stopId === stopId)))?.occurrence ?? null;
}

/** Always match from the entry stop, so a round trip restores the original occurrence even on a loop. */
export function routeDirectionContext(
  index: StaticIndex,
  places: readonly Place[],
  detail: RouteDetail,
  direction: Direction,
  entry: { locationId: Id | null; stopId?: Id | null; direction: Direction },
): RouteContextMatch {
  const source = detail.directions[entry.direction];
  const occurrence = exactRouteContext(index, source.stops, entry.locationId, entry.stopId);
  if (entry.direction === direction) return occurrence === null ? noContext : { occurrence, kind: 'same', distanceM: 0 };
  // A one-direction-only route can be opened from an arrival at a known physical stop even without a sequence
  // for that direction. Its explicit alternative action can still match from that physical boarding location.
  if (source.available && occurrence === null) return noContext;
  return matchContextAcrossDirections(index, places, entry.locationId, detail.directions[direction].stops);
}

/**
 * The stop to keep selected after reversing: the counterpart of the selected one. Your own stop (or no selection) is matched from the
 * entry stop, so reversing twice returns to it; any other selected stop is matched from where it is. Null when nothing is close enough.
 */
export function selectionAcrossDirections(
  index: StaticIndex,
  places: readonly Place[],
  detail: RouteDetail,
  from: { direction: Direction; occurrence: number | null },
  to: Direction,
  entry: { locationId: Id | null; stopId?: Id | null; direction: Direction },
): number | null {
  if (from.occurrence === null || from.occurrence === routeDirectionContext(index, places, detail, from.direction, entry).occurrence) {
    return routeDirectionContext(index, places, detail, to, entry).occurrence;
  }
  const selected = detail.directions[from.direction].stops.find(s => s.occurrence === from.occurrence)?.locationId ?? null;
  return matchContextAcrossDirections(index, places, selected, detail.directions[to].stops).occurrence;
}

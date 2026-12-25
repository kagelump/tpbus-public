import type { RouteDetail, RouteStopVisit } from './route-detail';
import type { Arrival, ArrivalsResult, ArrivalScope, Direction, Id } from './types';
import type { TimedArrivalEvidence } from './prediction/types';

export interface RouteArrivalRequest {
  scope: ArrivalScope;
  locationIds: Id[];
  stopById: ReadonlyMap<Id, RouteStopVisit>;
}

export type RouteArrival = Pick<
  Arrival,
  | 'status'
  | 'etaSeconds'
  | 'sourceUpdatedAt'
  | 'predictionExpiresAt'
  | 'tier'
  | 'scheduledAt'
  | 'headway'
  | 'fallback'
  | 'routeServedToday'
  | 'last'
  | 'inferred'
>;
export interface RouteArrivals {
  sourceUpdatedAt: number | null;
  simulated: boolean;
  byOccurrence: Readonly<Record<number, RouteArrival>>;
  /** The direction has neither a live feed nor a timetable: no stop of it ever has a time. */
  noTimes?: boolean;
  /** The timetable rows are still to come (their code is loading): a stop without a time may have one. */
  pending?: boolean;
  /** When these rows were downloaded (ms epoch; ArrivalsResult.fetchedAt), for the failure note's fetch age. Not a source clock. */
  fetchedAt?: number;
  /**
   * Arrivals at the loop after the last stop, keyed by the loop direction's occurrences (RouteDirectionDetail.loop). Each row carries
   * its own source clock, because after a loop-only failure (loopFailed) they come from an earlier poll than byOccurrence.
   */
  loopByOccurrence?: Readonly<Record<number, RouteArrival>>;
  /** When loopByOccurrence was downloaded; older than fetchedAt after a loop-only failure. */
  loopFetchedAt?: number;
  /** The loop request failed on the latest poll: loopByOccurrence, if any, is kept from an earlier poll (with its own clocks). */
  loopFailed?: boolean;
}

export function timedArrivalEvidence(arrival: RouteArrival | undefined, fallbackTime: number | null): TimedArrivalEvidence | null {
  const sourceUpdatedAt = arrival?.sourceUpdatedAt === undefined ? fallbackTime : arrival.sourceUpdatedAt;
  if (arrival?.status !== 'eta' || arrival.etaSeconds === null || sourceUpdatedAt === null) return null;
  return { etaSeconds: arrival.etaSeconds, sourceUpdatedAt, predictionExpiresAt: arrival.predictionExpiresAt };
}

export function stopArrivalEvidence(result: ArrivalsResult | null, scope: ArrivalScope, locationId: Id, stopId: Id) {
  const matches = result?.arrivals.filter(
    row => row.routeId === scope.routeId && row.direction === scope.direction && row.locationId === locationId && row.stopId === stopId,
  );
  return matches?.length === 1 ? timedArrivalEvidence(matches[0], result!.sourceUpdatedAt) : null;
}

export function routeArrivalRequest(detail: RouteDetail, direction: Direction): RouteArrivalRequest {
  // The raw ETA key is routeId + stopId, with no reliable sequence or direction field.
  // A repeated boarding location is fine when its visits have distinct stop ids. If a stop
  // id occurs twice anywhere on this route, the same source estimate could have joined both.
  const counts = new Map<Id, number>();
  for (const dir of detail.directions) for (const s of dir.stops) counts.set(s.stopId, (counts.get(s.stopId) ?? 0) + 1);
  const locations = new Set<Id>(),
    stopById = new Map<Id, RouteStopVisit>();
  for (const s of detail.directions[direction].stops) {
    if (!s.locationId) continue;
    locations.add(s.locationId);
    if (s.stopId && !s.duplicateSequence && counts.get(s.stopId) === 1) stopById.set(s.stopId, s);
  }
  return { scope: { routeId: detail.routeId, direction }, locationIds: [...locations], stopById };
}

/** The other direction's request, narrowed to the loop after this direction's last stop; null when there is no loop. */
export function routeLoopArrivalRequest(detail: RouteDetail, direction: Direction): RouteArrivalRequest | null {
  const loop = detail.directions[direction].loop;
  if (!loop) return null;
  const full = routeArrivalRequest(detail, loop.direction);
  const keep = new Set(loop.stops.map(s => s.stopId));
  const stopById = new Map([...full.stopById].filter(([id]) => keep.has(id)));
  if (!stopById.size) return null;
  return { scope: full.scope, locationIds: [...new Set([...stopById.values()].map(s => s.locationId!))], stopById };
}

/** Preserve the worker/static join, including the exact boarding side, at the sheet boundary. */
export function matchRouteArrivals(request: RouteArrivalRequest, result: ArrivalsResult): RouteArrivals {
  const byOccurrence: Record<number, RouteArrival> = {};
  let noTimes = false;
  for (const a of result.arrivals) {
    if (a.routeId !== request.scope.routeId || a.direction !== request.scope.direction) continue;
    if (a.status === 'no_data') {
      noTimes ||= a.fallback === 'nothing';
      continue;
    }
    const stop = request.stopById.get(a.stopId);
    if (!stop || stop.locationId !== a.locationId) continue;
    byOccurrence[stop.occurrence] = {
      status: a.status,
      etaSeconds: a.etaSeconds,
      sourceUpdatedAt: a.sourceUpdatedAt,
      ...(a.predictionExpiresAt !== undefined ? { predictionExpiresAt: a.predictionExpiresAt } : {}),
      ...(a.tier !== undefined ? { tier: a.tier } : {}),
      ...(a.scheduledAt !== undefined ? { scheduledAt: a.scheduledAt } : {}),
      ...(a.headway !== undefined ? { headway: a.headway } : {}),
      ...(a.fallback !== undefined ? { fallback: a.fallback } : {}),
      ...(a.routeServedToday ? { routeServedToday: true as const } : {}),
      ...(a.last ? { last: true as const } : {}),
      ...(a.inferred ? { inferred: true as const } : {}),
    };
  }
  return {
    sourceUpdatedAt: result.sourceUpdatedAt,
    simulated: result.simulated,
    fetchedAt: result.fetchedAt,
    byOccurrence,
    ...(noTimes && { noTimes }),
    ...(result.intercityPending && !Object.keys(byOccurrence).length && { pending: true }),
  };
}

/**
 * Attach the loop rows of one route poll. A successful loop reply gives each row its own clock (the loop reply's feed clock when
 * a row has none), so it can never borrow the main reply's newer clock. A failed loop request keeps the previous poll's loop rows with
 * their own clocks and fetch time, so they age into stale honestly, and flags `loopFailed` for the sheet to say so.
 */
export function withRouteLoopArrivals(
  main: RouteArrivals,
  request: RouteArrivalRequest | null,
  loop: ArrivalsResult | 'failed' | null,
  previous: RouteArrivals | null,
): RouteArrivals {
  if (!request || loop === null) return main;
  if (loop === 'failed') {
    const kept = previous?.loopByOccurrence;
    return {
      ...main,
      ...(kept ? { loopByOccurrence: kept } : {}),
      ...(kept && previous?.loopFetchedAt !== undefined ? { loopFetchedAt: previous.loopFetchedAt } : {}),
      loopFailed: true,
    };
  }
  const matched = matchRouteArrivals(request, loop);
  const loopByOccurrence: Record<number, RouteArrival> = {};
  for (const [occ, a] of Object.entries(matched.byOccurrence))
    loopByOccurrence[Number(occ)] = {
      ...a,
      sourceUpdatedAt: a.sourceUpdatedAt !== undefined ? a.sourceUpdatedAt : matched.sourceUpdatedAt,
    };
  return { ...main, loopByOccurrence, loopFetchedAt: loop.fetchedAt };
}

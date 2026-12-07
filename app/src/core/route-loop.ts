// Loops the source splits between directions. Some routes turn back by looping around a block after their last stop, and the
// source lists that loop as the first stops of the other direction (R29: the trip toward 捷運民權西路站 ends at the westbound
// platform; the other direction starts 成淵高中, 大同分局, then the eastbound 捷運民權西路站). The bus carries on through the
// loop, so the route view shows those stops after the last stop. Pure.
import { distM } from './geo';
import { MAX_DIAMETER_M } from './group';
import type { Direction, Id, StaticIndex, StopLocation } from './types';

/** At most this many loop stops (the longest real loops seen are 6 stops). */
export const LOOP_MAX_STOPS = 6;
/** The first loop stop must be this close to the last stop: a farther one is a different path, not a loop around the block. */
export const LOOP_MAX_START_M = 600;

const located = (index: StaticIndex, id: Id | null | undefined): StopLocation | null => {
  const l = id ? index.locations[id] : undefined;
  return l && Number.isFinite(l.lat) && Number.isFinite(l.lon) ? l : null;
};
/** The other platform of the same intersection: the same source name within one Place's diameter (core/group). */
const samePlace = (a: StopLocation, b: StopLocation) => a.name === b.name && distM(a.lat, a.lon, b.lat, b.lon) <= MAX_DIAMETER_M;

/**
 * How many stops at the start of the other direction are a loop after this direction's last stop: the stops before the other
 * direction reaches a platform of that last stop. 0 when there is no such loop (a plain turnaround, a route without one, or a
 * match that is too long or starts too far away).
 */
export function loopAfterLastStop(index: StaticIndex, routeId: Id, direction: Direction): number {
  const own = index.sequences[`${routeId}:${direction}`] ?? [];
  const other = index.sequences[`${routeId}:${direction === 0 ? 1 : 0}`] ?? [];
  const last = located(index, own.at(-1)?.locationId);
  const start = located(index, other[0]?.locationId);
  if (!last || !start || samePlace(last, start)) return 0;
  if (distM(last.lat, last.lon, start.lat, start.lon) > LOOP_MAX_START_M) return 0;
  const ownIds = new Set(own.map(v => v.locationId));
  for (let k = 0; k <= LOOP_MAX_STOPS && k < other.length; k++) {
    const v = other[k]!;
    const at = located(index, v.locationId);
    if (!at || ownIds.has(v.locationId)) return 0; // an unlocated stop, or one this direction already serves: not a loop
    if (k > 0 && samePlace(last, at)) return k;
  }
  return 0;
}

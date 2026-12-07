// What a tap on a route stop opens, for a renderer that reports the stop it hit by its route occurrence (the native renderer's
// `onRouteStopTap`). MapAdapter reads the same distinction from the feature's `ldir` (core/route-map.ts addLoop): a marker on the loop
// after the last stop opens its own direction's sequence at its occurrence; any other stop opens that occurrence on the shown route.
import type { Direction } from '../core/types';

export type RouteStopTap =
  { kind: 'stop'; occurrence: number; locationId: string } | { kind: 'loop'; direction: Direction; occurrence: number };

/** The key `routeChannels` lists loop markers under: the occurrence as the renderer reports it. */
export const routeStopKey = (direction: Direction, occurrence: number, locationId: string) => `${direction}:${occurrence}:${locationId}`;

export function routeStopTap(
  loops: ReadonlySet<string>,
  hit: { direction: Direction; occurrence: number; locationId: string },
): RouteStopTap {
  return loops.has(routeStopKey(hit.direction, hit.occurrence, hit.locationId))
    ? { kind: 'loop', direction: hit.direction, occurrence: hit.occurrence }
    : { kind: 'stop', occurrence: hit.occurrence, locationId: hit.locationId };
}

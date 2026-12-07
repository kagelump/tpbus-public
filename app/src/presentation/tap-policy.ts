// What a tap on a route stop opens, for a renderer that reports the stop it hit by its route occurrence (the native renderer's
// `onRouteStopTap`). MapAdapter reads the same distinction from the feature's `ldir` (core/route-map.ts addLoop): a marker on the loop
// after the last stop opens its own direction's sequence at its occurrence; any other stop opens that occurrence on the shown route.
import type { Direction } from '../core/types';
import type { LonLat } from '../renderer-api';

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

/** The hit radius a hidden route focus marker keeps (MapAdapter's 44 px target): it absorbs a tap, so the tap opens nothing behind it. */
export const HIDDEN_FOCUS_HIT_PT = 22;

/** Whether an empty-map tap at `at` falls on a hidden route focus marker, at camera `zoom` (512-point tiles, as MapLibre). */
export function absorbedByHiddenFocus(hidden: readonly LonLat[], at: LonLat, zoom: number, radiusPt = HIDDEN_FOCUS_HIT_PT): boolean {
  if (!hidden.length) return false;
  const mPerPt = (78271.517 * Math.cos((at[1] * Math.PI) / 180)) / 2 ** zoom,
    r = radiusPt * mPerPt,
    mLat = 111_195,
    mLon = mLat * Math.cos((at[1] * Math.PI) / 180);
  return hidden.some(h => Math.hypot((h[0] - at[0]) * mLon, (h[1] - at[1]) * mLat) <= r);
}

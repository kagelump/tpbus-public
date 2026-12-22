// A region that finishes loading while a stop is open (src/app/catalog-adoption.ts): the new index laid around that stop, so the
// neighbouring stops reach the map, search and the nearby list, while everything the open sheet reads stays as it was. The index as
// loaded is adopted when the stop closes, as before.
//
// Waiting whenever the region changes the open stop would not do: most coach stops the boot bundle has in another county gain routes or kerbs from that
// county's bundle (99 of the 133 in Taichung), so such a rule would nearly always wait.
import type { CatalogState } from './catalog';
import { groupPlaces } from './group';
import { isScheduledId, patternKey } from './intercity';
import type { Place, RouteVisit, StaticIndex, StopLocation } from './types';

export interface GroupedIndex {
  readonly index: StaticIndex;
  /** The index's places, when the data worker sent them. */
  readonly places?: readonly Place[];
}

const sameStops = (a: readonly RouteVisit[] | undefined, b: readonly RouteVisit[] | undefined): boolean =>
  !!a && !!b && a.length === b.length && a.every((v, i) => v.locationId === b[i]!.locationId && v.stopId === b[i]!.stopId);

/**
 * `next` with the open stop kept as `inUse` has it, or null when it must wait for the stop to close:
 *  - it brings no region `inUse` lacks (an ordinary refresh has no stops to add around the rider);
 *  - the stop is a city one, or a city route stops there: a new index makes the predictor drop its bus matches under the sheet;
 *  - a side, a route or a route's stop list the sheet reads is gone or differs.
 * The kerbs `next` groups with the open stop that are not its sides are places of their own until it closes, so none leaves the map.
 */
export function besideStop(inUse: CatalogState, next: GroupedIndex, openId: string): Required<GroupedIndex> | null {
  const open = inUse.placeById.get(openId),
    had = inUse.index,
    { index } = next;
  if (!open || !index.intercity?.regions.some(r => !had.intercity?.regions.includes(r))) return null;
  const locations = { ...index.locations },
    visitsByLocation = { ...index.visitsByLocation };
  for (const { id } of open.locations) {
    const visits = had.visitsByLocation[id];
    if (!isScheduledId(id) || !locations[id]) return null;
    for (const { routeId, direction } of visits ?? []) {
      const key = patternKey(routeId, direction);
      if (!isScheduledId(routeId) || !index.routes[routeId] || !sameStops(had.sequences[key], index.sequences[key])) return null;
    }
    locations[id] = had.locations[id]!;
    if (visits) visitsByLocation[id] = visits;
    else delete visitsByLocation[id];
  }
  const sides = new Set(open.locations.map(l => l.id));
  const places: Place[] = [open],
    apart: StopLocation[] = [];
  for (const p of next.places ?? groupPlaces(Object.values(index.locations)))
    if (p.locations.some(l => sides.has(l.id))) apart.push(...p.locations.filter(l => !sides.has(l.id)));
    else places.push(p);
  return { index: { ...index, locations, visitsByLocation }, places: [...places, ...groupPlaces(apart)] };
}

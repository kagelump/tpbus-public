// The stop catalog: the static index and the places grouped from it, as one frozen value (refactor Phase 1 step 1.1,
// docs/architecture/migration-plan.md). bootstrap.ts holds it in a store whose only writer is setIndex; readers take catalog.get().
import { groupPlaces, mapPlaces } from './group';
import { placeVisitWeight } from './stop-catalog';
import type { Id, Place, StaticIndex } from './types';

export interface CatalogState {
  readonly index: StaticIndex;
  readonly places: readonly Place[];
  /** The places the map draws and nearby lists offer: `places` without the drop-off-only ones (core/group `mapPlaces`). */
  readonly mapPlaces: readonly Place[];
  readonly placeById: ReadonlyMap<string, Place>;
  /** Boarding location id -> the place it belongs to. */
  readonly locToPlace: ReadonlyMap<string, Place>;
  /**
   * A place's label priority in this catalog (`placeVisitWeight` over this index). One function per catalog, so a map that keeps a place
   * list while its list and weight function are the same keeps the right weights: new visits come with a new index, so a new catalog.
   */
  readonly weightOf: (p: Place) => number;
}

/**
 * The catalog of `index`. The state is frozen; the index itself is not (deep-freezing it would cost boot time). `grouped` is the index's
 * places as the data worker already grouped them (data/worker-protocol.ts `serveDataCore`), whose locations are the index's own objects: given,
 * the page skips grouping, the longest part of building a catalog. Absent (an index a browser flow hands over), they are grouped here.
 */
export function buildCatalog(
  index: StaticIndex,
  time: (label: string, fn: () => void) => void = (_l, fn) => fn(),
  grouped?: readonly Place[],
): CatalogState {
  let places: Place[] = grouped ? [...grouped] : [];
  let placeById = new Map<string, Place>();
  let locToPlace = new Map<string, Place>();
  if (!grouped) time('groupPlaces', () => (places = groupPlaces(Object.values(index.locations))));
  time('maps', () => {
    placeById = new Map(places.map(p => [p.id, p]));
    locToPlace = new Map(places.flatMap(p => p.locations.map(l => [l.id, p] as const)));
  });
  const weightOf = (p: Place) => placeVisitWeight(index, p);
  const frozen = Object.freeze(places);
  return Object.freeze({ index, places: frozen, mapPlaces: Object.freeze(mapPlaces(frozen)), placeById, locToPlace, weightOf });
}

/**
 * Adopt the branch-id map (`routeIdByPath`) of a refreshed index under an open stop, where the rest of the refresh must wait (ids and
 * places must not change under the sheet). It is purely additive, and it is written into the same index object on purpose: the
 * predictor, the stop event log, the route arrival poll and the lazy search caches all key on the index's identity, and a new object
 * would make the predictor rebuild its shapes and drop every bus match.
 */
export function adoptRouteIdByPath(state: CatalogState, extra: Readonly<Record<string, Id>>): void {
  state.index.routeIdByPath = { ...state.index.routeIdByPath, ...extra };
}

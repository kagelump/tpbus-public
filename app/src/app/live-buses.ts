// Which live buses the fleet polls, and whether they wait for route data: shared by the app root (app/bootstrap.ts) and the headless
// kernel (app/kernel.ts), so a kernel test runs the page's wiring, not a copy of it. core/live-demand decides the demand; this applies it
// to the fleet and keeps `pending` (live buses wanted, but a city's branch-id route map is not in yet).
import { adoptRouteIdByPath, type CatalogState } from '../core/catalog';
import { fleetDemand, type FleetDemand, type FleetDemandInput } from '../core/live-demand';
import { missingPathSources } from '../core/routepaths';
import type { Place, StaticIndex } from '../core/types';

export interface LiveBusesDeps {
  fleet: { setDemand(d: FleetDemand | null): void };
  /** What the demand reducer reads for `place` (the open stop, or null), or null while there is nothing to show buses on. */
  input(place: Place | null): FleetDemandInput | null;
  /** After each applied demand, and when live buses stop while pending: `rose` is true when they have just started waiting. */
  changed?(pending: boolean, rose: boolean): void;
}

/** The demand reducer's input for a place: the open stop's id and its sides. */
export const demandPlace = (p: Place | null): FleetDemandInput['place'] => p && { id: p.id, locationIds: p.locations.map(l => l.id) };

export class LiveBuses {
  /** Live buses switched on but waiting for a city's branch-id route map (`routeIdByPath`), which the index refresh brings. */
  pending = false;
  constructor(private readonly d: LiveBusesDeps) {}
  /** Show what live buses should show now (core/live-demand), or none. */
  start(place: Place | null): void {
    const input = this.d.input(place);
    if (!input) return;
    const demand = fleetDemand(input);
    if (!demand) return this.stop();
    const was = this.pending;
    this.pending = demand.pending;
    this.d.changed?.(this.pending, this.pending && !was);
    this.d.fleet.setDemand(demand);
  }
  stop(): void {
    if (this.pending) {
      this.pending = false;
      this.d.changed?.(false, false);
    }
    this.d.fleet.setDemand(null);
  }
  /**
   * A refreshed index held back while a stop is open (the adoption gate): its `routeIdByPath` is purely additive, so when the open stop's
   * buses wait for it and it covers more cities, it is adopted at once and the buses start. Returns whether it was.
   */
  adoptHeldRouteMap(held: StaticIndex, current: CatalogState | null, place: Place | null): boolean {
    if (!place || !this.pending || !held.routeIdByPath || !current) return false;
    if (missingPathSources(held).length >= missingPathSources(current.index).length) return false;
    adoptRouteIdByPath(current, held.routeIdByPath);
    this.start(place);
    return true;
  }
}

// services/lift-ramp: which buses the cities' vehicle registries list with a wheelchair lift or ramp (data/vehicle-list), per city,
// loaded on the first ask about one of its buses and asked again every few hours (the loader downloads at most once a day). Lives in
// app/vehicle-equipment's chunk, so none of it is in the launch bundle.
import type { VehicleKey } from '../core/prediction/types';
import type { City, Clock } from '../ports';

/** How often a loaded city's list is asked for again (its loader serves a stored copy under a day old without downloading). */
export const LIFT_RAMP_RECHECK_MS = 3 * 3600_000;
/** How soon a city whose list could not be had is asked again. */
export const LIFT_RAMP_RETRY_MS = 10 * 60_000;

export interface LiftRampDeps {
  cities: readonly City[];
  /** A city's lift-or-ramp plates (the GPS feed's `BusID`), or null when they could not be had. */
  load(city: City): Promise<ReadonlySet<string> | null>;
  clock: Clock;
  /** A list arrived or changed: what `has` answers may have changed. */
  onChange(): void;
}

const sameSet = (a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): boolean =>
  a === b || (!!a && !!b && a.size === b.size && [...a].every(x => b.has(x)));

export class LiftRampBook {
  private readonly lists = new Map<City, { plates: ReadonlySet<string> | null; at: number; loading: boolean }>();
  constructor(private readonly deps: LiftRampDeps) {}

  /** Whether `vehicle`'s city lists it with a lift or ramp; false when it does not, or its list is not loaded (yet). */
  has(vehicle: VehicleKey): boolean {
    const sep = vehicle.indexOf(':'),
      city = vehicle.slice(0, sep) as City;
    if (!this.deps.cities.includes(city)) return false;
    const now = this.deps.clock.now(),
      st = this.lists.get(city);
    if (!st || (!st.loading && now - st.at >= (st.plates ? LIFT_RAMP_RECHECK_MS : LIFT_RAMP_RETRY_MS)))
      this.refresh(city, st?.plates ?? null, now);
    return st?.plates?.has(vehicle.slice(sep + 1)) ?? false;
  }
  private refresh(city: City, had: ReadonlySet<string> | null, now: number): void {
    const st = { plates: had, at: now, loading: true };
    this.lists.set(city, st);
    void this.deps
      .load(city)
      .catch(() => null)
      .then(plates => {
        st.plates = plates ?? had; // a failed refresh keeps the list it had
        st.loading = false;
        if (!sameSet(st.plates, had)) this.deps.onChange();
      });
  }
}

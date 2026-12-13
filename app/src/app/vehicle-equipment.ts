// app/vehicle-equipment: the vehicle registry's own chunk (services/lift-ramp, data/vehicle-list), loaded the first time a next bus is
// picked, so none of it is in the launch bundle. services/fleet asks it whether a bus has a wheelchair lift or ramp
// (`FleetLoaders.liftRamp`).
import type { VehicleKey } from '../core/prediction/types';
import { fetchLiftRampPlates, loadLiftRampPlates } from '../data/vehicle-list';
import { FEED_HOSTS } from '../data/transit-feeds';
import { liveKv } from '../platform/kv';
import { LiftRampBook } from '../services/lift-ramp';

export function liftRampOf(changed: () => void): (vehicle: VehicleKey) => boolean {
  const book = new LiftRampBook({
    cities: ['tpe', 'ntpc'],
    load: city =>
      loadLiftRampPlates({
        key: `vehicles:liftRamp:${city}`,
        kv: liveKv,
        now: Date.now(),
        download: () => fetchLiftRampPlates(FEED_HOSTS[city]),
      }),
    clock: { now: () => Date.now() },
    onChange: changed,
  });
  return vehicle => book.has(vehicle);
}

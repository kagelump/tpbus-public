// The get-off reminder's simulated bridge for browser flows (dev builds only; ui/ may not import sim/, so it is wired here). A store,
// OTA or web build returns undefined before reaching the simulator, which the bundler then leaves out.
import type { RideReminderBridge } from '../core/ride-reminder';
import { SimulatedRideReminder } from '../sim/ride-reminder';

/**
 * Browser integration tests can supply a simulated bridge in Vite's development server: their own (`__tpbusRideReminderFixture`), or with
 * `?ridesim` the simulated runtime on the reference matcher, exposed as `__tpbusRideSim` so a flow can feed it fixes.
 */
export function fixtureRideReminder(): RideReminderBridge | undefined {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(location.search);
  if (!params.has('fixture')) return;
  const page = window as Window & { __tpbusRideReminderFixture?: RideReminderBridge; __tpbusRideSim?: SimulatedRideReminder };
  if (params.has('ridesim')) return (page.__tpbusRideSim ??= new SimulatedRideReminder());
  return page.__tpbusRideReminderFixture;
}

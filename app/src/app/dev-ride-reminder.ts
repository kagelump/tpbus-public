// The get-off reminder's simulated bridge for browser flows (dev builds only; ui/ may not import sim/, so it is wired here). A store,
// OTA or web build returns undefined before reaching the simulator, which the bundler then leaves out.
import type { RideReminderBridge } from '../core/ride-reminder';
import { liveClock } from '../platform/clock';
import { SimulatedRideReminder } from '../sim/ride-reminder';

/**
 * With `?fixture&ridesim` in Vite's development server, the simulated runtime on the reference matcher (sim/ride-reminder), exposed as
 * `__tpbusRideSim` so a flow can feed it fixes and use its test controls. It keeps its session in sessionStorage, so a reload finds the
 * ride again as a relaunch finds the native one.
 */
export function fixtureRideReminder(): RideReminderBridge | undefined {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(location.search);
  if (!params.has('fixture') || !params.has('ridesim')) return;
  const page = window as Window & { __tpbusRideSim?: SimulatedRideReminder };
  return (page.__tpbusRideSim ??= new SimulatedRideReminder(() => liveClock.now(), pageSession()));
}

function pageSession(): Storage | undefined {
  try {
    return sessionStorage;
  } catch {
    return undefined; // a sandboxed frame can throw on the property itself
  }
}

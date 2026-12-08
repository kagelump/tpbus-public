// The get-off reminder's simulated bridge for browser flows (dev builds only; ui/ may not import sim/, so it is wired here). A store,
// OTA or web build returns undefined before reaching the simulator, which the bundler then leaves out.
import type { RideReminderBridge } from '../core/ride-reminder';
import { liveClock, liveScheduler } from '../platform/clock';
import type { Cancel } from '../ports';
import { playDeviceTrack, type TpSession } from '../sim';
import { SimulatedRideReminder } from '../sim/ride-reminder';

/**
 * With `?ridesim` and `?fixture` (or `?replay=`, step 5.4) in Vite's development server, the simulated runtime on the reference matcher
 * (sim/ride-reminder), exposed as `__tpbusRideSim` so a flow can feed it fixes and use its test controls. It keeps its session in
 * sessionStorage, so a reload finds the ride again as a relaunch finds the native one.
 */
export function fixtureRideReminder(): RideReminderBridge | undefined {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(location.search);
  if (!(params.has('fixture') || params.has('replay')) || !params.has('ridesim')) return;
  const page = window as Window & { __tpbusRideSim?: SimulatedRideReminder };
  return (page.__tpbusRideSim ??= new SimulatedRideReminder(() => liveClock.now(), pageSession()));
}

/**
 * `?replay=…&ridesim`: the session's device track (sim/session `device`) played into the simulated runtime on the page's clock (the
 * replay clock, so on the session's time), as the platform location client feeds the native one. Fixes before a session starts are
 * dropped, as the runtime drops them.
 */
export function playRideTrack(bridge: RideReminderBridge, session: TpSession): Cancel {
  if (!import.meta.env.DEV || !(bridge instanceof SimulatedRideReminder)) return () => {};
  return playDeviceTrack(session, { clock: liveClock, scheduler: liveScheduler }, fix => void bridge.locate(fix));
}

function pageSession(): Storage | undefined {
  try {
    return sessionStorage;
  } catch {
    return undefined; // a sandboxed frame can throw on the property itself
  }
}

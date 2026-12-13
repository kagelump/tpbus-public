// Journey mode design variants (review v2), switched in the Developer options page (⋯ → Settings, dev and VITE_DEBUG builds only) so the
// review can compare them on a device. Saved in localStorage; a release build always uses the decided default.
const debugEnabled = () => import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1'; // as ui/debug.ts

/** Where the bell sits: in the expanded stop row (decided) or on every row of the route list. */
export type JourneyBellPlacement = 'row' | 'list';
/** Where the journey bar sits: the top of the screen (decided) or above the bottom edge. */
export type JourneyBarPosition = 'top' | 'bottom';
/** How the get-off alert reaches the rider on iOS: the Live Activity when it runs (decided), or always a notification (comparison). */
export type JourneyAlertVia = 'auto' | 'notification';

const KEYS = {
  bell: 'tpbus.debug.journeyBell',
  bar: 'tpbus.debug.journeyBar',
  alert: 'tpbus.debug.journeyAlert',
  trace: 'tpbus.debug.rideTrace',
} as const;
const listeners = new Set<() => void>();

function read(key: string): string | null {
  if (!debugEnabled()) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // private mode or blocked storage: the default stays
  }
  for (const fn of listeners) fn();
}

export const journeyBell = (): JourneyBellPlacement => (read(KEYS.bell) === 'list' ? 'list' : 'row');
export const journeyBar = (): JourneyBarPosition => (read(KEYS.bar) === 'bottom' ? 'bottom' : 'top');
export const journeyAlert = (): JourneyAlertVia => (read(KEYS.alert) === 'notification' ? 'notification' : 'auto');

export const setJourneyBell = (v: JourneyBellPlacement) => write(KEYS.bell, v === 'row' ? null : v);
export const setJourneyBar = (v: JourneyBarPosition) => write(KEYS.bar, v === 'top' ? null : v);
export const setJourneyAlert = (v: JourneyAlertVia) => write(KEYS.alert, v === 'auto' ? null : v);
/** Field tests: keep a trace of each ride on the device (off by default; debug builds only). */
export const rideTrace = (): boolean => read(KEYS.trace) === 'on';
export const setRideTrace = (on: boolean) => write(KEYS.trace, on ? 'on' : null);

export function onJourneyVariantChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

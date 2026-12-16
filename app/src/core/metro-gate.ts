// Where the MRT layer shows (contract §21): always on the web; in the apps only from the store build that ships the native side of it.
// Tiny and dependency-free: the launch bundle carries it, the layer's own code is in its chunk (features/metro).
import type { MetroLayerState, MetroSelection } from '../renderer-api';

/**
 * The first store build that shows the MRT layer. Older binaries never do, even on a newer OTA bundle: the iOS map switches the layer
 * (dim, hidden on rides, the Settings switch) in native code, and the owner wants the feature to arrive with a store update on every
 * platform. Raise it if that build ships without it.
 */
export const METRO_MIN_NATIVE = '1.2.5';

/** Whether this install shows the MRT layer: always on the web; in the apps only from METRO_MIN_NATIVE (never when the installed
 *  binary's version is unknown). */
export function metroLayerAllowed(native: boolean, nativeVersion: string | null): boolean {
  if (!native) return true;
  const p = (s: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(s)?.slice(1).map(Number);
  const have = nativeVersion ? p(nativeVersion) : undefined,
    need = p(METRO_MIN_NATIVE)!;
  if (!have) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i]! > need[i]!;
  return true;
}

/** What else the map shows: the free map, an open stop or route (the layer steps back), or a ride, active trip or plan (no layer). */
export type MetroFocus = 'normal' | 'dim' | 'hidden';

/** The scene's `metro` part for the switch in Settings and what the map shows; `selected`: the open station (on the free map only). */
export function metroLayerState(on: boolean, focus: MetroFocus, selected?: MetroSelection | null): MetroLayerState {
  if (!on || focus === 'hidden') return { visible: false };
  if (focus === 'dim') return { visible: true, dim: true };
  return selected ? { visible: true, selected } : { visible: true };
}

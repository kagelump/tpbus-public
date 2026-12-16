// Small device-local preferences (the ⋯ menu). Defensive like the other stores: unreadable or unknown data means defaults, and a
// storage failure (private mode, quota) only costs persistence for this session.
import type { StorageLike } from './home-store';
import { store, type Store } from './store';
import { DEFAULT_THEMES, isThemeId, type ThemeId } from './theme';

export const SETTINGS_KEY = 'tpbus.settings.v1';
// A stored `showSideTabs` (the retired "Show side buttons at the bottom" switch) is ignored: the side buttons always show, and the
// next save drops it.
/** Which side of the bus route keypad the digits are on. */
export type KeypadSide = 'left' | 'right';
export const isKeypadSide = (v: unknown): v is KeypadSide => v === 'left' || v === 'right';
export interface Settings {
  /** Experimental: live 3D buses on the stop detail map. Off until the user turns it on. */
  showBuses: boolean;
  /** Experimental, needs showBuses: draw the buses as 3D models from zoom 16.5, hidden by the buildings in front. Off until turned on. */
  bus3d: boolean;
  /** Low-power follow mode: the follow-a-bus ride draws a flat, cheaper scene and updates less often (core/ride-power.ts). Off until turned on. */
  lowPowerRide: boolean;
  /** Experimental fixed 3D scenes when following a bus. */
  /** The user last left the map in 3D (tilted, turning with the compass); the map and the stop peek resume it. */
  map3d: boolean;
  /** Basemap colours of the plain map and route views (⋯ → Map colours). */
  mapTheme: ThemeId;
  /** Basemap colours of the stop detail view. */
  stopTheme: ThemeId;
  /** Digits of the bus route keypad on this side (⋯ menu); the prefix row, key order, query and results never change with it. */
  keypadSide: KeypadSide;
  /** The MRT and light-rail lines and stations on the map (Settings → Map layers). On until turned off. */
  showMetro: boolean;
}
export const DEFAULT_SETTINGS: Settings = {
  showBuses: false,
  bus3d: false,
  lowPowerRide: false,
  map3d: false,
  mapTheme: DEFAULT_THEMES.map,
  stopTheme: DEFAULT_THEMES.stop,
  keypadSide: 'right',
  showMetro: true,
};

const settingsKeys = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

export function parseSettings(raw: string | null | undefined): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const o = JSON.parse(raw) as Record<string, unknown> | null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { ...DEFAULT_SETTINGS };
    return {
      showBuses: typeof o.showBuses === 'boolean' ? o.showBuses : DEFAULT_SETTINGS.showBuses,
      bus3d: typeof o.bus3d === 'boolean' ? o.bus3d : DEFAULT_SETTINGS.bus3d,
      lowPowerRide: typeof o.lowPowerRide === 'boolean' ? o.lowPowerRide : DEFAULT_SETTINGS.lowPowerRide,
      map3d: typeof o.map3d === 'boolean' ? o.map3d : DEFAULT_SETTINGS.map3d,
      mapTheme: isThemeId(o.mapTheme) ? o.mapTheme : DEFAULT_SETTINGS.mapTheme,
      stopTheme: isThemeId(o.stopTheme) ? o.stopTheme : DEFAULT_SETTINGS.stopTheme,
      keypadSide: isKeypadSide(o.keypadSide) ? o.keypadSide : DEFAULT_SETTINGS.keypadSide,
      showMetro: typeof o.showMetro === 'boolean' ? o.showMetro : DEFAULT_SETTINGS.showMetro,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export class SettingsStore {
  private readonly state: Store<Settings>;
  constructor(
    private storage: StorageLike | null,
    private key = SETTINGS_KEY,
  ) {
    let raw: string | null = null;
    try {
      raw = storage ? storage.getItem(key) : null;
    } catch {
      /* storage unavailable */
    }
    this.state = store(parseSettings(raw), (a, b) => settingsKeys.every(k => a[k] === b[k]));
  }
  get(): Settings {
    return this.state.get();
  }
  set<K extends keyof Settings>(k: K, v: Settings[K]): void {
    const prev = this.state.get();
    if (prev[k] === v) return;
    const next = { ...prev, [k]: v };
    try {
      this.storage?.setItem(this.key, JSON.stringify(next));
    } catch {
      /* keep the in-session value */
    }
    this.state.set(next);
  }
  /** Called after each real change (saved first), in subscription order, with the new and the previous settings. */
  subscribe(fn: (value: Settings, prev: Settings) => void): () => void {
    return this.state.subscribe(fn);
  }
}

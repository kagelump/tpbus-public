// Device location adapter. The native TPBusLocation service shares device fixes and heading
// with the renderer and ride reminders through independent process-scoped leases (Contract §5).
// Older Android binaries use @capacitor/geolocation; browsers use navigator.geolocation.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';

/** `off`: the phone's Location Services switch is off, for every app (iOS, which reports that as a refusal: `location` is then
 *  'denied' or 'prompt'). Older iOS builds and Android leave it out. */
interface NativePermission {
  location: string;
  off?: boolean;
}
/** `approximate`: the person allows this app only an approximate location, so the fix is an area. Older builds leave it out. */
interface NativeFix {
  lat: number;
  lon: number;
  accuracy: number | null;
  course?: number;
  speed?: number;
  takenAt?: number;
  approximate?: boolean;
}
interface TPBusLocationPlugin {
  checkPermissions(): Promise<NativePermission>;
  requestPermissions(): Promise<NativePermission>;
  getCurrentPosition(opts: { enableHighAccuracy: boolean; timeout: number }): Promise<NativeFix>;
  startWatch(opts?: { heading?: boolean }): Promise<void>;
  stopWatch(): Promise<void>;
  addListener(eventName: 'fix', fn: (f: NativeFix) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'heading', fn: (h: { deg: number }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'error', fn: (e: { code: number; message: string; off?: boolean }) => void): Promise<PluginListenerHandle>;
}

let _tpbusLocation: TPBusLocationPlugin | null = null;
const tpbusLocation = (): TPBusLocationPlugin => (_tpbusLocation ??= registerPlugin<TPBusLocationPlugin>('TPBusLocation'));

export const hasNativeLocationService = (): boolean => {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('TPBusLocation');
  } catch {
    return false;
  }
};

export function watchNativeHeading(onHeading: (deg: number) => void): (() => void) | null {
  if (!hasNativeLocationService()) return null;
  let stopped = false;
  let handle: PluginListenerHandle | null = null;
  void tpbusLocation()
    .addListener('heading', h => {
      if (!stopped && typeof h.deg === 'number' && Number.isFinite(h.deg)) onHeading(h.deg);
    })
    .then(h => {
      if (stopped) void h.remove();
      else handle = h;
    });
  return () => {
    stopped = true;
    void handle?.remove();
  };
}

/** `course`: direction of travel in degrees clockwise from north, only when moving at walking pace or faster; `speed` in m/s; `takenAt`: epoch ms the device measured it. */
export interface LocationFix {
  lat: number;
  lon: number;
  accuracy: number | null;
  course?: number | null;
  speed?: number | null;
  takenAt?: number;
  /** Only an approximate location is allowed (iPhone's "Precise Location" off, Android's "Approximate"): an area, not a place. */
  approximate?: boolean;
}

/** Moving faster than this (m/s) → the GPS course is steadier than the phone compass. */
export const COURSE_MIN_SPEED = 2;

/** GeolocationPositionError-compatible: 1 denied, 2 unavailable, 3 timeout. */
export class LocateError extends Error {
  /** No position came, and only an approximate location is allowed, which phones refresh a few times an hour. */
  approximate?: boolean;
  constructor(
    readonly code: 1 | 2 | 3,
    message: string,
  ) {
    super(message);
    this.name = 'LocateError';
  }
}

/** The device answered, but with coordinates that are not a place (NaN, out of range). Code 2 for callers that only read codes. */
export class InvalidFixError extends LocateError {
  readonly invalid = true;
  constructor() {
    super(2, 'location fix has invalid coordinates');
    this.name = 'InvalidFixError';
  }
}

/** Location services are switched off on the device (a setting of the whole device, not this app's permission). Code 2 for callers
 *  that only read codes. */
export class LocationOffError extends LocateError {
  readonly off = true;
  constructor(message = 'location services are off') {
    super(2, message);
    this.name = 'LocationOffError';
  }
}

/** Location was not allowed. `permission` is the state checked after the request: 'prompt' while the OS can still ask (Android after
 *  one "Don't allow" reports prompt-with-rationale), 'denied' once it will not. */
export class NotAllowedError extends LocateError {
  constructor(readonly permission: 'denied' | 'prompt') {
    super(1, 'location permission denied');
    this.name = 'NotAllowedError';
  }
}

/** @capacitor/geolocation's location-disabled errors: services off, the enable request refused, network and location both off. The
 *  last is the iOS TPBusLocation one-shot's (LocationPolicy.swift). */
const OFF_CODES = new Set(['OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017', 'LOCATION_OFF']);
/** Whether a plugin error says location services are off. The Android TPBusLocation plugin rejects a one-shot with "Location
 *  unavailable" when no location provider is switched on (`androidService`: only that plugin's one-shot answers are read this way). */
export function isLocationOff(e: unknown, androidService = false): boolean {
  if ((e as { off?: unknown })?.off === true) return true;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && OFF_CODES.has(code)) return true;
  const m = String((e as { message?: unknown })?.message ?? e);
  return (
    /location services are not enabled|request to enable location was denied|network and location turned off/i.test(m) ||
    (androidService && m === 'Location unavailable')
  );
}

export const isNativeApp = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};
/** The app shell's OS: the hint words permission and Settings per platform. Null in a browser. */
export const nativePlatform = (): 'ios' | 'android' | null => {
  try {
    const p = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : null;
    return p === 'ios' || p === 'android' ? p : null;
  } catch {
    return null;
  }
};
export const locationSupported = (): boolean => isNativeApp() || (typeof navigator !== 'undefined' && !!navigator.geolocation);

/** Browsers and the plugins' `error` events send the code as a number. The iOS TPBusLocation one-shot sends the same number as text
 *  ('1' denied, '3' no fix in time), because Capacitor's reject takes only a string, and its system message says neither. Other text
 *  codes (OS-PLUG-GLOC-…) and the Android TPBusLocation plugin, which sends none, are read by their message. */
const codeOf = (e: unknown): 1 | 2 | 3 => {
  const c = Number((e as { code?: unknown })?.code);
  if (c === 1 || c === 2 || c === 3) return c;
  const m = String((e as { message?: unknown })?.message ?? e).toLowerCase();
  return /denied|not authori[sz]ed|permission/.test(m) ? 1 : /time ?out|timed out/.test(m) ? 3 : 2;
};

const toLocateError = (e: unknown, androidService = false): LocateError => {
  if (e instanceof LocateError) return e;
  const message = String((e as { message?: unknown })?.message ?? e);
  if ((e as { code?: unknown })?.code === 'APPROXIMATE') return Object.assign(new LocateError(3, message), { approximate: true });
  return isLocationOff(e, androidService) ? new LocationOffError(message) : new LocateError(codeOf(e), message);
};

const toFix = (
  c: { latitude: number; longitude: number; accuracy?: number; speed?: number | null; heading?: number | null },
  timestamp?: number,
): LocationFix => {
  const speed = typeof c.speed === 'number' && Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null;
  const course =
    speed !== null && speed >= COURSE_MIN_SPEED && typeof c.heading === 'number' && Number.isFinite(c.heading) && c.heading >= 0
      ? c.heading % 360
      : null;
  return {
    lat: c.latitude,
    lon: c.longitude,
    accuracy: typeof c.accuracy === 'number' && Number.isFinite(c.accuracy) && c.accuracy >= 0 ? c.accuracy : null,
    course,
    speed,
    ...(typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0 ? { takenAt: timestamp } : {}),
  };
};

const fromNative = (p: NativeFix): LocationFix => ({
  ...toFix({ latitude: p.lat, longitude: p.lon, accuracy: p.accuracy ?? undefined, speed: p.speed, heading: p.course }, p.takenAt),
  ...(p.approximate ? { approximate: true } : {}),
});

export const QUICK_MAX_AGE_MS = 60_000;

export async function locateOnce(opts: { timeoutMs?: number; quick?: boolean } = {}): Promise<LocationFix> {
  const timeout = opts.timeoutMs ?? 10_000,
    t0 = Date.now();
  const options: PositionOptions = { enableHighAccuracy: !opts.quick, timeout, maximumAge: opts.quick ? QUICK_MAX_AGE_MS : 0 };
  if (hasNativeLocationService()) {
    try {
      const loc = tpbusLocation();
      let answer = await loc.checkPermissions();
      if (answer.location === 'prompt') answer = await loc.requestPermissions();
      const state = answer.location;
      if (answer.off && state !== 'granted') throw new LocationOffError();
      if (state !== 'granted') throw new NotAllowedError(state === 'denied' ? 'denied' : 'prompt');
      return fromNative(await loc.getCurrentPosition({ enableHighAccuracy: !opts.quick, timeout }));
    } catch (e) {
      throw toLocateError(e, nativePlatform() === 'android');
    }
  }
  if (isNativeApp()) {
    try {
      let state = (await Geolocation.checkPermissions()).location;
      console.info('[tpbus] locate: native permission', state);
      if (state === 'prompt' || state === 'prompt-with-rationale') {
        state = (await Geolocation.requestPermissions({ permissions: ['location'] })).location;
        console.info('[tpbus] locate: native permission after prompt', state, `${Date.now() - t0}ms`);
      }
      if (state !== 'granted') throw new NotAllowedError(state === 'denied' ? 'denied' : 'prompt');
      const p = await Geolocation.getCurrentPosition(options);
      console.info('[tpbus] locate: native fix', `${Date.now() - t0}ms`);
      return toFix(p.coords, p.timestamp);
    } catch (e) {
      const err = toLocateError(e);
      console.info('[tpbus] locate: native error code', err.code, err.message, `${Date.now() - t0}ms`);
      throw err;
    }
  }
  if (!navigator.geolocation) throw new LocateError(2, 'geolocation unsupported');
  return new Promise<LocationFix>((resolve, reject) => {
    try {
      navigator.geolocation.getCurrentPosition(
        p => resolve(toFix(p.coords, p.timestamp)),
        e => reject(new LocateError(codeOf(e), e.message)),
        options,
      );
    } catch (e) {
      reject(new LocateError(2, String(e)));
    }
  });
}

/** 'off': Location Services are switched off for the whole phone (iOS builds that say so), which is not this app being refused. */
export async function locationPermission(): Promise<'granted' | 'denied' | 'prompt' | 'off' | 'unknown'> {
  try {
    if (hasNativeLocationService()) {
      const { location: s, off } = await tpbusLocation().checkPermissions();
      return s === 'granted' ? 'granted' : off ? 'off' : s === 'denied' ? 'denied' : 'prompt';
    }
    if (isNativeApp()) {
      const s = (await Geolocation.checkPermissions()).location;
      return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'prompt';
    }
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'unknown';
    const s = (await navigator.permissions.query({ name: 'geolocation' as PermissionName })).state;
    return s === 'granted' || s === 'denied' ? s : 'prompt';
  } catch {
    return 'unknown';
  }
}

export async function locationAlreadyGranted(): Promise<boolean> {
  try {
    if (hasNativeLocationService()) return (await tpbusLocation().checkPermissions()).location === 'granted';
    if (isNativeApp()) return (await Geolocation.checkPermissions()).location === 'granted';
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return false;
    return (await navigator.permissions.query({ name: 'geolocation' as PermissionName })).state === 'granted';
  } catch {
    return false;
  }
}

export function watchLocation(onFix: (f: LocationFix) => void, onError: (e: LocateError) => void): () => void {
  let stopped = false,
    nativeId: string | null = null,
    webId: number | null = null;
  if (hasNativeLocationService()) {
    const loc = tpbusLocation();
    let fixHandle: PluginListenerHandle | null = null;
    let errHandle: PluginListenerHandle | null = null;
    void Promise.all([
      loc.addListener('fix', p => {
        if (!stopped) onFix(fromNative(p));
      }),
      loc.addListener('error', e => {
        if (!stopped) onError(toLocateError(e));
      }),
    ]).then(([fh, eh]) => {
      if (stopped) {
        void fh.remove();
        void eh.remove();
        return;
      }
      fixHandle = fh;
      errHandle = eh;
      void loc.startWatch({ heading: true }).catch(e => {
        if (!stopped) onError(new LocateError(codeOf(e), String(e)));
      });
    });
    return () => {
      stopped = true;
      void fixHandle?.remove();
      void errHandle?.remove();
      void loc.stopWatch();
    };
  }
  if (isNativeApp()) {
    void Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }, (pos, err) => {
      if (stopped) return;
      if (pos) onFix(toFix(pos.coords, pos.timestamp));
      else if (err) onError(toLocateError(err));
    }).then(
      id => {
        if (stopped) void Geolocation.clearWatch({ id });
        else nativeId = id;
      },
      e => {
        if (!stopped) onError(new LocateError(codeOf(e), String((e as { message?: unknown })?.message ?? e)));
      },
    );
  } else if (typeof navigator !== 'undefined' && navigator.geolocation) {
    try {
      webId = navigator.geolocation.watchPosition(
        p => {
          if (!stopped) onFix(toFix(p.coords, p.timestamp));
        },
        e => {
          if (!stopped) onError(new LocateError(codeOf(e), e.message));
        },
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
      );
    } catch (e) {
      onError(new LocateError(2, String(e)));
    }
  }
  return () => {
    stopped = true;
    if (nativeId !== null) void Geolocation.clearWatch({ id: nativeId });
    if (webId !== null) navigator.geolocation.clearWatch(webId);
  };
}

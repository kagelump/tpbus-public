// Device location adapter. The native TPBusLocation service shares device fixes and heading
// with the renderer and ride reminders through independent process-scoped leases (Contract §5).
// Older Android binaries use @capacitor/geolocation; browsers use navigator.geolocation.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';

interface TPBusLocationPlugin {
  checkPermissions(): Promise<{ location: string }>;
  requestPermissions(): Promise<{ location: string }>;
  getCurrentPosition(opts: { enableHighAccuracy: boolean; timeout: number }): Promise<{
    lat: number;
    lon: number;
    accuracy: number | null;
    course?: number;
    speed?: number;
    takenAt?: number;
  }>;
  startWatch(opts?: { heading?: boolean }): Promise<void>;
  stopWatch(): Promise<void>;
  addListener(
    eventName: 'fix',
    fn: (f: { lat: number; lon: number; accuracy: number | null; course?: number; speed?: number; takenAt?: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(eventName: 'heading', fn: (h: { deg: number }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'error', fn: (e: { code: number; message: string }) => void): Promise<PluginListenerHandle>;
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
}

/** Moving faster than this (m/s) → the GPS course is steadier than the phone compass. */
export const COURSE_MIN_SPEED = 2;

/** GeolocationPositionError-compatible: 1 denied, 2 unavailable, 3 timeout. */
export class LocateError extends Error {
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

export const isNativeApp = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};
export const locationSupported = (): boolean => isNativeApp() || (typeof navigator !== 'undefined' && !!navigator.geolocation);

const codeOf = (e: unknown): 1 | 2 | 3 => {
  const c = (e as { code?: unknown })?.code;
  if (c === 1 || c === 2 || c === 3) return c;
  const m = String((e as { message?: unknown })?.message ?? e).toLowerCase();
  return /denied|not authori[sz]ed|permission/.test(m) ? 1 : /time ?out|timed out/.test(m) ? 3 : 2;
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

export const QUICK_MAX_AGE_MS = 60_000;

export async function locateOnce(opts: { timeoutMs?: number; quick?: boolean } = {}): Promise<LocationFix> {
  const timeout = opts.timeoutMs ?? 10_000,
    t0 = Date.now();
  const options: PositionOptions = { enableHighAccuracy: !opts.quick, timeout, maximumAge: opts.quick ? QUICK_MAX_AGE_MS : 0 };
  if (hasNativeLocationService()) {
    try {
      const loc = tpbusLocation();
      let state = (await loc.checkPermissions()).location;
      if (state === 'prompt') state = (await loc.requestPermissions()).location;
      if (state !== 'granted') throw new LocateError(1, 'location permission denied');
      const p = await loc.getCurrentPosition({ enableHighAccuracy: !opts.quick, timeout });
      return toFix({ latitude: p.lat, longitude: p.lon, accuracy: p.accuracy ?? undefined, speed: p.speed, heading: p.course }, p.takenAt);
    } catch (e) {
      throw e instanceof LocateError ? e : new LocateError(codeOf(e), String((e as { message?: unknown })?.message ?? e));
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
      if (state !== 'granted') throw new LocateError(1, 'location permission denied');
      const p = await Geolocation.getCurrentPosition(options);
      console.info('[tpbus] locate: native fix', `${Date.now() - t0}ms`);
      return toFix(p.coords, p.timestamp);
    } catch (e) {
      const err = e instanceof LocateError ? e : new LocateError(codeOf(e), String((e as { message?: unknown })?.message ?? e));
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

export async function locationPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  try {
    if (hasNativeLocationService()) {
      const s = (await tpbusLocation().checkPermissions()).location;
      return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'prompt';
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
        if (!stopped)
          onFix(
            toFix({ latitude: p.lat, longitude: p.lon, accuracy: p.accuracy ?? undefined, speed: p.speed, heading: p.course }, p.takenAt),
          );
      }),
      loc.addListener('error', e => {
        if (!stopped) onError(new LocateError(codeOf(e), e.message));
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
      else if (err) onError(new LocateError(codeOf(err), String((err as { message?: unknown })?.message ?? err)));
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

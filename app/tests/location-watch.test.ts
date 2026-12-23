// The device adapters under the location tracker (data/location.ts): watchLocation on the web (navigator.geolocation), on the older
// Android shell (@capacitor/geolocation) and through the native TPBusLocation service, watchNativeHeading, and the permission reads.
// Each platform is a fake the test drives: start, fixes, error codes, stop, stopping twice, and a fix or error after stop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The platform the module sees: web, the Capacitor Geolocation shell, or the native TPBusLocation service. */
const env = vi.hoisted(() => ({ native: false, service: false, platform: 'web' }));
/** A fake TPBusLocation plugin: listeners resolve when the test says so, so a stop can land before or after they are added. */
const service = vi.hoisted(() => {
  const s = {
    listeners: new Map<string, Set<(v: unknown) => void>>(),
    pendingAdds: [] as (() => void)[],
    autoResolveAdds: true,
    removed: [] as string[],
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    getCurrentPosition: vi.fn(),
    startWatch: vi.fn(),
    stopWatch: vi.fn(),
    addListener(event: string, fn: (v: unknown) => void) {
      return new Promise(resolve => {
        const add = () => {
          if (!s.listeners.has(event)) s.listeners.set(event, new Set());
          s.listeners.get(event)!.add(fn);
          resolve({
            remove: async () => {
              s.listeners.get(event)?.delete(fn);
              s.removed.push(event);
            },
          });
        };
        if (s.autoResolveAdds) add();
        else s.pendingAdds.push(add);
      });
    },
    emit(event: string, v: unknown) {
      for (const fn of s.listeners.get(event) ?? []) fn(v);
    },
    count(event: string) {
      return s.listeners.get(event)?.size ?? 0;
    },
  };
  return s;
});
/** A fake @capacitor/geolocation (the Android shell before TPBusLocation): watchPosition answers its id when the test says so. */
const geo = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  getCurrentPosition: vi.fn(),
  watchPosition: vi.fn(),
  clearWatch: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => env.native,
    getPlatform: () => env.platform,
    isPluginAvailable: (name: string) => env.service && name === 'TPBusLocation',
  },
  registerPlugin: () => service,
}));
vi.mock('@capacitor/geolocation', () => ({ Geolocation: geo }));
import {
  hasNativeLocationService,
  locateOnce,
  LocateError,
  LocationOffError,
  NotAllowedError,
  locationAlreadyGranted,
  locationPermission,
  locationSupported,
  watchLocation,
  watchNativeHeading,
  type LocationFix,
} from '../src/data/location';
import { locateFailure } from '../src/ui/nearby';

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const coords = { latitude: 25.03, longitude: 121.56, accuracy: 12, speed: 3, heading: 90 };
const expectedFix: LocationFix = { lat: 25.03, lon: 121.56, accuracy: 12, course: 90, speed: 3, takenAt: 1000 };

/** A fake navigator.geolocation (and optionally navigator.permissions) with watches the test pushes positions and errors into. */
function fakeNavigator(opts: { permission?: PermissionState | 'throws' | 'none'; geolocation?: boolean; throwOnWatch?: boolean } = {}) {
  const watches = new Map<number, { ok: PositionCallback; err?: PositionErrorCallback | null; options?: PositionOptions }>();
  let nextId = 7;
  const geolocation = {
    getCurrentPosition: vi.fn(),
    watchPosition: vi.fn((ok: PositionCallback, err?: PositionErrorCallback | null, options?: PositionOptions) => {
      if (opts.throwOnWatch) throw new Error('blocked by policy');
      watches.set(nextId, { ok, err, options });
      return nextId++;
    }),
    clearWatch: vi.fn((id: number) => void watches.delete(id)),
  };
  const permissions =
    opts.permission === 'none'
      ? undefined
      : {
          query: vi.fn(async () => {
            if (opts.permission === 'throws') throw new Error('not supported');
            return { state: opts.permission ?? 'prompt' };
          }),
        };
  vi.stubGlobal('navigator', { ...(opts.geolocation === false ? {} : { geolocation }), permissions });
  return {
    geolocation,
    watches,
    /** Every watch the page still has: a cleared one gets nothing, as in the browser. */
    position(c = coords, timestamp = 1000) {
      for (const w of watches.values()) w.ok({ coords: c, timestamp } as unknown as GeolocationPosition);
    },
    error(code: number, message = 'x') {
      for (const w of watches.values()) w.err?.({ code, message } as GeolocationPositionError);
    },
  };
}

beforeEach(() => {
  env.native = false;
  env.service = false;
  env.platform = 'web';
  service.listeners.clear();
  service.pendingAdds = [];
  service.autoResolveAdds = true;
  service.removed = [];
  for (const f of [
    service.checkPermissions,
    service.requestPermissions,
    service.getCurrentPosition,
    service.startWatch,
    service.stopWatch,
    ...Object.values(geo),
  ])
    f.mockReset();
  service.startWatch.mockResolvedValue(undefined);
  service.stopWatch.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe('watchLocation on the web (navigator.geolocation)', () => {
  it('starts one high-accuracy watch and forwards each position as a fix', () => {
    const nav = fakeNavigator();
    const fixes: LocationFix[] = [],
      errors: LocateError[] = [];
    watchLocation(
      f => fixes.push(f),
      e => errors.push(e),
    );
    expect(nav.geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(nav.geolocation.watchPosition.mock.calls[0]![2]).toEqual({ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
    nav.position();
    nav.position({ latitude: 25.04, longitude: 121.57, accuracy: 30, speed: 0.5, heading: 90 }, 0);
    expect(fixes).toEqual([expectedFix, { lat: 25.04, lon: 121.57, accuracy: 30, course: null, speed: 0.5 }]); // slow: no course; no timestamp: no takenAt
    expect(errors).toEqual([]);
  });
  it('maps the platform error codes (1 denied, 2 unavailable, 3 timeout) and keeps watching', () => {
    const nav = fakeNavigator();
    const errors: LocateError[] = [];
    watchLocation(
      () => {},
      e => errors.push(e),
    );
    nav.error(1, 'User denied Geolocation');
    nav.error(2, 'Position unavailable');
    nav.error(3, 'Timeout expired');
    expect(errors.map(e => [e.code, e.message])).toEqual([
      [1, 'User denied Geolocation'],
      [2, 'Position unavailable'],
      [3, 'Timeout expired'],
    ]);
    expect(errors.every(e => e instanceof LocateError)).toBe(true);
    expect(nav.geolocation.clearWatch).not.toHaveBeenCalled(); // the tracker decides what an error means
  });
  it('an error without a known code is read from its message', () => {
    const nav = fakeNavigator();
    const errors: LocateError[] = [];
    watchLocation(
      () => {},
      e => errors.push(e),
    );
    nav.error(0, 'permission denied by the user');
    nav.error(0, 'request timed out');
    nav.error(0, 'kCLErrorDomain');
    expect(errors.map(e => e.code)).toEqual([1, 3, 2]);
  });
  it('stop clears the watch; a position or error queued after stop is dropped; stopping twice is harmless', () => {
    const nav = fakeNavigator();
    const fixes: LocationFix[] = [],
      errors: LocateError[] = [];
    const stop = watchLocation(
      f => fixes.push(f),
      e => errors.push(e),
    );
    const [ok, err] = nav.geolocation.watchPosition.mock.calls[0]!;
    stop();
    expect(nav.geolocation.clearWatch).toHaveBeenCalledWith(7);
    ok({ coords, timestamp: 1000 } as unknown as GeolocationPosition); // already queued by the browser
    err?.({ code: 1, message: 'late' } as GeolocationPositionError);
    expect(() => stop()).not.toThrow();
    expect(nav.geolocation.clearWatch.mock.calls.every(([id]) => id === 7)).toBe(true);
    expect(fixes).toEqual([]);
    expect(errors).toEqual([]);
  });
  it('a watch the browser refuses to start reports unavailable (code 2) at once', () => {
    fakeNavigator({ throwOnWatch: true });
    const errors: LocateError[] = [];
    const stop = watchLocation(
      () => {},
      e => errors.push(e),
    );
    expect(errors.map(e => e.code)).toEqual([2]);
    expect(() => stop()).not.toThrow();
  });
  it('no geolocation at all: nothing starts and stop is a no-op', () => {
    fakeNavigator({ geolocation: false });
    const onFix = vi.fn(),
      onError = vi.fn();
    const stop = watchLocation(onFix, onError);
    stop();
    expect(onFix).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(locationSupported()).toBe(false);
  });
});

describe('watchLocation in the older Android shell (@capacitor/geolocation)', () => {
  beforeEach(() => {
    env.native = true;
    fakeNavigator({ geolocation: false });
  });
  it('starts one watch, forwards positions and maps errors from the callback', async () => {
    let cb: ((pos: unknown, err?: unknown) => void) | null = null;
    geo.watchPosition.mockImplementation(async (_o: unknown, fn: typeof cb) => {
      cb = fn;
      return 'w1';
    });
    const fixes: LocationFix[] = [],
      errors: LocateError[] = [];
    watchLocation(
      f => fixes.push(f),
      e => errors.push(e),
    );
    expect(geo.watchPosition).toHaveBeenCalledWith({ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }, expect.any(Function));
    await flush();
    cb!({ coords, timestamp: 1000 });
    cb!(null, { message: 'Location permission was denied' });
    cb!(null, { code: 3, message: 'Timeout' });
    cb!(null, new Error('Location services are not enabled'));
    expect(fixes).toEqual([expectedFix]);
    expect(errors.map(e => e.code)).toEqual([1, 3, 2]);
    expect(locationSupported()).toBe(true); // native counts as supported without navigator.geolocation
  });
  it('stop clears the watch by its id; a callback after stop is dropped', async () => {
    let cb: ((pos: unknown, err?: unknown) => void) | null = null;
    geo.watchPosition.mockImplementation(async (_o: unknown, fn: typeof cb) => {
      cb = fn;
      return 'w1';
    });
    const onFix = vi.fn(),
      onError = vi.fn();
    const stop = watchLocation(onFix, onError);
    await flush();
    stop();
    expect(geo.clearWatch).toHaveBeenCalledWith({ id: 'w1' });
    cb!({ coords, timestamp: 1000 });
    cb!(null, { code: 1, message: 'denied' });
    stop(); // twice: same id again, nothing thrown
    expect(geo.clearWatch.mock.calls.every(([a]) => (a as { id: string }).id === 'w1')).toBe(true);
    expect(onFix).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
  it('a stop before the watch id arrives still clears that watch when it does', async () => {
    let answer: (id: string) => void = () => {};
    geo.watchPosition.mockImplementation(() => new Promise<string>(r => (answer = r)));
    const stop = watchLocation(vi.fn(), vi.fn());
    stop();
    expect(geo.clearWatch).not.toHaveBeenCalled();
    answer('late');
    await flush();
    expect(geo.clearWatch).toHaveBeenCalledWith({ id: 'late' });
  });
  it('a watch that fails to start reports its code, unless already stopped', async () => {
    geo.watchPosition.mockRejectedValueOnce({ code: 1, message: 'denied' });
    const errors: LocateError[] = [];
    watchLocation(
      () => {},
      e => errors.push(e),
    );
    await flush();
    expect(errors.map(e => e.code)).toEqual([1]);

    geo.watchPosition.mockRejectedValueOnce(new Error('Location unavailable'));
    const onError = vi.fn();
    watchLocation(() => {}, onError)();
    await flush();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('watchLocation through the native TPBusLocation service', () => {
  beforeEach(() => {
    env.native = true;
    env.service = true;
    fakeNavigator({ geolocation: false });
  });
  it('adds the fix and error listeners, then starts the watch with the heading lease', async () => {
    const fixes: LocationFix[] = [],
      errors: LocateError[] = [];
    watchLocation(
      f => fixes.push(f),
      e => errors.push(e),
    );
    expect(hasNativeLocationService()).toBe(true);
    expect(service.startWatch).not.toHaveBeenCalled(); // only once both listeners are in place, so no first fix is missed
    await flush();
    expect(service.startWatch).toHaveBeenCalledWith({ heading: true });
    expect([service.count('fix'), service.count('error')]).toEqual([1, 1]);
    service.emit('fix', { lat: 25.03, lon: 121.56, accuracy: 12, course: 90, speed: 3, takenAt: 1000 });
    service.emit('fix', { lat: 25.03, lon: 121.56, accuracy: null, takenAt: 1500 });
    service.emit('error', { code: 2, message: 'Location unavailable' });
    service.emit('error', { code: 1, message: 'Location permission denied' });
    expect(fixes).toEqual([expectedFix, { lat: 25.03, lon: 121.56, accuracy: null, course: null, speed: null, takenAt: 1500 }]);
    expect(errors.map(e => [e.code, e.message])).toEqual([
      [2, 'Location unavailable'],
      [1, 'Location permission denied'],
    ]);
  });
  it('says when only an approximate location is allowed: on a fix, and when there is none', async () => {
    const fixes: LocationFix[] = [];
    watchLocation(
      f => fixes.push(f),
      () => {},
    );
    await flush();
    service.emit('fix', { lat: 25.03, lon: 121.56, accuracy: 2000, takenAt: 1000, approximate: true });
    service.emit('fix', { lat: 25.03, lon: 121.56, accuracy: 12, takenAt: 2000 });
    expect(fixes.map(f => f.approximate)).toEqual([true, undefined]);
    service.checkPermissions.mockResolvedValue({ location: 'granted' });
    service.getCurrentPosition.mockResolvedValueOnce({ lat: 25.03, lon: 121.56, accuracy: 2000, takenAt: 1000, approximate: true });
    await expect(locateOnce()).resolves.toMatchObject({ accuracy: 2000, approximate: true });
    service.getCurrentPosition.mockRejectedValueOnce(Object.assign(new Error('Location timed out'), { code: 'APPROXIMATE' }));
    const e = await locateOnce().catch((e: unknown) => e);
    expect(e).toMatchObject({ code: 3, approximate: true });
    expect(locateFailure(e)).toBe('approximate');
    expect(locateFailure(new LocateError(3, 'Location timed out'))).toBe('timeout'); // older builds send no code
  });
  it('a watch the service refuses (location off) reports unavailable', async () => {
    service.startWatch.mockRejectedValueOnce(new Error('Location unavailable'));
    const errors: LocateError[] = [];
    watchLocation(
      () => {},
      e => errors.push(e),
    );
    await flush();
    expect(errors.map(e => e.code)).toEqual([2]);
  });
  it('stop removes both listeners and releases the watch; later fixes and errors are dropped; stopping twice is harmless', async () => {
    const onFix = vi.fn(),
      onError = vi.fn();
    const stop = watchLocation(onFix, onError);
    await flush();
    stop();
    await flush();
    expect(service.stopWatch).toHaveBeenCalledTimes(1);
    expect(service.removed.sort()).toEqual(['error', 'fix']);
    expect([service.count('fix'), service.count('error')]).toEqual([0, 0]);
    service.emit('fix', { lat: 1, lon: 2, accuracy: 5 });
    service.emit('error', { code: 1, message: 'denied' });
    stop();
    await flush();
    expect(service.stopWatch).toHaveBeenCalledTimes(2); // the service's stopWatch is idempotent (LocationServicePlugin.stopWatch)
    expect(onFix).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
  it('a stop before the listeners are added removes them as they arrive and never starts the watch', async () => {
    service.autoResolveAdds = false;
    const onFix = vi.fn();
    const stop = watchLocation(onFix, vi.fn());
    stop();
    expect(service.stopWatch).toHaveBeenCalledTimes(1);
    for (const add of service.pendingAdds.splice(0)) add();
    await flush();
    expect(service.startWatch).not.toHaveBeenCalled();
    expect([service.count('fix'), service.count('error')]).toEqual([0, 0]);
    service.emit('fix', { lat: 1, lon: 2, accuracy: 5 });
    expect(onFix).not.toHaveBeenCalled();
  });
  it('a refusal that arrives after stop is not reported', async () => {
    let refuse: (e: unknown) => void = () => {};
    service.startWatch.mockImplementationOnce(() => new Promise((_r, j) => (refuse = j)));
    const onError = vi.fn();
    const stop = watchLocation(vi.fn(), onError);
    await flush();
    stop();
    refuse(new Error('Location unavailable'));
    await flush();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('watchNativeHeading', () => {
  it('is not available on the web or the older Android shell', () => {
    fakeNavigator();
    expect(watchNativeHeading(() => {})).toBeNull();
    env.native = true;
    expect(watchNativeHeading(() => {})).toBeNull();
  });
  it('forwards finite headings from the service until stopped; stopping twice is harmless', async () => {
    env.native = env.service = true;
    const seen: number[] = [];
    const stop = watchNativeHeading(d => seen.push(d))!;
    await flush();
    service.emit('heading', { deg: 12.5 });
    service.emit('heading', { deg: Number.NaN });
    service.emit('heading', { deg: '90' });
    service.emit('heading', {});
    service.emit('heading', { deg: 359 });
    stop();
    await flush();
    service.emit('heading', { deg: 45 });
    expect(seen).toEqual([12.5, 359]);
    expect(service.count('heading')).toBe(0);
    expect(() => stop()).not.toThrow();
    expect(service.startWatch).not.toHaveBeenCalled(); // headings ride on the location watch's lease
  });
  it('a stop before the listener is added removes it on arrival', async () => {
    env.native = env.service = true;
    service.autoResolveAdds = false;
    const seen: number[] = [];
    const stop = watchNativeHeading(d => seen.push(d))!;
    stop();
    service.pendingAdds.splice(0).forEach(add => add());
    await flush();
    expect(service.count('heading')).toBe(0);
    service.emit('heading', { deg: 10 });
    expect(seen).toEqual([]);
  });
});

describe('locationPermission / locationAlreadyGranted', () => {
  it('web: reads the Permissions API without prompting', async () => {
    for (const [state, perm, granted] of [
      ['granted', 'granted', true],
      ['denied', 'denied', false],
      ['prompt', 'prompt', false],
    ] as const) {
      const nav = fakeNavigator({ permission: state });
      expect(await locationPermission()).toBe(perm);
      expect(await locationAlreadyGranted()).toBe(granted);
      expect(nav.geolocation.getCurrentPosition).not.toHaveBeenCalled();
    }
  });
  it('web: no Permissions API is unknown (not granted); a failing query is unknown too', async () => {
    fakeNavigator({ permission: 'none' });
    expect(await locationPermission()).toBe('unknown');
    expect(await locationAlreadyGranted()).toBe(false);
    fakeNavigator({ permission: 'throws' });
    expect(await locationPermission()).toBe('unknown');
    expect(await locationAlreadyGranted()).toBe(false);
  });
  it('native service: granted, denied, and anything else (prompt, prompt-with-rationale) is prompt; never asks', async () => {
    env.native = env.service = true;
    fakeNavigator({ geolocation: false });
    for (const [state, perm, granted] of [
      ['granted', 'granted', true],
      ['denied', 'denied', false],
      ['prompt', 'prompt', false],
      ['prompt-with-rationale', 'prompt', false],
    ] as const) {
      service.checkPermissions.mockResolvedValue({ location: state });
      expect(await locationPermission()).toBe(perm);
      expect(await locationAlreadyGranted()).toBe(granted);
    }
    service.checkPermissions.mockRejectedValue(new Error('plugin gone'));
    expect(await locationPermission()).toBe('unknown');
    expect(await locationAlreadyGranted()).toBe(false);
    expect(service.requestPermissions).not.toHaveBeenCalled();
    expect(geo.checkPermissions).not.toHaveBeenCalled();
  });
  it('native service one-shot: a refusal carries the state after the request; on Android "Location unavailable" is location off', async () => {
    env.native = env.service = true;
    env.platform = 'android';
    fakeNavigator({ geolocation: false });
    service.checkPermissions.mockResolvedValue({ location: 'prompt' });
    service.requestPermissions.mockResolvedValue({ location: 'prompt' }); // one "Don't allow": Android can still ask
    await expect(locateOnce()).rejects.toMatchObject({ code: 1, permission: 'prompt' });
    service.requestPermissions.mockResolvedValue({ location: 'denied' });
    await expect(locateOnce()).rejects.toBeInstanceOf(NotAllowedError);
    await expect(locateOnce()).rejects.toMatchObject({ permission: 'denied' });
    service.checkPermissions.mockResolvedValue({ location: 'granted' });
    service.getCurrentPosition.mockRejectedValue(new Error('Location unavailable'));
    await expect(locateOnce()).rejects.toBeInstanceOf(LocationOffError);
    service.getCurrentPosition.mockRejectedValue(new Error('Location timed out'));
    await expect(locateOnce()).rejects.toMatchObject({ code: 3 });
    env.platform = 'ios';
    service.getCurrentPosition.mockRejectedValue(new Error('Location unavailable'));
    await expect(locateOnce()).rejects.not.toBeInstanceOf(LocationOffError);
  });
  it('iOS service one-shot: the text codes its plugin rejects with say denied or timed out, whatever the system message is', async () => {
    env.native = env.service = true;
    env.platform = 'ios';
    fakeNavigator({ geolocation: false });
    service.checkPermissions.mockResolvedValue({ location: 'granted' });
    // As Capacitor's iOS bridge hands them over: an Error with the plugin's code and CLError's localizedDescription copied on.
    const reject = (code: string, message: string) =>
      service.getCurrentPosition.mockRejectedValueOnce(Object.assign(new Error(''), { code, message, errorMessage: message }));
    for (const [code, message, failure] of [
      ['3', 'The operation couldn’t be completed. (kCLErrorDomain error 0.)', 'timeout'],
      ['3', '無法完成作業。（kCLErrorDomain錯誤0。）', 'timeout'],
      ['1', 'The operation couldn’t be completed. (kCLErrorDomain error 1.)', 'denied'],
    ] as const) {
      reject(code, message);
      const e = await locateOnce().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(LocateError);
      expect([(e as LocateError).code, locateFailure(e)]).toEqual([Number(code), failure]);
    }
    // Any other text code is not ours: the message decides, as before.
    reject('UNAVAILABLE', 'not available');
    await expect(locateOnce()).rejects.toMatchObject({ code: 2 });
  });
  it('iOS with Location Services off for the whole phone: off, not refused, wherever the plugin says it', async () => {
    env.native = env.service = true;
    env.platform = 'ios';
    fakeNavigator({ geolocation: false });
    const failure = async () => locateFailure(await locateOnce().catch((x: unknown) => x));
    for (const location of ['denied', 'prompt']) {
      service.checkPermissions.mockResolvedValue({ location, off: true });
      service.requestPermissions.mockResolvedValue({ location, off: true });
      expect([await locationPermission(), await locationAlreadyGranted(), await failure()]).toEqual(['off', false, 'off']);
    }
    // Switched off between the check and the one-shot: its own code, and a message that a page without the code reads as off too.
    service.checkPermissions.mockResolvedValue({ location: 'granted' });
    const message = 'Location services are not enabled';
    service.getCurrentPosition.mockRejectedValueOnce(Object.assign(new Error(''), { code: 'LOCATION_OFF', message }));
    expect(await failure()).toBe('off');
    service.getCurrentPosition.mockRejectedValueOnce(new Error(message));
    expect(await failure()).toBe('off');
    // The watch's error event keeps code 1 for older pages; this one reads `off` and does not take it for a refusal.
    const onError = vi.fn();
    watchLocation(vi.fn(), onError);
    await flush();
    service.emit('error', { code: 1, message, off: true });
    service.emit('error', { code: 1, message: 'denied' });
    expect(onError.mock.calls.map(([e]) => [e instanceof LocationOffError, e.code])).toEqual([
      [true, 2],
      [false, 1],
    ]);
    // An iPhone build that does not send `off` still reads as a refusal.
    service.checkPermissions.mockResolvedValue({ location: 'denied' });
    expect([await locationPermission(), await failure()]).toEqual(['denied', 'denied']);
  });
  it('older Android shell one-shot: the plugin codes for a refusal, a timeout and no position are read by their messages', async () => {
    env.native = true;
    fakeNavigator({ geolocation: false });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    geo.checkPermissions.mockResolvedValue({ location: 'granted' });
    for (const [code, message, failure] of [
      ['OS-PLUG-GLOC-0002', 'There was en error trying to obtain the location.', 'unavailable'],
      ['OS-PLUG-GLOC-0003', 'Location permission request was denied.', 'denied'],
      ['OS-PLUG-GLOC-0007', 'Location services are not enabled.', 'off'],
      ['OS-PLUG-GLOC-0010', 'Could not obtain location in time. Try with a higher timeout.', 'timeout'],
    ] as const) {
      geo.getCurrentPosition.mockRejectedValueOnce(Object.assign(new Error(message), { code }));
      expect(locateFailure(await locateOnce().catch((x: unknown) => x))).toBe(failure);
    }
  });
  it('web one-shot: the browser codes are kept', async () => {
    const nav = fakeNavigator();
    for (const [code, failure] of [
      [1, 'denied'],
      [2, 'unavailable'],
      [3, 'timeout'],
    ] as const) {
      nav.geolocation.getCurrentPosition.mockImplementationOnce((_ok, err) => err({ code, message: '' }));
      expect(locateFailure(await locateOnce().catch((x: unknown) => x))).toBe(failure);
    }
  });
  it('older Android shell: the Capacitor Geolocation state, mapped the same way', async () => {
    env.native = true;
    fakeNavigator({ geolocation: false });
    for (const [state, perm, granted] of [
      ['granted', 'granted', true],
      ['denied', 'denied', false],
      ['prompt-with-rationale', 'prompt', false],
    ] as const) {
      geo.checkPermissions.mockResolvedValue({ location: state });
      expect(await locationPermission()).toBe(perm);
      expect(await locationAlreadyGranted()).toBe(granted);
    }
    geo.checkPermissions.mockRejectedValue(new Error('x'));
    expect(await locationPermission()).toBe('unknown');
    expect(await locationAlreadyGranted()).toBe(false);
    expect(geo.requestPermissions).not.toHaveBeenCalled();
  });
});

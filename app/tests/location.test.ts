import { describe, it, expect, vi, beforeEach } from 'vitest';

const plugin = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  getCurrentPosition: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock('@capacitor/geolocation', () => ({ Geolocation: plugin }));
import { isLocationOff, locateOnce, LocateError, LocationOffError, NotAllowedError } from '../src/data/location';
import { locateFailure, refusedPermission } from '../src/ui/nearby';

const pos = { coords: { latitude: 25.03, longitude: 121.56, accuracy: 35 } };
beforeEach(() => {
  plugin.checkPermissions.mockReset();
  plugin.requestPermissions.mockReset();
  plugin.getCurrentPosition.mockReset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('native location (iOS app shell)', () => {
  it('uses the OS permission state: granted → one fix, no prompt', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'granted' });
    plugin.getCurrentPosition.mockResolvedValue(pos);
    expect(await locateOnce()).toEqual({ lat: 25.03, lon: 121.56, accuracy: 35, course: null, speed: null });
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });
  it('a quick fix takes a cached or coarse position; the default asks for a fresh precise one', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'granted' });
    plugin.getCurrentPosition.mockResolvedValue({ ...pos, timestamp: 1234 });
    expect((await locateOnce({ quick: true, timeoutMs: 3000 })).takenAt).toBe(1234);
    expect(plugin.getCurrentPosition).toHaveBeenLastCalledWith({ enableHighAccuracy: false, timeout: 3000, maximumAge: 60_000 });
    await locateOnce();
    expect(plugin.getCurrentPosition).toHaveBeenLastCalledWith({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
  });
  it('asks the OS when not yet decided, then locates', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'prompt' });
    plugin.requestPermissions.mockResolvedValue({ location: 'granted' });
    plugin.getCurrentPosition.mockResolvedValue(pos);
    await locateOnce();
    expect(plugin.requestPermissions).toHaveBeenCalledWith({ permissions: ['location'] });
  });
  it('a denied OS state (or a refused prompt) is code 1 and never starts a location request', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'denied' });
    await expect(locateOnce()).rejects.toMatchObject({ code: 1 });
    plugin.checkPermissions.mockResolvedValue({ location: 'prompt' });
    plugin.requestPermissions.mockResolvedValue({ location: 'denied' });
    await expect(locateOnce()).rejects.toBeInstanceOf(LocateError);
    expect(plugin.getCurrentPosition).not.toHaveBeenCalled();
  });
  it('a refusal carries the state after the request: Android can ask again (prompt-with-rationale) until it says denied', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'prompt-with-rationale' });
    plugin.requestPermissions.mockResolvedValue({ location: 'prompt-with-rationale' });
    const again = await locateOnce().catch((e: unknown) => e);
    expect(again).toBeInstanceOf(NotAllowedError);
    expect(again).toMatchObject({ code: 1, permission: 'prompt' });
    expect([locateFailure(again), refusedPermission(again)]).toEqual(['denied', 'prompt']);
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    plugin.requestPermissions.mockResolvedValue({ location: 'denied' });
    expect(refusedPermission(await locateOnce().catch((e: unknown) => e))).toBe('denied');
    expect(refusedPermission(new LocateError(1, 'x'))).toBeUndefined();
  });
  it('location services switched off is its own failure, off (code 2 for code readers)', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'granted' });
    for (const err of [
      Object.assign(new Error('Location services are not enabled.'), { code: 'OS-PLUG-GLOC-0007' }),
      Object.assign(new Error('Request to enable location was denied.'), { code: 'OS-PLUG-GLOC-0009' }),
      { message: 'Unable to retrieve location because device has both Network and Location turned off.', code: 'OS-PLUG-GLOC-0017' },
    ]) {
      plugin.getCurrentPosition.mockRejectedValueOnce(err);
      const e = await locateOnce().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(LocationOffError);
      expect([(e as LocateError).code, locateFailure(e)]).toEqual([2, 'off']);
    }
    plugin.getCurrentPosition.mockRejectedValueOnce(Object.assign(new Error('There was en error'), { code: 'OS-PLUG-GLOC-0002' }));
    expect(locateFailure(await locateOnce().catch((x: unknown) => x))).toBe('unavailable');
    // The Android TPBusLocation one-shot says "Location unavailable" when no provider is on; read so only for that plugin.
    expect(isLocationOff(new Error('Location unavailable'), true)).toBe(true);
    expect(isLocationOff(new Error('Location unavailable'))).toBe(false);
  });
  it('maps plugin failures to timeout / unavailable codes and drops a missing accuracy', async () => {
    plugin.checkPermissions.mockResolvedValue({ location: 'granted' });
    plugin.getCurrentPosition.mockRejectedValue(new Error('Timeout expired'));
    await expect(locateOnce()).rejects.toMatchObject({ code: 3 });
    plugin.getCurrentPosition.mockRejectedValue(new Error('Location provider failed'));
    await expect(locateOnce()).rejects.toMatchObject({ code: 2 });
    plugin.getCurrentPosition.mockResolvedValue({ coords: { latitude: 1, longitude: 2 } });
    expect((await locateOnce()).accuracy).toBeNull();
  });
});

describe('GPS course', () => {
  const fix = async (c: object) => {
    plugin.checkPermissions.mockResolvedValue({ location: 'granted' });
    plugin.getCurrentPosition.mockResolvedValue({ coords: { latitude: 1, longitude: 2, ...c } });
    return locateOnce();
  };
  it('reports the direction of travel only when moving at least 2 m/s', async () => {
    expect((await fix({ speed: 8, heading: 90 })).course).toBe(90);
    expect((await fix({ speed: 1, heading: 90 })).course).toBeNull();
    expect((await fix({ speed: 0, heading: 90 })).course).toBeNull();
  });
  it('ignores a missing or invalid course', async () => {
    expect((await fix({ speed: 8, heading: null })).course).toBeNull();
    expect((await fix({ speed: 8, heading: -1 })).course).toBeNull();
    expect((await fix({ speed: null, heading: 90 })).course).toBeNull();
  });
});

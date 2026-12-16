import { afterEach, describe, expect, it, vi } from 'vitest';

const openSettings = vi.fn((_o: { reason: string }) => Promise.resolve());
const env = { platform: 'android' };
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.platform !== 'web', getPlatform: () => env.platform, isPluginAvailable: () => true },
  registerPlugin: () => ({ openSettings }),
}));
const { openLocationSettings } = await import('../src/platform/ride-reminder');

describe('openLocationSettings', () => {
  afterEach(() => {
    openSettings.mockClear();
    vi.unstubAllGlobals();
  });
  it('Android goes through the RideReminder plugin: device location settings when off, else this app', () => {
    env.platform = 'android';
    openLocationSettings(true);
    openLocationSettings();
    expect(openSettings.mock.calls.map(c => c[0])).toEqual([{ reason: 'location-disabled' }, { reason: 'permission-location' }]);
  });
  it('iOS opens this app’s Settings page through app-settings:', () => {
    env.platform = 'ios';
    const loc = { href: '' };
    vi.stubGlobal('location', loc);
    openLocationSettings(true);
    expect(loc.href).toBe('app-settings:');
    expect(openSettings).not.toHaveBeenCalled();
  });
});

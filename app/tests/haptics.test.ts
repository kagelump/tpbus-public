import { afterEach, describe, expect, it, vi } from 'vitest';

const impact = vi.fn(() => Promise.resolve());
const vibrate = vi.fn(() => Promise.resolve());
const env = { native: false, plugin: false };
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native, isPluginAvailable: (n: string) => env.plugin && n === 'Haptics' },
  registerPlugin: () => ({ impact, vibrate }),
}));
const { buzz, haptic, resetHapticsForTest } = await import('../src/ui/haptics');

describe('key haptics', () => {
  afterEach(() => {
    impact.mockClear();
    resetHapticsForTest();
  });
  it('taps lightly in a native binary that has the plugin', () => {
    env.native = true;
    env.plugin = true;
    haptic();
    expect(impact).toHaveBeenCalledWith({ style: 'LIGHT' });
  });
  it('does nothing on the web or in a binary without the plugin (an OTA bundle on 1.1.0)', () => {
    env.native = true;
    env.plugin = false;
    haptic();
    env.native = false;
    env.plugin = true;
    resetHapticsForTest();
    haptic();
    expect(impact).not.toHaveBeenCalled();
  });
  it('a buzz is one vibration', () => {
    env.native = true;
    env.plugin = true;
    buzz();
    expect(vibrate).toHaveBeenCalledWith({ duration: 600 });
  });
  it('never throws when the native call fails', async () => {
    env.native = true;
    env.plugin = true;
    impact.mockImplementationOnce(() => Promise.reject(new Error('no engine')));
    expect(() => haptic()).not.toThrow();
    await Promise.resolve();
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import {
  aboutNative,
  menuStep,
  toggledSetting,
  otherChannel,
  otherLabsTab,
  SettingsController,
  themeChoice,
  versionTap,
  type SettingsControllerDeps,
  type UpdateChannel,
} from '../src/features/settings';

// features/settings' model and controller (Phase 2 step 2.1a), in Node: they must not need a DOM.

describe('settings model', () => {
  it('seven version taps within four seconds switch the channel and clear the taps', () => {
    let taps: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = versionTap(taps, 1000 + i * 500);
      expect(r.switchChannel).toBe(false);
      taps = r.taps;
    }
    expect(versionTap(taps, 4000)).toEqual({ taps: [], switchChannel: true });
  });

  it('taps older than the window drop out', () => {
    const r = versionTap([0, 100, 200, 300, 400, 500], 4100); // 0 and 100 are 4000 ms or more before
    expect(r).toEqual({ taps: [200, 300, 400, 500, 4100], switchChannel: false });
  });

  it('channels, tabs, theme choices and the native line', () => {
    expect(otherChannel('beta')).toBe('production');
    expect(otherChannel('production')).toBe('beta');
    expect(otherLabsTab('features')).toBe('debug');
    expect(otherLabsTab('debug')).toBe('features');
    expect(themeChoice('maptheme', 'radio', 'grey')).toEqual({ key: 'mapTheme', value: 'grey' });
    expect(themeChoice('stoptheme', 'radio', 'classic')).toEqual({ key: 'stopTheme', value: 'classic' });
    expect(themeChoice('maptheme', 'checkbox', 'grey')).toBeNull();
    expect(themeChoice('maptheme', 'radio', 'neon')).toBeNull();
    expect(aboutNative('1.2.0', 'ios')).toEqual({ platform: 'ios', version: '1.2.0' });
    expect(aboutNative('1.2.0', 'web')).toBeNull();
    expect(aboutNative(null, 'android')).toBeNull();
  });
});

function controller(over: Partial<SettingsControllerDeps> = {}) {
  let channel: UpdateChannel = 'production',
    now = 0;
  const calls: string[] = [];
  const deps: SettingsControllerDeps = {
    loadPlatforms: async () => (calls.push('platforms'), { snapshot: '2026-12-01' } as never),
    nativeVersion: async () => (calls.push('native'), '1.1.3'),
    platform: () => (calls.push('platform'), 'android'),
    channel: { get: () => channel, set: c => (calls.push(`channel:${c}`), (channel = c)) },
    setTheme: (k, v) => calls.push(`${k}=${v}`),
    now: () => now,
    ...over,
  };
  return { ctl: new SettingsController(deps), calls, tick: (ms: number) => (now += ms), channel: () => channel };
}

describe('SettingsController', () => {
  it('loads About: platform data first, then the native version, each published as it lands', async () => {
    const { ctl, calls } = controller();
    const seen: unknown[] = [];
    ctl.about.subscribe(v => seen.push(v));
    await ctl.loadAbout();
    expect(calls).toEqual(['platforms', 'native', 'platform']); // the platform is read after the version, as before
    expect(seen).toEqual([
      { platforms: { snapshot: '2026-12-01' }, native: null },
      { platforms: { snapshot: '2026-12-01' }, native: { platform: 'android', version: '1.1.3' } },
    ]);
  });

  it('the seventh version tap switches the channel, both ways', () => {
    const { ctl, calls, tick, channel } = controller();
    const tap = () => (tick(300), ctl.tapVersion());
    for (let i = 0; i < 6; i++) expect(tap()).toBe(false);
    expect(tap()).toBe(true);
    expect(channel()).toBe('beta');
    expect(ctl.channel).toBe('beta');
    for (let i = 0; i < 6; i++) tap();
    expect(tap()).toBe(true);
    expect(calls).toEqual(['channel:beta', 'channel:production']);
  });

  it('saves only theme radios', () => {
    const { ctl, calls } = controller();
    expect(ctl.chooseTheme('stoptheme', 'radio', 'grey')).toBe(true);
    expect(ctl.chooseTheme('stoptheme', 'text', 'grey')).toBe(false);
    expect(calls).toEqual(['stopTheme=grey']);
  });
});

describe('menu rules', () => {
  it('arrow keys wrap through the items; other keys move nothing', () => {
    expect(menuStep(0, 4, 'ArrowDown')).toBe(1);
    expect(menuStep(3, 4, 'ArrowDown')).toBe(0);
    expect(menuStep(0, 4, 'ArrowUp')).toBe(3);
    expect(menuStep(-1, 4, 'ArrowDown')).toBe(0); // focus outside the items: the first
    expect(menuStep(-1, 4, 'ArrowUp')).toBe(2); // as before (the old index arithmetic)
    expect(menuStep(1, 4, 'Enter')).toBeNull();
    expect(menuStep(0, 0, 'ArrowDown')).toBeNull();
  });

  it('switches flip their setting; 3D buses wait for live buses', () => {
    const s = { ...DEFAULT_SETTINGS, keypadSide: 'right' as const, showBuses: false, bus3d: false };
    expect(toggledSetting('keypadSide', s)).toBe('left');
    expect(toggledSetting('keypadSide', { ...s, keypadSide: 'left' })).toBe('right');
    expect(toggledSetting('showSideTabs', s)).toBe(!s.showSideTabs);
    expect(toggledSetting('showBuses', s)).toBe(true);
    expect(toggledSetting('lowPowerRide', s)).toBe(!s.lowPowerRide);
    expect(toggledSetting('bus3d', s)).toBeUndefined();
    expect(toggledSetting('bus3d', { ...s, showBuses: true })).toBe(true);
  });
});

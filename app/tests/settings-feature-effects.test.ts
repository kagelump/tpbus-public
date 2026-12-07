import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import { BOOT_EFFECTS, settingEffects, type SettingEffect } from '../src/features/settings/effects';

// features/settings/effects (Phase 2 step 2.1b): each menu toggle's setting runs only what it drives.
const base: Settings = { ...DEFAULT_SETTINGS };
const flip = <K extends keyof Settings>(k: K, v: Settings[K]) => settingEffects({ ...base, [k]: v }, base);

describe('settingEffects', () => {
  it('each toggle runs its own effects, in the boot order', () => {
    expect(flip('keypadSide', base.keypadSide === 'right' ? 'left' : 'right')).toEqual(['keypadSide']);
    expect(flip('showSideTabs', !base.showSideTabs)).toEqual(['sideTabs', 'cardArea']);
    expect(flip('showBuses', !base.showBuses)).toEqual(['busesButtons', 'busLook', 'liveBuses', 'cardArea']);
    expect(flip('bus3d', !base.bus3d)).toEqual(['busLook']);
    expect(flip('lowPowerRide', !base.lowPowerRide)).toEqual(['labSwitches']);
  });

  it('themes, map3d and an unchanged write run nothing here', () => {
    expect(flip('mapTheme', base.mapTheme === 'grey' ? 'sage' : 'grey')).toEqual([]);
    expect(flip('stopTheme', base.stopTheme === 'grey' ? 'sage' : 'grey')).toEqual([]);
    expect(flip('map3d', !base.map3d)).toEqual([]);
    expect(settingEffects(base, base)).toEqual([]);
  });

  it('each effect a toggle runs keeps its place in the boot order', () => {
    for (const k of ['keypadSide', 'showSideTabs', 'showBuses', 'bus3d', 'lowPowerRide'] as const) {
      const e: SettingEffect[] = flip(
        k,
        (typeof base[k] === 'boolean' ? !base[k] : base[k] === 'right' ? 'left' : 'right') as never,
      ).filter(x => x !== 'labSwitches');
      expect(e).toEqual(BOOT_EFFECTS.filter(b => e.includes(b)));
    }
  });
});

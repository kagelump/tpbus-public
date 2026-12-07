// features/settings/model: the pure rules behind the ⋯ menu's dialogs (Experiments, Map colours, About). No DOM, no ports.

import type { Settings } from '../../core/settings';
import { isThemeId, type ThemeId } from '../../core/theme';

/** The update channel this device follows (ota.ts's `OtaChannel`, by shape: features do not import the OTA runtime). */
export type UpdateChannel = 'production' | 'beta';
export const otherChannel = (c: UpdateChannel): UpdateChannel => (c === 'beta' ? 'production' : 'beta');

/** Seven taps on About's version line within four seconds switch the update channel (kept on the device only). */
export const VERSION_TAPS = 7;
export const VERSION_TAP_WINDOW_MS = 4000;

/** One tap on the version line: the taps still in the window, and whether this one completes the gesture (which clears them). */
export function versionTap(taps: readonly number[], now: number): { taps: number[]; switchChannel: boolean } {
  const kept = [...taps.filter(t => now - t < VERSION_TAP_WINDOW_MS), now];
  return kept.length >= VERSION_TAPS ? { taps: [], switchChannel: true } : { taps: kept, switchChannel: false };
}

/** The Experiments dialog's tabs (the Debug tab shows only in dev and debug builds). */
export type LabsTab = 'features' | 'debug';
export const LABS_TABS: readonly LabsTab[] = ['features', 'debug'];
/** Left or Right on the tab row: there are two tabs, so either arrow moves to the other one. */
export const otherLabsTab = (t: LabsTab): LabsTab => (t === 'features' ? 'debug' : 'features');

/** A Map colours radio change as a setting, or null for anything else in the dialog. */
export function themeChoice(name: string, type: string, value: string): { key: 'mapTheme' | 'stopTheme'; value: ThemeId } | null {
  if (type !== 'radio' || !isThemeId(value)) return null;
  return { key: name === 'maptheme' ? 'mapTheme' : 'stopTheme', value };
}

/** The native shell About names, from its version and the platform; null on the web or without a version. */
export function aboutNative(version: string | null, platform: string): { platform: 'ios' | 'android'; version: string } | null {
  return version && (platform === 'ios' || platform === 'android') ? { platform, version } : null;
}

/** Arrow keys in the open ⋯ menu move between its items, wrapping; any other key moves nothing (null). */
export function menuStep(index: number, count: number, key: string): number | null {
  if (!count) return null;
  if (key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowUp') return (index - 1 + count) % count;
  return null;
}

/** The ⋯ menu's switches, each by the setting it flips. */
export type MenuToggle = 'keypadSide' | 'showSideTabs' | 'showBuses' | 'lowPowerRide' | 'bus3d';

/**
 * A menu switch's next value, or undefined when it cannot change now: 3D buses are greyed out until live buses are on. Low-power follow
 * takes effect on the next ride (⋯ is hidden while riding).
 */
export function toggledSetting(key: MenuToggle, s: Readonly<Pick<Settings, MenuToggle>>): Settings[MenuToggle] | undefined {
  if (key === 'keypadSide') return s.keypadSide === 'right' ? 'left' : 'right';
  if (key === 'bus3d' && !s.showBuses) return undefined;
  return !s[key];
}

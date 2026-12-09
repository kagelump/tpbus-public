// features/settings/effects: which of the menu toggles' effects a settings change runs (Phase 2 step 2.1b). Pure: bootstrap.ts maps each
// effect to its function. Before 2.1b any of the five toggles re-ran all of them (`applySettings`); boot still runs them all, in
// BOOT_EFFECTS' order.

import type { Settings } from '../../core/settings';

export type SettingEffect =
  /** The keypad side button's label and the route keypad. */
  | 'keypadSide'
  /** The basemap themes for the map and stop views. */
  | 'themes'
  /** The stop sheet's side tabs on or off, and their switch. */
  | 'sideTabs'
  /** The live-bus switch and the ⋯ button's live marker. */
  | 'busesButtons'
  /** The Experiments switches' text and states, and the buses' 3D models. */
  | 'busLook'
  /** Only the Experiments switches' text and states. */
  | 'labSwitches'
  /** The predicted signals and, on a real change, the live-bus fleet. */
  | 'liveBuses'
  /** The stop sheet's card area, which grows or shrinks with the side buttons. */
  | 'cardArea';

/** Boot applies every setting once, in this order (the old `applySettings` body). */
export const BOOT_EFFECTS: readonly SettingEffect[] = [
  'keypadSide',
  'themes',
  'sideTabs',
  'busesButtons',
  'busLook',
  'liveBuses',
  'cardArea',
];

/**
 * The effects one settings change runs, in order. The themes are left out: a separate subscription recolours the map on a theme
 * change. `map3d` drives nothing here (it steers the next ◎), and `lowPowerRide` is read when a ride starts, so only its switch repaints.
 */
export function settingEffects(now: Readonly<Settings>, prev: Readonly<Settings>): SettingEffect[] {
  const out: SettingEffect[] = [];
  if (now.keypadSide !== prev.keypadSide) out.push('keypadSide');
  if (now.showSideTabs !== prev.showSideTabs) out.push('sideTabs', 'cardArea');
  if (now.showBuses !== prev.showBuses) out.push('busesButtons', 'busLook', 'liveBuses', 'cardArea');
  if (now.bus3d !== prev.bus3d) out.push('busLook');
  if (now.lowPowerRide !== prev.lowPowerRide) out.push('labSwitches');
  return out.filter((e, i) => out.indexOf(e) === i);
}

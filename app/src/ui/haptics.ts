// A light haptic tap for key presses (the bus route keypad), as the system keyboard gives one. Native only, and only in a binary
// that carries the Haptics plugin (@capacitor/haptics, from the store release after 1.1.0): an older binary, the web app and desktop do
// nothing, so this ships safely over the air ahead of the binary.
import { Capacitor, registerPlugin } from '@capacitor/core';

interface HapticsPlugin {
  impact(options: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }): Promise<void>;
  vibrate(options: { duration: number }): Promise<void>;
}

let plugin: HapticsPlugin | null | undefined;
function hapticsPlugin(): HapticsPlugin | null {
  if (plugin !== undefined) return plugin;
  try {
    plugin = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Haptics') ? registerPlugin<HapticsPlugin>('Haptics') : null;
  } catch {
    plugin = null;
  }
  return plugin;
}

/** One light tap. Never waits and never throws: a key press must not depend on it. */
export function haptic(): void {
  const p = hapticsPlugin();
  if (p) void p.impact({ style: 'LIGHT' }).catch(() => {});
}

/** One vibration to be noticed by, for something the rider must act on now. */
export function buzz(): void {
  const p = hapticsPlugin();
  if (p) void p.vibrate({ duration: 600 }).catch(() => {});
}

/** Tests only: forget the cached plugin lookup. */
export function resetHapticsForTest(): void {
  plugin = undefined;
}

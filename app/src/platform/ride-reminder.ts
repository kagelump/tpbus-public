// The native get-off reminder's bridge (the `RideReminder` Capacitor plugin), moved from ui/ride-reminder.ts in refactor step 5.3.
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { RideReminderBridge } from '../core/ride-reminder';

/** Every native build with the plugin offers the reminder; `ReminderSession.connect` still requires the bridge's capabilities. */
export function nativeRideReminder(): RideReminderBridge | undefined {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('RideReminder')
    ? registerPlugin<RideReminderBridge>('RideReminder')
    : undefined;
}

/** Open Settings where location can be fixed. Android goes through the plugin's openSettings: the device's location settings when
 *  location is `off`, else this app's page. iOS gets this app's page from `app-settings:` (Capacitor hands the URL to iOS). */
export function openLocationSettings(off = false): void {
  const bridge = Capacitor.getPlatform() === 'android' ? nativeRideReminder() : undefined;
  if (bridge) void bridge.openSettings({ reason: off ? 'location-disabled' : 'permission-location' }).catch(() => {});
  else location.href = 'app-settings:';
}

// The native get-off reminder's bridge (the `RideReminder` Capacitor plugin), moved from ui/ride-reminder.ts in refactor step 5.3.
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { RideReminderBridge } from '../core/ride-reminder';

/** Every native build with the plugin offers the reminder; `ReminderSession.connect` still requires the bridge's capabilities. */
export function nativeRideReminder(): RideReminderBridge | undefined {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('RideReminder')
    ? registerPlugin<RideReminderBridge>('RideReminder')
    : undefined;
}

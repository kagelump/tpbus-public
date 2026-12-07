// Cause lists shared by the analytics and observability ports, which never import each other.

/** A list of end reasons, outcomes or causes. It must end in `other`, where values this bundle does not know are counted. */
export type OpenList = readonly [...string[], 'other'];

/**
 * Why a reminder request failed, as a bounded class of RideReason or of a native rejection code: a refused arm
 * (`reminder_start_failed`), a reminder that ended in failure, or a failed reminder call such as opening settings (`reminder_failed`).
 */
export const reminderCauses = [
  'permission',
  'notification',
  'location_off',
  'destination',
  'route_unsupported',
  'service_data',
  'tracking',
  'conflict',
  'interrupted',
  'settings',
  'platform',
  'other',
] as const satisfies OpenList;

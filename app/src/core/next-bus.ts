import { tr, type Lang } from './i18n';

/** The equipment words of the next-bus line, each with the ' · ' before it (Chinese, English): the route sheet shows them as marks. */
export const LOW_FLOOR = [' · 低地板', ' · Low-floor'] as const;
export const LIFT_RAMP = [' · 斜坡或升降設備', ' · Ramp or lift'] as const;

/**
 * How far off the next bus is, in the words shown beside it on the map and in the stop list, then `crowd` (core/crowding
 * `crowdingText`, when reported), then what the bus itself offers: "low-floor" when its own GPS report says it is one, and "ramp or
 * lift" when the city's vehicle registry lists a lift or ramp on it. What a rider acts on comes first. Only equipment that is there is
 * named: whether a rider can board also depends on the stop (kerb height, parked cars) and on the equipment working, so an ordinary,
 * unlisted or unreported bus adds nothing rather than a "not accessible" claim.
 */
export function nextBusText(
  { stopsAway, distanceM, lowFloor, liftRamp }: { stopsAway: number; distanceM: number; lowFloor?: boolean; liftRamp?: boolean },
  lang: Lang,
  crowd = '',
): string {
  const kind = (crowd && ` · ${crowd}`) + (lowFloor ? tr(lang, ...LOW_FLOOR) : '') + (liftRamp ? tr(lang, ...LIFT_RAMP) : '');
  if (stopsAway === 0) return tr(lang, '進站中', 'At the stop') + kind;
  const far = distanceM < 950 ? `${Math.max(10, Math.round(distanceM / 10) * 10)} m` : `${(distanceM / 1000).toFixed(1)} km`;
  return tr(lang, `${stopsAway} 站 · ${far}`, `${stopsAway} stop${stopsAway === 1 ? '' : 's'} · ${far}`) + kind;
}

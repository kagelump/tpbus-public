import { tr, type Lang } from './i18n';

/**
 * How far off the next bus is, in the words shown beside it on the map and in the stop list, then what the bus itself offers: "low-floor"
 * when its own GPS report says it is one, and "wheelchair access" when the city's vehicle registry lists a lift or ramp on it. Only
 * equipment that is there is named: whether a rider can board also depends on the stop (kerb height, parked cars) and on the equipment
 * working, so an ordinary, unlisted or unreported bus adds nothing rather than a "not accessible" claim.
 */
export function nextBusText(
  { stopsAway, distanceM, lowFloor, liftRamp }: { stopsAway: number; distanceM: number; lowFloor?: boolean; liftRamp?: boolean },
  lang: Lang,
): string {
  const kind =
    (lowFloor ? tr(lang, ' · 低地板', ' · Low-floor') : '') + (liftRamp ? tr(lang, ' · 可輪椅上下', ' · Wheelchair access') : '');
  if (stopsAway === 0) return tr(lang, '進站中', 'At the stop') + kind;
  const far = distanceM < 950 ? `${Math.max(10, Math.round(distanceM / 10) * 10)} m` : `${(distanceM / 1000).toFixed(1)} km`;
  return tr(lang, `${stopsAway} 站 · ${far}`, `${stopsAway} stop${stopsAway === 1 ? '' : 's'} · ${far}`) + kind;
}

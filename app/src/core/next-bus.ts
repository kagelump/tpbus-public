import { tr, type Lang } from './i18n';

/**
 * How far off the next bus is, in the words shown beside it on the map and in the stop list, and "low-floor" when its own GPS report says it
 * is one. Only the vehicle is described: whether a rider can board level also depends on the stop (kerb height, parked cars), so an
 * ordinary or unreported bus adds nothing rather than a "not accessible" claim.
 */
export function nextBusText(
  { stopsAway, distanceM, lowFloor }: { stopsAway: number; distanceM: number; lowFloor?: boolean },
  lang: Lang,
): string {
  const kind = lowFloor ? tr(lang, ' · 低地板', ' · Low-floor') : '';
  if (stopsAway === 0) return tr(lang, '進站中', 'At the stop') + kind;
  const far = distanceM < 950 ? `${Math.max(10, Math.round(distanceM / 10) * 10)} m` : `${(distanceM / 1000).toFixed(1)} km`;
  return tr(lang, `${stopsAway} 站 · ${far}`, `${stopsAway} stop${stopsAway === 1 ? '' : 's'} · ${far}`) + kind;
}

import { tr, type Lang } from './i18n';

/** How far off the next bus is, in the words shown beside it on the map and in the stop list. */
export function nextBusText({ stopsAway, distanceM }: { stopsAway: number; distanceM: number }, lang: Lang): string {
  if (stopsAway === 0) return tr(lang, '進站中', 'At the stop');
  const far = distanceM < 950 ? `${Math.max(10, Math.round(distanceM / 10) * 10)} m` : `${(distanceM / 1000).toFixed(1)} km`;
  return tr(lang, `${stopsAway} 站 · ${far}`, `${stopsAway} stop${stopsAway === 1 ? '' : 's'} · ${far}`);
}

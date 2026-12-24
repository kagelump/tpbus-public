// Which side of the road a boarding stop is, for a line of its own under the stop's name. Not in core/label.ts, which the launch script holds.
import { englishName, tr, type Lang } from './i18n';
import { COMPASS } from './label';
import { isPassBy } from './pass-by';
import type { Id, StaticIndex } from './types';

/** A bus ride as the planner makes it; `boarding` counts every stop of the direction, those it only passes too. */
interface Ride {
  routeId: Id;
  direction: 0 | 1;
  boarding: number;
  from: { locationId: Id };
}

/** 「往東 · 下一站 仁愛大安路口」 / "Eastbound · next stop Ren'ai Da'an": the ride's own next stop; empty when there is none. */
export function sideText(index: Partial<StaticIndex>, ride: Ride, lang: Lang): string {
  const stops = index.sequences?.[`${ride.routeId}:${ride.direction}`]?.filter(s => !!s),
    next = stops?.find((s, i) => i > ride.boarding && !isPassBy(s));
  if (!next) return '';
  const zh = next.name,
    en = englishName(next.nameEn ?? (next.locationId ? index.locations?.[next.locationId]?.nameEn : undefined));
  const name = ((lang === 'en' && en) || zh).replace(/\(.*?\)/g, '').trim() || zh;
  const way = COMPASS[index.locations?.[ride.from.locationId]?.bearing ?? ''];
  return way ? tr(lang, `往${way[0]} · 下一站 ${name}`, `${way[1]} · next stop ${name}`) : tr(lang, `下一站 ${name}`, `Next stop ${name}`);
}

// Its own file, not core/label.ts: that one is in the start-up script and only the planner and a started trip need this.
import type { Direction, Id, StaticIndex } from './types';
import { type Lang, englishName, tr } from './i18n';
import { COMPASS } from './label';
import { isPassBy } from './pass-by';

/** The ride a side is named for: its route, and where it is boarded. */
export interface SideRide {
  routeId: Id;
  direction: Direction;
  /** The boarding's place in the route's sequence: which visit, when the route comes by the stop twice. */
  boarding: number;
  from: { locationId: Id };
}

const short = (name: string): string => name.replace(/\(.*?\)/g, '').trim();

/**
 * The side of the road a bus is boarded on, in words: the way its buses go and this bus's own next stop. (The stop page names the next
 * stop of most of a side's buses, which need not be this one's.) '' when it has none.
 */
export function sideText(index: Partial<StaticIndex>, ride: SideRide, lang: Lang): string {
  const seq = index.sequences?.[`${ride.routeId}:${ride.direction}`] ?? [];
  let at = -1;
  seq.forEach((v, i) => {
    if (v.locationId === ride.from.locationId && (at < 0 || Math.abs(i - ride.boarding) < Math.abs(at - ride.boarding))) at = i;
  });
  const next = at < 0 ? undefined : seq.find((v, i) => i > at && !isPassBy(v));
  if (!next) return '';
  const en = lang === 'en' ? englishName(next.nameEn ?? (next.locationId ? index.locations?.[next.locationId]?.nameEn : undefined)) : null;
  const name = short(en || next.name) || next.name;
  const way = COMPASS[index.locations?.[ride.from.locationId]?.bearing ?? ''];
  return way ? tr(lang, `往${way[0]} · 下一站 ${name}`, `${way[1]} · next stop ${name}`) : tr(lang, `下一站 ${name}`, `Next stop ${name}`);
}

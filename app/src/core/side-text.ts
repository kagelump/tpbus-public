// Which side of the road a boarding stop is, for a line of its own under the stop's name. Not in core/label.ts, which the launch script holds.
import { tr, type Lang } from './i18n';
import { COMPASS, directionPhrase, nextStopLabel } from './label';
import type { StaticIndex } from './types';

/** 「往東 · 下一站 仁愛大安路口」 / "Eastbound to Ren'ai Da'an"; empty where every route ends, or nothing is known. */
export function sideText(index: Partial<StaticIndex>, locationId: string, lang: Lang): string {
  if (!index.visitsByLocation || !index.sequences || !index.locations) return '';
  const lab = nextStopLabel(index as StaticIndex, locationId);
  const name = lang === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
  if (!name) return '';
  const bearing = index.locations[locationId]?.bearing;
  const way = bearing ? COMPASS[bearing] : undefined;
  return tr(lang, `${way ? `往${way[0]} · ` : ''}下一站 ${name}`, directionPhrase(name, lab, lang, bearing));
}

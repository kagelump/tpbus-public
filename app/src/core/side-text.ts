// Its own file, not core/label.ts: that one is in the start-up script and only the planner and a started trip need this.
import type { StaticIndex } from './types';
import { type Lang, tr } from './i18n';
import { COMPASS, nextStopLabel } from './label';

/** A boarding side in words: the way its buses go and the next stop of most of them (core/label, as on the stop page). '' if unknown. */
export function sideText(index: Partial<StaticIndex>, locationId: string, lang: Lang): string {
  if (!index.visitsByLocation || !index.sequences || !index.locations) return '';
  const lab = nextStopLabel(index as StaticIndex, locationId);
  const next = lang === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
  if (!next) return '';
  const way = COMPASS[index.locations[locationId]?.bearing ?? ''];
  return way ? tr(lang, `往${way[0]} · 下一站 ${next}`, `${way[1]} to ${next}`) : tr(lang, `下一站 ${next}`, `to ${next}`);
}

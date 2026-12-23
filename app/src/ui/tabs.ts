// Pure renderer for the boarding-side selector. This is a labelled pressed-button group rather
// than a partial tablist: every side is an ordinary button in the tab order, the selected side is
// exposed with aria-pressed, and the visible/accessible name carries the ETA or source status.
import type { ArrivalsResult, Place, StaticIndex } from '../core/types';
import { nextStopLabel, directionPhrase } from '../core/label';
import { tierSuffix, type EtaLabel } from '../core/status';
import { palOf } from '../core/theme';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { esc, timeHtml } from './cards';
import { homeEtas } from './home-sheet';

export interface TabBest {
  route: string;
  eta: string;
  sortKey: number;
  /** The soonest row's label (its time and tier mark). */
  label: EtaLabel;
}

export function tabBest(place: Place, locationId: string, result: ArrivalsResult | null, now: number, lang: Lang): TabBest | null {
  // The home row's lead bus (ui/home-sheet homeEtas), so a tab and its row agree; a side with nothing timed has no label.
  const h = homeEtas(locationId, result, now, lang, 1)?.[0],
    best = h?.label;
  if (!best) return null;
  return {
    route: h!.route,
    eta: `${best.text}${tierSuffix(best.tier, lang, best.pending)}`,
    sortKey: best.sortKey,
    label: best,
  };
}

export function tabLabel(locationId: string, index: StaticIndex, lang: Lang): { direction: string; short: string | null } {
  const lab = nextStopLabel(index, locationId);
  const short = lang === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
  return { direction: directionPhrase(short, lab, lang, index.locations[locationId]?.bearing), short: short ?? null };
}

export function tabAccessibleName(direction: string, best: TabBest | null, side: number, total: number, lang: Lang): string {
  const parts = [direction, best?.route, best?.eta ?? tr(lang, '無預估', 'No estimate')].filter(Boolean);
  return tr(lang, `${parts.join('，')}，第 ${side} 個，共 ${total} 個站位`, `${parts.join(', ')}, side ${side} of ${total}`);
}

export function renderTabsHtml(
  place: Place,
  selectedId: string | null,
  index: StaticIndex,
  result: ArrivalsResult | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
): string {
  const total = place.locations.length;
  return place.locations
    .map((l, i) => {
      const pal = palOf(i),
        // "Southeastbound" is wider than a quarter of the sheet: a tab says "Southeast to …".
        direction = tabLabel(l.id, index, lang).direction.replace(/^(\w+)bound/, '$1'),
        best = tabBest(place, l.id, result, now, lang);
      const time = best
        ? `<span class="t${best.label.kind === 'now' ? ' dueNow' : ''}" aria-hidden="true">${timeHtml(best.label, lang)}</span>`
        : '<span class="t" aria-hidden="true">–</span>';
      const name = tabAccessibleName(direction, best, i + 1, total, lang);
      return `<button type="button" class="tab" data-id="${esc(l.id)}" data-focus-key="tab:${esc(l.id)}" aria-pressed="${l.id === selectedId}" style="--t:${pal.c};--t-tint:${pal.tint}"><span class="sr-only">${esc(name)}</span><i aria-hidden="true">${esc(direction)}</i>${time}<span class="r" aria-hidden="true">${best ? esc(best.route) : '&nbsp;'}</span></button>`;
    })
    .join('');
}

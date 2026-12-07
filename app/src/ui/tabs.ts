// Pure renderer for the boarding-side selector. This is a labelled pressed-button group rather
// than a partial tablist: every side is an ordinary button in the tab order, the selected side is
// exposed with aria-pressed, and the visible/accessible name carries the ETA or source status.
import type { ArrivalsResult, Place, StaticIndex } from '../core/types';
import { nextStopLabel, directionPhrase } from '../core/label';
import { etaLabel } from '../core/status';
import { palOf } from '../core/theme';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { disp, esc, mins, routeNameFor } from './cards';

export interface TabBest {
  route: string;
  eta: string;
  sortKey: number;
}

export function tabBest(place: Place, locationId: string, result: ArrivalsResult | null, now: number, lang: Lang): TabBest | null {
  const best = (result?.arrivals ?? [])
    .filter(a => a.locationId === locationId)
    .map(a => ({ a, e: etaLabel(a, result!.sourceUpdatedAt, now, lang) }))
    .filter(x => x.e.kind === 'now' || x.e.kind === 'minutes')
    .sort((x, y) => x.e.sortKey - y.e.sortKey)[0];
  if (!best) return null;
  return {
    route: disp(routeNameFor(best.a, lang)),
    eta: best.e.kind === 'now' ? tr(lang, '進站中', 'Arriving') : tr(lang, `${mins(best.e.sortKey)} 分`, `${mins(best.e.sortKey)} min`),
    sortKey: best.e.sortKey,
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
        { direction } = tabLabel(l.id, index, lang),
        best = tabBest(place, l.id, result, now, lang);
      const time = best
        ? best.sortKey < 60
          ? `<span class="t dueNow" aria-hidden="true">${tr(lang, '進站', 'Due')}</span>`
          : `<span class="t" aria-hidden="true">${mins(best.sortKey)}<small>${tr(lang, '分', 'min')}</small></span>`
        : '<span class="t" aria-hidden="true">–</span>';
      const name = tabAccessibleName(direction, best, i + 1, total, lang);
      return `<button type="button" class="tab" data-id="${esc(l.id)}" data-focus-key="tab:${esc(l.id)}" aria-pressed="${l.id === selectedId}" style="--t:${pal.c};--t-tint:${pal.tint}"><span class="sr-only">${esc(name)}</span><i aria-hidden="true">${esc(direction)}</i>${time}<span class="r" aria-hidden="true">${best ? esc(best.route) : '&nbsp;'}</span></button>`;
    })
    .join('');
}

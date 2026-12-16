// Pure renderer for the search results popup. Results are real buttons inside a list, so the
// keyboard and assistive technology get the same affordance as a pointer: Tab/Arrow keys reach a
// result and Enter/Space chooses it. No click-only <li> handlers.
import type { SearchHit } from '../core/search';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { resultSourceLabel } from '../core/scope';
import { esc } from './cards';
import { walkHtml, walkNote, walkWords } from './walk-label';
import { buttonNameHtml } from './button-name';

/** Minutes on foot to a hit (core/walk), or null to show none. */
export type WalkMinutesFor = (h: SearchHit) => number | null;

export function searchHitLabel(h: SearchHit, lang: Lang = DEFAULT_LANG, walkMin: number | null = null): string {
  const kind = h.kind === 'route' ? tr(lang, '路線', 'Route') : tr(lang, '站牌', 'Stop');
  return [kind, h.label, h.sub, walkMin === null ? '' : walkWords(walkMin, lang)].filter(Boolean).join(tr(lang, '，', ', '));
}

/** A query with no result: what it was, or, while other cities' routes are still loading, only that. */
export interface NoResults {
  q: string;
  loading?: boolean;
}
const noResultsLine = ({ q, loading }: NoResults, lang: Lang) =>
  loading ? tr(lang, '其他縣市的路線還在載入…', 'Other cities are still loading…') : tr(lang, `找不到「${q}」`, `No results for "${q}"`);

export function searchResultsStatus(
  hits: readonly SearchHit[],
  lang: Lang = DEFAULT_LANG,
  places = 0,
  stations = 0,
  none: NoResults = { q: '' },
): string {
  if (!hits.length && !places && !stations) return noResultsLine(none, lang);
  if (places || stations) {
    const n = (k: number, zh: string, en: string) => tr(lang, `${k} 個${zh}`, `${k} ${en}${k === 1 ? '' : 's'}`);
    const parts = [
      n(hits.length, '公車結果', 'bus result'),
      ...(stations ? [n(stations, '捷運站', 'MRT station')] : []),
      ...(places ? [n(places, '地點', 'place')] : []),
    ];
    return tr(lang, `找到 ${parts.join('、')}`, `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} found`);
  }
  return tr(lang, `找到 ${hits.length} 個結果`, `${hits.length} result${hits.length === 1 ? '' : 's'} found`);
}

/** `walkMin`: minutes on foot to each hit, from the search session's fix; rows without one show none. */
/** `none`: the query, for the one line and hint shown when nothing matched. */
export function renderSearchResultsHtml(
  hits: readonly SearchHit[],
  lang: Lang = DEFAULT_LANG,
  walkMin?: WalkMinutesFor,
  none: NoResults = { q: '' },
): string {
  if (!hits.length)
    return `<li class="none">${esc(noResultsLine(none, lang))}${none.loading ? '' : `<small>${tr(lang, '試試路線號碼或站名的一部分。', 'Try a route number or part of a stop name.')}</small>`}</li>`;
  let walked = false;
  const rows = hits
    .map((h, i) => {
      const kind = h.kind === 'route' ? tr(lang, '路線', 'Route') : tr(lang, '站牌', 'Stop');
      const w = walkMin?.(h) ?? null;
      walked ||= w !== null;
      return `<li${h.kind === 'route' ? ' class="r"' : ''}><button type="button" class="search-hit${h.kind === 'route' ? ' r' : ''}${h.kind === 'place' && h.dropOffOnly ? ' dropoff' : ''}" data-i="${i}" data-focus-key="search:${esc(h.kind === 'place' ? h.placeId : h.routeId)}:${i}">${buttonNameHtml(searchHitLabel(h, lang, w))}<em aria-hidden="true">${esc(kind)}</em><span class="search-hit-text" aria-hidden="true">${esc(h.label)}<small>${esc(h.sub)}</small></span>${w === null ? '' : walkHtml(w, lang, 'search-walk')}</button></li>`;
    })
    .join('');
  const note = walked ? tr(lang, '。', '. ') + walkNote(lang) : '';
  return rows + `<li class="scope-label">${esc(resultSourceLabel(lang) + note)}</li>`;
}

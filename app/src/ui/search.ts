// Pure renderer for the search results popup. Results are real buttons inside a list, so the
// keyboard and assistive technology get the same affordance as a pointer: Tab/Arrow keys reach a
// result and Enter/Space chooses it. No click-only <li> handlers.
import type { SearchHit } from '../core/search';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { resultSourceLabel } from '../core/scope';
import { esc } from './cards';
import { walkHtml, walkNote, walkWords } from './walk-label';
import { buttonNameHtml } from './button-name';
import { ICON_DIRECTIONS } from './icons';

/** Minutes on foot to a hit (core/walk), or null to show none. */
export type WalkMinutesFor = (h: SearchHit) => number | null;

export function searchHitLabel(h: SearchHit, lang: Lang = DEFAULT_LANG, walkMin: number | null = null): string {
  const kind = h.kind === 'route' ? tr(lang, '路線', 'Route') : tr(lang, '站牌', 'Stop');
  return [kind, h.label, h.sub, walkMin === null ? '' : walkWords(walkMin, lang)].filter(Boolean).join(tr(lang, '，', ', '));
}

/** The query, for when nothing matched; `loading`: other cities' routes are still loading, which the list says with or without results. */
export interface NoResults {
  q: string;
  loading?: boolean;
  /** Places and addresses cannot be searched where the map is, though ones elsewhere may match (core/city-gaps). */
  noPlaces?: boolean;
}
/** Where places can be searched, and the next thing to try (the planner's place picker). */
export const placesOnlyIn = (lang: Lang) =>
  tr(lang, '地點和地址目前只能搜尋台北市、新北市。', 'Places and addresses can be searched only in Taipei and New Taipei so far. ');
/** Under some results, where places cannot be searched. */
export const noPlacesLine = (lang: Lang) => tr(lang, '這裡還不能搜尋地點和地址', "Places and addresses can't be searched here yet");
export const noPlacesRowHtml = (lang: Lang) => `<li class="none">${esc(noPlacesLine(lang))}</li>`;
/** Under none: what to try instead. */
const tryLine = ({ noPlaces }: NoResults, lang: Lang) =>
  noPlaces
    ? placesOnlyIn(lang) + tr(lang, '請試試站名，或在地圖上長按選位置。', 'Try a stop name, or press and hold the map to pick a spot.')
    : tr(lang, '試試路線號碼或站名的一部分。', 'Try a route number or part of a stop name.');
const noResultsLine = ({ q, loading }: NoResults, lang: Lang) =>
  loading ? tr(lang, '其他縣市的路線還在載入…', 'Other cities are still loading…') : tr(lang, `找不到「${q}」`, `No results for "${q}"`);

export function searchResultsStatus(
  hits: readonly SearchHit[],
  lang: Lang = DEFAULT_LANG,
  places = 0,
  stations = 0,
  none: NoResults = { q: '' },
): string {
  const also = (line: string) => tr(lang, '。', '. ') + line;
  if (!hits.length && !places && !stations)
    return noResultsLine(none, lang) + (none.noPlaces && !none.loading ? also(tryLine(none, lang)) : '');
  const more = none.loading ? also(noResultsLine(none, lang)) : none.noPlaces ? also(noPlacesLine(lang)) : '';
  if (places || stations) {
    const n = (k: number, zh: string, en: string) => tr(lang, `${k} 個${zh}`, `${k} ${en}${k === 1 ? '' : 's'}`);
    const parts = [
      n(hits.length, '公車結果', 'bus result'),
      ...(stations ? [n(stations, '捷運站', 'MRT station')] : []),
      ...(places ? [n(places, '地點', 'place')] : []),
    ];
    return tr(lang, `找到 ${parts.join('、')}`, `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} found`) + more;
  }
  return tr(lang, `找到 ${hits.length} 個結果`, `${hits.length} result${hits.length === 1 ? '' : 's'} found`) + more;
}

/**
 * A row's directions button, after the row's own: plans a trip to `name`, or from it when the rider is there (`label` says which;
 * features/plan/doors). features/search/controller reads which row it is in.
 */
export const goButtonHtml = (name: string, key: string, lang: Lang, label = '') =>
  `<button type="button" class="hit-go" data-focus-key="go:${esc(key)}">${buttonNameHtml(`${label || tr(lang, '到這裡的路線', 'Routes to here')}${tr(lang, '，', ', ')}${name}`)}${ICON_DIRECTIONS}</button>`;

/** What the list shows beside the hits. */
export interface ResultExtras {
  /** Rows of other kinds (a station's, the place that is the query), each group drawn before the hit at `at`, in the order given. */
  among?: readonly { html: string; at: number }[];
  /** The other places' section, under the hits. */
  places?: string;
  /** The place data's credit, at the very end, with the hits' own source note. */
  credit?: string;
  /** Stop rows have a directions button, called this ("": the usual name). Null: they have none. */
  directions?: ((placeId: string) => string) | null;
}

/** `walkMin`: minutes on foot to each hit, from the search session's fix; rows without one show none. */
/** `none`: the query, for the one line and hint shown when nothing matched, or the line under the results while other cities load. */
export function renderSearchResultsHtml(
  hits: readonly SearchHit[],
  lang: Lang = DEFAULT_LANG,
  walkMin?: WalkMinutesFor,
  none: NoResults = { q: '' },
  { among = [], places = '', credit = '', directions = null }: ResultExtras = {},
): string {
  if (!hits.length)
    return `<li class="none">${esc(noResultsLine(none, lang))}${none.loading ? '' : `<small>${esc(tryLine(none, lang))}</small>`}</li>`;
  let walked = false;
  const rows = hits.map((h, i) => {
    const kind = h.kind === 'route' ? tr(lang, '路線', 'Route') : tr(lang, '站牌', 'Stop');
    const w = walkMin?.(h) ?? null;
    walked ||= w !== null;
    const go = directions && h.kind === 'place' ? goButtonHtml(h.label, h.placeId, lang, directions(h.placeId)) : '';
    return `<li${h.kind === 'route' ? ' class="r"' : go && ' class="go"'}><button type="button" class="search-hit${h.kind === 'route' ? ' r' : ''}${h.kind === 'place' && h.dropOffOnly ? ' dropoff' : ''}" data-i="${i}" data-focus-key="search:${esc(h.kind === 'place' ? h.placeId : h.routeId)}:${i}">${buttonNameHtml(searchHitLabel(h, lang, w))}<em aria-hidden="true">${esc(kind)}</em><span class="search-hit-text" aria-hidden="true">${esc(h.label)}<small>${esc(h.sub)}</small></span>${w === null ? '' : walkHtml(w, lang, 'search-walk')}</button>${go}</li>`;
  });
  for (const g of [...among].reverse()) rows.splice(g.at, 0, g.html);
  const note = walked ? tr(lang, '。', '. ') + walkNote(lang) : '';
  // Some matched, but a city still loading may hold more (and better) ones.
  const line = none.loading ? noResultsLine(none, lang) : none.noPlaces ? noPlacesLine(lang) : '';
  const more = line && `<li class="none">${esc(line)}</li>`;
  return rows.join('') + more + places + `<li class="scope-label">${esc(resultSourceLabel(lang) + note)}</li>` + credit;
}

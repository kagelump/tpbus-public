// features/search/places: place results in search, pure (no DOM, no worker). Which queries search places (the search UX review of
// 2026-12-11: route-shaped text searches buses only), and the HTML of their rows (place-rows.ts makes those from place search's hits, in
// the place data's own chunk): a 地點 section after the bus results, never mixed into them. Tapping a row opens the journey planner to it
// (Ryan, 2026-12-11).
import { tr, type Lang } from '../../core/i18n';
import { norm } from '../../core/search';
import type { PlanPoint } from '../../core/navigation';
import { esc } from '../../ui/cards';

/** Place rows shown under the bus results. */
export const MAX_PLACE_ROWS = 5;

/**
 * Text the bus keypad could have typed: only digits, or the start of a route name (`prefixes`, the keypad catalog's `prefixSet`). Such
 * text searches buses only, whichever keyboard typed it.
 */
export function isRouteShaped(q: string, prefixes: ReadonlySet<string> | null): boolean {
  const n = norm(q);
  if (!n) return true;
  if (/^\d+$/.test(n)) return true;
  return !!prefixes?.has(n);
}

/** Whether a query also searches places: not route-shaped, and at least 2 Chinese characters or 3 Latin letters (one is noise). */
export function wantsPlaces(q: string, prefixes: ReadonlySet<string> | null): boolean {
  if (isRouteShaped(q, prefixes)) return false;
  const n = norm(q);
  const cjk = (n.match(/\p{Script=Han}/gu) ?? []).length;
  const latin = (n.match(/[a-z]/g) ?? []).length;
  return cjk >= 2 || latin >= 3;
}

/** One place result, ready to show and to plan to. */
export interface PlaceRow {
  key: string;
  kind: 'poi' | 'address';
  name: string;
  /** Where it is: 大安區 · 台北市 (with 約略位置 for an estimated door). */
  sub: string;
  /** Only the place of `sub`: 大安區 · 台北市 ('' or absent: not known). */
  area?: string;
  /** Degrees. */
  lat: number;
  lon: number;
  /** The point is an estimate (an interpolated house number, or only the street). */
  approx: boolean;
  /** Its county's house numbers are still loading: the row waits, disabled. */
  pending: boolean;
  /** In Taipei or New Taipei, where the planner works. */
  inArea: boolean;
  /** Straight-line metres from the rider, when known. */
  distM: number | null;
  poiId?: string;
  /** It is a train station itself (not its bike dock, or the hospital it is named after). */
  transit?: boolean;
  /** Where the location comes from, for the credit line: © OpenStreetMap contributors, or a county's own dataset. */
  credit: string;
}

/** A row as one end of a trip. */
export function placeEndpoint(r: PlaceRow): PlanPoint {
  return {
    kind: 'place',
    name: r.name,
    lat: r.lat,
    lon: r.lon,
    ...(r.poiId ? { poiId: r.poiId } : {}),
    ...(r.transit && { transit: true }),
    ...(r.approx ? { approx: true } : {}),
    ...(r.area ? { where: r.area } : {}),
  };
}

const km = (m: number, lang: Lang) =>
  m < 1000
    ? tr(lang, `${Math.round(m / 10) * 10} 公尺`, `${Math.round(m / 10) * 10} m`)
    : tr(lang, `${(m / 1000).toFixed(1)} 公里`, `${(m / 1000).toFixed(1)} km`);

/** Where place data stands for the 地點 section. */
export type PlaceState = 'loading' | 'ready' | 'failed';

/** The spoken name of a place row. */
export function placeRowLabel(r: PlaceRow, lang: Lang): string {
  const kind = r.kind === 'poi' ? tr(lang, '地點', 'Place') : tr(lang, '地址', 'Address');
  const parts = [kind, r.name, r.sub, r.distM === null ? '' : km(r.distM, lang)].filter(Boolean).join(tr(lang, '，', ', '));
  if (r.pending) return parts + tr(lang, '，正在載入門牌', ', loading house numbers');
  return (
    parts +
    (r.inArea
      ? tr(lang, '，按兩下查看到這裡的路線', '. Double-tap for routes here')
      : tr(lang, '，不在規劃範圍', '. Outside the planning area'))
  );
}

/**
 * The 地點 section: a heading, then up to MAX_PLACE_ROWS rows (`data-p` is the row's index), or one quiet loading line. An empty or
 * failed section draws nothing. `credits`: the data sources' lines for the rows shown.
 */
export function placeSectionHtml(rows: readonly PlaceRow[], state: PlaceState, lang: Lang): string {
  if (state === 'failed') return '';
  const head = `<li class="search-section">${tr(lang, '地點', 'Places')}</li>`;
  if (state === 'loading')
    return `${head}<li class="search-loading place-loading"><span role="status">${tr(lang, '地點資料載入中…', 'Loading places…')}</span></li>`;
  if (!rows.length) return '';
  const items = rows
    .slice(0, MAX_PLACE_ROWS)
    .map((r, i) => {
      const chip = r.kind === 'poi' ? tr(lang, '地點', 'Place') : tr(lang, '地址', 'Address');
      const trail = r.pending
        ? `<span class="place-trail is-pending" aria-hidden="true">${tr(lang, '正在載入門牌…', 'Loading…')}</span>`
        : r.inArea
          ? `<span class="place-trail" aria-hidden="true">${tr(lang, '路線 ›', 'Routes ›')}</span>`
          : `<span class="place-trail is-out" aria-hidden="true">${tr(lang, '僅顯示位置', 'Location only')}</span>`;
      const sub = [r.sub, r.distM === null ? '' : km(r.distM, lang), r.inArea ? '' : tr(lang, '不在規劃範圍', 'Outside planning area')]
        .filter(Boolean)
        .join(' · ');
      return `<li class="p"><button type="button" class="search-hit place-hit" data-p="${i}" aria-label="${esc(placeRowLabel(r, lang))}"${
        r.pending ? ' aria-disabled="true"' : ''
      }><em aria-hidden="true">${esc(chip)}</em><span class="search-hit-text" aria-hidden="true">${esc(r.name)}<small>${esc(sub)}</small></span>${trail}</button></li>`;
    })
    .join('');
  const credits = placeCredits(rows);
  const credit = credits.length ? `<li class="scope-label place-credit">${esc(credits.join(' · '))}</li>` : '';
  return head + items + credit;
}

/** The credit lines for the rows shown, each once. */
export function placeCredits(rows: readonly PlaceRow[]): string[] {
  return [...new Set(rows.slice(0, MAX_PLACE_ROWS).map(r => r.credit))].filter(Boolean);
}

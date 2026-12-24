// features/search/places: place results in search, pure (no DOM, no worker). Which queries search places (the search UX review of
// 2026-12-11: route-shaped text searches buses only), and the 地點 section (its rows are made and drawn in the place data's own chunk:
// place-rows.ts, place-list.ts): it stands after the bus results, never mixed into them. Tapping a row opens the journey planner to it
// (Ryan, 2026-12-11).
import { tr, type Lang } from '../../core/i18n';
import { norm } from '../../core/search';
import type { PlanPoint } from '../../core/navigation';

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
  /** The same on every row of a search: house numbers it needs are loading, or just failed to. A `pending` row waits for them, and a
   *  nearer address may be missing from the list until they are in. */
  numbers?: 'loading' | 'failed';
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

/** Which row the query names: its name is the query, else the first whose name starts with it; -1 for none. Marks and spaces aside.
 *  `noStations`: not a train station itself. */
export function namedPlace(rows: readonly Pick<PlaceRow, 'name' | 'transit'>[], q: string, noStations = false): number {
  const n = norm(q);
  const names = rows.slice(0, MAX_PLACE_ROWS).map(r => (noStations && r.transit ? '' : norm(r.name)));
  const whole = names.indexOf(n);
  return whole >= 0 ? whole : names.findIndex(x => x.startsWith(n));
}

/** Where place data stands for the 地點 section. */
export type PlaceState = 'loading' | 'ready' | 'failed';

/** What a list says while the places load, or when they (or an address's house numbers) could not be loaded. */
export const placeNote = (lang: Lang, state: PlaceState): string =>
  state === 'loading'
    ? tr(lang, '地點資料載入中…', 'Loading places…')
    : state === 'failed'
      ? tr(lang, '無法載入地點和地址', 'Can’t load places and addresses')
      : tr(lang, '無法載入門牌', 'Can’t load house numbers');
/** What a waiting address says; a list says it on a line of its own when none of its rows is waiting. */
export const numbersLoading = (lang: Lang): string => tr(lang, '正在載入門牌…', 'Loading house numbers…');
/** placeNote for a failed load, with its 再試一次 (`.place-retry`). */
export const placeFailedHtml = (lang: Lang, state: PlaceState): string =>
  `${placeNote(lang, state)} <button type="button" class="place-retry" data-focus-key="place-retry">${tr(lang, '再試一次', 'Try again')}</button>`;

/**
 * The 地點 section: a heading, then the rows (`rows`: place-list's HTML, '' for none), or one line: loading, or failed with a way to try
 * again. An empty section draws nothing.
 */
export function placeSectionHtml(state: PlaceState, rows: string, lang: Lang): string {
  const body =
    state === 'loading'
      ? `<li class="none place-loading"><span role="status">${placeNote(lang, state)}</span></li>`
      : state === 'failed'
        ? `<li class="none">${placeFailedHtml(lang, state)}</li>`
        : rows;
  return body && `<li class="search-section">${tr(lang, '地點', 'Places')}</li>${body}`;
}

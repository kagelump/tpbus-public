// features/search/places: place results in search, pure (no DOM, no worker). Which queries search places (the search UX review of
// 2026-12-11: route-shaped text searches buses only), place search's hits as rows (name, where, how sure), and their HTML: a 地點
// section after the bus results, never mixed into them. Tapping a row opens the journey planner to it (Ryan, 2026-12-11).
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import { canonicalNumber, DEFAULT_ESTIMATE_LIMITS } from '../../core/places/addrpack';
import { districtAt, regionOf, type Gazetteer } from '../../core/places/gazetteer';
import { poiName } from '../../core/places/pois';
import type { PlaceHit } from '../../core/places/place-search';
import type { Places } from '../../core/places/transfer';
import { norm } from '../../core/search';
import type { PlanPoint } from '../../core/navigation';
import { esc } from '../../ui/cards';

const OSM_CREDIT = '© OpenStreetMap contributors';

/** The counties the planner covers in v1 (Ryan, 2026-12-11: where the bus data is). */
export const PLAN_REGIONS: ReadonlySet<string> = new Set(['TPE', 'NWT']);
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

function where(gaz: Gazetteer, lat: number, lon: number, lang: Lang): { text: string; region: string } {
  const d = districtAt(gaz, lat, lon);
  if (!d) return { text: '', region: '' };
  const county = gaz.byId.get(d.parent);
  const name = (a: { name: string; nameEn: string }) => (lang === 'en' && a.nameEn) || a.name;
  return { text: county ? `${name(d)} · ${name(county)}` : name(d), region: regionOf(gaz, d) };
}

/** The place data's categories of a train station: public_transport=station, building=train_station, building=transportation. */
const STATION = /=(train_)?station$|g=transp/;

/** Place search's hits as rows (streets are not searched: Ryan, 2026-12-11). `from`: the rider, for the distance. */
export function placeRows(places: Places, hits: readonly PlaceHit[], lang: Lang, from: { lat: number; lon: number } | null): PlaceRow[] {
  const out: PlaceRow[] = [];
  const { pois } = places.index;
  for (const h of hits) {
    if (h.kind === 'street') continue;
    const lat = (h.kind === 'poi' ? h.lat : h.location.lat) / 1e5;
    const lon = (h.kind === 'poi' ? h.lon : h.location.lon) / 1e5;
    const w = where(places.gazetteer, h.kind === 'poi' ? h.lat : h.location.lat, h.kind === 'poi' ? h.lon : h.location.lon, lang);
    const d = from ? distM(from.lat, from.lon, lat, lon) : null;
    if (h.kind === 'poi') {
      out.push({
        key: `poi:${h.id}`,
        kind: 'poi',
        name: poiName(pois, h.poi, lang),
        sub: w.text,
        area: w.text,
        lat,
        lon,
        approx: false,
        pending: false,
        inArea: PLAN_REGIONS.has(w.region),
        distM: d,
        poiId: h.id,
        transit: STATION.test(pois.categories[pois.category[h.poi]!]!),
        credit: OSM_CREDIT,
      });
    } else {
      const precision = h.location.precision;
      const area = `${h.city}${h.district}`;
      const sub =
        precision === 'exact'
          ? area
          : precision === 'approximate'
            ? tr(lang, `約略位置 · ${area}`, `Approximate · ${area}`)
            : h.nearest
              ? tr(
                  lang,
                  `找不到 ${h.number} 號，最接近的是 ${h.nearest} 號 · ${area}`,
                  `No. ${h.number} not found; closest is No. ${h.nearest} · ${area}`,
                )
              : tr(lang, `找不到 ${h.number} 號，顯示整條路 · ${area}`, `No. ${h.number} not found; showing the street · ${area}`);
      out.push({
        key: `addr:${h.street}:${h.number}`,
        kind: 'address',
        // a number the street doesn't have shows as the closest one it does: where the row points, and what the planner names
        name: tr(lang, `${h.name}${h.nearest ?? h.number}號`, `No. ${h.nearest ?? h.number}, ${h.name}`), // the street's name is the source's Chinese either way
        sub,
        area,
        lat,
        lon,
        // the closest number is a real door, but far from the asked one it is only a guess at where the rider means
        approx: precision !== 'exact' && !(h.nearest && !h.pending && closeDoor(h.number, h.nearest)),
        pending: h.pending,
        inArea: PLAN_REGIONS.has(w.region),
        distM: d,
        credit:
          h.layer === 'osm' ? OSM_CREDIT : (places.index.addresses.sources[places.index.addresses.streetSource[h.street]!]?.credit ?? ''),
      });
    }
  }
  return out;
}

/** Whether a closest number is near the asked one on the same side of the road (both odd or both even), close enough to head for. */
function closeDoor(asked: string, nearest: string): boolean {
  const x = canonicalNumber(asked);
  const y = canonicalNumber(nearest);
  return !!x && !!y && x[1] % 2 === y[1] % 2 && Math.abs(x[1] - y[1]) <= CLOSE_NUMBERS;
}

/** A closest number within this many of the asked one is a door the rider can head for (as house-number estimates use: maxGap). */
const CLOSE_NUMBERS = DEFAULT_ESTIMATE_LIMITS.maxGap;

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

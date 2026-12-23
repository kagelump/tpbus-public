// features/search/place-rows: place search's hits as rows (name, where, how sure). Pure. Kept apart from places.ts because it reads the
// place data's tables: it loads with them (app/place-data.ts), not in the launch bundle.
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import { canonicalNumber, DEFAULT_ESTIMATE_LIMITS } from '../../core/places/addrpack';
import { districtAt, regionOf, type Gazetteer } from '../../core/places/gazetteer';
import type { PlaceHit } from '../../core/places/place-search';
import { poiName } from '../../core/places/pois';
import type { Places } from '../../core/places/transfer';
import type { PlaceRow } from './places';

const OSM_CREDIT = '© OpenStreetMap contributors';

/** The counties the planner covers in v1 (Ryan, 2026-12-11: where the bus data is). */
export const PLAN_REGIONS: ReadonlySet<string> = new Set(['TPE', 'NWT']);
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
      // its house numbers are not in yet: nothing can be said of this one
      const waiting = h.pending && precision === 'street';
      const sub =
        precision === 'exact' || waiting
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
      const shown = (!waiting && h.nearest) || h.number;
      out.push({
        key: `addr:${h.street}:${h.number}`,
        kind: 'address',
        // a number the street doesn't have shows as the closest one it does: where the row points, and what the planner names
        name: tr(lang, `${h.name}${shown}號`, `No. ${shown}, ${h.name}`), // the street's name is the source's Chinese either way
        sub,
        area,
        lat,
        lon,
        // the closest number is a real door, but far from the asked one it is only a guess at where the rider means
        approx: precision !== 'exact' && !(h.nearest && !h.pending && closeDoor(h.number, h.nearest)),
        pending: h.pending,
        inArea: PLAN_REGIONS.has(w.region),
        distM: waiting ? null : d,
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

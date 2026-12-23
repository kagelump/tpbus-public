// Which city or county a stop is in, for search results that span more than one (core/search `cityOf`). By where the stop stands, not by
// its data source or address: a third of the stops in Taipei's feed are in New Taipei, New Taipei's feed has stops in Keelung and Taoyuan,
// and most addresses name no city. The outlines (scripts/build-county-outlines.mjs) are thinned to about 200 m, so a stop right on a
// border can read as its neighbour's. Also here: the other words and checks that keep two results from reading the same. Its own chunk, loaded when search opens (features/search/screen); not needed for launch.
import { distM } from './geo';
import type { CityName } from './search';
import type { Place } from './types';
import outlines from './county-outlines.json';

/** The outlines' grid: degrees × 1,000. */
const SCALE = 1000;
interface City extends CityName {
  code: string;
  /** Flat [lat, lon, …] rings. */
  rings: number[][];
}
/** Smallest first, so the first that holds a point is the right one: Taipei also lies inside New Taipei's outline, which has no hole. */
const cities: City[] = outlines.counties.map(c => ({
  code: c.code,
  zh: c.zh,
  en: c.en,
  rings: c.rings.map(r => {
    let lat = 0,
      lon = 0;
    return r.split(' ').flatMap(p => {
      const [dLat, dLon] = p.split(',').map(Number) as [number, number];
      return [(lat += dLat), (lon += dLon)];
    });
  }),
}));

/** Even-odd point in polygon over all of a city's rings. */
function inside(rings: readonly number[][], lat: number, lon: number): boolean {
  let odd = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const ay = r[i]!,
        ax = r[i + 1]!,
        by = r[j]!,
        bx = r[j + 1]!;
      if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) odd = !odd;
    }
  return odd;
}

/** The city holding the stop, or (on a small island, or in a gap between two thinned outlines) the one whose own bus data lists it;
 *  undefined when neither says. Taipei's feed is not only Taipei's stops, so it never says. */
export function cityOf(p: Place): CityName | undefined {
  const lat = p.lat * SCALE,
    lon = p.lon * SCALE;
  const source = p.locations[0]?.id.split(':')[0]!.toUpperCase();
  return cities.find(c => inside(c.rings, lat, lon)) ?? cities.find(c => c.code === source && source !== 'TPE');
}

/** A stop's spot as its Chinese name or address gives it, in English: a numbered platform (第8月台), or the side of a terminal where
 *  buses set down (下客站, 下車處) or pick up (上車處). '' for any other. */
export function spotEn(p: Place): string {
  const s = `${p.name} ${p.locations.map(l => l.address ?? '').join(' ')}`.normalize('NFKC');
  const platforms = new Set([...s.matchAll(/第?(\d+)月台/g)].map(m => m[1]));
  if (platforms.size) return platforms.size === 1 ? `Platform ${[...platforms][0]}` : '';
  const off = /下[客車](?:處|站|月台)/.test(s),
    on = /上[客車](?:處|站|月台)/.test(s);
  return off === on ? '' : off ? 'Drop-off area' : 'Pick-up area';
}

/** Not said on an English row in Chinese: an address that names its city or county (as core/search's CITY; not the 縣 of a county road,
 *  南投縣道), or which side of a terminal it is (下車處: the stop's other side can be where buses pick up). */
const NOT_IN_EN = /..縣(?!道)|(?:[臺台][北中南]|新[北竹]|桃園|高雄|基隆|嘉義)市|[上下]車處/u;
/** An address up to its house number, without the note some end in (51號同向, 65對面, 保民堂牌樓前) or a street lamp's number (坪頂路59116號). */
const STREET =
  /^(?:.*?[^大]大道(?!路)|.+?[路街](?![燈頭腳口尾]))(?:[一二三四五六七八九十\d]+段)?(?:\d+巷)?(?:\d+弄)?(?:\d(?!\d{4})[\d\-~、之]*號)?/u;

/** The Chinese street that tells two English rows of one name apart; '' when the address is one not to show. */
export function streetEn(address = ''): string {
  if (NOT_IN_EN.test(address)) return '';
  // A street-lamp note (永興村路燈) names no street.
  return STREET.exec(address)?.[0] ?? (/路燈/.test(address) ? '' : address);
}

/** Place rows with each place once, the first of its rows: two of one name (spacing aside) within `m` metres are one. The data has
 *  some buildings twice, a few metres apart; two shops of one chain can be 50 m apart, so the default is well under that. */
export function onePerPlace<T extends { name: string; lat: number; lon: number }>(rows: readonly T[], m = 30): T[] {
  const seen: { k: string; r: T }[] = [];
  return rows.filter(r => {
    const k = r.name.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
    if (seen.some(o => o.k === k && distM(o.r.lat, o.r.lon, r.lat, r.lon) < m)) return false;
    seen.push({ k, r });
    return true;
  });
}

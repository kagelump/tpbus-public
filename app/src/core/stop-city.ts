// Which city or county a stop is in, for search results that span more than one (core/search `cityOf`). By where the stop stands, not by
// its data source or address: a third of the stops in Taipei's feed are in New Taipei, New Taipei's feed has stops in Keelung and Taoyuan,
// and most addresses name no city. The outlines (scripts/build-county-outlines.mjs) are thinned to about 200 m, so a stop right on a
// border can read as its neighbour's. Its own chunk, loaded when search opens (features/search/screen); not needed for launch.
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

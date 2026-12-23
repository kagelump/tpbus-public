// features/search/rows-apart: what keeps two search results from reading the same: a stop's city (core/stop-city), and the bus stop a place
// is near. Its own chunk, loaded when search opens (features/search/screen) and with the trip planner; not needed for launch.
import { distM } from '../../core/geo';
import { nameFor, tr, type Lang } from '../../core/i18n';
import { onePerPlace } from '../../core/stop-city';
import type { SearchIndex } from '../../core/search';
import type { PlaceRow } from './places';

export { cityOf, spotEn, streetEn } from '../../core/stop-city';

/** As the main search's place rows say it (features/search/places). Its own: that one is launch code, and sharing it grows the launch. */
const farAway = (m: number, lang: Lang) =>
  m < 1000
    ? tr(lang, `${Math.round(m / 10) * 10} 公尺`, `${Math.round(m / 10) * 10} m`)
    : tr(lang, `${(m / 1000).toFixed(1)} 公里`, `${(m / 1000).toFixed(1)} km`);

/** What tells the rows of one name apart when two are in one district (two shops of a chain): the bus stop each is near, in place of the
 *  city; then, when that is one stop, how far away each is (not kept with the picked end: it is only true from here). Every row of the
 *  name says it, so none looks like a different kind of place. The place data has an address for fewer than half of the shops, and only
 *  in Chinese. */
export function tellApart(rows: readonly PlaceRow[], near: ((lat: number, lon: number) => string) | undefined, lang: Lang): PlaceRow[] {
  /** `add` on every row whose name has two rows that read the same. */
  const step = (all: readonly PlaceRow[], add: (r: PlaceRow) => PlaceRow) => {
    const seen = new Set<string>(),
      alike = new Set<string>();
    for (const r of all.filter(r => r.kind === 'poi')) {
      const key = JSON.stringify([r.name, r.sub]);
      if (seen.has(key)) alike.add(r.name);
      seen.add(key);
    }
    return all.map(r => (r.kind === 'poi' && alike.has(r.name) ? add(r) : r));
  };
  const named = step(rows, r => {
    const stop = near?.(r.lat, r.lon);
    const where = stop && [stop, r.sub.split(' · ')[0]].filter(Boolean).join(' · ');
    return where ? { ...r, sub: where, area: where } : r;
  });
  return step(named, r => (r.distM === null ? r : { ...r, sub: [farAway(r.distM, lang), r.sub].filter(Boolean).join(' · ') }));
}

/** The nearest stop within 300 m of a point, as the trip planner names a point on the map: 木柵市場附近, "Near Muzha Market"; '' when none is. */
export function nearStop(places: SearchIndex['places'], lat: number, lon: number, lang: Lang): string {
  let name = '',
    best = 300;
  for (const { p } of places) {
    const d = distM(lat, lon, p.lat, p.lon);
    if (d > best) continue;
    best = d;
    name = nameFor(lang, p.name, p.nameEn);
  }
  // A stop out of service still marks the spot; its note would read as the shop's.
  name = name.replace(/\(暫時裁撤\)/, '');
  return name && tr(lang, `${name}附近`, `Near ${name}`);
}

/** The main search's place rows: each place once, and with no location (`stops` given) two shops of a chain told apart by the stop each is
 *  near. With one, each row says how far it is. */
export function apart(rows: readonly PlaceRow[], stops: SearchIndex['places'] | null, lang: Lang): PlaceRow[] {
  const once = onePerPlace(rows);
  return stops ? tellApart(once, (lat, lon) => nearStop(stops, lat, lon, lang), lang) : once;
}

// features/plan/picker-stops: the stop rows of the trip planner's picker, pure. A trip end is a place, not a kerb: stops of one name
// close together (the two sides of a road, a boarding side and a drop-off-only one) are one row. Rows left with one name say where they
// are: the city when the rows span more than one (as the main search does, core/stop-city), and for namesakes the district, then the road.
import { distM } from '../../core/geo';
import { nameFor, type Lang } from '../../core/i18n';
import { COMPASS } from '../../core/label';
import type { PlanPoint } from '../../core/navigation';
import { localAddress, road } from '../../core/search';
import { cityOf } from '../../core/stop-city';
import type { Place } from '../../core/types';

/** A stop the query found; `starts`: its name is or starts with the query (core/search `startsWithQuery`). */
export interface FoundStop {
  place: Place;
  starts: boolean;
}
export interface PickStop {
  end: PlanPoint;
  /** The name without its bracket, and the second line. */
  name: string;
  sub: string;
  starts: boolean;
}

/** Stop rows shown while typing. */
export const MAX_STOPS = 6;
/** Stops of one name this close (metres) are one place to start or end a trip at: the widest stop a map pin groups is 250 m. */
export const ONE_PLACE_M = 300;

/** A stop's name and the road in its brackets, for the second line: 「捷運台北101/世貿站(信義)」 → 捷運台北101/世貿站 · 信義. */
export function stopLines(name: string): [string, string] {
  const m = /^(.+?)\s*[(（]([^()（）]+)[)）]$/.exec(name);
  return m ? [m[1]!, m[2]!] : [name, ''];
}

/** `district`: a point's district, '' when not known (yet). */
export function pickerStops(found: readonly FoundStop[], lang: Lang, district: (lat: number, lon: number) => string): PickStop[] {
  const rows: { p: Place; full: string; starts: boolean; city: string; tell: string[] }[] = [];
  for (const { place: p, starts } of found) {
    const full = nameFor(lang, p.name, p.nameEn);
    // The best match stands for the rest: a stop riders can board at comes before its drop-off-only side.
    if (rows.some(r => r.full === full && distM(r.p.lat, r.p.lon, p.lat, p.lon) < ONE_PLACE_M)) continue;
    const c = cityOf(p);
    rows.push({ p, full, starts, city: (c && (lang === 'en' ? c.en : c.zh)) ?? '', tell: [] });
    if (rows.length === MAX_STOPS) break;
  }
  const cities = new Set(rows.map(r => r.city).filter(Boolean)).size > 1;
  /** Another row still reads the same. */
  const alike = (r: (typeof rows)[number]) =>
    rows.some(o => o !== r && o.full === r.full && (!cities || o.city === r.city) && o.tell.join() === r.tell.join());
  const name = (r: (typeof rows)[number]) => district(r.p.lat, r.p.lon);
  // Each step looks at all rows first, so two namesakes both get what tells them apart.
  const tell = (what: (r: (typeof rows)[number]) => string) => {
    const same = rows.filter(alike);
    for (const [r, t] of same.map(r => [r, what(r)] as const)) if (t) r.tell.unshift(t);
  };
  tell(name);
  // The feeds' addresses are Chinese only: in English too a street sign shows it, and nothing else tells these two apart.
  tell(r => {
    const a = road(localAddress(r.p.locations[0]?.address ?? ''));
    const d = /^.{1,3}[區鄉鎮市]/u.exec(a)?.[0];
    return d && r.tell.length ? a.slice(d.length) : a;
  });
  tell(r =>
    [...new Set(r.p.locations.map(l => l.bearing).filter(Boolean))].map(b => (lang === 'en' ? b : (COMPASS[b]?.[0] ?? b))).join(' '),
  );
  return rows.map(({ p, full, starts, city, tell }) => {
    const [name, bracket] = stopLines(full);
    return {
      end: { kind: 'stop', name: full, lat: p.lat, lon: p.lon, locationId: p.id },
      name,
      sub: [bracket, ...tell, cities ? city : ''].filter(Boolean).join(' · '),
      starts,
    };
  });
}

// features/plan/picker-stops: the stop rows of the trip planner's picker, pure. A trip end is a place, not a kerb: stops of one name
// close together (the two sides of a road, a boarding side and a drop-off-only one) are one row. Rows left with one name say where they
// are: the city when the rows span more than one (as the main search does, core/stop-city), and for namesakes the district, then the road.
import { distM } from '../../core/geo';
import { nameFor, type Lang } from '../../core/i18n';
import { COMPASS } from '../../core/label';
import type { PlanPoint } from '../../core/navigation';
import { localAddress, road } from '../../core/search';
import { stopNameKey, stopWithoutPart } from '../../core/planner/poles';
import { cityOf } from '../../core/stop-city';
import type { Place } from '../../core/types';

/** A stop the query found; `starts`: its name is or starts with the query (core/search `startsWithQuery`). */
export interface FoundStop {
  place: Place;
  starts: boolean;
  /** The query is the whole name. */
  exact?: boolean;
  /** Its own name starts with the query, the one the row shows: not only another name routes have for it. */
  named?: boolean;
  /** How many routes can be boarded there. */
  routes?: number;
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

/**
 * Best first: the search's order, but of the stops whose name only starts with the query, the ones with more routes first. The search puts
 * the shorter name first, so a town's name ("Yilan") found its park and its prison and not its coach station. A stop found by another name
 * than its row shows comes after those: a busy one at the top would look like a mistake.
 */
function byRoutes(found: readonly FoundStop[]): FoundStop[] {
  const tier = (f: FoundStop) => (f.named ? (f.exact ? 0 : 1) : f.starts ? 2 : 3);
  return [...found].sort((a, b) => tier(a) - tier(b) || (tier(a) === 1 ? (b.routes ?? 0) - (a.routes ?? 0) : 0));
}

/**
 * The stop found by another name that has more routes than any whose own name starts with the query: it keeps the last row. The feeds
 * spell one town two ways ("Jiaoxi Train Station", "Jiaosi Transfer Station"), so a town's coach station can be such a one.
 */
function otherHub(sorted: readonly FoundStop[]): FoundStop | undefined {
  const most = (fs: readonly FoundStop[]) =>
    fs.reduce<FoundStop | undefined>((m, f) => ((f.routes ?? 0) > (m?.routes ?? 0) ? f : m), undefined);
  const top = most(sorted.filter(f => f.starts));
  return top?.named ? undefined : top;
}

/** `district`: a point's district, '' when not known (yet). */
export function pickerStops(found: readonly FoundStop[], lang: Lang, district: (lat: number, lon: number) => string): PickStop[] {
  const rows: { p: Place; full: string; key: string; starts: boolean; city: string; tell: string[] }[] = [];
  const add = ({ place: p, starts }: FoundStop) => {
    const full = stopWithoutPart(nameFor(lang, p.name, p.nameEn));
    const key = stopNameKey(full);
    // The best match stands for the rest: a stop riders can board at comes before its drop-off-only side.
    if (rows.some(r => r.key === key && distM(r.p.lat, r.p.lon, p.lat, p.lon) < ONE_PLACE_M)) return;
    const c = cityOf(p);
    rows.push({ p, full, key, starts, city: (c && (lang === 'en' ? c.en : c.zh)) ?? '', tell: [] });
  };
  const sorted = byRoutes(found);
  const hub = otherHub(sorted);
  for (const f of sorted) {
    if (rows.length === MAX_STOPS - 1 && hub && !rows.some(r => r.p === hub.place)) add(hub);
    if (rows.length === MAX_STOPS) break;
    add(f);
  }
  const cities = new Set(rows.map(r => r.city).filter(Boolean)).size > 1;
  type Row = (typeof rows)[number];
  /** Another row still reads the same. */
  const alike = (r: Row) => rows.some(o => o !== r && o.key === r.key && (!cities || o.city === r.city) && o.tell.join() === r.tell.join());
  // Each step looks at all rows first, so two namesakes both get what tells them apart. `last`: it replaces the step before's.
  const tell = (what: (r: Row) => string, last?: (r: Row) => string) => {
    for (const r of rows.filter(alike)) {
      const t = what(r);
      if (!t) continue;
      if (last?.(r)) r.tell.shift();
      r.tell.unshift(t);
    }
  };
  const area = (r: Row) => district(r.p.lat, r.p.lon);
  const address = (r: Row, cut = (a: string) => a) => {
    const a = cut(localAddress(r.p.locations[0]?.address ?? ''));
    return area(r) ? a.replace(/^.{1,3}?[區鄉鎮市](?=.)/u, '') : a;
  };
  const street = (r: Row) => address(r, road);
  tell(area);
  // The feeds' addresses are Chinese only: in English too a street sign shows it, and nothing else tells these two apart.
  tell(street);
  tell(r => address(r), street);
  tell(r =>
    [...new Set(r.p.locations.map(l => l.bearing).filter(Boolean))].map(b => (lang === 'en' ? b : (COMPASS[b]?.[0] ?? b))).join(' '),
  );
  return rows.map(({ p, full, starts, city, tell }) => {
    const [name, bracket] = stopLines(full);
    const where = [...tell, cities ? city : ''].filter(Boolean).join(' · ');
    return {
      end: { kind: 'stop', name: full, lat: p.lat, lon: p.lon, locationId: p.id, ...(where ? { where } : {}) },
      name,
      sub: [bracket, where].filter(Boolean).join(' · '),
      starts,
    };
  });
}

// Drop-off-only stops (a coach's set-down stops, StopLocation.dropOffOnly): what the stop view says at one, and where to board instead.
// The map leaves these stops out (core/group `mapPlaces`); search, saved stops and the route view still reach them, and the stop view
// then explains that nobody can board here and offers the nearest stop that has a bus to board.
import { distM } from './geo';
import { nameFor, routeNameText, tr, type Lang } from './i18n';
import type { Id, Place, StaticIndex } from './types';

/** How far the nearest boarding stop may be before the stop view stops suggesting one. */
export const NEAREST_BOARDING_M = 1000;

/** A stop to board at instead: the place, how far it is, and which of the asked routes board there (their names, possibly none). */
export interface BoardingSuggestion {
  place: Place;
  distM: number;
  routes: string[];
}

/**
 * Where to board instead of drop-off-only `from`: the nearest place within `maxM` where one of `routes` (the ones that set riders down
 * at `from`) boards, so a rider set down by a coach finds the way back; else the nearest place with any bus to board. Null when none.
 */
export function nearestBoardingPlace(
  places: readonly Place[],
  from: Pick<Place, 'id' | 'lat' | 'lon'>,
  visitsByLocation: StaticIndex['visitsByLocation'] = {},
  routes: readonly Pick<DropOffRoute, 'routeId' | 'name'>[] = [],
  maxM = NEAREST_BOARDING_M,
): BoardingSuggestion | null {
  const nameOf = new Map(routes.map(r => [r.routeId, r.name]));
  let any: BoardingSuggestion | null = null,
    serving: BoardingSuggestion | null = null;
  for (const p of places) {
    if (p.dropOffOnly || p.id === from.id) continue;
    const d = distM(from.lat, from.lon, p.lat, p.lon);
    if (d > maxM) continue;
    if (!p.locations.some(l => visitsByLocation[l.id]?.length)) continue; // a stop no bus serves now is no place to board
    if (!any || d < any.distM) any = { place: p, distM: d, routes: [] };
    if (nameOf.size && (!serving || d < serving.distM)) {
      const here = new Set<string>();
      for (const l of p.locations)
        for (const v of visitsByLocation[l.id] ?? []) if (nameOf.has(v.routeId)) here.add(nameOf.get(v.routeId)!);
      if (here.size) serving = { place: p, distM: d, routes: [...here].sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true })) };
    }
  }
  return serving ?? any;
}

/** One route that sets riders down at a stop: its name and where it is heading (the pattern's last stop), in `lang`. */
export interface DropOffRoute {
  routeId: Id;
  name: string;
  toward: string;
}

/**
 * The routes that only set riders down at `locationIds` (their `alightOnly` visits), one per route and destination, by name. A route
 * that ends here has no destination to name (`toward` '').
 */
export function dropOffRoutes(index: Pick<StaticIndex, 'sequences' | 'routes'>, locationIds: readonly Id[], lang: Lang): DropOffRoute[] {
  const at = new Set(locationIds),
    seen = new Set<string>(),
    out: DropOffRoute[] = [];
  for (const seq of Object.values(index.sequences)) {
    const v = seq.find(x => x.alightOnly && at.has(x.locationId));
    if (!v) continue;
    const route = index.routes[v.routeId],
      last = seq[seq.length - 1]!;
    const name = route ? routeNameText(lang, route.name, route.nameEn) : v.routeId,
      toward = at.has(last.locationId) ? '' : nameFor(lang, last.name, last.nameEn);
    const key = `${name}|${toward}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ routeId: v.routeId, name, toward });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }) || a.toward.localeCompare(b.toward, 'zh-Hant'));
}

/** The short tag a drop-off-only stop carries in lists (search, saved stops, the route view). */
export const dropOffTag = (lang: Lang): string => tr(lang, '僅下車', 'Drop-off only');

/** A distance for the "nearest boarding stop" line: metres under a kilometre, else kilometres to one decimal. */
export function distanceText(m: number, lang: Lang): string {
  if (m < 1000) {
    const r = Math.max(10, Math.round(m / 10) * 10);
    return tr(lang, `${r} 公尺`, `${r} m`);
  }
  const km = (m / 1000).toFixed(1);
  return tr(lang, `${km} 公里`, `${km} km`);
}

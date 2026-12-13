// One kerb published as two boarding locations under different names, in one city's own data. New Taipei's operators name the stops of
// their own routes, so a pole that two operators serve can carry two location ids a few metres apart (林厝 and 橫溪橋, 弓橋里 and
// 弓橋里活動中心). The places are grouped by name (core/group.ts), so each record became a stop of its own: two pins on one kerb, and each
// stop sheet listed only its own record's routes. Folding them gives that kerb one stop that lists every route boarding there.
// Pure apart from the index it is given. Runs after the two cities are joined (data/static-index.ts mergeSources), so it never changes
// how a New Taipei location folds into a Taipei one (data/ntpc.ts foldDuplicateLocations).
import type { Id, StaticIndex, StopLocation } from '../core/types';
import { distM } from '../core/geo';
import { LINK_RADIUS_M } from '../core/group';
import { headingVerdict, travelLegs } from './ntpc';

/** Two records of one city this close, whose buses travel the same way, are one kerb. The same radius as the two-city fold. */
export const SAME_KERB_RADIUS_M = 20;

const sourceOf = (id: Id) => id.slice(0, id.indexOf(':'));
/** Bus station platforms sit a few metres apart and are told apart by name (第一月台, 第二月台): never one kerb. */
const PLATFORM = /月台|月臺/;

/**
 * Fold each boarding location into another location of the same city within SAME_KERB_RADIUS_M when their names differ (same-named
 * records already share a stop as its sides) and the buses at each travel the same way as the buses at the other (`headingVerdict`
 * 'agree' both ways). Traffic that is opposed, unclear or unknown (a terminus, where buses turn) never folds. Of a pair, one location is
 * kept (`keepsFirst` below), with its own name, place and position; the other's visits move onto it (stop ids,
 * so ETA joins, are untouched) and its id is recorded in `locationAliases`, so a favourite saved under it follows. Visits keep their
 * own stop names, so the folded name still finds the stop in search (core/search.ts) and still names the stop in its route's list.
 * Mutates `ix`. Returns how many locations were folded.
 */
export function foldSameKerbLocations(ix: StaticIndex): number {
  const visits = (id: Id) => ix.visitsByLocation[id]?.length ?? 0;
  const cell = (lat: number, lon: number) => `${Math.floor(lat * 2000)}:${Math.floor(lon * 2000)}`,
    grid = new Map<string, StopLocation[]>();
  for (const l of Object.values(ix.locations)) {
    if (!visits(l.id)) continue;
    const k = cell(l.lat, l.lon);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(l);
  }
  // Candidates by place and name first, then the travel legs of those locations alone.
  const near: { a: StopLocation; b: StopLocation; d: number }[] = [];
  for (const a of Object.values(ix.locations)) {
    if (!visits(a.id) || PLATFORM.test(a.name)) continue;
    const cy = Math.floor(a.lat * 2000),
      cx = Math.floor(a.lon * 2000);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const b of grid.get(`${cy + i}:${cx + j}`) ?? []) {
          if (b.id <= a.id || b.name === a.name || sourceOf(b.id) !== sourceOf(a.id) || PLATFORM.test(b.name)) continue;
          const d = distM(a.lat, a.lon, b.lat, b.lon);
          if (d <= SAME_KERB_RADIUS_M) near.push({ a, b, d });
        }
  }
  if (!near.length) return 0;
  const legs = travelLegs(ix, new Set(near.flatMap(p => [p.a.id, p.b.id])));
  const pairs = near.filter(
    ({ a, b }) => headingVerdict(legs.get(a.id), legs.get(b.id)) === 'agree' && headingVerdict(legs.get(b.id), legs.get(a.id)) === 'agree',
  );
  // Nearest pairs first, so a location between two others joins the closer one.
  pairs.sort((x, y) => x.d - y.d || (x.a.id < y.a.id ? -1 : 1) || (x.b.id < y.b.id ? -1 : 1));
  // Which record a pair keeps. Places group by name (core/group.ts), so the kept name decides which stop the kerb joins. First the name
  // that has another side nearby (folding it away would take a side off that stop), then the name whose stop has more route visits
  // (both sides of a road get the same answer), then the name, so the two sides of one road always choose alike.
  const named = new Map<string, StopLocation[]>();
  for (const l of Object.values(ix.locations)) if (visits(l.id)) (named.get(l.name) ?? named.set(l.name, []).get(l.name)!).push(l);
  const sides = (l: StopLocation, other: StopLocation) =>
    (named.get(l.name) ?? []).filter(x => x.id !== other.id && x.id in ix.locations && distM(l.lat, l.lon, x.lat, x.lon) <= LINK_RADIUS_M);
  const keepsFirst = (a: StopLocation, b: StopLocation) => {
    const sa = sides(a, b),
      sb = sides(b, a);
    const lone = Number(sb.length === 1) - Number(sa.length === 1); // > 0: only `a` has another side
    if (lone) return lone > 0;
    const wa = sa.reduce((n, x) => n + visits(x.id), 0),
      wb = sb.reduce((n, x) => n + visits(x.id), 0);
    return wa !== wb ? wa > wb : a.name < b.name;
  };
  const into = new Map<Id, Id>(),
    used = new Set<Id>(); // each location folds at most once, either way: no chains
  for (const { a, b } of pairs) {
    if (used.has(a.id) || used.has(b.id)) continue;
    used.add(a.id).add(b.id);
    const [keep, gone] = keepsFirst(a, b) ? [a, b] : [b, a];
    for (const v of ix.visitsByLocation[gone.id] ?? []) {
      v.locationId = keep.id;
      ix.visitsByLocation[keep.id]!.push(v);
    }
    if (!keep.bearing && gone.bearing) keep.bearing = gone.bearing;
    if (!keep.nameEn && gone.nameEn) keep.nameEn = gone.nameEn;
    delete ix.locations[gone.id];
    delete ix.visitsByLocation[gone.id];
    into.set(gone.id, keep.id);
  }
  if (!into.size) return 0;
  const aliases = (ix.locationAliases ??= {});
  // An id the two-city fold already pointed at a location folded here now points at where that location went.
  for (const [from, to] of Object.entries(aliases)) aliases[from] = into.get(to) ?? to;
  for (const [from, to] of into) aliases[from] = to;
  return into.size;
}

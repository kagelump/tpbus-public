// New Taipei City bus static data: building its index and joining it to Taipei's. Pure; the rows are downloaded by the feeds registry
// (data/transit-feeds.ts: the city's own container, ntpcbus, on the Taipei bus-data blob host, GetRoute.gz and GetStop.gz, same format as
// Taipei's, CORS-open; data.ntpc.gov.tw's stops dataset was truncated on 2026-11-30) and built by data/static-index.ts.
// The rows are the Taipei raw shapes, run through the same parser under their own id namespace ('ntpc:'). Ids from the two sources never join by number.
import type { StaticIndex } from '../core/types';
import { parseBearingFromAddress, distM } from '../core/geo';
import { parseStatic, type Feed, type RawLoc, type RawStop, type RawRoute } from './taipei-parse';

const finite = (s: unknown): number | null => {
  const n = Number(s);
  return s !== '' && s !== null && s !== undefined && Number.isFinite(n) ? n : null;
};
/** Upstream English names sometimes carry a Chinese note ("Yingji Temple 本路線實施…") or are just the Chinese name again. Keep the English prefix; nothing left means no English name. */
export const cleanEnglish = (s: string | undefined): string | undefined => {
  const v = (s ?? '').split(/[\u3000-\u9fff\uff00-\uffef]/)[0]!.trim();
  return v || undefined;
};
const feed = <T>(rows: T[], updated = ''): Feed<T> => ({ EssentialInfo: { UpdateTime: updated }, BusInfo: rows });

/**
 * Clean the blob's New Taipei rows and derive the location table. Rows with an unusable numeric id are skipped, never guessed.
 * Locations come from the first stop row with coordinates per `stopLocationId`, with the bearing parsed from the address. Do NOT use the
 * blob's GetStopLocation table or the stop rows' own `bearing`/`showLat`/`showLon`: they differ from the published addresses and
 * coordinates in thousands of places, which would change boarding sides and drop saved favourites' `ntpc:L<n>` ids.
 */
export function adaptNtpc(routes: RawRoute[], stops: RawStop[]): { loc: Feed<RawLoc>; stop: Feed<RawStop>; route: Feed<RawRoute> } {
  const rr: RawRoute[] = [];
  for (const r of routes) {
    const Id = finite(r.Id);
    if (Id === null) continue;
    rr.push({
      ...r,
      Id,
      nameEn: cleanEnglish(r.nameEn),
      departureEn: cleanEnglish(r.departureEn),
      destinationEn: cleanEnglish(r.destinationEn),
    });
  }
  const ss: RawStop[] = [],
    locs = new Map<number, RawLoc>();
  for (const s of stops) {
    const Id = finite(s.Id),
      routeId = finite(s.routeId),
      seqNo = finite(s.seqNo);
    if (Id === null || routeId === null || seqNo === null) continue;
    const lid = finite(s.stopLocationId) ?? 0,
      lat = finite(s.latitude),
      lon = finite(s.longitude);
    // A boarding place shared by several routes has one stopLocationId; derive its row from the first stop row that has coordinates.
    if (lid && lat !== null && lon !== null && !locs.has(lid))
      locs.set(lid, {
        id: lid,
        name: s.nameZh,
        address: s.address ?? '',
        lat: String(lat),
        lon: String(lon),
        bearing: parseBearingFromAddress(s.address ?? ''),
      });
    ss.push({
      Id,
      routeId,
      nameZh: s.nameZh,
      nameEn: cleanEnglish(s.nameEn),
      seqNo,
      goBack: s.goBack,
      stopLocationId: lid,
      latitude: s.latitude,
      longitude: s.longitude,
      address: s.address,
    });
  }
  return { loc: feed([...locs.values()]), stop: feed(ss), route: feed(rr) };
}

/** Parse the blob's route and stop rows into an index in the 'ntpc' namespace. Throws when the stop data is visibly incomplete. */
export function parseNtpcStatic(routes: RawRoute[], stops: RawStop[], builtAt = Date.now()): StaticIndex {
  const routeIds = new Set(routes.map(r => finite(r.Id)).filter((n): n is number => n !== null)),
    withStops = new Set(stops.map(s => finite(s.routeId)));
  let covered = 0;
  for (const id of routeIds) if (withStops.has(id)) covered++;
  // A truncated download would otherwise silently drop whole routes. (Every route in the live data has stops; 10% slack covers a few that might not.)
  if (routeIds.size === 0 || stops.length === 0 || covered < 0.9 * routeIds.size)
    throw new Error(`New Taipei data incomplete (${routeIds.size} routes, ${withStops.size} with stops)`);
  const a = adaptNtpc(routes, stops);
  // parseStatic also fills routeIdByPath (the live feeds' branch ids) and servicePaths (eBus page ids) from the same GetRoute rows.
  const ix = parseStatic(a.loc, a.stop, a.route, builtAt, 'ntpc');
  inferBearings(ix);
  return ix;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const headingDeg = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => {
  const y = b.lat - a.lat,
    x = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
};
const bearingTo = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): string =>
  COMPASS[Math.round(headingDeg(a, b) / 45) % 8]!;
/**
 * About a fifth of New Taipei boarding sides have no "(向X)" in the address, so no compass side. Derive it from the way the buses
 * travel: toward the next stop (at least 15 m away), else from the previous one. Mutates the freshly parsed index.
 */
export function inferBearings(ix: StaticIndex): number {
  let n = 0;
  for (const loc of Object.values(ix.locations)) {
    if (loc.bearing) continue;
    for (const v of ix.visitsByLocation[loc.id] ?? []) {
      const seq = ix.sequences[`${v.routeId}:${v.direction}`] ?? [],
        i = seq.findIndex(x => x.stopId === v.stopId);
      const near = (ids: ((typeof seq)[number] | undefined)[]) =>
        ids.map(x => (x ? ix.locations[x.locationId] : undefined)).find(o => o && distM(loc.lat, loc.lon, o.lat, o.lon) >= 15);
      const next = near([seq[i + 1], seq[i + 2]]),
        prev = near([seq[i - 1], seq[i - 2]]);
      if (next) {
        loc.bearing = bearingTo(loc, next);
        n++;
        break;
      }
      if (prev) {
        loc.bearing = bearingTo(prev, loc);
        n++;
        break;
      }
    }
  }
  return n;
}

/** Two angles on the 8-way compass are compatible when equal, adjacent (45 deg apart), or either is unknown. */
const compatible = (a: string, b: string): boolean => {
  const i = COMPASS.indexOf(a),
    j = COMPASS.indexOf(b);
  if (i < 0 || j < 0) return true;
  const d = Math.abs(i - j);
  return d <= 1 || d === 7;
};
export const DUPLICATE_RADIUS_M = 20;
/** A leg within SAME_WAY_DEG of the matching leg is the same way; every comparable leg more than OPPOSED_DEG off is the other way. */
const SAME_WAY_DEG = 45,
  OPPOSED_DEG = 135;
const degBetween = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
/** How a bus travels through a stop: the leg in from the stop before and the leg out to the stop after, in degrees (null when unknown). */
export interface Legs {
  in: number | null;
  out: number | null;
}
/**
 * The legs of each interior visit at each location: in from the stop before, out to the stop after (each the nearest at least 15 m
 * away, up to two along). The two are kept apart because a bus that turns at the stop comes in one way and leaves another; a single
 * chord from the stop before to the stop after reads that turn as a third direction. A route's first and last stops are left out: buses
 * turn round there. Locations with no interior visit have no entry. `only`: just these locations (the rest are skipped, which is cheaper).
 */
export function travelLegs(ix: StaticIndex, only?: ReadonlySet<string>): Map<string, Legs[]> {
  const out = new Map<string, Legs[]>();
  for (const seq of Object.values(ix.sequences)) {
    const at = (j: number) => (j >= 0 && j < seq.length ? ix.locations[seq[j]!.locationId] : undefined);
    for (let i = 1; i < seq.length - 1; i++) {
      const id = seq[i]!.locationId;
      if (only && !only.has(id)) continue;
      const me = ix.locations[id];
      if (!me) continue;
      const near = (js: number[]) => js.map(at).find(o => o && distM(me.lat, me.lon, o.lat, o.lon) >= 15);
      const prev = near([i - 1, i - 2]),
        next = near([i + 1, i + 2]);
      if (!prev && !next) continue;
      (out.get(id) ?? out.set(id, []).get(id)!).push({ in: prev ? headingDeg(prev, me) : null, out: next ? headingDeg(me, next) : null });
    }
  }
  return out;
}
const pairs = (n: Legs, t: Legs): [number, number][] =>
  (
    [
      [n.in, t.in],
      [n.out, t.out],
    ] as const
  ).filter((p): p is [number, number] => p[0] !== null && p[1] !== null);
/**
 * How a New Taipei location's buses travel relative to a Taipei location's, leg in against leg in and leg out against leg out.
 * A New Taipei visit agrees when a leg is within 45 deg of the same leg of some Taipei visit, and is opposed when, against every Taipei
 * visit, every comparable leg is more than 135 deg off. `agree`: every visit agrees, or most do and none is opposed. `opposed`: at least
 * half are opposed (one odd route, such as one turning off at the stop, is not enough). `unclear`: neither. `unknown`: a side has no legs.
 */
export type HeadingVerdict = 'agree' | 'opposed' | 'unclear' | 'unknown';
export function headingVerdict(nv: Legs[] | undefined, tv: Legs[] | undefined): HeadingVerdict {
  if (!nv?.length || !tv?.length) return 'unknown';
  let agree = 0,
    opposed = 0;
  for (const n of nv) {
    if (tv.some(t => pairs(n, t).some(([a, b]) => degBetween(a, b) <= SAME_WAY_DEG))) agree++;
    else if (
      tv.every(t => {
        const p = pairs(n, t);
        return p.length > 0 && p.every(([a, b]) => degBetween(a, b) > OPPOSED_DEG);
      })
    )
      opposed++;
  }
  if (opposed && opposed * 2 >= nv.length) return 'opposed';
  if (agree === nv.length || (agree * 2 > nv.length && !opposed)) return 'agree';
  return 'unclear';
}
/** The published location number of a namespaced id (`tpe:L18071` -> `18071`); null for a synthetic one (`LS<stop id>`), which is no shared identity. */
const locNumber = (id: string): string | null => /:L(\d+)$/.exec(id)?.[1] ?? null;
/**
 * The two feeds both publish some boarding sides (a Taipei stop served by New Taipei routes). Listed twice they would show as two
 * tabs for one kerb. A New Taipei location within 20 m of a Taipei one is the same kerb when:
 *  - it is the same place: the same location number (both cities' rows come from one eBus system, so an equal number at the same spot
 *    is one record, even after one city renames it) or the same name; and
 *  - its buses travel the same way as the Taipei location's (`headingVerdict`, leg in against leg in, leg out against leg out).
 *    Opposite-way traffic never folds, whatever the names and declared sides say. When traffic cannot tell (no legs, or an unclear
 *    mix such as a New Taipei route using the cross street) the old evidence decides: the same name and a compatible declared side,
 *    or, for an equal number, no legs at all.
 * A same-number candidate wins over a same-name one, then the nearest. The folded location's visits move onto the Taipei location
 * (stop ids, so ETA joins, are untouched) and its id is recorded in `a.locationAliases`, so a favourite saved under it follows.
 * Mutates both indexes. Returns how many locations were folded.
 */
export function foldDuplicateLocations(a: StaticIndex, b: StaticIndex): number {
  const cell = (lat: number, lon: number) => `${Math.floor(lat * 2000)}:${Math.floor(lon * 2000)}`,
    grid = new Map<string, string[]>();
  for (const l of Object.values(a.locations)) {
    const k = cell(l.lat, l.lon);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(l.id);
  }
  // Legs before anything moves: they read each index's own sequences and locations.
  const ah = travelLegs(a),
    bh = travelLegs(b);
  let folded = 0;
  for (const loc of Object.values(b.locations)) {
    let best: { id: string; d: number; sameNo: boolean } | null = null;
    const cy = Math.floor(loc.lat * 2000),
      cx = Math.floor(loc.lon * 2000);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const id of grid.get(`${cy + i}:${cx + j}`) ?? []) {
          const t = a.locations[id]!,
            sameNo = locNumber(id) !== null && locNumber(id) === locNumber(loc.id),
            sameName = t.name === loc.name;
          if (!sameNo && !sameName) continue;
          const d = distM(loc.lat, loc.lon, t.lat, t.lon);
          if (d > DUPLICATE_RADIUS_M) continue;
          const v = headingVerdict(bh.get(loc.id), ah.get(id));
          const ok = v === 'agree' || (v === 'unknown' && sameNo) || (v !== 'opposed' && sameName && compatible(t.bearing, loc.bearing));
          if (!ok) continue;
          if (!best || (sameNo && !best.sameNo) || (sameNo === best.sameNo && d < best.d)) best = { id, d, sameNo };
        }
    if (!best) continue;
    const target = a.locations[best.id]!;
    for (const v of b.visitsByLocation[loc.id] ?? []) {
      v.locationId = target.id;
      (a.visitsByLocation[target.id] ??= []).push(v);
    }
    if (!target.bearing && loc.bearing) target.bearing = loc.bearing;
    if (!target.nameEn && loc.nameEn) target.nameEn = loc.nameEn;
    (a.locationAliases ??= {})[loc.id] = target.id;
    delete b.locations[loc.id];
    delete b.visitsByLocation[loc.id];
    folded++;
  }
  return folded;
}

/** Combine per-source indexes. Namespaces keep ids disjoint; duplicate boarding sides are folded into `a`'s (the Taipei one). Stats add up and the first index supplies the feed clock. */
export function mergeIndexes(a: StaticIndex, b: StaticIndex): StaticIndex {
  const aa = structuredClone(a),
    bb = structuredClone(b);
  foldDuplicateLocations(aa, bb);
  return {
    ...aa,
    sources: [...new Set([...(a.sources ?? ['tpe']), ...(b.sources ?? [])])],
    locations: { ...aa.locations, ...bb.locations },
    routes: { ...aa.routes, ...bb.routes },
    ...(aa.routeIdByPath || bb.routeIdByPath ? { routeIdByPath: { ...aa.routeIdByPath, ...bb.routeIdByPath } } : {}),
    visitsByLocation: { ...aa.visitsByLocation, ...bb.visitsByLocation },
    sequences: { ...aa.sequences, ...bb.sequences },
    stats: {
      visits: a.stats.visits + b.stats.visits,
      droppedVisits: a.stats.droppedVisits + b.stats.droppedVisits,
      syntheticLocations: a.stats.syntheticLocations + b.stats.syntheticLocations,
    },
  };
}

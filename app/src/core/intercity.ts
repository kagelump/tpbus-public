// The Highway Bureau's intercity buses (source `kl`): their static data and timetable come as one bundle built by a pipeline
// (`geo/intercity.json.gz`, not in this repository), which the data core lays over the index it posts (`withIntercity`), and their road
// shapes as `geo/route-shapes-kl.json`. The Taipei–Keelung families have live times from Keelung eBus, one request per route direction
// (services/intercity.ts); every other direction has no `live` path and shows its timetable only. The timetable is the labelled fallback
// (core/intercity-schedule.ts, core/intercity-arrivals.ts). Ids carry the `kl:` namespace and never join city ids by number; a stop
// shared with Taipei or New Taipei is the city's own location id, so the intercity routes appear at the existing boarding side.
import type { Direction, Id, Route, RouteVisit, StaticIndex, StopLocation } from './types';

export const INTERCITY_SOURCE = 'kl';
export const INTERCITY_FORMAT = 'intercity/1';
/** An intercity id (route, stop, location). */
export const isIntercityId = (id: string): boolean => id.startsWith('kl:');
/** A row from a city ETA feed (Taipei, New Taipei); intercity rows carry their own clock and tier and stay out of the city clocks. */
export const isCityRow = (a: { routeId: Id }): boolean => !isIntercityId(a.routeId);
/** `${routeId}:${direction}`, as StaticIndex.sequences. */
export const patternKey = (routeId: Id, direction: Direction): string => `${routeId}:${direction}`;

/** One Keelung eBus direction serving a pattern. */
export interface IntercityLivePath {
  /** The Keelung eBus path id. */
  path: number;
  /** The Highway Bureau sub-route it is, e.g. `181302`. */
  subRoute: string;
  /** For each Keelung eBus row `seq` (0-based), the index into the pattern's sequence, or -1 when no visit matches it. */
  seq: number[];
}
/** One published trip. */
export interface IntercityTrip {
  /** The weekdays it runs (Taipei): bit d set for weekday d, Sunday = 0 … Saturday = 6. */
  days: number;
  /** Minute of the service day (Taipei; 1440 and over after midnight) at each index of the pattern's sequence; null where unknown. */
  at: (number | null)[];
  /** Some times were interpolated between published timepoints. */
  est?: true;
  sub: string;
}
/** A headway-only window, minutes of the service day at the route's first stop. */
export interface IntercityHeadway {
  days: number;
  start: number;
  end: number;
  min: number;
  max: number;
  sub: string;
}
export interface IntercityTimetable {
  trips: IntercityTrip[];
  headways: IntercityHeadway[];
  /** Taipei dates (`YYYY-MM-DD`) with no service at all. */
  noService: string[];
}
/** The pipeline's output. */
export interface IntercityBundle {
  format: typeof INTERCITY_FORMAT;
  builtAt: string;
  timetableUpdatedAt: string | null;
  /** Every location the sequences use: new `kl:` ones, and copies of the shared city ones (added only where the index lacks them). */
  locations: Record<Id, StopLocation>;
  routes: Record<Id, Route>;
  sequences: Record<string, RouteVisit[]>;
  live: Record<string, IntercityLivePath[]>;
  timetable: Record<string, IntercityTimetable>;
}
/** What the page needs beyond the index: the live paths and the timetable, by pattern key. */
export interface IntercityExtras {
  builtAt: string;
  timetableUpdatedAt: string | null;
  live: Record<string, IntercityLivePath[]>;
  timetable: Record<string, IntercityTimetable>;
}

/** A bundle that has the shape this app reads, or null (a missing file, an old or foreign format). */
export function intercityBundle(raw: unknown): IntercityBundle | null {
  const b = raw as Partial<IntercityBundle> | null;
  if (!b || typeof b !== 'object' || b.format !== INTERCITY_FORMAT) return null;
  for (const k of ['locations', 'routes', 'sequences', 'live', 'timetable'] as const) if (!b[k] || typeof b[k] !== 'object') return null;
  return b as IntercityBundle;
}

/**
 * The index with the intercity routes laid over it: their routes and sequences, their visits at each boarding location (a shared kerb is
 * the city's own location, so the intercity rows join that side), the locations the index lacks, and the live paths and timetable. A
 * visit whose location is in neither, or where riders may only get off (`alightOnly`), is left out of its location's list (its sequence
 * keeps it), so a stop never offers a coach nobody can board there. Pure; the input is not changed.
 */
export function withIntercity(index: StaticIndex, bundle: IntercityBundle | null): StaticIndex {
  if (!bundle || index.sources?.includes(INTERCITY_SOURCE)) return index;
  const locations = { ...index.locations };
  for (const [id, l] of Object.entries(bundle.locations)) locations[id] ??= l;
  const visitsByLocation = { ...index.visitsByLocation };
  const sequences = { ...index.sequences };
  const routes = { ...index.routes };
  for (const [key, seq] of Object.entries(bundle.sequences)) {
    const routeId = seq[0]?.routeId;
    if (!routeId || !bundle.routes[routeId]) continue;
    sequences[key] = seq;
    for (const v of seq) {
      if (!locations[v.locationId] || v.alightOnly) continue;
      const at = visitsByLocation[v.locationId];
      visitsByLocation[v.locationId] = at ? [...at, v] : [v];
    }
  }
  for (const [id, r] of Object.entries(bundle.routes)) routes[id] = r;
  return {
    ...index,
    sources: [...(index.sources ?? ['tpe']), INTERCITY_SOURCE],
    locations,
    routes,
    sequences,
    visitsByLocation,
    intercity: { builtAt: bundle.builtAt, timetableUpdatedAt: bundle.timetableUpdatedAt, live: bundle.live, timetable: bundle.timetable },
  };
}

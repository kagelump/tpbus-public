// The scheduled layer: every bus that is not on a city ETA feed (Taipei, New Taipei). Its static data and timetable come as bundles built
// by a pipeline (not in this repository), which the data core lays over the index it posts (`withScheduled`): the boot bundle
// `geo/intercity.json.gz` (the Highway Bureau's Taipei–Keelung coaches, source `kl`, always loaded) and the region bundles listed in
// `geo/sched/regions.json` (core/sched-regions.ts), loaded on demand, each a county's city buses plus a copy of every Highway Bureau
// route (`thb:`) that stops there. Road shapes are `geo/route-shapes-<source>.json`. The Taipei–Keelung families have live times from
// Keelung eBus, one request per route direction (services/intercity.ts); every other direction has no `live` path and shows its
// timetable only. The timetable is the labelled fallback (core/intercity-schedule.ts, core/intercity-arrivals.ts). Ids carry their
// source's namespace (`kl:`, `kee:`, `thb:` …) and never join city ids by number; a stop shared with another source is that source's
// own location id (the bundle carries a copy of its record), so the scheduled routes appear at the existing boarding side.
import type { Direction, Id, Route, RouteVisit, StaticIndex, StopLocation } from './types';

export const INTERCITY_SOURCE = 'kl';
export const INTERCITY_FORMAT = 'intercity/1';
/** The sources with a city ETA feed. Every other source is the scheduled layer. */
export const CITY_SOURCES: readonly string[] = ['tpe', 'ntpc'];
/** The source namespace of an id: the text before its first ':' (`kee:R1` → `kee`), or '' when it has none. */
export const sourceOfId = (id: string): string => {
  const i = id.indexOf(':');
  return i > 0 ? id.slice(0, i) : '';
};
/** A source with a city ETA feed (`tpe`, `ntpc`). Active Journey, reminders and the ride preflight serve only these. */
export const isCitySource = (source: string): boolean => CITY_SOURCES.includes(source);
/**
 * An id (route, stop, location) of the scheduled layer: its source is not a city feed (`kl:`, `kee:`, `thb:` …). An id with no
 * namespace is a city id (an old Taipei-only cache).
 */
export const isScheduledId = (id: string): boolean => {
  const source = sourceOfId(id);
  return source !== '' && !isCitySource(source);
};
/** A row from a city ETA feed (Taipei, New Taipei); scheduled rows carry their own clock and tier and stay out of the city clocks. */
export const isCityRow = (a: { routeId: Id }): boolean => !isScheduledId(a.routeId);
/** `${routeId}:${direction}`, as StaticIndex.sequences. */
export const patternKey = (routeId: Id, direction: Direction): string => `${routeId}:${direction}`;

/**
 * One live direction serving a pattern: a Keelung eBus path (no `feed`), a direction of another site on the same vendor API (`feed`),
 * such as Tainan's bus site (`tn`, 2384.tainan.gov.tw), asked by route id and `goback`, or a direction of Taoyuan's bus site (`ty`,
 * tao.ibus.lhy.com.tw), asked by its route id alone (one id per direction).
 */
export interface IntercityLivePath {
  /** The Keelung eBus path id; with `feed`, that site's route id (Tainan: the TDX RouteID, e.g. 2105; Taoyuan: the number in the
   *  site's `LHY<n>` id, which is the TDX RouteID followed by 1 for Direction 0 or a loop and 2 for Direction 1, e.g. 1881; Hsinchu, Yunlin:
   *  the TDX SubRouteID read as a base-36 number, core/live-feed-ids hcPath; Taichung: the TDX RouteID, which is the site's route `xno`; TaiwanBus: the TDX SubRouteID read as base 36, core/live-feed-ids). */
  path: number;
  /** The Highway Bureau sub-route it is, e.g. `181302`; with `feed`, the first of `subs`. */
  subRoute: string;
  /** For each Keelung eBus row `seq` (0-based), the index into the pattern's sequence, or -1 when no visit matches it. Empty with `feed`:
   *  those rows are mapped by stop id (services/intercity). */
  seq: number[];
  /** Another site on the Keelung eBus vendor API. */
  feed?: LiveFeed;
  /** With `feed`: which way along the route (0 or 1; a loop answers on 0). */
  goback?: 0 | 1;
  /** With `feed`: the sub-routes (TDX SubRouteID) whose rows belong to this pattern. */
  subs?: string[];
}
/** Live sites other than Keelung eBus: `tn` is Tainan's (2384.tainan.gov.tw, the Keelung eBus vendor API), `ty` Taoyuan's
 *  (tao.ibus.lhy.com.tw, its own JSON API: core/ty-eta), `hz`, `hq` and `yl` Hsinchu City's, Hsinchu County's and Yunlin's (one JSON API: core/hc-eta), `tc` Taichung's (citybus.taichung.gov.tw,
 *  GraphQL: core/tc-eta), `tb` the Highway Bureau's TaiwanBus (www.taiwanbus.tw: other counties' city buses, core/tb-eta). */
export type LiveFeed = 'tn' | 'ty' | 'hz' | 'hq' | 'yl' | 'tc' | 'tb';
/** The key a live direction's download and rows are held under: the Keelung eBus path id, or `<feed>:<route>:<goback>`. */
export const liveKey = (p: Pick<IntercityLivePath, 'path' | 'feed' | 'goback'>): string =>
  p.feed ? `${p.feed}:${p.path}:${p.goback ?? 0}` : String(p.path);
/** One published trip. */
export interface IntercityTrip {
  /** The weekdays it runs (Taipei): bit d set for weekday d, Sunday = 0 … Saturday = 6. */
  days: number;
  /** On a public holiday (core/holidays.ts): 1 runs, 0 does not. Absent: the source does not say, or its weekday already says it. */
  hol?: 0 | 1;
  /** Minute of the service day (Taipei; 1440 and over after midnight) at each index of the pattern's sequence; null where unknown. */
  at: (number | null)[];
  /** Some times were interpolated between published timepoints. */
  est?: true;
  sub: string;
}
/** A headway-only window, minutes of the service day at the route's first stop. */
export interface IntercityHeadway {
  days: number;
  /** As a trip's. */
  hol?: 0 | 1;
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
/** The pipeline's output: the boot bundle, or a region bundle (`region` set). */
export interface IntercityBundle {
  format: typeof INTERCITY_FORMAT;
  /** The region this bundle is (core/sched-regions.ts); required in a file the region manifest lists, absent in the boot bundle. */
  region?: string;
  builtAt: string;
  timetableUpdatedAt: string | null;
  /** Every location the sequences use: its own source's, and copies of other sources' shared ones (added only where the index lacks them). */
  locations: Record<Id, StopLocation>;
  routes: Record<Id, Route>;
  sequences: Record<string, RouteVisit[]>;
  live: Record<string, IntercityLivePath[]>;
  timetable: Record<string, IntercityTimetable>;
}
/** When one laid bundle was built. */
export interface ScheduledBuild {
  builtAt: string;
  timetableUpdatedAt: string | null;
}
/** What the page needs beyond the index: the live paths and the timetable of every laid bundle, by pattern key. */
export interface IntercityExtras {
  /** The bundles laid over this index, by region (`kl` for the boot bundle), in the order laid. */
  regions: string[];
  /** Each laid bundle's build times, by region. */
  builds: Record<string, ScheduledBuild>;
  live: Record<string, IntercityLivePath[]>;
  timetable: Record<string, IntercityTimetable>;
}
/** The region a bundle stands for: its `region`, or `kl` for the boot bundle. */
export const bundleRegion = (b: Pick<IntercityBundle, 'region'>): string => b.region ?? INTERCITY_SOURCE;

/** A bundle that has the shape this app reads, or null (a missing file, an old or foreign format). */
export function intercityBundle(raw: unknown): IntercityBundle | null {
  const b = raw as Partial<IntercityBundle> | null;
  if (!b || typeof b !== 'object' || b.format !== INTERCITY_FORMAT) return null;
  for (const k of ['locations', 'routes', 'sequences', 'live', 'timetable'] as const) if (!b[k] || typeof b[k] !== 'object') return null;
  if (b.region !== undefined && typeof b.region !== 'string') return null;
  return b as IntercityBundle;
}

/** A region file the manifest lists as `region`: an `intercity/1` bundle that names that region, else null (a mislabelled or old file). */
export function regionBundle(raw: unknown, region: string): IntercityBundle | null {
  const b = intercityBundle(raw);
  return b && b.region === region ? b : null;
}

/** The boot bundle alone laid over the index (`withScheduled`). */
export const withIntercity = (index: StaticIndex, bundle: IntercityBundle | null): StaticIndex =>
  withScheduled(index, bundle ? [bundle] : []);

/**
 * The index with the scheduled bundles laid over it: their routes and sequences, their visits at each boarding location (a shared kerb
 * is the other source's own location, so the scheduled rows join that side), the locations the index lacks, and the live paths and
 * timetables. A visit whose location is in neither, where riders may only get off (`alightOnly`), or where a pattern that is not a loop
 * ends, is left out of its location's list (its sequence keeps it), so a stop never offers a coach nobody can board there. A route or pattern several bundles carry (a `thb:`
 * coach in every county it serves) is laid once, from the first bundle that has it, so no visit is listed twice. A bundle whose region
 * is already laid over `index` is skipped. Laying cannot be undone: the data core lays the bundles it holds over the bare index each
 * time it posts one, so a dropped region is simply not laid. Pure; the input is not changed.
 */
export function withScheduled(index: StaticIndex, bundles: readonly IntercityBundle[]): StaticIndex {
  const laid = new Set(index.intercity?.regions ?? []);
  const fresh: IntercityBundle[] = [];
  for (const b of bundles) {
    const region = bundleRegion(b);
    if (laid.has(region)) continue;
    laid.add(region);
    fresh.push(b);
  }
  if (!fresh.length) return index;
  const locations = { ...index.locations };
  const visitsByLocation = { ...index.visitsByLocation };
  const sequences = { ...index.sequences };
  const routes = { ...index.routes };
  const sources = new Set(index.sources ?? ['tpe']);
  const prev = index.intercity;
  const extras: IntercityExtras = {
    regions: [...(prev?.regions ?? [])],
    builds: { ...prev?.builds },
    live: { ...prev?.live },
    timetable: { ...prev?.timetable },
  };
  const touched = new Set<Id>(); // locations a fresh pattern stops at
  for (const bundle of fresh) {
    const region = bundleRegion(bundle);
    for (const [id, l] of Object.entries(bundle.locations)) locations[id] ??= l;
    for (const [key, seq] of Object.entries(bundle.sequences)) {
      const routeId = seq[0]?.routeId;
      if (!routeId || !bundle.routes[routeId] || sequences[key]) continue; // a pattern another bundle already laid
      sequences[key] = seq;
      const end = endsHere(seq, locations);
      for (const v of seq) {
        if (locations[v.locationId]) touched.add(v.locationId);
        if (!locations[v.locationId] || v.alightOnly || v === end) continue;
        const at = visitsByLocation[v.locationId];
        visitsByLocation[v.locationId] = at ? [...at, v] : [v];
      }
    }
    for (const [id, r] of Object.entries(bundle.routes)) {
      routes[id] ??= r;
      const source = sourceOfId(id);
      if (source) sources.add(source);
    }
    if (!bundle.region) sources.add(INTERCITY_SOURCE);
    for (const [key, l] of Object.entries(bundle.live)) extras.live[key] ??= l;
    for (const [key, t] of Object.entries(bundle.timetable)) extras.timetable[key] ??= t;
    extras.regions.push(region);
    extras.builds[region] = { builtAt: bundle.builtAt, timetableUpdatedAt: bundle.timetableUpdatedAt };
  }
  markDropOffOnly(locations, touched, visitsByLocation, index.locations);
  return { ...index, sources: [...sources], locations, routes, sequences, visitsByLocation, intercity: extras };
}

/**
 * The pattern's last visit when the coach ends its trip there, so nobody boards it: null on a loop, whose first and last visits are
 * the same kerb or the same place (by name), as riders board there to go round.
 */
function endsHere(seq: readonly RouteVisit[], locations: Record<Id, StopLocation>): RouteVisit | null {
  const first = seq[0],
    last = seq.at(-1);
  if (!first || !last || first === last) return null;
  if (first.locationId === last.locationId) return null;
  const a = locations[first.locationId]?.name ?? first.name,
    b = locations[last.locationId]?.name ?? last.name;
  return a === b ? null : last;
}

/**
 * Flag (`dropOffOnly`) each of `ids` that buses stop at but nobody can board at (no visit in its list: only set-down visits reached
 * it), and clear the flag where a later bundle added a boarding visit. Only the bundles' own kerbs are flagged: a city stop that
 * `before` (the index laid over) already had is left as it is, its city visits being the city feed's to give. A changed location is
 * a copy, so the bundles stay unchanged.
 */
function markDropOffOnly(
  locations: Record<Id, StopLocation>,
  ids: Iterable<Id>,
  visitsByLocation: Record<Id, RouteVisit[]>,
  before: Record<Id, StopLocation>,
): void {
  for (const id of ids) {
    const l = locations[id]!,
      had = before[id],
      dropOff = !visitsByLocation[id]?.length && (!had || !!had.dropOffOnly);
    if (dropOff === !!l.dropOffOnly) continue;
    if (dropOff) locations[id] = { ...l, dropOffOnly: true };
    else {
      const { dropOffOnly: _was, ...rest } = l;
      locations[id] = rest;
    }
  }
}

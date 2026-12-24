// Renderer-agnostic domain contracts. Everything here is JSON-serialisable (IndexedDB / Worker safe).
import type { IntercityExtras } from './intercity';
/** The one spelling of a city (ports/); every other city type is an alias of it. */
export type { City } from '../ports';
import type { City } from '../ports';
/** Namespaced ids, e.g. `tpe:1234`; never numbers, never joined by name. */
export type Id = string;
export type Direction = 0 | 1; // 0 = toward route destination (去程), 1 = toward route departure (返程)

/** A physical boarding place (one side of a street). The identity the product saves. Never joined by name. */
export interface StopLocation {
  id: Id;
  synthetic?: boolean;
  name: string;
  address: string;
  lat: number;
  lon: number;
  bearing: string;
  /** English name joined from GetStop by the exact stopLocationId (GetStopLocation has none). Optional for old caches. */
  nameEn?: string;
  /**
   * Every bus that stops here only lets riders off (a coach's set-down stop): nobody can board here. Set on the laid index by
   * core/intercity `withScheduled`, never stored. Such a kerb is a place of its own, kept off the map (core/group.ts).
   */
  dropOffOnly?: true;
}

/** Service window published for ONE direction. Absent fields mean the source did not provide them. */
export interface RouteService {
  /** First/last departure clock for this direction, normalised to HH:mm when parseable. */
  first: string | null;
  last: string | null;
  /** Raw peak/off-peak headways, e.g. "0508" = 5–8 minutes. */
  peakHeadway: string | null;
  offPeakHeadway: string | null;
  /** Source frequency note (headwayDesc); usually not direction-specific. */
  note: string | null;
  /**
   * The 假日 (weekend; whether public holidays too is not published) window and headways, the same forms as the weekday ones. Null: not published; a route that
   * publishes a weekday window and no holiday one does not run at weekends. Absent on indexes cached before these were read.
   */
  holidayFirst?: string | null;
  holidayLast?: string | null;
  holidayPeakHeadway?: string | null;
  holidayOffPeakHeadway?: string | null;
  /** Fields where path-branch rows of this route id disagreed. Those fields are null: never one branch's value shown as the route's. */
  varies?: (
    | 'first'
    | 'last'
    | 'peakHeadway'
    | 'offPeakHeadway'
    | 'note'
    | 'holidayFirst'
    | 'holidayLast'
    | 'holidayPeakHeadway'
    | 'holidayOffPeakHeadway'
  )[];
}
export interface Route {
  id: Id;
  name: string;
  departure: string;
  destination: string;
  operator: string;
  /** English source names from GetRoute. Absent when the source/cache did not supply them. */
  nameEn?: string;
  departureEn?: string;
  destinationEn?: string;
  /** Legacy route-level fields, kept for older cached indexes. Never use as a direction-specific service window. */
  headway?: string;
  firstLast?: string;
  /** Direction-specific service windows from GetRoute (goFirst/goLast vs backFirst/backLast). Optional for old caches. */
  service?: Partial<Record<Direction, RouteService>>;
  /** GetRoute lists path variants (e.g. 經/不經 X) as extra rows under one route Id; stops/ETAs only reference the Id. */
  variants?: string[];
  /** English labels for `variants`, parallel by index; individual entries may be empty. */
  variantsEn?: string[];
  /** Exact eBus page IDs for the parent and all live-feed service paths. Missing on old indexes. */
  servicePaths?: RouteServicePaths;
  /** Adult (全票) one-way fare range in NT$ over the route's published fare table; `{min: 0, max: 0}` is a free bus. Absent when the source has none. */
  fare?: { min: number; max: number };
  /** The city route's fare in words, one per distinct branch value (GetRoute ticketPriceDescriptionZh: 一段票, 兩段票, 免費, 依里程計費…).
   *  The fare engine checks the fare feed against it (core/fares/greater-taipei.ts). Absent on older indexes and when the source has none. */
  fareNotes?: string[];
  /** The source lists this route as TPASS (月票) eligible. Only ever `true`: absence means not listed, not ineligible. */
  tpass?: true;
  /** Operator customer-service phone, as the source prints it. */
  operatorPhone?: string;
}
export interface RouteServicePaths {
  parentPageId: string;
  paths: Record<Id, string>;
  /** Official service names by path id (`GetRoute` `pathAttributeName` / `pathAttributeEname`, trimmed). Presentation only. */
  labels?: Record<Id, RideServiceLabel>;
}
/** One service's official name. `en` is often the same for every service of a route, so callers fall back to `zh` for ties. */
export interface RideServiceLabel {
  zh: string;
  en: string;
}
/** One stop occurrence on a route pattern. `stopId` is the ETA join key; `locationId` is the physical place. */
export interface RouteVisit {
  routeId: Id;
  stopId: Id;
  direction: Direction;
  seq: number;
  locationId: Id;
  name: string;
  /** This occurrence's own GetStop.nameEn. Kept separately from the location name, even when they differ. */
  nameEn?: string;
  /** Riders may only get off here (an intercity coach's set-down stop, TDX `StopBoarding` -1): the visit stays in its route's sequence,
   *  but the stop's own list of departures leaves it out (core/intercity.ts `withIntercity`). Absent on city routes. */
  alightOnly?: true;
}

/** Marks an index built by the bilingual parser. Missing on indexes cached before issue #9. */
export const STATIC_I18N_VERSION = 1;
export interface StaticIndex {
  version: 1;
  /** 1 = built/upgraded by the bilingual parser. Absent on older cached or seed indexes. */
  i18nVersion?: number;
  /** Data sources merged into this index ('tpe' = Taipei City, 'ntpc' = New Taipei City). Absent on indexes built before New Taipei support, which are Taipei-only. */
  sources?: string[];
  builtAt: number; // ms epoch when this index was built
  sourceUpdatedAt: string; // feed clock, as published
  locations: Record<Id, StopLocation>;
  routes: Record<Id, Route>;
  /** Branch id (`tpe:P<pathAttributeId>`) -> Route id. The live bus feed identifies a bus's route by branch id, and only a minority of branch ids equal the route id. Absent on older cached indexes. */
  routeIdByPath?: Record<string, Id>;
  visitsByLocation: Record<Id, RouteVisit[]>;
  stats: { visits: number; droppedVisits: number; syntheticLocations: number };
  sequences: Record<string, RouteVisit[]>; // key `${routeId}:${direction}`, ordered by seq
  /**
   * A location id that is not in `locations` because it was folded into another location of the same kerb -> that location's id
   * (another city's: data/ntpc.ts foldDuplicateLocations; the same city's under another name: data/same-kerb.ts). Saved favourites follow it (core/home-store.ts remapFavorites). Absent when nothing folded.
   */
  locationAliases?: Record<Id, Id>;
  /**
   * The intercity layer's live paths and timetable (core/intercity.ts), present when the intercity bundle was merged in. Never persisted:
   * the data core lays it over the index it posts.
   */
  intercity?: IntercityExtras;
}

/** An intersection: boarding places sharing a name within a small radius. Grouping stays keyed by the source Chinese name. */
export interface Place {
  id: Id;
  name: string;
  nameEn?: string;
  lat: number;
  lon: number;
  locations: StopLocation[];
  /** Its kerbs are all drop-off only (StopLocation.dropOffOnly): findable in search and route view, not drawn on the map. */
  dropOffOnly?: true;
}

export type ArrivalStatus = 'eta' | 'not_departed' | 'skipped' | 'last_bus_gone' | 'not_in_service' | 'no_data' | 'unconfirmed';
/**
 * How far an arrival's time can be trusted, by its source (owner decision): `high` a city ETA feed (Taipei, New Taipei),
 * `mid` a relayed live feed (Keelung eBus: staler, and it can freeze), `scheduled` the published timetable. Every time the app shows
 * carries its tier's mark; a timetable time is never shown unlabelled.
 */
export type EtaTier = 'high' | 'mid' | 'scheduled';
/**
 * Why an intercity row shows the timetable: its live feed failed, went stale, is not available on this platform, has no live row, or
 * is still on its first download (`loading`: the row is the timetable, or "loading", until it lands; the poller asks again shortly).
 * `nothing`: no live feed and no timetable cover this direction at all (Kaohsiung), so it never has a time.
 */
export type ScheduleFallback = 'failed' | 'stale' | 'unavailable' | 'none' | 'loading' | 'nothing';
/** Optional exact route direction for a batched arrivals request. Stop views leave it off. */
export interface ArrivalScope {
  routeId: Id;
  direction: Direction;
}
export interface Arrival {
  key: string;
  routeId: Id;
  stopId: Id;
  routeName: string;
  destination: string;
  nextStop: string | null;
  /** Source English names, when supplied. The Chinese fields remain the canonical fallback. */
  routeNameEn?: string;
  destinationEn?: string;
  nextStopEn?: string | null;
  locationId: Id;
  direction: Direction;
  status: ArrivalStatus;
  etaSeconds: number | null; // seconds as of sourceUpdatedAt
  /** Per-arrival source clock; overrides the result-level one (needed when providers are merged). */
  sourceUpdatedAt?: number | null;
  /** The deadline for a near-term prediction even if later snapshots keep repeating it. */
  predictionExpiresAt?: number;
  /** The time's tier (EtaTier). Absent: `high`, a city ETA feed's row. */
  tier?: EtaTier;
  /**
   * `scheduled` rows: when the timetable puts the bus at this stop (ms epoch). Absent on a headway-only row. An `inferred` row's: when
   * the last bus was due here, where that is published for this very stop.
   */
  scheduledAt?: number;
  /** `scheduledAt` is the live site's own word for this bus, not the app's timetable. */
  siteListed?: true;
  /** `scheduled` rows in a headway-only window: the published headway in minutes. */
  headway?: { min: number; max: number };
  /** `scheduled` intercity rows: why the timetable is shown instead of a live time. */
  fallback?: ScheduleFallback;
  /**
   * A `not_in_service` (-4) row whose route direction the same feed shows running today: only this stop has no service today, as at a
   * branch stop not served by today's pattern (#285). It reads 本站今日無班次 / "No service at this stop today" (core/status
   * notInServiceText). Absent: no such evidence, and the row keeps the feed's verbatim 今日未營運.
   */
  routeServedToday?: true;
  /** `last_bus_gone` by its time, or by no bus being on its way, not said by the feed: the last one may still come, late (core/last-bus). */
  inferred?: true;
  /** The bus this row's time is for is the last one here today (core/last-bus). Only when that is sure; absent says nothing. */
  last?: true;
}
/** 'unknown': source clock missing/implausible or device clock skewed; treated like stale, never fresh. */
export type Freshness = 'fresh' | 'aging' | 'stale' | 'unknown';
export interface ArrivalsResult {
  provider: string;
  simulated: boolean;
  arrivals: Arrival[];
  sourceUpdatedAt: number | null;
  /**
   * The New Taipei snapshot's own clock, when New Taipei arrivals were requested. `sourceUpdatedAt` is the Taipei feed's clock whenever a
   * Taipei arrival is present, so a side served by both cities needs both to label its freshness. Unlike an arrival's clock, it is
   * never held back by a repeated forecast.
   */
  ntpcSourceUpdatedAt?: number | null;
  fetchedAt: number; // ms epoch; null = source gave no usable timestamp
  /** True when the shared ETA gate reused a recent download. */
  fromReuse?: boolean;
  /**
   * A feed this result depends on was still downloading when the result was built (New Taipei, past its short grace): its rows show the
   * last snapshot or read "unconfirmed". The poller asks again in a couple of seconds instead of waiting out the normal schedule.
   */
  sourcePending?: boolean;
  /**
   * An intercity direction this result shows was still on its first Keelung eBus download (services/intercity): its rows show the
   * timetable or "loading", marked as loading. Like `sourcePending`, the poller asks again in a couple of seconds.
   */
  intercityPending?: boolean;
  /**
   * Cities whose ETA download failed while the other city served this result. Their rows come from that city's last good
   * download (with its own, older source clock) or, with none, read as unavailable. Absent when every applicable city updated.
   */
  failedSources?: City[];
  /**
   * Distinct usable `routeId|stopId` keys, both cities, in the feeds this result read (New Taipei: its snapshot, so conflicting keys and
   * invalid codes are already gone) that are no visit in the index, any status, live or not. Diagnostic only: such a row names a stop the
   * city's own stop list lacks and carries no position, name or sequence to place it by, so it is not shown. Absent
   * for a route-scoped result.
   */
  unmatchedEtaRows?: number;
}

export interface TransitProvider {
  readonly id: string;
  readonly simulated: boolean;
  loadStatic(signal?: AbortSignal): Promise<StaticIndex>;
  fetchArrivals(index: StaticIndex, locationIds: Id[], signal?: AbortSignal): Promise<ArrivalsResult>;
  /** Split form of fetchArrivals so one downloaded ETA feed can serve several location sets (see data/eta-gate.ts). */
  fetchFeed(signal?: AbortSignal): Promise<unknown>;
  arrivalsFrom(index: StaticIndex, locationIds: Id[], feed: unknown, scope?: ArrivalScope): ArrivalsResult;
}

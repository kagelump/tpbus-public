import { Frame } from './geometry/frame';
import type { RouteDetail } from './route-detail';
import type { Direction, Id, RideServiceLabel, RouteServicePaths } from './types';

export type PageStop = { id: string; lat: number; lon: number };
/** One eBus page: `[go, back]`. `null` marks the direction the service does not operate. */
export type PageOrder = readonly [readonly PageStop[] | null, readonly PageStop[] | null];
export type RideServiceOrders = Readonly<Record<string, PageOrder>>;

/** eBus page ids (`NId`, `pathAttributeNId`). Taipei and New Taipei ids are ten characters and can contain capital letters (`0152000B00`, `040009670A`). */
export const RIDE_SERVICE_PAGE_ID = /^[0-9A-Z]{10}$/;

/** Parse only the site's embedded route data. The page itself is never rendered or executed. */
export function parseRideServiceOrder(html: string, pageId: string): PageOrder | undefined {
  const json = /\bvar routeJsonString = JSON\.stringify\((\{[^\r\n]+\})\);/.exec(html)?.[1];
  if (!json) return;
  try {
    const data = JSON.parse(json);
    if (data.UniRouteId !== pageId) return;
    const go = parseStops(data.GoDirStops);
    const back = parseStops(data.BackDirStops);
    if (go !== undefined && back !== undefined && (go || back)) return [go, back];
  } catch {
    return;
  }
}

const validStop = (id: unknown, lon: unknown, lat: unknown): boolean =>
  typeof id === 'string' &&
  /^\d+$/.test(id) &&
  typeof lon === 'number' &&
  typeof lat === 'number' &&
  Number.isFinite(lon) &&
  Number.isFinite(lat) &&
  Math.abs(lon) <= 180 &&
  Math.abs(lat) < 90;

function parseStops(raw: unknown): PageStop[] | null | undefined {
  // eBus uses explicit null for the non-operating direction of one-direction service pages.
  if (raw === null) return null;
  if (!Array.isArray(raw) || !raw.length || raw.length > 1_000) return;
  const result: PageStop[] = [];
  for (const stop of raw) {
    if (!stop || !validStop(stop.UniStopId, stop.Longitude, stop.Latitude)) return;
    result.push({ id: stop.UniStopId, lon: stop.Longitude, lat: stop.Latitude });
  }
  return result;
}

/** Two stops within 2 m: the tolerance every eBus ↔ displayed and page ↔ page join uses. */
export const aligned = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): boolean => {
  const frame = new Frame(a.lat, a.lon);
  return Math.hypot(frame.x(b.lon), frame.y(b.lat)) <= 2;
};

export function rideServicePageIds(service: RouteServicePaths): string[] {
  return [...new Set([service.parentPageId, ...Object.values(service.paths)])];
}

/** Where a page set came from. Every tier is re-validated against the displayed sequence before use. */
export type RideServiceTier = 'live' | 'cache' | 'bundle';
const TIER_RANK: Record<RideServiceTier, number> = { live: 0, cache: 1, bundle: 2 };
export const weakestTier = (tiers: readonly RideServiceTier[]): RideServiceTier =>
  tiers.reduce<RideServiceTier>((weakest, tier) => (TIER_RANK[tier] > TIER_RANK[weakest] ? tier : weakest), 'live');

export interface RideServiceEvidence {
  /** The weakest tier used across the pages. */
  tier: RideServiceTier;
  /** Oldest page fetch time (ms epoch) used. */
  fetchedAt: number;
  /** Bundle snapshot ISO time when any page came from the bundle. */
  snapshot?: string;
  parentPageId: string;
  /** The exact pages used, in `rideServicePageIds` order. */
  pageIds: string[];
}

/**
 * Per displayed occurrence: `verified` lies in the prefix every applicable service shares in order; `served-by-all` is beyond it but
 * every applicable service lists the same eBus stop exactly once (order not proven, so only a location alert); `not-all-branches` may
 * be skipped by some service.
 */
export type RideStopVerdict = 'verified' | 'served-by-all' | 'not-all-branches';

export interface RideServiceBranch {
  /** The live-feed branch id (`tpe:P162545`), kept for GPS/path resolution. */
  pathId: Id;
  pageId: string;
  /** The page lists this direction. */
  applicable: boolean;
  /** First parent occurrence not matched in prefix order; null when the branch repeats the whole parent order (or is not applicable). */
  divergesAt: number | null;
  /** The branch's own ordered stops for this direction, exact occurrences (repeats kept). */
  order: readonly PageStop[] | null;
  /** The official service name from the path set, when it has one. */
  label?: RideServiceLabel;
}

export interface RideServiceVerdict {
  /** Last occurrence verified across all applicable branches; -1 if none. */
  sharedThrough: number;
  /** One per displayed occurrence. */
  occurrences: readonly RideStopVerdict[];
  branches: readonly RideServiceBranch[];
  /** The parent page's stops for this direction, index = displayed occurrence (aligned within 2 m). */
  parent: readonly PageStop[];
  evidence: RideServiceEvidence;
}

export type RideServiceFailureReason = 'service-unavailable' | 'service-incomplete' | 'service-mismatch';
/** `detail` narrows the cause for diagnostics and the audit; the UI only uses `reason`. */
export type RideServiceFailure =
  /** Network and every stored tier exhausted: nothing is known. */
  | { reason: 'service-unavailable'; detail?: 'paths' | 'pages' }
  /** GetRoute lacks a usable page id for a branch, eBus has no page for it, or no page serves this direction. */
  | {
      reason: 'service-incomplete';
      detail?: 'missing-page-id' | 'too-many-pages' | 'page-unavailable' | 'no-applicable-branch' | 'single-path';
    }
  /** The parent page does not match the displayed sequence. */
  | {
      reason: 'service-mismatch';
      detail?: 'duplicate-sequence' | 'parent-direction' | 'parent-length' | 'parent-alignment' | 'co-located';
    };

export const isRideServiceFailure = (value: RideServiceVerdict | RideServiceFailure | undefined): value is RideServiceFailure =>
  !!value && 'reason' in value;

/**
 * Classify every displayed occurrence from exact eBus stop ids across the parent and each service page. Deterministic on its inputs: the
 * caller passes only pages that passed its freshness rules. Never infers a branch's order from the parent or another branch.
 */
export function verifyRideServiceOrders(
  detail: RouteDetail,
  direction: Direction,
  service: RouteServicePaths,
  orders: RideServiceOrders,
  evidence: RideServiceEvidence,
): RideServiceVerdict | RideServiceFailure {
  const shown = detail.directions[direction];
  const paths = Object.entries(service.paths);
  if (paths.length < 2) return { reason: 'service-incomplete', detail: 'single-path' };
  const parentPage = orders[service.parentPageId];
  if (!parentPage || !paths.every(([, pageId]) => orders[pageId] !== undefined))
    return { reason: 'service-incomplete', detail: 'page-unavailable' };
  if (shown.duplicateSeq) return { reason: 'service-mismatch', detail: 'duplicate-sequence' };
  const parent = parentPage[direction];
  if (!parent) return { reason: 'service-mismatch', detail: 'parent-direction' };
  if (parent.length !== shown.stops.length) return { reason: 'service-mismatch', detail: 'parent-length' };
  if (parent.some((stop, i) => !shown.stops[i]?.location || !aligned(stop, shown.stops[i]!.location!)))
    return { reason: 'service-mismatch', detail: 'parent-alignment' };
  // Co-located but distinct identities cannot be reconciled between city and eBus IDs by ordering alone.
  if (parent.some((stop, i) => parent.slice(0, i).some(other => stop.id !== other.id && aligned(stop, other))))
    return { reason: 'service-mismatch', detail: 'co-located' };

  const branches: RideServiceBranch[] = paths.map(([pathId, pageId]) => {
    const order = orders[pageId]![direction];
    const label = service.labels?.[pathId];
    if (!order) return { pathId, pageId, applicable: false, divergesAt: null, order: null, ...(label ? { label } : {}) };
    const miss = parent.findIndex((stop, i) => order[i]?.id !== stop.id || !aligned(order[i]!, stop));
    return { pathId, pageId, applicable: true, divergesAt: miss < 0 ? null : miss, order, ...(label ? { label } : {}) };
  });
  const applicable = branches.filter(branch => branch.applicable);
  if (!applicable.length) return { reason: 'service-incomplete', detail: 'no-applicable-branch' };
  const sharedThrough = Math.min(...applicable.map(branch => branch.divergesAt ?? parent.length)) - 1;
  const occurrences = parent.map((stop, i): RideStopVerdict => {
    if (i <= sharedThrough) return 'verified';
    // A parent or branch listing the stop twice cannot say which visit the rider means.
    const once = (order: readonly PageStop[]) => order.filter(other => other.id === stop.id && aligned(other, stop)).length === 1;
    const servedByAll = once(parent) && applicable.every(branch => once(branch.order!));
    return servedByAll ? 'served-by-all' : 'not-all-branches';
  });
  return { sharedThrough, occurrences, branches, parent, evidence };
}

/** Stops in a snapshot page: `[UniStopId, longitude, latitude, name?]`, in page order (occurrence = index). */
export type RideServiceSnapshotStop = readonly [id: string, lon: number, lat: number, name?: string];
export interface RideServiceSnapshotPage {
  go: readonly RideServiceSnapshotStop[] | null;
  back: readonly RideServiceSnapshotStop[] | null;
}
export interface RideServiceSnapshot {
  v: 1;
  /** ISO time of the capture. */
  snapshot: string;
  /** Path sets at capture time, both namespaces, by exact route id. */
  routes: Record<Id, RouteServicePaths>;
  pages: Record<string, RideServiceSnapshotPage>;
}

function snapshotStops(raw: unknown): PageStop[] | null | undefined {
  if (raw === null) return null;
  if (!Array.isArray(raw) || !raw.length || raw.length > 1_000) return;
  const result: PageStop[] = [];
  for (const stop of raw) {
    if (!Array.isArray(stop) || !validStop(stop[0], stop[1], stop[2])) return;
    result.push({ id: stop[0], lon: stop[1], lat: stop[2] });
  }
  return result;
}

/** One snapshot page as an order, or undefined when malformed. */
export function rideServiceOrderFromSnapshotPage(page: RideServiceSnapshotPage | undefined): PageOrder | undefined {
  if (!page) return;
  const go = snapshotStops(page.go);
  const back = snapshotStops(page.back);
  if (go === undefined || back === undefined || (!go && !back)) return;
  return [go, back];
}

/** The exact pages from a snapshot, or undefined when any is missing or malformed. Never substitutes another page. */
export function rideServiceOrdersFromSnapshot(snapshot: RideServiceSnapshot, pageIds: readonly string[]): RideServiceOrders | undefined {
  const orders: Record<string, PageOrder> = {};
  for (const id of pageIds) {
    const order = rideServiceOrderFromSnapshotPage(Object.hasOwn(snapshot.pages ?? {}, id) ? snapshot.pages[id] : undefined);
    if (!order) return;
    orders[id] = order;
  }
  return orders;
}

/** Same parent page and the same `pathId → pageId` map (labels are presentation and ignored). A stored page may only stand in when its route's path set is unchanged. */
export function sameServicePaths(a: RouteServicePaths | undefined, b: RouteServicePaths | undefined): boolean {
  if (!a || !b || a.parentPageId !== b.parentPageId) return false;
  const keys = Object.keys(a.paths);
  return keys.length === Object.keys(b.paths).length && keys.every(key => Object.hasOwn(b.paths, key) && b.paths[key] === a.paths[key]);
}

import type { RideServiceResult } from './ride-reminder';
import {
  rideServiceOrderFromSnapshotPage,
  rideServicePageIds,
  sameServicePaths,
  verifyRideServiceOrders,
  weakestTier,
  type PageOrder,
  type RideServiceSnapshot,
  type RideServiceSnapshotPage,
  type RideServiceTier,
} from './ride-service-order';
import type { RouteDetail } from './route-detail';
import type { City, Direction, Id, RouteServicePaths } from './types';

/** Freshness and time budgets for the service-order preflight (see docs/ride-reminder-design.md, "Route snapshots"). */
export const RIDE_SERVICE_LIMITS = {
  /** A path set (GetRoute) is usable for this long: the static index refresh period. */
  pathsMaxAgeMs: 24 * 3600_000,
  /** A stored page is used without a successful live fetch for at most this long. */
  pageCacheMaxAgeMs: 7 * 24 * 3600_000,
  /** The bundled snapshot is used for at most this long after its capture. */
  bundleMaxAgeMs: 90 * 24 * 3600_000,
  /** Per request connect/read timeout; each page gets one retry. */
  requestTimeoutMs: 8_000,
  /** The whole preflight stops waiting for live pages after this and falls back to stored tiers. */
  deadlineMs: 15_000,
  maxPages: 24,
} as const;

/** A stored page in the same compact form as the bundle (`[id, lon, lat]` per stop), with its fetch time. */
export interface StoredRidePage {
  at: number;
  page: RideServiceSnapshotPage;
}
export interface StoredRidePaths {
  at: number;
  paths: Record<Id, RouteServicePaths>;
}
/** Thrown by `livePage` when the server answered but had no usable page (HTTP error or unparsable body), as opposed to a network failure. */
export class RidePageUnavailable extends Error {}

export interface RideServiceIo {
  now(): number;
  /** Fresh GetRoute path sets for a namespace. Rejects on failure. */
  livePaths(source: City): Promise<StoredRidePaths>;
  cachedPaths(source: City): Promise<StoredRidePaths | undefined>;
  storePaths(source: City, value: StoredRidePaths): void;
  /** One live attempt for a page. Rejects with `RidePageUnavailable` when the server answered without a usable page. */
  livePage(pageId: string): Promise<{ at: number; order: PageOrder }>;
  cachedPage(pageId: string): Promise<StoredRidePage | undefined>;
  storePage(pageId: string, value: StoredRidePage): void;
  bundle(): Promise<RideServiceSnapshot | undefined>;
  /** Resolves when the preflight deadline has passed. */
  deadline(ms: number): Promise<void>;
}

export type RidePathsSource = 'index' | 'live' | 'cache' | 'bundle' | 'none';
export interface RideServicePreflightRecord {
  routeId: Id;
  direction: Direction;
  paths: { source: RidePathsSource; ms: number };
  pages: { id: string; tier: RideServiceTier | 'none'; ms: number; ok: boolean; answered?: boolean }[];
  totalMs: number;
  result: string;
}

export const toStoredPage = (order: PageOrder): RideServiceSnapshotPage => {
  const compact = (stops: PageOrder[number]) => stops?.map(stop => [stop.id, stop.lon, stop.lat] as const) ?? null;
  return { go: compact(order[0]), back: compact(order[1]) };
};

const bundleAt = (bundle: RideServiceSnapshot | undefined): number => Date.parse(bundle?.snapshot ?? '');
const usableBundle = (bundle: RideServiceSnapshot | undefined, now: number): bundle is RideServiceSnapshot => {
  const at = bundleAt(bundle);
  return bundle?.v === 1 && Number.isFinite(at) && at <= now + 60_000 && now - at < RIDE_SERVICE_LIMITS.bundleMaxAgeMs;
};

async function resolvePaths(
  detail: RouteDetail,
  source: City,
  io: RideServiceIo,
  bundle: () => Promise<RideServiceSnapshot | undefined>,
): Promise<{ service?: RouteServicePaths; source: RidePathsSource }> {
  const now = io.now();
  // A fresh static index already fetched GetRoute for the displayed stops themselves.
  const age = now - (detail.servicePathsAt ?? -Infinity);
  if (detail.servicePaths && age >= 0 && age < RIDE_SERVICE_LIMITS.pathsMaxAgeMs) return { service: detail.servicePaths, source: 'index' };
  try {
    const live = await io.livePaths(source);
    io.storePaths(source, live);
    return { service: live.paths[detail.routeId], source: 'live' };
  } catch {
    const cached = await io.cachedPaths(source).catch(() => undefined);
    const cachedAge = cached ? now - cached.at : Infinity;
    if (cached && cachedAge >= 0 && cachedAge < RIDE_SERVICE_LIMITS.pathsMaxAgeMs)
      return { service: cached.paths[detail.routeId], source: 'cache' };
    const stored = await bundle();
    if (usableBundle(stored, now) && Object.hasOwn(stored.routes, detail.routeId))
      return { service: stored.routes[detail.routeId], source: 'bundle' };
    return { source: 'none' };
  }
}

/**
 * Resolve official service stop orders for one displayed direction: path set, then every page from live (with a budget), the device
 * cache or the bundled snapshot, then `verifyRideServiceOrders`. Missing evidence is reported as such; nothing is assumed shared.
 */
export async function preflightRideService(
  detail: RouteDetail,
  direction: Direction,
  io: RideServiceIo,
): Promise<{ result: RideServiceResult; record: RideServicePreflightRecord }> {
  const started = io.now();
  const record: RideServicePreflightRecord = {
    routeId: detail.routeId,
    direction,
    paths: { source: 'none', ms: 0 },
    pages: [],
    totalMs: 0,
    result: '',
  };
  const finish = (result: RideServiceResult) => {
    record.totalMs = io.now() - started;
    record.result =
      'reason' in result ? `${result.reason}${result.detail ? `:${result.detail}` : ''}` : `sharedThrough:${result.sharedThrough}`;
    return { result, record };
  };
  const source = detail.routeId.split(':')[0];
  if (source !== 'tpe' && source !== 'ntpc') return finish({ reason: 'service-incomplete', detail: 'missing-page-id' });
  let bundlePromise: Promise<RideServiceSnapshot | undefined> | undefined;
  const bundle = () => (bundlePromise ??= io.bundle().catch(() => undefined));

  const paths = await resolvePaths(detail, source, io, bundle);
  record.paths = { source: paths.source, ms: io.now() - started };
  if (paths.source === 'none') return finish({ reason: 'service-unavailable', detail: 'paths' });
  const service = paths.service;
  // The current path set has no complete page-id list for this route (null or unusable ids): it cannot be verified.
  if (!service) return finish({ reason: 'service-incomplete', detail: 'missing-page-id' });
  const ids = rideServicePageIds(service);
  if (ids.length > RIDE_SERVICE_LIMITS.maxPages) return finish({ reason: 'service-incomplete', detail: 'too-many-pages' });

  type Found = { id: string; order: PageOrder; tier: RideServiceTier; at: number; snapshot?: string };
  type Missing = { id: string; answered: boolean };
  const expired = io.deadline(RIDE_SERVICE_LIMITS.deadlineMs).then(() => 'deadline' as const);
  const pages = await Promise.all(
    ids.map(async (id): Promise<Found | Missing> => {
      const t0 = io.now();
      let answered = false;
      const attempt = async () => {
        for (let i = 0; i < 2; i++) {
          try {
            const live = await io.livePage(id);
            // Stored even when it arrives after the deadline, so the next preflight can use it.
            io.storePage(id, { at: live.at, page: toStoredPage(live.order) });
            return live;
          } catch (error) {
            answered = error instanceof RidePageUnavailable;
          }
        }
      };
      const live = await Promise.race([attempt(), expired]);
      if (live && live !== 'deadline') {
        record.pages.push({ id, tier: 'live', ms: io.now() - t0, ok: true });
        return { id, order: live.order, tier: 'live', at: live.at };
      }
      if (live === 'deadline') answered = false;
      const now = io.now();
      const cached = await io.cachedPage(id).catch(() => undefined);
      const cachedAge = cached ? now - cached.at : Infinity;
      const cachedOrder =
        cached && cachedAge >= 0 && cachedAge < RIDE_SERVICE_LIMITS.pageCacheMaxAgeMs
          ? rideServiceOrderFromSnapshotPage(cached.page)
          : undefined;
      if (cached && cachedOrder) {
        record.pages.push({ id, tier: 'cache', ms: io.now() - t0, ok: true });
        return { id, order: cachedOrder, tier: 'cache', at: cached.at };
      }
      // The bundle stands in only while its path set for this route is exactly the current one.
      const stored = await bundle();
      if (usableBundle(stored, now) && sameServicePaths(stored.routes[detail.routeId], service)) {
        const bundled = rideServiceOrderFromSnapshotPage(Object.hasOwn(stored.pages, id) ? stored.pages[id] : undefined);
        if (bundled) {
          record.pages.push({ id, tier: 'bundle', ms: io.now() - t0, ok: true });
          return { id, order: bundled, tier: 'bundle', at: bundleAt(stored), snapshot: stored.snapshot };
        }
      }
      record.pages.push({ id, tier: 'none', ms: io.now() - t0, ok: false, answered });
      return { id, answered };
    }),
  );
  const found = pages.filter((page): page is Found => 'order' in page);
  const missing = pages.filter((page): page is Missing => !('order' in page));
  if (missing.length) {
    // eBus answered for every missing page but had none: an official gap, not a network problem.
    return finish(
      missing.every(page => page.answered)
        ? { reason: 'service-incomplete', detail: 'page-unavailable' }
        : { reason: 'service-unavailable', detail: 'pages' },
    );
  }
  const snapshot = found.find(page => page.snapshot)?.snapshot;
  const evidence = {
    tier: weakestTier(found.map(page => page.tier)),
    fetchedAt: Math.min(...found.map(page => page.at)),
    ...(snapshot ? { snapshot } : {}),
    parentPageId: service.parentPageId,
    pageIds: ids,
  };
  const orders = Object.fromEntries(found.map(page => [page.id, page.order]));
  return finish(verifyRideServiceOrders(detail, direction, service, orders, evidence));
}

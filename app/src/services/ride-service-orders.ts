// services/ride-service-orders: the official service stop orders the get-off reminder's preflight checks a route against (refactor step
// 5.1, from ui/ride-service-orders.ts). One instance holds what were module-level memories: each city's GetRoute path sets and the
// service pages (ten minutes each, at most MAX_MEMORY_PAGES pages) and the bundled snapshot. The evidence tiers and their freshness are
// core/ride-service-preflight.ts's.
//
// The bodies are as before but for the seams: the downloads come in through `Deps` (services/ import only core/ and ports/), stored
// evidence through `KvStore` (the same IndexedDB keys), and the clock and timers through the ports.

import type { RideServiceResult } from '../core/ride-reminder';
import {
  preflightRideService,
  RIDE_SERVICE_LIMITS,
  RidePageUnavailable,
  type RideServiceIo,
  type RideServicePreflightRecord,
  type StoredRidePage,
  type StoredRidePaths,
} from '../core/ride-service-preflight';
import { parseRideServiceOrder, type PageOrder, type RideServiceSnapshot } from '../core/ride-service-order';
import type { RouteDetail } from '../core/route-detail';
import type { City, Direction, Id, RouteServicePaths } from '../core/types';
import type { Clock, KvStore, Scheduler } from '../ports';

/** In-memory reuse within a session. Freshness for stored (IndexedDB) and bundled evidence is decided in core/ride-service-preflight.ts. */
const MEMORY_MS = 10 * 60_000;
const MAX_MEMORY_PAGES = 96;

export interface RideServiceOrdersDeps {
  clock: Clock;
  scheduler: Scheduler;
  /** Stored evidence (`ride-service:paths:<city>`, `ride-service:page:<id>`). */
  kv: Pick<KvStore, 'get' | 'put'>;
  /** A city's GetRoute feed read into its service paths (live: `FEED_HOSTS[source]/GetRoute.gz`, data/taipei-parse `routeServicePaths`).
   *  Rejects on a failure or when `signal` aborts. */
  routePaths(source: City, signal: AbortSignal): Promise<Record<Id, RouteServicePaths>>;
  /** One eBus service page as the server answered it (live: CapacitorHttp, native builds only: eBus does not allow browser CORS). */
  page(id: string, timeoutMs: number): Promise<{ status: number; data: unknown }>;
  /** The bundled snapshot (`public/geo/service-orders.json.gz`, scripts/fetch-ride-service-orders.mjs). Rejects when unavailable. */
  bundle(): Promise<RideServiceSnapshot>;
  /** Each preflight's record (dev and debug builds log it). */
  record?(record: RideServicePreflightRecord): void;
}

export class RideServiceOrders {
  private readonly sources = new Map<City, { at: number; promise: Promise<StoredRidePaths> }>();
  private readonly pageMemory = new Map<string, { at: number; promise: Promise<{ at: number; order: PageOrder }> }>();
  private bundlePromise: Promise<RideServiceSnapshot | undefined> | undefined;
  private readonly io: RideServiceIo;

  constructor(private readonly d: RideServiceOrdersDeps) {
    this.io = {
      now: () => d.clock.now(),
      livePaths: source => this.livePaths(source),
      cachedPaths: source => d.kv.get<StoredRidePaths>(`ride-service:paths:${source}`),
      storePaths: (source, value) => void d.kv.put(`ride-service:paths:${source}`, value),
      livePage: id => this.livePage(id),
      cachedPage: id => d.kv.get<StoredRidePage>(`ride-service:page:${id}`),
      storePage: (id, value) => void d.kv.put(`ride-service:page:${id}`, value),
      bundle: () => this.bundle(),
      deadline: ms => new Promise(resolve => void d.scheduler.after(ms, resolve)),
    };
  }

  /** Official service stop orders for one displayed direction (native builds only: eBus does not allow browser CORS). */
  async resolve(detail: RouteDetail, direction: Direction): Promise<RideServiceResult> {
    const { result, record } = await preflightRideService(detail, direction, this.io);
    this.d.record?.(record);
    return result;
  }

  private livePaths(source: City): Promise<StoredRidePaths> {
    const cached = this.sources.get(source);
    if (cached && this.d.clock.now() - cached.at < MEMORY_MS) return cached.promise;
    const abort = new AbortController();
    const cancel = this.d.scheduler.after(10_000, () => abort.abort());
    const at = this.d.clock.now();
    const promise = this.d
      .routePaths(source, abort.signal)
      .then(paths => ({ at, paths }))
      .finally(cancel);
    this.sources.set(source, { at, promise });
    void promise.catch(() => {
      if (this.sources.get(source)?.promise === promise) this.sources.delete(source);
    });
    return promise;
  }

  private livePage(id: string): Promise<{ at: number; order: PageOrder }> {
    const cached = this.pageMemory.get(id);
    if (cached && this.d.clock.now() - cached.at < MEMORY_MS) return cached.promise;
    const at = this.d.clock.now();
    const promise = this.d.page(id, RIDE_SERVICE_LIMITS.requestTimeoutMs).then(response => {
      const order = response.status === 200 && typeof response.data === 'string' ? parseRideServiceOrder(response.data, id) : undefined;
      if (!order) throw new RidePageUnavailable(`No service order for ${id} (HTTP ${response.status})`);
      return { at, order };
    });
    this.pageMemory.set(id, { at, promise });
    if (this.pageMemory.size > MAX_MEMORY_PAGES) this.pageMemory.delete(this.pageMemory.keys().next().value!);
    void promise.catch(() => {
      if (this.pageMemory.get(id)?.promise === promise) this.pageMemory.delete(id);
    });
    return promise;
  }

  /** The bundled snapshot. Loaded only when a live page or path set is unavailable. */
  private bundle(): Promise<RideServiceSnapshot | undefined> {
    this.bundlePromise ??= this.d.bundle().catch(() => {
      this.bundlePromise = undefined;
      return undefined;
    });
    return this.bundlePromise;
  }
}

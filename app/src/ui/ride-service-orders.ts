import { CapacitorHttp } from '@capacitor/core';
import type { RideServiceResult } from '../core/ride-reminder';
import {
  preflightRideService,
  RIDE_SERVICE_LIMITS,
  RidePageUnavailable,
  type RideServiceIo,
  type StoredRidePage,
  type StoredRidePaths,
} from '../core/ride-service-preflight';
import { parseRideServiceOrder, type PageOrder, type RideServiceSnapshot } from '../core/ride-service-order';
import type { RouteDetail } from '../core/route-detail';
import type { Direction } from '../core/types';
import { asset } from '../data/asset';
import { cacheGet, cachePut } from '../data/cache';
import { fetchJsonGz } from '../data/gunzip';
import { BASE, NTPC_BLOB } from '../data/providers';
import { routeServicePaths, type Feed, type Ns, type RawRoute } from '../data/taipei-parse';

/** In-memory reuse within a session. Freshness for stored (IndexedDB) and bundled evidence is decided in core/ride-service-preflight.ts. */
const MEMORY_MS = 10 * 60_000;
const MAX_MEMORY_PAGES = 96;
const sources = new Map<Ns, { at: number; promise: Promise<StoredRidePaths> }>();
const pageMemory = new Map<string, { at: number; promise: Promise<{ at: number; order: PageOrder }> }>();
let bundlePromise: Promise<RideServiceSnapshot | undefined> | undefined;

function livePaths(source: Ns): Promise<StoredRidePaths> {
  const cached = sources.get(source);
  if (cached && Date.now() - cached.at < MEMORY_MS) return cached.promise;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 10_000);
  const at = Date.now();
  const promise = fetchJsonGz<Feed<RawRoute>>(`${source === 'tpe' ? BASE : NTPC_BLOB}/GetRoute.gz`, abort.signal)
    .then(feed => ({ at, paths: routeServicePaths(feed.BusInfo, source) }))
    .finally(() => clearTimeout(timeout));
  sources.set(source, { at, promise });
  void promise.catch(() => {
    if (sources.get(source)?.promise === promise) sources.delete(source);
  });
  return promise;
}

function livePage(id: string): Promise<{ at: number; order: PageOrder }> {
  const cached = pageMemory.get(id);
  if (cached && Date.now() - cached.at < MEMORY_MS) return cached.promise;
  const at = Date.now();
  const promise = CapacitorHttp.get({
    url: 'https://ebus.gov.taipei/Route/StopsOfRoute',
    params: { routeid: id },
    connectTimeout: RIDE_SERVICE_LIMITS.requestTimeoutMs,
    readTimeout: RIDE_SERVICE_LIMITS.requestTimeoutMs,
    responseType: 'text',
  }).then(response => {
    const order = response.status === 200 && typeof response.data === 'string' ? parseRideServiceOrder(response.data, id) : undefined;
    if (!order) throw new RidePageUnavailable(`No service order for ${id} (HTTP ${response.status})`);
    return { at, order };
  });
  pageMemory.set(id, { at, promise });
  if (pageMemory.size > MAX_MEMORY_PAGES) pageMemory.delete(pageMemory.keys().next().value!);
  void promise.catch(() => {
    if (pageMemory.get(id)?.promise === promise) pageMemory.delete(id);
  });
  return promise;
}

/** The bundled snapshot (scripts/fetch-ride-service-orders.mjs). Loaded only when a live page or path set is unavailable. */
function bundle(): Promise<RideServiceSnapshot | undefined> {
  bundlePromise ??= fetchJsonGz<RideServiceSnapshot>(asset('/geo/service-orders.json.gz')).catch(() => {
    bundlePromise = undefined;
    return undefined;
  });
  return bundlePromise;
}

const io: RideServiceIo = {
  now: () => Date.now(),
  livePaths,
  cachedPaths: source => cacheGet<StoredRidePaths>(`ride-service:paths:${source}`),
  storePaths: (source, value) => void cachePut(`ride-service:paths:${source}`, value),
  livePage,
  cachedPage: id => cacheGet<StoredRidePage>(`ride-service:page:${id}`),
  storePage: (id, value) => void cachePut(`ride-service:page:${id}`, value),
  bundle,
  deadline: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

/** Official service stop orders for one displayed direction (native builds only: eBus does not allow browser CORS). */
export async function resolveRideServiceOrders(detail: RouteDetail, direction: Direction): Promise<RideServiceResult> {
  const { result, record } = await preflightRideService(detail, direction, io);
  if (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') {
    console.debug('[tpbus] ride service preflight', record);
    const debug = (window as Window & { __tpbus?: Record<string, unknown> }).__tpbus;
    if (debug) debug.rideServicePreflight = record;
  }
  return result;
}

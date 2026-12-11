// The L3 kernel (Phase 4 step 4.8, docs/architecture/testing-and-simulation.md#l3-the-headless-app-kernel): the app composed headlessly
// from its data core, services, router and feature controllers over the sim/ fakes, so a journey runs in a vitest test, in milliseconds,
// on one virtual timeline. No DOM, no map, no renderer.
//
// What runs here is the page's code: the data core in the same thread (`InProcessWorker`) behind the page's `DataClient`, the
// `StaticCatalog` and its adoption gate, `ArrivalsService` over data/poller's loop, the router, the stop's and the route's arrivals
// controllers (features/stop/arrivals, features/route/arrivals) and the connection handling (src/app/connectivity). The screens are the
// headless half of bootstrap.ts's `apply*Frame` (which still also own the sheet, the camera and focus): each mounts its frame, starts its
// session and releases it on unmount, in bootstrap.ts's order. The data is the `?fixture` files over `FakeHttp`, or a recorded session
// replayed by `ReplayFeeds` (step 4.7). The fleet is `services/fleet` over fake GPS: the session's `gps` feed, or the fixture
// containers' files over `FakeHttp` (empty batches unless a test serves buses), polled by data/busfeeds' poller on the virtual clock,
// with the build's predictor (`@tpbus/predictor`) and no models. Each screen applies the demand reducer's fleet demand where bootstrap.ts's
// `startBuses` does, and the ride reminder's city drives the journey's GPS (`syncJourney`). The journey (step 5.4) is services/journey's
// `JourneyRuntime` over the simulated reminder runtime (sim/ride-reminder, the reference matcher), told about each route view as bootstrap.ts's
// reminder UI tells it, with a session's device track played into the simulated runtime; its `demand` is recorded. Not here yet: the A2 stop events (wired to
// the same feeds, but `wantStopEvents` follows the route's next-bus pick, which the presenter owns), the route entry's priming, the geo
// bundles, the map presenter and the renderer host (Phase 3), which draw the fleet's View; the kernel's bus layer only records it.

import { adoptRouteIdByPath, buildCatalog, type CatalogState } from '../core/catalog';
import { missingPathSources } from '../core/routepaths';
import { refreshStatusText, type RefreshState } from '../core/refresh';
import { sourceClockText } from '../core/source';
import { fleetDemand, journeyGps, liveDemand, type FleetScope, type LiveDemand } from '../core/live-demand';
import { NO_GEO, type BBox, type PredictorFactory } from '../core/prediction/contract';
import { LIVE_VIEW } from '../core/prediction/policy';
import type { Batch } from '../core/prediction/types';
import type { StopEventBatch } from '../core/stop-events';
import {
  routeEntryOrigin,
  firstAvailableDirection,
  type CameraSnapshot,
  type NavigationFrame,
  type RouteFrame,
  type StopFrame,
} from '../core/navigation';
import { presentLocation } from '../core/present';
import { buildRouteDetail, type RouteDetail } from '../core/route-detail';
import { exactRouteContext } from '../core/route-direction';
import { routeSync } from '../core/route-sync';
import type { ArrivalsResult, Direction, Id, Place, StaticIndex } from '../core/types';
import type { Lang } from '../core/i18n';
import { cityOfLocations } from '../core/eta-clock';
import { eventBatch } from '../data/busfeeds/events';
import { gpsBatch } from '../data/busfeeds/parse';
import { BusFeedPoller } from '../data/busfeeds/poller';
import { DataClient } from '../data/client';
import { InProcessWorker } from '../data/in-process-worker';
import { MIN_DELAY_MS, Poller, type PollerPorts } from '../data/poller';
import { createTransitFeeds, type TransitFeeds } from '../data/transit-feeds';
import type { Feed, RawLoc, RawRoute, RawStop } from '../data/taipei-parse';
import { RouteArrivalsController } from '../features/route/arrivals';
import type { StopArrivalsController } from '../features/stop/arrivals';
import { StopController } from '../features/stop/controller';
import { stopFrameSide } from '../features/stop/model';
import type { EncodedPattern } from '../core/geometry/roadshapes';
import { journeyCandidates } from '../core/journey-candidates';
import type { CandidateKey } from '../core/journey-controller';
import type { City, FeedSource, Http } from '../ports';
import { ArrivalsService } from '../services/arrivals';
import { FleetService, type FleetFeed, type FleetLayer } from '../services/fleet';
import { JourneyRuntime } from '../services/journey';
import { StaticCatalog } from '../services/static-catalog';
import { Router, type ShowReason } from '../shell/router';
import {
  FakeHttp,
  FakePresence,
  MemoryKv,
  MemoryLog,
  MemorySyncKv,
  ReplayFeeds,
  SimulatedRideReminder,
  VirtualClock,
  flushMicrotasks,
  playDeviceTrack,
  sessionStart,
  type TpSession,
} from '../sim';
import { replayTransitFeeds } from './session-feeds';
import { installCatalogAdoption } from './catalog-adoption';
import { connectionChanged } from './connectivity';
import { createPredictor } from './predictor';

/** The `?fixture` files the kernel's `FakeHttp` serves (public/fixtures/*.json: the trimmed copy of real Taipei feeds). */
export interface KernelFixtures {
  GetStopLocation: unknown;
  GetStop: unknown;
  GetRoute: unknown;
  GetEstimateTime: unknown;
}

/**
 * The data: the `?fixture` files (served at `<base>fixtures/<name>.json`, the ETA stamped with its receipt time, so always "now"), or a
 * recorded session (sim/session.ts) replayed by `ReplayFeeds` on the kernel's clock, which starts at the session's start. A session's
 * index is built from its static download (no seed, no cache), on the live data path with simulated feeds, as `?replay=` runs.
 */
export type KernelData = { fixtures: KernelFixtures; session?: undefined } | { session: TpSession; fixtures?: undefined };

export type KernelOptions = KernelData & {
  /** The virtual clock's start (device epoch ms); a session's own start by default. */
  start?: number;
  lang?: Lang;
  /** The road shapes a route view hands the journey (geo/route-shapes.json's patterns in the page; the kernel has no geo bundles). */
  patterns?: Record<string, EncodedPattern>;
};

/** Where the kernel's seed (and the fixture files beside it) sits. */
export const KERNEL_BASE_URL = 'http://kernel.test/';
const CAMERA: CameraSnapshot = { center: [121.5487, 25.0335], zoom: 15, pitch: 0, bearing: 0 };

/**
 * `fixtureFeeds` (data/transit-feeds) over an `Http`: the same files and the same Taipei-only registry, each download stamped with the
 * virtual clock at receipt. A request while `presence` is offline fails as a fetch does.
 */
export function httpFixtureFeeds(http: Http, presence: { online(): boolean }, baseUrl: string): TransitFeeds {
  const json = async <T>(name: string, signal?: AbortSignal) => {
    if (!presence.online()) throw new TypeError('Failed to fetch');
    return http.json<T>(new URL(`fixtures/${name}.json`, baseUrl).href, { signal });
  };
  return createTransitFeeds(
    [
      {
        id: 'tpe',
        static: {
          async fetch(signal) {
            const [loc, stop, route] = await Promise.all([
              json<Feed<RawLoc>>('GetStopLocation', signal),
              json<Feed<RawStop>>('GetStop', signal),
              json<Feed<RawRoute>>('GetRoute', signal),
            ]);
            const receivedAt = Math.max(loc.receivedAt, stop.receivedAt, route.receivedAt);
            return { source: 'tpe', body: { loc: loc.body, stop: stop.body, route: route.body }, receivedAt };
          },
        },
        eta: {
          async fetch(signal) {
            const { body, receivedAt } = await json<unknown>('GetEstimateTime', signal);
            return { source: 'tpe', body, receivedAt };
          },
        },
      },
    ],
    { simulated: true },
  );
}

/** The cities with a bus feed (bootstrap.ts BUS_FEEDS). */
export const KERNEL_BUS_CITIES: readonly City[] = ['tpe', 'ntpc'];
/** The fixture bus containers' files (public/fixtures/<container>/GetBusData.gz and GetBusEvent.gz, as JSON) the kernel serves. */
const BUS_CONTAINER: Record<City, string> = { tpe: 'blobbus', ntpc: 'ntpcbus' };
export const kernelBusUrl = (city: City, feed: 'gps' | 'events'): string =>
  new URL(`fixtures/${BUS_CONTAINER[city]}/${feed === 'gps' ? 'GetBusData' : 'GetBusEvent'}.json`, KERNEL_BASE_URL).href;
/** What the fixture containers hold: no buses and no stop events (a test serves its own with `k.http.respond(kernelBusUrl(…), …)`). */
export const EMPTY_BUS_FEED = { EssentialInfo: { UpdateTime: '' }, BusInfo: [] };

/** The fleet's map layer in the kernel: no drawing, only what is attached (the presenter and host draw it in Phase 3). */
export interface KernelBusLayer {
  /** The attached View's scope, or null. */
  readonly scope: FleetScope | null;
  /** Every attach, detach and wake, in order (`attach route`, `detach`, …). */
  readonly calls: readonly string[];
}

/** What the kernel's fleet did, for assertions (its own state is `k.fleet`). */
export interface KernelBuses {
  readonly layer: KernelBusLayer;
  /** Every GPS batch the fleet handed on (the map's pollers and the journey's own), as the journey bar receives them. */
  readonly batches: readonly Batch[];
  /** Each failed feed, in order. */
  readonly errors: readonly { city: City; feed: 'buses' | 'journey' | 'events'; error: string }[];
  /** The cities the predictor was asked to prepare models for, per call (the kernel loads none). */
  readonly prepared: readonly (readonly City[])[];
  /** The cities whose road shapes were asked for, per call (the kernel has none: buses use plain stop-to-stop shapes). */
  readonly shapes: readonly (readonly City[])[];
}

/**
 * The build's predictor (`@tpbus/predictor`: production in a private build, the public reference one otherwise), with the simulator off
 * and its models not loaded (`prepare` is recorded instead): the kernel has no model files, so buses are placed by the contract's
 * plain rules and no scenario depends on a model's numbers.
 */
function kernelPredictor(prepared: (readonly City[])[]): PredictorFactory {
  const build = createPredictor({ simEnabled: false, log: () => {}, geo: NO_GEO });
  return {
    id: `kernel:${build.id}`,
    create: init => {
      const pr = build.create(init);
      // A delegate rather than an assignment over `prepare`: a frozen predictor, or one whose members are getters, stays as it is.
      const prepare = (cities: readonly City[]) => void prepared.push([...cities]);
      return new Proxy(pr, {
        get(target, key) {
          if (key === 'prepare') return prepare;
          const v: unknown = Reflect.get(target, key, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    },
  };
}

/** The most buses the `bbox` scope keeps, nearest the centre first (ui/tune.ts `busMax`'s default, which bootstrap.ts passes). */
const KERNEL_BUS_MAX = 600;
/** About 2 km around `center`: the kernel's map has no viewport, so the fleet's `bbox` scope is a box around the frame's camera. */
const boxAround = ([lon, lat]: [number, number]): BBox => ({ west: lon - 0.01, east: lon + 0.01, south: lat - 0.01, north: lat + 0.01 });

/** The kernel runs on `?fixture` data: a live download is a test bug, and fails loudly. */
const noLive = { fetch: () => Promise.reject(new Error('kernel: no live feeds (the kernel runs on ?fixture data)')) };
const NO_LIVE_FEEDS: TransitFeeds = createTransitFeeds([{ id: 'tpe', static: noLive, eta: noLive }], { simulated: false });

/** What the stop screen shows, as the sheet reads it (bootstrap.ts renderCards' inputs). */
export interface KernelStop {
  placeId: Id;
  locationId: Id;
  result: ArrivalsResult | null;
  lastError: string | null;
  refresh: RefreshState | null;
  unchanged: boolean;
  /** The selected side's view (core/present `presentLocation`), as the cards render it. */
  view: ReturnType<typeof presentLocation>;
  /** The refresh status line under ↻ (core/refresh `refreshStatusText`), as the sheet words it. */
  status: string | null;
}

export interface Kernel {
  readonly clock: VirtualClock;
  readonly presence: FakePresence;
  readonly http: FakeHttp;
  /** The session's feeds, when the kernel replays one (its `fetches` log). */
  readonly replay: ReplayFeeds | null;
  readonly kv: MemoryKv;
  readonly log: MemoryLog;
  readonly data: DataClient;
  readonly catalog: StaticCatalog;
  readonly arrivals: ArrivalsService;
  readonly router: Router;
  readonly stopArrivals: StopArrivalsController;
  readonly routeArrivals: RouteArrivalsController;
  /** The page's live buses: services/fleet over the kernel's GPS feeds. */
  readonly fleet: FleetService;
  /** What the fleet did (its layer, batches, failures). */
  readonly buses: KernelBuses;
  /** The Active Journey (services/journey) over the simulated reminder runtime. */
  readonly journey: JourneyRuntime;
  /** The simulated reminder runtime (its `published` statuses, `starts`, and test controls). */
  readonly ride: SimulatedRideReminder;
  /** Every `demand` the journey asked of the shared subscriptions, in order. */
  readonly journeyDemand: readonly (readonly CandidateKey[])[];
  /** The catalog in use (null until the stop data is in). */
  places(): CatalogState | null;
  index(): StaticIndex;
  /** The open stop, or null. */
  stop(): KernelStop | null;
  /** The mounted route frame, or null. */
  route(): RouteFrame | null;
  /** What the page polls in this state (core/live-demand), with the ⋯ menu's live buses as set (`actions.setShowBuses`) unless `showBuses`. */
  demand(o?: { showBuses?: boolean }): LiveDemand;
  /** What a person does, through the same router calls as bootstrap.ts. */
  readonly actions: {
    /** A stop opening (map tap, search result, a route row's stop): pushes a stop frame (bootstrap.ts `selectPlace`). */
    openStop(placeId: Id, locationId?: Id): void;
    /** A route opening (an arrival card or a search result): pushes a route frame (features/route/screen `open`). */
    openRoute(
      routeId: Id,
      o?: { direction?: Direction; source?: 'card' | 'search' | 'map'; contextLocationId?: Id | null; contextStopId?: string | null },
    ): RouteDetail | null;
    /** Back one destination; with none, closes to the map (bootstrap.ts `goBack`). */
    back(): void;
    /** Close to the free map: the history is cleared. */
    close(): void;
    /** The stop sheet's ↻ button. */
    refreshStop(): void;
    /** The ⋯ menu's live-buses switch (off at start), applied as bootstrap.ts's `applyLiveBuses` does (only a real change). */
    setShowBuses(on: boolean): void;
    /** The ride reminder's city for the journey bar's GPS (`vehicleFeed()`: riding with no bus named yet), or null; bootstrap.ts `syncJourneyFeed`.
     *  Before the stop data is in, the GPS waits for it. */
    setJourneyCity(city: City | null): void;
    /** Plan a journey from one stop to another (core/journey-candidates over the index): the journey's candidates. */
    planJourney(from: Id, to: Id): void;
  };
  /** Advance the virtual clock, letting awaited work (worker messages, downloads) settle between timers. */
  advance(ms: number): Promise<void>;
  /** Let pending promise work run without moving the clock. */
  settle(): Promise<void>;
  dispose(): void;
}

/** Build a kernel and load its stop catalog (`?fixture` data). Rejects if the catalog fails to load; use `createKernelUnloaded` to test that. */
export async function createKernel(o: KernelOptions): Promise<Kernel> {
  const k = createKernelUnloaded(o);
  await k.catalog.load();
  await k.settle();
  return k;
}

/** A kernel whose catalog has not been asked to load yet (`k.catalog.load()`). */
export function createKernelUnloaded(o: KernelOptions): Kernel {
  const clock = new VirtualClock(o.start ?? (o.session ? sessionStart(o.session) : Date.UTC(2026, 10, 20, 2, 0, 0)));
  const presence = new FakePresence();
  const http = new FakeHttp(clock);
  for (const [name, body] of Object.entries(o.fixtures ?? {})) http.respond(new URL(`fixtures/${name}.json`, KERNEL_BASE_URL).href, body);
  const replay = o.session ? new ReplayFeeds(o.session, clock) : null;
  const kv = new MemoryKv();
  const log = new MemoryLog(clock);
  const lang: Lang = o.lang ?? 'zh-Hant';
  const feeds = () => httpFixtureFeeds(http, presence, KERNEL_BASE_URL);
  const sessionFeeds = replay ? replayTransitFeeds(replay) : null;
  const workerDeps = {
    clock,
    scheduler: clock,
    kv,
    log,
    feeds: sessionFeeds ?? NO_LIVE_FEEDS,
    fixtureFeeds: feeds,
    seed: async () => null,
    publisher: null,
  };
  let worker: InProcessWorker | null = null;
  const data = new DataClient(
    { start: () => (worker = new InProcessWorker(workerDeps)) },
    { clock, scheduler: clock, seedUrl: () => new URL('seed-static.json.gz', KERNEL_BASE_URL).href },
  );
  const catalog = new StaticCatalog({
    init: () => data.init(!replay),
    onIndex: fn => (data.onIndex = fn),
    restartWorker: reason => data.restart(reason),
    build: (i, places) => buildCatalog(i, undefined, places),
    clock,
    log,
  });
  const pollerPorts: PollerPorts = { clock, scheduler: clock, presence };
  const arrivals = new ArrivalsService({
    fetch: (locationIds, scope) => data.arrivals(locationIds, scope),
    prefetch: locationIds => data.prefetch(locationIds),
    connectionRestored: () => data.connectionRestored(),
    loop: (fetch, onResult, onError, onState, minimumDelayMs, city) =>
      new Poller(fetch, onResult, onError, onState, minimumDelayMs, pollerPorts, city),
    routeFloorMs: MIN_DELAY_MS,
    log,
  });
  // The fleet (bootstrap.ts's `fleet`), its GPS and stop events from the session or the fixture containers.
  for (const city of KERNEL_BUS_CITIES) {
    http.respond(kernelBusUrl(city, 'gps'), EMPTY_BUS_FEED);
    http.respond(kernelBusUrl(city, 'events'), EMPTY_BUS_FEED);
  }
  const busFeed = (city: City, feed: 'gps' | 'events'): FeedSource<unknown> | null => {
    if (sessionFeeds) return sessionFeeds.get(city)?.[feed] ?? null; // a feed the session never recorded is absent (bootstrap.ts's dev data)
    return {
      async fetch(signal) {
        if (!presence.online()) throw new TypeError('Failed to fetch');
        const { body, receivedAt } = await http.json<unknown>(kernelBusUrl(city, feed), { signal });
        return { source: city, body, receivedAt };
      },
    };
  };
  const gpsFeed = (city: City): FleetFeed => {
    const gps = busFeed(city, 'gps');
    return (idx, signal) =>
      gps
        ? gpsBatch(city, gps, idx, signal)
        : Promise.resolve({ source: city, publishedAt: null, receivedAt: clock.now(), fixes: [], dropped: {} });
  };
  const fleetFeeds: Record<City, FleetFeed> = { tpe: gpsFeed('tpe'), ntpc: gpsFeed('ntpc') };
  const eventFeeds: Record<City, FeedSource<unknown> | null> = { tpe: busFeed('tpe', 'events'), ntpc: busFeed('ntpc', 'events') };
  const layerScope: { scope: FleetScope | null; calls: string[] } = { scope: null, calls: [] };
  const busLayer: FleetLayer = {
    attach: (_view, scope) => {
      layerScope.scope = scope;
      layerScope.calls.push(`attach ${scope.kind}`);
    },
    detach: () => {
      layerScope.scope = null;
      layerScope.calls.push('detach');
    },
    wake: () => void layerScope.calls.push('wake'),
  };
  const buses = {
    layer: layerScope as KernelBusLayer,
    batches: [] as Batch[],
    errors: [] as { city: City; feed: 'buses' | 'journey' | 'events'; error: string }[],
    prepared: [] as (readonly City[])[],
    shapes: [] as (readonly City[])[],
  };
  let showBuses = false,
    journeyCity: City | null = null;
  const fleet = new FleetService({
    index: () => index(),
    clock,
    feeds: fleetFeeds,
    poller: (fetch, onBatch, opts) => new BusFeedPoller(fetch, onBatch, opts, pollerPorts),
    events: (city, idx, signal): Promise<StopEventBatch> => {
      const feed = eventFeeds[city];
      // A source without stop events has none, as one without GPS has no buses.
      if (!feed) return Promise.resolve({ source: city, publishedAt: null, receivedAt: clock.now(), events: [], dropped: {} });
      return eventBatch(city, feed, idx, signal);
    },
    loaders: { busColors: async () => null },
    predictor: kernelPredictor(buses.prepared),
    onBatch: b => void buses.batches.push(b),
    onChange: () => {},
    onFeedError: (city, e, feed) => void buses.errors.push({ city, feed, error: String(e) }),
    onEvents: () => {},
    journey: () => journeyGps({ journeyCity, feeds: KERNEL_BUS_CITIES, index: catIndex() }), // bootstrap.ts's, over catIndex()
    initialShapes: () => null,
    log: () => {},
    layer: () => busLayer,
    viewOptions: scope => ({
      delay: LIVE_VIEW.delayMs,
      horizonMs: LIVE_VIEW.guessAheadMs,
      snapM: LIVE_VIEW.snapM,
      convoy: { gapM: LIVE_VIEW.convoyGapM },
      scope:
        scope.kind === 'bbox'
          ? {
              kind: 'bbox',
              bounds: () => boxAround(frameCamera().center),
              limit: () => {
                const [lon, lat] = frameCamera().center;
                return { max: KERNEL_BUS_MAX, lat, lon };
              },
            }
          : scope,
    }),
    needShapes: cities => void buses.shapes.push([...cities]),
    onView: () => {},
  });
  const current = (): CatalogState | null => catalog.current;
  /** bootstrap.ts `catIndex`: the index in use, undefined until the stop data is in (`index()` throws instead). */
  const catIndex = (): StaticIndex => current()?.index as StaticIndex;
  const index = (): StaticIndex => {
    const c = current();
    if (!c) throw new Error('kernel: the stop catalog is not loaded (await k.catalog.load())');
    return c.index;
  };
  const placeOf = (id: Id): Place | undefined => current()?.placeById.get(id);

  const router = new Router({ kind: 'map', camera: CAMERA });
  let route: RouteFrame | null = null;
  const stopRoute = router.state.subscribe(s => {
    route = s.nav.current.kind === 'route' ? s.nav.current : null;
  });
  const frameCamera = (): CameraSnapshot => {
    const f = router.nav.current;
    return f.kind === 'stop' ? f.camera : (f.camera ?? CAMERA);
  };
  // The stop's session (features/stop/controller, as bootstrap.ts holds it): the place, its side and its arrivals.
  const stopSession = new StopController({
    index,
    watch: (request, handlers) => arrivals.watch(request, handlers),
    render: () => {},
    clock,
  });
  const routeArrivals = new RouteArrivalsController({
    index,
    frame: () => route,
    geometryOnly: false,
    online: () => presence.online(),
    fetch: (locationIds, scope) => arrivals.fetch(locationIds, scope),
    poller: (fetch, scope, onResult, onError, onState) =>
      arrivals.watch({ purpose: 'route', fetch, scope }, { onResult, onError, onState }),
    refreshHighlight: () => {},
    updateArrivalCamera: () => {},
    canRepaint: () => router.mounted === 'route' && !!route && !presence.hidden(),
    inputActive: () => false,
    render: () => {},
    clock,
    scheduler: clock,
  });
  // The journey (bootstrap.ts's ride reminder block), on the simulated runtime: one per kernel, connected before the first route view.
  const ride = new SimulatedRideReminder(() => clock.now());
  const journeyDemand: CandidateKey[][] = [];
  let ids = 0;
  const journey = new JourneyRuntime({
    bridge: ride,
    clock,
    scheduler: clock,
    kv: new MemorySyncKv(),
    simulated: true,
    language: () => lang,
    riderFix: () => null,
    cityShapes: async () => null,
    serviceOrders: async () => ({ reason: 'service-unavailable' }),
    newId: () => `kernel-session-${++ids}`,
    changed: () => fleet.syncJourney(), // bootstrap.ts's syncJourneyFeed
    open: () => {},
    demand: keys => void journeyDemand.push([...keys]),
  });
  // RideReminderUi.connect: connect, then read the runtime's session.
  const connected = journey.session.connect().then(async ok => {
    if (ok) await journey.session.reconcile();
  });
  const stopTrack = o.session ? playDeviceTrack(o.session, { clock, scheduler: clock }, fix => void ride.locate(fix)) : () => {};
  /** What the demand reducer reads (core/live-demand `fleetDemand`, and `liveDemand` for `demand()`), as bootstrap.ts's `startBuses` passes it. */
  const fleetInput = (p: Place | null, show = showBuses) => ({
    index: index(),
    route: router.mounted === 'route' ? route : null,
    place: p && { id: p.id, locationIds: p.locations.map(l => l.id) },
    showBuses: show,
    allBuses: true,
    feeds: KERNEL_BUS_CITIES,
  });
  /** The buses wait for a city's branch ids (`routeIdByPath`), which the index refresh brings (bootstrap.ts `busesPending`). */
  let busesPending = false;
  /** bootstrap.ts `startBuses`: what live buses show now (core/live-demand), or none. */
  const startBuses = (p: Place | null) => {
    if (!current()) return;
    const demand = fleetDemand(fleetInput(p));
    busesPending = demand?.pending ?? false;
    fleet.setDemand(demand);
  };
  const sameDestination = (reason: ShowReason) => (reason === 'direction' ? 'refresh' : reason);

  // The headless half of bootstrap.ts's apply*Frame, in their order: mount the frame, start the screen's session.
  router.register({
    map: {
      kind: 'map',
      mount: frame => {
        router.flushClose();
        router.mount('map');
        startBuses(null);
        router.replace(frame);
        router.settle();
      },
    },
    search: {
      kind: 'search',
      mount: frame => {
        router.flushClose();
        router.mount('search');
        startBuses(null);
        router.replace(frame);
        router.settle();
      },
    },
    stop: {
      kind: 'stop',
      mount: (frame, reason) => {
        const p = placeOf(frame.placeId);
        if (!p) {
          router.closeToMap(frame.freeCamera);
          router.show(router.nav.current, sameDestination(reason));
          return;
        }
        const { same, locationId: nextLoc } = stopSession.enter(p, frame.locationId); // never Stop B with Stop A's arrivals
        router.mount('stop');
        if (!same) startBuses(p);
        router.replace({ ...frame, locationId: nextLoc, tab: nextLoc, camera: frame.camera });
        stopSession.arrivals.start(p);
      },
      capture: () => stopSession.selLoc,
      unmount: () => stopSession.release(),
    },
    route: {
      kind: 'route',
      mount: (frame, reason, opts) => {
        // Returning to a route restores the camera it was left with: the arrival camera ends.
        if (reason === 'back' && frame.cameraIntent === 'arrival') frame = { ...frame, cameraIntent: undefined };
        const detail = opts.detail ?? buildRouteDetail(index(), frame.routeId, lang);
        if (!detail) {
          routeArrivals.stop();
          router.closeToMap(frame.camera);
          router.show(router.nav.current, sameDestination(reason));
          return;
        }
        router.flushClose();
        router.mount('route');
        router.replace(frame);
        routeArrivals.start(frame, detail);
        startBuses(null); // features/route/screen, once the route's entry has run (the kernel has no motion)
        // bootstrap.ts presentRideRoute: the route view the bells are on, with the stop it was opened from and its road shapes.
        const shown = frame;
        void connected.then(() => {
          // Still on this route (a Back before the runtime connected left it).
          if (router.mounted === 'route' && route?.routeId === shown.routeId && route.direction === shown.direction)
            journey.view({ detail, direction: shown.direction, context: shown.selectedOccurrence, patterns: o.patterns });
        });
      },
      unmount: () => routeArrivals.stop(),
    },
  });
  router.setBusy(() => !!stopSession.place);
  const stopAdoption = installCatalogAdoption({
    catalog,
    router,
    // bootstrap.ts applyCatalog: the buses on the new index, and a predictor kept with buses off takes it too
    applied: () => {
      startBuses(stopSession.place);
      fleet.syncIndex();
    },
    // bootstrap.ts: routeIdByPath is purely additive, so it is adopted under an open stop when the buses wait for it, and they start at once
    held: ({ index: i }) => {
      if (stopSession.place && busesPending && i.routeIdByPath && missingPathSources(i).length < missingPathSources(index()).length) {
        adoptRouteIdByPath(current()!, i.routeIdByPath);
        startBuses(stopSession.place);
      }
    },
  });
  // bootstrap.ts after the first load: live buses switched on before the stop data was in start now. The journey's GPS starts too, with live
  // buses on or off: a ride reminder's city set before the data was in waited for it (setJourneyCity), as bootstrap.ts's next fix syncs it.
  const stopLoaded = catalog.state.subscribe((s, prev) => {
    if (s.status !== 'ready' || prev.status === 'ready') return;
    if (showBuses) startBuses(stopSession.place);
    fleet.syncJourney();
  });
  const stopPresence = presence.subscribe(e => {
    if (e === 'online' || e === 'offline')
      connectionChanged(e === 'online', { arrivals, routeArrivals, stopArrivals: stopSession.arrivals });
  });

  const show = (frame: NavigationFrame, reason: ShowReason, detail?: RouteDetail) => router.show(frame, reason, { detail });
  const closeToMap = (camera: CameraSnapshot) => {
    router.flushClose();
    router.closeToMap(camera);
    show(router.nav.current, 'close');
  };
  const actions: Kernel['actions'] = {
    openStop(placeId, locationId) {
      const p = placeOf(placeId);
      if (!p) return;
      router.flushClose();
      const samePlace = stopSession.place?.id === p.id;
      const side =
        locationId ?? (samePlace ? stopSession.selLoc : null) ?? stopFrameSide(index(), p, null, { placeId: null, locationId: null });
      const at: CameraSnapshot = { center: [p.lon, p.lat], zoom: 17, pitch: 0, bearing: 0 };
      const frame: StopFrame = {
        kind: 'stop',
        placeId: p.id,
        locationId: side,
        tab: side,
        camera: at,
        freeCamera: at,
        detent: 'half',
        cardsScrollTop: 0,
        cardsScrollLeft: 0,
      };
      router.push(frame);
      show(router.nav.current, 'navigate');
    },
    openRoute(routeId, e = {}) {
      const detail = buildRouteDetail(index(), routeId, lang);
      if (!detail) return null;
      router.flushClose();
      const now = router.nav.current;
      if (now.kind === 'route' && now.routeId === routeId && e.direction === undefined) return detail;
      const origin = routeEntryOrigin(now, e.source, null);
      const direction = e.direction ?? firstAvailableDirection(detail);
      const contextLocationId = e.contextLocationId ?? (now.kind === 'stop' ? stopSession.selLoc : null);
      const stops = detail.directions[direction].stops;
      const context = exactRouteContext(index(), stops, contextLocationId, e.contextStopId);
      const frame: RouteFrame = {
        kind: 'route',
        routeId,
        direction,
        origin,
        contextLocationId,
        contextStopId: e.contextStopId,
        contextDirection: direction,
        selectedOccurrence: context,
        selectedStopId: context === null ? null : (stops[context]?.stopId ?? null),
        selectedExpanded: false,
        selectedFocus: false,
        follow: 'auto',
        detent: 'half',
        wholeRouteFrame: false,
        listScrollTop: 0,
        camera: CAMERA,
      };
      router.push(routeSync(frame, { kind: 'entry' }).state);
      show(router.nav.current, 'navigate', detail);
      return detail;
    },
    back() {
      router.flushClose();
      const result = router.back();
      if (result.changed) return show(router.nav.current, 'back');
      if (router.mounted === 'route') closeToMap(route?.camera ?? CAMERA);
      else if (router.mounted === 'stop') closeToMap(router.nav.current.kind === 'stop' ? router.nav.current.freeCamera : CAMERA);
      else if (router.mounted === 'search') {
        router.closeToMap(CAMERA);
        show(router.nav.current, 'back');
      }
    },
    close() {
      const now = router.nav.current;
      closeToMap(now.kind === 'stop' ? now.freeCamera : now.camera); // bootstrap.ts closePlaceNow: the map behind the stop
    },
    refreshStop() {
      if (stopSession.place) stopSession.arrivals.manualRefresh();
    },
    setShowBuses(on) {
      if (on === showBuses) return;
      showBuses = on;
      startBuses(stopSession.place);
    },
    setJourneyCity(city) {
      journeyCity = city;
      // Before the stop data is in, bootstrap.ts's `journey` dep has no index to read (catIndex() is undefined): the city waits for the load.
      if (current()) fleet.syncJourney();
    },
    planJourney(from, to) {
      journey.plan(journeyCandidates(index(), from, to, lang));
    },
  };

  const settle = () => flushMicrotasks(50);
  return {
    clock,
    presence,
    http,
    replay,
    kv,
    log,
    data,
    catalog,
    arrivals,
    router,
    stopArrivals: stopSession.arrivals,
    routeArrivals,
    fleet,
    buses,
    journey,
    ride,
    journeyDemand,
    places: current,
    index,
    stop() {
      if (!stopSession.place || !stopSession.selLoc) return null;
      const now = clock.now();
      const view = presentLocation({
        result: stopSession.arrivals.result,
        locationId: stopSession.selLoc,
        now,
        lastError: stopSession.arrivals.lastError,
        unchanged: stopSession.arrivals.unchanged,
        lang,
        departures: stopSession.arrivals.departures,
        city: cityOfLocations(index(), [stopSession.selLoc]),
        index: index(),
        busNearby: a => fleet.busNearStop(a),
      });
      const sourceClock = stopSession.arrivals.result ? sourceClockText(view.sourceUpdatedAt, now) : null;
      return {
        placeId: stopSession.place.id,
        locationId: stopSession.selLoc,
        result: stopSession.arrivals.result,
        lastError: stopSession.arrivals.lastError,
        refresh: stopSession.arrivals.refresh,
        unchanged: stopSession.arrivals.unchanged,
        view,
        status: refreshStatusText(stopSession.arrivals.refresh, now, sourceClock, lang),
      };
    },
    route: () => (router.mounted === 'route' ? route : null),
    demand(d = {}) {
      return liveDemand({
        ...fleetInput(stopSession.place, d.showBuses ?? showBuses),
        mounted: router.mounted,
        sheetProgress: 0,
        online: presence.online(),
        journeyCity,
        riding: false,
        fleetReady: fleet.ready,
        next: null,
      });
    },
    actions,
    async advance(ms) {
      await clock.advanceAsync(ms);
      await settle();
    },
    settle,
    dispose() {
      stopAdoption();
      stopLoaded();
      stopPresence();
      stopRoute();
      stopTrack();
      worker?.terminate();
      stopSession.arrivals.release();
      routeArrivals.stop();
      journeyCity = null;
      fleet.setDemand(null); // every poller stops, the journey's too
    },
  };
}

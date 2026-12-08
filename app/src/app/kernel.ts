// The L3 kernel (Phase 4 step 4.8, docs/architecture/testing-and-simulation.md#l3-the-headless-app-kernel): the app composed headlessly
// from its data core, services, router and feature controllers over the sim/ fakes, so a journey runs in a vitest test, in milliseconds,
// on one virtual timeline. No DOM, no map, no renderer.
//
// What runs here is the page's code: the data core in the same thread (`InProcessWorker`) behind the page's `DataClient`, the
// `StaticCatalog` and its adoption gate, `ArrivalsService` over data/poller's loop, the router, the stop's and the route's arrivals
// controllers (features/stop/arrivals, features/route/arrivals) and the connection handling (src/app/connectivity). The screens are the
// headless half of main.ts's `apply*Frame` (which still also own the sheet, the camera and focus): each mounts its frame, starts its
// session and releases it on unmount, in main.ts's order. The data is the `?fixture` files over `FakeHttp`, or a recorded session
// replayed by `ReplayFeeds` (step 4.7). Not here yet: the fleet (its demand is `demand().fleet`), the geo bundles, the map presenter and
// the renderer host (Phase 3).

import { buildCatalog, type CatalogState } from '../core/catalog';
import { refreshStatusText, type RefreshState } from '../core/refresh';
import { sourceClockText } from '../core/source';
import { liveDemand, type LiveDemand } from '../core/live-demand';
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
import { DataClient } from '../data/client';
import { InProcessWorker } from '../data/in-process-worker';
import { MIN_DELAY_MS, Poller, type PollerPorts } from '../data/poller';
import { createTransitFeeds, type TransitFeeds } from '../data/transit-feeds';
import type { Feed, RawLoc, RawRoute, RawStop } from '../data/taipei-parse';
import { RouteArrivalsController } from '../features/route/arrivals';
import { StopArrivalsController } from '../features/stop/arrivals';
import { stopFrameSide } from '../features/stop/model';
import type { Http } from '../ports';
import { ArrivalsService } from '../services/arrivals';
import { StaticCatalog } from '../services/static-catalog';
import { Router, type ShowReason } from '../shell/router';
import {
  FakeHttp,
  FakePresence,
  MemoryKv,
  MemoryLog,
  ReplayFeeds,
  VirtualClock,
  flushMicrotasks,
  sessionStart,
  type TpSession,
} from '../sim';
import { replayTransitFeeds } from './session-feeds';
import { installCatalogAdoption } from './catalog-adoption';
import { connectionChanged } from './connectivity';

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

/** The kernel runs on `?fixture` data: a live download is a test bug, and fails loudly. */
const noLive = { fetch: () => Promise.reject(new Error('kernel: no live feeds (the kernel runs on ?fixture data)')) };
const NO_LIVE_FEEDS: TransitFeeds = createTransitFeeds([{ id: 'tpe', static: noLive, eta: noLive }], { simulated: false });

/** What the stop screen shows, as the sheet reads it (main.ts renderCards' inputs). */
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
  /** The catalog in use (null until the stop data is in). */
  places(): CatalogState | null;
  index(): StaticIndex;
  /** The open stop, or null. */
  stop(): KernelStop | null;
  /** The mounted route frame, or null. */
  route(): RouteFrame | null;
  /** What the page polls in this state (core/live-demand), with live buses off unless `showBuses`. */
  demand(o?: { showBuses?: boolean }): LiveDemand;
  /** What a person does, through the same router calls as main.ts. */
  readonly actions: {
    /** A stop opening (map tap, search result, a route row's stop): pushes a stop frame (main.ts `selectPlace`). */
    openStop(placeId: Id, locationId?: Id): void;
    /** A route opening (an arrival card or a search result): pushes a route frame (features/route/screen `open`). */
    openRoute(
      routeId: Id,
      o?: { direction?: Direction; source?: 'card' | 'search' | 'map'; contextLocationId?: Id | null; contextStopId?: string | null },
    ): RouteDetail | null;
    /** Back one destination; with none, closes to the map (main.ts `goBack`). */
    back(): void;
    /** Close to the free map: the history is cleared. */
    close(): void;
    /** The stop sheet's ↻ button. */
    refreshStop(): void;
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
  const workerDeps = {
    clock,
    scheduler: clock,
    kv,
    log,
    feeds: replay ? replayTransitFeeds(replay) : NO_LIVE_FEEDS,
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
    build: i => buildCatalog(i),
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
  const current = (): CatalogState | null => catalog.current;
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
  // The stop's session (main.ts `place`, `selLoc`); its arrivals are the controller's.
  let place: Place | null = null,
    selLoc: Id | null = null;
  const stopArrivals = new StopArrivalsController({
    index,
    placeId: () => place?.id ?? null,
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
  const releaseStop = () => {
    stopArrivals.stop();
    place = null;
    selLoc = null;
    stopArrivals.clear();
  };
  const sameDestination = (reason: ShowReason) => (reason === 'direction' ? 'refresh' : reason);

  // The headless half of main.ts's apply*Frame, in their order: mount the frame, start the screen's session.
  router.register({
    map: {
      kind: 'map',
      mount: frame => {
        router.flushClose();
        router.mount('map');
        router.replace(frame);
        router.settle();
      },
    },
    search: {
      kind: 'search',
      mount: frame => {
        router.flushClose();
        router.mount('search');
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
        const same = place?.id === p.id;
        if (!same) stopArrivals.clear(); // never Stop B with Stop A's arrivals while B's first poll is in flight
        const nextLoc = stopFrameSide(index(), p, frame.locationId, { placeId: place?.id ?? null, locationId: selLoc });
        place = p;
        selLoc = nextLoc;
        router.mount('stop');
        router.replace({ ...frame, locationId: nextLoc, tab: nextLoc, camera: frame.camera });
        stopArrivals.start(p);
      },
      capture: () => selLoc,
      unmount: () => releaseStop(),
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
      },
      unmount: () => routeArrivals.stop(),
    },
  });
  router.setBusy(() => !!place);
  const stopAdoption = installCatalogAdoption({ catalog, router, applied: () => {} });
  const stopPresence = presence.subscribe(e => {
    if (e === 'online' || e === 'offline') connectionChanged(e === 'online', { arrivals, routeArrivals, stopArrivals });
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
      const samePlace = place?.id === p.id;
      const side = locationId ?? (samePlace ? selLoc : null) ?? stopFrameSide(index(), p, null, { placeId: null, locationId: null });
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
      const contextLocationId = e.contextLocationId ?? (now.kind === 'stop' ? selLoc : null);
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
      closeToMap(now.kind === 'stop' ? now.freeCamera : now.camera); // main.ts closePlaceNow: the map behind the stop
    },
    refreshStop() {
      if (place) stopArrivals.manualRefresh();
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
    stopArrivals,
    routeArrivals,
    places: current,
    index,
    stop() {
      if (!place || !selLoc) return null;
      const now = clock.now();
      const view = presentLocation({
        result: stopArrivals.result,
        locationId: selLoc,
        now,
        lastError: stopArrivals.lastError,
        unchanged: stopArrivals.unchanged,
        lang,
        departures: stopArrivals.departures,
        city: cityOfLocations(index(), [selLoc]),
      });
      const sourceClock = stopArrivals.result ? sourceClockText(view.sourceUpdatedAt, now) : null;
      return {
        placeId: place.id,
        locationId: selLoc,
        result: stopArrivals.result,
        lastError: stopArrivals.lastError,
        refresh: stopArrivals.refresh,
        unchanged: stopArrivals.unchanged,
        view,
        status: refreshStatusText(stopArrivals.refresh, now, sourceClock, lang),
      };
    },
    route: () => (router.mounted === 'route' ? route : null),
    demand(d = {}) {
      return liveDemand({
        index: index(),
        route: router.mounted === 'route' ? route : null,
        place: place && { id: place.id, locationIds: place.locations.map(l => l.id) },
        showBuses: d.showBuses ?? false,
        allBuses: true,
        feeds: ['tpe', 'ntpc'],
        mounted: router.mounted,
        sheetProgress: 0,
        online: presence.online(),
        journeyCity: null,
        riding: false,
        fleetReady: false,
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
      stopPresence();
      stopRoute();
      worker?.terminate();
      stopArrivals.release();
      routeArrivals.stop();
    },
  };
}

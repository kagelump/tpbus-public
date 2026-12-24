import { cancelLeave, playLeave } from '../ui/motion';
import { CAMERA_MS } from '../core/spring';
import { ICON_LOCATE, ICON_LOCATE_OFF } from '../ui/icons';
import { setButtonName } from '../ui/button-name';
import { createPredictor } from './predictor';
import { busFeeds } from './bus-feeds';
import { startPerfScenarios } from './perf-scenarios';
import { ReminderTelemetry } from '../measurement/reminder-telemetry';
import { wireTelemetry } from './telemetry-wiring';
import { MapCard } from '../ui/map-card';
import type { BikeStationsController } from '../features/bikes/controller';
import { BIKE_LOAD_ZOOM } from '../core/bike-zoom';
import { wireMetroMap } from './metro-map';
import { DataClient, deferredWorkerHost } from '../data/client';
import type { DevData } from './dev-data';
import { LIVE_POLLER_PORTS, MIN_DELAY_MS, Poller } from '../data/poller';
import { missingPathSources } from '../core/routepaths';
import { BusFeedPoller } from '../data/busfeeds/poller';
import { eventBatch, fetchEventBatch } from '../data/busfeeds/events';
import { fetchCrowding } from '../data/crowding';
import { crowdingNeed, crowdingOf, crowdingText } from '../core/crowding';
import { CrowdingWatch } from '../services/crowding';
import type { SourceId } from '../core/prediction/types';
import { asset } from '../data/asset';
import { tune } from '../ui/tune';
import { LIVE_VIEW } from '../core/prediction/policy';
import type { PatternKey } from '../core/prediction/types';
import { decodePattern, fitsStops, type RoadBundle } from '../core/geometry/roadshapes';
import { RoadShapeSet } from '../data/routeshapes';
import { busRouteLabel } from '../core/busLabel';
import { loadBusColors } from '../data/buscolors';
import { buildCatalog, type CatalogState } from '../core/catalog';
import { StaticCatalog } from '../services/static-catalog';
import { installCatalogAdoption } from './catalog-adoption';
import { demandPlace, LiveBuses } from './live-buses';
import { connectionChanged as connectionChangedFor } from './connectivity';
import { store } from '../core/store';
import { palOf } from '../core/theme';
import { search, startsWithQuery, type SearchIndex } from '../core/search';
import { SteppedSearchIndex } from '../core/search-index-steps';
import { type Lang, isLang, resolveLang, readLang, writeLang, tr, nameFor, routeNameText, htmlLang, reportButtonLabel } from '../core/i18n';
import { LazyReportSheet, reportUnavailableText } from '../ui/report-sheet-lazy';
import { createInstallationRevokeClient, createReportClient, createReportHandoffClient } from '../data/report-client';
import { createFeedbackLink } from '../measurement/feedback-link';
import { nativeOwnsBack } from '../adapters/system-back';
import {
  assertReportChannel,
  reportIntegrityToken,
  reportReleaseInfo,
  supportEndpoint,
  supportPlatform,
  supportPrivacyUrl,
} from '../adapters/report-integrity';
import { reportScreen, reportSnapshot } from '../core/report-snapshot';
import { FleetService } from '../services/fleet';
import { journeyGps, stopEtaNeed } from '../core/live-demand';
import { LaunchView, NearbyController, NearbyHintView, YouDotPainter } from '../features/location';
import { FollowController, NO_SUSPEND, RideSearchPanel, suspendSummary } from '../features/follow';
import {
  afterGesture,
  fabLook,
  followsYou,
  locateTap,
  userCamera,
  type LocateAvailability,
  type MapMode,
} from '../core/location/locate-cycle';
import { BOOT_EFFECTS, settingEffects, SettingsController, SettingsMenu, SettingsView, type SettingEffect } from '../features/settings';
import { responsivenessSync, wireUsage } from './usage-wiring';
import { onOwnTask, work } from '../measurement/work';
import './work-instrumentation';
import { RideReminderUi } from '../features/journey/reminder-ui';
import { nativeRideReminder, openLocationSettings } from '../platform/ride-reminder';
import { journeyAlert, rideTrace } from '../ui/journey-variants';
import { JourneyRuntime } from '../services/journey';
import { fixtureRideReminder, playRideTrack } from './dev-ride-reminder';
import { startDisplayRefresh } from '../core/refresh';
import { HomeStore, homeAlreadyOpen } from '../core/home-store';
import { SettingsStore, type Settings } from '../core/settings';
import { type ViewThemes } from '../core/theme';
import { areaZoom, findNearby, inTaiwan, isValidCoordinate, rankLocsFor } from '../core/nearby';
import { isNativeApp, locationSupported, nativePlatform } from '../data/location';
import { deviceLocation, LocationTracker } from '../data/location-tracker';
import type { DeviceFix } from '../ports/location';
import { PageLocationService } from '../services/location';
import { ArrivalsService } from '../services/arrivals';
import { IntercityService, type KlTransport } from '../services/intercity';
import { failureReports, feedDown, reportedStorage, rethrow, wireAppFailures } from './failure-reports';
import { liveKlTransport } from '../platform/kl-transport';
import { intercityMode } from '../ui/intercity-mode';
import { bindSlots, Channel, ClaimChannel } from '../shell/events';
import { Layout, resizeSheetKind } from '../shell/layout';
import { Router, type ShowReason } from '../shell/router';
import { Capacitor } from '@capacitor/core';
import {
  otaAppReady,
  nativeVersion,
  getChannel,
  setChannel,
  nativeUpdateToShow,
  dismissNativeUpdate,
  storeUpdateLink,
  type NativeUpdate,
  type OtaRuntime,
  type OtaProblem,
} from '../ota';
import { parseDeepLink } from '../core/deeplink';
import { armHeadingOnGesture } from '../data/heading';
import { nextBusText } from '../core/next-bus';
// the ride's pointer kind (FollowDeps.coarsePointer), as the GL bus layer reads it
import { COARSE_POINTER } from '../platform/pointer';
import { directionName } from '../core/compass';
import { mountCompassDial } from '../ui/compass-dial';
import { readSavedView, VIEW_KEY } from '../core/launch-view';
import { loadQuickStops, QuickStopsKeeper } from '../data/quick-stops';
import { userFixUsable, type UserFix } from '../core/user-fix';
import { esc } from '../ui/cards';
import { installationIdentity } from '../adapters/installation-identity';
import { createMeasurement } from './measurement';
import { createPostHogSearchQa } from './posthog-search-qa';
import { createDiagnostics, installDiagnostics, journeyDiag } from './diagnostics';
import { journeyCandidates } from '../core/journey-candidates';
import { glDiagnosticReads } from './gl-diagnostics';
import { SearchScreenController } from '../features/search/screen';
import { bindEscape, createBackChain, installSystemBack, type SystemBack } from '../shell/back-chain';
import { installBackHandlers } from '../shell/back-handlers';
import { buildRouteKeys, type RouteKeyCatalog } from '../features/search/keypad';
import { buildRouteDetail, type RouteDetail } from '../core/route-detail';
import type { AlertScreens } from './service-alerts';
import { haptic } from '../ui/haptics';
import { timedArrivalEvidence } from '../core/route-arrivals';
import { formatDestination, renderRouteBackButton, renderRouteSheetHtml, patchRouteSheet } from '../ui/route-detail';
import { routeDirectionContext } from '../core/route-direction';
import { HANDLE_PX, openStopMapCamera, type Camera, type SceneFrame } from '../core/scene';
import type { TapDot } from '../core/maptap';
import { drawerHeight, handleExtraPx } from '../core/drawer';
import { fitStopCamera, projectOffset, rotate } from '../core/fit';
import * as routeMapCore from '../core/route-map';
import type { RouteViewport } from '../core/route-map';
import {
  planRouteCamera,
  progressOf,
  routeFitViewport as routeLayoutFitViewport,
  routeFocusBand as routeLayoutFocusBand,
  type RouteCameraPlan,
  type RouteLayout,
} from '../features/route/model';
import { RouteArrivalsController } from '../features/route/arrivals';
import { RouteListController } from '../features/route/list';
import { routeFares } from './route-fares';
import { routeTimetable } from './route-timetable';
import { RouteCameraController, sameCameraValue } from '../features/route/camera';
import { RouteScreenController, type RouteEntry } from '../features/route/screen';
import { StopController } from '../features/stop/controller';
import { StopSheetView } from '../features/stop/view';
import { NO_STOP_LAYERS, StopScreenController } from '../features/stop/screen';
import { liveClock, liveScheduler } from '../platform/clock';
import { occurrenceAfterContext, routeSync, type RouteSyncResult } from '../core/route-sync';
import type { StaticIndex, Place, Direction, StopLocation, ArrivalsResult } from '../core/types';
import { createDeviceClockMonitor, fetchTrustedTime, resultClocks } from '../data/trusted-time';
import { PLACES_BASE, TRUSTED_TIME_URL, WALK_BASE } from '../config';
import { distM } from '../core/geo';
import { GeoBundles } from '../services/geo-bundles';
import { liveLog } from '../platform/log';
import { liveGeoFetch } from '../platform/assets';
import { manifestOf, SchedRegions } from '../services/sched-regions';
import { isScheduledId } from '../core/intercity';
import { REGIONS_MANIFEST } from '../core/sched-regions';
import { liveKv, liveSyncKv } from '../platform/kv';
import { liveRideServiceDownloads } from '../platform/ride-service-orders';
import { RideServiceOrders } from '../services/ride-service-orders';
import { nowMs, tlog, startStallWatch, startSlowCallbackWatch, reportWindow, enablePerf, perfRequested, perfOn, perfFlag } from '../perf';
import { labelsAvoidBusPaths, setLabelsAvoidBusPaths } from '../renderers/native-experiments';
import { SceneCameraPort } from '../ui/scene-camera-port';
import { installViewHook, type ViewHook } from '../ui/view-hook';
import { buildMap, pageMapKind, storeMapKind, storedMapKind, MAP_KINDS, type MapKind } from './platform';
import { SceneController, bindSheet } from '../ui/controller';
import { HomePanel } from '../features/home/view';
import { HomeController } from '../features/home/controller';
import { HomeChrome } from '../features/home/chrome';
import type { HomeLocation } from '../ui/home-sheet';
import { loadWithRetry } from '../ui/startup-error';
import { RecentsStore } from '../core/recents';
import { visibleCentre } from '../core/zero-state';
import { MapIntentStore } from '../presentation/map-intent';
import { CameraDirector, EVERY_AXIS, cameraEase, sceneAnchor, sceneFit, sceneOpen } from '../presentation/camera-director';
import type { PlanDoors } from '../features/plan/doors';
import type { Here, PlanController } from '../features/plan/controller';
import type { PlanDestination } from '../features/plan/model';
import type { PlanScreen } from '../features/plan/screen';
import type { TripController } from '../features/trip/controller';
import type { PlanPicker } from '../features/plan/picker';
import { PinCard } from '../features/plan/pin-card';
import { planHere as hereFrom, waitForFix } from '../features/plan/here';
import { placeEndpoint } from '../features/search/places';
import { PlaceSource } from './place-source';
import {
  focusControl,
  focusQuietly,
  trackInputModality,
  byFocusKey,
  snapshotFocus,
  restoreFocus,
  firstVisible,
  isVisible,
  isImeKey,
} from '../ui/focus';
import {
  firstAvailableDirection,
  frameKey,
  routeFocusIntent,
  searchOverlayForBack,
  type CameraSnapshot,
  type Detent,
  type MapFrame,
  type NavigationFrame,
  type PlanEndpoint,
  type PlanFrame,
  type PlanPoint,
  type RouteFrame,
  type SearchFrame,
} from '../core/navigation';
import { $ } from '../ui/dom';

/**
 * The environment main.ts chooses (docs/architecture/app-shell.md#srcapp-the-composition-root): the page's query, `?fixture`, the
 * `?replay=`/`?record` dev data, where the OTA check runs, a perf scenario build and a native regression build. Each field is the
 * binding main.ts held under the name the root still reads it by.
 */
export interface AppEnv {
  /** The page's query (`Q`). */
  query: URLSearchParams;
  /** `?fixture` (dev and test builds only): hermetic fixture data and feeds (`FIXTURE_OFFLINE`). */
  fixtureOffline: boolean;
  /** `?fixture` without `&tiles`: the bundled style with empty base tiles (`FIXTURE_MAP_OFFLINE`). */
  fixtureMapOffline: boolean;
  /** `?replay=`/`?record` (dev and test builds only): the data core on a recorded session or recording the live feeds, else null. */
  devData: Promise<DevData> | null;
  /** Where the OTA check runs, given how a bundle held back is reported: a device's updater, a dev stand-in, or null on the web. */
  ota: (report: (cause: OtaProblem) => void) => OtaRuntime | null;
  /** `VITE_PERF_SCENARIO` (`PERF_SCENARIO`): the perf scenarios this build plays, empty in every other build. */
  perfScenario: string;
  /** `VITE_NATIVE_E2E` without the replay gate (`NATIVE_E2E`): the installed app on the bundled fixture data. */
  nativeE2e: boolean;
}

/** The app root: builds and wires everything for the environment `env` and starts the boot. */

export function bootstrap(env: AppEnv): void {
  // The environment under main.ts's old names. Each field that only a dev, test, perf or native regression build sets is read behind
  // that build's flag, so a build without it still folds the field to a constant and drops the code it guards (the perf runner, the
  // synthetic fleet, the fixture and replay paths), as when these were main.ts's module constants.
  const { query: Q, ota } = env,
    FIXTURE_OFFLINE = __FIXTURES__ && env.fixtureOffline,
    FIXTURE_MAP_OFFLINE = __FIXTURES__ && env.fixtureMapOffline,
    devData = __FIXTURES__ ? env.devData : null,
    PERF_SCENARIO: string = import.meta.env.VITE_PERF_SCENARIO ? env.perfScenario : '',
    NATIVE_E2E = import.meta.env.VITE_NATIVE_E2E === '1' && env.nativeE2e;
  /** The geo bundles under public/geo (lanes, road shapes, crossings, platforms, signals): one instance for the page (services/geo-bundles, step 4.1). */
  const geo = new GeoBundles({ fetch: liveGeoFetch, log: liveLog });
  const FIXTURE_FEEDS = { tpe: asset('/fixtures/blobbus'), ntpc: asset('/fixtures/ntpcbus') };
  /** The route view's reported crowding (services/crowding): live feeds only, never `?fixture`, a replay, the perf fleet or native e2e. */
  const crowding =
    FIXTURE_OFFLINE || devData || PERF_SCENARIO || NATIVE_E2E
      ? null
      : new CrowdingWatch({
          index: () => catIndex(), // the callbacks run only once polling starts, after boot
          fetch: (city, idx, signal) => fetchCrowding(city, idx, signal),
          poller: (fetch, onBatch, o) => new BusFeedPoller(fetch, onBatch, o),
          onChange: () => {
            if (route && routeNextBusText(route) !== shownNextBusText) repaintRouteArrivals();
          },
          onError: (city, e) => (console.warn(`[tpbus] ${city} crowding feed down:`, String(e)), failed('feed', 'crowding', 3)(e)),
        });
  /** Named failures (app/failure-reports), to PostHog error tracking in a release build; observability is read when one happens. */
  const { fail, failed } = failureReports(() => telemetry?.observability ?? measurement.observability);
  const reportOta = (cause: OtaProblem) => fail('ota_failed', cause);
  const OTA: OtaRuntime | null = ota(reportOta);
  /** The dev data once started: the diagnostics surface and the Developer options page read the replay and the recording from it. */
  let devDataReady: DevData | null = null;
  devData?.then(
    d => (devDataReady = d),
    e => console.error('[tpbus] ?replay / ?record:', String(e)),
  );
  /** No location (denied, unavailable, still waiting): the whole city. The ?fixture data only covers the Xinyi area, so it opens there. */
  const TAIPEI_VIEW: Camera = { center: [121.517, 25.048], zoom: 14.7, pitch: 0, bearing: 0 }; // Taipei Main Station: dense with bus service, close enough to show the stop markers and labels at once
  const FIXTURE_VIEW: Camera = { center: [121.5487, 25.0335], zoom: 15, pitch: 0, bearing: 0 };
  /** Mutable wrapper so the route camera fit can be fault-injected in browser evidence; production uses the pure module. */
  const routeMap = { ...routeMapCore };

  /**
   * Keelung eBus for the intercity rows: the dev data's (a replay's downloads, or the live feed recorded) under `?replay` /
   * `?record`, else this platform's (native: the HTTP plugin; the dev server: its proxy; a web build: none, the timetable only).
   */
  const klTransport: KlTransport | null = devData
    ? {
        fetchPath: (path, signal) =>
          devData.then(d => (d.intercity ? d.intercity.fetchPath(path, signal) : Promise.reject(new Error('no Keelung eBus here')))),
        // Tainan's site is not recorded or replayed: under ?record it is asked live (when this platform can), under ?replay not at all.
        fetchFeed: (feed, route, goback, signal) =>
          devData.then(d =>
            d.mode.kind === 'record' && liveKlTransport()?.fetchFeed
              ? liveKlTransport()!.fetchFeed!(feed, route, goback, signal)
              : Promise.reject(new Error(`no ${feed} here`)),
          ),
      }
    : liveKlTransport();
  const intercity = new IntercityService({
    transport: klTransport,
    clock: liveClock,
    mode: intercityMode,
    log: liveLog,
  });
  /**
   * The device clock check (#263, data/trusted-time): an arrivals answer that reads stale on the device clock asks the trusted clock (rate
   * limited), so a fast device clock reads as a clock problem rather than as old data. Not under `?replay=`, whose page clock is the
   * session's on purpose.
   */
  const deviceClock = createDeviceClockMonitor({
    fetchTime: fetchTrustedTime(TRUSTED_TIME_URL),
    now: () => Date.now(),
    monotonic: () => performance.now(),
    onChange: () => {
      if (stopSession.place) stopView.renderCards();
      repaintRouteArrivals();
      home.refresh();
    },
  });
  const observeClocks = __FIXTURES__ && Q.has('replay') ? () => {} : (r: ArrivalsResult) => deviceClock.observe(resultClocks(r));
  /** The data worker's choice of data at boot (`?fixture`, `?fixture=long`); a Retry loads the same. */
  let dataChoice: boolean | 'long' = false;
  const data = new DataClient(devData ? deferredWorkerHost(devData.then(d => d.worker)) : undefined),
    /** The stop catalog's owner (services/static-catalog, step 4.4): loading, ready or failed, the refreshed index not adopted yet, and the
     *  worker's restart. Indexes the worker pushes go to it (`data.onIndex`, which browser flows call to stand in for a refresh). */
    staticCatalog = new StaticCatalog({
      init: () => data.init(dataChoice),
      onIndex: fn => (data.onIndex = fn),
      restartWorker: reason => data.restart(reason),
      build: (i, places) =>
        buildCatalog(
          i,
          (label, fn) => {
            const t = nowMs();
            fn();
            tlog(`  setIndex: ${label}`, t);
          },
          places,
        ),
      clock: liveClock,
      log: liveLog,
    }),
    /**
     * ETA watches and requests (services/arrivals, step 4.5). `data.arrivals` is read at each call (browser flows replace it); the
     * intercity rows are added to its answer here, on the page (services/intercity).
     */
    arrivalsService = new ArrivalsService({
      fetch: (locationIds, scope) =>
        data.arrivals(locationIds, scope).then(r =>
          // The intercity layer never takes the city rows down: if it throws, the answer goes on without it.
          intercity
            .augment(r, staticCatalog.current?.index, locationIds, scope)
            .catch(e => {
              liveLog.line('intercity arrivals failed', undefined, { err: String(e).slice(0, 120) });
              return r;
            })
            .then(a => {
              observeClocks(a);
              return a;
            }),
        ),
      prefetch: locationIds => data.prefetch(locationIds),
      connectionRestored: () => (intercity.retry(), data.connectionRestored()),
      loop: (fetch, onResult, onError, onState, minimumDelayMs, city) =>
        new Poller(fetch, onResult, feedDown(onError, failed, city), onState, minimumDelayMs, LIVE_POLLER_PORTS, city),
      routeFloorMs: MIN_DELAY_MS,
      log: liveLog,
    }),
    /**
     * The scheduled regions (services/sched-regions): the regions in view and those serving a favourite, the open route or stop, or a deep
     * link are loaded in the data worker, whose index with them laid comes through the catalog adoption gate like a refresh. The ones on
     * screen or saved are named in every ask, so they are never dropped.
     */
    schedRegions = new SchedRegions({
      manifest: () => liveGeoFetch(`/${REGIONS_MANIFEST}`, { timeoutMs: 20_000 }).then(manifestOf),
      ensure: ids => data.ensureRegions(ids),
      laid: () => staticCatalog.current?.index.intercity?.regions ?? [],
      pinnedIds: () =>
        [...homeStore.favorites(), ...(route ? [route.routeId] : []), ...(stopSession.place?.locations.map(l => l.id) ?? [])].filter(
          isScheduledId,
        ),
      onCatalog: fn => staticCatalog.state.subscribe(() => fn()),
      scheduler: liveScheduler,
      log: liveLog,
      onSettled: () => (home.paint(), void (!$('results').hidden && searchCtl.show())), // both may have said stops were loading
      onArriving: () => home.paint(),
    }),
    /** The map backend (src/app/platform.ts): native or gl (GlJsRenderer), both behind the renderer host, and why. */
    mapChoice = pageMapKind(),
    mapKind = mapChoice.kind,
    /**
     * `mapHost`: the renderer host (renderer-host/renderer-map-host.ts) on every backend; what only a native renderer does is guarded
     * with `mapKind`. `glBackend`: the GL JS backend's own
     * objects on gl (null on native), for the dev diagnostics and the perf build only.
     */
    { host: mapHost, gl: glBackend } = buildMap(mapKind, { offline: FIXTURE_MAP_OFFLINE }),
    /**
     * The app's camera moves (steps 3.5b, 3.5c) and whether the map takes gestures (3.5d): intents and `interactive` through the camera
     * port below, never `mapHost.jumpTo/easeTo/stopCamera`, the controller's eases, `mapHost.stopRouteMotion` or `mapHost.setInteractive`
     * (lint).
     */
    cameraDirector = new CameraDirector({
      port: () => cameraPort,
      log: (message, data) => console.warn(message, data),
    }),
    /** The sheets' geometry (shell/layout, steps 1.7a–1.7c): one copy, which screens configure and the controller frames with, and the
     *  free map's visible band. The DOM is measured here. */
    layoutModel = new Layout({
      viewport: () => ({ w: innerWidth, h: innerHeight }),
      safeTopPx: () => {
        const probe = document.createElement('div');
        // --safe-top is the inset plus the journey bar at the top (--jt); --jb is the bar at the bottom, which lifts the sheets by its height.
        probe.style.cssText =
          'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-top:calc(var(--safe-top, env(safe-area-inset-top)) + var(--jb, 0px))';
        document.body.appendChild(probe);
        const px = parseFloat(getComputedStyle(probe).paddingTop) || 0;
        probe.remove();
        return px;
      },
      // Layout offsets ignore transforms: the bar slides away in the stop detail view and the paddings must not follow it.
      searchBarBottomPx: () => $('top').offsetTop + $('searchbox').offsetTop + $('searchbox').offsetHeight,
      journeyBottomPx: () => parseFloat(document.documentElement.style.getPropertyValue('--jb')) || 0,
      tabsPaddingBottomPx: () => parseFloat(getComputedStyle($('tabs')).paddingBottom),
      homeSheetPx: () => home.visibleHeight(),
    }),
    ctl = new SceneController(mapHost, layoutModel.sheetCell, cameraDirector),
    /** The director's port (ui/scene-camera-port, step 3.5c): the host's for a map move, the controller (its animator) for a scene move. */
    cameraPort = new SceneCameraPort({
      host: mapHost,
      scene: ctl,
      routeMotion: mapHost,
    });
  /**
   * The map's and the sheet's inbound events (shell/events, step 1.8). Each renderer-host and controller slot is bound here, once, to its
   * channel; the app subscribes to the channels instead of assigning the slots (lint: no `mapHost.on*` or `ctl.on*` assignments).
   */
  const mapEvents = {
    placeWarm: new Channel<[placeId: string, locationId: string]>(),
    placeTap: new Channel<[placeId: string, locationId?: string]>(),
    routeStopTap: new Channel<[occurrence: number, locationId: string]>(),
    routeLoopStopTap: new Channel<[direction: Direction, occurrence: number]>(),
    emptyMapTap: new Channel<[]>(),
    routeContact: new Channel<[]>(),
    routeRelease: new Channel<[]>(),
    routeGestureMove: new Channel<[camera: Camera]>(),
    stopMove: new Channel<[c: Camera, userInitiated?: boolean]>(),
    freeMove: new Channel<[c: Camera, userInitiated?: boolean]>(),
    routeOverlayChange: new Channel<[]>(),
    locationTap: new Channel<[locationId: string]>(),
    stopChoose: new Channel<[options: TapDot[]]>(),
    /** A tap on a YouBike station (contract §20). */
    bikeTap: new Channel<[stationId: string]>(),
    /** A tap on bare map: a subscriber that closes a card claims it (the host then skips its own empty-map handling). */
    emptyTap: new ClaimChannel<[]>(),
    touched: new Channel<[]>(),
    /** A long press on the map (the GL JS renderer): the planner's dropped pin. */
    longPress: new Channel<
      [coordinate: readonly [number, number], point: { x: number; y: number }, stop: { placeId: string; locationId: string } | null]
    >(),
  };
  const sheetEvents = {
    frame: new Channel<[f: SceneFrame, p: number]>(),
    /** A release towards peek: a subscriber that handles it (the stop closes) claims it, and the controller does not settle. */
    releaseToPeek: new ClaimChannel<[]>(),
  };
  bindSlots(mapHost, {
    onPlaceWarm: mapEvents.placeWarm,
    onPlaceTap: mapEvents.placeTap,
    onRouteStopTap: mapEvents.routeStopTap,
    onRouteLoopStopTap: mapEvents.routeLoopStopTap,
    onEmptyMapTap: mapEvents.emptyMapTap,
    onRouteContact: mapEvents.routeContact,
    onRouteRelease: mapEvents.routeRelease,
    onRouteGestureMove: mapEvents.routeGestureMove,
    onStopMove: mapEvents.stopMove,
    onFreeMove: mapEvents.freeMove,
    onRouteOverlayChange: mapEvents.routeOverlayChange,
    onLocationTap: mapEvents.locationTap,
    onStopChoose: mapEvents.stopChoose,
    onBikeStationTap: mapEvents.bikeTap,
    onEmptyTap: mapEvents.emptyTap,
    onTouched: mapEvents.touched,
    onLongPress: mapEvents.longPress,
  });
  bindSlots(ctl, { onFrame: sheetEvents.frame, onReleaseToPeek: sheetEvents.releaseToPeek });
  /** `window.__tpbus.view` (dev and VITE_DEBUG builds), once the map is up: the browser flows' renderer-neutral view of the map. */
  let viewHook: ViewHook | null = null;
  const homeStorage = reportedStorage(() => {
    try {
      // Perf scenario builds keep settings, favourites and history in memory: every run starts the same, and a perf build installed over
      // the app leaves its saved data alone.
      if (PERF_SCENARIO) {
        const m = new Map<string, string>();
        return {
          getItem: (k: string) => m.get(k) ?? null,
          setItem: (k: string, v: string) => void m.set(k, v),
          removeItem: (k: string) => void m.delete(k),
        } as unknown as Storage;
      }
      return localStorage;
    } catch {
      return null;
    }
  }, failed);
  /** The one owner of the device location: watch, latest fix, last-known fix across launches. Started by startLocation. Read only
   *  through `locationService` (services/location, step 1.4), which publishes its fix, heading, permission and watch as one store. */
  const tracker = new LocationTracker(deviceLocation, homeStorage, Date.now, (event, extra) => tlog(event, undefined, extra));
  const locationService = new PageLocationService(tracker, { now: Date.now });
  const homeStore = new HomeStore(homeStorage),
    settings = new SettingsStore(homeStorage);
  if (PERF_SCENARIO && perfFlag('lowpowerfollow')) settings.set('lowPowerRide', true);
  if (PERF_SCENARIO && !perfFlag('nobuses')) settings.set('showBuses', true); // `nobuses`: the run without predicted buses, to cost them
  const viewThemes = (s: Settings): ViewThemes => ({ map: s.mapTheme, stop: s.stopTheme });
  /** What the map shows (steps 3.3a, 3.3b, 3.4i): sections write its slots, which the map host builds its scene from; camera commands stay direct until 3.5. */
  const mapIntent = new MapIntentStore(mapHost);
  /** The UI language (prefs). setLanguage is its only writer; what re-renders on a change subscribes below setLanguage, in order. */
  const language = store<Lang>(resolveLang(readLang(homeStorage), [navigator.language, ...(navigator.languages ?? [])]));
  const uiLang = (): Lang => language.get();
  mapIntent.writeBase({ themes: viewThemes(settings.get()), lang: uiLang() }); // before the map's style is built: it starts in the chosen colours and language
  /** False until the stop data first arrives from the worker. The map is on screen before that: what needs the data waits (afterData). */
  let dataLoaded = false,
    resolveDataReady!: () => void;
  const dataReady = new Promise<void>(r => (resolveDataReady = r));
  /** Before the stop data: runs `fn` once it arrives and returns true (the caller returns). After: returns false (the caller goes on). */
  function afterData(fn: () => void): boolean {
    if (dataLoaded) return false;
    void dataReady.then(fn);
    return true;
  }
  /** The stop catalog in use (core/catalog.ts): the static index and its places, null until the stop data arrives. Its owner is staticCatalog. */
  const catalog = { get: (): CatalogState | null => staticCatalog.current };
  /** The static index; undefined before the stop data arrives, as the old binding was (read it only after afterData / dataLoaded). */
  const catIndex = (): StaticIndex => catalog.get()?.index as StaticIndex;
  const NO_PLACES: readonly Place[] = Object.freeze([]);
  const catPlaces = (): readonly Place[] => catalog.get()?.places ?? NO_PLACES;
  /** The places on the map and in nearby lists: no drop-off-only stops (CatalogState.mapPlaces). */
  const catMapPlaces = (): readonly Place[] => catalog.get()?.mapPlaces ?? NO_PLACES;
  const placeOf = (placeId: string): Place | undefined => catalog.get()?.placeById.get(placeId);
  const placeAt = (locationId: string): Place | undefined => catalog.get()?.locToPlace.get(locationId);
  /** Built on first use and pre-warmed when idle in short steps (core/search-index-steps), not in setIndex: only needed once someone types. */
  const si = new SteppedSearchIndex({ index: catIndex, places: catPlaces, run: fn => work('search_index', fn), log: tlog, now: nowMs });
  const searchIndex = (): SearchIndex => si.get();
  /**
   * Pre-warm the search index so the first keystroke is not slow, and on a touch screen the keypad's catalog so the first tap on the
   * search box is not either: each on its own task, a moment apart, so neither stacks onto the other and a tap can land between them
   * (tpbus-public#84: an early tap waited ~0.3 s behind both on a 4× slowed CPU). Again after every adopted catalog: catalogChanged drops
   * both, and a refresh adopted after boot left the first tap to build the keypad's catalog inside its focus task, where the keypad's
   * slide-in starts.
   */
  let warmTm: ReturnType<typeof setTimeout> | undefined;
  const prewarmSearch = (delayMs: number) => {
    clearTimeout(warmTm);
    warmTm = setTimeout(() => {
      si.prewarm(() => void (COARSE_POINTER && (warmTm = setTimeout(() => routeKeyCatalog(), 250))));
    }, delayMs);
  };
  /** The bus route keypad's catalog, in the UI language. Built on first use; null until the route data is in. */
  let rkFor: { i: StaticIndex; lang: Lang; v: RouteKeyCatalog } | null = null;
  const routeKeyCatalog = (): RouteKeyCatalog | null => {
    if (!dataLoaded) return null;
    if (rkFor?.i !== catIndex() || rkFor.lang !== uiLang())
      rkFor = { i: catIndex(), lang: uiLang(), v: buildRouteKeys(Object.values(catIndex().routes), uiLang()) };
    return rkFor.v;
  };
  /** The open stop's session (features/stop/controller, step 6.1): the mounted place, its side and its arrivals session (step 4.8). */
  const stopSession = new StopController({
    index: () => catIndex(),
    watch: (request, handlers) => arrivalsService.watch(request, handlers),
    render: why => {
      if (why !== 'result') return stopView.renderCards();
      const tr0 = nowMs();
      stopView.renderCards();
      tlog('renderCards after arrivals', tr0);
    },
    clock: liveClock,
  });
  // Live buses: the fleet's demand, and whether they wait for the branch-id route map (app/live-buses, shared with app/kernel).
  const liveBuses = new LiveBuses({
    fleet: { setDemand: d => fleet.setDemand(d) },
    input: p =>
      catIndex()
        ? {
            index: catIndex(),
            route: router.mounted === 'route' ? route : null,
            place: demandPlace(p),
            showBuses: settings.get().showBuses,
            allBuses: ALL_BUSES,
            feeds: Object.keys(BUS_FEEDS),
          }
        : null,
    changed: (_pending, rose) => {
      paintBusesBtn();
      if (rose)
        announce(
          tr(
            uiLang(),
            '即時公車需要先更新路線資料，完成後會自動顯示。',
            'Live buses need a route data update first; they will appear when it finishes.',
          ),
        );
    },
  });
  let pendingCardRoute: { focusKey: string | undefined; epoch: number; placeId: string; locationId: string | null } | null = null;
  let routeRoadShapesPending = false;
  /** The route sheet's arrivals poll and list-idle repaint (features/route/arrivals, step 2.5). */
  const routeArrivals = new RouteArrivalsController({
    index: () => catIndex(),
    frame: () => route,
    geometryOnly: __FIXTURES__ && Q.get('fixture') === 'long', // geometry-only fixture
    online: () => navigator.onLine,
    fetch: (locationIds, scope) => arrivalsService.fetch(locationIds, scope),
    poller: (fetch, scope, onResult, onError, onState) =>
      arrivalsService.watch({ purpose: 'route', fetch, scope }, { onResult, onError, onState }),
    refreshHighlight: () => refreshRouteBusHighlight(),
    updateArrivalCamera: () => routeCamera.updateArrival(),
    canRepaint: () => router.mounted === 'route' && !!route && !document.hidden && routeScreen.cardMotionEpoch === null,
    inputActive: () => routeInputActive(),
    render: () => {
      const detail = buildRouteDetail(catIndex(), route!.routeId, uiLang());
      if (detail) renderRouteSheet(route!, detail, true, true); // an ETA tick: the same rows with new times are patched in place
    },
    clock: liveClock,
    scheduler: liveScheduler,
  });
  /** The navigation history, the mounted screen, the navigation epoch and the deferred close (shell/router, step 1.5a). */
  const router = new Router({
    kind: 'map',
    camera: { ...TAIPEI_VIEW, center: [TAIPEI_VIEW.center[0], TAIPEI_VIEW.center[1]] },
  });
  /** The current route frame, or null: a read-only mirror of `router.nav.current` (step 1.5b), written only by this subscription, so it
   *  follows every history write at once (it was re-synced by hand at 19 sites). */
  let route: RouteFrame | null = null;
  router.state.subscribe(s => {
    route = s.nav.current.kind === 'route' ? s.nav.current : null;
  });
  /** The destinations (step 1.5c): each is its `apply*Frame` below, unmoved; only the router calls them. A 'direction' switch is route-only:
   *  callers already turn it into 'refresh' for the others, so `sameDestination` only narrows the type and never changes a reason. */
  const sameDestination = (reason: ShowReason) => (reason === 'direction' ? 'refresh' : reason);
  // Each screen releases its own session in `unmount` when another kind is shown (1.6); no apply*Frame clears another screen's state. The
  // stop hands the side it showed to the map (Back ranks the zero-state sheet around it) before releasing it.
  router.register({
    map: {
      kind: 'map',
      // The stop's captured side, also through a redirect (Back to a route whose data is gone); else the live selLoc, as before.
      mount: (frame, reason, _o, ctx) =>
        applyMapFrame(frame, sameDestination(reason), ctx.left !== undefined ? (ctx.left as string | null) : stopSession.selLoc),
    },
    search: { kind: 'search', mount: (frame, reason) => applySearchFrame(frame, sameDestination(reason)) },
    stop: {
      kind: 'stop',
      mount: (frame, reason) => stopScreen.apply(frame, sameDestination(reason)),
      capture: () => stopSession.selLoc,
      unmount: () => stopScreen.release(),
    },
    route: {
      kind: 'route',
      mount: (frame, reason, o) => routeScreen.apply(frame, reason, o.detail, o.stageCardMotion),
      unmount: () => {
        clearRouteMapChrome();
        routeList.clearParked();
      },
    },
    plan: {
      kind: 'plan',
      mount: frame => {
        if (plan) return plan.screen.apply(frame);
        // The first plan: its chunk loads, then the frame mounts unless the rider has gone elsewhere meanwhile.
        const epoch = router.epoch;
        loadPlan().then(
          p => {
            const f = router.nav.current;
            if (router.isCurrent(epoch) && f.kind === 'plan') p.screen.apply(f);
          },
          () => {
            // The chunk did not load (offline web, a broken update): say so and leave the empty plan; the next try loads again.
            planLoading = null;
            toast(tr(uiLang(), '目前無法開啟路線規劃，請稍後再試', "Can't open trip planning right now. Try again later"));
            if (router.isCurrent(epoch) && router.nav.current.kind === 'plan') goBack();
          },
        );
      },
      unmount: () => {
        plan?.picker.hide(true);
        $('plan-picker').hidden = true;
        plan?.screen.release();
        $('sheet').classList.remove('is-plan');
      },
    },
  });
  // Nearby discovery: the coarse origin lives only in this variable, and only while the "you" dot is on the map.
  // The device fix as the nearby, route and ride code read it (age from `at`): one object per services/location fix, so it keeps its
  // identity however often it is read.
  let userFixMemo: { from: DeviceFix | null; fix: UserFix | null } = { from: null, fix: null };
  function userFix(): UserFix | null {
    const d = locationService.state.get().fix;
    if (d !== userFixMemo.from) userFixMemo = { from: d, fix: d && { lat: d.lat, lon: d.lon, accuracy: d.accuracyM, at: d.takenAt } };
    return userFixMemo.fix;
  }
  /** The heading the 3D camera faces: a GPS course while moving, else the compass (services/location holds it). */
  const userHeading = () => locationService.state.get().heading;
  let mapMode: MapMode = 'free'; // locate-FAB state (see setMapMode)
  /** Set once launch's location start has settled: before then ◎ looks normal (the watch may still be starting). */
  let locationSettled = false;
  /** Map-first nearby: ◎'s fix, the coarse origin of its search (in memory only) and the hint card (features/location, step 2.6a). */
  const nearby = new NearbyController({
    view: new NearbyHintView({
      el: id => $(id),
      doc: document,
      lang: () => uiLang(),
      announce: t => announce(t),
      placeCompass: () => placeCompass(),
    }),
    lang: () => uiLang(),
    native: () => nativePlatform(),
    supported: () => locationSupported(),
    request: purpose => locationService.request({ ...LOCATE_NOW, purpose }),
    find: (origin, radiusM) => findNearby({ index: catIndex(), places: catMapPlaces(), origin, radiusM, lang: uiLang() }),
    afterData: retry => afterData(retry),
    inRoute: () => router.mounted === 'route',
    leave: () => {
      flushPendingClose();
      if (stopSession.place) stopScreen.closePlaceNow();
      searchScreen.closeSearchForAction();
    },
    afterClear: () => {
      // ◎ supersedes a pan still coming to rest: its moveend must not re-rank the sheet from the map centre (and announce that) over this fix.
      userMovedMap = false;
      $<HTMLInputElement>('q').blur();
    },
    centre: (origin, area) => {
      if (settings.get().map3d && !area) {
        setMapMode('3d');
        applyUserCamera(CAMERA_MS.standard);
      } // the user prefers 3D: the nearby view resumes it
      else {
        void cameraDirector.request({
          source: 'recenter',
          owns: EVERY_AXIS,
          target: { center: [origin.lon, origin.lat], zoom: area ?? Math.max(mapHost.liveCamera().zoom, 16), pitch: 0, bearing: 0 },
          animation: 'ease',
          durationMs: CAMERA_MS.standard,
        });
        setMapMode(area ? 'free' : 'centered'); // an area is not "on you": ◎ asks again, and never goes on to 3D
      }
    },
    routeLocated: fix => locatedInRoute(fix),
    paintYou: () => paintYou(),
    clearStopsContext: () => mapHost.stops?.setContext({ nearby: null }),
    syncHome: () => syncHomeLocation(),
    forceHomeOrigin: o => home.forceOrigin(o),
    announce: t => announce(t),
    toast: (t, ms) => toast(t, ms),
    timer: (ms, f) => {
      const t = setTimeout(f, ms);
      return () => clearTimeout(t);
    },
  });
  const aboutDialog = $<HTMLDialogElement>('about');
  // The pages' Back glyph follows the platform: ← on Android, ‹ on iOS and the web (style.css `.page-back`).
  document.documentElement.dataset.platform = Capacitor.getPlatform();
  /** The ⋯ menu's pages, Settings, Developer options and About (features/settings); `mount` adds their listeners below. */
  const settingsDialogs = new SettingsController({
    loadPlatforms: () => geo.platforms(),
    nativeVersion: () => nativeVersion(OTA?.updater),
    platform: () => Capacitor.getPlatform(),
    channel: { get: getChannel, set: setChannel },
    setTheme: (key, value) => settings.set(key, value),
    now: () => Date.now(),
  });
  const settingsView = new SettingsView(settingsDialogs, {
    el: id => $(id),
    lang: () => uiLang(),
    settings: () => settings.get(),
    appVersion: __APP_VERSION__,
    paintLabSwitches: () => paintBusesBtn(),
    paintPrivacy: () => paintPrivacy(!!reportSheet),
    telemetryOffered: () => telemetryOffered(!!reportSheet),
    restoreDialogFocus: (opener, key) => restoreDialogFocus(opener, key),
    syncBrowserBackArmed: () => syncBrowserBackArmed(),
    setLanguage: l => setLanguage(l),
    setKeypadSide: side => settings.set('keypadSide', side),
  });
  /** Stops and routes opened lately, for the zero-state sheet's 最近 tab (on the device only). */
  const recents = new RecentsStore(homeStorage);
  /** The app update a newer version needs, unless dismissed; null otherwise. */
  let nativeUpdate: NativeUpdate | null = null;
  /** This launch's OTA check has finished, the update note painted from it (diagnostics `otaChecked`). */
  let otaChecked = false;
  /** The zero-state sheet: starred and nearby boarding sides on the free map, with 附近 | 收藏 | 最近 at full (features/home/view). */
  const home = new HomePanel({
    // A request per poll as before (no round-trip line in the timing log: the sheet polls more than any screen).
    watch: ({ locationIds, city }, handlers) =>
      arrivalsService.watch({ purpose: 'home', fetch: () => arrivalsService.fetch(locationIds), city }, handlers),
    data: () => (dataLoaded ? { index: catIndex(), places: catMapPlaces(), locToPlace: catalog.get()!.locToPlace } : null),
    favorites: () => homeStore.favorites(),
    recents,
    lang: () => uiLang(),
    deviceClock: () => deviceClock.estimate(),
    staleData: () => (dataLoaded && data.refreshProblem ? { builtAt: catIndex().builtAt } : null),
    regions: schedRegions,
    nativeUpdate: () => (nativeUpdate && OTA ? storeUpdateLink(OTA.platform) : null),
    dismissNativeUpdate: () => {
      if (nativeUpdate) dismissNativeUpdate(nativeUpdate);
      nativeUpdate = null;
    },
    topPx: () => topBarPx() - 4,
    bottomPx: () => journeyBottomPx(),
    openSide: locId => {
      if (openFavorite(locId)) stopView.focusStopSide();
    },
    openRoute: (routeId, direction) => void routeScreen.open(routeId, direction, { source: 'map' }),
    unstar: locId => {
      homeStore.removeFavorite(locId);
      syncSaveButton();
      home.refresh();
    },
    onHeight: (h, p, settled) => homeChrome.height(h, p, settled),
    onActiveCard: (id, ms, px) => homeCtl.revealCard(id, ms, px),
    latestFix: () => {
      const f = userFix();
      return f ? { lat: f.lat, lon: f.lon, accuracy: f.accuracy } : null;
    },
    announce: text => announce(text),
    // The native map measures the page's touch areas: hold them over the sheet's path while it moves, as the stop sheet does.
    motion: (moving, maxPx) => (mapHost as { sheetMotion?: (moving: boolean, maxSheetPx?: number) => void }).sheetMotion?.(moving, maxPx),
    onMarks: marks => homeCtl.marks(marks),
  });
  /** The sheet's session on the free map: its visibility, the card in view and its lanes, a card's reveal, 最近 (features/home/controller). */
  const homeCtl = new HomeController({
    router,
    stopSession,
    home,
    sheetLeaving: () => sheetLeaving(),
    searching: () => !$('results').hidden || document.body.classList.contains('search-full'),
    stopSheetHidden: () => !!$('sheet').hidden,
    homeHeight: (h, p) => homeChrome.height(h, p),
    mapIntent,
    geo,
    cameraDirector,
    camera: () => mapHost.camera(),
    framing: () => mapHost.framing(), // the host's band: on gl, MapLibre's padding is zero until a camera command
    viewport: () => ({ w: innerWidth, h: innerHeight }),
    topBarPx: () => topBarPx(),
    journeyBottomPx: () => journeyBottomPx(),
    mapMode: () => mapMode,
    setMapMode: m => setMapMode(m),
    catIndex: () => catIndex(),
    placeAt: id => placeAt(id),
    recents,
  });
  /** The bottom chrome that rides on the sheet (features/home/chrome). */
  const homeChrome = new HomeChrome({
    sheetLeaving: () => sheetLeaving(),
    syncBrowserBackArmed: () => syncBrowserBackArmed(),
  });
  data.onRefreshProblem = () => home.paint(); // the stop data could not be updated, or now has been; the card in view stays
  // The worker died or left a call unanswered: replace it; the calls waiting on it fail now and their pollers retry on the new one.
  data.onWorkerLost = reason => void staticCatalog.restart(reason);

  let routePlacePrompt: string | null = null;
  let routePlacePromptTimer = 0;
  /** The route camera's state: frame flags, the arrival camera's refit, the fitted detent and the moveend guards (features/route/camera, step 2.5). */
  const routeCamera = new RouteCameraController({
    frame: () => route,
    mounted: () => router.mounted === 'route',
    epoch: () => router.epoch,
    riding: () => follow.riding,
    cardMotion: () => routeScreen.cardMotionEpoch !== null,
    inputActive: () => routeInputActive(),
    listBusy: () => routeArrivals.listBusy(),
    settling: () => ctl.isSettling(),
    hasIndex: () => !!catIndex(),
    detail: frame => buildRouteDetail(catIndex(), frame.routeId, uiLang()),
    drawable: () => mapHost.hasDrawableRoute(),
    detent: () => detentOf(ctl.p),
    arrivalPlan: (frame, detail, detent) => arrivalCameraPlan(frame, detail, detent),
    showArrivalFocus: (frame, detail, camera, detent) => showArrivalFocus(frame, detail, camera, detent),
    contextOccurrence: (frame, detail) => routeContextMatch(frame, detail, frame.direction).occurrence,
    routePlan: (detail, frame, context, detent, forceWhole, selected) =>
      routeCameraPlan(detail, frame.direction, context, detent, forceWhole, selected, frame.camera),
    focusVisible: (camera, detail, frame, context, detent) =>
      routeFocusVisibleFor(camera, routeFocusPointFor(detail, frame.direction, frame.selectedOccurrence, context), detent),
    setFocusVisible: visible => mapIntent.writeRoute({ focusVisible: visible }),
    viewport: detent => routeFitViewport(detent),
    band: detent => routeFocusBand(detent),
    viewportKey: () => routeViewportKey(),
    routeMap,
    replace: frame => router.replace(frame),
    patch: update => router.patch('route', update),
    install: result => installRouteSync(result),
    liveCamera: () => cameraSnapshot(mapHost.camera()),
    camera: cameraDirector,
    updateCaption: () => updateRouteCaption(ctl.p),
    updateRecenter: () => updateRouteRecenter(),
    partialText: () => partialFrameText(),
    announcement: () => $('a11ystatus').textContent,
    announce: text => setText($('a11ystatus'), text),
    lang: () => uiLang(),
    log: (event, data) => tlog(event, undefined, data),
    scheduler: liveScheduler,
    now: () => performance.now(),
  });
  /** The route sheet's stop list: scroll, reveal, restore and focus (features/route/list, step 2.5). */
  const routeList = new RouteListController({
    scope: () => $('route-sheet'),
    peek: () => $('sheet').classList.contains('is-peek'),
    epoch: () => router.epoch,
    mountedRoute: () => (router.mounted === 'route' && route ? route.routeId : null),
    navRoute: () => (router.nav.current.kind === 'route' ? router.nav.current.routeId : null),
    listScrolled: top => installRouteSync(routeSync(router.nav.current as RouteFrame, { kind: 'list-scroll', top })),
    noteProgrammaticScroll: () => routeArrivals.noteProgrammaticScroll(),
    settling: () => ctl.isSettling(),
    dragging: () => sheetInput.isDragging(),
    scheduler: liveScheduler,
  });
  /** The route screen: mount, entry, direction switch, refresh, exit and recenter (features/route/screen, step 2.5). */
  const routeScreen = new RouteScreenController({
    router,
    frame: () => route,
    ctl,
    adapter: mapHost,
    mapIntent,
    get fleet() {
      return fleet;
    },
    get sheetInput() {
      return sheetInput;
    },
    get searchCtl() {
      return searchCtl;
    },
    layoutModel,
    routeMap,
    routeCamera,
    routeList,
    routeArrivals,
    followSuspend: () => follow.suspended,
    setFollowSuspend: state => (follow.suspended = state),
    stopResult: () => stopSession.arrivals.result,
    selLoc: () => stopSession.selLoc,
    shownNextBusText: () => shownNextBusText,
    roadShapesPending: () => routeRoadShapesPending,
    riding: () => follow.riding,
    catIndex: () => catIndex(),
    catPlaces: () => catPlaces(),
    uiLang: () => uiLang(),
    tlog: (label, since, extra) => tlog(label, since, extra),
    toast: message => toast(message),
    announce,
    partialFrameText: () => partialFrameText(),
    announcePartialFrame,
    cameraSnapshot: camera => cameraSnapshot(camera as Camera),
    snapshotCamera,
    detentOf,
    routeInputActive,
    interruptRouteEase,
    camera: cameraDirector,
    clearRoutePlacePrompt,
    clearRouteMapChrome,
    flushPendingClose,
    clearNearby,
    clearStopLayers,
    paintYou: () => paintYou(),
    updateCompass,
    placeCompass,
    sheetHandleLabel: () => sheetHandleLabel(),
    applyRouteMapPadding,
    updateRouteRecenter: () => updateRouteRecenter(),
    updateNavControls,
    refreshRouteBusHighlight,
    repaintRouteArrivals,
    startBuses,
    applyPending: () => router.settle(), // a card motion ended or a route mounted: a waiting index may be adopted (step 4.4)
    endRide: restore => follow.end(restore),
    syncCurrentFrame,
    noteRecent: () => homeCtl.noteRecent(),
    primeRouteFeed,
    searchOverlayState: () => searchScreen.overlayState(),
    applyNavigationFrame,
    installRouteSync: result => installRouteSync(result),
    defaultDirection,
    routeContextOccurrence,
    routeContextMatch,
    routeCameraPlan,
    routeViewportKey,
    routeFitViewport,
    routeFocusBand,
    routeFocusPointFor,
    routeFocusVisibleFor,
    drawRoute,
    renderRouteSheet,
    renderMissingRouteSheet,
    syncSignalRoute,
    afterPaintAndIdle,
    nextFrame: () => nextFrame(),
  });
  /** The follow-a-bus view: the ride, the follow FAB's bus and a ride suspended by leaving its route (features/follow, step 2.4b). */
  const follow = new FollowController({
    router,
    rideChanged: () => {
      bikeCtl?.refocus();
      metroMap.sync();
    },
    frame: () => route,
    ctl,
    camera: cameraDirector,
    adapter: mapHost,
    rideCamera: mapHost,
    mapIntent,
    get fleet() {
      return fleet;
    },
    settings,
    routeMap,
    layoutModel,
    coarsePointer: COARSE_POINTER,
    get recenterMinMapPx() {
      return ROUTE_RECENTER_MIN_MAP_PX;
    },
    catIndex: () => catIndex(),
    uiLang: () => uiLang(),
    announce,
    currentNextBus,
    nextStopChanged: () => route && routeNextBusText(route) !== shownNextBusText && repaintRouteArrivals(),
    interruptRouteEase,
    updateRouteCaption,
    updateRouteRecenter: () => updateRouteRecenter(),
    cameraSnapshot,
    detentOf,
    progressOf,
    journeyBottomPx,
    routeSideSheetLeft,
    rideSearchActive: () => rideSearch.active(),
    closeRideSearch: back => rideSearch.close(back),
  });
  /** Search while riding: the full-screen panel over the ride (features/follow/search-panel, step 2.4b). */
  const rideSearch = new RideSearchPanel({
    riding: () => follow.riding,
    get qi() {
      return qi;
    },
    get res() {
      return res;
    },
    buses: () => mapHost.buses,
    get searchCtl() {
      return searchCtl;
    },
    fitResults: () => searchScreen.fitResults(),
    syncBrowserBackArmed: () => syncBrowserBackArmed(),
    announce,
    uiLang: () => uiLang(),
  });

  /** Only touch a live region when its text really changes, so 10-second rerenders do not repeat it. */
  function setText(el: HTMLElement, text: string) {
    if (el.textContent !== text) el.textContent = text;
  }
  function sheetHandleLabel(lang: Lang = uiLang()) {
    return router.mounted === 'route'
      ? tr(lang, '調整路線面板高度', 'Adjust route panel height')
      : tr(lang, '調整站牌面板高度', 'Adjust stop panel height');
  }
  /** One concise polite announcement for events the visual UI cannot otherwise convey (e.g. a focused row disappeared). */
  function announce(text: string) {
    setText($('a11ystatus'), text);
  }
  /** The best visible control to keep focus on when a dialog or the stop sheet closes. */
  function currentScreenFocus(): HTMLElement | null {
    return stopSession.place ? stopView.stopSheetFallback() : firstVisible($('menubtn'), $('locate'));
  }
  function restoreDialogFocus(opener: HTMLElement | null, key?: string) {
    if (focusControl(opener, false)) return;
    if (key) {
      if (stopSession.place && focusControl(byFocusKey($('card-content'), key), false)) return;
      if (stopSession.place && focusControl(byFocusKey($('tabs'), key), false)) return;
      if (!$('maphint').hidden && focusControl(byFocusKey($('maphint'), key), false)) return;
      if (aboutDialog.open && focusControl(byFocusKey($('aboutbody'), key), false)) return;
    }
    focusControl(currentScreenFocus(), false);
  }

  let toastTm = 0;
  function toast(msg: string, ms = 2500) {
    const t = $('toast');
    cancelLeave(t); // a new message replaces the one showing (or leaving) in place
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTm);
    toastTm = window.setTimeout(() => playLeave(t, () => (t.hidden = true)), ms);
  }

  // ---- language (issue #9): visible selector, saved choice, browser-language default. Switching rerenders
  // the current screen in place so the selected place, tab, query, route and polled results stay intact.
  function localizeStatic() {
    const l = uiLang();
    document.documentElement.lang = htmlLang(l);
    document.title = tr(l, '搭巴啦！', 'Dabala!');
    // The loading overlay is removed after boot; it may legitimately be gone when switching language later.
    const loadTitle = document.getElementById('loadtitle'),
      loadMsg = document.getElementById('loadmsg');
    if (loadTitle) loadTitle.textContent = tr(l, '搭巴啦！', 'Dabala!');
    if (loadMsg) loadMsg.textContent = tr(l, '載入地圖與站牌資料…', 'Loading map and stop data…');
    const q = $<HTMLInputElement>('q');
    q.placeholder = tr(l, '搜尋站牌、路線或地點', 'Search stops, routes or places');
    q.setAttribute('aria-label', q.placeholder);
    const rs = $('ride-search'),
      rsLabel = tr(l, '搜尋站牌或路線', 'Search stops or routes');
    rs.setAttribute('aria-label', rsLabel);
    rs.title = rsLabel;
    const cancel = $('ride-search-cancel');
    cancel.textContent = tr(l, '取消', 'Cancel');
    cancel.setAttribute('aria-label', tr(l, '取消搜尋，回到跟車', 'Cancel search and return to following'));
    for (const [id, zh, en] of [
      ['q-back', '離開搜尋', 'Leave search'],
      ['q-clear', '清除搜尋', 'Clear search'],
    ] as const) {
      const b = $(id);
      b.setAttribute('aria-label', tr(l, zh, en));
      b.title = tr(l, zh, en);
    }
    setMapMode(mapMode);
    const mb = $('menubtn');
    mb.querySelector('.sr-only')!.textContent = tr(l, '選單', 'Menu'); // text, not aria-label: Android's WebView drops this button's label
    mb.title = tr(l, '選單', 'Menu');
    $('menu').setAttribute('aria-label', tr(l, '選單', 'Menu'));
    // Every feedback entry is a plain text button (⋯ menu, end of the stop list); the route sheet renders its own.
    document.querySelectorAll<HTMLElement>('.report-entry:not([data-report-entry="route"])').forEach(button => {
      button.textContent = reportButtonLabel(l);
    });
    $('aboutbtn').textContent = tr(l, '關於', 'About');
    $('planbtn').textContent = $('q-plan').title = tr(l, '規劃路線', 'Plan a trip');
    setButtonName($('q-plan'), $('q-plan').title);
    planDoors?.paint();
    $('favbtn').textContent = tr(l, '已加星號的站牌', 'Starred stops');
    $('settingsbtn').textContent = tr(l, '設定', 'Settings');
    $('settingstitle').textContent = tr(l, '設定', 'Settings');
    for (const id of ['settingsclose', 'aboutclose', 'devclose']) $(id).setAttribute('aria-label', tr(l, '返回', 'Back'));
    $('set-general').textContent = tr(l, '一般', 'General');
    $('langlabel').textContent = tr(l, '語言', 'Language');
    $('keysidelabel').textContent = tr(l, '公車鍵盤數字位置', 'Bus keypad digits');
    $('keysidedesc').textContent = tr(
      l,
      '用公車鍵盤搜尋路線時，數字鍵在哪一邊。',
      'Which side the number keys are on when you search routes with the bus keypad.',
    );
    $('keysideleft').textContent = tr(l, '左', 'Left');
    $('keysideright').textContent = tr(l, '右', 'Right');
    $('ridetitle').textContent = tr(l, '跟車', 'Following a bus');
    $('devhead').textContent = tr(l, '開發者', 'Developer');
    $('devbtn').textContent = tr(l, '開發者選項', 'Developer options');
    $('devtitle').textContent = tr(l, '開發者選項', 'Developer options');
    settingsView.paintChoices();
    metroMap.paint();
    $('themestitle').textContent = tr(l, '地圖配色', 'Map colours');
    $('themesnote').textContent = tr(
      l,
      '地圖與站牌詳細畫面可以分別選擇配色。',
      'Choose colours for the map and for stop details separately.',
    );
    settingsView.paintThemePicker();
    $('labstitle').textContent = tr(l, '實驗功能', 'Experiments');
    $('labsnote').textContent = tr(
      l,
      '仍在試驗中的功能，可能不準確或較耗電。',
      'Features still being tried out. They may be inaccurate or use more battery.',
    );
    paintBusesBtn();
    if ($<HTMLDialogElement>('settings').open) paintPrivacy(!!reportSheet);
    $('home-tabbar').setAttribute('aria-label', tr(l, '附近、已加星號、最近', 'Nearby, starred, recent'));
    $('maphintclose').setAttribute('aria-label', tr(l, '關閉提示', 'Close hint'));
    $('maphint').setAttribute('aria-label', tr(l, '附近站牌提示', 'Nearby stops hint'));
    $('abouttitle').textContent = tr(l, '關於搭巴啦！', 'About Dabala!');
    $('results').setAttribute('aria-label', tr(l, '搜尋結果', 'Search results'));
    $('handle').setAttribute('aria-label', sheetHandleLabel(l));
    setButtonName($('stoprefresh'), tr(l, '重新整理到站時間', 'Refresh arrival times')); // the stop view adds the age on its next render
    $('stoprefresh').title = tr(l, '重新整理到站時間', 'Refresh arrival times');
    $('closeplace').setAttribute('aria-label', tr(l, '關閉站牌，回到地圖', 'Close stop and return to the map'));
    $('stopback').setAttribute('aria-label', tr(l, '返回上一個畫面', 'Back to the previous view'));
    $('abouttitle').textContent = tr(l, '關於搭巴啦！', 'About Dabala!');
    $('tabs').setAttribute('aria-label', tr(l, '選擇站位', 'Choose a boarding side'));
    $('results').setAttribute('aria-label', tr(l, '搜尋結果', 'Search results'));
    if (router.mounted === 'route') {
      updateRouteLabels();
      updateRouteCaption(ctl.p);
      updateRouteRecenter();
      updateRoutePlacePrompt();
    } else $('sheet').setAttribute('aria-label', tr(l, '站位到站資訊', 'Boarding side arrivals'));
    if ($('cards').classList.contains('is-peek'))
      $('cards').setAttribute('aria-label', tr(l, '左右捲動查看更多到站資訊', 'Swipe sideways for more arrival information'));
    syncSaveButton();
    updateNavControls();
    updateCompass();
    home.refresh();
  }
  /** Starts or stops the responsiveness watches to match analytics (set once the search box exists). */
  let syncResponsiveness = () => {};
  /** Get-off reminder field telemetry (measurement/reminder-telemetry), set with the journey runtime. */
  let reminderTelemetry: ReminderTelemetry | undefined;
  /** The sharing switch, the release or QA build's telemetry, native crash reporting and Settings → Privacy (app/telemetry-wiring). */
  const { telemetry, sharing, paintPrivacy, telemetryOffered } = wireTelemetry({
    query: Q,
    storage: homeStorage,
    privacyHost: $('settings-privacy'),
    ota: OTA,
    uiLang: () => uiLang(),
    refreshAbout: () => refreshAbout(),
    syncResponsiveness: () => {
      syncResponsiveness();
      reminderTelemetry?.resume(); // a ride end read before analytics started
    },
  });
  /** One `app_session` per foreground session (app/usage-wiring): every release-build event passes through it. */
  const usage =
    telemetry &&
    wireUsage({
      telemetry,
      screen: router.state,
      state: () => ({
        location: locateAvailability(),
        lang: uiLang() === 'en' ? 'en' : 'zh',
        lowPower: settings.get().lowPowerRide,
        favorites: homeStore.favorites().length,
        clock: deviceClock.estimate(),
      }),
    });
  const refreshAbout = () => {
    settingsView.refreshAbout();
    if ($<HTMLDialogElement>('settings').open) paintPrivacy(!!reportSheet);
  };
  function setLanguage(next: Lang) {
    if (!isLang(next)) return;
    language.set(next); // a no-op when it is already the language
  }
  // What a language change re-renders, in this order. The map-side sections wait until the route entry is ready (the map and the
  // stop data are up); before that the chrome, the report sheet, the reminder and a loading route sheet still follow.
  language.subscribe(lang => writeLang(homeStorage, lang));
  language.subscribe(() => localizeStatic());
  language.subscribe(() => reportSheet?.localize());
  language.subscribe(() => plan?.screen.relabel()); // also the pill of a trip that runs behind another screen
  language.subscribe(() => rideReminder?.refreshLanguage());
  language.subscribe(() => {
    if (dataLoaded) prewarmSearch(500); // the keypad's catalog is in the UI language
  });
  language.subscribe(() => {
    if (routeScreen.pendingEntry) routeScreen.renderLoading();
  });
  language.subscribe(lang => {
    if (!routeScreen.entryReady) return;
    mapIntent.writeBase({ lang });
    mapHost.buses?.refreshLabels();
    paintBusesBtn();
    syncSaveButton();
    if (stopSession.place) {
      $('pname').textContent = nameFor(lang, stopSession.place.name, stopSession.place.nameEn);
      stopView.renderTabs();
      stopView.renderCards();
      mapIntent.writeStop({
        sides: { locations: stopSession.place.locations, selectedId: stopSession.selLoc, labels: stopView.locLabels() },
      });
    }
    if (route) {
      const detail = buildRouteDetail(catIndex(), route.routeId, lang);
      if (detail) {
        renderRouteSheet(route, detail, true);
        drawRoute(detail, route.direction);
      }
    }
    nearby.relocalize();
    if (aboutDialog.open) void refreshAbout();
    if (!$('results').hidden) searchCtl.show();
    keypad.refresh();
  });
  const toggleLanguage = () => setLanguage(uiLang() === 'en' ? 'zh-Hant' : 'en');
  /**
   * The place a map tap names. The iOS map draws stops from the catalog built into the app (renderer contract §17), whose place ids can
   * differ from the live data's when a place's sides changed since: the tapped side then finds its place by location id.
   */
  const tappedPlace = (placeId: string, locationId?: string | null): Place | undefined =>
    placeOf(placeId) ?? (locationId ? placeAt(locationId) : undefined);
  /** The catalog in use changed (its first load, or an adopted refresh): drop what was built from the old one and give the map its places. */
  function catalogChanged() {
    si.drop(); // it holds the index it was built from: rebuild on the next search rather than keep a stale copy alive
    rkFor = null;
    // Favourites saved under a New Taipei side that this index folds into the Taipei side of the same kerb follow it.
    const ix = catIndex();
    if (ix) homeStore.followAliases(ix.locationAliases, id => Object.hasOwn(ix.locations, id), ix.sources);
    tlog('  setIndex: places', undefined, { places: catPlaces().length });
    // The map's places with the new index's weights, in the same task: the only catalog writer, so no index change goes without one.
    const tMap = nowMs();
    // Each catalog's own weight (`CatalogState.weightOf`, over its index): the map keeps a list it was given with the same weight function.
    const c = catalog.get();
    mapIntent.writeBase({ places: c ? { list: c.mapPlaces, weight: c.weightOf } : { list: NO_PLACES, weight: () => 0 } });
    tlog('  setIndex: map places', tMap);
  }

  // ---- favourites: any number of saved boarding sides (the ☆ in the stop sheet); the zero-state sheet shows them (its carousel and 收藏 tab).
  function syncSaveButton() {
    const b = $<HTMLButtonElement>('savestop');
    const isFav = !!(stopSession.place && stopSession.selLoc && homeStore.isFavorite(stopSession.selLoc));
    b.querySelector('.star')!.textContent = isFav ? '★' : '☆';
    b.setAttribute('aria-pressed', String(isFav));
    const label = isFav ? tr(uiLang(), '移除星號', 'Remove star') : tr(uiLang(), '加星號', 'Star');
    b.title = label;
    setButtonName(b, label); // text, not aria-label: Android's WebView drops a pressed toggle's label (#449)
  }
  /** The stop sheet is leaving for the free map: the zero-state sheet has come back under it and owns the bottom chrome. */
  const sheetLeaving = () => router.closing && !stopSession.place;
  /** stopScreen.closePlace() finishes after its settle animation; any other navigation inside that window finishes it first so it cannot flip the screen afterwards. */
  function flushPendingClose() {
    router.flushClose();
  }
  function saveCurrent() {
    if (!stopSession.selLoc) return;
    const on = homeStore.toggleFavorite(stopSession.selLoc); // toggles one favourite; other saved stops are never touched
    toast(on ? tr(uiLang(), '已加星號', 'Starred') : tr(uiLang(), '已移除星號', 'Star removed'));
    syncSaveButton();
    home.refresh();
  }
  /** Open a saved boarding side. Returns false (with a toast) when the current data no longer has it; the saved id is kept, a later index refresh may bring it back. */
  function openFavorite(locId: string): boolean {
    flushPendingClose();
    const p = placeAt(locId);
    if (!p) {
      toast(tr(uiLang(), '目前資料中找不到這個站位', 'This stop is not in the current data'));
      return false;
    }
    clearNearby();
    clearRoute();
    $<HTMLInputElement>('q').blur();
    searchScreen.closeSearchForAction(); // the shared "leave Search entirely" path: kills a pending debounce and drops the stale query
    // The saved side already on screen keeps its arrivals: no reload, no poller restart; just bring the
    // sheet back and re-aim. A route over the same stop is not "already on screen": the row must switch.
    if (router.mounted === 'stop' && homeAlreadyOpen(stopSession.place?.id ?? null, stopSession.selLoc, locId, p.id)) {
      paintYou();
      if (ctl.hasPlace && ctl.p > 0.02) ctl.settle(0);
      retarget();
      return true;
    }
    const l = catIndex().locations[locId];
    if (l && !onMapScreen(l.lon, l.lat)) jumpToStop([l.lon, l.lat]);
    stopScreen.selectPlace(p.id, locId);
    return true;
  }
  /** Put a stop opened off screen on the map at once, top-down (core/scene's `openStopMapCamera`), before its sheet comes up. */
  function jumpToStop(at: [number, number]) {
    void cameraDirector.request({
      source: 'selection',
      owns: EVERY_AXIS,
      target: openStopMapCamera(snapshotCamera(), at, false),
      animation: 'instant',
    });
  }
  /** When location watching started; without a fix after this long, or once ◎ gave up, the sheet says location is off, not locating. */
  let locationStartedAt = 0;
  const HOME_LOCATING_MS = 20_000;
  /** ◎'s one-shot: the shared fix when it is fresh (≤15 s, fine: ≤100 m); else the next one from the watch (or a one-shot that may
   *  prompt), or after 12 s the best fix of the last 2 minutes. */
  const LOCATE_NOW = {
    accuracy: 'fine',
    maxAgeMs: 15_000,
    intervalMs: 0,
    runs: 'foreground',
    timeoutMs: 12_000,
    fallbackMaxAgeMs: 120_000,
    prompt: true,
  } as const;
  function homeLocationState(): HomeLocation {
    if (!locationSupported() || PERF_SCENARIO) return 'unsupported';
    if (userFix()) return locationService.state.get().fix!.approximate ? 'approximate' : 'ok';
    if (locationService.state.get().problem === 'denied' || nearby.lastFailure === 'denied') return 'denied';
    if (nearby.pending || (!nearby.lastFailure && Date.now() - locationStartedAt < HOME_LOCATING_MS)) return 'locating';
    return 'off';
  }
  /** What ◎ shows: off when permission is denied, or launch settled without a watch or a fix (not allowed yet, so a tap asks).
   *  A fix on its way (the watch, or ◎'s own request) is not off. */
  function locateAvailability(): LocateAvailability {
    if (!locationSupported()) return 'unsupported';
    const st = locationService.state.get();
    if (st.problem !== 'denied' && nearby.isOff(userFix()?.at)) return 'off'; // an older fix is not you now; a refusal since then wins
    // Granted or watching wins over an old ◎ refusal: back from Settings with location allowed, the first fix may still be on its way.
    if (userFix() || nearby.pending || st.watching || st.permission === 'granted') return 'ok';
    if (st.problem === 'denied' || nearby.lastFailure === 'denied') return 'denied';
    return locationSettled ? 'off' : 'ok';
  }
  /** The sheet's location state and ◎'s look follow every location change together. */
  const syncHomeLocation = () => {
    home.setLocation(homeLocationState(), locateAvailability());
    setMapMode(mapMode);
  };

  // ---- map-first nearby: the map is the nearby surface. ◎ ranks stops locally, frames the nearest ones and shows
  // one hint card; there is no modal and no list. The coarse origin never leaves this variable.
  /** Forget the nearby search (its origin, the hint, a ◎ request in flight). */
  function clearNearby() {
    nearby.clear();
  }
  /** ◎ on the free map, or the hint's retry: a fix, then the nearby stops (on a route, only the map moves to you). */
  function locateNearby() {
    nearby.locate();
  }
  /** Route mode: ◎ moved the map to where you are and stays in the route. Like a pan, it hands the camera to you, so the recenter
   *  button brings the route back. Nearby stops are the free map's job: this does not search or close anything. */
  function locatedInRoute(fix: DeviceFix) {
    if (!route || router.mounted !== 'route' || !isValidCoordinate(fix.lat, fix.lon)) return;
    cameraDirector.stop('gesture');
    interruptRouteEase();
    routeCamera.endArrival('locate');
    const live = snapshotCamera();
    const zoom = fix.approximate ? areaZoom(fix.accuracyM) : Math.max(live.zoom, ROUTE_LOCATE_ZOOM);
    const target: CameraSnapshot = { ...live, center: [fix.lon, fix.lat], zoom };
    installRouteSync(routeSync(route, { kind: 'map-move', camera: target, cameraMoving: false }), 'locate');
    routeCamera.setPartial(false);
    updateRouteRecenter();
    paintYou();
    void cameraDirector.request(sceneFit('recenter', target, routeMap.ROUTE_FIT_DURATION_MS));
    announce(tr(uiLang(), '地圖已移到你的位置', 'Map moved to your location'));
  }
  const ROUTE_LOCATE_ZOOM = 15;
  /** Open the boarding side nearest the user at this place (the tabs still offer the other sides). */
  /** Which side to open for a tap on a place label: ranked by distance from you, with a penalty for sides whose buses head toward you. Undefined without a usable location. */
  function bestSideForUser(p: Place): string | undefined {
    const f = userFix();
    const origin = userFixUsable(f, Date.now()) ? f : nearby.origin;
    return rankLocsFor(p, origin)[0];
  }
  $('maphintclose').addEventListener('click', () => nearby.closeHint());
  $('maphintaction').addEventListener('click', () => {
    const a = $('maphintaction').dataset.action;
    if (a === 'locate') locateNearby();
    else if (a === 'settings') openLocationSettings(nearby.lastFailure === 'off');
    else if (a === 'search') {
      nearby.showHint(null);
      $<HTMLInputElement>('q').focus();
    }
  });

  // ---- boot
  async function boot() {
    enablePerf(perfRequested());
    startStallWatch();
    startSlowCallbackWatch();
    const initialHash = location.hash;
    // Route links use a namespaced route ID and can optionally specify the direction. A malformed link is no link (core/deeplink.ts).
    const link = parseDeepLink(initialHash),
      routeLink = link?.kind === 'route' ? link : null,
      stopLink = link?.kind === 'stop' ? link : null;
    if (routeLink) routeScreen.open(routeLink.routeId, routeLink.direction);
    // `?fixture` only where the build carries the fixture data (`__FIXTURES__`): a store, OTA or web build ignores it.
    const fixtureParam = __FIXTURES__ ? Q.get('fixture') : null;
    const fixture = fixtureParam !== null || !!PERF_SCENARIO || NATIVE_E2E,
      tBoot = nowMs();
    tlog('boot start', undefined, { navMs: Math.round(performance.now()) });
    console.info('[tpbus] boot: initializing data worker and map');
    // The base map (style, worker, tiles, shaders) needs no transit data: start it now, alongside the data worker. Its stop layer takes
    // the places when they arrive (setPlaces is safe before or after the layer exists).
    // Open where you last left the map, not the whole city: its tiles are usually still cached, and you are usually still near it.
    const savedView = fixture ? null : readSavedView(homeStorage?.getItem(VIEW_KEY) ?? null, Date.now());
    const startCamera = fixture ? FIXTURE_VIEW : (savedView?.camera ?? TAIPEI_VIEW);
    if (savedView) launch.startFrom({ lat: startCamera.center[1], lon: startCamera.center[0] });
    metroMap.provideNative();
    const tMap = nowMs(),
      mapReady = mapHost.init('map', [], startCamera);
    mapReady.catch(() => {}); // awaited below; this only keeps an early failure from being reported as unhandled meanwhile
    dataChoice = fixtureParam === 'long' ? 'long' : fixture;
    const dataInit = data.init(dataChoice).then(onOwnTask('worker_reply')); // building and drawing it is a task apart from reading it
    dataInit.catch(() => {}); // awaited below, after the map is on screen
    // The stops as last loaded, kept small on this thread: the map draws them before the full stop data arrives from the worker.
    // Not under ?replay or ?record either: their index is not the device's, and neither reads or writes the device's copy.
    const quick = fixture || devData ? Promise.resolve(null) : loadQuickStops();
    if (!(await mapReady)) return; // the native map failed and the page is reloading with the fallback map
    usage?.launched(performance.now());
    if (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') viewHook = installViewHook(mapHost);
    mapIntent.writeBase({ lang: uiLang() });
    tlog('map init', tMap);
    // Keeps that copy current: written a few seconds after new stop data, or at once if the app is hidden or closed first.
    const quickKeeper = fixture || devData ? null : new QuickStopsKeeper();
    const keepQuick = () => {
      const c = catalog.get();
      if (c) quickKeeper?.offer(c.mapPlaces, c.weightOf);
    };
    if (quickKeeper) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void quickKeeper.flush();
      });
      addEventListener('pagehide', () => void quickKeeper.flush());
    }
    void quick.then(q => {
      quickKeeper?.found(q?.sig ?? null);
      if (!q || dataLoaded) return;
      mapIntent.writeBase({ places: { list: q.places, weight: p => q.weight.get(p.id) ?? 0 } });
      tlog('stops drawn from the quick copy', tBoot, { places: q.places.length });
    });
    ensureMapCard();
    bikeMove(mapHost.camera());
    mapEvents.freeMove.on(bikeMove);
    mapEvents.stopMove.on(bikeMove);
    mapEvents.routeGestureMove.on(bikeMove);
    mapEvents.bikeTap.on(id => {
      usage?.use('bikes');
      mapCard?.close(); // the label replaces any open card
      bikes(b => b.tap(id));
    });
    // A tap on bare map first drops the bike label (and does nothing else, as when it closes a card); any other tap on the map drops it too.
    mapEvents.emptyTap.on(() => bikeCtl?.clear() ?? false);
    const dropBikeLabel = () => void bikeCtl?.clear();
    mapEvents.placeTap.on(dropBikeLabel);
    mapEvents.routeStopTap.on(dropBikeLabel);
    mapEvents.locationTap.on(dropBikeLabel);
    language.subscribe(() => bikeCtl?.relabel());
    router.state.subscribe(() => bikeCtl?.refocus());
    void afterPaintAndIdle().then(metroMap.mapUp); // MRT layer: again as the screen, ride, language or switch change
    router.state.subscribe(metroMap.sync);
    language.subscribe(metroMap.sync);
    console.info('[tpbus] boot: map loaded');
    // A finger's tap on a stop waits out a possible double tap before it opens. Start the stop's arrivals download now, so the cards
    // fill as the sheet comes up. A double tap leaves it unused: the download expires from the ETA gate's short reuse window.
    mapEvents.placeWarm.on((id, lid) => {
      const p = tappedPlace(id, lid);
      if (p && router.mounted !== 'route' && stopSession.place?.id !== p.id) arrivalsService.prefetch(p.locations.map(l => l.id));
    });
    mapEvents.placeTap.on((tappedId, lid) => {
      if (afterData(() => mapEvents.placeTap.emit(tappedId, lid))) return; // a dot drawn from the quick copy: open it once the stop data is in
      const p = tappedPlace(tappedId, lid);
      if (!p) return;
      const id = p.id;
      if (router.mounted === 'route' && route) {
        // A map tap in route mode is a map↔sheet interaction — select the tapped place's next
        // occurrence after the context stop, or let the sync layer place-prompt it.
        const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
        if (!detail) return;
        const stops = detail.directions[route.direction].stops;
        const context = routeContextOccurrence(route, detail, route.direction);
        const stop = occurrenceAfterContext(
          stops.filter(s => s.locationId && placeAt(s.locationId)?.id === id),
          context,
        );
        if (stop) selectRouteMarker(stop.occurrence, stop.locationId ?? undefined);
        else {
          const result = routeSync(route, { kind: 'place', placeId: id });
          if (result.placePrompt !== undefined) showRoutePlacePrompt(result.placePrompt);
        }
        return;
      }
      // a dot opens its own boarding side; a label opens the best side for where you are
      const side = lid ?? bestSideForUser(p);
      if (stopSession.place?.id === id && ctl.p > 0.02) {
        if (side && side !== stopSession.selLoc) stopScreen.selectPlace(id, side);
        ctl.settle(0);
        return;
      } // the open place's own label or dot: bring its sheet back up from the peek
      stopScreen.selectPlace(id, side);
    });
    mapEvents.routeStopTap.on(selectRouteMarker);
    mapEvents.routeLoopStopTap.on((direction, occurrence) => routeScreen.switchDirection(direction, occurrence));
    // A stray tap keeps the selected stop, with its next bus and approach path: it only puts the "not on this route" prompt away.
    mapEvents.emptyMapTap.on(() => {
      if (router.mounted === 'route') clearRoutePlacePrompt();
    });
    mapEvents.routeContact.on(() => {
      interruptRouteEase();
      sheetInput.yieldToMap();
      routeList.stopMarkerScroll();
    });
    mapEvents.routeRelease.on(() => {
      ctl.schedule();
      follow.gestureEnd();
    });
    const rememberFreeCamera = (c: Camera) => {
      try {
        homeStorage?.setItem(VIEW_KEY, JSON.stringify({ camera: c, at: Date.now() }));
      } catch {
        /* the next launch opens on the city */
      }
      if (router.nav.current.kind === 'map' || router.nav.current.kind === 'search')
        router.update(f => (f.kind === 'map' || f.kind === 'search' ? { ...f, camera: cameraSnapshot(c) } : f));
    };
    /** The app's own last free-map move, remembered once the map has rested this long (ms) after it. */
    const APP_MOVE_REST_MS = 1000;
    let appMoveRest: ReturnType<typeof setTimeout> | undefined;
    const handleRouteMove = (c: Camera, userInitiated: boolean) => {
      if (router.nav.current.kind !== 'route') return;
      if (follow.riding) {
        // The ride's own camera never reaches here (it is applied as a scene frame). A gesture is judged when it ends (follow.gestureEnd)
        // and must not write the pitched camera into the route frame, which keeps its top-down camera for when the ride ends.
        follow.noteMove(userInitiated);
        return;
      }
      const current = cameraSnapshot(c);
      if (!userInitiated) {
        if (routeScreen.cardMotionEpoch !== null) return;
        // Only native movement can take ownership. A late Stop frame must also be corrected
        // on the live map, including when it arrives after the route ease has finished.
        const matchesStop = routeCamera.staleStopCamera(current);
        if (!ctl.isCameraMoving() && (matchesStop || Math.abs(current.pitch - router.nav.current.camera.pitch) > 0.25)) {
          reassertRouteCameraAfterStaleStop();
        }
        return;
      }
      ctl.stop = current;
      ctl.free = current;
      const wasAuto = router.nav.current.follow === 'auto';
      installRouteSync(
        routeSync(router.nav.current, { kind: 'map-move', camera: current, cameraMoving: ctl.isCameraMoving() }),
        'manual pan or zoom',
      );
      if (wasAuto) {
        routeCamera.setPartial(false);
        updateRouteRecenter();
      }
    };
    mapEvents.routeGestureMove.on(c => {
      if (router.mounted === 'route') handleRouteMove(c, true);
    });
    mapEvents.stopMove.on((c, userInitiated = false) => {
      if (router.mounted === 'route') {
        handleRouteMove(c, userInitiated);
        if (userInitiated) ctl.schedule();
        follow.gestureEnd();
        return;
      }
      // After Close the mapHost can still report stop-stylized movement until the map repaints.
      if (!ctl.hasPlace) {
        rememberFreeCamera(c);
        return;
      }
      if (ctl.p < 0.02) {
        ctl.stop = c;
      }
    });
    mapEvents.freeMove.on((c, userInitiated = false) => {
      // The app's own move on the bare map (◎, a compass turn, the launch's centring) is remembered as the next launch's view, as a
      // gesture is. With a stop, a route or a ride open, the camera is theirs (a fit, a follow step), not the free map's.
      // Once the map has rested a moment: the 3D view's compass turns end an ease many times a second, and each is not worth a write.
      clearTimeout(appMoveRest);
      if (!userInitiated) {
        if (router.mounted === 'route' || ctl.hasPlace || follow.riding) return;
        appMoveRest = setTimeout(() => {
          if (router.mounted !== 'route' && !ctl.hasPlace && !follow.riding) rememberFreeCamera(c);
        }, APP_MOVE_REST_MS);
        return;
      }
      if (router.mounted === 'route') {
        handleRouteMove(c, userInitiated);
        if (userInitiated) ctl.schedule();
        follow.gestureEnd();
        return;
      }
      if (ctl.hasPlace) ctl.free = c;
      rememberFreeCamera(c);
    });
    mapEvents.routeOverlayChange.on(() => {
      if (router.mounted !== 'route') return;
      if (!mapHost.hasDrawableRoute()) {
        routeCamera.clearFlags();
        updateRouteRecenter();
      }
      updateRouteCaption(ctl.p);
    });
    mapIntent.writeViewport({ topPadding: topBarPx() });
    layout();
    const tIdle = nowMs();
    // The base source gets a short grace before reveal. The stop data loads in parallel.
    await mapHost.whenBaseShown();
    tlog('map shown', tIdle);
    if (perfOn()) void mapHost.whenIdle(10_000).then(() => tlog('map idle (diagnostic)', tIdle));
    router.reset({ kind: 'map', camera: snapshotCamera() }); // the root map frame's camera is the live map, not the boot placeholder
    let revealed = false;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      const splash = $('loading');
      splash.style.opacity = '0';
      const splashGone = new Promise<void>(resolve =>
        setTimeout(() => {
          splash.remove();
          resolve();
        }, 350),
      );
      glBackend?.showLaunchGrid(splashGone); // gl: the grid while the first view's base tiles load (the iOS renderer draws its own)
      tlog('boot: loading overlay removed (interactive)', tBoot);
    };
    // The map is usable before the stop data arrives: stops appear when it does, and whatever needs them waits for it (afterData).
    // A link opens a stop or a route, which needs that data, so it keeps the splash until then.
    if (!routeLink && !stopLink) reveal();
    // Lights and live buses start after the first visible frame: their layers' first draw (and feeds) stay off the launch path.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        syncSignals(settings.get().showBuses);
        mapHost.buses?.setSolid(settings.get().showBuses && settings.get().bus3d);
        if (ALL_BUSES && settings.get().showBuses) startBuses(stopSession.place);
      }),
    );
    homeCtl.syncHome(); // the zero-state sheet shows at once, and fills in when the stop data arrives
    if (!PERF_SCENARIO) startLocation(); // a fix can centre the map now and rank the zero-state sheet
    // No cache, no readable seed and no network: say so with a retry instead of an empty map. Resolves once an attempt loads.
    // The catalog is built when the first attempt has loaded (staticCatalog: loading → ready, or failed until a retry loads).
    await loadWithRetry(staticCatalog.load(dataInit), {
      host: document.body,
      lang: () => uiLang(),
      retry: () => staticCatalog.retry(),
      onError: e => (console.error(`[tpbus] boot: stop data failed to load: ${String(e)}`), failed('data', 'stops')(e)),
    });
    const source = staticCatalog.state.get().source;
    tlog('boot: data.init returned', tBoot, { source });
    const tSet = nowMs(); // the catalog's own build is timed by its `build` (the "  setIndex: …" lines)
    catalogChanged();
    tlog('setIndex', tSet);
    // Only now has this bundle shown it works: the map is up and the stop data loaded, parsed and reached the map. Confirming at map load
    // would keep an OTA bundle whose data path is broken, since the updater only reverts an unconfirmed one.
    // Everything up to here is local (bundled seed or the cache, and a 300 ms cap on waiting for tiles), well inside the 30 s it allows.
    // A newer version this binary cannot run: said in the home sheet from the last check, and again when this one answers.
    // Each note read queues after the one before, so waiting on the last one waits on every paint.
    let noteShown: Promise<void> = Promise.resolve();
    const showNativeUpdate = () => {
      noteShown = noteShown
        .then(() => nativeVersion(OTA?.updater))
        .then(nv => {
          const next = nativeUpdateToShow(nv);
          if (next?.minNative === nativeUpdate?.minNative) return; // what the note says is unchanged
          nativeUpdate = next;
          home.paint(); // the card in view stays
        })
        .catch(e => console.warn('[tpbus] ota: update note', e));
    };
    showNativeUpdate();
    // Done (for the diagnostics surface) once the check has answered and the note it leaves has been painted; never where none runs.
    void otaAppReady(__APP_VERSION__, OTA, showNativeUpdate)
      .then(() => noteShown)
      .then(() => (otaChecked = OTA !== null));
    {
      // a #/stop link opens first: start its ETA download now, in parallel with the map init
      const target = stopLink && placeOf(stopLink.placeId);
      if (target && !fixture) arrivalsService.prefetch(target.locations.map(l => l.id));
    }
    console.info(`[tpbus] boot: data ready from ${source}, ${catPlaces().length} places`);
    const applyCatalog = () => {
      const ta = nowMs();
      catalogChanged(); // writes the map's places too
      queueMicrotask(() => tlog('main: applyIndex (setIndex+places)', ta));
      keepQuick(); // the next launch draws the refreshed stops
      const trr = nowMs();
      routeScreen.refresh();
      tlog('  applyIndex: refreshOpenRoute', trr);
      startBuses(stopSession.place);
      home.refresh();
      // with buses off, startBuses never reaches ensurePredictor: hand the predictor the new index now so it stops pinning the old one
      fleet.syncIndex();
      schedRegions.catalogChanged(); // a restarted worker lost its regions: ask again
      prewarmSearch(500);
    };
    // A refreshed index waits until the router is idle: ids and places must not change under the sheet (src/app/catalog-adoption.ts).
    router.setBusy(() => !!stopSession.place || routeScreen.cardMotionEpoch !== null);
    staticCatalog.latest.subscribe(s => {
      if (s)
        tlog('main: refreshed index received', undefined, {
          source: (s.index.sources ?? ['tpe']).join(','),
          placeOpen: !!stopSession.place,
        });
    });
    installCatalogAdoption({
      catalog: staticCatalog,
      router,
      applied: () => (applyCatalog(), void ($('results').hidden || searchCtl.show())),
      openStop: () => (router.closing || routeScreen.cardMotionEpoch !== null ? null : (stopSession.place?.id ?? null)),
      held: ({ index: i }) => void liveBuses.adoptHeldRouteMap(i, catalog.get() ?? null, stopSession.place),
    });
    dataLoaded = true;
    resolveDataReady();
    syncJourneyFeed(); // a ride set before the data loaded polls its city now, not at the next location fix (also with live buses off)
    keypad.refresh(); // the keypad can come up from now on
    home.refresh();
    if (ALL_BUSES && settings.get().showBuses) startBuses(stopSession.place);
    if (PERF_SCENARIO)
      void startPerfScenarios({
        mapHost,
        gl: glBackend,
        mapKind,
        home: FIXTURE_VIEW,
        index: () => catIndex(),
        places: () => catPlaces(),
        fleet: () => perfFleetFor!(catIndex()).lines,
        follow,
        routeMounted: () => router.mounted === 'route',
        nextBus: () => route && currentNextBus(route),
        selectPlace: id => stopScreen.selectPlace(id),
        openRoute: (id, dir, loc) => void routeScreen.open(id, dir, { contextLocationId: loc }),
        closeToMap: closeEverythingToMap,
        scenario: PERF_SCENARIO,
      });
    routeScreen.entryReady = true;
    prewarmSearch(1500);
    reveal();
    // The scheduled regions: those serving the favourites and the map's view now (not awaited), and a deep link's, which the link waits
    // for (bounded) before it is resolved: an id of a region not loaded yet would otherwise open the plain map.
    if (mapHost.mapReady()) schedRegions.viewChanged(mapHost.visibleBounds(), mapHost.liveCamera().zoom, mapHost.liveCamera().center);
    else void schedRegions.refresh();
    if (!fixture) {
      const linkId =
        routeLink && !catIndex().routes[routeLink.routeId]
          ? routeLink.routeId
          : stopLink && !placeOf(stopLink.placeId)
            ? stopLink.placeId
            : null;
      if (linkId && isScheduledId(linkId.replace(/^place:/, ''))) await schedRegions.ensureForLink([linkId]);
    }
    const pending = routeScreen.pendingEntry;
    routeScreen.dismissLoading();
    if (pending && routeScreen.open(pending.routeId, pending.requested, pending.entry)) launch.stop();
    // Launch: a #/stop link wins (a saved side of that place opens its saved side). Otherwise the view you left shows until a location fix
    // arrives, and then the map centres on you with the zero-state sheet ranked from there. No fix (denied/unavailable): the map stays.
    if (stopLink && !!placeOf(stopLink.placeId)) {
      launch.stop();
      const fav = homeStore.favorites().find(id => placeAt(id)?.id === stopLink.placeId);
      stopScreen.selectPlace(stopLink.placeId, fav);
    }
    // A notification tap that arrived while loading wins: the rider asked for their ride.
    const journey = pendingJourneyOpen;
    pendingJourneyOpen = null;
    if (journey) {
      openJourneyRoute(journey.routeId, journey.direction, journey.occurrence);
    }
    keepQuick(); // the next launch draws these stops from the small copy, unless it already holds them
    console.info('[tpbus] static index from', source, catIndex().stats);
  }
  function layout() {
    layoutModel.measure(); // the safe top, and the bar's travel cached for the per-frame slide (no layout reads while the sheet animates)
    // A focused search input suppresses incidental keyboard resize for map/stop, but route side-sheet
    // geometry and camera still have to follow a real rotation/resize.
    if (document.activeElement === $('q') && router.mounted !== 'route') return;
    // The route and the planner (plan, place search, trip) keep the route geometry; every other screen the stop sheet's.
    layoutModel.configureSheet(resizeSheetKind(router.mounted));
    if (mapHost.mapReady() && router.mounted !== 'route') mapIntent.writeViewport({ topPadding: layoutModel.topBarPx() }); // the stop's top
    applyRouteMapPadding();
    follow.layoutChanged();
    ctl.schedule();
    if (router.mounted === 'stop' && stopSession.place && catIndex()) {
      stopView.renderCards(true, true); // the card area changed size: its layout is chosen again
      paintYou();
      updateCompass();
      void cameraDirector.request(sceneAnchor('layout', stopTarget(stopSession.place, stopSession.selLoc), 200));
    } else if (router.mounted === 'route' && router.nav.current.kind === 'route') {
      // A resize/orientation is not a user map gesture: keep auto-follow through our own camera move.
      routeCamera.layout();
      updateRouteRecenter();
    }
    home.layout();
    placeCompass();
  }
  addEventListener('resize', layout, true);
  addEventListener('orientationchange', layout, true);

  /**
   * The cities' service notices (app/service-alerts, its own chunk): loaded with the first stop or route sheet, which then asks for the
   * feeds; fetched again when 15 minutes old. Off for `?fixture`, `?replay=` and the native regression build, which ask no live host
   * for them (their recordings have no alert feed).
   */
  let alertScreens: AlertScreens | null = null,
    alertScreensLoading = false;
  const alertsOn = !(FIXTURE_OFFLINE || devData || NATIVE_E2E);
  const mountFares = routeFares(catIndex, uiLang, FIXTURE_OFFLINE ? FIXTURE_FEEDS : alertsOn ? undefined : null);
  const mountTimetable = routeTimetable(catIndex, uiLang, FIXTURE_OFFLINE ? FIXTURE_FEEDS : alertsOn ? undefined : null);
  function wantAlerts(): AlertScreens | null {
    if (alertScreens) alertScreens.want();
    else if (alertsOn && !alertScreensLoading) {
      alertScreensLoading = true;
      import('./service-alerts').then(
        m => {
          alertScreens = m.createAlertScreens({
            onChange: () => {
              if (router.mounted === 'stop' && stopSession.place) stopView.renderCards();
              // Through the arrivals' repaint, so it waits for a scroll or drag to end and skips the open-card motion.
              if (router.mounted === 'route' && route) routeArrivals.repaint();
            },
            clock: liveClock,
            log: { mark: nowMs, line: (label, since, extra) => tlog(label, since, extra) },
          });
          alertScreens.want();
        },
        (e: unknown) => {
          alertScreensLoading = false; // a failed chunk load (offline) is asked again by the next sheet
          tlog('alerts chunk failed', undefined, { error: String(e) });
        },
      );
    }
    return alertScreens;
  }
  const NO_ALERTS = { html: '', visits: new Set<string>(), stops: new Set<string>() };
  // ---- stop view: features/stop (step 6.1). The session is `stopSession`; the sheet's DOM is the view; the destination, opening, side,
  // ↻ and close are the screen. The camera framing, the live buses, the bus hold and navigation stay here and reach them through Deps.
  /** The stop sheet's DOM: tabs, cards, peek hint, the open's slide, and Back's pending focus and scroll (features/stop/view). */
  const stopView = new StopSheetView({
    stopSession,
    router,
    ctl,
    layoutModel,
    catIndex: () => catIndex(),
    uiLang: () => uiLang(),
    observeSourceClock: (sourceUpdatedAt, now) => mapHost.signals?.observeSourceClock(sourceUpdatedAt, now),
    deviceClock: () => deviceClock.estimate(),
    busNearStop: a => fleet.busNearStop(a),
    serviceAlertsAt: (locationId, now) => wantAlerts()?.atStop(catIndex(), locationId, now, uiLang()) ?? NO_ALERTS,
    paintCardRouteLoading: () => paintCardRouteLoading(),
    setText: (el, text) => setText(el, text),
    announce: text => announce(text),
    tlog: (label, since, extra) => tlog(label, since, extra),
    mapPlaces: () => catMapPlaces(),
  });
  /** The stop screen: its mount, opening, side, ↻ and closes (features/stop/screen). */
  const stopScreen = new StopScreenController({
    router,
    stopSession,
    stopView,
    ctl,
    home,
    sheetInput: { cancel: () => sheetInput.cancel() },
    searchCtl: { closeTransient: () => searchCtl.closeTransient() },
    mapIntent,
    geo,
    layoutModel,
    cameraDirector,
    startBuses: p => startBuses(p),
    stopBuses: () => liveBuses.stop(),
    allBuses: () => ALL_BUSES,
    holdBuses: () => mapHost.holdBuses(),
    riding: () => follow.riding,
    suspendRide: () => follow.suspend(),
    closeMapCard: () => mapCard?.close(),
    mapMode: () => mapMode,
    setMapMode: m => setMapMode(m),
    placeOf: tappedPlace,
    catIndex: () => catIndex(),
    uiLang: () => uiLang(),
    reportWindow: (label, ms) => reportWindow(label, ms),
    clearNearby: () => clearNearby(),
    syncScreenState: () => syncScreenState(),
    syncCurrentFrame: () => syncCurrentFrame(),
    syncHome: () => homeCtl.syncHome(),
    syncSaveButton: () => syncSaveButton(),
    noteRecent: () => homeCtl.noteRecent(),
    paintYou: () => paintYou(),
    updateCompass: () => updateCompass(),
    placeCompass: () => placeCompass(),
    updateNavControls: () => updateNavControls(),
    sheetHandleLabel: () => sheetHandleLabel(),
    flushPendingClose: () => flushPendingClose(),
    cancelCardRouteEntry: () => cancelCardRouteEntry(),
    applyNavigationFrame: (frame, reason) => applyNavigationFrame(frame, reason),
    currentScreenFocus: () => currentScreenFocus(),
    topBarPx: () => topBarPx(),
    stopSheetPx: () => stopSheetPx(),
    onMapScreen: (lon, lat) => onMapScreen(lon, lat),
    jumpToStop: at => jumpToStop(at),
    stopTarget: (p, sel, top, bottom) => stopTarget(p, sel, top, bottom),
    cameraSnapshot: c => cameraSnapshot(c),
    snapshotCamera: () => snapshotCamera(),
    detentOf: p => detentOf(p),
    progressOf: d => progressOf(d),
  });
  /** Bottom of the search bar's resting position + 12. Layout-based (offset*, which ignore transforms): the bar slides away in the stop detail view and the camera padding must not follow it. */
  const topBarPx = () => layoutModel.topBarPx();
  /** Whether a point is in the drawn map below the top bar. Callers run with no stop sheet open, so the whole canvas is map. */
  function onMapScreen(lon: number, lat: number): boolean {
    const b = mapHost.visibleBounds(); // the framing band as the renderer projects it
    return !!b && lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north;
  }
  /** Camera that shows the whole intersection above the sheet; if the sides are too far apart, fall back to the selected side + nearest neighbour. */
  function stopTarget(p: Place, sel: string | null, top = topBarPx(), bottom = layoutModel.sheet.sheetPx): Camera {
    const vp = { w: innerWidth, h: innerHeight, top, bottom },
      pts = p.locations.map(l => [l.lon, l.lat] as [number, number]);
    let r = fitStopCamera(pts, vp);
    if (!r.fits && sel) {
      const s = catIndex().locations[sel]!;
      const near = [...p.locations]
        .filter(l => l.id !== sel)
        .sort((a, b) => Math.hypot(a.lat - s.lat, a.lon - s.lon) - Math.hypot(b.lat - s.lat, b.lon - s.lon))[0];
      r = fitStopCamera([[s.lon, s.lat], ...(near ? [[near.lon, near.lat] as [number, number]] : [])], vp);
    }
    return { center: r.center, zoom: r.zoom, pitch: r.pitch, bearing: r.bearing };
  }
  function cameraSnapshot(c: Camera): CameraSnapshot {
    return { center: [c.center[0], c.center[1]], zoom: c.zoom, pitch: c.pitch, bearing: c.bearing };
  }
  function snapshotCamera(): CameraSnapshot {
    return cameraSnapshot(mapHost.camera());
  }
  /**
   * A late programmatic Stop move may arrive after the Route ease has finished. The state write is already
   * suppressed by the camera-specific guard, but MapLibre itself can still be sitting on that stale pitched
   * camera; reassert the saved top-down Route camera without touching follow/selection.
   */
  function reassertRouteCameraAfterStaleStop() {
    // The guard recognizes only the captured Stop cameras, not a distinct user pan. Reassert the saved
    // Route camera even in manual-follow mode so the live map cannot remain pitched behind truthful state.
    if (router.mounted !== 'route' || router.nav.current.kind !== 'route' || !route) return false;
    const live = cameraSnapshot(mapHost.camera());
    if (!sameCameraValue(live, route.camera)) {
      void cameraDirector.request(sceneFit('restore', route.camera, 0));
    }
    return true;
  }
  function detentOf(p: number): Detent {
    return p > 0.72 ? 'peek' : p < -0.5 ? 'full' : 'half';
  }
  // The sheet sizes: shell/layout's formulas over this page's measurements (step 1.7a).
  function stopSheetPx() {
    return layoutModel.stopSheetPx();
  }
  /** The journey bar's height when it sits at the bottom (review variant): the sheets stand on it and size to the space above it. */
  function journeyBottomPx(): number {
    return layoutModel.journeyBottomPx();
  }
  function routeSideLandscape() {
    return layoutModel.routeSideLandscape();
  }
  function routeSideSheetLeft() {
    return layoutModel.routeSideSheetLeft();
  }
  function routePeekPx() {
    return layoutModel.routePeekPx();
  }
  function routeSheetPx() {
    return layoutModel.routeSheetPx();
  }
  function routeFullPx() {
    return layoutModel.routeFullPx();
  }
  function focusKeyIn(scope: HTMLElement): string | undefined {
    const active = document.activeElement;
    return active instanceof HTMLElement && scope.contains(active) ? active.dataset.focusKey : undefined;
  }
  /** Keep the remembered destination current without ever growing history for a pan, drag, scroll or refresh. */
  function syncCurrentFrame() {
    if (!mapHost.mapReady()) return;
    router.update(f => {
      switch (f.kind) {
        case 'map':
          return { ...f, camera: snapshotCamera() };
        case 'search':
          return {
            ...f,
            query: qi.value,
            camera: ctl.hasPlace && ctl.free ? cameraSnapshot(ctl.free) : snapshotCamera(),
            resultsScrollTop: res.hidden ? f.resultsScrollTop : res.scrollTop,
            resultsScrollLeft: res.hidden ? f.resultsScrollLeft : res.scrollLeft,
            focusKey: focusKeyIn(res) ?? (document.activeElement === qi ? 'q' : f.focusKey),
          };
        case 'stop':
          return {
            ...f,
            placeId: stopSession.place?.id ?? f.placeId,
            locationId: stopSession.place ? stopSession.selLoc : f.locationId,
            tab: stopSession.place ? stopSession.selLoc : (f.tab ?? f.locationId),
            camera: ctl.hasPlace ? cameraSnapshot(ctl.stop) : f.camera,
            freeCamera: ctl.free ? cameraSnapshot(ctl.free) : f.freeCamera,
            detent: detentOf(ctl.p),
            cardsScrollTop: $('cards').scrollTop,
            cardsScrollLeft: $('cards').scrollLeft,
            focusKey: focusKeyIn($('sheet')) ?? f.focusKey,
          };
        case 'route': {
          // After a manual move the live map is the truth (peek shows it directly); without one the
          // scene anchor is the route camera. Never resurrect a pre-pan ctl.stop over a user camera.
          // The route frame's camera is the target while auto-follow owns motion; a running 450 ms fit must not
          // be captured mid-animation when Back snapshots this frame. A user camera still wins immediately.
          // While riding the live camera is the ride's, and the sheet sits at the ride's peek: the frame keeps its own top-down camera and
          // the detent from before the ride.
          const camera = follow.ride ? f.camera : !ctl.hasPlace || f.follow === 'user' ? snapshotCamera() : f.camera;
          return {
            ...f,
            camera,
            detent: follow.ride ? follow.ride.detent : detentOf(ctl.p),
            listScrollTop: routeList.liveScroll() ?? f.listScrollTop,
            focusKey: routeFocusIntent(focusKeyIn($('route-sheet')), f.focusKey),
          };
        }
        case 'plan':
          return { ...f, camera: snapshotCamera(), detent: detentOf(ctl.p) };
      }
    });
  }

  // ── The journey planner (features/plan): a place's route options, the sheet at half (Ryan, 2026-12-11) ──
  /** Where the rider is, for the planner (features/plan/here). */
  function planHere(): Here {
    const st = locationService.state.get();
    return hereFrom(userFix(), Date.now(), { supported: locationSupported(), watching: st.watching, permission: st.permission });
  }
  /** The planner, loaded on its first use (features/plan/feature): its classes, the router and the network stay out of the launch bundle. */
  type LoadedPlan = { controller: PlanController; screen: PlanScreen; picker: PlanPicker; trip: TripController };
  let plan: LoadedPlan | null = null;
  let planLoading: Promise<LoadedPlan> | null = null;
  function loadPlan(): Promise<LoadedPlan> {
    return (planLoading ??= import('../features/plan/feature').then(feature => {
      const { PlanController, PlanScreen, PlanSheetView, PlanPicker, TripController, TripSheetView, mapsTarget } = feature;
      const planController = new PlanController({
        index: () => catIndex(),
        lang: () => uiLang(),
        now: () => Date.now(),
        arrivals: ids => data.arrivals(ids),
        here: planHere,
        waitForFix: ms => waitForFix(locationService.state, planHere, ms),
        online: () => navigator.onLine,
        // Loaded with the first plan, each in its own chunk: the walking map (about 6.4 MB gzipped, shipped in the app), fares, ride times, today's departures. A failed load is tried again.
        walks: () => import('./walk-load').then(m => m.loadWalkProvider(WALK_BASE, 'gzip')).catch(rethrow(failed('data', 'walk'))),
        loadFares: () => import('./plan-fares').then(m => m.loadPlanFares(catIndex)),
        metro: metroMap.network,
        rideTimes: () => import('./ride-times-load').then(m => m.loadRideTimes()),
        departures: q => import('./departures-load').then(m => m.load(q, FIXTURE_OFFLINE ? FIXTURE_FEEDS : alertsOn ? undefined : null)),
      });
      // A tapped ride: the route at its boarding stop, so its live arrivals there show; Back returns to the plan. The boarding occurrence's own stop id: on a loop route the same location can come twice.
      const openPlanRide = (s: { routeId: string; direction: Direction; boarding: number; fromLocationId: string }) => {
        const visit = catIndex().sequences[`${s.routeId}:${s.direction}`]?.[s.boarding];
        void routeScreen.open(s.routeId, s.direction, {
          contextLocationId: s.fromLocationId,
          // Undefined (any visit of the location) unless the occurrence checks out: a null stop id would match nothing.
          ...(visit?.locationId === s.fromLocationId ? { contextStopId: visit.stopId } : {}),
        });
      };
      // ── The active trip (features/trip): after Start, the sheet follows the rider (Ryan's v2 design, 2026-12-11) ──
      const tripController = new TripController({
        index: () => catIndex(),
        network: () => planController.network(),
        walks: () => planController.walks(),
        lang: () => uiLang(),
        now: () => Date.now(),
        arrivals: ids => data.arrivals(ids),
        fix: () => {
          const f = locationService.state.get().fix;
          return f && { lat: f.lat, lon: f.lon, at: f.takenAt, accuracy: f.accuracyM };
        },
        onFix: fn =>
          locationService.state.subscribe((now, prev) => {
            const f = now.fix;
            if (f && f !== prev.fix) fn({ lat: f.lat, lon: f.lon, at: f.takenAt, accuracy: f.accuracyM });
          }),
        after: (ms, fn) => {
          const t = setTimeout(fn, ms);
          return () => clearTimeout(t);
        },
        feedsChanged: () => syncJourneyFeed(),
        here: planHere,
        ended: () => plan?.screen.tripEnded(),
      });
      // Where "Open in Maps" goes (the plan's and the trip detail's walks); asking for location, then `then` either way.
      const sheetUi = { maps: () => mapsTarget(Capacitor.getPlatform(), navigator.userAgent), now: () => Date.now() };
      const locate = (then: () => void) => nearby.locateThen(then);
      const planScreen = new PlanScreen({
        controller: planController,
        trip: tripController,
        tripView: new TripSheetView(
          $('trip-sheet'),
          $('trip-pill'),
          {
            end: () => planScreen.endTrip(),
            startNow: () => planScreen.startNow(),
            location: d => (d ? openLocationSettings() : locate(() => {})),
          },
          sheetUi,
        ),
        view: new PlanSheetView(
          $('plan-sheet'),
          {
            select: key => planScreen.select(key),
            close: () => goBack(),
            showAll: () => planController.showAll(),
            openRide: s => openPlanRide(s),
            pick: end => openPlanPicker(end),
            swap: () => planScreen.swap(),
            setDepartAt: ms => planScreen.setDepartAt(ms),
            locate: () => locate(() => planScreen.replan()),
            settings: () => openLocationSettings(),
            replan: () => planScreen.replan(),
            // Start: the trip, guided now (from your location, leaving now) or armed until the rider is in position.
            start: () => void planScreen.startTrip(),
          },
          sheetUi,
        ),
        lang: () => uiLang(),
        index: () => catIndex(),
        shapes: source => geo.cityShapes(source),
        writeLegs: legs => mapIntent.writePlan({ legs }),
        showSheet: detent => showPlanSheet(detent),
        frame: (points, detent, maxZoom) => {
          const stops = points.map(
            ([lon, lat], i) => ({ stopId: `plan:${i}`, location: { lon, lat }, terminal: true }) as unknown as routeMapCore.RouteMapStop,
          );
          const cam = routeMapCore.fitRouteCamera(stops, routeFitViewport(detent), { allowSingle: true, maxZoom });
          // After the sheet's opening move: a fit requested during it would be cut short by it. No room for a fit: the map stays.
          if (cam?.fits)
            void planOpening.then(() => {
              if (router.mounted === 'plan') void cameraDirector.request(sceneFit('route', cam, routeMap.ROUTE_FIT_DURATION_MS));
            });
        },
        updateFrame: fn => router.update(f => (f.kind === 'plan' ? fn(f) : f)),
        detent: () => (plan?.picker.open ? 'half' : detentOf(Math.max(0, ctl.settleMotion()?.to ?? ctl.p))), // half for the picker and the full sheet
        back: () => goBack(),
        openTrip: frame => {
          pinCard.hide();
          const under = router.nav.stack.at(-1);
          if (under?.kind === 'plan' && under.trip === frame.trip) return goBack();
          pushPlan({ ...frame, camera: snapshotCamera() });
        },
      });
      const picker = new PlanPicker($('plan-picker'), {
        lang: () => uiLang(),
        stops: q =>
          search(searchIndex(), q, 40, uiLang()).flatMap(h => {
            const place = h.kind === 'place' && placeOf(h.placeId);
            return place ? [{ place, starts: startsWithQuery(h) }] : [];
          }),
        metro: metroMap.network,
        here: userFix,
        places: {
          get state() {
            return placeSource.state;
          },
          ensure: () => placeSource.ensure(),
          // More than it shows: a station's exits and same-named places fold under its row.
          rows: q => placeSource.search(q, uiLang(), userFix(), 16),
          refine: q => placeSource.refine(q, 16),
          retry: () => placeSource.retry(),
          district: (lat, lon) => placeSource.district(lat, lon, uiLang()),
        },
        storage: homeStorage,
        pick: (end, e) => {
          closePlanPicker();
          planScreen.setEnd(end, e);
        },
        mapMode: on => {
          $('plan-sheet').hidden = true;
          ctl.settle(progressOf(on ? 'peek' : 'full'));
        },
        cancel: () => void closePlanPicker(),
        center: () => {
          const c = snapshotCamera().center;
          return { lat: c[1], lon: c[0] };
        },
        nameAt: (lat, lon) => pointName(lat, lon),
      });
      plan = { controller: planController, screen: planScreen, picker, trip: tripController };
      feature.wirePlanTelemetry(plan, usage, router.state);
      return plan;
    }));
  }
  /** The planner sheet's opening camera move, while it runs. */
  let planOpening: Promise<unknown> = Promise.resolve();
  /** The planner's sheet: the shared sheet in its route geometry, with the planner's panel in place of the stop or route content. */
  function showPlanSheet(detent: Detent) {
    sheetInput.cancel();
    flushPendingClose();
    clearStopLayers();
    mapIntent.writeRoute({ overlay: null });
    router.mount('plan');
    searchCtl.closeTransient();
    layoutModel.configureSheet('route');
    $('sheet').hidden = false;
    $('sheet').classList.add('is-route', 'is-plan');
    $('route-sheet').hidden = true;
    applyRouteMapPadding();
    if (!ctl.hasPlace) {
      const here = snapshotCamera();
      const flat = { ...here, pitch: 0, bearing: 0 };
      planOpening = cameraDirector.request(sceneOpen('route', flat, flat)).catch(() => undefined);
      if (detent !== 'half') ctl.settle(progressOf(detent));
    } else {
      ctl.setP(progressOf(detent));
      ctl.render();
    }
    startBuses(null);
    updateNavControls();
  }
  const pushPlan = (f: PlanFrame) => (syncCurrentFrame(), router.push(f), applyNavigationFrame(router.nav.current, 'navigate'));
  /** Open the planner to a place or point: place search results, the trip-end picker, the dropped pin, the 規劃路線 menu item
   *  (`window.__tpbus.openPlan` in dev builds). */
  function openPlan(destination: PlanDestination | PlanEndpoint | null, origin: PlanEndpoint | null = { kind: 'you' }) {
    pinCard.hide();
    if (follow.riding) {
      const msg = tr(uiLang(), '搭車中，下車後再規劃新路線。', "You're on a bus. Plan a new trip after you get off.");
      announce(msg);
      toast(msg);
      return;
    }
    const to: PlanEndpoint | null = !destination ? null : 'kind' in destination ? destination : { kind: 'place', ...destination };
    pushPlan({ kind: 'plan', origin, destination: to, departAt: null, selectedKey: null, detent: 'half', camera: snapshotCamera() });
  }
  /** Choose one end of the planner's trip: the picker over the plan sheet, at full height. */
  function openPlanPicker(end: 'from' | 'to') {
    if (!plan || router.mounted !== 'plan') return;
    const trip = plan.controller.view.get().trip;
    const other = end === 'from' ? trip.to : trip.from;
    $('plan-sheet').hidden = true;
    plan.picker.show(end, other?.kind !== 'you');
    ctl.settle(progressOf('full'));
  }
  /** Back to the plan sheet from the picker (or its map pick), at half height. */
  function closePlanPicker() {
    if (!plan?.picker.open) return false;
    const end = plan.picker.which;
    plan.picker.hide();
    $('plan-sheet').hidden = router.mounted !== 'plan';
    ctl.settle(progressOf('half'));
    // Back to the 從 / 到 row that opened the picker.
    $('plan-sheet').querySelector<HTMLElement>(`.pl-end[data-end="${end}"]`)?.focus({ preventScroll: true });
    return true;
  }
  /** The planner's doors, their chunk loaded with the stop data (features/plan/doors). */
  let planDoors: PlanDoors | null = null;
  function withDoors(then: (doors: PlanDoors) => void) {
    if (planDoors) return then(planDoors);
    void import('../features/plan/doors').then(
      m => {
        if (!planDoors) {
          const doors = (planDoors = new m.PlanDoors({
            lang: uiLang,
            here: planHere,
            stop: () => (router.mounted === 'stop' ? stopSession.place : null),
            station: () => {
              const s = metroMap.openEnd();
              return s && { kind: 'place', ...s };
            },
            pin: () => pinCard.at,
            placeOf,
            closeTransient: () => (flushPendingClose(), searchScreen.closeSearchForAction()),
            open: openPlan,
            pickTo: pickPlanEnd,
            button: $('stopplan'),
          }));
          router.state.subscribe(() => doors.paint());
          locationService.state.subscribe(() => doors.paint());
        }
        then(planDoors);
      },
      failed('data', 'doors'),
    );
  }
  const pickPlanEnd = () => void loadPlan().then(() => openPlanPicker('to'));
  // ── Long press on the map (trip setup design 2.4b): a dropped pin with 到這裡的路線 / 從這裡出發. On the free map and a stop only: not while
  // riding, searching or planning (the planner's own map pick is 在地圖上選擇). The GL JS map sends it; the native maps do not yet.
  const pinCard = new PinCard($('pin-card'), $('drop-pin'), {
    lang: () => uiLang(),
    haptic: () => haptic(),
    announce: t => announce(t),
    routesTo: p => openPlan(p),
    startFrom: p => (openPlan(null, p), pickPlanEnd()),
  }); // The card belongs to the screen it was dropped on: any navigation (a stop tapped, a ride started, the plan) takes it away.
  let pinFrameKey = `${router.nav.current.kind}:${frameKey(router.nav.current)}`;
  router.state.subscribe(st => {
    const k = `${st.nav.current.kind}:${frameKey(st.nav.current)}`;
    if (k !== pinFrameKey) pinCard.hide();
    pinFrameKey = k;
  });

  mapEvents.longPress.on((coordinate, point, stop) => {
    if (follow.riding || (router.mounted !== 'map' && router.mounted !== 'stop') || searchScreen.searchCtl.engaged) return;
    const [lon, lat] = coordinate;
    const place = stop ? placeOf(stop.placeId) : undefined;
    const named = place ? { name: nameFor(uiLang(), place.name, place.nameEn), sub: tr(uiLang(), '站牌', 'Stop') } : pointName(lat, lon);
    const at: PlanPoint = place
      ? { kind: 'stop', name: named.name, lat: place.lat, lon: place.lon, locationId: place.id }
      : { kind: 'pin', name: named.name, lat, lon };
    const r = $('map').getBoundingClientRect();
    mapCard?.close(); // one card at a time: the pin's would cover it
    pinCard.show(at, { x: r.left + point.x, y: r.top + point.y }, named.sub, matchMedia('(prefers-reduced-motion: reduce)').matches);
    syncBrowserBackArmed(); // the press may still be held: Back must know the card now
  });
  mapEvents.freeMove.on((_c, userInitiated = false) => void (userInitiated && pinCard.mapMoved()));
  /** A map point's name for the planner: the nearest stop within 300 m ("… 附近"), else '' (shown as 地圖上的位置). */
  function pointName(lat: number, lon: number): { name: string; sub: string } {
    let best: { d: number; name: string } | null = null;
    for (const p of catMapPlaces()) {
      const d = distM(lat, lon, p.lat, p.lon);
      if (d <= 300 && (!best || d < best.d)) best = { d, name: nameFor(uiLang(), p.name, p.nameEn) };
    }
    return best
      ? { name: tr(uiLang(), `${best.name}附近`, `Near ${best.name}`), sub: tr(uiLang(), '地圖上的位置', 'Point on map') }
      : { name: '', sub: '' };
  }
  function syncScreenState() {
    router.mount(router.nav.current.kind);
    homeCtl.syncHome(); // typing a search pushes its frame without applying one: the zero-state sheet must still leave
  }
  // Route mode shows its own buses. The experimental setting adds buses to the map and stop views.
  let roadShapeSet: RoadShapeSet | null = null;
  let routeRoadBundle: RoadBundle | null = null;
  let rideReminder: RideReminderUi | undefined;
  let journey: JourneyRuntime | undefined;
  let mapReminderDestination: number | undefined;
  function needRoadShapes(sources: readonly string[], withOverlay = true) {
    roadShapeSet ??= new RoadShapeSet(
      source => geo.cityShapes(source),
      (bundle, loaded) => {
        routeRoadBundle = bundle;
        if (routeScreen.cardMotionEpoch !== null) {
          routeRoadShapesPending = true;
          return;
        }
        fleet.setRoadShapes(bundle, loaded);
        if (router.mounted !== 'route' || !route || !loaded.includes(route.routeId.split(':', 1)[0]!)) return;
        const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
        if (detail) {
          drawRoute(detail, route.direction);
          presentRideRoute(route, detail);
        }
      },
      source => geo.learnedOverlay(source),
    );
    roadShapeSet.need(sources, withOverlay);
  }
  /** The recenter button hides once the sheet leaves less map than this above it. */
  const ROUTE_RECENTER_MIN_MAP_PX = 220;
  /** The next-bus distance the route sheet last showed. */
  let shownNextBusText = '';
  /** Live buses need the branch-id map (`routeIdByPath`) for each city; an index cached before it existed does not have it until the background refresh lands. */
  /** The Experiments dialog's switches: names, descriptions, and the 3D switch greyed out while buses are off. */
  function paintBusesBtn() {
    const l = uiLang(),
      set = (id: string, name: string, desc: string) => {
        const b = $(id);
        b.querySelector('.lab-name')!.textContent = name;
        b.querySelector('.lab-desc')!.textContent = desc;
      };
    set(
      'busesbtn',
      tr(l, '預測公車位置', 'Predict bus locations') + (liveBuses.pending ? tr(l, '（資料更新中…）', ' (updating data…)') : ''),
      tr(
        l,
        '依公車回報的 GPS 推算目前位置並畫在地圖上，另顯示推測的號誌燈號。皆為推估，非官方資料。',
        'Show where buses probably are now, estimated from their GPS reports, and predicted traffic signals. Both are estimates, not official data.',
      ),
    );
    const buses = settings.get().showBuses;
    set(
      'bus3dbtn',
      tr(l, '近距離 3D 公車', '3D buses up close'),
      buses
        ? tr(l, '放大地圖時以立體模型畫出公車。', 'Draw buses as 3D models when zoomed in.')
        : tr(l, '需先開啟「預測公車位置」。', 'Turn on “Predict bus locations” first.'),
    );
    const b3 = $<HTMLButtonElement>('bus3dbtn');
    b3.setAttribute('aria-disabled', String(!buses)); // aria-disabled, not disabled: it stays in the Tab order so its reason is heard
    b3.setAttribute('aria-checked', String(settings.get().bus3d));
    set(
      'lowpowerbtn',
      tr(l, '省電模式', 'Low power mode'),
      tr(l, '跟車時畫面較簡單，比較省電。', 'A simpler view while following a bus, to save battery.'),
    );
    $('lowpowerbtn').setAttribute('aria-checked', String(settings.get().lowPowerRide));
  }
  /** The live buses' GPS feeds for this environment (app/bus-feeds): live, `?fixture`, `?replay=`/`?record` or the perf fleet. */
  const { feeds: BUS_FEEDS, perfFleetFor } = busFeeds({
    fixtureOffline: FIXTURE_OFFLINE,
    fixtureFeeds: FIXTURE_FEEDS,
    devData,
    perfScenario: PERF_SCENARIO,
  });
  /**
   * Live buses' mechanics (services/fleet, step 2.2a): the predictor and its models, the cities' GPS pollers, the View the map draws and
   * its subscription. `startBuses` below still decides what to show and attaches the view to the map's bus layer.
   */
  const fleet = new FleetService({
    index: () => catIndex(),
    clock: { now: () => Date.now() },
    feeds: BUS_FEEDS,
    poller: (fetch, onBatch, o) => new BusFeedPoller(fetch, onBatch, o),
    events: devData
      ? async (src, idx, signal) => {
          const feed = (await devData).feeds.get(src)?.events;
          // A source without stop events has none, as one without GPS has no buses.
          if (!feed) return { source: src, publishedAt: null, receivedAt: Date.now(), events: [], dropped: {} };
          return eventBatch(src, feed, idx, signal);
        }
      : (src, idx, signal) => fetchEventBatch(src, idx, signal, FIXTURE_OFFLINE ? FIXTURE_FEEDS : undefined),
    loaders: { busColors: loadBusColors, liftRamp: alertsOn ? c => import('./vehicle-equipment').then(m => m.liftRampOf(c)) : undefined },
    predictor: createPredictor({ simEnabled: Q.get('sim') !== '0', log: (msg, fields) => tlog(msg, undefined, fields), geo }),
    onBatch: batch => {
      journey?.vehicleReports(batch);
      plan?.trip.vehicleReports(batch);
    },
    onChange: () => {
      mapHost.buses?.wake();
      refreshRouteBusHighlight();
      routeCamera.updateArrival();
      if (route && routeNextBusText(route) !== shownNextBusText) repaintRouteArrivals();
    },
    onFeedError: (src, e, feed) =>
      console.warn(
        `[tpbus] ${src} ${feed === 'events' ? 'bus event feed' : feed === 'journey' ? 'bus feed for the journey' : 'bus feed'} unavailable:`,
        String(e),
      ),
    onEvents: () => {
      refreshRouteBusHighlight();
      routeCamera.updateArrival();
      if (route && routeNextBusText(route) !== shownNextBusText) repaintRouteArrivals();
    },
    journey: () =>
      journeyGps({
        journeyCity: journey?.vehicleFeed() ?? plan?.trip.feeds()[0] ?? null,
        feeds: Object.keys(BUS_FEEDS),
        index: catalog.get()?.index,
      }),
    initialShapes: () => (routeRoadBundle && roadShapeSet ? { bundle: routeRoadBundle, cities: roadShapeSet.loaded } : null),
    log: (msg, fields) => tlog(msg, undefined, fields),
    layer: () => {
      const layer = mapHost.buses;
      return (
        layer && {
          attach: (view, scope) =>
            layer.attach(
              view,
              r => busRouteLabel(catIndex(), uiLang(), r),
              scope.kind === 'bbox',
              r => fleet.liveryOf(r),
              scope.kind === 'route',
            ),
          detach: () => layer.detach(),
          wake: () => layer.wake(),
        }
      );
    },
    viewOptions: s => ({
      delay: tune.busDelay! * 1000,
      horizonMs: LIVE_VIEW.guessAheadMs,
      snapM: LIVE_VIEW.snapM,
      convoy: { gapM: LIVE_VIEW.convoyGapM },
      scope:
        s.kind === 'bbox'
          ? {
              kind: 'bbox',
              bounds: viewportBounds,
              limit: () => {
                const [lon, lat] = mapHost.liveCamera().center;
                return { max: tune.busMax!, lat, lon };
              },
            }
          : s,
    }),
    needShapes: cities => needRoadShapes(cities),
    onView: () => refreshRouteBusHighlight(),
  });
  /** Experiment: with live buses on, draw every bus in the viewport (any zoom), not just those approaching the open stop. `?stopbuses` restores the old scope. */
  const ALL_BUSES = !/[?&]stopbuses\b/.test(location.search);
  /** The visible footprint (a tilted map's is the far trapezoid's bounding box) padded 15%. No distance clamp: the bus cap picks the nearest to the centre before any prediction, so a huge box costs a cheap scan, not predictions. */
  function viewportBounds() {
    // The renderer's own projection of the framing band (reported at each camera checkpoint). Before the first checkpoint, a ~1 km box
    // around the camera centre (no projection) scopes the first prediction.
    const nb = mapHost.visibleBounds();
    const c = mapHost.camera().center;
    const b = nb ?? { west: c[0] - 0.01, east: c[0] + 0.01, south: c[1] - 0.01, north: c[1] + 0.01 };
    const dx = (b.east - b.west) * 0.15,
      dy = (b.north - b.south) * 0.15;
    return { south: b.south - dy, west: b.west - dx, north: b.north + dy, east: b.east + dx };
  }
  function startBuses(p: Place | null) {
    const layer = mapHost.buses;
    if (!layer || !catIndex() || routeScreen.cardMotionEpoch !== null) return;
    if (routeRoadShapesPending) {
      routeRoadShapesPending = false;
      if (routeRoadBundle && roadShapeSet) fleet.setRoadShapes(routeRoadBundle, roadShapeSet.loaded);
    }
    liveBuses.start(p); // what to show (core/live-demand: the open route's buses, or with live buses on every bus in view or those approaching the stop)
  }
  /** Fetch a route's buses while its entry motion is still running; drawing them waits for `startBuses`. */
  function primeRouteFeed(routeId: string) {
    const src = routeId.split(':', 1)[0]!;
    if (!mapHost.buses || !fleet.hasFeed(src) || missingPathSources(catIndex()).includes(src)) return;
    fleet.prime(src);
  }
  // The operators' liveries (services/fleet memoises them per route); the map redraws once they load.
  fleet.loadLiveries();
  /** The journey bar's plate: services/fleet polls the riding city's GPS while no bus is named yet. */
  function syncJourneyFeed() {
    fleet.syncJourney();
  }
  /**
   * The map's stop layers: the sides, platforms and crossings, and with them (setLocations) the bus selection, the stop context and the
   * lanes, which the free map's card in view also draws. Every entering map, search or route frame clears them, not only the stop's unmount.
   */
  function clearStopLayers() {
    mapIntent.writeStop(NO_STOP_LAYERS);
  }
  function applyMapFrame(frame: MapFrame, reason: 'navigate' | 'back' | 'close' | 'refresh', leftSide: string | null) {
    follow.suspended = NO_SUSPEND; // on the map, the route a ride was suspended on is no longer one Back away
    // Back from a stop: the zero-state sheet ranks around the side left, as Close does (Close sets it itself, before its movement). The
    // router bumped the epoch, and the stop captured its side before it was released.
    const leftByBack = reason === 'back' && router.mounted === 'stop' && leftSide ? catIndex().locations[leftSide] : null;
    sheetInput.cancel(); // the leaving stop or route released its own state in unmount
    flushPendingClose();
    clearStopLayers();
    paintYou();
    updateCompass();
    mapIntent.writeRoute({ overlay: null });
    ctl.exitStop();
    mapIntent.writeViewport({ topPadding: layoutModel.configureSheet('free').topPx });
    ctl.free = { ...frame.camera };
    router.mount('map');
    startBuses(null);
    router.replace(frame);
    searchCtl.closeTransient();
    if (reason === 'back' || reason === 'close') {
      if (document.activeElement === qi) qi.blur();
      qi.value = '';
    }
    $('sheet').hidden = true;
    $('sheet').classList.remove('is-route');
    $('route-sheet').hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
    ctl.showFreeMap(frame.camera);
    slideSearchBar(ctl.p); // showFreeMap skips the frame loop; the sliding search bar must still land
    try {
      localStorage.setItem('view', JSON.stringify(frame.camera));
    } catch {
      /* ignore */
    }
    router.settle();
    updateNavControls();
    if (leftByBack) home.showStop(leftByBack.id, leftByBack);
    homeCtl.syncHome(); // closeRouteToMap shows this frame through router.show, not applyNavigationFrame (no post-steps)
    if (leftByBack) requestAnimationFrame(() => homeCtl.revealCard(leftByBack.id)); // Back keeps its camera: bring the stop into the open
    requestAnimationFrame(placeCompass);
    if (reason === 'back' || reason === 'close')
      requestAnimationFrame(() => {
        // Preserve deliberate focus and leave the keyboard closed when returning to the map.
        if (router.mounted !== 'map' || router.nav.current.kind !== 'map' || !$('sheet').hidden) return;
        const active = document.activeElement;
        const transient =
          !active ||
          active === document.body ||
          active === document.documentElement ||
          (active instanceof HTMLElement && !isVisible(active));
        if (transient) focusControl(currentScreenFocus(), false);
      });
  }
  function applySearchFrame(frame: SearchFrame, reason: 'navigate' | 'back' | 'close' | 'refresh') {
    sheetInput.cancel(); // the leaving stop or route released its own state in unmount
    flushPendingClose();
    clearStopLayers();
    paintYou();
    updateCompass();
    mapIntent.writeRoute({ overlay: null });
    ctl.exitStop();
    mapIntent.writeViewport({ topPadding: layoutModel.configureSheet('free').topPx });
    ctl.free = { ...frame.camera };
    router.mount('search');
    startBuses(null);
    router.replace(frame);
    $('sheet').hidden = true;
    $('sheet').classList.remove('is-route');
    $('route-sheet').hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
    ctl.showFreeMap(frame.camera);
    slideSearchBar(ctl.p); // showFreeMap skips the frame loop; the sliding search bar must still land
    router.settle(); // no stop is mounted behind this destination any more
    qi.value = frame.query;
    searchCtl.render();
    // Returning from a route restores result focus without opening the software keyboard.
    requestAnimationFrame(() => {
      if (router.mounted !== 'search' || router.nav.current.kind !== 'search') return;
      if (reason === 'back') {
        const saved = frame.focusKey && frame.focusKey !== 'q' ? byFocusKey(res, frame.focusKey) : null;
        if (document.activeElement === qi) qi.blur();
        focusControl(firstVisible(saved, res.querySelector<HTMLElement>('.search-hit'), currentScreenFocus()), false);
      }
      res.scrollTop = frame.resultsScrollTop;
      res.scrollLeft = frame.resultsScrollLeft;
      if (router.nav.current.kind === 'search')
        router.update(f => (f.kind === 'search' ? { ...f, resultsScrollTop: res.scrollTop, resultsScrollLeft: res.scrollLeft } : f));
    });
    updateNavControls();
    requestAnimationFrame(placeCompass);
  }
  function applyNavigationFrame(
    frame: NavigationFrame,
    reason: 'navigate' | 'back' | 'close' | 'refresh' = 'navigate',
    detail?: RouteDetail,
    stageCardMotion = false,
  ) {
    cancelCardRouteEntry();
    if (frame.kind !== 'route') {
      // Leaving route mode (Back/Close/search/stop/map) must stop a 450 ms camera fit before restoring the destination.
      cameraDirector.stop('scene'); // the route's own chrome goes in its unmount
    }
    router.show(frame, reason, { detail, stageCardMotion });
    syncScreenState();
    updateNavControls();
    homeCtl.noteRecent();
    homeCtl.syncHome();
    syncBrowserBackArmed(); // PR 59 review: a new consumable destination re-arms the spare entry
  }
  /** Back reverses exactly one meaningful destination transition (‹ chip, Esc, Android/browser Back). */
  function goBack() {
    if (document.querySelector('dialog[open]')) return; // a modal dialog (starred stops, about) consumes its own Back/Escape
    if (router.mounted === 'plan' && closePlanPicker()) return; // the planner's picker (or its map pick) is a Back target of its own
    if (pinCard.hide()) return; // the dropped pin's card
    if (follow.riding) {
      follow.end(true); // Back leaves the ride first: the one transition the user made
      return;
    }
    if (route && routeSync(route, { kind: 'back' }).cameraCmd?.kind === 'cancel') {
      sheetInput.cancel();
      routeList.cancelPending();
      cameraDirector.stop();
    }
    ctl.cancelMotion();
    flushPendingClose();
    syncCurrentFrame();
    const leaving = router.nav.current;
    const result = router.back();
    if (!result.changed) {
      if (router.mounted === 'route') {
        routeScreen.closeToMap();
        return;
      }
      if (router.mounted === 'stop') {
        stopScreen.closePlace();
        return;
      }
      // A plan opened with nothing before it (the first screen, or a deep link): Back closes it to the map, like search.
      if (router.mounted === 'search' || router.mounted === 'plan') {
        const camera = snapshotCamera();
        router.closeToMap(camera);
        router.show(router.nav.current, 'back');
      }
      return;
    }
    applyNavigationFrame(router.nav.current, 'back');
    // PR 59 review: Back from a route chosen from the transient search overlay restores that
    // overlay's query/results with the query intact over the still-mounted Stop/Route, not the bare stop.
    const overlay = searchOverlayForBack(leaving, router.nav.current);
    if (overlay) reopenSearchOverlay(overlay);
  }
  /** Restore the transient search overlay (query, hits, scroll) over a mounted Stop/Route.
   *  Focus stays with the stop restore: Back keeps focusing the stop sheet exactly as before, while
   *  the search results with the query intact come back over/alongside the still-mounted stop. */
  function reopenSearchOverlay(frame: SearchFrame) {
    qi.value = frame.query;
    searchCtl.render();
    requestAnimationFrame(() => {
      res.scrollTop = frame.resultsScrollTop;
      res.scrollLeft = frame.resultsScrollLeft;
    });
  }
  // The stop sheet's listeners (side tabs, ⇄, the cards' scroll, ↻, ✕), registered where the side tabs' was.
  stopView.mount({
    selectLocation: id => stopScreen.selectLocation(id),
    openPlace: id => stopScreen.selectPlace(id),
    refreshStop: () => stopScreen.refreshStop(),
    closePlace: () => stopScreen.closePlace(),
  });
  mapEvents.locationTap.on(id => stopScreen.selectLocation(id));
  // Age visible arrival rows with their source clocks, independent of the network polls.
  startDisplayRefresh(
    () =>
      router.mounted === 'route'
        ? { screen: router.mounted, routeResult: !document.hidden && !!(routeArrivals.poll?.arrivals || routeArrivals.poll?.retryAt) }
        : {
            screen: stopSession.place ? 'stop' : 'map',
            stopOpen: !!stopSession.place,
            stopResult: !!stopSession.arrivals.result,
            stopRefresh: stopSession.arrivals.refresh,
          },
    { stop: () => stopView.renderCards(), route: repaintRouteArrivals },
  );
  document.addEventListener('visibilitychange', repaintRouteArrivals);
  // Back from the maps app (or anywhere): an old depart-now plan is planned again, keeping the option shown.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && router.mounted === 'plan') plan?.screen.resume();
  });

  /** Map-corner approximation caption: visible above the live sheet edge, retired at the full detent. */
  const partialFrameText = () => tr(uiLang(), '已達最小縮放，部分站點在畫面外', 'Minimum zoom; some stops are outside the view');
  function announcePartialFrame() {
    announce(partialFrameText());
  }
  function updateRouteCaption(p: number) {
    const caption = $('routecaption');
    const drawable = mapHost.hasDrawableRoute();
    if (!drawable || (route && route.follow === 'user')) routeCamera.partial = false;
    // Approximate-geometry text follows drawable route geometry, not only the route screen. Partial framing stays
    // visible above a full sheet too, because it is a live truthfulness status for the chosen frame. Short-landscape
    // keeps the map column visible at full, so the approximation caption stays there too.
    const approximate = mapHost.hasApproximateRouteGeometry() && tr(uiLang(), '部分路線為近似示意', 'Some route segments are approximate');
    const show = router.mounted === 'route' && drawable && (routeCamera.partial || (!!approximate && (p > -0.995 || routeSideLandscape())));
    caption.hidden = !show || follow.riding; // the ride view carries no standing notes
    if (!show || follow.riding) return;
    setText(caption, [approximate, routeCamera.partial && partialFrameText()].filter(Boolean).join(' · '));
    caption.style.bottom = `${Math.round(drawerHeight(p, layoutModel.sizes()) + journeyBottomPx() + 12)}px`;
    // In the short-landscape side-sheet layout the caption stays in the map column, clear of the recenter button.
    caption.style.maxWidth = routeSideLandscape() ? `${routeSideSheetLeft() - 84}px` : '';
  }
  /** The recenter button: offered whenever the camera is not already following the selected stop's next bus and has somewhere to go back to. */
  function updateRouteRecenter(p = ctl.p) {
    const button = $<HTMLButtonElement>('route-recenter');
    const side = routeSideLandscape(),
      height = side ? 0 : drawerHeight(p, layoutModel.sizes());
    const away =
      !!route &&
      (route.follow === 'user' ||
        (route.cameraIntent !== 'arrival' &&
          (!!route.contextLocationId ||
            route.selectedFocus === true ||
            route.wholeRouteFrame === true ||
            routeCamera.truncated ||
            !!shownNextBusText)));
    // A (nearly) full sheet leaves no map worth recentering.
    button.hidden =
      follow.riding ||
      router.mounted !== 'route' ||
      !away ||
      !mapHost.hasDrawableRoute() ||
      innerHeight - journeyBottomPx() - height < ROUTE_RECENTER_MIN_MAP_PX;
    follow.placeFab(height, side, !button.hidden);
    if (button.hidden) return;
    const label = tr(uiLang(), '回到下一班公車', 'Recenter on the next bus');
    button.setAttribute('aria-label', label);
    button.title = label;
    // The ◎ button (#fabs) rides the same edge, higher by the home-indicator inset, and fades out as the sheet rises past peek (the
    // ResizeObserver below): stack 10 px above where it really is while it shows, sliding down onto the sheet as it fades.
    const fabsShown = side
      ? 0
      : 1 -
        Math.min(1, Math.max(0, (height - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)));
    const onSheet = height + journeyBottomPx() + 14,
      aboveFabs = fabsShown > 0 ? innerHeight - $('fabs').getBoundingClientRect().top + 10 : onSheet;
    button.style.bottom = side
      ? 'calc(12px + env(safe-area-inset-bottom))'
      : `${Math.round(onSheet + fabsShown * Math.max(0, aboveFabs - onSheet))}px`;
    button.style.right = side ? `${innerWidth - routeSideSheetLeft() + 12}px` : '';
  }
  /** Remove every route-only map artifact before a direct map/stop/search destination swap. */
  function clearRouteMapChrome() {
    follow.suspend();
    crowding?.want(null);
    routeScreen.cardMotionEpoch = null;
    routeCamera.forgetFit();
    shownNextBusText = '';
    routeArrivals.stop();
    ctl.setRoutePadding(null);
    routeCamera.clearFlags();
    $('routecaption').hidden = true;
    $('route-recenter').hidden = true;
    clearRoutePlacePrompt();
    routeList.cancelPending();
    sheetInput.cancel();
  }
  sheetEvents.frame.on((_f, p) => {
    const sheet = $('sheet'),
      handle = $('handle');
    if (router.mounted === 'stop' && sheet.classList.contains('is-full') && p > -0.995) $('cards').scrollTop = 0;
    routeArrivals.flushPending();
    if (router.mounted === 'route' && router.nav.current.kind === 'route') {
      router.patch('route', f => ({ ...f, detent: detentOf(p) }));
    }
    const sheetH = drawerHeight(p, layoutModel.sizes());
    // Grow the handle continuously as the sheet's top edge enters the safe area (a class step here made the whole sheet jump ~44px at p=-0.8).
    const handleExtra = layoutModel.handleExtraChange(sheetH, handleExtraPx);
    if (handleExtra !== null) sheet.style.setProperty('--handle-extra', `${handleExtra}px`);
    sheet.style.height = `${stopView.slideHeight() ?? sheetH}px`;
    updateRouteCaption(p);
    updateRouteRecenter(p);
    const routeFocusCandidate =
      document.activeElement instanceof HTMLElement &&
      $('route-sheet').contains(document.activeElement) &&
      document.activeElement.dataset.focusKey
        ? document.activeElement
        : null;
    const wasPeek = sheet.classList.contains('is-peek');
    sheet.classList.toggle('is-peek', p > 0.72 && router.mounted !== 'stop'); // stop view has no peek layout: below mid it closes
    sheet.classList.toggle('is-full', p <= -0.995);
    // Peeked behind the map: keep data but stop polling until reopened (core/live-demand stopEtaNeed; never in the stop view).
    if (stopSession.place)
      stopSession.arrivals.setPaused(stopEtaNeed({ stopOpen: true, mounted: router.mounted, sheetProgress: p }) === 'paused');
    if (wasPeek !== sheet.classList.contains('is-peek')) {
      const cards = $('cards'),
        isPeek = sheet.classList.contains('is-peek');
      if (isPeek) {
        cards.tabIndex = 0;
        cards.setAttribute('aria-label', tr(uiLang(), '左右捲動查看更多到站資訊', 'Swipe sideways for more arrival information'));
      } else {
        cards.removeAttribute('tabindex');
        cards.removeAttribute('aria-label');
      }
      // The side tabs (and the peek switch) are display:none in the other layout. If the focused control
      // is about to be hidden, move focus to the equivalent visible control instead of dropping to <body>.
      const active = document.activeElement;
      if (isPeek && active && $('tabs').contains(active)) focusControl($('peek-switch'), false);
      else if (!isPeek && active === $('peek-switch'))
        focusControl($('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'), false);

      if (router.mounted === 'route' && router.nav.current.kind === 'route') routeList.peekChanged(isPeek, routeFocusCandidate);

      stopView.updatePeekHint();
    }
    updateCompass();
    slideSearchBar(p);
    handle.setAttribute('aria-valuenow', String(p < -0.5 ? -1 : p > 0.5 ? 1 : 0));
    handle.setAttribute(
      'aria-valuetext',
      p < -0.5
        ? tr(uiLang(), '全螢幕', 'Full screen')
        : p > 0.5
          ? tr(uiLang(), '預覽', 'Peek')
          : router.mounted === 'route'
            ? tr(uiLang(), '路線詳情', 'Route details')
            : tr(uiLang(), '站牌詳情', 'Stop details'),
    );
    if (router.mounted === 'route' && router.nav.current.kind === 'route' && routeScreen.cardMotionEpoch === null) {
      const d = detentOf(p),
        atRest = !ctl.isSettling() && !sheetInput.isDragging() && (p <= -0.995 || p >= 0.995 || Math.abs(p) < 0.002);
      if (atRest && !sheet.classList.contains('is-peek')) routeList.settled(ctl.isCameraMoving());
      if (atRest && router.nav.current.kind === 'route') routeCamera.settledAt(d);
    }
  });
  $('savestop').addEventListener('click', saveCurrent);
  // Stop view has no peek: a drag or fling below mid closes the stop into the zero-state sheet, as ✕ does.
  sheetEvents.releaseToPeek.on(() => {
    if (router.mounted !== 'stop' || !stopSession.place) return false;
    stopScreen.closePlace();
    return true;
  });
  $('handle').addEventListener('keydown', e => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      ctl.settle(ctl.p > 0.5 ? 0 : -1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (ctl.p >= -0.5 && router.mounted === 'stop' && stopSession.place)
        stopScreen.closePlace(); // below mid is ✕ in stop view
      else ctl.settle(ctl.p < -0.5 ? 0 : 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      ctl.settle(-1);
    } else if (e.key === 'End') {
      e.preventDefault();
      ctl.settle(router.mounted === 'stop' ? 0 : 1); // mid is stop view's lowest rest
    }
  });
  const sheetInput = bindSheet($('sheet'), ctl, $('cards'), {
    mapActive: () => !!routeScreen.pendingEntry || mapHost.isRouteGestureActive(),
    onClaim: () => {
      cancelCardRouteEntry();
      interruptRouteEase();
      routeList.stopMarkerScroll();
    },
  });
  // ---- Back: shell/back-chain (step 6.3) is the one way into Back: the page's Escape here, the search box's Escape, and system Back (the
  // browser's spare history entry and Android's, installed after boot below). shell/back-handlers is what each press closes, in order.
  const backChain = createBackChain();
  /** System Back, once installed (after boot() is called, as the old block was): until then a transition has no spare entry to re-arm. */
  let systemBack: SystemBack | null = null;
  bindEscape(document, backChain, isImeKey);

  // ---- search: features/search (step 6.3) holds the search box, its results, the bus route keypad and their wiring; the search
  // destination's mount (applySearchFrame) stays here with the map's state.
  void installationIdentity.initialize(); // Local only. App startup and all collection gates stay independent.
  const measurement = createMeasurement();
  const postHogSearchQa = import.meta.env.DEV
    ? createPostHogSearchQa({
        development: true,
        native: isNativeApp(),
        location: () => new URL(location.href),
        bundleVersion: __APP_VERSION__,
        projectToken: import.meta.env.VITE_POSTHOG_QA_PROJECT_TOKEN,
        region: import.meta.env.VITE_POSTHOG_QA_REGION,
      })
    : undefined;
  if (postHogSearchQa) window.addEventListener('pagehide', postHogSearchQa.controls.stop);
  /** Place search's data, shipped in the app and loaded on the first place search (app/place-source.ts). */
  const placeSource = new PlaceSource({ base: PLACES_BASE, changed: () => searchScreen.searchCtl.placesChanged() });
  wireAppFailures({ data, intercity, placeSource, tracker, homeStore }, { fail, failed }); // a held-back OTA bundle is reported as `ota_failed` (reportOta)
  const searchScreen = new SearchScreenController({
    $,
    analytics: postHogSearchQa?.analytics ?? usage ?? measurement.analytics,
    searchIndex,
    uiLang: () => uiLang(),
    settings,
    dataLoaded: () => dataLoaded,
    dataReady,
    regionsLoading: () => schedRegions.loading,
    routeKeyCatalog,
    catIndex,
    placeOf,
    userFix,
    locationService,
    homeStore,
    haptic,
    follow,
    rideSearchActive,
    closeRideSearch,
    searchEscape: focusInput => void backChain.back({ source: 'escape', search: { focusInput } }),
    router,
    goBack,
    flushPendingClose,
    syncCurrentFrame,
    syncScreenState,
    updateNavControls,
    syncBrowserBackArmed: () => syncBrowserBackArmed(),
    snapshotCamera,
    cameraSnapshot,
    focusKeyIn,
    setText,
    ctl,
    adapter: mapHost,
    homeCtl,
    stopSession,
    routeScreen,
    stopScreen,
    stopView,
    places: placeSource,
    metro: { section: q => metroMap.searchSection(q), choose: i => metroMap.searchChoose(i), plan: i => metroMap.searchPlan(i) },
    planToStop: id => withDoors(doors => doors.toStop(id)),
    choosePlace: row => {
      if (row.inArea) return openPlan(placeEndpoint(row));
      // Outside Taipei and New Taipei: no planner (v1), the map goes to the place.
      const live = snapshotCamera();
      const target: CameraSnapshot = { ...live, center: [row.lon, row.lat], zoom: Math.max(live.zoom, 15) };
      void cameraDirector.request(sceneFit('recenter', target, routeMap.ROUTE_FIT_DURATION_MS));
      announce(
        tr(uiLang(), `${row.name}不在規劃範圍，已移到地圖上的位置`, `${row.name} is outside the planning area; the map moved there`),
      );
    },
  });
  const qi = searchScreen.qi,
    res = searchScreen.res,
    keypad = searchScreen.keypad,
    searchCtl = searchScreen.searchCtl;
  // Stalls and unanswered search taps: watched only while analytics is on, so nothing runs for someone who turned sharing off.
  if (telemetry && usage)
    (syncResponsiveness = responsivenessSync({
      analytics: usage,
      on: () => telemetry.state.analytics.on,
      searchInput: qi,
      searchEngaged: () => searchCtl.engaged,
      stallContext: () => {
        const stage = journey?.state.get().stage;
        return {
          screen: router.mounted,
          riding: follow.riding || stage === 'onboard' || stage === 'approaching' ? 'yes' : 'no',
          camera_moving: ctl.isCameraMoving() || mapHost.isCameraBusy() ? 'yes' : 'no',
          catalog: staticCatalog.state.get().status,
        };
      },
    }))();
  // What each Back press closes (shell/back-handlers): registered once search exists; the page's Escape is bound above.
  installBackHandlers(backChain, {
    // The last open one is the topmost (Developer options opens over Settings).
    openDialog: () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.is-leaving)')].pop() ?? null, // a leaving page is already closing
    pendingCardRoute: () => !!pendingCardRoute,
    cancelCardRouteEntry,
    routeLoading: () => !!routeScreen.pendingEntry,
    dismissRouteLoading: () => routeScreen.dismissLoading(),
    mapCard: () => mapCard,
    keypad,
    reportSheet: () => reportSheet,
    rideSearchActive,
    closeRideSearch: () => closeRideSearch(),
    get settingsMenu() {
      return settingsMenu;
    },
    setMenu,
    searchCtl,
    exitSearch: () => searchScreen.exitSearch(),
    pinCard,
    homeRaised,
    home,
    router,
    goBack,
  });

  // ---- route mode: exact route id + one direction, hosted by the existing sheet.
  function defaultDirection(detail: RouteDetail, requested?: Direction): Direction {
    if (requested === 0 || requested === 1) return requested;
    return firstAvailableDirection(detail);
  }
  /** Reserve space for the map controls and live sheet. */
  function routeMapPadding(): { top: number; left: number; right: number; bottomExtra: number } {
    return layoutModel.routeMapPadding();
  }
  /** Stable identity for the route viewport/layout that produced a saved camera. */
  function routeViewportKey(): string {
    return `${innerWidth}x${innerHeight}:${routeSideLandscape() ? 'side' : 'sheet'}:${Math.round(routeMapPadding().top)}`;
  }
  /** Apply the route band (shell/layout's `routeBand`) to the map; the controller adds the live drawer height at the current drag position. */
  function applyRouteMapPadding() {
    ctl.setRoutePadding(router.mounted === 'route' ? layoutModel.routeBand() : null);
  }
  function routeRouteSizes(): { peek: number; main: number; full: number } {
    return { peek: routePeekPx(), main: routeSheetPx(), full: routeFullPx() };
  }
  /** The route screen's measurements for features/route's planning (step 2.5a). */
  function routeLayout(): RouteLayout {
    return {
      width: innerWidth,
      height: innerHeight,
      band: layoutModel.routeBand(),
      sizes: routeRouteSizes(),
      journeyBottom: journeyBottomPx(),
    };
  }
  /** Fit viewport for one detent (features/route): the rendered route band above (`routeBand`), including the real full-sheet band. */
  function routeFitViewport(detent: Detent): RouteViewport {
    return routeLayoutFitViewport(detent, routeLayout());
  }
  /**
   * The truthful live band for a selected/context marker and its pill: below the persistent
   * top chrome, above the live sheet (or left of the side sheet), with the pill/halo space reserved around the point.
   */
  /** Measure a pill even when the focus overlay is currently hidden (display:none), without changing layout. */
  function routePillWidth(el: HTMLElement): number {
    const live = el.getBoundingClientRect().width;
    if (live > 0) return live;
    const clone = el.cloneNode(true) as HTMLElement;
    clone.style.cssText = 'display:block;visibility:hidden;position:absolute;left:-9999px;top:0';
    document.body.appendChild(clone);
    const width = clone.getBoundingClientRect().width;
    clone.remove();
    return width;
  }
  function routeFocusBand(detent: Detent): routeMapCore.RouteFocusBand {
    // A narrow side-sheet map column must fit the complete pill, not just its anchor. Reserve the widest
    // currently known pill on both sides; when none exists yet, the anchor check still runs.
    const pillWidths = [...document.querySelectorAll<HTMLElement>('.rt-pill')].map(routePillWidth).filter(w => w > 0);
    return routeLayoutFocusBand(detent, routeLayout(), routeMap, pillWidths.length ? Math.max(...pillWidths) / 2 + 4 : undefined);
  }
  /** The selected stop when present, otherwise the verified context candidate, for focus visibility decisions. */
  function routeFocusPointFor(
    detail: RouteDetail,
    direction: Direction,
    selectedOccurrence: number | null,
    contextOccurrence: number | null,
  ): StopLocation | null {
    const stops = routeCameraStops(detail, direction);
    const focus = routeMap.limitedBandFocusStop(stops, selectedOccurrence, contextOccurrence);
    return focus?.location ?? null;
  }
  /** Whether the installed camera keeps the whole marker+pill inside the current live band. */
  function routeFocusVisibleFor(camera: CameraSnapshot, point: StopLocation | null, detent: Detent): boolean {
    return routeMap.routeFocusPointVisible(point, camera, routeFitViewport(detent), routeFocusBand(detent));
  }
  function currentArrivalEvidence(frame: RouteFrame) {
    if (frame.selectedOccurrence === null) return null;
    const pattern: PatternKey = `${frame.routeId}:${frame.direction}`;
    const stop = catIndex().sequences[pattern]?.[frame.selectedOccurrence];
    if (!stop?.locationId || stop.stopId !== frame.selectedStopId) return null;
    const live = routeArrivals.current(frame)?.arrivals;
    const eta = live
      ? timedArrivalEvidence(live.byOccurrence[frame.selectedOccurrence], live.sourceUpdatedAt)
      : frame.entryArrival &&
          frame.entryArrival.pattern === pattern &&
          frame.entryArrival.stopId === stop.stopId &&
          frame.entryArrival.locationId === stop.locationId
        ? frame.entryArrival.eta
        : null;
    return eta ? { pattern, locationId: stop.locationId, stopId: stop.stopId, eta } : null;
  }
  /** The bus the selected stop's estimate most likely means, judged on the same timeline and drawn positions as the route markers. */
  function currentNextBus(frame: RouteFrame) {
    const occurrence = frame.selectedOccurrence;
    if (occurrence === null) return null;
    return fleet.nextBusToStop({
      pattern: `${frame.routeId}:${frame.direction}`,
      occurrence,
      eta: currentArrivalEvidence(frame)?.eta ?? null,
      delayMs: tune.busDelay! * 1000,
      horizonMs: LIVE_VIEW.guessAheadMs,
      drawn: vehicle => mapHost.buses?.displayPosition(vehicle) ?? null,
    });
  }
  function routeNextBusText(frame: RouteFrame) {
    const next = currentNextBus(frame)?.next;
    if (!next) return '';
    const src = frame.routeId.split(':', 1)[0] as SourceId,
      pr = fleet.predictor;
    const crowd = crowdingOf(
      crowding?.snapshot ?? null,
      { vehicle: next.vehicle, routeId: frame.routeId, direction: frame.direction },
      Date.now(),
      pr && pr.clockStatus(src).offsetMs !== null ? pr.sourceNow(src) : null,
    );
    return nextBusText(next, uiLang(), crowd ? crowdingText(crowd, uiLang()) : '');
  }
  /** Highlight the next bus to the selected stop and say how far off it is (features/follow; it also decides a suspended ride's resume). */
  function refreshRouteBusHighlight() {
    follow.highlight();
    // Reported crowding (Taipei): polled only while the route view is open, at core/crowding's period.
    crowding?.want(crowdingNeed({ route: router.mounted === 'route' ? route : null, riding: follow.riding, fleetReady: fleet.ready }));
  }

  // ---- follow-a-bus view: features/follow (step 2.4b) owns the ride, the follow FAB's bus and a ride suspended by leaving its route. Here:
  // the page's events wired to it.
  // a touch, wheel or key on the route view before the resume is decided keeps the view the rider is using (Back's own tap or Escape lands
  // before the mount, while the memo is only held)
  for (const ev of ['pointerdown', 'wheel', 'keydown'])
    document.addEventListener(ev, () => follow.noteInput(), { capture: true, passive: true });

  // ---- search while riding: 🔍 opens an opaque full-screen panel over the ride (features/follow/search-panel, step 2.4b). The panel is not
  // a history frame: Back, Escape and Cancel close it before anything else.
  function rideSearchActive() {
    return rideSearch.active();
  }
  function closeRideSearch(back = true) {
    rideSearch.close(back);
  }
  window.visualViewport?.addEventListener('resize', () => searchScreen.fitResults());
  window.visualViewport?.addEventListener('scroll', () => searchScreen.fitResults());
  $('ride-search').addEventListener('click', () => rideSearch.open());
  $('ride-search-cancel').addEventListener('click', () => closeRideSearch());
  // Done on the iOS keyboard bar: with text the keyboard drops and the results stay; with none it is a cancel.
  qi.addEventListener('blur', e => {
    if (keypad.holdsFocus(e)) return; // the keypad switching keyboards or taking focus to a key is not leaving search
    if (rideSearchActive() && !qi.value.trim()) closeRideSearch();
  });
  // Dragging the results dismisses the keyboard, as iOS lists do.
  res.addEventListener(
    'touchmove',
    () => {
      if (rideSearchActive() && document.activeElement === qi) qi.blur();
    },
    { passive: true },
  );
  $('ride-fab').addEventListener('click', () => follow.fabTap());

  /** The camera an arrival entry wants now: the stop with its next bus, or the whole route while there is none to show. */
  function arrivalCameraPlan(frame: RouteFrame, detail: RouteDetail, detent: Detent) {
    const occurrence = frame.selectedOccurrence;
    if (occurrence === null) return null;
    const stop = detail.directions[frame.direction].stops[occurrence]?.location;
    if (!stop) return null;
    const result = currentNextBus(frame);
    if (!result?.next) {
      const whole = routeCameraPlan(
        detail,
        frame.direction,
        routeContextMatch(frame, detail, frame.direction).occurrence,
        detent,
        true,
        occurrence,
        frame.camera,
      );
      return { camera: whole.camera, key: '', result, fitState: whole.fitState };
    }
    const f = userFix();
    const user = userFixUsable(f, Date.now()) ? f : null;
    const camera = routeMap.fitArrivalRouteCamera(stop, [result.next], user, routeFitViewport(detent), routeFocusBand(detent));
    // A band too small for the stop and its bus (full sheet) has no honest arrival frame.
    return camera ? { camera, key: result.next.vehicle as string, result, fitState: 'full' as const } : null;
  }
  /** Show the stop's pill if it fits in the camera about to be applied. */
  function showArrivalFocus(frame: RouteFrame, detail: RouteDetail, camera: CameraSnapshot, detent: Detent) {
    const focus = routeFocusPointFor(
      detail,
      frame.direction,
      frame.selectedOccurrence,
      routeContextOccurrence(frame, detail, frame.direction),
    );
    mapIntent.writeRoute({ focusVisible: routeFocusVisibleFor(camera, focus, detent) });
  }
  /** Use the same fresh displayed sequence for the map, camera and list occurrence indices. */
  function routeCameraStops(detail: RouteDetail, direction: Direction) {
    return routeMap.routeMapStops(detail.directions[direction].stops, catIndex().locations);
  }
  /** The route camera for one detent (features/route's `planRouteCamera`, over the mutable `routeMap` so flows can fault-inject it). */
  function routeCameraPlan(
    detail: RouteDetail,
    direction: Direction,
    contextOccurrence: number | null,
    detent: Detent,
    forceWhole = false,
    selectedOccurrence: number | null = null,
    baseCamera: CameraSnapshot | null = null,
  ): RouteCameraPlan {
    return planRouteCamera(
      {
        stops: routeCameraStops(detail, direction),
        viewport: routeFitViewport(detent),
        band: () => routeFocusBand(detent),
        current: () => baseCamera ?? snapshotCamera(),
        contextOccurrence,
        selectedOccurrence,
        forceWhole,
        compact: innerHeight <= 700,
      },
      routeMap,
      (message, e) => console.warn(message, e),
    );
  }
  function routeInputActive() {
    return mapHost.isRouteGestureActive() || sheetInput.isDragging();
  }
  function installRouteSync(result: RouteSyncResult, reason = 'route input') {
    if (route?.cameraIntent === 'arrival' && result.state.cameraIntent !== 'arrival') routeCamera.endArrival(reason);
    router.patch('route', () => result.state);
    if (result.cameraCmd?.kind === 'cancel') cameraDirector.stop('scene');
  }
  function interruptRouteEase() {
    if (!route || router.mounted !== 'route' || !ctl.isCameraMoving()) return;
    const camera = snapshotCamera();
    ctl.stop = camera;
    ctl.free = camera;
    installRouteSync(routeSync(route, { kind: 'contact', camera, cameraMoving: true }));
    routeCamera.setPartial(false);
  }
  function updateRouteCurrentFocus(detail: RouteDetail, detent = detentOf(ctl.p)) {
    if (!route) return;
    const context = routeContextOccurrence(route, detail, route.direction);
    const focus = routeFocusPointFor(detail, route.direction, route.selectedOccurrence, context);
    mapIntent.writeRoute({ focusVisible: routeFocusVisibleFor(snapshotCamera(), focus, detent) });
  }
  function selectRouteMarker(occurrence: number | string, locationId?: string) {
    if (!route || router.mounted !== 'route') {
      // Older callers can still pass a location rather than a numbered route occurrence.
      if (typeof occurrence === 'string') {
        const p = placeAt(occurrence);
        if (p) stopScreen.selectPlace(p.id, occurrence);
      }
      return;
    }
    const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
    if (!detail) return;
    const stops = detail.directions[route.direction].stops;
    const stop =
      typeof occurrence === 'number'
        ? stops.find(s => s.occurrence === occurrence && (locationId === undefined || s.locationId === locationId))
        : stops.find(s => s.locationId === occurrence);
    if (!stop) return;
    interruptRouteEase();
    clearRoutePlacePrompt();
    routeList.cancelPending(true);
    const detent = detentOf(ctl.p);
    const sync = routeSync(
      { ...route, detent, listScrollTop: routeList.liveScroll() ?? route.listScrollTop },
      {
        kind: 'marker',
        stop,
        stops,
        context: routeContextOccurrence(route, detail, route.direction),
        reduced: ctl.reduced,
      },
    );
    installRouteSync(sync);
    drawRoute(detail, sync.state.direction);
    renderRouteSheet(sync.state, detail);
    const active = document.activeElement;
    if (active instanceof HTMLElement && routeList.list()?.contains(active)) {
      focusControl($('route-sheet').querySelector<HTMLElement>('#rd-title'), false);
    }
    updateRouteCurrentFocus(detail, sync.state.detent);
    // A peek tap keeps the hidden list still but retains its reveal in state. Park it in the same
    // queue as a direct reveal: the settled non-peek hook consumes it and any list interaction
    // cancels it through routeList.cancelPending().
    routeList.markerReveal = sync.scrollCmd ?? sync.state.pendingReveal;
    if (detent !== sync.state.detent || ctl.isSettling()) {
      routeCamera.detent = sync.state.detent; // a marker-driven detent does not trigger an automatic fit
      ctl.settle(progressOf(sync.state.detent));
    } else routeList.revealMarker();
  }
  function clearRoutePlacePrompt() {
    clearTimeout(routePlacePromptTimer);
    routePlacePrompt = null;
    const t = $('route-place-toast');
    if (!t.hidden) playLeave(t, () => (t.hidden = !routePlacePrompt));
  }
  function updateRoutePlacePrompt() {
    if (!route || !routePlacePrompt) return;
    const source = catIndex().routes[route.routeId];
    const label = source ? routeNameText(uiLang(), source.name, source.nameEn) : route.routeId;
    $('route-place-text').textContent = tr(uiLang(), `這站不在 ${label} 路線上`, `This stop is not on route ${label}`);
    $('route-place-open').textContent = tr(uiLang(), '開啟站牌', 'Open stop');
  }
  function showRoutePlacePrompt(id: string) {
    clearRoutePlacePrompt();
    routePlacePrompt = id;
    cancelLeave($('route-place-toast'));
    $('route-place-toast').hidden = false;
    updateRoutePlacePrompt();
    routePlacePromptTimer = window.setTimeout(clearRoutePlacePrompt, 6000);
  }
  /** Explicit selection is a camera request: centre it only when it is outside the live 48 px visible margin. */
  function applySelectedRouteCamera(detail: RouteDetail, direction: Direction, occurrence: number, move: boolean) {
    if (!route || router.nav.current.kind !== 'route') return;
    const stop = detail.directions[direction].stops.find(s => s.occurrence === occurrence && !!s.location);
    if (!stop?.location) {
      updateRouteCurrentFocus(detail);
      return;
    }
    try {
      const detent = detentOf(ctl.p);
      const viewport = routeFitViewport(detent);
      const current = router.nav.current.camera;
      const point = { lon: stop.location.lon, lat: stop.location.lat },
        band = routeFocusBand(detent);
      const placed = move
        ? routeMap.focusRouteCamera({ point, current, viewport, band, recenter: true })
        : { camera: current, visible: routeMap.routeFocusPointVisible(point, current, viewport, band) };
      // The explicit selected-stop frame is zoomed in; it never represents a min-zoom auto-fit.
      routeCamera.setPartial(false);
      mapIntent.writeRoute({ focusVisible: placed.visible });
      router.patch('route', f => ({
        ...f,
        // With no honest band keep the existing camera and stop claiming a selected frame; the list
        // selection and its occurrence remain truthful and the overlay is hidden above.
        camera: placed.visible ? placed.camera : current,
        viewportKey: routeViewportKey(),
        selectedCamera: placed.visible,
      }));
      if (!move || !placed.visible) return;
      const live = snapshotCamera();
      // An explicit request can be a small move at high zoom; the stale-navigation tolerance is too broad.
      if (
        Math.abs(live.center[0] - placed.camera.center[0]) > 1e-7 ||
        Math.abs(live.center[1] - placed.camera.center[1]) > 1e-7 ||
        live.zoom !== placed.camera.zoom ||
        live.bearing !== placed.camera.bearing
      ) {
        void cameraDirector.request(sceneFit('selection', placed.camera, routeMap.ROUTE_FIT_DURATION_MS));
      }
    } catch (e) {
      console.warn('[tpbus] selected route camera skipped:', e);
    }
  }
  function updateRouteLabels() {
    const f = route;
    if (!f) return;
    const detail = buildRouteDetail(catIndex(), f.routeId, uiLang());
    const d = detail?.directions[f.direction];
    const routeName = detail?.name ?? f.routeId;
    const direction = d ? tr(uiLang(), d.direction === 0 ? '去程' : '返程', d.direction === 0 ? 'Outbound' : 'Inbound') : null;
    const destination = d?.destination ? formatDestination(d.destination, uiLang()) : null;
    const label = destination
      ? tr(uiLang(), `${routeName} ${destination} 路線`, `${routeName} ${destination} route`)
      : tr(uiLang(), `${routeName} ${direction ?? ''} 路線`, `${routeName} ${direction ?? ''} route`)
          .replace(/\s+/g, ' ')
          .trim();
    $('sheet').setAttribute('aria-label', label);
  }
  function updateRouteBackLabel() {
    const button = $('route-sheet').querySelector<HTMLButtonElement>('.rd-back');
    if (!button || router.mounted !== 'route') return;
    const previous = router.nav.stack.at(-1);
    let target = tr(uiLang(), '地圖', 'Map');
    if (previous?.kind === 'search') target = tr(uiLang(), '搜尋', 'Search');
    else if (previous?.kind === 'route') {
      const item = catIndex().routes[previous.routeId];
      target = routeNameText(uiLang(), item?.name ?? tr(uiLang(), '路線', 'Route'), item?.nameEn);
    } else if (previous?.kind === 'stop') {
      const item = tappedPlace(previous.placeId, previous.locationId);
      target = nameFor(uiLang(), item?.name ?? tr(uiLang(), '站牌', 'Stop'), item?.nameEn);
    } else if (previous?.kind === 'plan') target = tr(uiLang(), '路線規劃', 'Trip plan');
    const label = tr(uiLang(), `返回 ${target}`, `Back to ${target}`);
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  function updateNavControls() {
    const stopBack = $<HTMLButtonElement>('stopback');
    if (router.mounted === 'stop') {
      const previous = router.nav.stack[router.nav.stack.length - 1];
      if (previous && (previous.kind === 'route' || previous.kind === 'search' || previous.kind === 'stop')) {
        const route = previous.kind === 'route' ? catIndex()?.routes[previous.routeId] : undefined;
        const before = previous.kind === 'stop' ? tappedPlace(previous.placeId, previous.locationId) : undefined;
        const label =
          previous.kind === 'route'
            ? routeNameText(uiLang(), route?.name ?? tr(uiLang(), '路線', 'Route'), route?.nameEn)
            : previous.kind === 'stop'
              ? nameFor(uiLang(), before?.name ?? tr(uiLang(), '站牌', 'Stop'), before?.nameEn)
              : tr(uiLang(), '搜尋', 'Search');
        stopBack.hidden = false;
        stopBack.textContent = '‹';
        stopBack.title = tr(uiLang(), `返回 ${label}`, `Back to ${label}`);
        stopBack.setAttribute('aria-label', tr(uiLang(), `返回 ${label}`, `Back to ${label}`));
      } else stopBack.hidden = true;
    } else stopBack.hidden = true;
    updateRouteBackLabel();
    updateRouteRecenter();
  }
  function connectionChanged() {
    const d = { arrivals: arrivalsService, routeArrivals, stopArrivals: stopSession.arrivals, home, regions: schedRegions };
    connectionChangedFor(navigator.onLine, d);
  }
  for (const e of ['online', 'offline']) window.addEventListener(e, connectionChanged);

  function repaintRouteArrivals() {
    routeArrivals.repaint();
  }
  function renderRouteSheet(frame: RouteFrame, detail: RouteDetail, preserveLiveScroll = false, tick = false) {
    work('route_sheet', () => renderRouteSheetNow(frame, detail, preserveLiveScroll, tick));
  }
  function renderRouteSheetNow(frame: RouteFrame, detail: RouteDetail, preserveLiveScroll: boolean, tick: boolean) {
    shownNextBusText = routeNextBusText(frame);
    const scope = $('route-sheet'),
      snap = snapshotFocus(scope);
    const previous = scope.querySelector<HTMLElement>('.rd-panel');
    const sameRoute = previous?.dataset.routeId === frame.routeId && Number(previous.dataset.direction) === frame.direction;
    // A fresh destination must use the new frame even when the closed sheet's hidden DOM still holds the
    // previous route and offset. Only an in-place rerender of the mounted route may keep the live scroll.
    const liveScroll = preserveLiveScroll && sameRoute ? routeList.liveScroll() : undefined;
    const keepInfoOpen = preserveLiveScroll && sameRoute && scope.querySelector<HTMLDetailsElement>('[data-route-info]')?.open;
    const keepAlertsOpen = preserveLiveScroll && sameRoute && scope.querySelector<HTMLDetailsElement>('.rd-alerts')?.open;
    const alerts =
      wantAlerts()?.onRoute(
        frame.routeId,
        frame.direction,
        (detail.directions[frame.direction]?.stops ?? []).map(s => s.stopId),
        Date.now(),
        uiLang(),
      ) ?? NO_ALERTS;
    const match = routeContextMatch(frame, detail, frame.direction);
    const arrivals = routeArrivals.current(frame);
    if (frame === route) updateRouteRecenter(); // reads the viewport: before the sheet's writes, so it forces no layout
    const html = renderRouteSheetHtml(
      detail,
      {
        direction: frame.direction,
        contextOccurrence: match.kind === 'same' ? match.occurrence : null,
        directionMatch: match,
        selectedOccurrence: frame.selectedOccurrence,
        selectedExpanded: frame.selectedExpanded === true,
        nextBus: shownNextBusText,
        reportEnabled: !!reportSheet,
        favoriteLocationIds: homeStore.favorites(),
        arrivalPhase: navigator.onLine ? (arrivals?.phase ?? (routeScreen.cardMotionEpoch !== null ? 'loading' : undefined)) : 'offline',
        retryAt: arrivals?.retryAt,
        deviceClock: deviceClock.estimate(),
        alerts,
      },
      arrivals?.arrivals ?? null,
      uiLang(),
    );
    const patched = patchRouteSheet(scope, tick && liveScroll !== undefined, html); // a tick: same rows patched, timetable and fares kept
    presentRideRoute(frame, detail);
    mountTimetable(scope, detail, patched);
    if (keepInfoOpen) scope.querySelector('[data-route-info]')?.setAttribute('open', '');
    if (!patched) mountFares(scope, detail);
    if (keepAlertsOpen) scope.querySelector('.rd-alerts')?.setAttribute('open', '');
    updateRouteLabels();
    updateRouteBackLabel();
    const list = routeList.list();
    if (list && !patched) {
      routeArrivals.noteProgrammaticScroll();
      list.scrollTop = liveScroll ?? frame.listScrollTop;
      list.toggleAttribute('data-at-top', list.scrollTop <= 0);
    }
    if (preserveLiveScroll && $('sheet').classList.contains('is-peek') && frame.listScrollTop > 0 && !routeList.restoreAtExpand) {
      // A hidden list can lose its DOM scroll during an in-place peek rerender. Keep the frame offset and
      // schedule one event-driven restore for the first settled non-peek frame.
      routeList.restoreAtExpand = { epoch: router.epoch, routeId: frame.routeId, key: null, scrollTop: frame.listScrollTop };
    }
    if (snap) restoreFocus(scope, snap, () => scope.querySelector<HTMLElement>('#rd-title'), true);
    else if (scope.contains(document.activeElement)) {
      // A row mutation re-renders synchronously; keep focus on the same logical control instead of BODY.
      focusControl(scope.querySelector<HTMLElement>('#rd-title'), false);
    }
  }
  /** The journey bar's tap: the ride's route at its get-off stop, opened and expanded like a tapped row. */
  /** A journey to show once the stop data is in (a notification tap on a cold launch arrives before it). */
  let pendingJourneyOpen: { routeId: string; direction: Direction; occurrence: number } | null = null;
  function openJourneyRoute(routeId: string, direction: Direction, occurrence: number) {
    if (!routeScreen.entryReady) {
      pendingJourneyOpen = { routeId, direction, occurrence };
      return;
    }
    launch.stop();
    const here = router.nav.current.kind === 'route' && route?.routeId === routeId && route.direction === direction;
    if (!here) {
      if (router.nav.current.kind === 'route' && route?.routeId === routeId) routeScreen.switchDirection(direction, occurrence);
      else routeScreen.open(routeId, direction);
    }
    if (router.nav.current.kind !== 'route' || route?.routeId !== routeId || route.direction !== direction) return;
    if (route.selectedOccurrence === occurrence && route.selectedExpanded) {
      routeList.scrollOccurrenceIntoView(occurrence);
      return;
    }
    $('route-sheet').querySelector<HTMLButtonElement>(`.rd-stop[data-occurrence="${occurrence}"]`)?.click();
    // A tap selects a row the rider can already see; this selection comes from the bar or a notification, so bring the row into the
    // list once the opening sheet has laid out (a long route opens at its first stop).
    requestAnimationFrame(() => requestAnimationFrame(() => routeList.scrollOccurrenceIntoView(occurrence)));
  }
  function presentRideRoute(frame: RouteFrame, detail: RouteDetail) {
    rideReminder?.route({
      scope: $('route-sheet'),
      detail,
      direction: frame.direction,
      selected: frame.selectedOccurrence,
      expanded: frame.selectedExpanded,
      context: routeContextOccurrence(frame, detail, frame.direction),
      patterns: routeRoadBundle?.patterns,
    });
  }
  function renderMissingRouteSheet(frame: RouteFrame) {
    routeList.clearParked();
    const scope = $('route-sheet'),
      snap = snapshotFocus(scope);
    scope.innerHTML = `<div class="rd-panel"><div class="rd-head">${renderRouteBackButton(uiLang())}<div><h2 id="rd-title" tabindex="-1">${esc(frame.routeId)}</h2><p class="rd-sub">${esc(tr(uiLang(), '這條路線目前不在資料中', 'This route is no longer in the data'))}</p></div></div></div>`;
    updateRouteLabels();
    updateRouteBackLabel();
    if (snap) restoreFocus(scope, snap, () => scope.querySelector<HTMLElement>('#rd-title'), true);
  }
  function routeContextMatch(frame: RouteFrame, detail: RouteDetail, direction: Direction) {
    const place = frame.contextLocationId ? placeAt(frame.contextLocationId) : undefined;
    return routeDirectionContext(catIndex(), place ? [place] : [], detail, direction, {
      direction: frame.contextDirection ?? frame.direction,
      locationId: frame.contextLocationId,
      stopId: frame.contextStopId,
    });
  }
  /** Only exact boarding-location identity earns "your stop" styling and the before-context split. */
  function routeContextOccurrence(frame: RouteFrame | null, detail: RouteDetail, direction: Direction): number | null {
    if (frame?.routeId !== detail.routeId || frame.direction !== direction) return null;
    const match = routeContextMatch(frame, detail, direction);
    return match.kind === 'same' ? match.occurrence : null;
  }
  /** Occurrence-aware input for the pure overlay builder. Identity, not just the physical location id, reaches the map. */
  function routeOverlayInput(detail: RouteDetail, direction: Direction, frame: RouteFrame | null = route) {
    const { stops, loop } = detail.directions[direction];
    const contextOccurrence = routeContextOccurrence(frame, detail, direction);
    return {
      sequence: stops,
      roadPattern: routeRoadBundle?.patterns[`${detail.routeId}:${direction}`],
      roadPatternKey: `${detail.routeId}:${direction}`,
      rideDestinationOccurrence: journey?.destination(detail, direction),
      sequenceMayMixBranches: detail.variants.length > 1,
      locations: catIndex().locations,
      direction,
      contextOccurrence,
      contextStopId: contextOccurrence === null ? null : (stops[contextOccurrence]?.stopId ?? null),
      selectedOccurrence: frame?.routeId === detail.routeId && frame.direction === direction ? frame.selectedOccurrence : null,
      loop: loop && {
        direction: loop.direction,
        sequence: detail.directions[loop.direction].stops,
        count: loop.stops.length,
        roadPattern: routeRoadBundle?.patterns[`${detail.routeId}:${loop.direction}`],
        roadPatternKey: `${detail.routeId}:${loop.direction}`,
      },
    };
  }
  function drawRoute(detail: RouteDetail, direction: Direction, frame: RouteFrame | null = route) {
    const d = detail.directions[direction];
    // Clear first when the selected direction has no sequence: an old line must never survive a direction change.
    // Route mode owns its camera, so the mapHost only draws the occurrence-aware overlay here.
    const overlay = d.available ? routeOverlayInput(detail, direction, frame) : null;
    mapReminderDestination = overlay?.rideDestinationOccurrence;
    mapIntent.writeRoute({ overlay });
    if (d.available && routeScreen.cardMotionEpoch === null) {
      needRoadShapes([detail.routeId.split(':', 1)[0]!]);
      syncSignalRoute(detail.routeId, direction);
    }
    refreshRouteBusHighlight();
  }
  /** Signal heads emphasise the approaches along the route's road-following shape. */
  function syncSignalRoute(routeId: string, direction: Direction) {
    const layer = mapHost.signals;
    if (!layer?.isRequested) return;
    const key = `${routeId}:${direction}`;
    if (!catIndex()?.sequences[key]?.length) {
      layer.wantRoute(null);
      return;
    }
    if (layer.routeWant === key) return;
    layer.wantRoute(key);
    void geo.cityShapes(routeId.split(':')[0]!).then(b => {
      if (layer.routeWant !== key) return;
      if (!b) {
        layer.wantRoute(null);
        return;
      }
      const seq = catIndex()?.sequences[key],
        pattern = b.patterns[key];
      const points = pattern && seq && fitsStops(pattern, seq) ? decodePattern(pattern).pts : [];
      layer.setRoute(points.length >= 2 ? [points.map(p => [p.lon, p.lat])] : null, key);
    });
  }
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  async function afterPaintAndIdle() {
    await nextFrame();
    await nextFrame();
    await new Promise<void>(resolve => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 80 });
      else setTimeout(resolve, 0);
    });
  }
  /** Kept for the existing test hook: leaving route mode deliberately exits to the free map. */
  function clearRoute() {
    if (router.mounted === 'route' || router.nav.current.kind === 'route' || route) routeScreen.closeToMap();
  }
  /** Open the selected/context occurrence as a normal stop destination, keeping the route frame for Back. */
  function openRouteOccurrence(occurrence: number) {
    if (!route || router.nav.current.kind !== 'route') return;
    const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
    if (!detail) return;
    const stop = detail.directions[route.direction].stops.find(s => s.occurrence === occurrence);
    const lid = stop?.locationId;
    if (!stop || !stop.location || !lid) {
      toast(tr(uiLang(), '來源沒有這個站位的上車地點', 'The source did not provide a boarding location for this stop'));
      return;
    }
    const p = placeAt(lid);
    if (!p) {
      toast(tr(uiLang(), '找不到這個站位的上車地點', 'Could not find this boarding side'));
      return;
    }
    const liveScroll = routeList.liveScroll();
    router.patch('route', f => ({
      ...f,
      selectedOccurrence: occurrence,
      selectedStopId: stop.stopId || null,
      selectedExpanded: true,
      listScrollTop: liveScroll ?? f.listScrollTop,
      focusKey: `rd:stop:${stop.stopId}:${occurrence}`,
    }));
    // The peek list row is hidden, so the pinned Open button owns browser focus. Drop that transient
    // action focus before selectPlace's syncCurrentFrame snapshot; the route frame keeps the row key.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('#route-sheet')) active.blur();
    stopScreen.selectPlace(p.id, lid);
    stopView.focusStopSide();
  }

  $('route-sheet').addEventListener('click', e => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!btn || btn.disabled) return;
    if (routeScreen.pendingEntry) {
      if (btn.classList.contains('rd-back')) routeScreen.dismissLoading();
      return;
    }
    if (mapHost.isRouteGestureActive() && e.detail !== 0) return;
    if (btn.classList.contains('rd-back')) {
      goBack();
      return;
    }
    if (btn.classList.contains('rd-arrival-retry')) {
      routeArrivals.retry();
      return;
    }
    if (btn.matches('.rd-dir, .rd-dir-alternative')) {
      const d = Number(btn.dataset.dir);
      if (d === 0 || d === 1) routeScreen.switchDirection(d);
      return;
    }
    if (btn.classList.contains('rd-loop-stop')) {
      // A stop on the loop after the last stop belongs to the other direction's sequence: open that direction there.
      const d = Number(btn.dataset.loopDir),
        occurrence = Number(btn.dataset.loopOcc);
      if ((d === 0 || d === 1) && Number.isInteger(occurrence)) routeScreen.switchDirection(d, occurrence);
      return;
    }
    if (btn.classList.contains('rd-detent')) {
      const target = btn.dataset.detentTarget;
      ctl.settle(target === 'full' ? -1 : target === 'peek' ? 1 : 0);
      return;
    }
    if (btn.classList.contains('rd-open')) {
      openRouteOccurrence(Number(btn.dataset.occurrence));
      return;
    }
    if (btn.classList.contains('rd-home')) {
      const lid = btn.dataset.homeLocationId;
      if (!lid || !route) return;
      const saved = homeStore.toggleFavorite(lid); // toggles exactly one favourite; other saved stops survive
      const loc = catIndex().locations[lid];
      toast(
        tr(uiLang(), saved ? '已加星號' : '已移除星號', saved ? 'Starred' : 'Star removed') +
          (loc ? tr(uiLang(), '：', ': ') + nameFor(uiLang(), loc.name, loc.nameEn) : ''),
      );
      const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
      if (detail) renderRouteSheet(route, detail, true);
      return;
    }
    if (btn.classList.contains('rd-stop')) {
      if (!route || router.nav.current.kind !== 'route') return;
      const occurrence = Number(btn.dataset.occurrence);
      if (!Number.isFinite(occurrence)) return;
      const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
      const stop = detail?.directions[route.direction].stops.find(s => s.occurrence === occurrence);
      if (!detail || !stop || mapHost.isRouteGestureActive()) return;
      clearRoutePlacePrompt();
      routeList.cancelPending(true);
      interruptRouteEase();
      const camera = snapshotCamera(),
        detent = detentOf(ctl.p);
      const offscreen = !!stop.location && !routeMap.routePointInSelectedMargin(stop.location, camera, routeFitViewport(detent));
      const sync = routeSync(route, { kind: 'row', stop, camera, offscreen, listScrollTop: routeList.liveScroll() ?? route.listScrollTop });
      installRouteSync(sync);
      drawRoute(detail, route.direction, route);
      renderRouteSheet(route, detail, true);
      const list = routeList.list();
      const reminderAction = list?.querySelector('.rd-li.sel .rr-bell-slot');
      if (list && reminderAction) {
        const hiddenHeight = reminderAction.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
        if (hiddenHeight > 0) routeList.moveList(() => (list.scrollTop += hiddenHeight + 4));
      }
      applySelectedRouteCamera(detail, route.direction, occurrence, sync.cameraCmd?.kind === 'selected');
    }
  });
  $('route-sheet').addEventListener(
    'scroll',
    e => {
      const el = e.target as HTMLElement | null;
      if (router.nav.current.kind !== 'route' || !el || !el.classList?.contains('rd-stops')) return;
      routeArrivals.noteListScroll();
      const scroll = routeList.liveScroll();
      if (scroll === undefined) return;
      routeList.syncScroll(scroll);
    },
    true,
  );
  for (const type of ['pointerdown', 'touchstart', 'wheel'] as const) {
    $('route-sheet').addEventListener(
      type,
      e => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('.rd-stops')) {
          routeArrivals.noteListActivity();
          routeList.cancelPending();
          if (type === 'wheel' && !mapHost.isRouteGestureActive()) interruptRouteEase();
        }
      },
      { capture: true, passive: true },
    );
  }
  $('route-sheet').addEventListener('keydown', e => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.rd-stops')) {
      routeArrivals.noteListActivity();
      routeList.cancelPending();
    }
  });
  $('route-recenter').addEventListener('click', () => routeScreen.recenter());
  $('route-place-open').addEventListener('focus', () => {
    clearTimeout(routePlacePromptTimer);
  });
  $('route-place-open').addEventListener('click', () => {
    if (router.mounted !== 'route' || !routePlacePrompt) return;
    const id = routePlacePrompt;
    clearRoutePlacePrompt();
    stopScreen.selectPlace(id);
    stopView.focusStopSide();
  });
  $('stopback').addEventListener('click', () => goBack());
  function paintCardRouteLoading() {
    const content = $('card-content');
    for (const previous of content.querySelectorAll('button.bus[aria-busy="true"]')) previous.removeAttribute('aria-busy');
    const key = pendingCardRoute?.focusKey;
    if (key) byFocusKey(content, key)?.setAttribute('aria-busy', 'true');
  }
  function cancelCardRouteEntry() {
    if (!pendingCardRoute) return;
    pendingCardRoute = null;
    paintCardRouteLoading();
  }
  async function openRouteFromCard(card: HTMLButtonElement) {
    if (!stopSession.place || router.mounted !== 'stop' || (pendingCardRoute && pendingCardRoute.focusKey === card.dataset.focusKey))
      return;
    const routeId = card.dataset.routeId!;
    const d = Number(card.dataset.direction);
    const request = { focusKey: card.dataset.focusKey, epoch: router.epoch, placeId: stopSession.place.id, locationId: stopSession.selLoc };
    const entry: RouteEntry = {
      contextLocationId: card.dataset.locationId ?? null,
      contextStopId: card.dataset.stopId ?? null,
      focusArrivalBus: card.hasAttribute('data-bus-arrival'),
      source: 'card',
      focusKey: request.focusKey,
    };
    pendingCardRoute = request;
    paintCardRouteLoading();
    const active = () =>
      pendingCardRoute === request &&
      router.epoch === request.epoch &&
      router.mounted === 'stop' &&
      stopSession.place?.id === request.placeId &&
      stopSession.selLoc === request.locationId;
    await afterPaintAndIdle();
    if (!active()) return;
    // Road geometry is bundled but may be slow to read. The stop sequence remains usable without it.
    const city = routeId.split(':', 1)[0]!;
    needRoadShapes([city], false);
    await new Promise<void>(resolve => {
      const timeout = setTimeout(resolve, 450);
      void geo.cityShapes(city).then(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
    await afterPaintAndIdle();
    if (!active()) return;
    cancelCardRouteEntry();
    routeScreen.open(routeId, d === 0 || d === 1 ? d : undefined, entry, true);
  }
  $('card-content').addEventListener('click', e => {
    const card = (e.target as HTMLElement).closest<HTMLButtonElement>('button.bus[data-route-id]');
    if (!card) return;
    void openRouteFromCard(card);
  });
  $('locate').addEventListener('click', () => {
    if (router.mounted === 'search') goBack(); // what a tap outside the search bar does (the pointerdown handler leaves ◎ to do it here)
    const onRoute = router.mounted === 'route';
    // Location gone while centred or in 3D (revoked): there is nothing to follow, so the tap asks for it again like a free ◎.
    if (mapMode !== 'free' && locateAvailability() !== 'ok') setMapMode('free');
    const tap = locateTap(mapMode, onRoute); // core/location/locate-cycle
    if (tap.kind === 'nearby') {
      // On a route the tap hands the camera to you like a pan: leave centred/3D follow so the next fix does not pull it back.
      if (onRoute && mapMode !== 'free') setMapMode('free');
      locateNearby();
      return;
    }
    settings.set('map3d', tap.map3d);
    setMapMode(tap.mode);
    applyUserCamera(CAMERA_MS.standard);
    announce(tr(uiLang(), ...tap.announce));
  });

  // ---- ⋯ menu on the search bar (Settings with its Developer options, and About)
  const menuBtn = $<HTMLButtonElement>('menubtn');
  /** The ⋯ menu and its switches (features/settings, step 2.1c); `mountMenu` and `mountToggles` add their listeners below. */
  const settingsMenu = new SettingsMenu({
    el: id => $(id),
    doc: document,
    settings,
    closeTransient: () => searchCtl.closeTransient(),
    syncBrowserBackArmed: () => syncBrowserBackArmed(),
    focusQuietly: el => focusQuietly(el),
    hasReport: () => !!reportSheet,
    frame: f => requestAnimationFrame(f),
  });
  /** Open or close the ⋯ menu; closing with `focusBtn` returns focus to ⋯. */
  function setMenu(open: boolean, focusBtn = false) {
    settingsMenu.set(open, focusBtn);
  }
  const reportEndpoint = supportEndpoint(import.meta.env.VITE_REPORT_ENDPOINT, import.meta.env.VITE_REPORT_CHANNEL);
  const reportPrivacy = supportPrivacyUrl(import.meta.env.VITE_REPORT_PRIVACY_URL);
  /**
   * Links reports to the installation ID only while sharing is on, as `sharing` decides for this build.
   */
  const feedbackLink = reportEndpoint
    ? createFeedbackLink({
        storage: homeStorage,
        allowed: () => sharing.allows('feedback_link'),
        current: () => installationIdentity.current(),
        revoke: createInstallationRevokeClient({
          endpoint: reportEndpoint,
          beforeSend: () => assertReportChannel(import.meta.env.VITE_REPORT_CHANNEL, reportEndpoint),
        }),
      })
    : undefined;
  if (feedbackLink) {
    installationIdentity.onReset(() => void feedbackLink.reset());
    void feedbackLink.resume();
    sharing.subscribe(() => void feedbackLink.changed());
  }
  const reportSheet =
    reportEndpoint && (reportPrivacy || import.meta.env.VITE_REPORT_CHANNEL === 'qa')
      ? new LazyReportSheet({
          lang: () => uiLang(),
          snapshot: entry => {
            const platform = supportPlatform();
            const screen = reportScreen(entry, router.mounted);
            const frame = screen === 'route' ? route : null;
            const live = frame && routeArrivals.current(frame)?.arrivals;
            const arrival = frame && frame.selectedOccurrence !== null ? live?.byOccurrence[frame.selectedOccurrence] : undefined;
            return reportSnapshot(
              {
                platform,
                bundle_version: __APP_VERSION__,
                renderer: mapKind === 'native' ? (platform === 'ios' ? 'ios_native' : 'android_native') : 'gl_js',
                route_id: frame?.routeId,
                direction: frame?.direction,
                stop_id: screen === 'stop' ? (stopSession.selLoc ?? undefined) : (frame?.selectedStopId ?? undefined),
              },
              arrival,
              live ? live.sourceUpdatedAt : null,
              Date.now(),
            );
          },
          releaseInfo: reportReleaseInfo,
          submit: (() => {
            const send = createReportClient({
              endpoint: reportEndpoint,
              receiptHandoff: !!import.meta.env.VITE_REPORT_LINE_ACCOUNT,
              token: reportIntegrityToken,
              beforeSend: () => assertReportChannel(import.meta.env.VITE_REPORT_CHANNEL, reportEndpoint),
            });
            return async (input, key) => {
              const saved = await send(input, key);
              if (input.installationId) void feedbackLink?.sent(input.installationId);
              return saved;
            };
          })(),
          installationId: () => feedbackLink?.attach(),
          mintLineHandoff: createReportHandoffClient({
            endpoint: reportEndpoint,
            beforeSend: () => assertReportChannel(import.meta.env.VITE_REPORT_CHANNEL, reportEndpoint),
          }),
          lineAccount: import.meta.env.VITE_REPORT_LINE_ACCOUNT,
          privacyUrl: reportPrivacy,
          closeMenu: () => setMenu(false),
          onOpen: syncBrowserBackArmed,
          focusMenu: () => focusQuietly(menuBtn),
          loadFailed: () => toast(reportUnavailableText(uiLang())),
        })
      : undefined;
  settingsMenu.mountMenu();

  // ---- menu items: favourites, language, about
  // 收藏站牌 raises the zero-state sheet on its 收藏 tab (it replaced the favourites dialog).
  $('favbtn').addEventListener('click', () => {
    if (afterData(() => $('favbtn').click())) return;
    setMenu(false);
    flushPendingClose();
    if (router.mounted === 'route') routeScreen.closeToMap();
    else if (stopSession.place) stopScreen.closePlaceNow();
    searchScreen.closeSearchForAction();
    home.openTab('starred');
  });
  // The planner's doors: 規劃路線, the search bar's directions button and the stop card's (features/plan/doors).
  for (const id of ['planbtn', 'q-plan', 'stopplan'])
    $(id).addEventListener('click', () => afterData(() => $(id).click()) || (setMenu(false), withDoors(doors => doors.plan())));
  void dataReady.then(() => withDoors(() => {}));
  let busesWanted = false;
  /** Predicted signal dots (experimental) ride along with the live-bus visualiser: the bundle loads only once it is switched on, independently of the bus ETA predictor. */
  let signalsLoading = false;
  let signalDirectionsLoaded = false;
  let mapCard: MapCard | null = null;
  /** The YouBike stations (features/bikes, its own chunk): loaded the first time the map nears their zoom; from the store build that ships
   *  them on (`BIKE_MIN_NATIVE`), and always on the web. */
  let bikeStations: Promise<BikeStationsController | null> | null = null;
  /** The controller once its chunk is in (a tap elsewhere clears its label synchronously). */
  let bikeCtl: BikeStationsController | null = null;
  const bikes = (then: (b: BikeStationsController) => void) => void bikeStations?.then(b => b && then(b));
  function bikeMove({ zoom, center }: Camera) {
    if (!bikeStations && zoom >= BIKE_LOAD_ZOOM)
      bikeStations = import('../features/bikes')
        .then(m =>
          m.startBikeStations({
            native: isNativeApp(),
            nativeVersion: () => nativeVersion(OTA?.updater),
            fetch: liveGeoFetch,
            map: mapHost,
            camera: cameraDirector,
            drawn: () => !!mapHost.caps?.bikeStations,
            countsDrawn: () => !!mapHost.caps?.bikeCounts,
            announce,
            lang: () => uiLang(),
            // A ride hides the stations; an open stop or route dims them (the map's secondary layer steps back for it).
            focus: () => (follow.riding ? 'hidden' : router.mounted === 'stop' || router.mounted === 'route' ? 'dim' : 'normal'),
          }),
        )
        .then(b => (bikeCtl = b))
        .catch(() => {
          bikeStations = null; // a chunk that failed to load is asked for again on the next move
          return null;
        });
    bikes(b => b.moved(zoom, center));
  }
  const metroMap = wireMetroMap({
    map: mapHost,
    fetch: liveGeoFetch,
    lang: uiLang,
    showMetro: () => settings.get().showMetro,
    nativeVersion: isNativeApp() ? () => nativeVersion(OTA?.updater) : null,
    focus: () =>
      follow.riding || router.mounted === 'plan' ? 'hidden' : router.mounted === 'stop' || router.mounted === 'route' ? 'dim' : 'normal',
    el: $,
    stations: {
      card: ensureMapCard,
      now: Date.now,
      camera: () => ({ ...mapHost.camera(), framing: mapHost.framing() }),
      reveal: (center, zoom) =>
        void cameraDirector.request(cameraEase('recenter', { ...snapshotCamera(), center, zoom }, routeMap.ROUTE_FIT_DURATION_MS)),
      announce,
      planTo: p => openPlan({ kind: 'place', ...p }),
      fix: userFix,
      opened: at => homeCtl.station(at), // the sheet ranks around the station the map shows; its stop's highlight stays off the station
      used: () => (usage?.use('metro'), bikeCtl?.clear()),
      searchChanged: () => searchScreen.searchCtl.placesChanged(),
    },
  });
  /** The bottom card (a tapped light, or the chooser for overlapping stops); created once the map is up. */
  function ensureMapCard(): MapCard {
    if (mapCard) return mapCard;
    const mc = (mapCard = new MapCard($('mapcard')));
    mc.onClose = () => mapHost.signals?.select(null);
    mc.onExpire = () => {
      const p = mapHost.signals?.repick();
      if (p) mc.showSignal(p, uiLang());
    };
    if (mapHost.signals) mapHost.signals.onPick = p => mc.showSignal(p, uiLang());
    mc.onChoose = o => mapHost.selectDot(o.lid, o.pid);
    mc.onChange = () => {
      mapHost.stops?.schedule(0);
      if (mc.isOpen()) bikeCtl?.clear(); // a light's card or the stop chooser: the bike label goes
      if (mc.isOpen()) pinCard.hide(); // one card at a time
      // The card can open with no page input (a native map tap, the chooser replayed after the data): Back must still know it (#639).
      syncBrowserBackArmed();
    };
    mapEvents.emptyTap.on(() => pinCard.hide());
    mapEvents.emptyTap.on(() => {
      const open = mc.isOpen();
      mc.close();
      return open;
    });
    mapHost.signals?.setOnRefresh(() => {
      if (mc.isOpen() && mc.kind === 'signal') {
        const p = mapHost.signals?.repick();
        if (p) mc.showSignal(p, uiLang());
        else mc.close();
      }
    });
    mapEvents.stopChoose.on(
      opts =>
        afterData(() => mapEvents.stopChoose.emit(opts)) ||
        mc.showChooser(
          opts.map(o => {
            const l = catIndex()?.locations[o.lid],
              p = placeOf(o.pid),
              ci = Math.max(0, p?.locations.findIndex(x => x.id === o.lid) ?? 0) % 5;
            return {
              lid: o.lid,
              pid: o.pid,
              name: p ? nameFor(uiLang(), p.name, p.nameEn) : l ? nameFor(uiLang(), l.name, l.nameEn) : '',
              sub: l ? nameFor(uiLang(), l.address, l.nameEn) || undefined : undefined,
              colour: palOf(ci).c,
            };
          }),
          uiLang(),
        ),
    );
    return mc;
  }
  function syncSignals(on: boolean) {
    const layer = mapHost.signals;
    if (!layer) return; // the map is not up yet; bootstrap re-applies the settings
    const mc = ensureMapCard();
    layer.setEnabled(on);
    if (!on) {
      mc.close();
      return;
    }
    if (router.mounted === 'route' && route) syncSignalRoute(route.routeId, route.direction);
    if (signalsLoading || signalDirectionsLoaded) return;
    signalsLoading = true;
    // The TSDM heads need only their own bundle (the older two-axis one fed the GL map's debug pins, gone with its own bundles).
    void geo
      .signalDirections()
      .then(directions => {
        if (!layer.isRequested) return;
        layer.setDirBundle(directions);
        signalDirectionsLoaded = !!directions;
      })
      .finally(() => {
        signalsLoading = false;
      });
  }
  // What the menu toggles' settings drive (step 2.1b), one function per effect of features/settings' `SettingEffect`. Boot runs them all
  // once in `BOOT_EFFECTS` order; afterwards a change runs only `settingEffects(now, prev)`, in the same order.
  function applyKeypadSide() {
    settingsView.paintChoices();
    keypad.refresh();
  }
  function applyBusesButtons() {
    $('busesbtn').setAttribute('aria-checked', String(settings.get().showBuses));
  }
  /** The Experiments switches and the buses' 3D models (live buses and 3D both decide it). */
  function applyBusLook() {
    paintBusesBtn();
    mapHost.buses?.setSolid(settings.get().showBuses && settings.get().bus3d);
  }
  function applyLiveBuses() {
    const buses = settings.get().showBuses;
    syncSignals(buses);
    if (buses !== busesWanted) {
      busesWanted = buses;
      startBuses(stopSession.place);
    } // only on a real change
  }
  /** Lay the stop sheet's cards out again for the card area. */
  function refreshCardArea() {
    if (catIndex()) {
      ctl.schedule();
      if (stopSession.place) stopView.renderCards(true, true);
    }
  }
  const SETTING_EFFECTS: Record<SettingEffect, () => void> = {
    keypadSide: applyKeypadSide,
    themes: () => mapIntent.writeBase({ themes: viewThemes(settings.get()) }),
    busesButtons: applyBusesButtons,
    busLook: applyBusLook,
    labSwitches: paintBusesBtn,
    liveBuses: applyLiveBuses,
    cardArea: refreshCardArea,
    metro: () => (metroMap.paint(), metroMap.sync()),
  };
  function applySettings() {
    for (const e of BOOT_EFFECTS) SETTING_EFFECTS[e]();
  }
  settingsMenu.mountToggles(); // the five switches: each flips its setting, which the subscription below applies
  applySettings();
  // Each menu toggle's setting re-applies only what it drives (features/settings' `settingEffects`), once per real change, after the
  // setting is saved. The colour themes only recolour the map (live, behind the dialog), below; map3d only steers the next ◎.
  settings.subscribe((now, prev) => {
    for (const e of settingEffects(now, prev)) SETTING_EFFECTS[e]();
  });
  settings.subscribe((now, prev) => {
    if (now.mapTheme !== prev.mapTheme || now.stopTheme !== prev.stopTheme) mapIntent.writeBase({ themes: viewThemes(now) });
  });
  /** The search bar belongs to the map and the peeked sheet. Between peek and the stop detail view it pushes up off the screen while the menu button fades into a floating button. */
  let lastBarKey = '';
  function slideSearchBar(p: number) {
    const top = $('top'),
      btn = $('menubtn');
    const v = !ctl.hasPlace ? 1 : Math.min(1, Math.max(0, (p - 0.1) / 0.62)); // 1 = fully showing (peek and the plain map), 0 = gone
    // Near full screen the sheet's title row (with its ✕) reaches the top right corner: the menu button fades out under it instead of overlapping.
    const cover = !ctl.hasPlace ? 0 : Math.min(1, Math.max(0, (-p - 0.5) / 0.4));
    const key = `${v.toFixed(3)}|${cover.toFixed(2)}`;
    if (key === lastBarKey) return;
    lastBarKey = key;
    top.style.transform = v >= 0.999 ? '' : `translateY(${(-(1 - v) * layoutModel.barTravelPx).toFixed(1)}px)`; // cached: no layout reads here
    top.style.opacity = v >= 0.999 ? '' : String(v);
    top.classList.toggle('bar-away', v < 0.02);
    btn.style.setProperty('--bar-hide', (1 - v).toFixed(3));
    btn.style.opacity = cover ? String(1 - cover) : '';
    btn.classList.toggle('covered', cover >= 0.98);
    if (cover >= 0.98 && settingsMenu.isOpen) setMenu(false);
  }

  // ---- floating buttons ride on the stop sheet (and fade out once it is over half the screen); the compass shows only on a rotated free map
  new ResizeObserver(([e]) => {
    const h = e!.target.getBoundingClientRect().height; // 0 while the sheet is hidden
    if ((!h || sheetLeaving()) && home.isShown) return homeChrome.height(home.visibleHeight(), home.detent); // the zero-state sheet owns them on the free map
    document.documentElement.style.setProperty('--sheet-h', `${Math.round(h)}px`);
    mapHost.stops?.schedule(150);
    // Linear with the drag: fully visible at peek (or no sheet), fully gone at the stop-detail height and above.
    const t = Math.min(1, Math.max(0, (h - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)));
    const fabs = $('fabs');
    fabs.style.opacity = String(1 - t);
    fabs.classList.toggle('covered', t >= 0.98);
  }).observe($('sheet'));
  const compass = $<HTMLButtonElement>('compass'),
    poseCompassDial = mountCompassDial(compass);
  function updateCompass() {
    if (!mapHost.mapReady()) return;
    const { bearing: b, pitch } = mapHost.liveCamera(),
      free = !ctl.hasPlace || ctl.p > 0.98;
    const dial = !free && router.mounted === 'stop';
    const show = free ? Math.abs(((b + 540) % 360) - 180) > 1.5 : dial;
    const was = compass.hidden,
      wasDial = compass.classList.contains('c3d');
    compass.hidden = !show;
    compass.dataset.mode = free ? 'north' : 'info';
    compass.classList.toggle('c3d', dial);
    if (dial) poseCompassDial(pitch, b, uiLang());
    const label = free
      ? tr(uiLang(), '指北：點一下回到正北朝上', 'Compass: tap to point north')
      : tr(uiLang(), `指北：畫面上方朝${directionName(b, 'zh-Hant')}`, `Compass: Top of the map is ${directionName(b, 'en')}`);
    if (compass.title !== label.replace(tr(uiLang(), '指北：', 'Compass: '), '')) {
      // Hidden text, not aria-label: the dial's N/E/S/W letters are drawing, and the name says what they mean (ui/button-name).
      setButtonName(compass, label);
      compass.title = label.replace(tr(uiLang(), '指北：', 'Compass: '), '');
    }
    compass.querySelector<SVGElement>('.needle')!.style.transform = `rotate(${-b}deg)`;
    if (was !== compass.hidden || wasDial !== dial) {
      placeCompass();
      mapHost.labels?.schedule(60, 'compass');
    } // pills re-place around the compass
  }
  /** Keep the compass clear of the search bar, an open route bar and an error hint. */
  function placeCompass() {
    let top = topBarPx();
    const hint = $('maphint');
    if (!hint.hidden) top = Math.max(top, hint.getBoundingClientRect().bottom + 8);
    document.documentElement.style.setProperty('--compass-top', `${Math.round(top)}px`);
    mapHost.labels?.schedule(120);
  }
  compass.addEventListener('click', () => {
    if (compass.dataset.mode === 'info') {
      announce(compass.title);
      return;
    }
    // North up. On a route it is the person's own move (GL reports it as a gesture), so the route hands its camera to them.
    void cameraDirector.request({
      source: 'compass',
      owns: ['bearing'],
      target: { bearing: 0 },
      animation: 'ease',
      durationMs: CAMERA_MS.nudge,
      byUser: router.mounted === 'route',
    });
  });
  /** Re-aim the stop camera (resize). */
  function retarget() {
    if (stopSession.place) void cameraDirector.request(sceneAnchor('layout', stopTarget(stopSession.place, stopSession.selLoc)));
    updateCompass();
  }
  // ---- location: asked for at launch and followed while the app is in front, so the dot is always on the map when we have access.
  // The tracker (data/location-tracker) owns the watch and the fixes; here they become the dot, the heading, the 3D and the launch view.
  /** Put the map on the rider: at launch, and on coming back to an app left open in another city. */
  function centreOnRider(at: { lat: number; lon: number }) {
    if (dataLoaded) schedRegions.viewChanged(null, 15.5, [at.lon, at.lat]); // its county loads while the map flies there
    void cameraDirector.request({
      source: 'launch',
      owns: EVERY_AXIS,
      target: { center: [at.lon, at.lat], zoom: 15.5, pitch: 0, bearing: 0 },
      animation: 'ease',
      durationMs: CAMERA_MS.far,
    });
  }
  /** Launch view (features/location's LaunchView): centres on your first fixes until someone touches the app. */
  const launch = new LaunchView({
    busy: () => !!(stopSession.place || route),
    view: () => {
      const { center, zoom } = mapHost.liveCamera();
      return { lat: center[1], lon: center[0], zoom };
    },
    inCoverage: at => inTaiwan(at.lat, at.lon),
    centre: centreOnRider,
    now: () => Date.now(),
  });
  const stopLaunchOnTouch = () => launch.stop();
  mapEvents.touched.on(stopLaunchOnTouch); // a native map's touches never reach the page
  for (const ev of ['pointerdown', 'click', 'wheel', 'keydown'])
    document.addEventListener(ev, stopLaunchOnTouch, { capture: true, once: true, passive: true }); // someone is already using the map (a screen reader's tap is only a click): never yank it away
  trackInputModality(); // no focus rings after a touch or click until a key moves focus
  /** The "you" dot (features/location: the live fix wins over the nearby search's origin; grey once its fix is old); null for no dot. */
  const youPainter = new YouDotPainter(
    () => ({
      live: locationService.state.get().fix,
      fix: userFix(),
      origin: nearby.origin,
      originAccuracyM: nearby.accuracy,
      now: Date.now(),
    }),
    you => mapIntent.writeLocation({ you }),
  );
  const paintYou = () => youPainter.paint();
  /** The compass is ignored for this long after a GPS course drove the heading (services/location keeps when: `courseAt`). */
  const COURSE_HOLD_MS = 5000;
  function setUserHeading(h: number) {
    mapIntent.writeLocation({ heading: h });
    locationService.setHeading(h);
    if (followsYou(mapMode)) followHeading(h);
  }
  /** Each new services/location fix (null once permission is revoked); the service has already set the fix and, from a course, the heading. */
  function onLocationFix(f: DeviceFix | null) {
    if (!f) {
      // permission revoked: no dot, nothing to face
      paintYou();
      home.clearFix();
      syncHomeLocation();
      return;
    }
    if (!isValidCoordinate(f.lat, f.lon)) return;
    if (f.courseDeg != null) mapIntent.writeLocation({ heading: f.courseDeg }); // moving: direction of travel beats the compass (applied with the camera below)
    const fix = userFix()!; // its age counts from when it was measured
    if (f.source !== 'saved') {
      nearby.fixArrived(f);
      journey?.riderSample(fix);
      syncJourneyFeed();
    }
    if (followsYou(mapMode)) applyUserCamera(CAMERA_MS.standard); // 3D keeps you centred as you move
    paintYou();
    syncHomeLocation();
    home.offerFix({ lat: f.lat, lon: f.lon, accuracy: f.accuracyM });
    if (launch.pending) launch.fix({ ...f, accuracy: f.accuracyM, saved: f.source === 'saved' });
    if (router.mounted === 'plan' && f.source !== 'saved') plan?.screen.fixChanged(f);
  }
  /** Launch: the saved fix (if recent and permission is still granted) shows at once and the watch starts; without permission, ask once.
   *  Denied or unavailable: no dot, the map stays, ◎ still explains and retries. */
  function startLocation() {
    armHeadingOnGesture(h => {
      if (Date.now() - locationService.courseAt > COURSE_HOLD_MS) setUserHeading(h);
    });
    if (!locationSupported()) return syncHomeLocation();
    locationStartedAt = Date.now();
    syncHomeLocation();
    setTimeout(syncHomeLocation, HOME_LOCATING_MS + 50);
    locationService.state.subscribe((now, prev) => {
      if (now.fix !== prev.fix)
        onLocationFix(now.fix); // not on a heading, permission or watch change
      // Permission granted or revoked (also on return from Settings: the tracker checks again on resume), or the watch started or stopped.
      else if (now.permission !== prev.permission || now.watching !== prev.watching) syncHomeLocation();
    });
    const known = locationService.state.get().fix;
    if (known) onLocationFix(known); // as the tracker did for a late subscriber
    void locationService.start().then(() => {
      // Not allowed yet: launch asks nothing, so the sheet doesn't claim to be locating; it offers ◎ instead.
      if (!locationService.state.get().watching && !userFix()) locationStartedAt = 0;
      locationSettled = true;
      syncHomeLocation();
      void import('../features/location/return').then(
        m =>
          m.watchReturns({
            location: locationService.state,
            touched: mapEvents.touched,
            launch,
            bare: () =>
              router.mounted === 'map' &&
              ['router', 'home-raised', undefined].includes(backChain.peek({ source: 'system' })?.id) && // no card, menu, search or dialog
              ['idle', 'arrived', 'ended'].includes(journey?.state.get().stage ?? 'idle'),
            view: () => mapHost.liveCamera().center,
            following: () => followsYou(mapMode),
            inCoverage: at => inTaiwan(at.lat, at.lon),
            centre: centreOnRider,
            rankFrom: f => home.forceOrigin(f),
            announce,
            lang: uiLang,
            now: () => Date.now(),
          }),
        () => {}, // the chunk did not load (offline just after launch): the map stays, and ◎ still goes to the rider
      );
    });
  }
  // ---- locate FAB cycle (core/location/locate-cycle): free → centered (blue ◎) → 3D (compass; the map turns with your heading) → centered 2D. The 3D choice is remembered
  // (settings.map3d). Closing a stop flattens the map over it (docs/stop-sheet-peek-design.md), which puts the cycle back to free.
  const FAB_COMPASS =
    '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 2 17 13H7z" fill="#d1344f"/><path d="M12 22 7 11h10z" fill="#8a949c"/></svg>';
  function setMapMode(m: MapMode) {
    mapMode = m;
    const b = $('locate'),
      look = fabLook(m, uiLang(), locateAvailability(), locationService.state.get().permission === 'prompt');
    b.classList.toggle('centered', look.centered);
    b.classList.toggle('mode3d', look.mode3d);
    b.classList.toggle('off', look.icon === 'locate-off');
    b.setAttribute('aria-label', look.label);
    b.title = look.label;
    // Only a change of icon rebuilds it: this runs on every fix, and the rotate handler turns the compass in place.
    if (b.dataset.icon !== look.icon)
      b.innerHTML = look.icon === 'compass' ? FAB_COMPASS : look.icon === 'locate-off' ? ICON_LOCATE_OFF : ICON_LOCATE;
    if (look.icon === 'compass') (b.firstElementChild as SVGElement).style.transform = `rotate(${-mapHost.liveCamera().bearing}deg)`;
    b.dataset.icon = look.icon;
  }
  /** Put the map (or, with a stop open, the peek's free camera) on you: 2D north-up, or tilted and facing your heading in 3D. */
  function applyUserCamera(duration: number) {
    const f = userFix();
    if (!f) return;
    const cam = userCamera({
      fix: f,
      mode: mapMode,
      current: mapHost.camera(),
      heading: userHeading(),
      showBuses: settings.get().showBuses,
    });
    if (ctl.hasPlace) {
      ctl.free = cam;
      ctl.schedule();
    } else void cameraDirector.request({ source: 'recenter', owns: EVERY_AXIS, target: cam, animation: 'ease', durationMs: duration });
  }
  /** Compass turns arrive many times a second: each ease carries on the one still running (the intent's `chain`: MapLibre's `easeId`,
   *  deprecated in its types but honoured in 6.x, check again on a MapLibre upgrade; native's `easeChained`), so the map sees one
   *  movestart…moveend per turn, not one per compass event. */
  const HEADING_EASE = 'tpbus-heading';
  function followHeading(h: number) {
    if (ctl.hasPlace) {
      ctl.free = { ...(ctl.free ?? mapHost.camera()), bearing: h };
      ctl.schedule();
    } else
      void cameraDirector.request({
        source: 'heading',
        owns: ['bearing'],
        target: { bearing: h },
        animation: 'ease',
        durationMs: 150,
        easing: 'linear',
        chain: HEADING_EASE,
      });
  }
  /** A pan, pinch or rotate of the person's own since the map last came to rest (the zero-state sheet may then rank from the map centre).
   *  ◎ clears it: the person's fix wins over a pan that ends after the press. */
  let userMovedMap = false;
  void whenMap(() => {
    for (const ev of ['dragstart', 'rotatestart', 'pitchstart'] as const)
      mapHost.onMapEvent(ev, e => {
        if (e.originalEvent) userMovedMap = true;
        const m = afterGesture(mapMode, !!e.originalEvent);
        if (m !== mapMode) setMapMode(m);
      });
    mapHost.onMapEvent('zoomstart', e => {
      if (e.originalEvent) userMovedMap = true;
    });
    mapHost.onMapEvent('moveend', () => {
      const m = mapHost.liveCamera();
      homeCtl.mapZoom(m.zoom); // a district: no card highlight; street zoom: the card's platforms and crossings
      if (dataLoaded) schedRegions.viewChanged(mapHost.visibleBounds(), m.zoom, m.center); // the scheduled regions in view (debounced)
      if (!userMovedMap) return;
      userMovedMap = false;
      const [lon, lat] = m.center,
        pad = mapHost.framing();
      // The middle of the map the person sees, between the search bar and the sheet (the camera's band can sit a little off it).
      home.mapMoved(
        visibleCentre(
          { center: { lat, lon }, zoom: m.zoom, bearing: m.bearing, pitch: m.pitch },
          { padTop: pad.top ?? 0, padBottom: pad.bottom ?? 0, ...layoutModel.homeBand() },
        ),
        true,
        m.zoom,
      );
    });
  });
  // Typing a search: the zero-state sheet steps aside for the keyboard and the results while focus is the search's (the box, its keypad
  // switch or the keypad), and comes back wherever focus goes next: a Tab from the switch to ⋯ must not leave it hidden (tpbus#10).
  const syncHomeAway = () => home.setAway(document.activeElement === qi || keypad.holds(document.activeElement));
  document.addEventListener('focusin', syncHomeAway);
  // Focus leaving for nowhere (a tap on the map, the page losing focus) has no focusin to follow: check once it has gone.
  document.addEventListener('focusout', e => !e.relatedTarget && queueMicrotask(syncHomeAway));
  void whenMap(() => {
    mapHost.onMapEvent('rotate', () => {
      const n = $('locate').firstElementChild as SVGElement | null;
      if (mapMode === '3d' && n) n.style.transform = `rotate(${-mapHost.liveCamera().bearing}deg)`;
    });
    mapHost.onMapEvent('rotate', updateCompass);
    mapHost.onMapEvent('pitch', updateCompass);
    mapHost.onMapEvent('moveend', updateCompass);
  });
  function whenMap(f: () => void) {
    const t = setInterval(() => {
      if (mapHost.mapReady()) {
        clearInterval(t);
        f();
      }
    }, 100);
  }

  // Developer options load on demand: a release build has no VITE_DEBUG and never fetches them (launch budget).
  if (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') {
    const tracesBridge = nativeRideReminder();
    void import('../ui/debug')
      .then(({ mountDebug }) => {
        mountDebug(
          $('labs-debug'),
          () => {
            $<HTMLDialogElement>('devtools').close();
            $<HTMLDialogElement>('settings').close();
          },
          { labelsAvoidBusPaths, setLabelsAvoidBusPaths },
          {
            ...mapChoice,
            kinds: MAP_KINDS,
            stored: storedMapKind,
            store: k => storeMapKind((MAP_KINDS as readonly string[]).includes(k ?? '') ? (k as MapKind) : null),
          },
          __FIXTURES__ && Q.has('record') && !Q.has('replay') && devData
            ? {
                describe: () => `${devDataReady?.recorder?.size ?? 0} downloads and failures recorded since launch.`,
                save: () =>
                  void devData
                    .then(d => import('./dev-data').then(m => m.saveSession(d.session())))
                    .catch(e => console.error('[tpbus] save session:', String(e))),
              }
            : undefined,
          tracesBridge?.shareTraces
            ? {
                // A native binary from before traces answers UNIMPLEMENTED (the plugin proxy has every method).
                share: () =>
                  tracesBridge.shareTraces!().then(
                    r => r.count,
                    (e: { code?: string }) => {
                      throw e?.code === 'UNIMPLEMENTED' ? new Error('this app build has no ride traces; install a newer one') : e;
                    },
                  ),
              }
            : undefined,
        );
        $('settings-dev').hidden = false;
      })
      .catch(e => console.error('[tpbus] load developer options:', String(e)));
  }
  /** End a ride, close a route and close a stop: back to the bare map (the perf hooks and the diagnostics surface). */
  function closeEverythingToMap() {
    follow.end(false);
    if (router.mounted === 'route' || route) routeScreen.closeToMap();
    if (stopSession.place) stopScreen.closePlace();
  }
  if (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1')
    installDiagnostics(
      window as { __tpbus?: unknown },
      {
        ...(postHogSearchQa ? { postHogSearchQa: postHogSearchQa.controls } : {}),
        syncSignals,
        /** The renderer-neutral view of the map the browser flows assert through (ui/view-hook.ts); null until the map is up. */
        get view() {
          return viewHook;
        },
        /** Native-map builds: the last messages across the renderer bridge (renderers/bridge-trace.ts). */
        bridgeTrace: () => mapHost.bridgeRecords(),
        fit: { fitStopCamera, projectOffset, rotate },
        routeMap,
        routeOverlayInput: () =>
          route ? routeOverlayInput(buildRouteDetail(catIndex(), route.routeId, uiLang())!, route.direction, route) : null,
        ctl,
        selectPlace: (id: string, locId?: string) => stopScreen.selectPlace(id, locId),
        closePlace: () => stopScreen.closePlace(),
        openPlan,
        get tripState() {
          return plan?.trip.trip ?? null;
        },
        get tripView() {
          return plan?.trip.view.get() ?? null;
        },
        get planView() {
          return plan?.controller.view.get() ?? null;
        },
        locateNearby,
        openFavorite,
        home,
        get homeState() {
          return home.debugState();
        },
        recents,
        showRoute: (...a: Parameters<RouteScreenController['open']>) => routeScreen.open(...a),
        openRouteDetail: (...a: Parameters<RouteScreenController['open']>) => routeScreen.open(...a),
        switchRouteDirection: (...a: Parameters<RouteScreenController['switchDirection']>) => routeScreen.switchDirection(...a),
        frameWholeRoute: () => routeCamera.frameWholeRoute(),
        /** The follow-a-bus ride (features/follow's state, read in place: flows assert on its camera internals). */
        ride: () => follow.ride,
        /** Set the rider's sticky zoom while following (the camera director's; scripts/perf-ride measures a zoomed-out ride with it). */
        setFollowZoomOffset: (followZoomOffset: number) => cameraDirector.restoreSticky({ ...cameraDirector.sticky, followZoomOffset }),
        /** The bus the follow FAB would follow now: the route view's highlighted next bus (FollowController.updateFab). */
        rideFabVehicle: () => follow.fabVehicle,
        startRide: () => follow.start(),
        stopRide: (restore: boolean) => follow.stop(restore),
        clearRoute,
        back: goBack,
        closeRouteToMap: () => routeScreen.closeToMap(),
        refreshOpenRoute: () => routeScreen.refresh(),
        refreshRoutePoll: () => routeArrivals.poll?.poller.refresh() ?? 'inactive',
        get navigation() {
          return router.nav;
        },
        get predictor() {
          return fleet.predictor;
        },
        /** The route view's live stop-event log (core/stop-events), null when parsed against an older index. */
        get stopEvents() {
          return fleet.stopEvents;
        },
        get route() {
          return route;
        },
        get routeDetail() {
          return route ? buildRouteDetail(catIndex(), route.routeId, uiLang()) : null;
        },
        buildRouteDetail: (id: string) => buildRouteDetail(catIndex(), id, uiLang()),
        get place() {
          return stopSession.place;
        },
        get selLoc() {
          return stopSession.selLoc;
        },
        get result() {
          return stopSession.arrivals.result;
        },
        get places() {
          return catPlaces();
        },
        get index() {
          return catIndex();
        },
        get screen() {
          return router.mounted;
        },
        get routeFrameTruncated() {
          return routeCamera.truncated;
        },
        get routeFramePartial() {
          return routeCamera.partial;
        },
        get routeEntryRevealTicks() {
          return routeList.entryRevealTicks;
        },
        get routeRevealTicks() {
          return routeList.revealTicks;
        },
        get pendingRouteEntryReveal() {
          return routeList.entryReveal !== null;
        },
        get pendingRouteRestoreAtExpand() {
          return routeList.restoreAtExpand !== null;
        },
        get routeRestoreTicks() {
          return routeList.restoreTicks;
        },
        get routeRestoreGuardUntil() {
          return routeCamera.restoreGuardUntil;
        },
        get routeLayoutGuardUntil() {
          return routeCamera.layoutGuardUntil;
        },
        get lang() {
          return uiLang();
        },
        setLanguage,
        toggleLanguage,
        get homeId() {
          return homeStore.favorites()[0] ?? null;
        },
        get favorites() {
          return homeStore.favorites();
        },
        toggleFavorite: (id: string) => homeStore.toggleFavorite(id),
        get nearbyOrigin() {
          return nearby.origin;
        },
        /** Location as the app holds it, renderer-neutral (used by flows): the ◎ mode, the live fix and heading, a ◎ request in
         *  flight, the "you" dot it asks the map to show, and the camera. */
        get location() {
          return {
            mode: mapMode,
            fix: userFix(),
            heading: userHeading(),
            pending: nearby.pending,
            you: youPainter.view(),
            camera: snapshotCamera(),
          };
        },
        /** A tap on a place's label (no side), or on one side's dot, as the map reports it. */
        tapPlace: (id: string, lid?: string) => mapEvents.placeTap.emit(id, lid),
        get hint() {
          return nearby.hint;
        },
        get stopState() {
          return { refresh: stopSession.arrivals.refresh, unchanged: stopSession.arrivals.unchanged, result: stopSession.arrivals.result };
        },
        search: (q: string) => search(searchIndex(), q, 20, uiLang()),
        HANDLE_PX,
        data,
      },
      createDiagnostics({
        nav: () => router.nav,
        mounted: () => router.mounted,
        stop: () =>
          stopSession.place
            ? {
                placeId: stopSession.place.id,
                locId: stopSession.selLoc,
                refresh: stopSession.arrivals.refresh,
                unchanged: stopSession.arrivals.unchanged,
                hasResult: stopSession.arrivals.result !== null,
              }
            : null,
        route: () =>
          route
            ? { routeId: route.routeId, direction: route.direction, truncated: routeCamera.truncated, partial: routeCamera.partial }
            : null,
        home: () => home.debugState(),
        follow: () => {
          const ride = follow.ride;
          return ride
            ? {
                routeId: ride.routeId,
                direction: ride.direction,
                paused: ride.paused,
                zoomOffset: cameraDirector.sticky.followZoomOffset, // the rider's sticky zoom (the camera director's one copy)
              }
            : null;
        },
        followSuspended: () => suspendSummary(follow.suspended),
        view: () => viewHook,
        bridge: () => [...mapHost.bridgeRecords()],
        lang: () => uiLang(),
        cameraAnimating: () => mapHost.appCamera.moving,
        // The GL JS backend's own objects (app/gl-diagnostics.ts): null on a native renderer.
        ...glDiagnosticReads(glBackend, mapHost.signals),
        otaChecked: () => otaChecked,
        journey: () => (journey ? journeyDiag(journey.state.get()) : null),
        openStop: (placeId, locId) => stopScreen.selectPlace(placeId, locId),
        openRoute: (routeId, direction) => void routeScreen.open(routeId, direction),
        back: goBack,
        closeToMap: closeEverythingToMap,
        setLanguage,
        dropSignalDirections: () => mapHost.signals?.setDirBundle(null),
        planJourney: (from, to) => {
          const index = catalog.get()?.index;
          if (index) journey?.plan(journeyCandidates(index, from, to, uiLang()));
        },
        commitJourney: candidate => journey?.commit(candidate),
      }),
    );
  if (import.meta.env.VITE_DEMO) {
    // verification-only build flag: open a stop, hold, scrub to map and back
    const w = window as any;
    w.__demo = async () => {
      await new Promise(r => setTimeout(r, 1500));
      const p = catPlaces()
        .filter(x => x.name === '信義敦化路口')
        .sort((a, b) => b.locations.length - a.locations.length)[0]!;
      stopScreen.selectPlace(p.id);
      await new Promise(r => setTimeout(r, 9000));
      ctl.setP(0.5);
      await new Promise(r => setTimeout(r, 2500));
      ctl.settle(1);
    };
  }
  localizeStatic();
  // ---- the ⋯ menu's dialogs (features/settings, step 2.1a): Experiments, Map colours, About
  settingsView.mount();
  // ---- boot
  boot()
    .then(() => (window as any).__demo?.())
    .catch(e => {
      routeScreen.dismissLoading();
      const m = document.getElementById('loadmsg'),
        text = tr(uiLang(), '啟動時發生問題，請關閉後重新開啟', 'Something went wrong while starting. Close and reopen to try again.');
      if (m) m.textContent = text;
      else toast(text, 8000); // the map was already showing
      console.error(`[tpbus] boot failed: ${String(e)}\n${e?.stack ?? ''}`);
    });

  // ---- system Back: the spare browser history entry and Android's Back, into the Back chain (shell/back-chain)
  systemBack = installSystemBack(window, backChain, nativeOwnsBack());
  /** Keep a spare browser history entry while Back can dismiss an overlay or destination. */
  function syncBrowserBackArmed() {
    systemBack?.sync();
  }
  /** The zero-state sheet is off its peek rest on the free map (raised, or put away, #465): Back brings it to peek first. */
  function homeRaised() {
    return home.isShown && home.detent !== 1 && router.mounted === 'map';
  }
  // ---- ride reminder bridge (the journey bar)
  const rideFixture = fixtureRideReminder();
  // `?replay=…&ridesim` (dev builds): the session's device track rides the simulated reminder.
  if (rideFixture && devData) devData.then(d => playRideTrack(rideFixture, d.session())).catch(() => {});
  const rideReminderBridge = rideFixture ?? nativeRideReminder();
  if (rideReminderBridge) {
    const serviceOrders = new RideServiceOrders({
      clock: liveClock,
      scheduler: liveScheduler,
      kv: liveKv,
      ...liveRideServiceDownloads,
      record:
        import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1'
          ? record => {
              console.debug('[tpbus] ride service preflight', record);
              const debug = (window as Window & { __tpbus?: Record<string, unknown> }).__tpbus;
              if (debug) debug.rideServicePreflight = record;
            }
          : undefined,
    });
    // Get-off reminder field telemetry: sent only while analytics is on (a release build turns it on once the shell has answered).
    reminderTelemetry = rideFixture
      ? undefined
      : new ReminderTelemetry({
          analytics: usage ?? measurement.analytics,
          storage: homeStorage,
          enabled: () => (telemetry ? telemetry.state.analytics.on : true),
          now: () => Date.now(),
        });
    const runtime = new JourneyRuntime({
      bridge: rideReminderBridge,
      clock: liveClock,
      scheduler: liveScheduler,
      kv: liveSyncKv,
      simulated: !!rideFixture,
      language: () => uiLang(),
      riderFix: userFix,
      cityShapes: source => geo.cityShapes(source),
      serviceOrders: (detail, direction) => serviceOrders.resolve(detail, direction),
      newId: () => crypto.randomUUID(),
      alertVia: () => (journeyAlert() === 'notification' ? 'notification' : undefined),
      trace: rideTrace,
      telemetry: reminderTelemetry,
      changed: () => {
        syncJourneyFeed();
        if (router.mounted !== 'route' || !route) return;
        const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
        if (!detail) return;
        const occurrence = runtime.destination(detail, route.direction);
        if (occurrence === mapReminderDestination) return;
        mapReminderDestination = occurrence;
        mapIntent.writeRoute({ overlay: routeOverlayInput(detail, route.direction) });
      },
      open: openJourneyRoute,
      debug: import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1' ? (...args) => console.debug(...args) : undefined,
    });
    journey = runtime;
    rideReminder = new RideReminderUi(runtime, {
      bar: $('journey-bar'),
      language: () => uiLang(),
      // The journey bar takes room at the top (or bottom): the sheet's full height and the map's padding follow it.
      layout: () => layout(),
      scrollList: move => routeList.moveList(move),
      announce: text => ($('a11ystatus').textContent = text),
      simulated: !!rideFixture,
    });
    void rideReminder.connect().catch(error => console.warn('[tpbus] ride reminder bridge unavailable', error));
  }
}

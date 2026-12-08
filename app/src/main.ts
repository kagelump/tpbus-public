import './perf-clock'; // first: perf scenario builds pin the clock before anything reads it
import { ICON_LOCATE } from './ui/icons';
import { loadSignalState } from './data/signal-state';
import { loadSignalDirections } from './data/signal-direction';
import { createPredictor } from './app/predictor';
import { MapCard } from './ui/map-card';
import 'maplibre-gl/dist/maplibre-gl.css';
import { DataClient } from './data/client';
import { MIN_DELAY_MS, Poller } from './data/poller';
import { fetchTpeBatch, toBatch as tpeToBatch } from './data/busfeeds/tpe';
import { fleetLines, fleetRows, type FleetLine } from './core/synthetic-fleet';
import { fetchNtpcBatch } from './data/busfeeds/ntpc';
import { missingPathSources } from './core/routepaths';
import { BusFeedPoller } from './data/busfeeds/poller';
import { fetchEventBatch } from './data/busfeeds/events';
import { asset } from './data/asset';
import { wantsStopEvents } from './core/stop-events';
import { tune } from './ui/tune';
import { styleWritable } from './ui/map-rebuild';
import { LIVE_VIEW } from './core/prediction/policy';
import type { PatternKey } from './core/prediction/types';
import type { ExpressionSpecification, GeoJSONSource } from 'maplibre-gl';
import { decodePattern, hashIds, type RoadBundle } from './core/geometry/roadshapes';
import { loadCityShapes, loadLearnedOverlay, RoadShapeSet } from './data/routeshapes';
import { busRouteLabel } from './core/busLabel';
import { loadBusColors } from './data/buscolors';
import { adoptRouteIdByPath, buildCatalog, type CatalogState } from './core/catalog';
import { store } from './core/store';
import { placeVisitWeight } from './core/stop-catalog';
import { palOf } from './core/theme';
import { nextStopLabel, directionPhrase } from './core/label';
import { buildSearchIndex, search, type SearchIndex, type SearchHit } from './core/search';
import { presentLocation } from './core/present';
import { emptyDepartureLog, observeDepartures, type DepartureLog } from './core/departures';
import { sourceClockText, ageLabel } from './core/source';
import { type Lang, isLang, resolveLang, readLang, writeLang, tr, nameFor, langButtonAria, htmlLang, reportButtonLabel } from './core/i18n';
import { ReportSheet } from './ui/report-sheet';
import { createInstallationRevokeClient, createReportClient, createReportHandoffClient } from './data/report-client';
import { createFeedbackLink } from './measurement/feedback-link';
import { allowsProductionTelemetry } from './measurement/rollout-policy';
import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION } from './measurement/choices';
import { createSharingChoice } from './measurement/sharing';
import { createNativeDiagnostics } from './adapters/native-diagnostics';
import { renderSharingChoice } from './ui/sharing-choice';
import {
  assertReportChannel,
  reportIntegrityToken,
  reportReleaseInfo,
  supportEndpoint,
  supportPlatform,
  supportPrivacyUrl,
} from './adapters/report-integrity';
import { reportSnapshot } from './core/report-snapshot';
import { FleetService } from './services/fleet';
import { fleetDemand } from './core/fleet-demand';
import { LaunchView, NearbyController, NearbyHintView, youDot } from './features/location';
import {
  NO_SUSPEND,
  resumeVerdict,
  suspendFollow,
  suspendOnInput,
  suspendSummary,
  type FollowMemo,
  type FollowSuspend,
} from './features/follow';
import { afterGesture, fabLook, followsYou, locateTap, userCamera, type MapMode } from './core/location/locate-cycle';
import { BOOT_EFFECTS, settingEffects, SettingsController, SettingsMenu, SettingsView, type SettingEffect } from './features/settings';
import { createTelemetryPreview, renderTelemetryPreview, renderTelemetryQa } from './ui/telemetry-preview';
import { createTelemetryQa } from './app/telemetry-qa';
import { fixtureRideReminder, nativeRideReminder, RideReminderUi } from './ui/ride-reminder';
import { INLINE_PHASES, refreshStatusText, startDisplayRefresh, type RefreshState } from './core/refresh';
import { HomeStore, homeAlreadyOpen } from './core/home-store';
import { SettingsStore, type Settings } from './core/settings';
import { type ViewThemes } from './core/theme';
import { findNearby, inCoverage, isValidCoordinate, rankLocsFor } from './core/nearby';
import { isNativeApp, locationSupported } from './data/location';
import { deviceLocation, LocationTracker } from './data/location-tracker';
import type { DeviceFix } from './ports/location';
import { PageLocationService } from './services/location';
import { ArrivalsService, type ArrivalsWatch } from './services/arrivals';
import { bindSlots, Channel, ClaimChannel } from './shell/events';
import { Layout } from './shell/layout';
import { Router, type ShowReason } from './shell/router';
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
} from './ota';
import { NATIVE_E2E_REPLAY } from './config';
import { parseDeepLink } from './core/deeplink';
import { armHeadingOnGesture } from './data/heading';
import { nextBusText } from './core/next-bus';
import { RouteAnchor, type LocalFrame } from './core/route-anchor';
import { RIDE, SmoothPath, blendCamera, flightEase, rideCameraMoved, rideZoomed } from './core/ride';
import { rideBanner, rideOffRouteVerdict, rideProgressS } from './core/ride-banner';
import { rideProfile, rideSettleMs, type RideProfile } from './core/ride-power';
import {
  applyFollow,
  gestureEnd,
  gestureVerdict,
  holdFlight,
  legCut,
  lookEnd,
  nativeLegCut,
  pauseFollow,
  resumeFollow,
  returnToBus,
} from './core/follow/follow-view';
import {
  inSmartBand,
  stretchCache,
  planSmartScene,
  smartLocalCamera,
  smartOffRouteCamera,
  smartSceneChange,
  smartHalfway,
  type SmartRoute,
  type SmartScene,
  type SmartViewport,
  planSmartLeg,
  smartLegChange,
  type SmartLeg,
} from './core/smart-follow';
import { SETTLE_MS } from './presentation/app-camera';
import { TOKENS } from './presentation/tokens';
import { COARSE_POINTER } from './ui/bus-layer';
import type { DrawnBus } from './core/prediction/contract';
import type { VehicleKey } from './core/prediction/types';
import { directionName } from './core/compass';
import { mountCompassDial } from './ui/compass-dial';
import { readSavedView, VIEW_KEY } from './core/launch-view';
import { loadQuickStops, QuickStopsKeeper } from './data/quick-stops';
import { distM } from './core/geo';
import { userFixUsable, type UserFix } from './core/user-fix';
import { renderCardsHtml, esc } from './ui/cards';
import { renderTabsHtml } from './ui/tabs';
import { SearchController } from './ui/search-controller';
import { installationIdentity } from './adapters/installation-identity';
import { createMeasurement } from './app/measurement';
import { createPostHogSearchQa } from './app/posthog-search-qa';
import { createDiagnostics, installDiagnostics } from './app/diagnostics';
import { RouteKeypad } from './ui/route-keypad-controller';
import {
  buildRouteKeyCatalog,
  EMPTY_CONTEXT,
  emptyStateTrunks,
  keypadFixUsable,
  nearbyBoost,
  routeDistances,
  type KeypadContext,
  type RouteKeyCatalog,
} from './core/route-keys';
import { buildRouteDetail, type RouteDetail } from './core/route-detail';
import { WALK_MAX_STRAIGHT_M, walkMinutes } from './core/walk';
import { haptic } from './ui/haptics';
import { timedArrivalEvidence } from './core/route-arrivals';
import { formatDestination, renderRouteBackButton, renderRouteSheetHtml } from './ui/route-detail';
import { routeDirectionContext } from './core/route-direction';
import { HANDLE_PX, MAP_VIEW, onScreen, openStopMapCamera, type Camera, type SceneFrame } from './core/scene';
import type { TapDot } from './core/maptap';
import { drawerHeight, handleExtraPx } from './core/drawer';
import { fitStopCamera, projectOffset, rotate } from './core/fit';
import * as routeMapCore from './core/route-map';
import type { RouteViewport } from './core/route-map';
import {
  planRouteCamera,
  progressOf,
  routeFitViewport as routeLayoutFitViewport,
  routeFocusBand as routeLayoutFocusBand,
  type RouteCameraPlan,
  type RouteLayout,
} from './features/route/model';
import { RouteArrivalsController } from './features/route/arrivals';
import { RouteListController } from './features/route/list';
import { RouteCameraController, sameCameraValue } from './features/route/camera';
import { RouteScreenController, type RouteEntry } from './features/route/screen';
import { liveClock, liveScheduler } from './platform/clock';
import { liveLog } from './platform/log';
import { occurrenceAfterContext, routeSync, type RouteSyncResult } from './core/route-sync';
import type { StaticIndex, Place, ArrivalsResult, Direction, StopLocation, City } from './core/types';
import { platformsFor, loadPlatforms } from './data/islands';
import { crossingsNear } from './data/crossings';
import { lanesFor } from './data/lanes';
import { nowMs, tlog, startStallWatch, startSlowCallbackWatch, reportWindow, enablePerf, perfRequested, perfOn, perfFlag } from './perf';
import { debugEnabled, mountDebug } from './ui/debug';
import { labelsAvoidBusPaths, setLabelsAvoidBusPaths } from './renderers/native-experiments';
import { MapAdapter } from './ui/map-adapter';
import { installViewHook, noteRideAhead, type ViewHook } from './ui/view-hook';
import { chooseMapKind } from './renderers/map-kind';
import { NativeMapHost } from './renderers/native-map-host';
import { SceneController, bindSheet } from './ui/controller';
import { HomePanel } from './ui/home-panel';
import type { HomeLocation } from './ui/home-sheet';
import { loadWithRetry } from './ui/startup-error';
import { RecentsStore } from './core/recents';
import { HOME_COARSE_M, MARK_ACTIVE_COLOR, MARK_STARRED_COLOR, panToShow, visibleCentre } from './core/zero-state';
import { MapIntentStore, type StopLayersIntent } from './presentation/map-intent';
import { mapIntentSink, nativeMapIntentSink } from './app/map-intent-sink';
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
  stopSideTarget,
} from './ui/focus';
import {
  firstAvailableDirection,
  routeFocusIntent,
  searchOverlayForBack,
  systemBackConsumable,
  type CameraSnapshot,
  type Detent,
  type MapFrame,
  type NavigationFrame,
  type RouteFrame,
  type SearchFrame,
  type StopFrame,
} from './core/navigation';

if (import.meta.env.DEV) void import('./ui/devlog'); // dev builds forward console output to the vite terminal
if (import.meta.env.DEV) void import('./ui/dev-reload'); // on a phone, a Refresh button instead of Vite's automatic reloads
if (import.meta.env.DEV) void import('./ui/dev-lifecycle'); // on a phone, log when this page replaced one that never unloaded
/** The follow-a-bus ride, while one is on (see `startRide`), and the vehicle the follow FAB would ride behind. */
let ride: RideState | null = null;
/** A suspended follow view (features/follow): held while away from its route, armed by Back to it, decided by its first next bus. */
let followSuspend: FollowSuspend = NO_SUSPEND;
let rideFabVehicle: VehicleKey | undefined;
const Q = new URLSearchParams(location.search),
  $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/**
 * `?fixture` (dev and test builds only, `__FIXTURES__`) is hermetic: besides the fixture static data and ETAs, the bus GPS and stop
 * events come from the bundled empty feeds (app/fixtures/blobbus, ntpcbus) and the map draws the bundled style with empty base tiles,
 * so the page asks no host but its own. A flow that wants buses still routes `/GetBusData.gz` or injects them. `?fixture&tiles` keeps
 * the live base map (tile loader and glyphs) for the flows that test it.
 */
const FIXTURE_OFFLINE = __FIXTURES__ && Q.has('fixture');
const FIXTURE_MAP_OFFLINE = FIXTURE_OFFLINE && !Q.has('tiles');
const FIXTURE_FEEDS = { tpe: asset('/fixtures/blobbus'), ntpc: asset('/fixtures/ntpcbus') };
/**
 * Perf scenario builds (`VITE_PERF_SCENARIO=general,route`, see scripts/perf-ios.mjs): fixture data, a synthetic bus fleet, a pinned clock,
 * no device location and a clean store each launch, then the scripted scenarios play by themselves. Empty in every other build.
 */
const PERF_SCENARIO: string = import.meta.env.VITE_PERF_SCENARIO || '';
/**
 * Native regression builds (`VITE_NATIVE_E2E=1`, built by native-e2e/run.mjs, #444): the installed app on the bundled fixture data, so a
 * simulator or emulator journey is deterministic. Nothing else changes: no debug hook, no scripted actions. Empty in every other build.
 * The gate's replay builds (also `VITE_NATIVE_E2E_REPLAY`, config.ts) take the live data path instead, from the runner's replay server.
 */
const NATIVE_E2E = import.meta.env.VITE_NATIVE_E2E === '1' && !NATIVE_E2E_REPLAY;
/** No location (denied, unavailable, still waiting): the whole city. The ?fixture data only covers the Xinyi area, so it opens there. */
const TAIPEI_VIEW: Camera = { center: [121.517, 25.048], zoom: 14.7, pitch: 0, bearing: 0 }; // Taipei Main Station: dense with bus service, close enough to show the stop markers and labels at once
const FIXTURE_VIEW: Camera = { center: [121.5487, 25.0335], zoom: 15, pitch: 0, bearing: 0 };
/** Mutable wrapper so the route camera fit can be fault-injected in browser evidence; production uses the pure module. */
const routeMap = { ...routeMapCore };

const data = new DataClient(),
  /** ETA watches and requests (services/arrivals, step 4.5). `data.arrivals` is read at each call (browser flows replace it). */
  arrivalsService = new ArrivalsService({
    fetch: (locationIds, scope) => data.arrivals(locationIds, scope),
    prefetch: locationIds => data.prefetch(locationIds),
    connectionRestored: () => data.connectionRestored(),
    loop: (fetch, onResult, onError, onState, minimumDelayMs) => new Poller(fetch, onResult, onError, onState, minimumDelayMs),
    routeFloorMs: MIN_DELAY_MS,
    log: liveLog,
  }),
  nativeHost = chooseMapKind() === 'native' ? new NativeMapHost() : null,
  // DEPRECATED (#241, #241): one MapAdapter-shaped handle for both backends. The cast hides members the native
  // host lacks (it has no projection); #241 replaces `adapter` with ScenePresenter intents. Guard native-only paths with `nativeHost`.
  adapter = (nativeHost ?? new MapAdapter({ offline: FIXTURE_MAP_OFFLINE })) as unknown as MapAdapter,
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
  ctl = new SceneController(adapter, layoutModel.sheetCell);
/**
 * The map's and the sheet's inbound events (shell/events, step 1.8). Each renderer-host and controller slot is bound here, once, to its
 * channel; the app subscribes to the channels instead of assigning the slots (lint: no `adapter.on*` or `ctl.on*` assignments).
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
  /** A tap on bare map: a subscriber that closes a card claims it (the host then skips its own empty-map handling). */
  emptyTap: new ClaimChannel<[]>(),
};
const sheetEvents = {
  frame: new Channel<[f: SceneFrame, p: number]>(),
  /** A release towards peek: a subscriber that handles it (the stop closes) claims it, and the controller does not settle. */
  releaseToPeek: new ClaimChannel<[]>(),
};
bindSlots(adapter, {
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
  onEmptyTap: mapEvents.emptyTap,
});
bindSlots(ctl, { onFrame: sheetEvents.frame, onReleaseToPeek: sheetEvents.releaseToPeek });
/** `window.__tpbus.view` (dev and VITE_DEBUG builds), once the map is up: the browser flows' renderer-neutral view of the map (#391). */
let viewHook: ViewHook | null = null;
const homeStorage = (() => {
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
})();
/** The one owner of the device location (#118): watch, latest fix, last-known fix across launches. Started by startLocation. Read only
 *  through `locationService` (services/location, step 1.4), which publishes its fix, heading, permission and watch as one store. */
const tracker = new LocationTracker(deviceLocation, homeStorage, Date.now, (event, extra) => tlog(event, undefined, extra));
const locationService = new PageLocationService(tracker, { now: Date.now });
const homeStore = new HomeStore(homeStorage),
  settings = new SettingsStore(homeStorage);
if (PERF_SCENARIO && perfFlag('lowpowerfollow')) settings.set('lowPowerRide', true);
if (PERF_SCENARIO && !perfFlag('nobuses')) settings.set('showBuses', true); // `nobuses`: the run without predicted buses, to cost them
const viewThemes = (s: Settings): ViewThemes => ({ map: s.mapTheme, stop: s.stopTheme });
/** What the map shows (steps 3.3a, 3.3b): sections write its slots instead of calling the adapter; camera commands stay direct until 3.5. */
const mapIntent = new MapIntentStore(
  nativeHost ? nativeMapIntentSink(nativeHost, { markActive: MARK_ACTIVE_COLOR, markStarred: MARK_STARRED_COLOR }) : mapIntentSink(adapter),
);
mapIntent.writeBase({ themes: viewThemes(settings.get()) }); // before the map's style is built, so it starts in the chosen colours
/** The UI language (prefs). setLanguage is its only writer; what re-renders on a change subscribes below setLanguage, in order. */
const language = store<Lang>(resolveLang(readLang(homeStorage), [navigator.language, ...(navigator.languages ?? [])]));
const uiLang = (): Lang => language.get();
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
/** The stop catalog (core/catalog.ts): the static index and its places, null until the stop data arrives. setIndex is its only writer. */
const catalog = store<CatalogState | null>(null);
/** The static index; undefined before the stop data arrives, as the old binding was (read it only after afterData / dataLoaded). */
const catIndex = (): StaticIndex => catalog.get()?.index as StaticIndex;
const NO_PLACES: readonly Place[] = Object.freeze([]);
const catPlaces = (): readonly Place[] => catalog.get()?.places ?? NO_PLACES;
const placeOf = (placeId: string): Place | undefined => catalog.get()?.placeById.get(placeId);
const placeAt = (locationId: string): Place | undefined => catalog.get()?.locToPlace.get(locationId);
/** Built on first use (and pre-warmed when idle after boot), not in setIndex: it is only needed once someone types, and it cost ~100 ms of boot. */
let siFor: { i: StaticIndex; v: SearchIndex } | null = null;
const searchIndex = (): SearchIndex => {
  if (siFor?.i !== catIndex()) {
    const t = nowMs();
    siFor = { i: catIndex(), v: buildSearchIndex(catIndex(), catPlaces()) };
    tlog('buildSearchIndex (lazy)', t);
  }
  return siFor.v;
};
/** The bus route keypad's catalog, in the UI language. Built on first use; null until the route data is in. */
let rkFor: { i: StaticIndex; lang: Lang; v: RouteKeyCatalog } | null = null;
const routeKeyCatalog = (): RouteKeyCatalog | null => {
  if (!dataLoaded) return null;
  if (rkFor?.i !== catIndex() || rkFor.lang !== uiLang())
    rkFor = { i: catIndex(), lang: uiLang(), v: buildRouteKeyCatalog(Object.values(catIndex().routes), uiLang()) };
  return rkFor.v;
};
let place: Place | null = null,
  selLoc: string | null = null,
  result: ArrivalsResult | null = null,
  lastError: string | null = null,
  poller: ArrivalsWatch | null = null;
let stopRefresh: RefreshState | null = null,
  stopUnchanged = false;
let busesPending = false; // live buses switched on but waiting for the branch-id route map
let pendingIndex: StaticIndex | null = null,
  applyPending = () => {}; // a refreshed index waits until no stop is open (ids/places must not change under the sheet)
let pendingCardRoute: { focusKey: string | undefined; epoch: number; placeId: string; locationId: string | null } | null = null;
let routeRoadShapesPending = false;
/** The route sheet's arrivals poll and list-idle repaint (features/route/arrivals, step 2.5). */
const routeArrivals = new RouteArrivalsController({
  index: () => catIndex(),
  frame: () => route,
  geometryOnly: __FIXTURES__ && Q.get('fixture') === 'long', // geometry-only fixture
  online: () => navigator.onLine,
  fetch: (locationIds, scope) => arrivalsService.fetch(locationIds, scope),
  poller: (fetch, onResult, onError, onState) => arrivalsService.watch({ purpose: 'route', fetch }, { onResult, onError, onState }),
  refreshHighlight: () => refreshRouteBusHighlight(),
  updateArrivalCamera: () => routeCamera.updateArrival(),
  canRepaint: () => router.mounted === 'route' && !!route && !document.hidden && routeScreen.cardMotionEpoch === null,
  inputActive: () => routeInputActive(),
  render: () => {
    const detail = buildRouteDetail(catIndex(), route!.routeId, uiLang());
    if (detail) renderRouteSheet(route!, detail, true);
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
      applyMapFrame(frame, sameDestination(reason), ctx.left !== undefined ? (ctx.left as string | null) : selLoc),
  },
  search: { kind: 'search', mount: (frame, reason) => applySearchFrame(frame, sameDestination(reason)) },
  stop: {
    kind: 'stop',
    mount: (frame, reason) => applyStopFrame(frame, sameDestination(reason)),
    capture: () => selLoc,
    unmount: () => releaseStopState(),
  },
  route: {
    kind: 'route',
    mount: (frame, reason, o) => routeScreen.apply(frame, reason, o.detail, o.stageCardMotion),
    unmount: () => {
      clearRouteMapChrome();
      routeList.clearParked();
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
  native: () => isNativeApp(),
  supported: () => locationSupported(),
  request: purpose => locationService.request({ ...LOCATE_NOW, purpose }),
  find: (origin, radiusM) => findNearby({ index: catIndex(), places: catPlaces(), origin, radiusM, lang: uiLang() }),
  afterData: retry => afterData(retry),
  inRoute: () => router.mounted === 'route',
  leave: () => {
    flushPendingClose();
    if (place) closePlaceNow();
    closeSearchForAction();
  },
  afterClear: () => {
    // ◎ supersedes a pan still coming to rest: its moveend must not re-rank the sheet from the map centre (and announce that) over this fix.
    userMovedMap = false;
    $<HTMLInputElement>('q').blur();
  },
  centre: origin => {
    if (settings.get().map3d) {
      setMapMode('3d');
      applyUserCamera(700);
    } // the user prefers 3D: the nearby view resumes it
    else {
      const zoom = Math.max(adapter.map.getZoom(), 16);
      adapter.map.easeTo({ center: [origin.lon, origin.lat], zoom, pitch: 0, bearing: 0, duration: 700 });
      setMapMode('centered');
    }
  },
  routeLocated: fix => locatedInRoute(fix),
  paintYou: () => paintYou(),
  clearStopsContext: () => adapter.stops?.setContext({ nearby: null }),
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
/** The ⋯ menu's dialogs, Experiments, Map colours and About (features/settings, step 2.1a); `mount` adds their listeners below. */
const settingsDialogs = new SettingsController({
  loadPlatforms,
  nativeVersion: () => nativeVersion(isNativeApp()),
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
  restoreDialogFocus: (opener, key) => restoreDialogFocus(opener, key),
  syncBrowserBackArmed: () => syncBrowserBackArmed(),
  toggleLanguage: () => toggleLanguage(),
  aboutExtras: body => {
    if (telemetryPreview)
      body.querySelector('.about-links')?.insertAdjacentHTML('afterend', renderTelemetryPreview(uiLang(), telemetryPreview.choices));
    const offered = sharing.offered.filter(signal => signal !== 'feedback_link' || reportSheet);
    if (offered.length && installationIdentity.current())
      body.querySelector('.about-links')?.insertAdjacentHTML('afterend', renderSharingChoice(uiLang(), sharing.on, offered));
    if (telemetryQa)
      body
        .querySelector('.about-links')
        ?.insertAdjacentHTML(
          'afterend',
          renderTelemetryQa(uiLang(), telemetryQa.state, telemetryQaStatus, nativeCrash.configured ? nativeCrash : undefined),
        );
  },
});
/** Stops and routes opened lately, for the zero-state sheet's 最近 tab (on the device only). */
const recents = new RecentsStore(homeStorage);
/** The zero-state sheet (#328): starred and nearby boarding sides on the free map, with 附近 | 收藏 | 最近 at full. */
/** The carousel card in view's side (null when none shows), and the side whose lanes the free map draws for it. */
let cardInView: string | null = null,
  cardLanes: string | null = null;
/** The app update a newer version needs (#426), unless dismissed; null otherwise. */
let nativeUpdate: NativeUpdate | null = null;
const home = new HomePanel({
  arrivals: ids => arrivalsService.fetch(ids),
  data: () => (dataLoaded ? { index: catIndex(), places: catPlaces(), locToPlace: catalog.get()!.locToPlace } : null),
  favorites: () => homeStore.favorites(),
  recents,
  lang: () => uiLang(),
  native: () => isNativeApp(),
  staleData: () => (dataLoaded && data.refreshProblem ? { builtAt: catIndex().builtAt } : null),
  nativeUpdate: () => {
    const platform = Capacitor.getPlatform();
    return nativeUpdate && (platform === 'ios' || platform === 'android') ? storeUpdateLink(platform) : null;
  },
  dismissNativeUpdate: () => {
    if (nativeUpdate) dismissNativeUpdate(nativeUpdate);
    nativeUpdate = null;
  },
  topPx: () => topBarPx() - 4,
  bottomPx: () => journeyBottomPx(),
  openSide: locId => {
    if (openFavorite(locId)) focusStopSide();
  },
  openRoute: (routeId, direction) => void routeScreen.open(routeId, direction, { source: 'map' }),
  unstar: locId => {
    homeStore.removeFavorite(locId);
    syncSaveButton();
    home.refresh();
  },
  locate: () => locateNearby(),
  openSettings: () => {
    location.href = 'app-settings:'; // Capacitor hands this to iOS, which opens this app's Settings page
  },
  onHeight: homeHeight,
  onActiveCard: side => revealHomeCard(side.locationId),
  latestFix: () => {
    const f = userFix();
    return f ? { lat: f.lat, lon: f.lon, accuracy: f.accuracy } : null;
  },
  announce: text => announce(text),
  // The native map measures the page's touch areas: hold them over the sheet's path while it moves, as the stop sheet does.
  motion: (moving, maxPx) => (adapter as { sheetMotion?: (moving: boolean, maxSheetPx?: number) => void }).sheetMotion?.(moving, maxPx),
  // The card in view and the starred sides, highlighted on the free map: the web stop layer's own states, and coloured relevant sides on a
  // native map (no native change: an OTA-safe use of the contract's stop roles).
  onMarks: marks => {
    mapIntent.writeHome({ marks });
    cardInView = marks.active;
    syncCardLanes();
  },
});
data.onRefreshProblem = () => home.paint(); // the stop data could not be updated, or now has been (#453); the card in view stays

/**
 * The card in view's side gets its lanes and marching chevrons on the free map, as the stop view draws a selected side, in its highlight
 * colour: which way buses there go, before the stop is opened. Only on the plain map (no stop, route or search, and not while a stop closes).
 */
function syncCardLanes() {
  // Not under search either: a results dropdown marks its own stops on the map.
  const searching = !$('results').hidden || document.body.classList.contains('search-full');
  const id = router.mounted === 'map' && !place && !sheetLeaving() && home.isShown && !searching ? cardInView : null;
  if (id === cardLanes) return;
  cardLanes = id;
  const l = id ? catIndex()?.locations[id] : null;
  mapIntent.writeHome({ laneFocus: { location: l ?? null, colorIndex: MARK_ACTIVE_COLOR } });
  if (l)
    void lanesFor([l.id]).then(m => {
      if (cardLanes === l.id && !place) mapIntent.writeHome({ lanes: m });
    });
}
let pollerPlaceId: string | null = null;
let routePlacePrompt: string | null = null;
let routePlacePromptTimer = 0;
/** The route camera's state: frame flags, the arrival camera's refit, the fitted detent and the moveend guards (features/route/camera, step 2.5). */
const routeCamera = new RouteCameraController({
  frame: () => route,
  mounted: () => router.mounted === 'route',
  epoch: () => router.epoch,
  riding: () => !!ride,
  cardMotion: () => routeScreen.cardMotionEpoch !== null,
  inputActive: () => routeInputActive(),
  listBusy: () => routeArrivals.listBusy(),
  settling: () => ctl.isSettling(),
  hasIndex: () => !!catIndex(),
  detail: frame => buildRouteDetail(catIndex(), frame.routeId, uiLang()),
  drawable: () => adapter.hasDrawableRoute(),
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
  liveCamera: () => cameraSnapshot(adapter.camera()),
  ease: (from, to, ms) => ctl.easeCameraFrom(from, to, ms),
  cancelAnimation: () => ctl.cancelCameraAnimation(),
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
let pendingStopFocus: { placeId: string; key: string; fallbackKey?: string; epoch: number } | null = null;
let pendingStopScroll: { placeId: string; locationId: string | null; epoch: number; top: number; left: number } | null = null;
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
  adapter,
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
  followSuspend: () => followSuspend,
  setFollowSuspend: state => (followSuspend = state),
  stopResult: () => result,
  selLoc: () => selLoc,
  shownNextBusText: () => shownNextBusText,
  roadShapesPending: () => routeRoadShapesPending,
  riding: () => !!ride,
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
  clearRoutePlacePrompt,
  clearRouteMapChrome,
  flushPendingClose,
  clearNearby,
  clearStopLayers,
  paintYou,
  updateCompass,
  placeCompass,
  sheetHandleLabel: () => sheetHandleLabel(),
  applyRouteMapPadding,
  updateRouteRecenter: () => updateRouteRecenter(),
  updateNavControls,
  refreshRouteBusHighlight,
  repaintRouteArrivals,
  startBuses,
  applyPending: () => applyPending(),
  endRide,
  syncCurrentFrame,
  noteRecent,
  primeRouteFeed,
  searchOverlayState,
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
  if (place) {
    const tab = $('tabs').querySelector<HTMLElement>(`[data-id="${CSS.escape(selLoc ?? '')}"]`);
    return firstVisible(tab, $('peek-switch'), $('stoprefresh'), $('closeplace'));
  }
  return firstVisible($('menubtn'), $('locate'));
}
function restoreDialogFocus(opener: HTMLElement | null, key?: string) {
  if (focusControl(opener, false)) return;
  if (key) {
    if (place && focusControl(byFocusKey($('card-content'), key), false)) return;
    if (place && focusControl(byFocusKey($('tabs'), key), false)) return;
    if (!$('maphint').hidden && focusControl(byFocusKey($('maphint'), key), false)) return;
    if (aboutDialog.open && focusControl(byFocusKey($('aboutbody'), key), false)) return;
  }
  focusControl(currentScreenFocus(), false);
}

function toast(msg: string, ms = 2500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  setTimeout(() => (t.hidden = true), ms);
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
  q.placeholder = tr(l, '搜尋站牌或路線（例：信義敦化、307）', 'Search stops or routes (e.g. Xinyi Dunhua, 307)');
  q.setAttribute('aria-label', tr(l, '搜尋站牌或路線', 'Search stops or routes'));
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
  mb.querySelector('.sr-only')!.textContent = tr(l, '選單', 'Menu'); // text, not aria-label: Android's WebView drops this button's label (#449)
  mb.title = tr(l, '選單', 'Menu');
  $('menu').setAttribute('aria-label', tr(l, '選單', 'Menu'));
  document.querySelectorAll<HTMLElement>('.report-entry:not([data-report-entry="route"])').forEach(button => {
    const label = reportButtonLabel(l);
    button.textContent = button.dataset.reportEntry === 'settings' ? label : '⚑';
    button.setAttribute('aria-label', label);
    button.title = label;
  });
  $('aboutbtn').textContent = tr(l, '關於', 'About');
  $('favbtn').textContent = tr(l, '收藏站牌', 'Favorite stops');
  $('tabsbtn').textContent = tr(l, '顯示底部站位按鈕', 'Show side buttons at the bottom');
  $('themebtn').textContent = tr(l, '地圖配色', 'Map colours');
  syncKeypadSideButton(l);
  $('themestitle').textContent = tr(l, '地圖配色', 'Map colours');
  $('themesnote').textContent = tr(
    l,
    '地圖與站牌詳細畫面可以分別選擇配色。',
    'Choose colours for the map and for stop details separately.',
  );
  $('themesclose').textContent = tr(l, '關閉', 'Close');
  settingsView.paintThemePicker();
  $('labsbtn').textContent = tr(l, '實驗功能', 'Experiments');
  $('labstitle').textContent = tr(l, '實驗功能', 'Experiments');
  $('labsnote').textContent = tr(
    l,
    '仍在試驗中的功能，可能不準確或較耗電。',
    'Features still being tried out. They may be inaccurate or use more battery.',
  );
  $('labsclose').textContent = tr(l, '關閉', 'Close');
  $('labstab-features').textContent = tr(l, '功能', 'Features');
  $('labstab-debug').textContent = tr(l, '除錯', 'Debug');
  paintBusesBtn();
  $('home-tabbar').setAttribute('aria-label', tr(l, '附近、收藏、最近', 'Nearby, starred, recent'));
  $('maphintclose').setAttribute('aria-label', tr(l, '關閉提示', 'Close hint'));
  $('maphint').setAttribute('aria-label', tr(l, '附近站牌提示', 'Nearby stops hint'));
  const lang = $<HTMLButtonElement>('menulang');
  lang.textContent = l === 'en' ? '繁體中文' : 'English';
  lang.setAttribute('aria-label', langButtonAria(l));
  $('abouttitle').textContent = tr(l, '關於搭巴啦！', 'About Dabala!');
  $('results').setAttribute('aria-label', tr(l, '搜尋結果', 'Search results'));
  $('handle').setAttribute('aria-label', sheetHandleLabel(l));
  $('stoprefresh').setAttribute('aria-label', tr(l, '重新整理到站時間', 'Refresh arrival times'));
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
const telemetryPreview =
  import.meta.env.DEV &&
  !isNativeApp() &&
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
  Q.has('fixture') &&
  Q.has('privacy-preview')
    ? createTelemetryPreview(homeStorage)
    : undefined;
if (telemetryPreview) $('aboutbody').addEventListener('change', telemetryPreview.change);
// Native telemetry QA (#432): only a `vite build --mode telemetry-qa` bundle in the iOS/Android app; production builds drop this code.
let telemetryQaAppVersion: string | undefined;
let telemetryQaStatus = '';
const telemetryQa =
  import.meta.env.MODE === 'telemetry-qa'
    ? createTelemetryQa({
        qaBuild: true,
        platform: isNativeApp() ? Capacitor.getPlatform() : 'web',
        bundleVersion: __APP_VERSION__,
        appVersion: () => telemetryQaAppVersion,
        posthog: { projectToken: import.meta.env.VITE_POSTHOG_QA_PROJECT_TOKEN, region: import.meta.env.VITE_POSTHOG_QA_REGION },
        sentryDsn: import.meta.env.VITE_SENTRY_QA_DSN,
        loadSentry: () => import('./adapters/sentry'),
        now: () => performance.now(),
        identity: installationIdentity,
      })
    : undefined;
/**
 * The one "Share usage and diagnostics" switch (#432, #502). A QA build sends a signal only after an explicit grant, and only to
 * its QA project; production asks the rollout gate, which also decides whether no saved choice means on.
 */
/** Native crash reporting (#430): known once the binary answers; a stock binary has no DSN and stays unconfigured. */
const nativeDiagnostics = createNativeDiagnostics();
const nativeCrash = { configured: false, on: false };
const sharing = createSharingChoice({
  storage: homeStorage,
  allows: (signal, savedChoices) => {
    const qa =
      signal === 'feedback_link'
        ? import.meta.env.VITE_REPORT_CHANNEL === 'qa'
        : !!telemetryQa && (telemetryQa.state[signal].configured || (signal === 'diagnostics' && nativeCrash.configured));
    if (qa) return readTelemetryChoice(savedChoices ?? null, TELEMETRY_DISCLOSURE_REVISION) === 'granted';
    return allowsProductionTelemetry(signal, {
      environment: import.meta.env.PROD ? 'production' : 'development',
      platform: supportPlatform(),
      // Production PostHog and the WebView's Sentry are not wired yet: diagnostics means native crash reporting.
      ready: { feedback_link: true, diagnostics: nativeCrash.configured },
      savedChoices,
    });
  },
});
// Only once the binary has answered: an early "off" would close native reporting started at launch and drop its queued crashes.
void nativeDiagnostics.status().then(status => {
  if (!status?.configured) return;
  nativeCrash.configured = true;
  const sync = () =>
    void nativeDiagnostics.setEnabled(sharing.allows('diagnostics')).then(running => {
      nativeCrash.on = running;
      refreshAbout();
    });
  sharing.subscribe(sync);
  sync();
});
$('aboutbody').addEventListener('change', event => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.dataset.sharingChoice === 'collection') {
    sharing.set(input.checked);
    refreshAbout();
  }
});
if (telemetryQa) {
  void nativeVersion(true).then(v => (telemetryQaAppVersion = v ?? undefined));
  window.addEventListener('pagehide', telemetryQa.stop);
  const report = (zh: string, en: string) => {
    telemetryQaStatus = tr(uiLang(), zh, en);
    refreshAbout();
  };
  const syncQa = () =>
    void Promise.all((['analytics', 'diagnostics'] as const).map(signal => telemetryQa.set(signal, sharing.allows(signal)))).then(() =>
      refreshAbout(),
    );
  sharing.subscribe(syncQa);
  syncQa();
  $('aboutbody').addEventListener('click', event => {
    const action = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-telemetry-qa-action]')?.dataset.telemetryQaAction;
    if (action === 'crash') {
      void nativeDiagnostics.testCrash().then(ok => ok || report('原生當機回報未開啟', 'Native crash reporting is off'));
      return;
    }
    if (action !== 'error' && action !== 'timing') return;
    const sent = action === 'error' ? telemetryQa.testError() : telemetryQa.testTiming();
    if (!sent) report('診斷資料未開啟', 'Diagnostics are off');
    else if (action === 'error') report('已傳送測試錯誤', 'Test error sent');
    else report('已傳送測試計時', 'Test timing sent');
  });
}

const refreshAbout = () => settingsView.refreshAbout();
function setLanguage(next: Lang) {
  if (!isLang(next)) return;
  language.set(next); // a no-op when it is already the language
}
// What a language change re-renders, in this order. The map-side sections wait until the route entry is ready (the map and the
// stop data are up); before that the chrome, the report sheet, the reminder and a loading route sheet still follow.
language.subscribe(lang => writeLang(homeStorage, lang));
language.subscribe(() => localizeStatic());
language.subscribe(() => reportSheet?.localize());
language.subscribe(() => rideReminder?.refreshLanguage());
language.subscribe(() => {
  if (routeScreen.pendingEntry) routeScreen.renderLoading();
});
language.subscribe(lang => {
  if (!routeScreen.entryReady) return;
  mapIntent.writeBase({ lang });
  adapter.buses?.refreshLabels();
  paintBusesBtn();
  syncSaveButton();
  if (place) {
    $('pname').textContent = nameFor(lang, place.name, place.nameEn);
    renderTabs();
    renderCards();
    mapIntent.writeStop({ sides: { locations: place.locations, selectedId: selLoc, labels: locLabels() } });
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
 * Collision priority of a place's pill: the number of route visits across its sides (a busy intersection outranks a single-side stop).
 * It reads the current index, so the map's place list is written again with every index change (setIndex): the map's channel builders
 * rebuild the place stops only on a new places write (presentation/scene-channels.ts).
 */
const placeWeight = (p: Place): number => placeVisitWeight(catIndex(), p);
/**
 * The place a map tap names. The iOS map draws stops from the catalog built into the app (renderer contract §17), whose place ids can
 * differ from the live data's when a place's sides changed since: the tapped side then finds its place by location id.
 */
const tappedPlace = (placeId: string, locationId?: string): Place | undefined =>
  placeOf(placeId) ?? (locationId ? placeAt(locationId) : undefined);
function setIndex(i: StaticIndex) {
  siFor = null; // it holds the index it was built from: rebuild on the next search rather than keep a stale copy alive (#167)
  rkFor = null;
  catalog.set(
    buildCatalog(i, (label, fn) => {
      const t = nowMs();
      fn();
      tlog(`  setIndex: ${label}`, t);
    }),
  );
  tlog('  setIndex: places', undefined, { places: catPlaces().length });
  // The map's places with the new index's weights, in the same task: the only catalog writer, so no index change goes without one.
  const tMap = nowMs();
  mapIntent.writeBase({ places: { list: catPlaces(), weight: placeWeight } });
  tlog('  setIndex: map places', tMap);
}

// ---- favourites: any number of saved boarding sides (the ☆ in the stop sheet); the zero-state sheet shows them (its carousel and 收藏 tab, #328).
function syncSaveButton() {
  const b = $<HTMLButtonElement>('savestop');
  const isFav = !!(place && selLoc && homeStore.isFavorite(selLoc));
  b.textContent = isFav ? '★' : '☆';
  b.setAttribute('aria-pressed', String(isFav));
  const label = isFav ? tr(uiLang(), '移除收藏', 'Remove from favorites') : tr(uiLang(), '加入收藏', 'Add to favorites');
  b.title = label;
  b.setAttribute('aria-label', label);
}
/** The stop sheet is leaving for the free map: the zero-state sheet has come back under it and owns the bottom chrome. */
const sheetLeaving = () => router.closing && !place;
/** closePlace() finishes after its settle animation; any other navigation inside that window finishes it first so it cannot flip the screen afterwards. */
function flushPendingClose() {
  router.flushClose();
}
function saveCurrent() {
  if (!selLoc) return;
  const on = homeStore.toggleFavorite(selLoc); // toggles one favourite; other saved stops are never touched
  toast(on ? tr(uiLang(), '已加入收藏', 'Added to favorites') : tr(uiLang(), '已移除收藏', 'Removed from favorites'));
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
  closeSearchForAction(); // the shared "leave Search entirely" path: kills a pending debounce and drops the stale query
  // The saved side already on screen keeps its arrivals: no reload, no poller restart; just bring the
  // sheet back and re-aim. A route over the same stop is not "already on screen": the row must switch.
  if (router.mounted === 'stop' && homeAlreadyOpen(place?.id ?? null, selLoc, locId, p.id)) {
    paintYou();
    if (ctl.hasPlace && ctl.p > 0.02) ctl.settle(0);
    retarget();
    return true;
  }
  const l = catIndex().locations[locId];
  if (l && !onMapScreen(l.lon, l.lat)) adapter.map.jumpTo(openStopMapCamera(snapshotCamera(), [l.lon, l.lat], false));
  selectPlace(p.id, locId);
  return true;
}
// ---- zero-state sheet (#328): shown on the free map, hidden while a stop, a route or search is up.
/** Show or hide the sheet for the current destination. Coming back to the map (closing a stop, Back) brings it back at peek. */
function syncHome() {
  if (sheetLeaving()) return; // closing a stop: the sheet is already rising under the leaving stop sheet
  if (router.mounted === 'map' && router.nav.current.kind === 'map')
    home.show(home.isShown ? home.detent : 1); // a ride only runs in route mode
  else home.hide();
  // The stop/route sheet's ResizeObserver can miss its own hiding (Back from a full route to search reports no new size), which left
  // --sheet-h at the route's height and ◎ faded out under a sheet that was gone: settle the bottom chrome for what is up now.
  if ($('sheet').hidden) homeHeight(home.visibleHeight(), home.detent);
  syncCardLanes();
}
/** The sheet moved: FABs, the map card and the attribution ride on it; the FABs fade out between mid and full. */
function homeHeight(h: number, p: number, settled = true) {
  if (settled) syncBrowserBackArmed(); // a raised sheet is something Back lowers (browser Back needs its spare history entry)
  const root = document.documentElement.style;
  root.setProperty('--home-h', `${Math.round(h)}px`);
  if (!$('sheet').hidden && !sheetLeaving()) return; // the stop/route sheet owns --sheet-h and the FABs while it is up
  root.setProperty('--sheet-h', `${Math.round(h)}px`);
  const t = h ? Math.min(1, Math.max(0, -p * 2 - 0.2)) : 0,
    fabs = $('fabs');
  fabs.style.opacity = t ? String(1 - t) : '';
  fabs.classList.toggle('covered', t >= 0.98);
  pushMapChrome();
}
/** The carousel came to rest on a card: move the map only if that stop is off-screen or under the sheet. */
function revealHomeCard(locId: string) {
  const l = catIndex()?.locations[locId];
  if (!l || router.mounted !== 'map' || mapMode === '3d') return;
  const cam = adapter.camera();
  const band = {
    w: innerWidth,
    h: innerHeight,
    top: topBarPx(),
    bottom: home.visibleHeight() + journeyBottomPx(),
    padding: adapter.map.getPadding(),
  };
  const c = panToShow(cam, { lat: l.lat, lon: l.lon }, band);
  if (!c) return;
  if (mapMode !== 'free') setMapMode('free');
  adapter.map.easeTo({ center: [c.lon, c.lat], duration: 450 });
}
/** When location watching started; without a fix after this long, the sheet says location is off instead of locating. */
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
  if (userFix()) return 'ok';
  if (locationService.state.get().permission === 'denied' || nearby.lastFailure === 'denied') return 'denied';
  if (nearby.pending || (locationStartedAt && Date.now() - locationStartedAt < HOME_LOCATING_MS)) return 'locating';
  return 'off';
}
const syncHomeLocation = () => home.setLocation(homeLocationState());
/** Remember the destination now on screen for the 最近 tab: the boarding side of a stop (one entry per stop), or a route. */
function noteRecent() {
  const f = router.nav.current;
  if (f.kind === 'stop' && selLoc) {
    const pid = placeAt(selLoc)?.id;
    recents.add({ kind: 'stop', id: selLoc, at: Date.now() }, e => e.kind === 'stop' && !!pid && placeAt(e.id)?.id === pid);
  } else if (f.kind === 'route') recents.add({ kind: 'route', id: f.routeId, direction: f.direction, at: Date.now() });
}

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
  adapter.stopRouteMotion();
  interruptRouteEase();
  routeCamera.endArrival('locate');
  const live = snapshotCamera();
  const target: CameraSnapshot = { ...live, center: [fix.lon, fix.lat], zoom: Math.max(live.zoom, ROUTE_LOCATE_ZOOM) };
  installRouteSync(routeSync(route, { kind: 'map-move', camera: target, cameraMoving: false }), 'locate');
  routeCamera.setPartial(false);
  updateRouteRecenter();
  paintYou();
  ctl.easeCameraFrom(live, target, routeMap.ROUTE_FIT_DURATION_MS);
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
  else if (a === 'settings')
    location.href = 'app-settings:'; // Capacitor cancels this top-level navigation and hands the URL to iOS, which opens this app's Settings page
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
  const tMap = nowMs(),
    mapReady = adapter.init('map', [], startCamera, placeWeight);
  mapReady.catch(() => {}); // awaited below; this only keeps an early failure from being reported as unhandled meanwhile
  const dataInit = data.init(fixtureParam === 'long' ? 'long' : fixture);
  dataInit.catch(() => {}); // awaited below, after the map is on screen
  // The stops as last loaded, kept small on this thread: the map draws them before the full stop data arrives from the worker.
  const quick = fixture ? Promise.resolve(null) : loadQuickStops();
  if (!(await mapReady)) return; // the native map failed and the page is reloading with the fallback map
  if (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') viewHook = installViewHook(adapter);
  mapIntent.writeBase({ lang: uiLang() });
  tlog('map init', tMap);
  // Keeps that copy current: written a few seconds after new stop data, or at once if the app is hidden or closed first (#149).
  const quickKeeper = fixture ? null : new QuickStopsKeeper();
  const keepQuick = () => quickKeeper?.offer(catPlaces(), placeWeight);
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
  adapter.stops!.getObstacles = mapLabelObstacles;
  console.info('[tpbus] boot: map loaded');
  // A finger's tap on a stop waits out a possible double tap before it opens. Start the stop's arrivals download now, so the cards
  // fill as the sheet comes up. A double tap leaves it unused: the download expires from the ETA gate's short reuse window.
  mapEvents.placeWarm.on((id, lid) => {
    const p = tappedPlace(id, lid);
    if (p && router.mounted !== 'route' && place?.id !== p.id) arrivalsService.prefetch(p.locations.map(l => l.id));
  });
  mapEvents.placeTap.on((tappedId, lid) => {
    if (afterData(() => mapEvents.placeTap.emit(tappedId, lid))) return; // a dot drawn from the quick copy: open it once the stop data is in
    const p = tappedPlace(tappedId, lid);
    if (!p) return;
    const id = p.id;
    if (router.mounted === 'route' && route) {
      // #46: a map tap in route mode is a map↔sheet interaction — select the tapped place's next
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
    if (place?.id === id && ctl.p > 0.02) {
      if (side && side !== selLoc) selectPlace(id, side);
      ctl.settle(0);
      return;
    } // the open place's own label or dot: bring its sheet back up from the peek
    selectPlace(id, side);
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
    rideGestureEnd();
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
  const handleRouteMove = (c: Camera, userInitiated: boolean) => {
    if (router.nav.current.kind !== 'route') return;
    if (ride) {
      // The ride's own camera never reaches here (it is applied as a scene frame). A gesture is judged when it ends (rideGestureEnd) and
      // must not write the pitched camera into the route frame, which keeps its top-down camera for when the ride ends.
      if (userInitiated && !ride.paused) ride.touched = true;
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
      rideGestureEnd();
      return;
    }
    // After Close the adapter can still report stop-stylized movement until the map repaints.
    if (!ctl.hasPlace) {
      rememberFreeCamera(c);
      return;
    }
    if (ctl.p < 0.02) {
      ctl.stop = c;
    }
  });
  mapEvents.freeMove.on((c, userInitiated = false) => {
    if (router.mounted === 'route') {
      handleRouteMove(c, userInitiated);
      if (userInitiated) ctl.schedule();
      rideGestureEnd();
      return;
    }
    if (ctl.hasPlace) ctl.free = c;
    rememberFreeCamera(c);
  });
  mapEvents.routeOverlayChange.on(() => {
    if (router.mounted !== 'route') return;
    if (!adapter.hasDrawableRoute()) {
      routeCamera.clearFlags();
      updateRouteRecenter();
    }
    updateRouteCaption(ctl.p);
  });
  mapIntent.writeViewport({ topPadding: topBarPx() });
  layout();
  const tIdle = nowMs();
  // The base source gets a short grace before reveal. The stop data loads in parallel.
  await adapter.whenBaseShown();
  tlog('map shown', tIdle);
  if (perfOn()) void adapter.whenIdle(10_000).then(() => tlog('map idle (diagnostic)', tIdle));
  router.reset({ kind: 'map', camera: snapshotCamera() }); // the root map frame's camera is the live map, not the boot placeholder
  let revealed = false;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    const splash = $('loading');
    splash.style.opacity = '0';
    const splashGone = new Promise<void>(resolve => {
      setTimeout(() => {
        splash.remove();
        resolve();
      }, 350);
    });
    adapter.showLaunchGrid(splashGone);
    tlog('boot: loading overlay removed (interactive)', tBoot);
  };
  // The map is usable before the stop data arrives: stops appear when it does, and whatever needs them waits for it (afterData).
  // A link opens a stop or a route, which needs that data, so it keeps the splash until then.
  if (!routeLink && !stopLink) reveal();
  // Lights and live buses start after the first visible frame: their layers' first draw (and feeds) stay off the launch path.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      syncSignals(settings.get().showBuses);
      adapter.buses?.setSolid(settings.get().showBuses && settings.get().bus3d);
      if (ALL_BUSES && settings.get().showBuses) startBuses(place);
    }),
  );
  syncHome(); // the zero-state sheet shows at once, and fills in when the stop data arrives
  if (!PERF_SCENARIO) startLocation(); // a fix can centre the map now and rank the zero-state sheet
  // No cache, no readable seed and no network: say so with a retry instead of an empty map (#262). Resolves once an attempt loads.
  const { index: idx, source } = await loadWithRetry(dataInit, {
    host: document.body,
    lang: () => uiLang(),
    retry: () => data.init(fixtureParam === 'long' ? 'long' : fixture),
    onError: e => console.error(`[tpbus] boot: stop data failed to load: ${String(e)}`),
  });
  tlog('boot: data.init returned', tBoot, { source });
  const tSet = nowMs();
  setIndex(idx);
  tlog('setIndex', tSet);
  // Only now has this bundle shown it works: the map is up and the stop data loaded, parsed and reached the map. Confirming at map load
  // would keep an OTA bundle whose data path is broken, since the updater only reverts an unconfirmed one.
  // Everything up to here is local (bundled seed or the cache, and a 300 ms cap on waiting for tiles), well inside the 30 s it allows.
  // A newer version this binary cannot run (#426): said in the home sheet from the last check, and again when this one answers.
  const showNativeUpdate = () =>
    void nativeVersion(isNativeApp()).then(nv => {
      const next = nativeUpdateToShow(nv);
      if (next?.minNative === nativeUpdate?.minNative) return; // what the note says is unchanged
      nativeUpdate = next;
      home.paint(); // the card in view stays
    });
  showNativeUpdate();
  void otaAppReady(__APP_VERSION__, isNativeApp(), showNativeUpdate);
  {
    // a #/stop link opens first: start its ETA download now, in parallel with the map init
    const target = stopLink && placeOf(stopLink.placeId);
    if (target && !fixture) arrivalsService.prefetch(target.locations.map(l => l.id));
  }
  console.info(`[tpbus] boot: data ready from ${source}, ${catPlaces().length} places`);
  const applyIndex = (i: StaticIndex) => {
    const ta = nowMs();
    setIndex(i); // writes the map's places too
    queueMicrotask(() => tlog('main: applyIndex (setIndex+places)', ta));
    keepQuick(); // the next launch draws the refreshed stops
    const trr = nowMs();
    routeScreen.refresh();
    tlog('  applyIndex: refreshOpenRoute', trr);
    startBuses(place);
    home.refresh();
    // with buses off, startBuses never reaches ensurePredictor: hand the predictor the new index now so it stops pinning the old one (#167)
    fleet.syncIndex();
  };
  data.onIndex = i => {
    tlog('main: refreshed index received', undefined, { source: (i.sources ?? ['tpe']).join(','), placeOpen: !!place });
    if (place || routeScreen.cardMotionEpoch !== null) {
      pendingIndex = i;
      if (place && busesPending && i.routeIdByPath && missingPathSources(i).length < missingPathSources(catIndex()).length) {
        adoptRouteIdByPath(catalog.get()!, i.routeIdByPath);
        startBuses(place);
      }
    } else applyIndex(i);
  }; // routeIdByPath is purely additive: safe to adopt under an open stop

  applyPending = () => {
    if (pendingIndex) {
      applyIndex(pendingIndex);
      pendingIndex = null;
    }
  };
  dataLoaded = true;
  resolveDataReady();
  keypad.refresh(); // the keypad can come up from now on
  home.refresh();
  if (ALL_BUSES && settings.get().showBuses) startBuses(place);
  if (PERF_SCENARIO) void startPerfScenarios();
  routeScreen.entryReady = true;
  setTimeout(() => {
    searchIndex(); // pre-warm so the first keystroke is not slow
    if (matchMedia('(pointer: coarse)').matches) routeKeyCatalog(); // and the first tap on the search box (the keypad's catalog)
  }, 1500);
  reveal();
  const pending = routeScreen.pendingEntry;
  routeScreen.dismissLoading();
  if (pending && routeScreen.open(pending.routeId, pending.requested, pending.entry)) launch.stop();
  // Launch: a #/stop link wins (a saved side of that place opens its saved side). Otherwise the view you left shows until a location fix
  // arrives, and then the map centres on you with the zero-state sheet ranked from there. No fix (denied/unavailable): the map stays.
  if (stopLink && !!placeOf(stopLink.placeId)) {
    launch.stop();
    const fav = homeStore.favorites().find(id => placeAt(id)?.id === stopLink.placeId);
    selectPlace(stopLink.placeId, fav);
  }
  // A notification tap that arrived while loading wins: the rider asked for their ride.
  const journey = pendingJourneyOpen;
  pendingJourneyOpen = null;
  if (journey) {
    launch.stop();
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
  // Every screen but the route sizes the controller for the stop sheet here, as it always did.
  const sheet = layoutModel.configureSheet(router.mounted === 'route' ? 'route' : 'stop');
  if (adapter.map && router.mounted !== 'route') mapIntent.writeViewport({ topPadding: sheet.topPx });
  applyRouteMapPadding();
  if (ride) ride.bandTop = rideBannerBottom();
  ctl.schedule();
  if (router.mounted === 'stop' && place && catIndex()) {
    renderCards();
    paintYou();
    updateCompass();
    ctl.moveTarget(stopTarget(place, selLoc), 200);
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

// ---- stop view
/** Decide column count against the main-state space; overflow remains available in the full state. */
function fitCards() {
  const sheet = $('sheet'),
    cards = $('cards'),
    content = $('card-content'),
    buses = content.querySelector<HTMLElement>('.buses');
  // The loading placeholder has no bus grid to fit or overflow to reveal.
  if (!buses) return;
  const height = sheet.style.height,
    peek = sheet.classList.contains('is-peek');
  // Measure the main-state card area: no peek layout and no extra handle height (--handle-extra is ~44px while the sheet is full-screen, which would make the area look shorter and wrongly pick the dense layout).
  const handleExtra = sheet.style.getPropertyValue('--handle-extra');
  sheet.classList.remove('is-peek');
  sheet.style.height = `${layoutModel.sheet.sheetPx}px`;
  sheet.style.setProperty('--handle-extra', '0px');
  buses?.classList.remove('dense');
  // Three columns (no destination line) only when every card's name fits in ~90px; one long name or status card keeps two columns and the list scrolls.
  if (content.scrollHeight > cards.clientHeight - 6 && buses && !buses.querySelector('.bus:not([data-compact])'))
    buses.classList.add('dense');
  sheet.style.height = height;
  if (handleExtra) sheet.style.setProperty('--handle-extra', handleExtra);
  else sheet.style.removeProperty('--handle-extra');
  sheet.classList.toggle('is-peek', peek);
}
/** Bottom of the search bar's resting position + 12. Layout-based (offset*, which ignore transforms): the bar slides away in the stop detail view and the camera padding must not follow it. */
const topBarPx = () => layoutModel.topBarPx();
/** Whether a point is in the drawn map below the top bar. Callers run with no stop sheet open, so the whole canvas is map. */
function onMapScreen(lon: number, lat: number): boolean {
  if (nativeHost) {
    const b = nativeHost.visibleBounds(); // the framing band as the native renderer projects it
    return !!b && lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north;
  }
  const m = adapter.map,
    c = m.getContainer();
  return onScreen(m.project([lon, lat]), { w: c.clientWidth, h: c.clientHeight, top: topBarPx() });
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
function nBusLoc(p: Place) {
  return [...p.locations].sort(
    (a, b) => (catIndex().visitsByLocation[b.id]?.length ?? 0) - (catIndex().visitsByLocation[a.id]?.length ?? 0),
  )[0]!.id;
}
function cameraSnapshot(c: Camera): CameraSnapshot {
  return { center: [c.center[0], c.center[1]], zoom: c.zoom, pitch: c.pitch, bearing: c.bearing };
}
function snapshotCamera(): CameraSnapshot {
  return cameraSnapshot(adapter.camera());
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
  const live = cameraSnapshot(adapter.camera());
  if (!sameCameraValue(live, route.camera)) {
    ctl.easeCameraFrom(live, { ...route.camera, center: [route.camera.center[0], route.camera.center[1]] }, 0);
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
/** The journey bar's height when it sits at the bottom (#343 review variant): the sheets stand on it and size to the space above it. */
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
  if (!adapter.map) return;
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
          placeId: place?.id ?? f.placeId,
          locationId: place ? selLoc : f.locationId,
          tab: place ? selLoc : (f.tab ?? f.locationId),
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
        const camera = ride ? f.camera : !ctl.hasPlace || f.follow === 'user' ? snapshotCamera() : f.camera;
        return {
          ...f,
          camera,
          detent: ride ? ride.detent : detentOf(ctl.p),
          listScrollTop: routeList.liveScroll() ?? f.listScrollTop,
          focusKey: routeFocusIntent(focusKeyIn($('route-sheet')), f.focusKey),
        };
      }
    }
  });
}
function syncScreenState() {
  router.mount(router.nav.current.kind);
  syncHome(); // typing a search pushes its frame without applying one: the zero-state sheet must still leave
}
function stopFrameFor(p: Place, locId: string | null, restore?: Partial<StopFrame>): StopFrame {
  const target = stopTarget(p, locId ?? nBusLoc(p), topBarPx(), stopSheetPx()); // framed for the stop sheet's height
  return {
    kind: 'stop',
    placeId: p.id,
    locationId: locId ?? nBusLoc(p),
    tab: locId ?? nBusLoc(p),
    camera: restore?.camera ?? cameraSnapshot(target),
    freeCamera: restore?.freeCamera ?? (ctl.free ? cameraSnapshot(ctl.free) : snapshotCamera()),
    detent: restore?.detent ?? (router.mounted === 'stop' ? detentOf(ctl.p) : 'half'),
    cardsScrollTop: restore?.cardsScrollTop ?? 0,
    cardsScrollLeft: restore?.cardsScrollLeft ?? 0,
    focusKey: restore?.focusKey,
  };
}
// Inferred recently-departed buses for the mounted stop (#39); a new place starts a fresh log.
let departures: DepartureLog = emptyDepartureLog();
function startStopPoller(p: Place) {
  if (poller && pollerPlaceId === p.id) return;
  departures = emptyDepartureLog();
  poller?.stop();
  pollerPlaceId = p.id;
  poller = arrivalsService.watch(
    { purpose: 'stop', locationIds: p.locations.map(x => x.id) },
    {
      onResult: (r, meta) => {
        // A search overlay may be active over the stop; the mounted place still owns this poller.
        if (place?.id !== p.id) return;
        result = r;
        departures = observeDepartures(departures, r, Date.now());
        lastError = null;
        stopUnchanged = meta.unchanged;
        stopRefresh = { phase: r.failedSources?.length ? 'partial' : r.fromReuse ? 'reused' : meta.unchanged ? 'unchanged' : 'ok' };
        const tr0 = nowMs();
        renderCards();
        tlog('renderCards after arrivals', tr0);
      },
      onError: (e, meta) => {
        if (place?.id !== p.id) return;
        lastError = String(e);
        stopRefresh = { phase: 'error', retryAt: meta.retryAt };
        renderCards();
      },
      onState: s => {
        if (place?.id !== p.id) return;
        if (s.phase === 'loading') {
          stopRefresh = { phase: 'loading' };
          renderCards();
        }
      },
    },
  );
  poller.start();
}
// Route mode shows its own buses. The experimental setting adds buses to the map and stop views.
type BusSource = City;
let roadShapeSet: RoadShapeSet | null = null;
let routeRoadBundle: RoadBundle | null = null;
let rideReminder: RideReminderUi | undefined;
let mapReminderDestination: number | undefined;
function needRoadShapes(sources: readonly string[], withOverlay = true) {
  roadShapeSet ??= new RoadShapeSet(
    loadCityShapes,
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
    loadLearnedOverlay,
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
    tr(l, '預測公車位置', 'Predict bus locations') + (busesPending ? tr(l, '（資料更新中…）', ' (updating data…)') : ''),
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
    tr(l, '省電跟車', 'Low-power follow'),
    tr(l, '使用平面的智慧跟車場景與公車，並降低動畫更新頻率。', 'Use flat Smart Follow scenes and buses with fewer animation updates.'),
  );
  $('lowpowerbtn').setAttribute('aria-checked', String(settings.get().lowPowerRide));
}
const BUS_FEEDS: Record<BusSource, (idx: StaticIndex, signal: AbortSignal) => ReturnType<typeof fetchTpeBatch>> = {
  tpe: (idx, s) => fetchTpeBatch(idx, s),
  ntpc: (idx, s) => fetchNtpcBatch(idx, s),
};
/** Perf scenario builds: the synthetic fleet (core/synthetic-fleet) instead of the live feeds, the same buses every run. */
let perfFleet: { index: StaticIndex; lines: FleetLine[]; startMs: number } | null = null;
function perfFleetFor(idx: StaticIndex) {
  if (perfFleet?.index !== idx) perfFleet = { index: idx, lines: fleetLines(idx, { max: 40 }), startMs: perfFleet?.startMs ?? Date.now() };
  return perfFleet;
}
if (FIXTURE_OFFLINE) {
  BUS_FEEDS.tpe = (idx, s) => fetchTpeBatch(idx, s, FIXTURE_FEEDS.tpe);
  BUS_FEEDS.ntpc = (idx, s) => fetchNtpcBatch(idx, s, FIXTURE_FEEDS.ntpc);
}
if (PERF_SCENARIO) {
  BUS_FEEDS.tpe = async idx => {
    const f = perfFleetFor(idx),
      now = Date.now();
    return tpeToBatch({ BusInfo: fleetRows(f.lines, f.startMs, now, { perLine: 3 }) }, now, idx);
  };
  BUS_FEEDS.ntpc = async () => ({ source: 'ntpc', publishedAt: null, receivedAt: Date.now(), fixes: [], dropped: {} });
}
/**
 * Live buses' mechanics (services/fleet, step 2.2a): the predictor and its models, the cities' GPS pollers, the View the map draws and
 * its subscription. `startBuses` below still decides what to show and attaches the view to the map's bus layer.
 */
const fleet = new FleetService({
  index: () => catIndex(),
  clock: { now: () => Date.now() },
  feeds: BUS_FEEDS,
  poller: (fetch, onBatch, o) => new BusFeedPoller(fetch, onBatch, o),
  events: (src, idx, signal) => fetchEventBatch(src, idx, signal, FIXTURE_OFFLINE ? FIXTURE_FEEDS : undefined),
  loaders: { busColors: loadBusColors },
  predictor: createPredictor({ simEnabled: Q.get('sim') !== '0', log: (msg, fields) => tlog(msg, undefined, fields) }),
  onBatch: batch => rideReminder?.vehicleReports(batch),
  onChange: () => {
    adapter.buses?.wake();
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
  journeyCity: () => rideReminder?.vehicleFeed() ?? null,
  initialShapes: () => (routeRoadBundle && roadShapeSet ? { bundle: routeRoadBundle, cities: roadShapeSet.loaded } : null),
  log: (msg, fields) => tlog(msg, undefined, fields),
  layer: () => {
    const layer = adapter.buses;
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
              const c = adapter.map.getCenter();
              return { max: tune.busMax!, lat: c.lat, lon: c.lng };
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
  if (nativeHost) {
    // The native renderer's own projection of the framing band (reported at each camera checkpoint). Before the first checkpoint, a
    // ~1 km box around the camera centre (no projection) scopes the first prediction.
    const nb = nativeHost.visibleBounds();
    const c = nativeHost.camera().center;
    const b = nb ?? { west: c[0] - 0.01, east: c[0] + 0.01, south: c[1] - 0.01, north: c[1] + 0.01 };
    const dx = (b.east - b.west) * 0.15,
      dy = (b.north - b.south) * 0.15;
    return { south: b.south - dy, west: b.west - dx, north: b.north + dy, east: b.east + dx };
  }
  const b = adapter.map.getBounds(),
    dx = (b.getEast() - b.getWest()) * 0.15,
    dy = (b.getNorth() - b.getSouth()) * 0.15;
  return { south: b.getSouth() - dy, west: b.getWest() - dx, north: b.getNorth() + dy, east: b.getEast() + dx };
}
function startBuses(p: Place | null) {
  const layer = adapter.buses;
  if (!layer || !catIndex() || routeScreen.cardMotionEpoch !== null) return;
  if (routeRoadShapesPending) {
    routeRoadShapesPending = false;
    if (routeRoadBundle && roadShapeSet) fleet.setRoadShapes(routeRoadBundle, roadShapeSet.loaded);
  }
  // What to show (core/fleet-demand: the open route's buses, or with live buses on every bus in view or those approaching the stop).
  const demand = fleetDemand({
    index: catIndex(),
    route: router.mounted === 'route' ? route : null,
    place: p && { id: p.id, locationIds: p.locations.map(l => l.id) },
    showBuses: settings.get().showBuses,
    allBuses: ALL_BUSES,
    feeds: Object.keys(BUS_FEEDS),
  });
  if (!demand) {
    stopBuses();
    return;
  }
  const wasPending = busesPending;
  busesPending = demand.pending;
  paintBusesBtn();
  if (busesPending && !wasPending)
    announce(
      tr(
        uiLang(),
        '即時公車需要先更新路線資料，完成後會自動顯示。',
        'Live buses need a route data update first; they will appear when it finishes.',
      ),
    );
  fleet.setDemand(demand);
}
/** Fetch a route's buses while its entry motion is still running; drawing them waits for `startBuses`. */
function primeRouteFeed(routeId: string) {
  const src = routeId.split(':', 1)[0]!;
  if (!adapter.buses || !fleet.hasFeed(src) || missingPathSources(catIndex()).includes(src)) return;
  fleet.prime(src);
}
// The operators' liveries (services/fleet memoises them per route); the map redraws once they load.
fleet.loadLiveries();
/** The journey bar's plate: services/fleet polls the riding city's GPS while no bus is named yet. */
function syncJourneyFeed() {
  fleet.syncJourney();
}
function stopBuses() {
  if (busesPending) {
    busesPending = false;
    paintBusesBtn();
  }
  fleet.setDemand(null);
}
function releaseStopState() {
  poller?.stop();
  poller = null;
  pollerPlaceId = null;
  pendingStopFocus = null;
  pendingStopScroll = null;
  place = null;
  selLoc = null;
  result = null;
  lastError = null;
  stopRefresh = null;
  stopUnchanged = false;
  clearStopLayers();
}
/** No stop open: the sides, islands and crossings cleared (the lanes stay: the free map's card in view draws them too). */
const NO_STOP_LAYERS: Partial<StopLayersIntent> = { sides: { locations: [], selectedId: null }, islands: [], crossings: [] };
/**
 * The map's stop layers: the sides, platforms and crossings, and with them (setLocations) the bus selection, the stop context and the
 * lanes, which the free map's card in view also draws. Every entering map, search or route frame clears them, not only the stop's unmount.
 */
function clearStopLayers() {
  mapIntent.writeStop(NO_STOP_LAYERS);
}
/** A restored card may not be rendered until arrivals return; keep focus on the sheet until it can land on the card. */
function sheetControlKey(el: Element | null): string | null {
  if (!(el instanceof HTMLElement)) return null;
  return el.dataset.focusKey ?? (el.id ? `#${el.id}` : null);
}
function stopSheetFallback(): HTMLElement | null {
  return firstVisible(
    $('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'),
    $('peek-switch'),
    $('stoprefresh'),
    $('closeplace'),
  );
}
function focusPendingStop() {
  const pending = pendingStopFocus;
  if (!pending) return;
  if (router.mounted !== 'stop' || place?.id !== pending.placeId || pending.epoch !== router.epoch) {
    pendingStopFocus = null;
    return;
  }
  const active = document.activeElement;
  const activeKey = sheetControlKey(active);
  // The Back control that started this transition is retired while arrivals load; it, the body and
  // controls hidden by the new layout are not evidence that the person moved focus somewhere else.
  const retiringBack = active instanceof HTMLElement && (active.id === 'routeback' || active.id === 'stopback');
  const hiddenRetiredControl = active instanceof HTMLElement && active.getClientRects().length === 0;
  const transient = !active || active === document.body || active === document.documentElement || retiringBack || hiddenRetiredControl;
  const fallback = stopSheetFallback();
  const fallbackKey = sheetControlKey(fallback);
  const onFallback =
    (!!fallbackKey && activeKey === fallbackKey) || (pending.fallbackKey !== undefined && activeKey === pending.fallbackKey);
  const card = byFocusKey($('card-content'), pending.key);
  const savedControl = card ? null : byFocusKey($('sheet'), pending.key);
  if (savedControl) {
    // The saved control already exists outside the arrivals strip (selected side, refresh, header).
    if (transient || onFallback) focusControl(savedControl, false);
    pendingStopFocus = null;
    return;
  }
  if (card) {
    // Only a person still on the transition/fallback target gets moved to the restored card; a
    // deliberate move to another visible control wins.
    if (transient || onFallback || active === $('cards')) {
      if (focusControl(card, false)) {
        pendingStopFocus = null;
        return;
      }
    } else {
      pendingStopFocus = null;
      return;
    }
  }
  // No card yet (delayed arrivals, or a failure/backoff): never leave focus on the body. Put it on
  // a visible sheet control immediately, but keep the saved card key for a later render.
  if (transient) {
    if (fallback && focusControl(fallback, false)) pending.fallbackKey = fallbackKey ?? undefined;
    return;
  }
  if (onFallback) {
    pending.fallbackKey = activeKey ?? pending.fallbackKey;
    return;
  }
  // A visible control elsewhere in the sheet was chosen deliberately; stop following the saved card.
  pendingStopFocus = null;
}
/** A restored card strip has no height until its arrivals render; reapply the saved scroll then, once. */
function restorePendingStopScroll() {
  const pending = pendingStopScroll;
  if (!pending) return;
  if (router.mounted !== 'stop' || place?.id !== pending.placeId || selLoc !== pending.locationId || pending.epoch !== router.epoch) {
    pendingStopScroll = null;
    return;
  }
  if (!result) return;
  const cards = $('cards');
  cards.scrollTop = pending.top;
  cards.scrollLeft = pending.left;
  pendingStopScroll = null;
}
function applyStopFrame(frame: StopFrame, reason: 'navigate' | 'back' | 'close' | 'refresh') {
  const epoch = router.epoch; // bumped by router.show
  const homeTop = home.visibleHeight(); // the zero-state sheet's top edge, where an opening stop sheet starts to rise
  sheetInput.cancel(); // a drag of the sheet never outlives a destination change (the route's unmount drops the rest of its chrome)
  ctl.cancelMotion();
  const p = placeOf(frame.placeId);
  if (!p) {
    const m: MapFrame = { kind: 'map', camera: frame.freeCamera };
    router.closeToMap(m.camera);
    router.show(router.nav.current, reason);
    return;
  }
  if (reason !== 'refresh') clearNearby();
  syncScreenState();
  const same = place?.id === p.id;
  if (!same) {
    // Never paint Stop B with Stop A's arrivals/source clock while B's first poll is still in flight.
    result = null;
    lastError = null;
    stopRefresh = null;
    stopUnchanged = false;
  }
  const nextLoc = frame.locationId ?? (same && selLoc ? selLoc : nBusLoc(p));
  if (!same || nextLoc !== selLoc) {
    $('cards').scrollTop = 0;
    $('cards').scrollLeft = 0;
  }
  place = p;
  selLoc = nextLoc;
  router.mount('stop');
  // Opening from the map, bus pushes to a native map wait for the sheet to rise (its settle holds them too): the one startBuses asks for
  // samples every bus and sets up the simulator for the stop's (20–60 ms each on a phone), in the tap before the motion could start.
  if (!ctl.hasPlace) (adapter.buses as { hold?: (on: boolean) => void } | null)?.hold?.(true);
  if (!same) startBuses(p);
  pendingStopFocus = reason === 'back' && frame.focusKey ? { placeId: p.id, key: frame.focusKey, epoch } : null;
  pendingStopScroll =
    frame.cardsScrollTop > 0 || frame.cardsScrollLeft > 0
      ? { placeId: p.id, locationId: nextLoc, epoch, top: frame.cardsScrollTop, left: frame.cardsScrollLeft }
      : null;
  router.replace({ ...frame, locationId: nextLoc, tab: nextLoc, camera: frame.camera });
  const top = topBarPx();
  $('sheet').hidden = false;
  $('sheet').classList.remove('is-route');
  $('route-sheet').hidden = true;
  $('sheet').setAttribute('aria-label', tr(uiLang(), '站位到站資訊', 'Boarding side arrivals'));
  $('handle').setAttribute('aria-label', sheetHandleLabel());
  searchCtl.closeTransient(); // a transient search overlay must not outlive its stop destination
  $('pname').textContent = nameFor(uiLang(), p.name, p.nameEn);
  renderTabs();
  renderCards(false);
  syncSaveButton();
  paintYou();
  updateCompass();
  mapIntent.writeStop({ sides: { locations: p.locations, selectedId: selLoc, labels: locLabels() } });
  mapIntent.writeRoute({ overlay: null }); // Stop mode owns the map; the saved RouteFrame redraws on Back.
  void platformsFor(p.locations.map(l => l.id)).then(fs => {
    if (router.mounted === 'stop' && place?.id === p.id) mapIntent.writeStop({ islands: fs });
  });
  void lanesFor(p.locations.map(l => l.id)).then(m => {
    if (router.mounted === 'stop' && place?.id === p.id) mapIntent.writeStop({ lanes: m });
  });
  void crossingsNear(p.locations).then(fs => {
    if (router.mounted === 'stop' && place?.id === p.id) mapIntent.writeStop({ crossings: fs });
  });
  layoutModel.configureSheet('stop', top); // the top bar as measured before the sheet was shown
  const target: Camera = { ...frame.camera, center: [frame.camera.center[0], frame.camera.center[1]] };
  if (!ctl.hasPlace) {
    if (!onMapScreen(p.lon, p.lat)) adapter.map.jumpTo(openStopMapCamera(snapshotCamera(), [p.lon, p.lat], false));
    if (stopDetent(frame.detent) === 'half') prepareSheetSlide(homeTop || drawerHeight(1, layoutModel.sizes()));
    else endSheetSlide();
    ctl.enterStop(target);
    ctl.free = { ...frame.freeCamera };
    if (stopDetent(frame.detent) !== 'half') ctl.settle(progressOf(stopDetent(frame.detent)), 240);
    startSheetSlide();
  } else {
    ctl.free = { ...frame.freeCamera };
    ctl.stop = target;
    ctl.setP(progressOf(stopDetent(frame.detent)));
    ctl.render();
  }
  history.replaceState(null, '', `#/stop/${encodeURIComponent(p.id)}`);
  startStopPoller(p);
  restorePendingStopScroll(); // existing results (if any) can take the saved scroll now
  updateNavControls();
  requestAnimationFrame(placeCompass);
  if (reason === 'back')
    setTimeout(() => {
      if (epoch !== router.epoch || router.mounted !== 'stop' || place?.id !== p.id) return;
      focusPendingStop();
      if (pendingStopFocus) return; // keep the saved card key until arrivals render
      const active = document.activeElement;
      const transient =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (active instanceof HTMLElement && (active.id === 'routeback' || active.id === 'stopback'));
      if (transient) {
        // Map-opened stops have no saved focusKey; keep keyboard/AT focus inside the restored stop.
        const selectedTab = $('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]');
        const target =
          (frame.focusKey ? byFocusKey($('tabs'), frame.focusKey) : null) ??
          firstVisible(selectedTab, $('peek-switch'), $('stoprefresh'), $('closeplace'), $('cards'));
        focusControl(target, false);
        $('sheet').scrollTop = 0;
      }
    }, 0);
}
function applyMapFrame(frame: MapFrame, reason: 'navigate' | 'back' | 'close' | 'refresh', leftSide: string | null) {
  followSuspend = NO_SUSPEND; // on the map, the route a ride was suspended on is no longer one Back away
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
  applyPending();
  updateNavControls();
  if (leftByBack) home.showStop(leftByBack.id, leftByBack);
  syncHome(); // closeRouteToMap shows this frame through router.show, not applyNavigationFrame (no post-steps)
  if (leftByBack) requestAnimationFrame(() => revealHomeCard(leftByBack.id)); // Back keeps its camera: bring the stop into the open
  requestAnimationFrame(placeCompass);
  if (reason === 'back' || reason === 'close')
    requestAnimationFrame(() => {
      // Preserve deliberate focus and leave the keyboard closed when returning to the map.
      if (router.mounted !== 'map' || router.nav.current.kind !== 'map' || !$('sheet').hidden) return;
      const active = document.activeElement;
      const transient =
        !active || active === document.body || active === document.documentElement || (active instanceof HTMLElement && !isVisible(active));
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
  adapter.setInteractive(true); // the sheet controller also sets it: it moves with the camera (step 3.5)
  history.replaceState(null, '', location.pathname + location.search);
  ctl.showFreeMap(frame.camera);
  slideSearchBar(ctl.p); // showFreeMap skips the frame loop; the sliding search bar must still land
  applyPending(); // no stop is mounted behind this destination any more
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
    ctl.cancelCameraAnimation(); // the route's own chrome goes in its unmount
  }
  router.show(frame, reason, { detail, stageCardMotion });
  syncScreenState();
  updateNavControls();
  noteRecent();
  syncHome();
  syncBrowserBackArmed(); // PR 59 review (#43): a new consumable destination re-arms the spare entry
}
/** Back reverses exactly one meaningful destination transition (‹ chip, Esc, Android/browser Back). */
function goBack() {
  if (document.querySelector('dialog[open]')) return; // a modal dialog (favorites, about) consumes its own Back/Escape
  if (ride) {
    endRide(true); // Back leaves the ride first: the one transition the user made
    return;
  }
  if (route && routeSync(route, { kind: 'back' }).cameraCmd?.kind === 'cancel') {
    sheetInput.cancel();
    routeList.cancelPending();
    adapter.map.stop();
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
      closePlace();
      return;
    }
    if (router.mounted === 'search') {
      const camera = snapshotCamera();
      router.closeToMap(camera);
      router.show(router.nav.current, 'back');
    }
    return;
  }
  applyNavigationFrame(router.nav.current, 'back');
  // PR 59 review (#43): Back from a route chosen from the transient search overlay restores that
  // overlay's query/results with the query intact over the still-mounted Stop/Route, not the bare stop.
  const overlay = searchOverlayForBack(leaving, router.nav.current);
  if (overlay) reopenSearchOverlay(overlay);
}
/** Restore the transient search overlay (query, hits, scroll) over a mounted Stop/Route (#43).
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
/** A high-level stop opening (map tap, home, search result, route row). It records the previous destination. */
function selectPlace(id: string, locId?: string) {
  reportWindow(`open ${placeOf(id)?.name ?? id}`, 700); // perf builds: what the opening's frames went on (its 520 ms settle, not a close after it)
  if (ride) suspendRide(); // before ctl.free is read below: the stop's Close-to-map camera must not be the pitched ride camera
  mapCard?.close();
  const p = placeOf(id);
  if (!p) return;
  flushPendingClose();
  const samePlace = place?.id === p.id;
  const nextLoc = locId ?? (samePlace ? selLoc : null);
  // Same mounted stop keeps its map; a different mounted stop gets a fresh top-down B anchor.
  // From map/search the live camera is the truth: ctl.free can be stale after Close. A stop off screen (search, #/stop link)
  // gets a map view at the stop instead, the same view applyStopFrame jumps to, so dragging the sheet down reveals it (#139).
  const bTarget = !samePlace && place ? stopTarget(p, nextLoc ?? nBusLoc(p)) : null;
  const free: CameraSnapshot =
    samePlace && ctl.free
      ? cameraSnapshot(ctl.free)
      : bTarget
        ? { center: [bTarget.center[0], bTarget.center[1]], zoom: MAP_VIEW.zoom, pitch: MAP_VIEW.pitch, bearing: MAP_VIEW.bearing }
        : openStopMapCamera(snapshotCamera(), [p.lon, p.lat], onMapScreen(p.lon, p.lat));
  syncCurrentFrame();
  const frame = stopFrameFor(p, nextLoc, { freeCamera: free });
  router.push(frame);
  applyNavigationFrame(router.nav.current, 'navigate');
}
/** Close-to-map always clears the exploration history; Back is the control that preserves it. */
function closePlaceNow() {
  mapCard?.close();
  if (!ALL_BUSES) stopBuses();
  const camera = router.mounted === 'route' ? snapshotCamera() : ctl.free ? cameraSnapshot(ctl.free) : snapshotCamera();
  poller?.stop();
  poller = null;
  pollerPlaceId = null;
  place = null;
  selLoc = null;
  result = null;
  lastError = null;
  stopRefresh = null;
  stopUnchanged = false;
  applyPending();
  ctl.exitStop();
  $('sheet').hidden = true;
  router.mount('map');
  mapIntent.writeStop(NO_STOP_LAYERS);
  mapIntent.writeRoute({ overlay: null });
  router.closeToMap(camera);
  applyNavigationFrame(router.nav.current, 'close');
}
/** Stop view rests at mid or full only (docs/stop-sheet-peek-design.md): a frame saved at peek comes back at mid. */
const stopDetent = (d: StopFrame['detent']): StopFrame['detent'] => (d === 'peek' ? 'half' : d);
/** The plain map over a stop being closed: flat and north up, the stop in the middle, as close as the map was (16–17.5). */
function flatOverStop(l: { lat: number; lon: number }): Camera {
  const zoom = Math.min(17.5, Math.max(16, ctl.free?.zoom ?? 16.5));
  return { center: [l.lon, l.lat], zoom, pitch: 0, bearing: 0 };
}
function closePlace() {
  cancelCardRouteEntry();
  const hadFocusInSheet = $('sheet').contains(document.activeElement);
  // The map flattens in place over the side being left, which becomes the zero-state sheet's card 0 (docs/stop-sheet-peek-design.md).
  const left = selLoc ? catIndex().locations[selLoc] : null;
  if (left) {
    // Off you now: ◎ locates again (rather than toggling 3D), and no fix pulls the camera back to you mid-close.
    if (mapMode !== 'free') setMapMode('free');
    ctl.free = flatOverStop(left);
  }
  const camera = ctl.free ? cameraSnapshot(ctl.free) : snapshotCamera();
  if (!ALL_BUSES) stopBuses();
  poller?.stop();
  poller = null;
  pollerPlaceId = null;
  place = null;
  const closeMs = ctl.closeTo(300); // the sheet and the map in one movement; the stop is left when it ends
  history.replaceState(null, '', location.pathname + location.search);
  const sheet = $('sheet');
  const finish = () => {
    sheet.classList.remove('is-leaving');
    sheet.style.removeProperty('--leave-ms');
    if (place) return syncHome(); // a stop opened inside the window: the zero-state sheet leaves again
    applyPending();
    ctl.exitStop();
    $('sheet').hidden = true;
    paintYou();
    updateCompass();
    mapIntent.writeStop(NO_STOP_LAYERS);
    mapIntent.writeRoute({ overlay: null });
    router.closeToMap(camera);
    applyNavigationFrame(router.nav.current, 'close');
    // Focus must not fall to <body> with the sheet (keyboard, screen readers), but after a drag or a tap the ⋯ button gets no ring.
    if (hadFocusInSheet) requestAnimationFrame(() => focusQuietly(currentScreenFocus(), false));
  };
  router.deferClose(finish, run => {
    const timer = setTimeout(run, closeMs + 40);
    return () => clearTimeout(timer);
  });
  // One movement: the stop sheet sinks and fades in front while the zero-state sheet rises into its peek behind it, and the map flattens.
  sheet.style.setProperty('--leave-ms', `${Math.round(closeMs)}ms`);
  sheet.classList.add('is-leaving');
  if (left) home.showStop(left.id, left);
  home.enter();
}
function applyPalette(i: number) {
  const p = palOf(i),
    st = $('sheet').style;
  st.setProperty('--c', p.c);
  st.setProperty('--tint', p.tint);
  st.setProperty('--line', p.line);
  st.setProperty('--bg', p.bg);
  $('top').style.setProperty('--line', p.line);
}
function renderTabs() {
  if (!place) return;
  const scope = $('tabs'),
    snap = snapshotFocus(scope),
    now = Date.now();
  scope.innerHTML = renderTabsHtml(place, selLoc, catIndex(), result, now, uiLang());
  if (snap)
    restoreFocus(
      scope,
      snap,
      () => scope.querySelector<HTMLElement>('.tab[aria-pressed="true"]') ?? scope.querySelector<HTMLElement>('.tab'),
      true,
    );
  const i = place.locations.findIndex(l => l.id === selLoc);
  applyPalette(Math.max(0, i));
}
function selectLocation(id: string) {
  cancelCardRouteEntry();
  if (!place || id === selLoc) return;
  selLoc = id;
  $('cards').scrollTop = 0;
  $('cards').scrollLeft = 0;
  renderTabs();
  renderCards(false);
  syncSaveButton();
  noteRecent();
  mapIntent.writeStop({ sides: { locations: place.locations, selectedId: id, labels: locLabels() } });
  ctl.moveTarget(stopTarget(place, id));
}
/** After a list/dialog choice opens a stop, put keyboard focus on the selected boarding side. The sheet
 *  starts in peek mode while its opening animation runs, so retry briefly until the tabs are laid out. */
function focusStopSide(attempt = 0, origin: Element | null = document.activeElement) {
  // With the bottom buttons switched off the side tabs never appear: land on the ⇄ side switch, else the header, without waiting.
  const target = stopSideTarget({
    tabsEnabled: settings.get().showSideTabs,
    tab: $('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'),
    switcher: $('peek-switch'),
    refresh: $('stoprefresh'),
    close: $('closeplace'),
  });
  if (focusControl(target.el, false) || !target.retry) {
    // Focus must not scroll the fixed sheet and hide the title/Back control.
    $('sheet').scrollTop = 0;
    requestAnimationFrame(() => {
      if (router.mounted === 'stop') $('sheet').scrollTop = 0;
    });
    return;
  }
  if (attempt >= 30) return;
  setTimeout(() => {
    const current = document.activeElement;
    // Keep retrying while the opening animation still hides the tabs. Stop if the person moved focus elsewhere.
    if (current && current !== origin && current !== document.body && current !== document.documentElement) return;
    focusStopSide(attempt + 1, origin);
  }, 50);
}
$('tabs').addEventListener('click', e => {
  const id = (e.target as HTMLElement).closest('button')?.dataset.id;
  if (id) selectLocation(id);
});
mapEvents.locationTap.on(selectLocation);
$('peek-switch').addEventListener('click', () => {
  if (!place || place.locations.length < 2) return;
  const i = place.locations.findIndex(l => l.id === selLoc);
  selectLocation(place.locations[(i + 1) % place.locations.length]!.id);
});
const locLabels = () =>
  (place?.locations ?? []).map(l => {
    const lab = nextStopLabel(catIndex(), l.id);
    return directionPhrase(uiLang() === 'en' ? (lab.shortEn ?? lab.short) : lab.short, lab, uiLang(), l.bearing);
  });
function renderCards(preserveScroll = true) {
  if (!place || !selLoc) return;
  const scrollTop = preserveScroll ? $('cards').scrollTop : 0,
    scrollLeft = preserveScroll ? $('cards').scrollLeft : 0,
    now = Date.now(),
    banner = $('banner'),
    loc = catIndex().locations[selLoc];
  if (!loc) return;
  const content = $('card-content'),
    cardSnap = snapshotFocus(content);
  const lab = nextStopLabel(catIndex(), selLoc);
  const shortLab = uiLang() === 'en' ? (lab.shortEn ?? lab.short) : lab.short;
  const fullLab = uiLang() === 'en' ? (lab.nextEn ?? lab.next) : lab.next;
  const direction = directionPhrase(shortLab, lab, uiLang(), loc.bearing);
  $('direction').textContent = directionPhrase(fullLab, lab, uiLang(), loc.bearing);
  const side = place.locations.findIndex(l => l.id === selLoc);
  const switcher = $<HTMLButtonElement>('peek-switch');
  switcher.hidden = place.locations.length < 2;
  $('peek-switch-label').textContent = direction;
  $('peek-switch-count').textContent = `${side + 1}/${place.locations.length}`;
  switcher.setAttribute(
    'aria-label',
    tr(
      uiLang(),
      `${direction}，第 ${side + 1} 個，共 ${place.locations.length} 個站位。切換至下一站位`,
      `${direction}, side ${side + 1} of ${place.locations.length}. Switch to the next boarding side`,
    ),
  );
  const view = presentLocation({ result, locationId: selLoc, now, lastError, unchanged: stopUnchanged, lang: uiLang(), departures });
  // 'unchanged' is reported on the single freshness line below, so it never also takes a banner row.
  const notices = view.notices.filter(n => n.kind !== 'unchanged');
  banner.hidden = notices.length === 0;
  banner.className = notices[0]?.kind ?? '';
  setText(banner, notices.map(n => n.text).join(' · '));
  if (result && result.sourceUpdatedAt !== null && Number.isFinite(result.sourceUpdatedAt))
    adapter.signals?.observeSourceClock(result.sourceUpdatedAt, now); // a feed stamp AHEAD of this device proves the device clock is behind
  // This side's own clock: on a stop served by both cities, a fresh Taipei feed must not label New Taipei arrivals as fresh (#81).
  const clock = result ? sourceClockText(view.sourceUpdatedAt, now) : null;
  // The only freshness cue is a small label under the refresh button ("1分前"), measured from the source clock. Failures and pauses still get a status row below.
  const age = result ? ageLabel(view.sourceUpdatedAt, now, uiLang()) : { text: '', stale: false },
    ageEl = $('refreshage');
  setText(ageEl, age.text);
  if (age.stale) ageEl.dataset.stale = '';
  else delete ageEl.dataset.stale;
  const feedback = refreshStatusText(stopRefresh, now, clock, uiLang()),
    quiet = !!stopRefresh && INLINE_PHASES.has(stopRefresh.phase);
  const refreshStatus = $('refreshstatus');
  setText(refreshStatus, feedback ?? '');
  refreshStatus.hidden = !feedback;
  refreshStatus.className = quiet ? 'sr' : (stopRefresh?.phase ?? ''); // quiet phases stay in the live region for screen readers but take no visual row
  const refreshButton = $<HTMLButtonElement>('stoprefresh');
  refreshButton.setAttribute('aria-busy', String(stopRefresh?.phase === 'loading'));
  const refreshLabel =
    stopRefresh?.phase === 'loading'
      ? tr(uiLang(), '正在更新到站時間', 'Updating arrival times')
      : tr(uiLang(), '重新整理到站時間', 'Refresh arrival times');
  refreshButton.setAttribute('aria-label', age.text ? `${refreshLabel}（${age.text}）` : refreshLabel);
  if (!result)
    content.innerHTML = `<div class="empty">${lastError ? '' : esc(tr(uiLang(), '載入到站時間…', 'Loading arrival times…'))}</div>`;
  else {
    content.innerHTML = renderCardsHtml(view, uiLang());
    renderTabs();
  }
  paintCardRouteLoading();
  fitCards();
  if (cardSnap) {
    // A row can disappear while the sheet is peeked; the side tabs are display:none there, so the
    // selected side's #peek-switch (same side, same label + count) is its visible control in that layout.
    // Never leave focus on the body: fall back through the strip, the selected side, and the sheet header.
    const restored = restoreFocus(
      content,
      cardSnap,
      () =>
        firstVisible(
          content.querySelector<HTMLElement>('.bus'),
          $('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'),
          $('peek-switch'),
          $('stoprefresh'),
          $('closeplace'),
        ),
      true,
    );
    if (restored && restored.dataset.focusKey !== cardSnap.key && cardSnap.routeText) {
      announce(
        tr(
          uiLang(),
          `${cardSnap.routeText} 已不在目前到站清單中，焦點已移到下一個可用控制項。`,
          `${cardSnap.routeText} is no longer in the current arrivals list; focus moved to the next available control.`,
        ),
      );
    }
  }
  if (preserveScroll) {
    $('cards').scrollTop = scrollTop;
    $('cards').scrollLeft = scrollLeft;
  }
  restorePendingStopScroll();
  updatePeekHint();
  focusPendingStop();
}
// Age visible arrival rows with their source clocks, independent of the network polls.
startDisplayRefresh(
  () =>
    router.mounted === 'route'
      ? { screen: router.mounted, routeResult: !document.hidden && !!(routeArrivals.poll?.arrivals || routeArrivals.poll?.retryAt) }
      : { screen: place ? 'stop' : 'map', stopOpen: !!place, stopResult: !!result, stopRefresh },
  { stop: renderCards, route: repaintRouteArrivals },
);
document.addEventListener('visibilitychange', repaintRouteArrivals);

function updatePeekHint() {
  const cards = $('cards');
  // The loading placeholder cannot overflow horizontally; measuring it forces the newly opened sheet to lay out.
  $('peek-scroll-hint').hidden =
    !result || !$('sheet').classList.contains('is-peek') || cards.scrollWidth - cards.clientWidth - cards.scrollLeft < 2;
}
$('cards').addEventListener('scroll', updatePeekHint, { passive: true });
/** Map-corner approximation caption: visible above the live sheet edge, retired at the full detent. */
const partialFrameText = () => tr(uiLang(), '已達最小縮放，部分站點在畫面外', 'Minimum zoom; some stops are outside the view');
function announcePartialFrame() {
  announce(partialFrameText());
}
function updateRouteCaption(p: number) {
  pushMapChrome();
  const caption = $('routecaption');
  const drawable = adapter.hasDrawableRoute();
  if (!drawable || (route && route.follow === 'user')) routeCamera.partial = false;
  // Approximate-geometry text follows drawable route geometry, not only the route screen. Partial framing stays
  // visible above a full sheet too, because it is a live truthfulness status for the chosen frame. Short-landscape
  // keeps the map column visible at full, so the approximation caption stays there too.
  const approximate = adapter.hasApproximateRouteGeometry() && tr(uiLang(), '部分路線為近似示意', 'Some route segments are approximate');
  const show = router.mounted === 'route' && drawable && (routeCamera.partial || (!!approximate && (p > -0.995 || routeSideLandscape())));
  caption.hidden = !show || !!ride; // the ride view carries no standing notes
  if (!show || ride) return;
  setText(caption, [approximate, routeCamera.partial && partialFrameText()].filter(Boolean).join(' · '));
  caption.style.bottom = `${Math.round(drawerHeight(p, layoutModel.sizes()) + journeyBottomPx() + 12)}px`;
  // In the short-landscape side-sheet layout the caption stays in the map column, clear of the recenter button.
  caption.style.maxWidth = routeSideLandscape() ? `${routeSideSheetLeft() - 84}px` : '';
}
/** The recenter button: offered whenever the camera is not already following the selected stop's next bus and has somewhere to go back to. */
function updateRouteRecenter(p = ctl.p) {
  pushMapChrome();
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
    !!ride ||
    router.mounted !== 'route' ||
    !away ||
    !adapter.hasDrawableRoute() ||
    innerHeight - journeyBottomPx() - height < ROUTE_RECENTER_MIN_MAP_PX;
  placeRideFab(height, side, !button.hidden);
  if (button.hidden) return;
  const label = tr(uiLang(), '回到下一班公車', 'Recenter on the next bus');
  button.setAttribute('aria-label', label);
  button.title = label;
  // The ◎ button (#fabs) rides the same edge, higher by the home-indicator inset, and fades out as the sheet rises past peek (the
  // ResizeObserver below): stack 10 px above where it really is while it shows, sliding down onto the sheet as it fades.
  const fabsShown = side
    ? 0
    : 1 - Math.min(1, Math.max(0, (height - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)));
  const onSheet = height + journeyBottomPx() + 14,
    aboveFabs = fabsShown > 0 ? innerHeight - $('fabs').getBoundingClientRect().top + 10 : onSheet;
  button.style.bottom = side
    ? 'calc(12px + env(safe-area-inset-bottom))'
    : `${Math.round(onSheet + fabsShown * Math.max(0, aboveFabs - onSheet))}px`;
  button.style.right = side ? `${innerWidth - routeSideSheetLeft() + 12}px` : '';
}
/** Remove every route-only map artifact before a direct map/stop/search destination swap. */
function clearRouteMapChrome() {
  suspendRide();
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
/**
 * Opening a stop, its sheet rises as one compositor transition: laid out once at its resting height and slid up from where the zero-state
 * sheet's top was, instead of growing every frame. Growing re-laid and repainted the sheet in every frame (a resized layer and its shadow
 * on iOS), and a phone's first frames of a new stop came ~150 ms apart (device log, 2026-12-02); a transition keeps moving through those.
 * The controller still steps p (the map band, the search bar, the FABs); a drag, a close or another settle ends the slide.
 */
let sheetSlide: { fromPx: number; toPx: number; anim: Animation | null; behind?: boolean } | null = null;
/** Before the open's first frame: slide up from `fromPx` (the sheet's visible height to start at) when there is room to rise. */
function prepareSheetSlide(fromPx: number) {
  endSheetSlide(); // a stop closed mid-rise (closePlaceNow renders no frame that would end it)
  const toPx = drawerHeight(0, layoutModel.sizes());
  sheetSlide =
    !ctl.reduced && typeof $('sheet').animate === 'function' && fromPx > 0 && fromPx < toPx - 8 ? { fromPx, toPx, anim: null } : null;
}
/** Once the open's settle has started: run the slide over the same time and curve (ease-out cubic). */
function startSheetSlide() {
  const s = sheetSlide,
    m = ctl.settleMotion();
  if (!s) return;
  if (!m || m.to !== 0 || ctl.dragging) return endSheetSlide();
  const anim = $('sheet').animate([{ transform: `translateY(${s.toPx - s.fromPx}px)` }, { transform: 'none' }], {
    duration: m.ms,
    easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
  });
  s.anim = anim;
  anim.onfinish = () => {
    if (sheetSlide?.anim === anim) sheetSlide = null;
  };
}
function endSheetSlide() {
  sheetSlide?.anim?.cancel();
  sheetSlide = null;
}
/**
 * The sheet height the slide holds; undefined once the settle is over (the frame sets it from p again, the same mid height). The slide
 * starts at its first frame, after the settle's clock (a slow tap on a phone), so it may still be finishing then: it runs out on its own
 * rather than snapping the rest of the way. A drag, or a settle to another detent (a close), ends it at once.
 */
function slideHeight(): number | undefined {
  const s = sheetSlide;
  if (!s) return undefined;
  const m = ctl.settleMotion();
  if (ctl.dragging || (s.anim && m && m.to !== 0)) {
    endSheetSlide();
    return undefined;
  }
  if (!s.anim || m) return s.toPx;
  if (!s.behind) {
    s.behind = true;
    const left = (s.anim.effect?.getComputedTiming().duration as number) - Number(s.anim.currentTime ?? 0);
    if (left > 0) tlog('SHEET open slide behind its settle', undefined, { ms: Math.round(left) }); // perf builds: how late its first frame was
  }
  return undefined;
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
  sheet.style.height = `${slideHeight() ?? sheetH}px`;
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
  // Peeked behind the map: keep data but stop polling until reopened. Not in stop view, which has no peek: its open starts at p=1, and the
  // pause there and resume mid-rise fetched the arrivals twice per open.
  if (place && poller) poller.setPaused(p > 0.72 && router.mounted !== 'stop');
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
    else if (!isPeek && settings.get().showSideTabs && active === $('peek-switch'))
      focusControl($('tabs').querySelector<HTMLElement>('.tab[aria-pressed="true"]'), false);

    if (router.mounted === 'route' && router.nav.current.kind === 'route') routeList.peekChanged(isPeek, routeFocusCandidate);

    updatePeekHint();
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
function refreshStop() {
  if (!place || !poller) return;
  const state = poller.refresh();
  if (state === 'started' || state === 'busy') stopRefresh = { phase: 'loading' };
  else if (state === 'backoff') stopRefresh = { phase: 'backoff', retryAt: poller.retryAt };
  else stopRefresh = { phase: 'inactive' };
  renderCards();
}
$('stoprefresh').addEventListener('click', refreshStop);
$('closeplace').addEventListener('click', closePlace);
// Stop view has no peek: a drag or fling below mid closes the stop into the zero-state sheet, as ✕ does.
sheetEvents.releaseToPeek.on(() => {
  if (router.mounted !== 'stop' || !place) return false;
  closePlace();
  return true;
});
$('handle').addEventListener('keydown', e => {
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    ctl.settle(ctl.p > 0.5 ? 0 : -1);
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (ctl.p >= -0.5 && router.mounted === 'stop' && place)
      closePlace(); // below mid is ✕ in stop view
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
  mapActive: () => !!routeScreen.pendingEntry || adapter.isRouteGestureActive(),
  onClaim: () => {
    cancelCardRouteEntry();
    interruptRouteEase();
    routeList.stopMarkerScroll();
  },
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || isImeKey(e)) return;
  if (document.querySelector('dialog[open]')) return; // native <dialog> (favorites, about) handles its own Escape
  if (pendingCardRoute) {
    e.preventDefault();
    cancelCardRouteEntry();
    return;
  }
  if (routeScreen.pendingEntry) {
    e.preventDefault();
    routeScreen.dismissLoading();
    return;
  }
  if (mapCard?.isOpen()) {
    mapCard.close();
    return;
  } // priority: dialog (its own handler) > map card > overlays/destinations
  if (keypadEscape()) {
    e.preventDefault();
    return;
  }
  if (rideSearchActive()) {
    e.preventDefault();
    closeRideSearch();
    return;
  }
  if (searchCtl.engaged) {
    e.preventDefault();
    exitSearch();
    return;
  }
  if (searchCtl.dismiss()) {
    e.preventDefault();
    return;
  }
  if (router.mounted === 'search' || router.mounted === 'route' || router.mounted === 'stop') {
    e.preventDefault();
    goBack();
  }
});

// ---- search: the box and its results list live in ui/search-controller.ts; Search as a destination, choosing a hit and Back stay here.
const qi = $<HTMLInputElement>('q'),
  res = $('results');
/** The keypad's context for a new search: distances from a usable fix (recent, not coarse) and the empty-query trunks. Frozen for the
 *  session: a location update never moves a key. */
function keypadContext(): KeypadContext {
  const cat = routeKeyCatalog();
  if (!cat) return EMPTY_CONTEXT;
  const f = userFix(),
    loc = locationService.state.get();
  // A fix the running watch delivered is current however old: a phone standing still sends no new ones.
  const live = !!f && loc.watching && !!loc.fix && loc.fix.source !== 'saved';
  const usable = keypadFixUsable(f, Date.now(), live, HOME_COARSE_M);
  // As far as a walking time is shown: the same distances rank nearby keys (within NEARBY_MAX_M only) and give routes their walk.
  const distM = usable && f ? routeDistances(catIndex(), f, WALK_MAX_STRAIGHT_M) : new Map<string, number>();
  const saved = new Set<string>();
  for (const lid of homeStore.favorites()) for (const v of catIndex().visitsByLocation[lid] ?? []) saved.add(v.routeId);
  return { at: usable && f ? { lat: f.lat, lon: f.lon } : null, distM, emptyTrunks: emptyStateTrunks(cat, usable ? distM : null, saved) };
}
/** Minutes on foot to a search hit from where the search session opened (never while riding: that fix is the moving bus). */
function searchWalkMinutes(h: SearchHit): number | null {
  const at = keypad.ctx.at;
  if (!at || ride) return null;
  if (h.kind === 'route') {
    let best: number | undefined;
    for (const id of h.routeIds) {
      const d = keypad.ctx.distM.get(id);
      if (d !== undefined && (best === undefined || d < best)) best = d;
    }
    return walkMinutes(best);
  }
  const p = placeOf(h.placeId);
  if (!p) return null;
  let best = Infinity;
  for (const l of p.locations) best = Math.min(best, distM(at.lat, at.lon, l.lat, l.lon));
  return walkMinutes(best);
}
// Before the search controller: its focus listener must see whether search was already up before that one opens the results.
const keypad = new RouteKeypad({
  input: qi,
  root: $('routekeys'),
  toggle: $<HTMLButtonElement>('q-keys'),
  results: res,
  caret: $('q-caret'),
  lang: () => uiLang(),
  side: () => settings.get().keypadSide,
  ready: () => dataLoaded,
  catalog: routeKeyCatalog,
  sessionContext: keypadContext,
  searchActive: () => !res.hidden || router.mounted === 'search',
  engaged: () => document.body.classList.contains('search-full') || rideSearchActive(),
  preferKeys: () => matchMedia('(pointer: coarse)').matches,
  feedback: haptic,
  onQuery: () => searchCtl.showFromKeypad(),
  onLayout: () => {
    fitResults();
    syncBrowserBackArmed(); // the keypad is a Back target while it is up
  },
});
/** System Back (Android, browser) on the keypad: close the 幹線 picker or 更多 first, then put the keypad away, as Back does a system
 *  keyboard. True when it took the press. */
function keypadBack(): boolean {
  if (keypadEscape()) return true;
  if (!keypad.visible) return false;
  keypad.collapse();
  return true;
}
/** Escape (a hardware key) closes the 幹線 picker or 更多 only; otherwise it does what it did before the keypad (a hardware Escape never
 *  put a system keyboard away first). */
function keypadEscape(): boolean {
  if (!keypad.panelOpen) return false;
  keypad.closePanel();
  return true;
}
/** The full-screen search panel covers the map on a phone-sized screen, upright or on its side (style.css, the same query); a wider,
 *  taller screen keeps the results as a dropdown. */
const searchCoversMap = matchMedia('(max-width: 699px), (orientation: landscape) and (max-height: 500px)');
/** Keep the results above the keypad (or its bar, where it comes to rest, not where its slide is) and inside the visual viewport, since
 *  neither the keypad nor iOS's keyboard resizes the layout. In the full-screen panel the list reaches down to them. */
function fitResults() {
  const engaged = searchCtl.engaged || rideSearchActive();
  const cover = keypad.coverPx,
    vv = window.visualViewport;
  const full = rideSearchActive() || (engaged && searchCoversMap.matches);
  if (!cover && !full) {
    res.style.maxHeight = '';
    return;
  }
  let bottom = window.innerHeight - cover;
  if (vv) bottom = Math.min(bottom, vv.height + vv.offsetTop);
  const top = $('searchbox').getBoundingClientRect().bottom + 6;
  res.style.maxHeight = `${Math.max(120, Math.round(bottom - top - 8))}px`;
}
/** Leave search from ‹, Escape or Back: the query goes, the keypad and the system keyboard go down, and what search was opened over
 *  comes back (the map it covered, or the stop or route under a search started there; while riding, the ride). */
function exitSearch() {
  if (rideSearchActive()) return closeRideSearch();
  keypad.collapse();
  searchCtl.cancelPending();
  const wasDestination = router.mounted === 'search';
  searchCtl.closeTransient();
  qi.value = '';
  qi.dispatchEvent(new Event('input')); // the keypad and the caret follow the emptied box
  searchCtl.cancelPending();
  const a = document.activeElement as HTMLElement | null;
  if (a && (a === qi || a.closest('#searchbox, #routekeys'))) a.blur();
  if (wasDestination) goBack();
  searchCtl.syncEngaged();
}
let mapSearchCtx: { layer: unknown; key: string } | null = null;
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
const searchCtl = new SearchController({
  analytics: postHogSearchQa?.analytics ?? telemetryQa?.analytics ?? measurement.analytics,
  input: qi,
  results: res,
  status: $('searchstatus'),
  index: searchIndex,
  lang: () => uiLang(),
  dataLoaded: () => dataLoaded,
  dataReady,
  setMapContext: ids => {
    // The full-screen panel covers the map: marks there could not be seen, so none are sent.
    if (ids && searchCoversMap.matches) ids = null;
    // Only when the marked stops change: a keypad tap that changes route hits only must not touch the map.
    const layer = adapter.stops,
      key = ids === null ? '' : ids.join('|') || '-';
    syncCardLanes(); // the results opened or closed
    if (mapSearchCtx?.layer === layer && mapSearchCtx.key === key) return;
    mapSearchCtx = { layer, key };
    layer?.setContext({ search: ids });
  },
  onOpen: syncBrowserBackArmed, // the transient results overlay is a consumable Back target
  enterNavigation: enterSearchNavigation,
  choose: chooseHit,
  escape: focusInput => {
    if (keypadEscape()) return;
    if (rideSearchActive()) return closeRideSearch();
    if (searchCtl.engaged) return exitSearch();
    if (searchCtl.dismiss(focusInput)) return;
    if (router.mounted === 'search' || router.mounted === 'route' || router.mounted === 'stop') goBack();
  },
  onScroll: () => {
    if (router.nav.current.kind !== 'search') return;
    router.update(f => (f.kind === 'search' ? { ...f, resultsScrollTop: res.scrollTop, resultsScrollLeft: res.scrollLeft } : f));
  },
  options: () => ({ routesFirst: keypad.mode === 'keys', routeBoost: id => nearbyBoost(keypad.ctx.distM.get(id)) }),
  onClose: () => keypad.collapse(),
  walkMinutes: searchWalkMinutes,
  focusScope: [$('searchbox'), $('routekeys')],
  clearButton: $<HTMLButtonElement>('q-clear'),
  backButton: $<HTMLButtonElement>('q-back'),
  exit: exitSearch,
  onCleared: () => {
    if (router.nav.current.kind === 'search') router.update(f => (f.kind === 'search' ? { ...f, query: '', resultsScrollTop: 0 } : f));
  },
  onEngagedChange: (engaged, hasText) => {
    // The full-screen panel (style.css), ✕ in place of ⋯ while there is text, the keypad's bar, and Back's target.
    document.body.classList.toggle('search-full', engaged);
    document.body.classList.toggle('search-text', engaged && hasText);
    syncCardLanes();
    keypad.refresh();
    fitResults();
    syncBrowserBackArmed();
  },
});
// Turning the phone while search is open can put the panel over the map or take it away: the map's search marks and the results'
// reach follow.
searchCoversMap.addEventListener('change', () => {
  if (!searchCtl.engaged) return;
  searchCtl.render();
  fitResults();
});
// A tap on the panel's empty background keeps focus in the box (the panel leaves by ‹, Escape or Back, not by a stray tap).
$('top').addEventListener('pointerdown', e => {
  if (e.target === e.currentTarget && searchCtl.engaged) e.preventDefault();
});
/** Home/Locate leave Search entirely; menu only dismisses the transient results overlay. */
function closeSearchForAction() {
  searchCtl.closeTransient();
  qi.value = '';
  if (router.mounted !== 'search') return;
  const camera = snapshotCamera();
  router.closeToMap(camera);
  router.show(router.nav.current, 'close');
}
/** Search is a destination: entering it records the current map/stop so Back can restore it exactly. */
function enterSearchNavigation() {
  const q = qi.value.trim();
  if (!q) return;
  flushPendingClose();
  if (router.nav.current.kind === 'search') {
    router.update(f =>
      f.kind === 'search' ? { ...f, query: qi.value, resultsScrollTop: res.scrollTop, resultsScrollLeft: res.scrollLeft } : f,
    );
    return;
  }
  // Search over a mounted Stop/Route is a transient overlay, not a destination: keep the visible
  // sheet, its Back chip and its router.nav.current frame authoritative until a result is chosen.
  if (place || router.nav.current.kind === 'stop' || router.nav.current.kind === 'route') return;
  syncCurrentFrame();
  const camera = snapshotCamera();
  const frame: SearchFrame = {
    kind: 'search',
    query: qi.value,
    camera,
    resultsScrollTop: res.scrollTop,
    resultsScrollLeft: res.scrollLeft,
    focusKey: 'q',
  };
  router.push(frame);
  syncScreenState();
  updateNavControls();
  syncBrowserBackArmed();
}
/** Snapshot of the transient search overlay kept when a route is chosen over a mounted Stop/Route. */
function searchOverlayState(): SearchFrame {
  return {
    kind: 'search',
    query: qi.value,
    camera: ctl.hasPlace && ctl.free ? cameraSnapshot(ctl.free) : snapshotCamera(),
    resultsScrollTop: res.scrollTop,
    resultsScrollLeft: res.scrollLeft,
    focusKey: focusKeyIn(res) ?? 'q',
  };
}
function chooseHit(h: SearchHit) {
  keypad.collapse(); // the keypad goes with the results, as the system keyboard would
  if (h.kind === 'route' && document.activeElement === qi) qi.blur(); // the full-screen panel goes too: search is no longer in use
  // a result picked while riding suspends the ride, back on the route camera (Back then returns to the route and, if the same bus is still
  // the next one to the stop, to the ride; a route result opens another route, which ends it)
  if (ride) suspendRide();
  if (h.kind === 'route') {
    routeScreen.open(h.routeId, undefined, { source: 'search', badge: { name: h.routeName, nameEn: h.routeNameEn } });
    return;
  }
  syncCurrentFrame(); // capture query + result scroll before hiding the list
  searchCtl.setOpen(false);
  qi.blur();
  setText($('searchstatus'), '');
  const p = placeOf(h.placeId);
  if (!p) return;
  // selectPlace already frames the opened stop. Jumping here would overwrite the SearchFrame's saved camera.
  selectPlace(h.placeId);
  focusStopSide();
}
document.addEventListener('pointerdown', e => {
  const t = e.target as HTMLElement;
  if (t.closest('#top') || t.closest('#routekeys')) return;
  // ◎ leaves search on its own click: going back here brings the zero-state sheet up under the finger and moves ◎ away before the
  // release, so the tap would land on something else (#328).
  if (router.mounted === 'search' && t.closest('#fabs')) return;
  if (router.mounted === 'search') goBack();
  else searchCtl.setOpen(false);
});

// ---- route mode (issues #5/#42/#43): exact route id + one direction, hosted by the existing sheet.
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
/** Apply that exact band to MapLibre; the controller adds the live drawer height at the current drag position. */
function applyRouteMapPadding() {
  if (router.mounted !== 'route') {
    ctl.setRoutePadding(null);
    return;
  }
  const used = routeMapPadding();
  if (routeSideLandscape()) {
    // The right sheet owns the right column; keep 24 px inside the usable map column edge too.
    ctl.setRoutePadding({ top: used.top, left: used.left, right: innerWidth - routeSideSheetLeft() + used.right, bottomBase: HANDLE_PX });
  } else {
    ctl.setRoutePadding({ top: used.top, left: used.left, right: used.right, bottomExtra: used.bottomExtra });
  }
}
function routeRouteSizes(): { peek: number; main: number; full: number } {
  return { peek: routePeekPx(), main: routeSheetPx(), full: routeFullPx() };
}
/** The route screen's measurements for features/route's planning (step 2.5a). */
function routeLayout(): RouteLayout {
  return {
    width: innerWidth,
    height: innerHeight,
    padding: routeMapPadding(),
    side: routeSideLandscape(),
    sideLeft: routeSideSheetLeft(),
    handlePx: HANDLE_PX,
    sizes: routeRouteSizes(),
    journeyBottom: journeyBottomPx(),
  };
}
/** Fit viewport for one detent (features/route). It mirrors the rendered padding above, including the real full-sheet band. */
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
    drawn: vehicle => adapter.buses?.displayPosition(vehicle) ?? null,
  });
}
function routeNextBusText(frame: RouteFrame) {
  const next = currentNextBus(frame)?.next;
  return next ? nextBusText(next, uiLang()) : '';
}
/** Highlight the next bus to the selected stop and say how far off it is. */
function refreshRouteBusHighlight() {
  const layer = adapter.buses;
  if (!layer || router.mounted !== 'route' || !route || !fleet.ready) {
    fleet.wantStopEvents(null, false);
    return;
  }
  const pattern = `${route.routeId}:${route.direction}` as const;
  const along = route.selectedOccurrence === null ? undefined : fleet.shapeFor(pattern)?.stopS[route.selectedOccurrence];
  const stopS = along !== undefined && Number.isFinite(along) ? along : undefined;
  layer.showDirection(pattern, stopS);
  const result = currentNextBus(route),
    found = result?.next;
  // Stop events only while a bus is near the selected stop (not while riding: the ride follows its own bus).
  fleet.wantStopEvents(route.routeId.split(':', 1)[0] as BusSource, !ride && wantsStopEvents(result));
  updateRideFab(found?.vehicle);
  if (followSuspend.kind === 'armed' && !ride) {
    // back on a suspended ride's route: the first bus named next decides, and only the same bus resumes it
    const v = resumeVerdict(followSuspend, {
      next: found?.vehicle,
      drawn: !!layer.displayPosition(followSuspend.memo.vehicle),
      now: performance.now(),
    });
    followSuspend = v.state;
    if (v.resume && startRide(v.resume)) return; // startRide refreshes this highlight for the ride
  }
  // While riding, the followed bus is the focused one, whichever bus is next to the selected stop.
  const next = ride ? { vehicle: ride.vehicle, reason: found?.vehicle === ride.vehicle ? found.reason : 'approaching' } : found;
  // The approach path follows this direction's shape; a bus still on the earlier leg is not on it.
  const shape = next?.reason === 'approaching' ? fleet.shapeFor(pattern) : null;
  // Stops along the approach, to redraw over the path; the pills' own stops have dots of their own.
  const named = new Set(adapter.routePillLids());
  const marks = shape
    ? (catIndex().sequences[pattern] ?? []).flatMap((visit, i) => {
        const s = shape.stopS[i],
          at = visit.locationId ? catIndex().locations[visit.locationId] : undefined;
        return at && s !== undefined && Number.isFinite(s) && !named.has(visit.locationId!) ? [{ s, lon: at.lon, lat: at.lat }] : [];
      })
    : [];
  layer.focusVehicle(
    next?.vehicle,
    shape && stopS !== undefined ? { shape, stopS, marks, colour: routeMap.routeDirectionColour(route.direction) } : undefined,
    found && !ride ? nextBusText(found, uiLang()) : '',
  );
}

// ---- follow-a-bus view: in route mode Smart Follow frames upcoming stops and bends.
// The bus layer calls `rideStep` once per ride step with the bus as it is about to draw it, so the camera and the bus come from one tick.
// Ride state is module-level for the prototype (not `RouteFrame.ride`): the FAB adds no history, and Back leaves the ride first.
interface RideState {
  vehicle: VehicleKey;
  routeId: string;
  direction: Direction;
  /**
   * The flight onto the bus: when it started, from which camera, from which top padding (null: already at the ride padding), and how long
   * it takes (the entry flight, or the shorter return after a look around).
   */
  flight: { at: number; from: Camera; fromTop: number | null; ms: number };
  /** A user gesture moved the camera since the last gesture end (see rideGestureEnd). */
  touched: boolean;
  /** Looking around: the view holds where the user left it until this time (performance.now ms), then flies back. 0: not looking. */
  lookUntil: number;
  /** The last camera actually applied; steps too small to see are skipped against it. */
  applied: Camera | null;
  lastStep: number;
  paused: boolean;
  zoomOffset: number;
  /** The sheet's detent before the ride, restored when it ends. */
  detent: Detent;
  lastBus: DrawnBus | null;
  /** The route smoothed for display (the followed bus is pinned to it), with its shape's local frame for lon/lat. */
  path: SmoothPath | null;
  frame: LocalFrame | null;
  /** Where the highlighted road ahead was last drawn from (route metres). */
  aheadFrom: number;
  /** The ride's line is the whole route, muted: the bus is off its route (or its progress is unknown), so there is no road "ahead". */
  aheadMuted: boolean;
  /** Top of the map band the bus is placed in: under the banner, which replaces the search bar while riding. */
  bandTop: number;
  /** Stop names of this direction, in the shape's stop order. */
  names: string[];
  /** The next stop the banner last named from the bus's progress (-2: none yet; the first one is not announced). */
  nextIndex: number;
  /** The first stop known to be still ahead of the bus (see `RideBannerInput.aheadFrom`). */
  stopAhead: number;
  /** The bus was last seen off its route and has not been back on it since (`rideOffRouteVerdict`). */
  offRoute: boolean;
  bannerKey: string;
  bannerAt: number;
  /** Everything the ride turns down in low-power mode (core/ride-power.ts), fixed for the ride: ⋯ is hidden while riding. */
  profile: RideProfile;
  smart: {
    route: SmartRoute | null;
    scene: SmartScene | null;
    next: SmartScene | null;
    halfway?: number;
    target: Camera | null;
    viewport: SmartViewport | null;
    zoomOffset: number;
    reframe: boolean;
    lastCut: number;
    /** Native map: the leg the camera was last fitted to (null: none yet). */
    leg: SmartLeg | null;
  };
}
const RIDE_BANNER_MS = 250,
  /** The highlighted road starts this far behind the bus (hidden under it); it is redrawn after the bus moves `profile.aheadStepM`. */
  RIDE_AHEAD_BACK_M = 15,
  /** Height of the banner with both lines. */
  RIDE_BANNER_PX = 64,
  /** The route overlay's own lines, hidden while riding: the ride's own line (the road ahead, or the whole route muted) replaces them. */
  RIDE_HIDDEN_LAYERS = ['rt-casing', 'rt-line', 'rt-line-approx', 'rt-chev'];

function rideBannerBottom(): number {
  return Math.round($('ride-banner').getBoundingClientRect().top + RIDE_BANNER_PX + 8);
}

function rideBandTop(): number {
  if (!ride) return ctl.routePadTop;
  const target = ride.bandTop,
    from = ride.flight.fromTop;
  if (from === null) return target;
  const k = ctl.reduced ? 1 : flightEase(performance.now() - ride.flight.at, ride.flight.ms);
  if (k >= 1) ride.flight.fromTop = null;
  return from + (target - from) * k;
}
/**
 * The ride's line, as a map line under the 3D buildings (a canvas path would be drawn over them): the road ahead of the followed bus, or,
 * while the bus is off its route, the whole route muted (thin and faint, so it reads as where the bus is meant to go, not where it is).
 */
function rideAheadSource(): GeoJSONSource | null {
  const m = adapter.map;
  if (!styleWritable(m)) return null; // MapLibre is rebuilding its style: the next step draws the line
  if (!m.getSource('ride-ahead')) {
    m.addSource('ride-ahead', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const below = adapter.buildingLayerId(),
      muted: ExpressionSpecification = ['boolean', ['get', 'muted'], false],
      width = (...stops: [number, number, number][]) =>
        [
          'interpolate',
          ['linear'],
          ['zoom'],
          ...stops.flatMap(([z, w, mutedW]) => [z, ['case', muted, mutedW, w]]),
        ] as ExpressionSpecification;
    m.addLayer(
      {
        id: 'ride-ahead-casing',
        type: 'line',
        source: 'ride-ahead',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': width([15, 7, 6], [18, 13, 10], [19, 18, 13]),
          'line-opacity': ['case', muted, 0.7, 1],
        },
      },
      below,
    );
    m.addLayer(
      {
        id: 'ride-ahead',
        type: 'line',
        source: 'ride-ahead',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': TOKENS.bus.approachHex,
          'line-width': width([15, 4, 3], [18, 8, 5], [19, 12, 7]),
          'line-opacity': ['case', muted, 0.55, 1],
        },
      },
      below,
    );
  }
  return (m.getSource('ride-ahead') as GeoJSONSource | undefined) ?? null;
}
/** Draw the road ahead from `from` (route metres), or with `muted` the whole route faint; null clears the line. One `setData` each. */
function drawRideAhead(from: number | null, muted = false) {
  const r = ride;
  if (nativeHost) {
    if (!r || !r.path || !r.frame || from === null) {
      noteRideAhead(null);
      mapIntent.writeJourney({ ahead: { points: null } });
      return;
    }
    const f = r.frame,
      pts = r.path.between(muted ? 0 : from, r.path.length).map(p => [f.lon(p.x), f.lat(p.y)] as const);
    r.aheadFrom = muted ? -Infinity : from;
    r.aheadMuted = muted;
    noteRideAhead(pts, muted);
    mapIntent.writeJourney({ ahead: { points: pts.length > 1 ? pts : null, muted } });
    return;
  }
  const src = rideAheadSource();
  if (!src) return;
  if (!r || !r.path || !r.frame || from === null) {
    noteRideAhead(null);
    src.setData({ type: 'FeatureCollection', features: [] });
    return;
  }
  const f = r.frame,
    pts = r.path.between(muted ? 0 : from, r.path.length).map(p => [f.lon(p.x), f.lat(p.y)]);
  r.aheadFrom = muted ? -Infinity : from;
  r.aheadMuted = muted;
  noteRideAhead(pts as [number, number][], muted);
  src.setData({
    type: 'FeatureCollection',
    features: pts.length > 1 ? [{ type: 'Feature', properties: { muted }, geometry: { type: 'LineString', coordinates: pts } }] : [],
  });
}
/**
 * Keep the ride's line in step with the bus: the road ahead while its progress along the route is known, redrawn every RIDE_AHEAD_STEP_M;
 * the whole route muted while it is off route. A switch either way is one redraw of the same source, so a bus that flips between the two
 * from one fix to the next never leaves a frame without a line.
 */
function syncRideLine(r: RideState, bus: DrawnBus) {
  if (!r.path || !r.frame) return; // no shape to draw (the line stays empty)
  const s = rideProgressS(bus);
  if (s === null) {
    if (!r.aheadMuted) drawRideAhead(0, true);
  } else if (r.aheadMuted || Math.abs(s - RIDE_AHEAD_BACK_M - r.aheadFrom) >= r.profile.aheadStepM) drawRideAhead(s - RIDE_AHEAD_BACK_M);
}
function setRideChrome(on: boolean) {
  const m = adapter.map;
  adapter.hideLayers(RIDE_HIDDEN_LAYERS, on);
  document.body.classList.toggle('riding', on); // hides the route sheet's notes, the search bar, ⋯ and the compass (style.css)
  closeRideSearch(false); // a ride ending under the search panel takes the panel (and the map's inert) with it
  $('ride-search').hidden = !on;
  // the signals are placed along the path the bus is pinned to, so they sit on the same road as the highlighted line
  const r = ride;
  adapter.signals?.setRide(on, on && r?.path && r.frame ? { anchor: new RouteAnchor(r.path), frame: r.frame } : null);
  // pinch and wheel zoom around the camera's centre while riding (the bus), so a zoom alone never moves the bus off its place; a handler
  // the adapter has switched off (a non-interactive mode) stays off
  for (const h of [m.scrollZoom, m.touchZoomRotate]) {
    if (!h.isEnabled()) continue;
    h.disable();
    h.enable(on ? { around: 'center' } : undefined);
  }
  if (on) {
    m.dragRotate.disable();
    m.touchZoomRotate.disableRotation();
  } else {
    m.dragRotate.enable();
    m.touchZoomRotate.enableRotation();
  }
}
/** Follow the FAB's bus. `resume`: a suspended ride coming back (features/follow), with its zoom and its pre-follow detent. */
function startRide(resume?: FollowMemo): boolean {
  const layer = adapter.buses;
  if (!layer || ride || router.mounted !== 'route' || !route || !rideFabVehicle || !catIndex()) return false;
  const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
  if (!detail) return false;
  followSuspend = NO_SUSPEND; // a new follow replaces a suspended one
  interruptRouteEase();
  adapter.stopRouteMotion();
  const now = performance.now(),
    shape = fleet.shapeFor(`${route.routeId}:${route.direction}`),
    path = shape ? new SmoothPath(shape) : null,
    prefs = settings.get(),
    profile = rideProfile(prefs.lowPowerRide);
  ride = {
    vehicle: rideFabVehicle,
    routeId: route.routeId,
    direction: route.direction,
    flight: { at: now, from: adapter.camera(), fromTop: ctl.routePadTop, ms: RIDE.flightMs },
    touched: false,
    lookUntil: 0,
    applied: null,
    lastStep: now,
    paused: false,
    zoomOffset: resume?.zoomOffset ?? 0,
    detent: resume?.detent ?? detentOf(ctl.p),
    lastBus: null,
    path,
    frame: shape?.frame ?? null,
    aheadFrom: -Infinity,
    aheadMuted: false,
    bandTop: ctl.routePadTop,
    names: detail.directions[route.direction].stops.map(s => s.name),
    nextIndex: -2,
    stopAhead: route.selectedOccurrence ?? 0, // the follow button is offered for the bus the next-bus logic places before this stop
    offRoute: false,
    bannerKey: '',
    bannerAt: -Infinity,
    profile,
    smart: {
      route:
        shape && path
          ? {
              length: path.length,
              stops: Array.from(shape.stopS),
              point: s => {
                const { x, y } = path.pointAt(s);
                return [shape.frame.lon(x), shape.frame.lat(y)];
              },
            }
          : null,
      scene: null,
      next: null,
      leg: null,
      target: null,
      viewport: null,
      zoomOffset: 0,
      reframe: false,
      lastCut: -Infinity,
    },
  };
  // the profile's map side first: a new pixel ratio resizes the map, which must not land mid-flight
  applyRideProfile(ride.profile);
  ctl.ride = { top: rideBandTop };
  layer.onRideFrame = rideStep;
  layer.setRide(ride.vehicle);
  // native: the backend reports whether the bus is in the band (gesture verdict: 16 pt, recovery: 28 pt), so the ride never projects in JS
  mapIntent.writeJourney({ watches: { vehicle: ride.vehicle, marginsPt: RIDE_WATCH_MARGINS } });
  setRideChrome(true);
  if (ctl.p < 0.98) ctl.settle(1, 300); // the sheet drops to peek: the map is the view now
  const banner = $('ride-banner');
  banner.hidden = false;
  // the band starts under a two-line banner, so a banner that grows by a line never moves the bus
  ride.bandTop = rideBannerBottom();
  updateRouteCaption(ctl.p);
  refreshRouteBusHighlight();
  updateRouteRecenter();
  if (resume) announce(tr(uiLang(), `回到跟車視角：${detail.name}`, `Back to following: ${detail.name}`));
  else announce(tr(uiLang(), '跟車視角：正在跟隨這班公車', 'Following this bus'));
  return true;
}
/** Apply a ride's profile (null: the ride ended) to the map, the bus layer and the app camera's settle time. */
function applyRideProfile(p: RideProfile | null) {
  const normal = rideProfile(false);
  mapIntent.writeJourney({ profile: p });
  adapter.buses?.setRideProfile(p ?? normal);
  // a low-power ride steps every 66 ms: the app camera must not "settle" between two steps (each settle re-places the stop labels)
  adapter.appCamera.settleMs = p ? rideSettleMs(p, COARSE_POINTER, SETTLE_MS) : SETTLE_MS;
}
function pauseRide() {
  if (!ride) return;
  applyFollow(ride, pauseFollow());
  ride.bannerKey = '';
  updateRideBanner(ride.lastBus);
  updateRouteRecenter();
}
function resumeRide() {
  if (!ride) return;
  const cam = adapter.camera();
  applyFollow(ride, resumeFollow(performance.now(), cam)); // the follow button always takes the ride back to its own zoom
  ride.bannerKey = '';
  updateRideBanner(ride.lastBus);
  updateRouteRecenter();
  adapter.buses?.kick(); // out of a low-power ride's idle sleep at once
}
// a touch, wheel or key on the route view before the resume is decided keeps the view the rider is using (Back's own tap or Escape lands
// before the mount, while the memo is only held)
for (const ev of ['pointerdown', 'wheel', 'keydown'])
  document.addEventListener(ev, () => (followSuspend = suspendOnInput(followSuspend)), { capture: true, passive: true });
/** Leave the route screen without ending the ride: torn down as `stopRide(false)`, remembered for Back. */
function suspendRide() {
  const r = ride;
  if (!r) return;
  stopRide(false);
  followSuspend = suspendFollow(r);
}
/** End the ride for good: Back or the FAB (`restore`), another direction or route, closing to the map. */
function endRide(restore: boolean) {
  followSuspend = NO_SUSPEND;
  stopRide(restore);
}
/**
 * End the ride. `restore`: ease back to the route frame's own (top-down) camera and the sheet's detent from before the ride. Without it
 * (the ride ends because the user is navigating somewhere) the camera snaps to the route camera at once, so whatever comes next (a
 * route frame snapshot, a stop's Close-to-map camera) never captures the pitched ride camera.
 */
function stopRide(restore: boolean) {
  const r = ride;
  if (!r) return;
  ride = null;
  ctl.ride = null;
  mapIntent.writeJourney({ watches: { vehicle: null } });
  applyRideProfile(null);
  const layer = adapter.buses;
  if (layer) {
    layer.setRide(null);
    layer.onRideFrame = null;
  }
  drawRideAhead(null);
  setRideChrome(false);
  $('ride-banner').hidden = true;
  if (router.mounted === 'route' && route) {
    ctl.easeCameraFrom(cameraSnapshot(adapter.camera()), route.camera, restore ? routeMap.ROUTE_FIT_DURATION_MS : 0);
    if (restore && r.detent !== 'peek') ctl.settle(progressOf(r.detent), 300);
  }
  updateRouteCaption(ctl.p);
  refreshRouteBusHighlight();
  updateRouteRecenter();
  if (restore) announce(tr(uiLang(), '已結束跟車視角', 'Stopped following the bus'));
}
/**
 * Where the ride camera places the bus on screen, and the map band between the banner and the sheet (CSS px, map canvas).
 * @deprecated GL JS only (JS projection); native uses framing watches. Removed with the GL Smart Follow path in #241.
 */
const rideBusPoint = (bus: DrawnBus | null) => (bus ? adapter.map.project([bus.displayLon, bus.displayLat]) : null);
/**
 * A gesture on the map during a ride has ended (fingers up, inertia done): keep its zoom, then by where it left the bus keep following,
 * look around (hold, then fly back), or pause (RIDE.look). Pinch and wheel zoom around the bus, so a zoom alone keeps following.
 */
function rideGestureEnd() {
  const r = ride;
  if (!r || !r.touched || r.paused || adapter.isRouteGestureActive()) return;
  r.touched = false;
  const cam = adapter.camera(),
    now = performance.now();
  // the scene controller still holds the last ride camera and re-applies it on release: hand it the user's camera instead, so a look
  // around (or a pause) stays where the user left it
  ctl.showRideCamera(cam);
  const point = nativeHost ? null : rideBusPoint(r.lastBus);
  const outOfBand = nativeHost ? nativeHost.rideBusInBand(16) === false : !!point && !inSmartBand(point, smartRideViewport(r), 16);
  const g = gestureVerdict(cam, r.applied, outOfBand);
  if (g === 'paused') {
    pauseRide();
    return;
  }
  // a gesture during the entry flight ends it where it is: the band's padding continues from where it was
  applyFollow(r, gestureEnd(r, { camera: cam, now, verdict: g, padTop: () => adapter.map.getPadding().top ?? null }));
  if (g === 'follow') {
    updateRouteRecenter();
    adapter.buses?.kick();
    return;
  }
  restartRideLookRing();
  updateRouteRecenter();
  adapter.buses?.kick(); // the return flight starts now, not at a low-power ride's next idle poll
}
/**
 * Back to the bus, at the ride's own zoom: the follow FAB while the user has zoomed the ride or is looking around, or while a gesture (or a
 * flick's inertia) has moved the view and not yet been judged, so a tap on the button mid-flick returns to the bus instead of ending it.
 */
function returnToRideBus() {
  const r = ride;
  if (!r) return;
  r.touched = false; // first: a moveend from stopping must not judge the gesture
  adapter.stopRouteGesture();
  const cam = adapter.camera(),
    now = performance.now();
  ctl.showRideCamera(cam);
  // back to the ride's own zoom too; during the entry flight the band's padding continues from where it is, as after a gesture
  applyFollow(r, returnToBus(r, { camera: cam, now, padTop: () => adapter.map.getPadding().top ?? null }));
  updateRouteRecenter();
  adapter.buses?.kick();
}
/** The follow FAB's draining ring restarts with every look-around hold. */
function restartRideLookRing() {
  const b = $('ride-fab');
  b.style.setProperty('--ride-look-ms', `${RIDE.look.holdMs}ms`);
  b.classList.remove('looking');
  void b.offsetWidth; // restart the CSS animation
  b.classList.add('looking');
}
/** The followed bus on the smoothed path (off the route, or with no path, it stays where the predictor put it). */
function pinRideBus(r: RideState, bus: DrawnBus): DrawnBus {
  const s = rideProgressS(bus);
  if (!r.path || !r.frame || s === null) return bus;
  const p = r.path.pointAt(s);
  return { ...bus, displayLon: r.frame.lon(p.x), displayLat: r.frame.lat(p.y), displayHeading: p.heading };
}
/** @deprecated GL JS only (reads the map's canvas, padding and field of view); removed with the GL Smart Follow path in #241. */
function smartRideViewport(r: RideState): SmartViewport {
  const map = adapter.map,
    cv = map.getCanvas(),
    padding = map.getPadding();
  return {
    w: cv.clientWidth,
    h: cv.clientHeight,
    top: r.bandTop,
    bottom: padding.bottom ?? 0,
    left: padding.left ?? 0,
    right: padding.right ?? 0,
    fov: map.getVerticalFieldOfView(), // the lens the map draws with: scenes are fitted for it
  };
}

/**
 * The scene is chosen once; each flight aims at that same camera even as the bus moves.
 * @deprecated GL JS Smart Follow (JS projection, per-step flight). Native uses `nativeRideStep` (planSmartLeg + one native fit); #241
 * moves GL JS onto the same intents and deletes this, so Smart Follow has one camera policy again.
 */
function smartRideCamera(r: RideState, bus: DrawnBus, now: number): Camera | null {
  const smart = r.smart;
  if (!styleWritable(adapter.map) || bus.quality === 'stale' || bus.liveAgeS > TOKENS.bus.staleAfterS) return null;
  const viewport = smartRideViewport(r);
  if (viewport.w - viewport.left - viewport.right < 64 || viewport.h - viewport.top - viewport.bottom < 86) return null;
  const s = rideProgressS(bus),
    route = smart.route;
  const point = adapter.map.project([bus.displayLon, bus.displayLat]);
  const baseline = smart.viewport;
  const resized =
    !baseline ||
    Math.abs(viewport.w - baseline.w) > 12 ||
    Math.abs(viewport.h - baseline.h) > 12 ||
    Math.abs(viewport.bottom - baseline.bottom) > 32 ||
    Math.abs(viewport.top - baseline.top) > 12 ||
    Math.abs(viewport.left - baseline.left) > 12 ||
    Math.abs(viewport.right - baseline.right) > 12;
  const flight = !!smart.target && now - r.flight.at < r.flight.ms && !smart.reframe;
  const zoomChanged = r.zoomOffset !== smart.zoomOffset;
  if (!flight || resized || zoomChanged) {
    const current = smart.scene;
    if (smart.halfway === undefined && smart.target && route && s !== null) {
      smart.halfway = smartHalfway(route, s, smart.target, viewport);
    }
    const change = current && s !== null && route ? smartSceneChange(current, s, route.length, point, viewport, smart.halfway) : null;
    const outOfView = !inSmartBand(point, viewport, 22);
    const recover = now - smart.lastCut > 850;
    const useRoute = route && s !== null && Number.isFinite(s);
    const reframe =
      !smart.target ||
      smart.reframe ||
      resized ||
      zoomChanged ||
      (useRoute
        ? !current || change === 'advance' || change === 'halfway' || (change === 'recover' && recover)
        : bus.quality === 'offRoute' && outOfView && recover);
    if (reframe) {
      let scene: SmartScene | null = null;
      if (useRoute) {
        const ready = change === 'advance' && !smart.reframe && !resized && !zoomChanged ? smart.next : null;
        scene =
          ready && s >= ready.from && s < ready.end - 10
            ? ready
            : planSmartScene(
                route,
                s,
                viewport,
                r.profile.pitch,
                r.zoomOffset,
                bus.displayHeading,
                change === 'halfway' ? 'bus' : 'previous-stop',
              );
      }
      const at: [number, number] = [bus.displayLon, bus.displayLat];
      // off the route the bus is framed with the nearest stretch of it, so the muted route stays on screen (#186)
      const target =
        scene?.camera ??
        (route && !useRoute && r.offRoute
          ? smartOffRouteCamera(route, at, viewport, r.profile.pitch, r.zoomOffset, bus.displayHeading)
          : null) ??
        smartLocalCamera(at, bus.displayHeading, r.profile.pitch, r.zoomOffset);
      if (
        smart.target &&
        !smart.reframe &&
        !zoomChanged &&
        !resized &&
        !rideCameraMoved(smart.target, target, change === 'halfway' ? r.profile.minStep : { px: 12, turnDeg: 5 })
      ) {
        return smart.target;
      }
      const first = !smart.target;
      smart.scene = scene;
      smart.halfway = scene && route && s !== null ? smartHalfway(route, s, target, viewport) : undefined;
      smart.next =
        scene && route && scene.end < route.length - 1
          ? planSmartScene(route, scene.end, viewport, r.profile.pitch, r.zoomOffset, bus.displayHeading, 'overlap')
          : null;
      smart.target = target;
      smart.viewport = viewport;
      smart.zoomOffset = r.zoomOffset;
      smart.reframe = false;
      smart.lastCut = now;
      r.flight = {
        at: now,
        from: adapter.camera(),
        fromTop: r.flight.fromTop === null ? null : (adapter.map.getPadding().top ?? 0),
        ms: first ? RIDE.flightMs : 650,
      };
    }
  }
  return smart.target;
}

/** The native ride's off-route stretch: it refits every step while it has no leg, so the route is scanned only when the bus has moved. */
const nativeOffRouteStretch = stretchCache();
/** Framing-watch margins (pt) on the followed bus: the gesture verdict's and the recovery's (see rideGestureEnd, smartLegChange). */
const RIDE_WATCH_MARGINS = [16, 28] as const;
/**
 * Smart Follow on the native map (review P1): the leg is chosen from route geometry (`planSmartLeg`), the native renderer fits it in one
 * animated command, and whether the bus is still in the band comes from its framing watch. No JS projection, no per-step camera.
 */
function nativeRideStep(host: NativeMapHost, r: RideState, bus: DrawnBus, now: number) {
  const smart = r.smart,
    route = smart.route,
    s = rideProgressS(bus),
    zoomChanged = r.zoomOffset !== smart.zoomOffset;
  const inBand = host.rideBusInBand(28);
  const change =
    smart.leg && route && s !== null ? smartLegChange(smart.leg, s, route.length, inBand) : inBand === false ? 'recover' : null;
  if (!nativeLegCut(smart, { zoomChanged, change, now })) return;
  const leg = route && s !== null ? planSmartLeg(route, s, bus.displayHeading, change === 'halfway' ? 'bus' : 'previous-stop') : null;
  const maxZoom = Math.min(RIDE.maxZoom, Math.max(RIDE.minZoom, RIDE.zoom + r.zoomOffset));
  const first = !smart.leg && !smart.target;
  // off the route (no leg) the nearest stretch of it is a preferred target, shed when it cannot fit with the bus (#186)
  const stretch = !leg && route && r.offRoute ? nativeOffRouteStretch(route, [bus.displayLon, bus.displayLat]) : null;
  const id = host.fitRide(
    leg ? leg.points : [[bus.displayLon, bus.displayLat]],
    {
      bearingDeg: leg ? leg.bearingDeg : bus.displayHeading,
      tilted: r.profile.pitch > 15,
      zoomRange: { min: Math.max(RIDE.minZoom, maxZoom - 1.15), max: maxZoom },
      marginPt: 58,
      durationMs: ctl.reduced ? 0 : first ? RIDE.flightMs : 650,
      preferred: stretch ?? undefined,
    },
    camera => {
      if (ride !== r) return;
      // the scene controller re-applies its own camera on the next sheet frame: hand it the fitted one
      ctl.adoptCamera(camera);
      // the camera the ride last set: a gesture is judged against it (a pinch in place keeps following at the new zoom)
      r.applied = camera;
    },
  );
  if (!id) return;
  applyFollow(r, legCut(smart, leg, r.zoomOffset, now));
}

function rideStep(raw: DrawnBus | null): DrawnBus | null {
  const r = ride;
  if (!r) return null;
  if (router.mounted !== 'route' || !route || route.routeId !== r.routeId || route.direction !== r.direction) {
    suspendRide();
    return null;
  }
  const now = performance.now(),
    dt = now - r.lastStep,
    bus = raw && pinRideBus(r, raw);
  r.lastStep = now;
  if (bus) r.lastBus = bus;
  r.offRoute = rideOffRouteVerdict(r.offRoute, bus);
  // The banner's words change a few times a minute; recomputing them (with the next-bus lookup) every display frame cost more than the
  // camera. A gone bus is reported at once.
  if (!bus || now - r.bannerAt >= RIDE_BANNER_MS) {
    r.bannerAt = now;
    updateRideBanner(bus);
  }
  if (bus) {
    syncRideLine(r, bus);
    // off route the stoplights stay as they were last placed: their junctions are along the route, not where the bus is
    const s = rideProgressS(bus);
    if (s !== null) adapter.signals?.setRideProgress(s);
  } else if (r.path && !r.aheadMuted) drawRideAhead(0, true);
  if (r.paused || !bus || bus.fade <= 0) return bus; // a gone or re-placed bus: the camera holds where it is
  if (adapter.isRouteGestureActive()) {
    // the user's hands are on the map: MapLibre owns the camera until the gesture ends; a flight's clock waits (a tap mid-flight must
    // not make it jump ahead on release)
    const held = holdFlight(r, now, dt); // only a running flight: a finished one must not restart from its start
    if (held) applyFollow(r, held);
    return bus;
  }
  if (r.lookUntil) {
    // looking around: hold where the user left the view, unless the bus has drifted off screen; then fly back
    const back = lookEnd(r, { now, camera: () => adapter.camera(), native: !!nativeHost });
    if (!back) return bus;
    applyFollow(r, back);
    updateRouteRecenter();
  }
  if (nativeHost) {
    nativeRideStep(nativeHost, r, bus, now);
    return bus;
  }
  const cam = smartRideCamera(r, bus, now);
  if (!cam) return bus;
  const k = ctl.reduced ? 1 : flightEase(now - r.flight.at, r.flight.ms),
    next = k < 1 ? blendCamera(r.flight.from, cam, k) : cam;
  const steady = k >= 1 && r.flight.fromTop === null;
  if (steady && !rideCameraMoved(r.applied, next, r.profile.minStep)) return bus;
  r.applied = next;
  ctl.showRideCamera(next);
  adapter.buses?.noteRideMoved(); // the map moved under a bus that stays put on the canvas: not a still view, so no idle sleep
  // Render the map now, with this camera: left to MapLibre's own next frame, the map would show the previous step's camera under a
  // canvas already projected with this one, and through a turn the road would slide under the buses drawn on the canvas. MapLibre's own
  // follow-up frame waits for the next step (renderNow).
  adapter.renderNow(0);
  return bus;
}
/**
 * The banner (`core/ride-banner.ts`): the next stop with a coarse distance, and below it the selected stop. Off the route it says so and
 * keeps the selected stop by name. The second line instead says when the ride is paused, or when the bus's GPS has gone quiet (the bus is
 * then frozen where it was last estimated). The view carries no standing notes: they crowded the map (decision 2026-11-26).
 */
function updateRideBanner(bus: DrawnBus | null) {
  const r = ride;
  if (!r || !route) return;
  const frame = route,
    lang = uiLang();
  const { title, sub, warn, next } = rideBanner({
    lang,
    bus,
    last: r.lastBus,
    shape: fleet.shapeFor(`${r.routeId}:${r.direction}`),
    names: r.names,
    selected: frame.selectedOccurrence,
    offRoute: r.offRoute,
    aheadFrom: r.stopAhead,
    paused: r.paused,
    nextBus: () => {
      const n = currentNextBus(frame)?.next;
      return n?.vehicle === r.vehicle ? n : null;
    },
  });
  if (next !== null) r.stopAhead = next;
  if (next !== null && next !== r.nextIndex) {
    if (r.nextIndex !== -2 && next < r.names.length && !rideSearchActive())
      announce(tr(lang, `下一站：${r.names[next]}`, `Next stop: ${r.names[next]}`));
    r.nextIndex = next;
  }
  const key = `${title}|${sub}|${warn}`;
  if (key === r.bannerKey) return;
  r.bannerKey = key;
  setText($('ride-title'), title);
  const subEl = $('ride-sub');
  setText(subEl, sub);
  subEl.hidden = !sub;
  subEl.classList.toggle('warn', warn);
}
/** The follow FAB: shown in route mode while a bus is highlighted (or a ride is on). It stacks above the ◎ button and the recenter button,
 *  the way the recenter button stacks above ◎ (see updateRouteRecenter). */
function placeRideFab(sheetHeight: number, side: boolean, recenterShown: boolean) {
  const b = $<HTMLButtonElement>('ride-fab');
  const show =
    router.mounted === 'route' &&
    !!route &&
    (!!ride || !!rideFabVehicle) &&
    innerHeight - journeyBottomPx() - sheetHeight >= ROUTE_RECENTER_MIN_MAP_PX;
  b.hidden = !show;
  if (!show) return;
  const on = !!ride && !ride.paused,
    looking = !!ride?.lookUntil,
    back = !!ride && !ride.paused && (looking || rideZoomed(ride.zoomOffset)),
    lang = uiLang();
  b.setAttribute('aria-pressed', String(!!ride));
  b.classList.toggle('on', on);
  b.classList.toggle('paused', !!ride?.paused);
  if (!looking) b.classList.remove('looking'); // restartRideLookRing adds it, so each hold restarts the ring
  b.classList.toggle('back', back && !looking); // zoomed: a tap returns to the bus, not the end of the ride
  const label = !ride
    ? tr(lang, '跟車視角', 'Follow this bus')
    : back
      ? tr(lang, '回到公車', 'Back to the bus')
      : ride.paused
        ? tr(lang, '繼續跟車', 'Resume following')
        : tr(lang, '結束跟車視角', 'Stop following');
  b.setAttribute('aria-label', label);
  b.title = label;
  const lift = recenterShown ? 58 : 0;
  if (side) {
    b.style.bottom = `calc(${12 + lift}px + env(safe-area-inset-bottom))`;
    b.style.right = `${innerWidth - routeSideSheetLeft() + 12}px`;
    return;
  }
  const fabsShown =
      1 -
      Math.min(
        1,
        Math.max(0, (sheetHeight - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)),
      ),
    onSheet = sheetHeight + journeyBottomPx() + 14,
    aboveFabs = fabsShown > 0 ? innerHeight - $('fabs').getBoundingClientRect().top + 10 : onSheet;
  b.style.bottom = `${Math.round(onSheet + fabsShown * Math.max(0, aboveFabs - onSheet) + lift)}px`;
  b.style.right = '';
}
/** The route view's highlighted bus changed: the FAB follows it (a running ride keeps its own bus). */
function updateRideFab(vehicle: VehicleKey | undefined) {
  if (vehicle === rideFabVehicle) return;
  rideFabVehicle = vehicle;
  updateRouteRecenter();
}
// ---- search while riding: 🔍 opens an opaque full-screen panel over the ride (style.css `body.riding.ride-search`). The ride goes on
// underneath, paused or not, so Cancel has nothing to restore; picking a result ends the ride. The panel is not a history frame: Back,
// Escape and Cancel close it before anything else.
function rideSearchActive() {
  return !!ride && document.body.classList.contains('ride-search');
}
function openRideSearch() {
  if (!ride) return;
  document.body.classList.add('ride-search');
  $('map').inert = true;
  $('sheet').inert = true;
  adapter.buses?.setRideCovered(true);
  qi.focus(); // synchronously, inside the tap: iOS raises the keyboard only then
  fitRideSearchResults();
  syncBrowserBackArmed();
  announce(tr(uiLang(), '搜尋站牌或路線，跟車仍在進行', 'Search stops or routes. Still following the bus.'));
}
/** Leave the panel. `back`: a cancel, which clears the query and returns focus to 🔍; otherwise (a result picked) only the panel goes. */
function closeRideSearch(back = true) {
  if (!document.body.classList.contains('ride-search')) return;
  document.body.classList.remove('ride-search');
  $('map').inert = false;
  $('sheet').inert = false;
  adapter.buses?.setRideCovered(false);
  res.style.maxHeight = '';
  if (!back) return;
  searchCtl.closeTransient();
  qi.value = '';
  if (!ride) return;
  $('ride-search').focus({ preventScroll: true });
  const title = $('ride-title').textContent ?? '';
  announce(tr(uiLang(), `回到跟車視角：${title}`, `Back to following: ${title}`));
}
/** iOS overlays the keyboard without resizing the layout: keep the result list inside the visible part of the screen. */
function fitRideSearchResults() {
  if (rideSearchActive()) fitResults();
}
window.visualViewport?.addEventListener('resize', fitResults);
window.visualViewport?.addEventListener('scroll', fitResults);
$('ride-search').addEventListener('click', openRideSearch);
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
$('ride-fab').addEventListener('click', () => {
  if (!ride) startRide();
  else if (!ride.paused && (ride.lookUntil || ride.touched || rideZoomed(ride.zoomOffset)))
    returnToRideBus(); // zoomed or looking around: back to the bus at the ride's zoom, never the end of the ride
  else if (ride.paused) resumeRide();
  else endRide(true);
});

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
  return adapter.isRouteGestureActive() || sheetInput.isDragging();
}
function installRouteSync(result: RouteSyncResult, reason = 'route input') {
  if (route?.cameraIntent === 'arrival' && result.state.cameraIntent !== 'arrival') routeCamera.endArrival(reason);
  router.patch('route', () => result.state);
  if (result.cameraCmd?.kind === 'cancel') ctl.cancelCameraAnimation();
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
      if (p) selectPlace(p.id, occurrence);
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
  $('route-place-toast').hidden = true;
}
function updateRoutePlacePrompt() {
  if (!route || !routePlacePrompt) return;
  const source = catIndex().routes[route.routeId];
  const label = source ? nameFor(uiLang(), source.name, source.nameEn) : route.routeId;
  $('route-place-text').textContent = tr(uiLang(), `這站不在 ${label} 路線上`, `This stop is not on route ${label}`);
  $('route-place-open').textContent = tr(uiLang(), '開啟站牌', 'Open stop');
}
function showRoutePlacePrompt(id: string) {
  clearRoutePlacePrompt();
  routePlacePrompt = id;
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
      ctl.easeCameraFrom(
        live,
        { ...placed.camera, center: [placed.camera.center[0], placed.camera.center[1]] },
        routeMap.ROUTE_FIT_DURATION_MS,
      );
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
    target = nameFor(uiLang(), item?.name ?? tr(uiLang(), '路線', 'Route'), item?.nameEn);
  } else if (previous?.kind === 'stop') {
    const item = placeOf(previous.placeId);
    target = nameFor(uiLang(), item?.name ?? tr(uiLang(), '站牌', 'Stop'), item?.nameEn);
  }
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
      const label =
        previous.kind === 'route'
          ? nameFor(uiLang(), route?.name ?? tr(uiLang(), '路線', 'Route'), route?.nameEn)
          : previous.kind === 'stop'
            ? nameFor(uiLang(), placeOf(previous.placeId)?.name ?? tr(uiLang(), '站牌', 'Stop'), placeOf(previous.placeId)?.nameEn)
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
  // Back online (#35 D5): clear the worker's ETA backoff first, then poll now instead of waiting out a backoff earned while offline.
  if (navigator.onLine) arrivalsService.connectionRestored();
  routeArrivals.connection(navigator.onLine);
  if (navigator.onLine) poller?.retryNow(); // the stop poller's own state callback paints "loading"
  repaintRouteArrivals();
}
window.addEventListener('online', connectionChanged);
window.addEventListener('offline', connectionChanged);

function repaintRouteArrivals() {
  routeArrivals.repaint();
}
function renderRouteSheet(frame: RouteFrame, detail: RouteDetail, preserveLiveScroll = false) {
  shownNextBusText = routeNextBusText(frame);
  const scope = $('route-sheet'),
    snap = snapshotFocus(scope);
  const previous = scope.querySelector<HTMLElement>('.rd-panel');
  const sameRoute = previous?.dataset.routeId === frame.routeId && Number(previous.dataset.direction) === frame.direction;
  // A fresh destination must use the new frame even when the closed sheet's hidden DOM still holds the
  // previous route and offset. Only an in-place rerender of the mounted route may keep the live scroll.
  const liveScroll = preserveLiveScroll && sameRoute ? routeList.liveScroll() : undefined;
  const keepInfoOpen = preserveLiveScroll && sameRoute && scope.querySelector<HTMLDetailsElement>('[data-route-info]')?.open;
  const match = routeContextMatch(frame, detail, frame.direction);
  const arrivals = routeArrivals.current(frame);
  scope.innerHTML = renderRouteSheetHtml(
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
    },
    arrivals?.arrivals ?? null,
    uiLang(),
  );
  presentRideRoute(frame, detail);
  const info = scope.querySelector<HTMLDetailsElement>('[data-route-info]');
  if (keepInfoOpen && info) info.open = true;
  if (frame === route) updateRouteRecenter();
  updateRouteLabels();
  updateRouteBackLabel();
  const list = routeList.list();
  if (list) {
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
    rideDestinationOccurrence: rideReminder?.destination(detail, direction),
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
  // Route mode owns its camera, so the adapter only draws the occurrence-aware overlay here.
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
  const layer = adapter.signals;
  if (!layer?.isRequested) return;
  const key = `${routeId}:${direction}`;
  if (!catIndex()?.sequences[key]?.length) {
    layer.wantRoute(null);
    return;
  }
  if (layer.routeWant === key) return;
  layer.wantRoute(key);
  void loadCityShapes(routeId.split(':')[0]!).then(b => {
    if (layer.routeWant !== key) return;
    if (!b) {
      layer.wantRoute(null);
      return;
    }
    const seq = catIndex()?.sequences[key],
      pattern = b.patterns[key];
    const points =
      pattern && seq && pattern.s.length === seq.length && pattern.h === hashIds(seq.map(v => v.locationId))
        ? decodePattern(pattern).pts
        : [];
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
  selectPlace(p.id, lid);
  focusStopSide();
}

$('route-sheet').addEventListener('click', e => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!btn || btn.disabled) return;
  if (routeScreen.pendingEntry) {
    if (btn.classList.contains('rd-back')) routeScreen.dismissLoading();
    return;
  }
  if (adapter.isRouteGestureActive() && e.detail !== 0) return;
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
      loc
        ? tr(
            uiLang(),
            saved ? `已加入收藏：${nameFor(uiLang(), loc.name, loc.nameEn)}` : `已移除收藏：${nameFor(uiLang(), loc.name, loc.nameEn)}`,
            saved
              ? `Added to favorites: ${nameFor(uiLang(), loc.name, loc.nameEn)}`
              : `Removed from favorites: ${nameFor(uiLang(), loc.name, loc.nameEn)}`,
          )
        : tr(uiLang(), saved ? '已加入收藏' : '已移除收藏', saved ? 'Added to favorites' : 'Removed from favorites'),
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
    if (!detail || !stop || adapter.isRouteGestureActive()) return;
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
      if (hiddenHeight > 0) {
        routeArrivals.noteProgrammaticScroll();
        list.scrollTop += hiddenHeight + 4;
        routeList.syncScroll(list.scrollTop);
      }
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
        if (type === 'wheel' && !adapter.isRouteGestureActive()) interruptRouteEase();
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
  selectPlace(id);
  focusStopSide();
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
  if (!place || router.mounted !== 'stop' || (pendingCardRoute && pendingCardRoute.focusKey === card.dataset.focusKey)) return;
  const routeId = card.dataset.routeId!;
  const d = Number(card.dataset.direction);
  const request = { focusKey: card.dataset.focusKey, epoch: router.epoch, placeId: place.id, locationId: selLoc };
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
    place?.id === request.placeId &&
    selLoc === request.locationId;
  await afterPaintAndIdle();
  if (!active()) return;
  // Road geometry is bundled but may be slow to read. The stop sequence remains usable without it.
  const city = routeId.split(':', 1)[0]!;
  needRoadShapes([city], false);
  await new Promise<void>(resolve => {
    const timeout = setTimeout(resolve, 450);
    void loadCityShapes(city).then(() => {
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
  const tap = locateTap(mapMode); // core/location/locate-cycle
  if (tap.kind === 'nearby') {
    locateNearby();
    return;
  }
  settings.set('map3d', tap.map3d);
  setMapMode(tap.mode);
  applyUserCamera(600);
  announce(tr(uiLang(), ...tap.announce));
});

// ---- ⋯ menu on the search bar (About, and Experiments with its Debug tab)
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
 * Links reports to the installation ID only while sharing is on (#432, #439), as `sharing` decides for this build.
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
    ? new ReportSheet({
        lang: () => uiLang(),
        snapshot: entry => {
          const platform = supportPlatform();
          const frame = entry === 'route' ? route : null;
          const live = frame && routeArrivals.current(frame)?.arrivals;
          const arrival = frame && frame.selectedOccurrence !== null ? live?.byOccurrence[frame.selectedOccurrence] : undefined;
          return reportSnapshot(
            {
              platform,
              bundle_version: __APP_VERSION__,
              renderer: nativeHost ? (platform === 'ios' ? 'ios_native' : 'android_native') : 'gl_js',
              route_id: entry === 'bus' ? ride?.routeId : frame?.routeId,
              direction: entry === 'bus' ? ride?.direction : frame?.direction,
              stop_id: entry === 'stop' ? (selLoc ?? undefined) : (frame?.selectedStopId ?? undefined),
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
      })
    : undefined;
settingsMenu.mountMenu();

// ---- menu items: favourites, bottom side buttons on/off, language, about
// 收藏站牌 raises the zero-state sheet on its 收藏 tab (it replaced the favourites dialog, #328).
$('favbtn').addEventListener('click', () => {
  if (afterData(() => $('favbtn').click())) return;
  setMenu(false);
  flushPendingClose();
  if (router.mounted === 'route') routeScreen.closeToMap();
  else if (place) closePlaceNow();
  closeSearchForAction();
  home.openTab('starred');
});
$('menulang').addEventListener('click', toggleLanguage);
let busesWanted = false;
/** Predicted signal dots (experimental) ride along with the live-bus visualiser: the bundle loads only once it is switched on, independently of the bus ETA predictor. */
let signalsLoading = false;
let signalDirectionsLoaded = false;
/** The map's visible area and the elements drawn over it matching `selectors` (px, relative to the map canvas). */
function mapChrome(selectors: readonly string[], pad: number) {
  const cv = adapter.map.getCanvas().getBoundingClientRect(),
    vis = (e: Element | null) =>
      e instanceof HTMLElement && !e.hidden && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
        ? e.getBoundingClientRect()
        : null;
  const rects = selectors
    .map(q => vis(document.querySelector(q)))
    .filter((r): r is DOMRect => !!r)
    .map(r => ({ x0: r.left - cv.left - pad, y0: r.top - cv.top - pad, x1: r.right - cv.left + pad, y1: r.bottom - cv.top + pad }));
  const tops = ['#top', '#routebar', '#maphint', ...(document.body.classList.contains('jb-top') ? ['#journey-bar'] : [])];
  const top = Math.max(0, ...tops.map(q => vis(document.querySelector(q))?.bottom ?? 0)) - cv.top + 6;
  const sh = vis($('sheet')),
    side = !!sh && sh.left > cv.left + 1; // short landscape: the sheet is beside the map, not under it
  const home = sh ? null : vis($('home')); // the zero-state sheet on the free map (#328) always sits under it
  const right = side ? sh!.left - cv.left : cv.width,
    bottom = (sh && !side ? sh.top - cv.top : home ? home.top - cv.top : cv.height) - 6;
  return { rects, band: { x0: 0, y0: top, x1: right, y1: bottom } };
}
const MAP_CONTROLS = ['#fabs', '#compass', '#menubtn', '#mapcard', '#routecaption', '#route-recenter'] as const;
/** Screen areas the map's stop labels must keep clear of, and the usable band for them. */
function mapLabelObstacles() {
  const { rects, band } = mapChrome([...MAP_CONTROLS, '.peek-stop', '.you'], 8),
    route = adapter.routeOverlayObstacles();
  return {
    rects: [...rects, ...(adapter.signals?.obstacleRects() ?? []), ...route.rects],
    segs: route.segs,
    band: { ...band, x0: 8, x1: band.x1 - 8 },
  };
}
let chromeTimer: ReturnType<typeof setTimeout> | undefined;
/** Tell the route view's pills and chip where the controls are, once the layout has settled. */
function pushMapChrome() {
  clearTimeout(chromeTimer);
  chromeTimer = setTimeout(() => {
    if (adapter?.map) mapIntent.writeRoute({ chrome: mapChrome(MAP_CONTROLS, 4) });
  }, 150);
}
let mapCard: MapCard | null = null;
/** The bottom card (a tapped light, or the chooser for overlapping stops); created once the map is up. */
function ensureMapCard(): MapCard {
  if (mapCard) return mapCard;
  const mc = (mapCard = new MapCard($('mapcard')));
  mc.onClose = () => adapter.signals?.select(null);
  mc.onExpire = () => {
    const p = adapter.signals?.repick();
    if (p) mc.showSignal(p, uiLang());
  };
  if (adapter.signals) adapter.signals.onPick = p => mc.showSignal(p, uiLang());
  mc.onChoose = o => adapter.selectDot(o.lid, o.pid);
  mc.onChange = () => adapter.stops?.schedule(0);
  mapEvents.emptyTap.on(() => {
    const open = mc.isOpen();
    mc.close();
    return open;
  });
  adapter.signals?.setOnRefresh(() => {
    if (mc.isOpen() && mc.kind === 'signal') {
      const p = adapter.signals?.repick();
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
            name: p ? (uiLang() === 'en' ? (p.nameEn ?? p.name) : p.name) : (l?.name ?? ''),
            sub: l ? (uiLang() === 'en' ? (l.nameEn ?? l.address) : l.address) || undefined : undefined,
            colour: palOf(ci).c,
          };
        }),
        uiLang(),
      ),
  );
  return mc;
}
function syncSignals(on: boolean) {
  const layer = adapter.signals;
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
  // The TSDM heads need only their own bundle; the older two-axis one feeds the debug pins and cards. Load both, neither waits for the other.
  void Promise.all([
    loadSignalState().then(b => layer.setBundle(b)),
    loadSignalDirections().then(directions => {
      if (!layer.isRequested) return;
      layer.setDirBundle(directions);
      signalDirectionsLoaded = !!directions;
    }),
  ]).finally(() => {
    signalsLoading = false;
  });
}
/** ⋯ → 數字鍵盤位置: which side of the bus route keypad the digits are on (#329). */
function syncKeypadSideButton(l: Lang = uiLang()) {
  const right = settings.get().keypadSide === 'right';
  $('keysidebtn').textContent = tr(l, `數字鍵盤位置：${right ? '右' : '左'}`, `Keypad digits: ${right ? 'right' : 'left'}`);
}
// What the menu toggles' settings drive (step 2.1b), one function per effect of features/settings' `SettingEffect`. Boot runs them all
// once in `BOOT_EFFECTS` order; afterwards a change runs only `settingEffects(now, prev)`, in the same order.
function applyKeypadSide() {
  syncKeypadSideButton();
  keypad.refresh();
}
function applySideTabs() {
  const on = settings.get().showSideTabs;
  $('sheet').classList.toggle('no-tabs', !on);
  $('tabsbtn').setAttribute('aria-checked', String(on));
}
function applyBusesButtons() {
  const buses = settings.get().showBuses;
  $('busesbtn').setAttribute('aria-checked', String(buses));
  $('menubtn').classList.toggle('live', buses);
}
/** The Experiments switches and the buses' 3D models (live buses and 3D both decide it). */
function applyBusLook() {
  paintBusesBtn();
  adapter.buses?.setSolid(settings.get().showBuses && settings.get().bus3d);
}
function applyLiveBuses() {
  const buses = settings.get().showBuses;
  syncSignals(buses);
  if (buses !== busesWanted) {
    busesWanted = buses;
    startBuses(place);
  } // only on a real change
}
/** The card area grows or shrinks with the side buttons. */
function refreshCardArea() {
  if (catIndex()) {
    ctl.schedule();
    if (place) renderCards();
  }
}
const SETTING_EFFECTS: Record<SettingEffect, () => void> = {
  keypadSide: applyKeypadSide,
  themes: () => mapIntent.writeBase({ themes: viewThemes(settings.get()) }),
  sideTabs: applySideTabs,
  busesButtons: applyBusesButtons,
  busLook: applyBusLook,
  labSwitches: paintBusesBtn,
  liveBuses: applyLiveBuses,
  cardArea: refreshCardArea,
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
  if ((!h || sheetLeaving()) && home.isShown) return homeHeight(home.visibleHeight(), home.detent); // the zero-state sheet owns them on the free map
  document.documentElement.style.setProperty('--sheet-h', `${Math.round(h)}px`);
  adapter.stops?.schedule(150);
  pushMapChrome();
  // Linear with the drag: fully visible at peek (or no sheet), fully gone at the stop-detail height and above.
  const t = Math.min(1, Math.max(0, (h - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)));
  const fabs = $('fabs');
  fabs.style.opacity = String(1 - t);
  fabs.classList.toggle('covered', t >= 0.98);
}).observe($('sheet'));
const compass = $<HTMLButtonElement>('compass'),
  poseCompassDial = mountCompassDial(compass);
function updateCompass() {
  if (!adapter.map) return;
  const b = adapter.map.getBearing(),
    free = !ctl.hasPlace || ctl.p > 0.98;
  const dial = !free && router.mounted === 'stop';
  const show = free ? Math.abs(((b + 540) % 360) - 180) > 1.5 : dial;
  const was = compass.hidden,
    wasDial = compass.classList.contains('c3d');
  compass.hidden = !show;
  compass.dataset.mode = free ? 'north' : 'info';
  compass.classList.toggle('c3d', dial);
  if (dial) poseCompassDial(adapter.map.getPitch(), b, uiLang());
  const label = free
    ? tr(uiLang(), '指北：點一下回到正北朝上', 'Compass: tap to point north')
    : tr(uiLang(), `指北：畫面上方朝${directionName(b, 'zh-Hant')}`, `Compass: Top of the map is ${directionName(b, 'en')}`);
  if (compass.getAttribute('aria-label') !== label) {
    compass.setAttribute('aria-label', label);
    compass.title = label.replace(tr(uiLang(), '指北：', 'Compass: '), '');
  }
  (compass.firstElementChild as SVGElement).style.transform = `rotate(${-b}deg)`;
  if (was !== compass.hidden || wasDial !== dial) {
    placeCompass();
    adapter.labels?.schedule(60, 'compass');
  } // pills re-place around the compass
}
/** Keep the compass clear of the search bar, an open route bar and an error hint. */
function placeCompass() {
  let top = topBarPx();
  const hint = $('maphint');
  if (!hint.hidden) top = Math.max(top, hint.getBoundingClientRect().bottom + 8);
  document.documentElement.style.setProperty('--compass-top', `${Math.round(top)}px`);
  adapter.labels?.schedule(120);
}
compass.addEventListener('click', () => {
  if (compass.dataset.mode === 'info') announce(compass.title);
  else adapter.map.easeTo({ bearing: 0, duration: 300 }, router.mounted === 'route' ? { originalEvent: { type: 'compass' } } : {});
});
/** Re-aim the stop camera (resize). */
function retarget() {
  if (place) ctl.moveTarget(stopTarget(place, selLoc));
  updateCompass();
}
// ---- location: asked for at launch and followed while the app is in front, so the dot is always on the map when we have access.
// The tracker (data/location-tracker) owns the watch, the latest fix and the last-known fix; this section turns its fixes into the dot,
// the heading, the 3D camera and the launch view.
/** Launch view (features/location's LaunchView): centres on your first fixes until someone touches the app. */
const launch = new LaunchView({
  busy: () => !!(place || route),
  view: () => {
    const c = adapter.map.getCenter();
    return { lat: c.lat, lon: c.lng, zoom: adapter.map.getZoom() };
  },
  inCoverage: at => inCoverage(at.lat, at.lon),
  centre: at => adapter.map.easeTo({ center: [at.lon, at.lat], zoom: 15.5, pitch: 0, bearing: 0, duration: 900 }),
  now: () => Date.now(),
});
const stopLaunchOnTouch = () => launch.stop();
document.addEventListener('pointerdown', stopLaunchOnTouch, { capture: true, once: true }); // someone is already using the map: never yank it away
trackInputModality(); // focusQuietly: no focus ring on a focus move after a touch
/** The "you" dot to show (features/location's `youDot`: the live fix wins over the nearby search's origin); null for no dot. */
function youView() {
  return youDot({
    live: locationService.state.get().fix,
    fix: userFix(),
    origin: nearby.origin,
    originAccuracyM: nearby.accuracy,
    now: Date.now(),
  });
}
function paintYou() {
  const v = youView();
  mapIntent.writeLocation({ you: v ? { lonLat: v.lonLat, accuracyM: v.accuracyM, stale: v.stale } : null });
}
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
    rideReminder?.riderSample(fix);
    syncJourneyFeed();
  }
  if (followsYou(mapMode)) applyUserCamera(400); // 3D keeps you centred as you move
  paintYou();
  syncHomeLocation();
  home.offerFix({ lat: f.lat, lon: f.lon, accuracy: f.accuracyM });
  if (launch.pending) launch.fix({ lat: f.lat, lon: f.lon, accuracy: f.accuracyM, takenAt: f.takenAt });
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
    if (now.fix !== prev.fix) onLocationFix(now.fix); // not on a heading, permission or watch change
  });
  const known = locationService.state.get().fix;
  if (known) onLocationFix(known); // as the tracker did for a late subscriber
  void locationService.start().then(() => {
    // Not allowed yet: launch asks nothing (#343), so the sheet doesn't claim to be locating; it offers ◎ instead.
    if (!locationService.state.get().watching && !userFix()) locationStartedAt = 0;
    syncHomeLocation();
  });
}
// ---- locate FAB cycle (core/location/locate-cycle): free → centered (blue ◎) → 3D (compass; the map turns with your heading) → centered 2D. The 3D choice is remembered
// (settings.map3d). Closing a stop flattens the map over it (docs/stop-sheet-peek-design.md), which puts the cycle back to free.
const FAB_COMPASS =
  '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 2 17 13H7z" fill="#d1344f"/><path d="M12 22 7 11h10z" fill="#8a949c"/></svg>';
function setMapMode(m: MapMode) {
  mapMode = m;
  const b = $('locate'),
    look = fabLook(m, uiLang());
  b.classList.toggle('centered', look.centered);
  b.classList.toggle('mode3d', look.mode3d);
  b.setAttribute('aria-label', look.label);
  b.title = look.label;
  if (look.icon === 'compass') {
    b.innerHTML = FAB_COMPASS;
    (b.firstElementChild as SVGElement).style.transform = `rotate(${-adapter.map.getBearing()}deg)`;
  } else if (!b.classList.contains('busy')) b.innerHTML = ICON_LOCATE;
}
/** Put the map (or, with a stop open, the peek's free camera) on you: 2D north-up, or tilted and facing your heading in 3D. */
function applyUserCamera(duration: number) {
  const f = userFix();
  if (!f) return;
  const cam = userCamera({ fix: f, mode: mapMode, current: adapter.camera(), heading: userHeading(), showBuses: settings.get().showBuses });
  if (ctl.hasPlace) {
    ctl.free = cam;
    ctl.schedule();
  } else adapter.map.easeTo({ ...cam, duration });
}
/** Compass turns arrive many times a second: each ease carries on the one still running (MapLibre's `easeId`, deprecated in its types
 *  but honoured in 6.x; check again on a MapLibre upgrade), so the map sees one movestart…moveend per turn, not one per compass event. */
const HEADING_EASE = 'tpbus-heading';
function followHeading(h: number) {
  if (ctl.hasPlace) {
    ctl.free = { ...(ctl.free ?? adapter.camera()), bearing: h };
    ctl.schedule();
  } else adapter.map.easeTo({ bearing: h, duration: 150, easing: t => t, easeId: HEADING_EASE });
}
/** A pan, pinch or rotate of the person's own since the map last came to rest (the zero-state sheet may then rank from the map centre).
 *  ◎ clears it: the person's fix wins over a pan that ends after the press. */
let userMovedMap = false;
void whenMap(() => {
  for (const ev of ['dragstart', 'rotatestart', 'pitchstart'])
    adapter.map.on(ev as 'dragstart', (e: any) => {
      if (e.originalEvent) userMovedMap = true;
      const m = afterGesture(mapMode, !!e.originalEvent);
      if (m !== mapMode) setMapMode(m);
    });
  adapter.map.on('zoomstart', (e: { originalEvent?: unknown }) => {
    if (e.originalEvent) userMovedMap = true;
  });
  adapter.map.on('moveend', () => {
    const m = adapter.map;
    home.mapZoom(m.getZoom()); // zoomed out to a district: no highlight for the card in view
    if (!userMovedMap) return;
    userMovedMap = false;
    const c = m.getCenter(),
      pad = m.getPadding();
    // The middle of the map the person sees, between the search bar and the sheet (the camera's band can sit a little off it).
    home.mapMoved(
      visibleCentre(
        { center: { lat: c.lat, lon: c.lng }, zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() },
        { padTop: pad.top ?? 0, padBottom: pad.bottom ?? 0, ...layoutModel.homeBand() },
      ),
      true,
      m.getZoom(),
    );
  });
});
// Typing a search: the zero-state sheet steps aside for the keyboard and the results.
qi.addEventListener('focus', () => home.setAway(true));
qi.addEventListener('blur', e => !keypad.holdsFocus(e) && home.setAway(false));
void whenMap(() => {
  adapter.map.on('rotate', () => {
    const n = $('locate').firstElementChild as SVGElement | null;
    if (mapMode === '3d' && n) n.style.transform = `rotate(${-adapter.map.getBearing()}deg)`;
  });
  adapter.map.on('rotate', updateCompass);
  adapter.map.on('pitch', updateCompass);
  adapter.map.on('moveend', updateCompass);
});
function whenMap(f: () => void) {
  const t = setInterval(() => {
    if (adapter.map) {
      clearInterval(t);
      f();
    }
  }, 100);
}

/** Perf scenario builds: the bus nearest the selected stop among those approaching it on the open route, estimate or not. */
function perfRideCandidate(): VehicleKey | undefined {
  if (!route) return undefined;
  return currentNextBus(route)
    ?.candidates.filter(c => c.reason === 'approaching' && c.distanceM !== null)
    .sort((a, b) => a.distanceM! - b.distanceM!)[0]?.vehicle;
}
/** Perf scenario builds: once the map has settled after boot, play the scenarios (ui/perf-runner). */
async function startPerfScenarios() {
  await adapter.whenIdle(10_000);
  await new Promise(r => setTimeout(r, 3000));
  const { runPerfScenarios } = await import('./ui/perf-runner');
  let renders = 0;
  if (!nativeHost) adapter.map.on('render', () => renders++);
  await runPerfScenarios(
    {
      jumpTo: c => adapter.map.jumpTo(c),
      easeTo: (c, ms) => adapter.map.easeTo({ ...c, duration: ms }),
      frames: () => (nativeHost ? nativeHost.frames() : renders),
      ...(nativeHost
        ? {
            phaseExtras: async () => ({
              ...(await nativeHost.phaseExtras()),
              cdShown: adapter.signals?.takeCountdownsShown() ?? -1,
              smart: ride ? 1 : 0,
            }),
            buses: 'on' as const,
          }
        : {}),
      home: { ...FIXTURE_VIEW, center: [FIXTURE_VIEW.center[0], FIXTURE_VIEW.center[1]] },
      index: () => catIndex(),
      places: () => catPlaces(),
      fleet: () => perfFleetFor(catIndex()).lines,
      selectPlace: id => selectPlace(id),
      openRoute: (id, dir, loc) => void routeScreen.open(id, dir, { contextLocationId: loc }),
      rideReady: () => router.mounted === 'route' && !ride && !!(rideFabVehicle ?? perfRideCandidate()),
      riding: () => !!ride,
      startRide: () => {
        const via = rideFabVehicle ? 'button' : 'nearest-approaching';
        rideFabVehicle ??= perfRideCandidate();
        startRide();
        return via;
      },
      closeToMap: closeEverythingToMap,
      mapMode: nativeHost ? 'native' : import.meta.env.VITE_PERF_MAP === 'none' ? 'none' : 'gl',
      glCalls: adapter.noMap?.glCalls,
    },
    PERF_SCENARIO,
    String(import.meta.env.VITE_PERF_BUILD_ID ?? 'unset'),
  );
}
if (debugEnabled()) {
  mountDebug($('labs-debug'), () => $<HTMLDialogElement>('labs').close(), { labelsAvoidBusPaths, setLabelsAvoidBusPaths });
  $('labstabs').hidden = false;
}
/** End a ride, close a route and close a stop: back to the bare map (the perf hooks and the diagnostics surface). */
function closeEverythingToMap() {
  endRide(false);
  if (router.mounted === 'route' || route) routeScreen.closeToMap();
  if (place) closePlace();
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
      bridgeTrace: () => (adapter as { bridgeRecords?: () => unknown }).bridgeRecords?.() ?? [],
      fit: { fitStopCamera, projectOffset, rotate },
      routeMap,
      routeOverlayInput: () =>
        route ? routeOverlayInput(buildRouteDetail(catIndex(), route.routeId, uiLang())!, route.direction, route) : null,
      ctl,
      adapter,
      selectPlace,
      closePlace,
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
      ride: () => ride,
      /** The bus the follow FAB would follow now: the route view's highlighted next bus (updateRideFab). */
      rideFabVehicle: () => rideFabVehicle,
      startRide,
      stopRide,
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
      get route() {
        return route;
      },
      get routeDetail() {
        return route ? buildRouteDetail(catIndex(), route.routeId, uiLang()) : null;
      },
      buildRouteDetail: (id: string) => buildRouteDetail(catIndex(), id, uiLang()),
      get place() {
        return place;
      },
      get selLoc() {
        return selLoc;
      },
      get result() {
        return result;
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
      get routeFocusVisible() {
        return adapter?.isRouteFocusVisible() ?? true;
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
      /** Location as the app holds it, renderer-neutral (flows for #387/#389): the ◎ mode, the live fix and heading, a ◎ request in
       *  flight, the "you" dot it asks the map to show, and the camera. */
      get location() {
        return { mode: mapMode, fix: userFix(), heading: userHeading(), pending: nearby.pending, you: youView(), camera: snapshotCamera() };
      },
      /** A tap on a place's label (no side), or on one side's dot, as the map reports it. */
      tapPlace: (id: string, lid?: string) => mapEvents.placeTap.emit(id, lid),
      get hint() {
        return nearby.hint;
      },
      get stopState() {
        return { refresh: stopRefresh, unchanged: stopUnchanged, result };
      },
      search: (q: string) => search(searchIndex(), q, 20, uiLang()),
      HANDLE_PX,
      data,
    },
    createDiagnostics({
      nav: () => router.nav,
      mounted: () => router.mounted,
      stop: () =>
        place ? { placeId: place.id, locId: selLoc, refresh: stopRefresh, unchanged: stopUnchanged, hasResult: result !== null } : null,
      route: () =>
        route
          ? { routeId: route.routeId, direction: route.direction, truncated: routeCamera.truncated, partial: routeCamera.partial }
          : null,
      home: () => home.debugState(),
      follow: () => (ride ? { routeId: ride.routeId, direction: ride.direction, paused: ride.paused } : null),
      followSuspended: () => suspendSummary(followSuspend),
      view: () => viewHook,
      bridge: () => (adapter as { bridgeRecords?: () => unknown[] }).bridgeRecords?.() ?? [],
      lang: () => uiLang(),
      openStop: (placeId, locId) => selectPlace(placeId, locId),
      openRoute: (routeId, direction) => void routeScreen.open(routeId, direction),
      back: goBack,
      closeToMap: closeEverythingToMap,
      setLanguage,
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
    selectPlace(p.id);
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
    const m = document.getElementById('loadmsg');
    if (m) m.textContent = tr(uiLang(), '載入失敗：', 'Loading failed: ') + String(e);
    else toast(tr(uiLang(), '站牌資料載入失敗：', 'Could not load stops: ') + String(e), 8000); // the map was already showing
    console.error(`[tpbus] boot failed: ${String(e)}\n${e?.stack ?? ''}`);
  });

// ---- system Back: the spare browser history entry and the Back chain (#43)
/** One spare browser entry makes hardware/browser Back land in the app and use the same transition as ‹/Esc. */
let browserBackArmed = history.state?.tpbusBack === true;
/** Whether the spare entry is currently present: a system Back consumes it until a transition re-arms it. */
function ensureBrowserBackArmed() {
  if (browserBackArmed) return;
  try {
    history.pushState({ tpbusBack: true }, '', location.href);
    browserBackArmed = true;
  } catch {
    /* file/native shells may refuse */
  }
}
function hasSystemBackTarget(): boolean {
  if (homeRaised()) return true;
  return systemBackConsumable({
    screen: router.mounted,
    stackDepth: router.nav.stack.length,
    dialog: !!document.querySelector('dialog[open]'),
    menu: settingsMenu.isOpen,
    searchOverlay: searchCtl.engaged || rideSearchActive(), // the full-screen panel is up even with no results (an empty query)
    keypad: keypad.visible,
  });
}
/** Keep a spare browser history entry while Back can dismiss an overlay or destination (#43). */
function syncBrowserBackArmed() {
  if (hasSystemBackTarget()) ensureBrowserBackArmed();
}
/** Dismiss the top overlay first, then reverse one destination through the shared Back transition. */
function consumeSystemBack() {
  const openDialog = document.querySelector('dialog[open]');
  if (!openDialog && keypadBack()) return; // picker, then the keypad itself, before the search under it
  if (reportSheet?.isOpen) reportSheet.close();
  else if (rideSearchActive()) closeRideSearch();
  else if (openDialog) (openDialog as HTMLDialogElement).close();
  else if (settingsMenu.isOpen) setMenu(false, true);
  else if (searchCtl.engaged)
    exitSearch(); // Back leaves the full-screen panel, as ‹ does
  else if (homeRaised())
    home.settle(1); // Back lowers the zero-state sheet to peek before it leaves the app
  else goBack();
}
/** The zero-state sheet is above peek on the free map: Back lowers it first. */
function homeRaised() {
  return home.isShown && home.detent !== 1 && router.mounted === 'map';
}
function armBrowserBack() {
  ensureBrowserBackArmed();
  addEventListener('popstate', () => {
    browserBackArmed = false; // this system Back consumed the spare entry
    const url = location.pathname + location.search; // never re-arm with a deep-link stop hash
    try {
      history.replaceState(null, '', url);
    } catch {
      /* ignore */
    }
    consumeSystemBack();
    // Re-arm only while Back still has an app-internal destination or overlay to consume. At the
    // true root (free map, empty history, no overlay) the spent entry is not replaced, so the
    // browser/WebView handles the next Back — leaving the page or exiting the app — instead of
    // every Back being swallowed and re-armed forever. The next navigation re-arms it.
    syncBrowserBackArmed();
  });
}
armBrowserBack();
// MainActivity asks the page first; cancel only if it actually owns this Back press.
addEventListener('tpbus:android-back', event => {
  if (!hasSystemBackTarget()) return;
  event.preventDefault();
  consumeSystemBack();
});
// ---- ride reminder bridge (the journey bar)
const rideFixture = fixtureRideReminder();
const rideReminderBridge = rideFixture ?? nativeRideReminder();
if (rideReminderBridge) {
  rideReminder = new RideReminderUi(rideReminderBridge, {
    bar: $('journey-bar'),
    language: () => uiLang(),
    changed: () => {
      syncJourneyFeed();
      if (router.mounted !== 'route' || !route || !rideReminder) return;
      const detail = buildRouteDetail(catIndex(), route.routeId, uiLang());
      if (!detail) return;
      const occurrence = rideReminder.destination(detail, route.direction);
      if (occurrence === mapReminderDestination) return;
      mapReminderDestination = occurrence;
      mapIntent.writeRoute({ overlay: routeOverlayInput(detail, route.direction) });
    },
    // The journey bar takes room at the top (or bottom): the sheet's full height and the map's padding follow it.
    layout: () => layout(),
    openJourney: openJourneyRoute,
    riderFix: userFix,
    simulated: !!rideFixture,
  });
  void rideReminder.connect().catch(error => console.warn('[tpbus] ride reminder bridge unavailable', error));
}

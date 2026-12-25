// The journey planner's wiring (features/plan, features/trip): its controllers, sheets and picker, built on the app root's services. The
// app root loads this module on the first plan (import('./plan-wiring')), so the planner, the router, the network build and this wiring
// stay out of the launch bundle (scripts/launch-budget.mjs). The sheet's mount and opening move, and navigation, stay in the app root.
import { endpointName } from '../features/plan/model';
import type { RouteAt } from '../features/trip/model';
import { Capacitor } from '@capacitor/core';
import { WALK_BASE } from '../config';
import * as routeMapCore from '../core/route-map';
import type { RouteViewport } from '../core/route-map';
import type { CameraSnapshot, Detent, PlanFrame } from '../core/navigation';
import { isQuery, search, startsName, startsWithQuery, type SearchIndex } from '../core/search';
import type { Lang } from '../core/i18n';
import type { Direction, Place, StaticIndex } from '../core/types';
import type { UserFix } from '../core/user-fix';
import type { DataClient } from '../data/client';
import type { NearbyController } from '../features/location';
import type { Here } from '../features/plan/controller';
import { waitForFix } from '../features/plan/here';
import {
  PlanController,
  PlanPicker,
  PlanScreen,
  PlanSheetView,
  TripController,
  TripSheetView,
  liveSites,
  tripArrivals,
  mapsTarget,
  wirePlanTelemetry,
  wireTripAlert,
} from '../features/plan/feature';
import { progressOf } from '../features/route/model';
import type { RouteScreenController } from '../features/route/screen';
import { livePresence } from '../platform/presence';
import { LeaveNotifier } from '../features/trip/leave-notice';
import { nativeRideReminder, openLocationSettings } from '../platform/ride-reminder';
import { sceneFit, type CameraDirector } from '../presentation/camera-director';
import type { MapIntentStore } from '../presentation/map-intent';
import type { ArrivalsService } from '../services/arrivals';
import type { GeoBundles } from '../services/geo-bundles';
import type { IntercityService } from '../services/intercity';
import type { JourneyRuntime } from '../services/journey';
import type { PageLocationService } from '../services/location';
import type { Router } from '../shell/router';
import type { SceneController } from '../ui/controller';
import { $ } from '../ui/dom';
import { buzz } from '../ui/haptics';
import type { MetroMap } from './metro-map';
import type { PlaceSource } from './place-source';

/** Search hits the planner's picker chooses its stop rows from: enough that a town's big station is in, however long its name. */
const PICKER_HITS = 200;

/** What the planner uses of the app root: its services as they are, its screen helpers as calls. */
export interface PlanDeps {
  readonly index: () => StaticIndex;
  readonly lang: () => Lang;
  readonly here: () => Here;
  readonly userFix: () => UserFix | null;
  /** `arrivals` is read at each call (browser flows replace it). */
  readonly data: Pick<DataClient, 'arrivals'>;
  /** The stop cards' arrivals, every city's live rows among them: the started trip's. */
  readonly arrivals: Pick<ArrivalsService, 'fetch'>;
  /** The other cities' and the coaches' live sites, for the planner to ask (features/plan/live-sites). */
  readonly intercity: IntercityService;
  readonly location: Pick<PageLocationService, 'state'>;
  readonly nearby: Pick<NearbyController, 'locateThen'>;
  readonly metro: MetroMap['network'];
  /** The walking map did not load: reports it and throws it on. */
  readonly walkFailed: (error: unknown) => Promise<never>;
  /** Today's departures, as app/departures-load takes its hosts: the `?fixture` copies, null where off, undefined for the live feeds. */
  readonly departureFeeds: Parameters<typeof import('./departures-load').load>[1];
  readonly geo: Pick<GeoBundles, 'cityShapes'>;
  /** The get-off alert, which a trip sets for its bus rides; none in a browser. */
  readonly journey: () => JourneyRuntime | undefined;
  readonly mapIntent: Pick<MapIntentStore, 'writePlan'>;
  readonly router: Pick<Router, 'mounted' | 'nav' | 'state' | 'update' | 'dropTrip'>;
  readonly ctl: Pick<SceneController, 'p' | 'settle' | 'settleMotion'>;
  readonly camera: Pick<CameraDirector, 'request'>;
  readonly routeMap: Pick<typeof routeMapCore, 'ROUTE_FIT_DURATION_MS'>;
  readonly fitViewport: (detent: Detent) => RouteViewport;
  readonly detentOf: (p: number) => Detent;
  readonly snapshotCamera: () => CameraSnapshot;
  readonly searchIndex: () => SearchIndex;
  readonly placeOf: (placeId: string) => Place | undefined;
  readonly noPlacesHere: () => boolean;
  readonly places: Pick<PlaceSource, 'state' | 'ensure' | 'search' | 'refine' | 'retry' | 'district'>;
  readonly storage: ConstructorParameters<typeof PlanPicker>[1]['storage'];
  readonly analytics: Parameters<typeof wirePlanTelemetry>[1];
  readonly openRoute: RouteScreenController['open'];
  /** A trip's buses changed: the live feeds follow them. */
  readonly feedsChanged: () => void;
  readonly showSheet: (detent: Detent) => void;
  /** The planner sheet's opening camera move, while it runs. */
  readonly opening: () => Promise<unknown>;
  readonly push: (frame: PlanFrame) => void;
  readonly back: () => void;
  readonly hidePin: () => void;
  readonly pointName: (lat: number, lon: number) => { name: string; sub: string };
}

/** The planner once loaded. */
export interface LoadedPlan {
  readonly controller: PlanController;
  readonly screen: PlanScreen;
  readonly picker: PlanPicker;
  readonly trip: TripController;
  /** Choose one end of the planner's trip: the picker over the plan sheet, at full height. */
  openPicker(end: 'from' | 'to'): void;
  /** Back to the plan sheet from the picker (or its map pick), at half height; false when it was not open. */
  closePicker(): boolean;
  /** The get-off alert's notification was tapped: back to the trip when the alert is the trip's; false when it is not. */
  openAlert(): boolean;
}

export function wirePlan(d: PlanDeps): LoadedPlan {
  const planController = new PlanController({
    index: d.index,
    lang: d.lang,
    now: () => Date.now(),
    arrivals: ids => d.data.arrivals(ids),
    sites: liveSites(d.intercity, d.index),
    here: d.here,
    waitForFix: ms => waitForFix(d.location.state, d.here, ms),
    online: () => navigator.onLine,
    // Loaded with the first plan, each in its own chunk: the walking map (about 6.4 MB gzipped, shipped in the app), fares, ride times, today's departures. A failed load is tried again.
    walks: () => import('./walk-load').then(m => m.loadWalkProvider(WALK_BASE, 'gzip')).catch(d.walkFailed),
    loadFares: () => import('./plan-fares').then(m => m.loadPlanFares(d.index)),
    metro: d.metro,
    rideTimes: () => import('./ride-times-load').then(m => m.loadRideTimes()),
    departures: q => import('./departures-load').then(m => m.load(q, d.departureFeeds)),
  });
  // A tapped ride: the route at its boarding stop, so its live arrivals there show; Back returns to the plan. The boarding occurrence's own stop id: on a loop route the same location can come twice.
  const openPlanRide = (s: { routeId: string; direction: Direction; boarding: number; fromLocationId: string }) => {
    const visit = d.index().sequences[`${s.routeId}:${s.direction}`]?.[s.boarding];
    void d.openRoute(s.routeId, s.direction, {
      contextLocationId: s.fromLocationId,
      // Undefined (any visit of the location) unless the occurrence checks out: a null stop id would match nothing.
      ...(visit?.locationId === s.fromLocationId ? { contextStopId: visit.stopId } : {}),
    });
  };
  // From a trip: at the boarding stop as above; on board, at the next stop, which is not the rider's own.
  const openTripRoute = ({ routeId, direction, occurrence, aboard }: RouteAt) => {
    const visit = d.index().sequences[`${routeId}:${direction}`]?.[occurrence];
    if (visit && !aboard) return openPlanRide({ routeId, direction, boarding: occurrence, fromLocationId: visit.locationId });
    void d.openRoute(routeId, direction, aboard ? { aboard: occurrence } : {});
  };
  // ── The active trip (features/trip): after Start, the sheet follows the rider (Ryan's v2 design, 2026-12-11) ──
  const tripController = new TripController({
    index: d.index,
    network: () => planController.network(),
    walks: () => planController.walks(),
    lang: d.lang,
    now: () => Date.now(),
    ...tripArrivals(d.intercity, d.index, ids => d.arrivals.fetch(ids)),
    fix: () => {
      const f = d.location.state.get().fix;
      return f && { lat: f.lat, lon: f.lon, at: f.takenAt, accuracy: f.accuracyM };
    },
    following: () => d.location.state.get().watching,
    onFix: fn =>
      d.location.state.subscribe((now, prev) => {
        const f = now.fix;
        if (f && f !== prev.fix) fn({ lat: f.lat, lon: f.lon, at: f.takenAt, accuracy: f.accuracyM });
      }),
    after: (ms, fn) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    presence: livePresence,
    feedsChanged: d.feedsChanged,
    here: d.here,
    carriedPast: buzz,
    ended: () => planScreen.tripEnded(),
  });
  const alert = wireTripAlert(tripController, {
    journey: d.journey,
    network: () => planController.network(),
    index: d.index,
    presence: livePresence,
  });
  const phone = nativeRideReminder();
  if (phone) {
    tripController.leave = new LeaveNotifier(
      () => phone,
      () => tripController.alertChanged(),
    );
    void phone.addListener('leaveOpened', () => tripController.trip && planScreen.openTrip()).catch(() => {});
  }
  // Where "Open in Maps" goes (the plan's and the trip detail's walks); asking for location, then `then` either way.
  const sheetUi = { maps: () => mapsTarget(Capacitor.getPlatform(), navigator.userAgent), now: () => Date.now() };
  const locate = (then: () => void) => d.nearby.locateThen(then);
  const tripView = new TripSheetView(
    $('trip-sheet'),
    $('trip-pill'),
    {
      end: () => planScreen.endTrip(),
      startNow: () => planScreen.startNow(),
      location: settings => (settings ? openLocationSettings() : locate(() => {})),
      alert: () => alert.turnOn(),
      openRoute: r => openTripRoute(r),
    },
    sheetUi,
  );
  tripView.keepClearOf($('sheet'), document.getElementById('journey-bar'));
  const planView = new PlanSheetView(
    $('plan-sheet'),
    {
      select: key => planScreen.select(key),
      close: d.back,
      showAll: () => planController.showAll(),
      openRide: s => openPlanRide(s),
      pick: end => openPicker(end),
      swap: () => planScreen.swap(),
      setDepartAt: (ms, arrive) => planScreen.setDepartAt(ms, arrive),
      locate: () => locate(() => planScreen.replan()),
      settings: () => openLocationSettings(),
      replan: () => planScreen.replan(),
      // Start: the trip, guided now (from your location, leaving now) or armed until the rider is in position.
      start: () => void planScreen.startTrip(),
    },
    sheetUi,
  );
  const planScreen = new PlanScreen({
    controller: planController,
    trip: tripController,
    tripView,
    view: planView,
    lang: d.lang,
    index: d.index,
    shapes: source => d.geo.cityShapes(source),
    writeLegs: legs => d.mapIntent.writePlan({ legs }),
    showSheet: d.showSheet,
    frame: (points, detent, maxZoom) => {
      const stops = points.map(
        ([lon, lat], i) => ({ stopId: `plan:${i}`, location: { lon, lat }, terminal: true }) as unknown as routeMapCore.RouteMapStop,
      );
      const cam = routeMapCore.fitRouteCamera(stops, d.fitViewport(detent), { allowSingle: true, maxZoom });
      // After the sheet's opening move: a fit requested during it would be cut short by it. No room for a fit: the map stays.
      if (cam?.fits)
        void d.opening().then(() => {
          if (d.router.mounted === 'plan') void d.camera.request(sceneFit('route', cam, d.routeMap.ROUTE_FIT_DURATION_MS));
        });
    },
    updateFrame: fn => d.router.update(f => (f.kind === 'plan' ? fn(f) : f)),
    detent: () => (picker.open ? 'half' : d.detentOf(Math.max(0, d.ctl.settleMotion()?.to ?? d.ctl.p))), // half for the picker and the full sheet
    back: d.back,
    openPlan: frame => {
      const focused = $('trip-sheet').contains(document.activeElement);
      d.push({ ...frame, camera: d.snapshotCamera() });
      if (focused) planView.focusEnd('from');
    },
    dropTrip: trip => d.router.dropTrip(trip),
    openTrip: frame => {
      d.hidePin();
      const under = d.router.nav.stack.at(-1);
      if (under?.kind === 'plan' && under.trip === frame.trip) return d.back();
      d.push({ ...frame, camera: d.snapshotCamera() });
    },
  });
  const picker = new PlanPicker($('plan-picker'), {
    lang: d.lang,
    stops: q =>
      search(d.searchIndex(), q, PICKER_HITS, d.lang()).flatMap(h => {
        const place = h.kind === 'place' && d.placeOf(h.placeId);
        const at = (id: string) => d.index().visitsByLocation[id]?.map(v => v.routeId) ?? [];
        return place
          ? [
              {
                place,
                starts: startsWithQuery(h),
                exact: isQuery(h),
                named: startsName(place, q),
                routes: new Set(place.locations.flatMap(l => at(l.id))).size,
              },
            ]
          : [];
      }),
    metro: d.metro,
    here: d.userFix,
    noPlacesHere: d.noPlacesHere,
    places: {
      get state() {
        return d.places.state;
      },
      ensure: () => d.places.ensure(),
      // More than it shows: a station's exits and same-named places fold under its row.
      rows: q => d.places.search(q, d.lang(), d.userFix(), 16),
      refine: q => d.places.refine(q, 16),
      retry: () => d.places.retry(),
      district: (lat, lon) => d.places.district(lat, lon, d.lang()),
    },
    storage: d.storage,
    pick: (end, e) => {
      closePicker();
      planScreen.setEnd(end, e);
    },
    mapMode: on => {
      $('plan-sheet').hidden = true;
      d.ctl.settle(progressOf(on ? 'peek' : 'full'));
    },
    cancel: () => void closePicker(),
    center: () => {
      const c = d.snapshotCamera().center;
      return { lat: c[1], lon: c[0] };
    },
    nameAt: d.pointName,
  });
  function openPicker(end: 'from' | 'to'): void {
    if (d.router.mounted !== 'plan') return;
    const trip = planController.view.get().trip;
    const other = end === 'from' ? trip.to : trip.from;
    $('plan-sheet').hidden = true;
    const start = end === 'to' && other && other.kind !== 'you' ? endpointName(other, d.lang()) : '';
    picker.show(end, other?.kind !== 'you', start);
    d.ctl.settle(progressOf('full'));
  }
  function closePicker(): boolean {
    if (!picker.open) return false;
    const end = picker.which;
    picker.hide();
    $('plan-sheet').hidden = d.router.mounted !== 'plan';
    d.ctl.settle(progressOf('half'));
    // Back to the 從 / 到 row that opened the picker.
    $('plan-sheet').querySelector<HTMLElement>(`.pl-end[data-end="${end}"]`)?.focus({ preventScroll: true });
    return true;
  }
  const openAlert = () => {
    if (!alert.owns) return false;
    planScreen.openTrip();
    return true;
  };
  const plan: LoadedPlan = {
    controller: planController,
    screen: planScreen,
    picker,
    trip: tripController,
    openPicker,
    closePicker,
    openAlert,
  };
  wirePlanTelemetry(plan, d.analytics, d.router.state);
  return plan;
}

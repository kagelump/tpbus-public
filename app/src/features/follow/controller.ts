// features/follow/controller: the follow-a-bus view (Phase 2 step 2.4b): in route mode Smart Follow frames upcoming stops and bends, one
// leg at a time: the leg is chosen from route geometry (core/smart-follow `planSmartLeg`) and the map host's renderer fits it in one
// animated command (`FollowRideCamera.fitRide`), on every backend since step 3.6d deleted GL JS's per-frame camera. The bus layer calls
// `step` once per ride step with the bus as it is about to draw it. The FAB adds no history, and Back leaves the ride first. D1: this is the follow view, not the journey (the get-off reminder and the journey bar
// stay with the journey); no journey state lives here.
//
// It owns the ride (`ride`), the bus the follow FAB would ride behind (`fabVehicle`) and a ride suspended by leaving its route
// (`suspended`, features/follow/model), and the route view's bus highlight that the FAB and the resume decision hang off (`highlight`,
// was refreshRouteBusHighlight). Moved from main.ts with the bodies unchanged: bootstrap.ts's objects and free functions come in through
// `FollowDeps` under their old names, so each body reads as before with `d.` in front. The ride's line is the map's (the journey
// slot's road ahead, which each backend draws: GL JS in backends/gl-js/gl-scene.ts). The route view's next-bus pick (`currentNextBus`),
// the route caption and recenter button, and the ride search panel's DOM (features/follow/search-panel) stay in bootstrap.ts.
//
// The camera director (`FollowDeps.camera`, step 3.5e) holds the rider's sticky zoom (`sticky.followZoomOffset`): gestures and the follow
// button write it there (`onGesture`), the ride step reads it, a ride's end clears it, and a suspended ride's memo (a snapshot
// taken before the end) gives it back (`restoreSticky`). The
// ride's gesture policy (zoom about the bus, no rotation) is the director's too (`rideGestures`), and so are the ride end's camera (a
// `restore` scene fit back to the route camera) and the route motion a ride's start ends (`stop('gesture')`).

import type { Router } from '../../shell/router';
import type { SceneController } from '../../ui/controller';
import type { BusLayer } from '../../backends/gl-js/bus-layer';
import type { SignalLayer } from '../../backends/gl-js/signal-layer';
import { noteRideAhead } from '../../ui/view-hook';
import type { MapIntentStore } from '../../presentation/map-intent';
import { SETTLE_MS } from '../../presentation/app-camera';
import { NO_STICKY, sceneFit, type CameraDirector } from '../../presentation/camera-director';
import type { CameraSnapshot, Detent, RouteFrame } from '../../core/navigation';
import { buildRouteDetail } from '../../core/route-detail';
import type { City, Direction, StaticIndex } from '../../core/types';
import type { Camera } from '../../core/scene';
import { tr, type Lang } from '../../core/i18n';
import { nextBusText } from '../../core/next-bus';
import { stopEventNeed } from '../../core/live-demand';
import type { DrawnBus, NextBusResult } from '../../core/prediction/contract';
import type { PatternKey, VehicleKey } from '../../core/prediction/types';
import type { RouteShape } from '../../core/geometry/route-shape';
import { RouteAnchor, type LocalFrame } from '../../core/route-anchor';
import { RIDE, SmoothPath, rideZoomed } from '../../core/ride';
import { rideBanner, rideOffRouteVerdict, rideOtherLeg, rideProgressS } from '../../core/ride-banner';
import { rideProfile, rideSettleMs, type RideProfile } from '../../core/ride-power';
import {
  applyFollow,
  gestureEnd,
  gestureVerdict,
  holdFlight,
  legCut,
  lookEnd,
  needsLegCut,
  pauseFollow,
  resumeFollow,
  returnToBus,
} from '../../core/follow/follow-view';
import { stretchCache, type SmartRoute, planSmartLeg, smartLegChange, type SmartLeg } from '../../core/smart-follow';
import { NO_SUSPEND, resumeVerdict, suspendFollow, suspendOnInput, type FollowMemo, type FollowSuspend } from './model';
import { setButtonName } from '../../ui/button-name';

export interface RideState {
  vehicle: VehicleKey;
  routeId: string;
  direction: Direction;
  /** The flight onto the bus: when it started and how long it takes (the entry flight, or the shorter return after a look around). */
  flight: { at: number; ms: number };
  /** A user gesture moved the camera since the last gesture end (see gestureEnd). */
  touched: boolean;
  /** Looking around: the view holds where the user left it until this time (performance.now ms), then flies back. 0: not looking. */
  lookUntil: number;
  /** The camera the ride's last fit ended at (null: none since the last look around or return); a gesture is judged against it. */
  applied: Camera | null;
  /** A fit was sent and has not ended: a gesture that interrupts it is judged against the camera it started from instead. */
  fitting: boolean;
  /** The window size the current leg was framed for (`layoutChanged` asks for a new fit when it changes). */
  windowSize: string;
  lastStep: number;
  paused: boolean;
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
  /** The bus has been seen on this direction's pattern: on another one after that it has finished this trip, not its previous one. */
  seenOnDirection: boolean;
  offRoute: boolean;
  bannerKey: string;
  bannerAt: number;
  /** Everything the ride turns down in low-power mode (core/ride-power.ts), fixed for the ride: ⋯ is hidden while riding. */
  profile: RideProfile;
  smart: {
    route: SmartRoute | null;
    /** The sticky zoom the current leg was framed at (core/follow/follow-view): the baseline a step compares the director's with. */
    zoomOffset: number;
    reframe: boolean;
    /** When the last fit was sent (-Infinity: none yet this ride). */
    lastCut: number;
    /** The leg the camera was last fitted to (null: none yet, or the bus is off its route). */
    leg: SmartLeg | null;
  };
}

/** The map adapter, by the shape the follow view uses (on the native map, the native host behind the same handle). */
export interface FollowMap {
  readonly buses: Pick<
    BusLayer,
    'onRideFrame' | 'setRide' | 'setRideProfile' | 'kick' | 'showDirection' | 'focusVehicle' | 'displayPosition'
  > | null;
  readonly signals: Pick<SignalLayer, 'setRide' | 'setRideProgress'> | null;
  readonly appCamera: { settleMs: number };
  camera(): Camera;
  hideLayers(layerIds: string[], on: boolean): void;
  isRouteGestureActive(): boolean;
  stopRouteGesture(): void;
  routePillLids(): Iterable<string>;
}

/** The ride's camera, by the shape the ride step uses: framing watches on the followed bus and one renderer fit per leg (RendererMapHost). */
export interface FollowRideCamera {
  rideBusInBand(marginPt: number): boolean | undefined;
  /** The camera when the last map gesture began (null: none yet). */
  gestureFrom(): Camera | null;
  fitRide(
    points: readonly (readonly [number, number])[],
    opts: {
      bearingDeg: number;
      tilted: boolean;
      zoomRange: { min: number; max: number };
      marginPt: number;
      durationMs: number;
      preferred?: readonly (readonly [number, number])[];
    },
    onEnd?: (camera: Camera) => void,
  ): string | null;
}

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface FollowDeps {
  router: Pick<Router, 'mounted'>;
  /** bootstrap.ts's `route`: the router's mirror of the current route frame. */
  frame(): RouteFrame | null;
  ctl: Pick<SceneController, 'routePadTop' | 'reduced' | 'ride' | 'p' | 'settle' | 'showRideCamera' | 'adoptCamera'>;
  /**
   * The camera director: the sticky zoom (read, written by gestures and the follow button, restored on resume), the ride's gestures, the
   * ride end's restore fit (`request`) and the route motion a ride's start ends (`stop`).
   */
  camera: Pick<CameraDirector, 'sticky' | 'onGesture' | 'restoreSticky' | 'rideGestures' | 'request' | 'stop'>;
  adapter: FollowMap;
  /** The ride's camera: the renderer host (native and gl). */
  rideCamera: FollowRideCamera;
  /** What the map shows (presentation/map-intent): the ride writes the journey slot's road ahead, watches and profile. */
  mapIntent: Pick<MapIntentStore, 'writeJourney'>;
  fleet: {
    readonly ready: boolean;
    wantStopEvents(city: City | null, on: boolean): void;
    shapeFor(pattern: PatternKey): RouteShape | null;
  };
  settings: { get(): { lowPowerRide: boolean } };
  routeMap: { ROUTE_FIT_DURATION_MS: number; routeDirectionColour(direction: Direction): string };
  layoutModel: { readonly sheet: { readonly peekPx: number; readonly sheetPx: number } };
  /** The pointer is coarse (a touch screen): a low-power ride's camera settle time depends on it. */
  coarsePointer: boolean;
  /** The map height under which the route view offers no floating buttons (ROUTE_RECENTER_MIN_MAP_PX). */
  recenterMinMapPx: number;
  catIndex(): StaticIndex;
  uiLang(): Lang;
  announce(text: string): void;
  /** The bus the selected stop's estimate most likely means (the route view's next-bus pick). */
  currentNextBus(frame: RouteFrame): NextBusResult | null;
  interruptRouteEase(): void;
  updateRouteCaption(p: number): void;
  updateRouteRecenter(): void;
  cameraSnapshot(c: Camera): CameraSnapshot;
  detentOf(p: number): Detent;
  progressOf(detent: Detent): -1 | 0 | 1;
  journeyBottomPx(): number;
  routeSideSheetLeft(): number;
  rideSearchActive(): boolean;
  closeRideSearch(back: boolean): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** Only touch a live region when its text really changes, so 10-second rerenders do not repeat it. */
function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

export const RIDE_BANNER_MS = 250,
  /** The highlighted road starts this far behind the bus (hidden under it); it is redrawn after the bus moves `profile.aheadStepM`. */
  RIDE_AHEAD_BACK_M = 15,
  /** Height of the banner with both lines. */
  RIDE_BANNER_PX = 64,
  /** The route overlay's own lines, hidden while riding: the ride's own line (the road ahead, or the whole route muted) replaces them. */
  RIDE_HIDDEN_LAYERS = ['rt-casing', 'rt-line', 'rt-line-approx', 'rt-chev'];
/** Framing-watch margins (pt) on the followed bus: the gesture verdict's and the recovery's (see gestureEnd, smartLegChange). */
export const RIDE_WATCH_MARGINS = [16, 28] as const;

export class FollowController {
  /** The follow-a-bus ride, while one is on (see `start`). */
  ride: RideState | null = null;
  /** The bus the follow FAB would ride behind: the route view's highlighted next bus (`updateFab`). */
  fabVehicle: VehicleKey | undefined;
  /** A suspended follow view (model.ts): held while away from its route, armed by Back to it, decided by its first next bus (re-armed
   *  while the resume cannot start). */
  suspended: FollowSuspend = NO_SUSPEND;
  /** The ride's off-route stretch: it refits every step while it has no leg, so the route is scanned only when the bus has moved. */
  private readonly offRouteStretch = stretchCache();

  constructor(private readonly d: FollowDeps) {}

  /** A ride is on. */
  get riding(): boolean {
    return !!this.ride;
  }

  /** The rider's sticky zoom, relative to the ride's own (the camera director's one copy). */
  private get zoomOffset(): number {
    return this.d.camera.sticky.followZoomOffset;
  }

  /** Highlight the next bus to the selected stop and say how far off it is (was refreshRouteBusHighlight). */
  highlight() {
    const d = this.d,
      route = d.frame();
    const layer = d.adapter.buses;
    if (!layer || d.router.mounted !== 'route' || !route || !d.fleet.ready) {
      const none = stopEventNeed({ route: null, riding: !!this.ride, next: null });
      d.fleet.wantStopEvents(none.city, none.on);
      return;
    }
    const pattern = `${route.routeId}:${route.direction}` as const;
    const along = route.selectedOccurrence === null ? undefined : d.fleet.shapeFor(pattern)?.stopS[route.selectedOccurrence];
    const stopS = along !== undefined && Number.isFinite(along) ? along : undefined;
    layer.showDirection(pattern, stopS);
    const result = d.currentNextBus(route),
      found = result?.next;
    // Stop events only while a bus is near the selected stop (not while riding: the ride follows its own bus); core/live-demand's A2 need.
    const a2 = stopEventNeed({ route, riding: !!this.ride, next: result });
    d.fleet.wantStopEvents(a2.city, a2.on);
    this.updateFab(found?.vehicle);
    if (this.suspended.kind === 'armed' && !this.ride) {
      // back on a suspended ride's route: the first bus named next decides, and only the same bus resumes it
      const v = resumeVerdict(this.suspended, {
        next: found?.vehicle,
        drawn: !!layer.displayPosition(this.suspended.memo.vehicle),
        now: performance.now(),
      });
      const armed = this.suspended;
      this.suspended = v.state;
      if (v.resume) {
        if (this.start(v.resume)) return; // start refreshes this highlight for the ride
        // start could not run yet (no catalog or route detail): the ride stays armed for a later highlight
        this.suspended = armed;
      }
    }
    const ride = this.ride;
    // While riding, the followed bus is the focused one, whichever bus is next to the selected stop.
    const next = ride ? { vehicle: ride.vehicle, reason: found?.vehicle === ride.vehicle ? found.reason : 'approaching' } : found;
    // The approach path follows this direction's shape; a bus still on the earlier leg is not on it.
    const shape = next?.reason === 'approaching' ? d.fleet.shapeFor(pattern) : null;
    // Stops along the approach, to redraw over the path; the pills' own stops have dots of their own.
    const named = new Set(d.adapter.routePillLids());
    const marks = shape
      ? (d.catIndex().sequences[pattern] ?? []).flatMap((visit, i) => {
          const s = shape.stopS[i],
            at = visit.locationId ? d.catIndex().locations[visit.locationId] : undefined;
          return at && s !== undefined && Number.isFinite(s) && !named.has(visit.locationId!) ? [{ s, lon: at.lon, lat: at.lat }] : [];
        })
      : [];
    layer.focusVehicle(
      next?.vehicle,
      shape && stopS !== undefined ? { shape, stopS, marks, colour: d.routeMap.routeDirectionColour(route.direction) } : undefined,
      found && !ride ? nextBusText(found, d.uiLang()) : '',
    );
  }

  /** The route view's highlighted bus changed: the FAB follows it (a running ride keeps its own bus). */
  updateFab(vehicle: VehicleKey | undefined) {
    if (vehicle === this.fabVehicle) return;
    this.fabVehicle = vehicle;
    this.d.updateRouteRecenter();
  }

  private rideBannerBottom(): number {
    return Math.round($('ride-banner').getBoundingClientRect().top + RIDE_BANNER_PX + 8);
  }

  /** The page's layout changed: the band starts under the banner where it now is. */
  layoutChanged() {
    const r = this.ride;
    if (!r) return;
    const top = this.rideBannerBottom(),
      size = `${innerWidth}x${innerHeight}`;
    // a new band or window (a rotation, a resize, the banner growing): the leg is fitted again into it
    if (Math.abs(top - r.bandTop) > 12 || size !== r.windowSize) r.smart.reframe = true;
    r.bandTop = top;
    r.windowSize = size;
  }

  /** The map moved during a ride (the ride's own camera never reaches here): a user gesture is judged when it ends (`gestureEnd`). */
  noteMove(userInitiated: boolean) {
    const ride = this.ride;
    if (ride && userInitiated && !ride.paused) ride.touched = true;
  }

  /** A touch, wheel or key: an armed resume is not decided for a rider who has started using the route view. */
  noteInput() {
    this.suspended = suspendOnInput(this.suspended);
  }

  /** The band's top for the scene controller: under the banner while riding (the fit's command carries it), else the route padding. */
  bandTop(): number {
    return this.ride ? this.ride.bandTop : this.d.ctl.routePadTop;
  }

  /** Draw the road ahead from `from` (route metres), or with `muted` the whole route faint; null clears the line. One journey write each. */
  private drawRideAhead(from: number | null, muted = false) {
    const d = this.d,
      r = this.ride;
    if (!r || !r.path || !r.frame || from === null) {
      noteRideAhead(null);
      d.mapIntent.writeJourney({ ahead: { points: null } });
      return;
    }
    const f = r.frame,
      pts = r.path.between(muted ? 0 : from, r.path.length).map(p => [f.lon(p.x), f.lat(p.y)] as const);
    r.aheadFrom = muted ? -Infinity : from;
    r.aheadMuted = muted;
    noteRideAhead(pts, muted);
    d.mapIntent.writeJourney({ ahead: { points: pts.length > 1 ? pts : null, muted } });
  }
  /**
   * Keep the ride's line in step with the bus: the road ahead while its progress along the route is known, redrawn every RIDE_AHEAD_STEP_M;
   * the whole route muted while it is off route. A switch either way is one redraw of the same source, so a bus that flips between the two
   * from one fix to the next never leaves a frame without a line.
   */
  private syncRideLine(r: RideState, bus: DrawnBus) {
    if (!r.path || !r.frame) return; // no shape to draw (the line stays empty)
    const s = rideProgressS(bus);
    if (s === null) {
      if (!r.aheadMuted) this.drawRideAhead(0, true);
    } else if (r.aheadMuted || Math.abs(s - RIDE_AHEAD_BACK_M - r.aheadFrom) >= r.profile.aheadStepM)
      this.drawRideAhead(s - RIDE_AHEAD_BACK_M);
  }
  private setRideChrome(on: boolean) {
    const d = this.d,
      adapter = d.adapter;
    adapter.hideLayers(RIDE_HIDDEN_LAYERS, on);
    document.body.classList.toggle('riding', on); // hides the route sheet's notes, the search bar, ⋯ and the compass (style.css)
    d.closeRideSearch(false); // a ride ending under the search panel takes the panel (and the map's inert) with it
    $('ride-search').hidden = !on;
    // the signals are placed along the path the bus is pinned to, so they sit on the same road as the highlighted line
    const r = this.ride;
    adapter.signals?.setRide(on, on && r?.path && r.frame ? { anchor: new RouteAnchor(r.path), frame: r.frame } : null);
    // pinch and wheel zoom around the camera's centre while riding (the bus), so a zoom alone never moves the bus off its place; no rotation
    d.camera.rideGestures(on);
  }
  /** Follow the FAB's bus. `resume`: a suspended ride coming back (model.ts), with its sticky zoom and its pre-follow detent. */
  start(resume?: FollowMemo): boolean {
    const d = this.d,
      adapter = d.adapter,
      ctl = d.ctl,
      route = d.frame();
    const layer = adapter.buses;
    if (!layer || this.ride || d.router.mounted !== 'route' || !route || !this.fabVehicle || !d.catIndex()) return false;
    const detail = buildRouteDetail(d.catIndex(), route.routeId, d.uiLang());
    if (!detail) return false;
    this.suspended = NO_SUSPEND; // a new follow replaces a suspended one
    d.interruptRouteEase();
    d.camera.stop('gesture'); // the route's own motion ends as the app's, with a route gesture's inertia
    const now = performance.now(),
      shape = d.fleet.shapeFor(`${route.routeId}:${route.direction}`),
      path = shape ? new SmoothPath(shape) : null,
      prefs = d.settings.get(),
      profile = rideProfile(prefs.lowPowerRide);
    d.camera.restoreSticky(resume?.sticky ?? NO_STICKY); // a new ride starts at its own zoom; a resumed one at the rider's
    const ride: RideState = (this.ride = {
      vehicle: this.fabVehicle,
      routeId: route.routeId,
      direction: route.direction,
      flight: { at: now, ms: RIDE.flightMs },
      touched: false,
      lookUntil: 0,
      applied: null,
      fitting: false,
      windowSize: `${innerWidth}x${innerHeight}`,
      lastStep: now,
      paused: false,
      detent: resume?.detent ?? d.detentOf(ctl.p),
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
      seenOnDirection: false,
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
        leg: null,
        zoomOffset: 0,
        reframe: false,
        lastCut: -Infinity,
      },
    });
    // the profile's map side first: a new pixel ratio resizes the map, which must not land mid-flight
    this.applyRideProfile(ride.profile);
    ctl.ride = { top: () => this.bandTop() };
    layer.onRideFrame = this.step;
    layer.setRide(ride.vehicle);
    // native: the backend reports whether the bus is in the band (gesture verdict: 16 pt, recovery: 28 pt), so the ride never projects in JS
    d.mapIntent.writeJourney({ watches: { vehicle: ride.vehicle, marginsPt: RIDE_WATCH_MARGINS } });
    this.setRideChrome(true);
    if (ctl.p < 0.98) ctl.settle(1, 300); // the sheet drops to peek: the map is the view now
    const banner = $('ride-banner');
    banner.hidden = false;
    // the band starts under a two-line banner, so a banner that grows by a line never moves the bus
    ride.bandTop = this.rideBannerBottom();
    d.updateRouteCaption(ctl.p);
    this.highlight();
    d.updateRouteRecenter();
    if (resume) d.announce(tr(d.uiLang(), `回到跟車視角：${detail.name}`, `Back to following: ${detail.name}`));
    else d.announce(tr(d.uiLang(), '跟車視角：正在跟隨這班公車', 'Following this bus'));
    return true;
  }
  /** Apply a ride's profile (null: the ride ended) to the map, the bus layer and the app camera's settle time. */
  private applyRideProfile(p: RideProfile | null) {
    const d = this.d,
      adapter = d.adapter;
    const normal = rideProfile(false);
    d.mapIntent.writeJourney({ profile: p });
    adapter.buses?.setRideProfile(p ?? normal);
    // a low-power ride steps every 66 ms: the app camera must not "settle" between two steps (each settle re-places the stop labels)
    adapter.appCamera.settleMs = p ? rideSettleMs(p, d.coarsePointer, SETTLE_MS) : SETTLE_MS;
  }
  pause() {
    const ride = this.ride;
    if (!ride) return;
    applyFollow(ride, pauseFollow());
    ride.bannerKey = '';
    this.updateRideBanner(ride.lastBus);
    this.d.updateRouteRecenter();
  }
  resume() {
    const d = this.d,
      ride = this.ride;
    if (!ride) return;
    d.camera.onGesture({ kind: 'recenter' }); // the follow button always takes the ride back to its own zoom
    applyFollow(ride, resumeFollow(performance.now()));
    ride.bannerKey = '';
    this.updateRideBanner(ride.lastBus);
    d.updateRouteRecenter();
    d.adapter.buses?.kick(); // out of a low-power ride's idle sleep at once
  }
  /** Leave the route screen without ending the ride: torn down as `stop(false)`, remembered for Back. */
  suspend() {
    const r = this.ride;
    if (!r) return;
    const sticky = this.d.camera.sticky;
    this.stop(false);
    this.suspended = suspendFollow(r, sticky);
  }
  /** End the ride for good: Back or the FAB (`restore`), another direction or route, closing to the map. */
  end(restore: boolean) {
    this.suspended = NO_SUSPEND;
    this.stop(restore);
  }
  /**
   * End the ride. `restore`: ease back to the route frame's own (top-down) camera and the sheet's detent from before the ride. Without it
   * (the ride ends because the user is navigating somewhere) the camera snaps to the route camera at once, so whatever comes next (a
   * route frame snapshot, a stop's Close-to-map camera) never captures the pitched ride camera. Either way a `restore` scene fit through
   * the camera director, after `ctl.ride` is cleared (a ride owning the camera rejects a fit).
   */
  stop(restore: boolean) {
    const d = this.d,
      adapter = d.adapter,
      ctl = d.ctl,
      route = d.frame();
    const r = this.ride;
    if (!r) return;
    this.ride = null;
    ctl.ride = null;
    d.camera.restoreSticky(NO_STICKY); // the rider's zoom ends with the ride (a suspend has taken its snapshot first)
    d.mapIntent.writeJourney({ watches: { vehicle: null } });
    this.applyRideProfile(null);
    const layer = adapter.buses;
    if (layer) {
      layer.setRide(null);
      layer.onRideFrame = null;
    }
    this.drawRideAhead(null);
    this.setRideChrome(false);
    $('ride-banner').hidden = true;
    if (d.router.mounted === 'route' && route) {
      void d.camera.request(
        sceneFit('restore', d.cameraSnapshot(adapter.camera()), route.camera, restore ? d.routeMap.ROUTE_FIT_DURATION_MS : 0),
      );
      if (restore && r.detent !== 'peek') ctl.settle(d.progressOf(r.detent), 300);
    }
    d.updateRouteCaption(ctl.p);
    this.highlight();
    d.updateRouteRecenter();
    if (restore) d.announce(tr(d.uiLang(), '已結束跟車視角', 'Stopped following the bus'));
  }
  /**
   * A gesture on the map during a ride has ended (fingers up, inertia done): keep its zoom, then by where it left the bus keep following,
   * look around (hold, then fly back), or pause (RIDE.look). Pinch and wheel zoom around the bus, so a zoom alone keeps following.
   */
  gestureEnd() {
    const d = this.d,
      adapter = d.adapter;
    const r = this.ride;
    if (!r || !r.touched || r.paused || adapter.isRouteGestureActive()) return;
    r.touched = false;
    const cam = adapter.camera(),
      now = performance.now();
    // the scene controller still holds the last ride camera and re-applies it on release: hand it the user's camera instead, so a look
    // around (or a pause) stays where the user left it
    d.ctl.showRideCamera(cam);
    // the backend reports whether the bus is in the band (16 pt): the ride never projects in JS
    // a gesture that cut a running fit short is judged against where the camera was when it began (a pinch mid-fit keeps following)
    const from = r.fitting ? (d.rideCamera.gestureFrom() ?? r.applied) : r.applied;
    r.fitting = false;
    const g = gestureVerdict(cam, from, d.rideCamera.rideBusInBand(16) === false);
    if (g === 'paused') {
      this.pause();
      return;
    }
    // its zoom is the rider's from now on (the director's sticky zoom, relative to the camera the ride last set)
    d.camera.onGesture({ kind: 'end', camera: cam, from });
    applyFollow(r, gestureEnd(r, { camera: cam, now, verdict: g, zoomOffset: this.zoomOffset }));
    if (g === 'follow') {
      d.updateRouteRecenter();
      adapter.buses?.kick();
      return;
    }
    this.restartRideLookRing();
    d.updateRouteRecenter();
    adapter.buses?.kick(); // the return flight starts now, not at a low-power ride's next idle poll
  }
  /**
   * Back to the bus, at the ride's own zoom: the follow FAB while the user has zoomed the ride or is looking around, or while a gesture (or a
   * flick's inertia) has moved the view and not yet been judged, so a tap on the button mid-flick returns to the bus instead of ending it.
   */
  returnToBus() {
    const d = this.d,
      adapter = d.adapter;
    const r = this.ride;
    if (!r) return;
    r.touched = false; // first: a moveend from stopping must not judge the gesture
    adapter.stopRouteGesture();
    const cam = adapter.camera(),
      now = performance.now();
    d.ctl.showRideCamera(cam);
    // back to the ride's own zoom too
    d.camera.onGesture({ kind: 'recenter' });
    applyFollow(r, returnToBus(now));
    d.updateRouteRecenter();
    adapter.buses?.kick();
  }
  /** The follow FAB's tap: follow, back to the bus, resume or end. */
  fabTap() {
    const ride = this.ride;
    if (!ride) this.start();
    else if (!ride.paused && (ride.lookUntil || ride.touched || rideZoomed(this.zoomOffset)))
      this.returnToBus(); // zoomed or looking around: back to the bus at the ride's zoom, never the end of the ride
    else if (ride.paused) this.resume();
    else this.end(true);
  }
  /** The follow FAB's draining ring restarts with every look-around hold. */
  private restartRideLookRing() {
    const b = $('ride-fab');
    b.style.setProperty('--ride-look-ms', `${RIDE.look.holdMs}ms`);
    b.classList.remove('looking');
    void b.offsetWidth; // restart the CSS animation
    b.classList.add('looking');
  }
  /** The followed bus on the smoothed path (off the route, or with no path, it stays where the predictor put it). */
  private pinRideBus(r: RideState, bus: DrawnBus): DrawnBus {
    const s = rideProgressS(bus);
    if (!r.path || !r.frame || s === null) return bus;
    const p = r.path.pointAt(s);
    return { ...bus, displayLon: r.frame.lon(p.x), displayLat: r.frame.lat(p.y), displayHeading: p.heading };
  }
  /**
   * Smart Follow (review P1; GL JS too since step 3.6d): the leg is chosen from route geometry (`planSmartLeg`), the renderer fits it in one
   * animated command, and whether the bus is still in the band comes from its framing watch. No JS projection, no per-step camera.
   */
  private rideStep(host: FollowRideCamera, r: RideState, bus: DrawnBus, now: number) {
    const ctl = this.d.ctl;
    const smart = r.smart,
      route = smart.route,
      s = rideProgressS(bus),
      zoomOffset = this.zoomOffset,
      zoomChanged = zoomOffset !== smart.zoomOffset;
    const inBand = host.rideBusInBand(28);
    const change =
      smart.leg && route && s !== null ? smartLegChange(smart.leg, s, route.length, inBand) : inBand === false ? 'recover' : null;
    if (!needsLegCut(smart, { zoomChanged, change, now, onRoute: !!route && s !== null })) return;
    const leg = route && s !== null ? planSmartLeg(route, s, bus.displayHeading, change === 'halfway' ? 'bus' : 'previous-stop') : null;
    const maxZoom = Math.min(RIDE.maxZoom, Math.max(RIDE.minZoom, RIDE.zoom + zoomOffset));
    const first = smart.lastCut === -Infinity;
    // off the route (no leg) the nearest stretch of it is a preferred target, shed when it cannot fit with the bus
    const stretch = !leg && route && r.offRoute ? this.offRouteStretch(route, [bus.displayLon, bus.displayLat]) : null;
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
        if (this.ride !== r) return;
        // the scene controller re-applies its own camera on the next sheet frame: hand it the fitted one
        ctl.adoptCamera(camera);
        // the camera the ride last set: a gesture is judged against it (a pinch in place keeps following at the new zoom)
        r.applied = camera;
        r.fitting = false;
      },
    );
    if (!id) return;
    r.fitting = true;
    applyFollow(r, legCut(smart, leg, zoomOffset, now));
  }

  /** One ride step (the bus layer's `onRideFrame`): the banner, the line and the camera for the bus about to be drawn. */
  readonly step = (raw: DrawnBus | null): DrawnBus | null => {
    const d = this.d,
      adapter = d.adapter,
      route = d.frame();
    const r = this.ride;
    if (!r) return null;
    if (d.router.mounted !== 'route' || !route || route.routeId !== r.routeId || route.direction !== r.direction) {
      this.suspend();
      return null;
    }
    // A bus on another pattern (still finishing the earlier leg, which the follow button offers, or past the end of this one) has no
    // progress here: its displayS is along its own pattern. Pinned to this direction's path at that distance, its line, banner and camera
    // went where the bus is not (the native map draws the bus where it is, so the view showed the line with no bus).
    const pattern = `${r.routeId}:${r.direction}` as const,
      now = performance.now(),
      dt = now - r.lastStep,
      bus = raw && (rideOtherLeg(raw, pattern) ? { ...raw, displayS: null } : this.pinRideBus(r, raw));
    if (raw?.pattern === pattern) r.seenOnDirection = true;
    r.lastStep = now;
    if (bus) r.lastBus = bus;
    r.offRoute = rideOffRouteVerdict(r.offRoute, bus);
    // Silent past its hide limit: the view pins the ridden bus, so it is still drawn, but it is treated as gone (renderer contract §7).
    const gone = !bus || bus.liveAgeS > bus.hideAfterS;
    // The banner's words change a few times a minute; recomputing them (with the next-bus lookup) every display frame cost more than the
    // camera. A gone bus is reported at once.
    if (gone || now - r.bannerAt >= RIDE_BANNER_MS) {
      r.bannerAt = now;
      this.updateRideBanner(bus);
    }
    if (bus && !gone) {
      this.syncRideLine(r, bus);
      // off route the stoplights stay as they were last placed: their junctions are along the route, not where the bus is
      const s = rideProgressS(bus);
      if (s !== null) adapter.signals?.setRideProgress(s);
    } else if (r.path && !r.aheadMuted) this.drawRideAhead(0, true);
    if (r.paused || !bus || gone || bus.fade <= 0) return bus; // a gone or re-placed bus: the camera holds where it is (a silent one stays drawn)
    if (adapter.isRouteGestureActive()) {
      // the user's hands are on the map: MapLibre owns the camera until the gesture ends; a flight's clock waits (a tap mid-flight must
      // not make it jump ahead on release)
      const held = holdFlight(r, now, dt); // only a running flight: a finished one must not restart from its start
      if (held) applyFollow(r, held);
      return bus;
    }
    if (r.lookUntil) {
      // looking around: hold where the user left the view, unless the bus has drifted off screen; then fly back
      const back = lookEnd(r, now);
      if (!back) return bus;
      applyFollow(r, back);
      d.updateRouteRecenter();
    }
    this.rideStep(d.rideCamera, r, bus, now);
    return bus;
  };
  /**
   * The banner (`core/ride-banner.ts`): the next stop with a coarse distance, and below it the selected stop. Off the route it says so and
   * keeps the selected stop by name. The second line instead says when the ride is paused, or when the bus's GPS has gone quiet (the bus is
   * then frozen where it was last estimated). The view carries no standing notes: they crowded the map (decision 2026-11-26).
   */
  private updateRideBanner(bus: DrawnBus | null) {
    const d = this.d,
      route = d.frame();
    const r = this.ride;
    if (!r || !route) return;
    const frame = route,
      lang = d.uiLang();
    const { title, sub, warn, next } = rideBanner({
      lang,
      bus,
      last: r.lastBus,
      shape: d.fleet.shapeFor(`${r.routeId}:${r.direction}`),
      pattern: `${r.routeId}:${r.direction}`,
      seenOnPattern: r.seenOnDirection,
      names: r.names,
      selected: frame.selectedOccurrence,
      offRoute: r.offRoute,
      aheadFrom: r.stopAhead,
      paused: r.paused,
      nextBus: () => {
        const n = d.currentNextBus(frame)?.next;
        return n?.vehicle === r.vehicle ? n : null;
      },
    });
    if (next !== null) r.stopAhead = next;
    if (next !== null && next !== r.nextIndex) {
      if (r.nextIndex !== -2 && next < r.names.length && !d.rideSearchActive())
        d.announce(tr(lang, `下一站：${r.names[next]}`, `Next stop: ${r.names[next]}`));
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
  placeFab(sheetHeight: number, side: boolean, recenterShown: boolean) {
    const d = this.d,
      layoutModel = d.layoutModel,
      ride = this.ride;
    const b = $<HTMLButtonElement>('ride-fab');
    const show =
      d.router.mounted === 'route' &&
      !!d.frame() &&
      (!!ride || !!this.fabVehicle) &&
      innerHeight - d.journeyBottomPx() - sheetHeight >= d.recenterMinMapPx;
    b.hidden = !show;
    if (!show) return;
    const on = !!ride && !ride.paused,
      looking = !!ride?.lookUntil,
      back = !!ride && !ride.paused && (looking || rideZoomed(this.zoomOffset)),
      lang = d.uiLang();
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
    setButtonName(b, label); // text, not aria-label: Android's WebView drops a pressed toggle's label (#449)
    b.title = label;
    const lift = recenterShown ? 58 : 0;
    if (side) {
      b.style.bottom = `calc(${12 + lift}px + env(safe-area-inset-bottom))`;
      b.style.right = `${innerWidth - d.routeSideSheetLeft() + 12}px`;
      return;
    }
    const fabsShown =
        1 -
        Math.min(
          1,
          Math.max(0, (sheetHeight - layoutModel.sheet.peekPx) / Math.max(1, layoutModel.sheet.sheetPx - layoutModel.sheet.peekPx)),
        ),
      onSheet = sheetHeight + d.journeyBottomPx() + 14,
      aboveFabs = fabsShown > 0 ? innerHeight - $('fabs').getBoundingClientRect().top + 10 : onSheet;
    b.style.bottom = `${Math.round(onSheet + fabsShown * Math.max(0, aboveFabs - onSheet) + lift)}px`;
    b.style.right = '';
  }
}

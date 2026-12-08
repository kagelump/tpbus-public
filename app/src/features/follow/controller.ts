// features/follow/controller: the follow-a-bus view (Phase 2 step 2.4b): in route mode Smart Follow frames upcoming stops and bends. The
// bus layer calls `step` once per ride step with the bus as it is about to draw it, so the camera and the bus come from one tick. The FAB
// adds no history, and Back leaves the ride first. D1: this is the follow view, not the journey (the get-off reminder and the journey bar
// stay with the journey); no journey state lives here.
//
// It owns the ride (`ride`), the bus the follow FAB would ride behind (`fabVehicle`) and a ride suspended by leaving its route
// (`suspended`, features/follow/model), and the route view's bus highlight that the FAB and the resume decision hang off (`highlight`,
// was refreshRouteBusHighlight). Moved from main.ts with the bodies unchanged: main.ts's objects and free functions come in through
// `FollowDeps` under their old names, so each body reads as before with `d.` in front. The GL JS ride line's source and layers
// (`rideAheadSource`, MapLibre layer specs) stay in main.ts, as do the route view's next-bus pick (`currentNextBus`), the route caption and
// recenter button, and the ride search panel's DOM (features/follow/search-panel).
//
// The camera director (`FollowDeps.camera`, step 3.5e) holds the rider's sticky zoom (`sticky.followZoomOffset`): gestures and the follow
// button write it there (`onGesture`), both Smart Follow loops read it, a ride's end clears it, and a suspended ride's memo (a snapshot
// taken before the end) gives it back (`restoreSticky`). The
// ride's gesture policy (zoom about the bus, no rotation) is the director's too (`rideGestures`).

import type { Router } from '../../shell/router';
import type { SceneController } from '../../ui/controller';
import type { AppMap } from '../../ui/map-api';
import type { BusLayer } from '../../backends/gl-js/bus-layer';
import type { SignalLayer } from '../../backends/gl-js/signal-layer';
import { styleWritable } from '../../backends/gl-js/map-rebuild';
import { noteRideAhead } from '../../ui/view-hook';
import type { MapIntentStore } from '../../presentation/map-intent';
import { SETTLE_MS } from '../../presentation/app-camera';
import { NO_STICKY, type CameraDirector } from '../../presentation/camera-director';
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
import { RIDE, SmoothPath, blendCamera, flightEase, rideCameraMoved, rideZoomed } from '../../core/ride';
import { RIDE_STALE_S, rideBanner, rideOffRouteVerdict, rideProgressS } from '../../core/ride-banner';
import { rideProfile, rideSettleMs, type RideProfile } from '../../core/ride-power';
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
} from '../../core/follow/follow-view';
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
} from '../../core/smart-follow';
import { NO_SUSPEND, resumeVerdict, suspendFollow, suspendOnInput, type FollowMemo, type FollowSuspend } from './model';

export interface RideState {
  vehicle: VehicleKey;
  routeId: string;
  direction: Direction;
  /**
   * The flight onto the bus: when it started, from which camera, from which top padding (null: already at the ride padding), and how long
   * it takes (the entry flight, or the shorter return after a look around).
   */
  flight: { at: number; from: Camera; fromTop: number | null; ms: number };
  /** A user gesture moved the camera since the last gesture end (see gestureEnd). */
  touched: boolean;
  /** Looking around: the view holds where the user left it until this time (performance.now ms), then flies back. 0: not looking. */
  lookUntil: number;
  /** The last camera actually applied; steps too small to see are skipped against it. */
  applied: Camera | null;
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
    /** The sticky zoom the current scene or leg was framed at (core/follow/follow-view): the baseline a step compares the director's with. */
    zoomOffset: number;
    reframe: boolean;
    lastCut: number;
    /** Native map: the leg the camera was last fitted to (null: none yet). */
    leg: SmartLeg | null;
  };
}

/** The map adapter, by the shape the follow view uses (on the native map, the native host behind the same handle). */
export interface FollowMap {
  readonly buses: Pick<
    BusLayer,
    'onRideFrame' | 'setRide' | 'setRideProfile' | 'kick' | 'noteRideMoved' | 'showDirection' | 'focusVehicle' | 'displayPosition'
  > | null;
  readonly signals: Pick<SignalLayer, 'setRide' | 'setRideProgress'> | null;
  /** GL JS: the map the ride camera projects with (deprecated with the GL Smart Follow path, step 3.6). */
  readonly map: AppMap;
  readonly appCamera: { settleMs: number };
  camera(): Camera;
  hideLayers(layerIds: string[], on: boolean): void;
  stopRouteMotion(): void;
  isRouteGestureActive(): boolean;
  stopRouteGesture(): void;
  renderNow(holdMs?: number): void;
  routePillLids(): string[];
}

/** The native map host, by the shape the native ride step uses (framing watches and one native fit per leg). */
export interface FollowNativeHost {
  rideBusInBand(marginPt: number): boolean | undefined;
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

/** The GL JS ride line's source (main.ts builds it with its MapLibre layers); null while the style is being rebuilt. */
export interface FollowAheadSource {
  setData(data: {
    type: 'FeatureCollection';
    features: { type: 'Feature'; properties: { muted: boolean }; geometry: { type: 'LineString'; coordinates: number[][] } }[];
  }): void;
}

/** main.ts's objects and free functions, under the names the moved bodies use. */
export interface FollowDeps {
  router: Pick<Router, 'mounted'>;
  /** main.ts's `route`: the router's mirror of the current route frame. */
  frame(): RouteFrame | null;
  ctl: Pick<SceneController, 'routePadTop' | 'reduced' | 'ride' | 'p' | 'settle' | 'easeCameraFrom' | 'showRideCamera' | 'adoptCamera'>;
  /** The camera director: the sticky zoom (read, written by gestures and the follow button, restored on resume) and the ride's gestures. */
  camera: Pick<CameraDirector, 'sticky' | 'onGesture' | 'restoreSticky' | 'rideGestures'>;
  adapter: FollowMap;
  /** The native map host, or null on GL JS. */
  nativeHost: FollowNativeHost | null;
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
  /** GL JS: the ride line's map source, created with its layers on first use. */
  rideAheadSource(): FollowAheadSource | null;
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

/** Where the ride camera places the bus on screen (CSS px, map canvas). */
function rideBusPointOn(map: AppMap, bus: DrawnBus | null) {
  return bus ? map.project([bus.displayLon, bus.displayLat]) : null;
}

export class FollowController {
  /** The follow-a-bus ride, while one is on (see `start`). */
  ride: RideState | null = null;
  /** The bus the follow FAB would ride behind: the route view's highlighted next bus (`updateFab`). */
  fabVehicle: VehicleKey | undefined;
  /** A suspended follow view (model.ts): held while away from its route, armed by Back to it, decided by its first next bus (re-armed
   *  while the resume cannot start). */
  suspended: FollowSuspend = NO_SUSPEND;
  /** The native ride's off-route stretch: it refits every step while it has no leg, so the route is scanned only when the bus has moved. */
  private readonly nativeOffRouteStretch = stretchCache();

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
    if (this.ride) this.ride.bandTop = this.rideBannerBottom();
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

  /** The band's top for the scene controller, easing from the route padding during the entry flight. */
  bandTop(): number {
    const d = this.d,
      ride = this.ride;
    if (!ride) return d.ctl.routePadTop;
    const target = ride.bandTop,
      from = ride.flight.fromTop;
    if (from === null) return target;
    const k = d.ctl.reduced ? 1 : flightEase(performance.now() - ride.flight.at, ride.flight.ms);
    if (k >= 1) ride.flight.fromTop = null;
    return from + (target - from) * k;
  }

  /** Draw the road ahead from `from` (route metres), or with `muted` the whole route faint; null clears the line. One `setData` each. */
  private drawRideAhead(from: number | null, muted = false) {
    const d = this.d,
      r = this.ride;
    if (d.nativeHost) {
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
      return;
    }
    const src = d.rideAheadSource();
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
    adapter.stopRouteMotion();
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
      flight: { at: now, from: adapter.camera(), fromTop: ctl.routePadTop, ms: RIDE.flightMs },
      touched: false,
      lookUntil: 0,
      applied: null,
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
    const cam = d.adapter.camera();
    d.camera.onGesture({ kind: 'recenter' }); // the follow button always takes the ride back to its own zoom
    applyFollow(ride, resumeFollow(performance.now(), cam));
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
   * route frame snapshot, a stop's Close-to-map camera) never captures the pitched ride camera.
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
      ctl.easeCameraFrom(d.cameraSnapshot(adapter.camera()), route.camera, restore ? d.routeMap.ROUTE_FIT_DURATION_MS : 0);
      if (restore && r.detent !== 'peek') ctl.settle(d.progressOf(r.detent), 300);
    }
    d.updateRouteCaption(ctl.p);
    this.highlight();
    d.updateRouteRecenter();
    if (restore) d.announce(tr(d.uiLang(), '已結束跟車視角', 'Stopped following the bus'));
  }
  /**
   * Where the ride camera places the bus on screen, and the map band between the banner and the sheet (CSS px, map canvas).
   * @deprecated GL JS only (JS projection); native uses framing watches. Removed with the GL Smart Follow path (step 3.6).
   */
  private rideBusPoint(bus: DrawnBus | null) {
    return rideBusPointOn(this.d.adapter.map, bus);
  }
  /**
   * A gesture on the map during a ride has ended (fingers up, inertia done): keep its zoom, then by where it left the bus keep following,
   * look around (hold, then fly back), or pause (RIDE.look). Pinch and wheel zoom around the bus, so a zoom alone keeps following.
   */
  gestureEnd() {
    const d = this.d,
      adapter = d.adapter,
      nativeHost = d.nativeHost;
    const r = this.ride;
    if (!r || !r.touched || r.paused || adapter.isRouteGestureActive()) return;
    r.touched = false;
    const cam = adapter.camera(),
      now = performance.now();
    // the scene controller still holds the last ride camera and re-applies it on release: hand it the user's camera instead, so a look
    // around (or a pause) stays where the user left it
    d.ctl.showRideCamera(cam);
    const point = nativeHost ? null : this.rideBusPoint(r.lastBus);
    const outOfBand = nativeHost ? nativeHost.rideBusInBand(16) === false : !!point && !inSmartBand(point, this.smartRideViewport(r), 16);
    const g = gestureVerdict(cam, r.applied, outOfBand);
    if (g === 'paused') {
      this.pause();
      return;
    }
    // its zoom is the rider's from now on (the director's sticky zoom, relative to the camera the ride last set); a gesture during the
    // entry flight ends it where it is: the band's padding continues from where it was
    d.camera.onGesture({ kind: 'end', camera: cam, from: r.applied });
    applyFollow(
      r,
      gestureEnd(r, {
        camera: cam,
        now,
        verdict: g,
        zoomOffset: this.zoomOffset,
        padTop: () => adapter.map.getPadding().top ?? null,
      }),
    );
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
    // back to the ride's own zoom too; during the entry flight the band's padding continues from where it is, as after a gesture
    d.camera.onGesture({ kind: 'recenter' });
    applyFollow(r, returnToBus(r, { camera: cam, now, padTop: () => adapter.map.getPadding().top ?? null }));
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
  /** @deprecated GL JS only (reads the map's canvas, padding and field of view); removed with the GL Smart Follow path (step 3.6). */
  private smartRideViewport(r: RideState): SmartViewport {
    const map = this.d.adapter.map,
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
   * @deprecated GL JS Smart Follow (JS projection, per-step flight). Native uses `nativeRideStep` (planSmartLeg + one native fit); step
   * 3.6 moves GL JS onto the same intents and deletes this, so Smart Follow has one camera policy again.
   */
  private smartRideCamera(r: RideState, bus: DrawnBus, now: number): Camera | null {
    const adapter = this.d.adapter;
    const smart = r.smart,
      zoomOffset = this.zoomOffset;
    if (!styleWritable(adapter.map) || bus.quality === 'stale' || bus.liveAgeS > RIDE_STALE_S) return null;
    const viewport = this.smartRideViewport(r);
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
    const zoomChanged = zoomOffset !== smart.zoomOffset;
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
                  zoomOffset,
                  bus.displayHeading,
                  change === 'halfway' ? 'bus' : 'previous-stop',
                );
        }
        const at: [number, number] = [bus.displayLon, bus.displayLat];
        // off the route the bus is framed with the nearest stretch of it, so the muted route stays on screen
        const target =
          scene?.camera ??
          (route && !useRoute && r.offRoute
            ? smartOffRouteCamera(route, at, viewport, r.profile.pitch, zoomOffset, bus.displayHeading)
            : null) ??
          smartLocalCamera(at, bus.displayHeading, r.profile.pitch, zoomOffset);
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
            ? planSmartScene(route, scene.end, viewport, r.profile.pitch, zoomOffset, bus.displayHeading, 'overlap')
            : null;
        smart.target = target;
        smart.viewport = viewport;
        smart.zoomOffset = zoomOffset;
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

  /**
   * Smart Follow on the native map (review P1): the leg is chosen from route geometry (`planSmartLeg`), the native renderer fits it in one
   * animated command, and whether the bus is still in the band comes from its framing watch. No JS projection, no per-step camera.
   */
  private nativeRideStep(host: FollowNativeHost, r: RideState, bus: DrawnBus, now: number) {
    const ctl = this.d.ctl;
    const smart = r.smart,
      route = smart.route,
      s = rideProgressS(bus),
      zoomOffset = this.zoomOffset,
      zoomChanged = zoomOffset !== smart.zoomOffset;
    const inBand = host.rideBusInBand(28);
    const change =
      smart.leg && route && s !== null ? smartLegChange(smart.leg, s, route.length, inBand) : inBand === false ? 'recover' : null;
    if (!nativeLegCut(smart, { zoomChanged, change, now })) return;
    const leg = route && s !== null ? planSmartLeg(route, s, bus.displayHeading, change === 'halfway' ? 'bus' : 'previous-stop') : null;
    const maxZoom = Math.min(RIDE.maxZoom, Math.max(RIDE.minZoom, RIDE.zoom + zoomOffset));
    const first = !smart.leg && !smart.target;
    // off the route (no leg) the nearest stretch of it is a preferred target, shed when it cannot fit with the bus
    const stretch = !leg && route && r.offRoute ? this.nativeOffRouteStretch(route, [bus.displayLon, bus.displayLat]) : null;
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
      },
    );
    if (!id) return;
    applyFollow(r, legCut(smart, leg, zoomOffset, now));
  }

  /** One ride step (the bus layer's `onRideFrame`): the banner, the line and the camera for the bus about to be drawn. */
  readonly step = (raw: DrawnBus | null): DrawnBus | null => {
    const d = this.d,
      adapter = d.adapter,
      ctl = d.ctl,
      nativeHost = d.nativeHost,
      route = d.frame();
    const r = this.ride;
    if (!r) return null;
    if (d.router.mounted !== 'route' || !route || route.routeId !== r.routeId || route.direction !== r.direction) {
      this.suspend();
      return null;
    }
    const now = performance.now(),
      dt = now - r.lastStep,
      bus = raw && this.pinRideBus(r, raw);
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
      const back = lookEnd(r, { now, camera: () => adapter.camera(), native: !!nativeHost });
      if (!back) return bus;
      applyFollow(r, back);
      d.updateRouteRecenter();
    }
    if (nativeHost) {
      this.nativeRideStep(nativeHost, r, bus, now);
      return bus;
    }
    const cam = this.smartRideCamera(r, bus, now);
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
    b.setAttribute('aria-label', label);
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

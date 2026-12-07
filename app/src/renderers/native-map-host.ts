// Native MapHost wired directly to ScenePresenter + the platform renderer (TPBusRenderer).
// Replaces legacy AppMap / NativeAppMap / NativeMarker / StyleProps / JS shadow camera on iOS:
// zero maplibre-gl imports, zero WebView map-anchored canvases, zero per-frame camera streaming.
import { reloadWithWebMap } from './map-kind';

import {
  type GeoBounds,
  type Insets,
  type PathGeometrySource,
  type RendererCapabilities,
  type RendererDiagnosticsSnapshot,
  type RouteGeometry,
  type SceneSnapshot,
  type SemanticHighlight,
  type SignalHead,
  type StopPresentation,
  type VehicleTrack,
  type LocationPresentation,
  type RenderProfile,
} from '../renderer-api';

import { ScenePresenter } from '../renderer-host/scene-presenter';
import { CameraDriver, toAxes, toCamera } from '../renderer-host/camera-driver';

import { NativeFleetCoordinator } from '../renderer-host/fleet-coordinator';

import { NativeSignalCoordinator } from '../renderer-host/signal-coordinator';

import { measureViewport, observeViewportRects, type ViewportObserver } from '../presentation/viewport-observer';

import { NativeIOSRenderer } from './native-ios-renderer';

import { NativeAndroidRenderer } from './native-android-renderer';

import { isNativeAndroidRendererAvailable } from './native-availability';

import type { NativeRendererClient } from './native-renderer-client';

import { computeLocationPresentation, type DeviceGpsFix, type RiderJourneyMode } from '../core/journey-position';

import { simplifyLine } from '../core/line-simplify';

import { DEFAULT_THEMES, type ViewThemes } from '../core/theme';

import { DEFAULT_LANG, type Lang } from '../core/i18n';

import type { Direction, Place, StopLocation } from '../core/types';

import type { Camera, SceneFrame } from '../core/scene';

import type { PlatformFeature } from '../core/islands';

import type { LaneBranch } from '../data/lanes';

import type { VehicleKey } from '../core/prediction/types';

import type { RideProfile } from '../core/ride-power';

import type { TapDot } from '../core/maptap';

import { AppCamera } from '../presentation/app-camera';

import { locationNeedsSend } from '../presentation/location-channel';
import { absorbedByHiddenFocus, routeStopTap } from '../presentation/tap-policy';

export { nativeSignalHeads, parseRealHead } from '../presentation/signal-channel';
import {
  callouts,
  crossingHighlights,
  indexPlaces,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeChannels,
  visibleRouteStops,
  hiddenFocusStops,
  type RouteMapRenderInput,
} from '../presentation/context-channels';

import { realNow } from '../perf-clock';

import { effectiveLabelsAvoidBusPaths, onNativeExperimentsChange } from './native-experiments';

export type { RouteMapRenderInput } from '../presentation/context-channels';

/**
 * Application-facing native host backed directly by ScenePresenter and the platform renderer (TPBusRenderer).
 * Zero MapLibre GL JS, zero AppMap/NativeAppMap, zero WebView map-anchored canvases.
 *
 * DEPRECATED SURFACE (#241, #241): main.ts still drives this host through MapAdapter's shape (it is cast to
 * `MapAdapter`): the `map` facade, the `stops`/`labels`/`buses`/`signals` coordinators' AppMap-style methods, the `on*` callbacks, and
 * `apply`/`jumpTo`/`easeTo`. #241 moves main.ts onto `ScenePresenter` intents for both backends and deletes this surface; only the
 * presenter wiring, fleet/signal/context builders and native camera intents (`fitRide`, `animateCamera`, framing watches) remain.
 * The cast means TypeScript does not catch a call to a MapAdapter member this host lacks: add no new callers.
 */
export class NativeMapHost {
  readonly kind = 'native' as const;
  readonly appCamera = new AppCamera(
    f => requestAnimationFrame(f),
    () => performance.now(),
  );
  readonly buses: NativeFleetCoordinator;
  private offExperiments: () => void;
  readonly signals: NativeSignalCoordinator;
  readonly stops = {
    getObstacles: null as null | (() => unknown),
    requestPlace() {},
    setPlaces(_p: readonly Place[], _w?: (p: Place) => number) {},
    setLanguage(_l: Lang) {},
    setContext(_ctx: { nearby?: readonly string[] | null; search?: readonly string[] | null }) {},
    schedule() {},
  };
  readonly labels = {
    onTap: (_id: string, _e?: MouseEvent) => {},
    schedule(_ms?: number, _why?: string) {},
    clear() {},
    set() {},
  };
  buildingLayerId(): string {
    return 'building-3d';
  }

  /**
   * How often the context's sides were built by walking the city's place list, how often the place list was indexed, and how many places
   * those walks visited (#271): JS work that scales with the city. Indexing happens when the places change (`setPlaces`), never on a tap;
   * with `stopCatalog` a tap builds its sides from the index (#272). Read by the scale test and report (`tests/renderer-scale.test.ts`).
   */
  readonly perfCounters = { placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 };

  private renderer: NativeRendererClient;
  private presenter: ScenePresenter | null = null;
  private viewportObserver: ViewportObserver | null = null;
  private baseUsableResolve: (() => void) | null = null;
  private baseUsablePromise: Promise<void>;
  private places: readonly Place[] = [];
  /** Location id → the positions in `places` of the places that hold it, ascending (#272): built when the places change. */
  private placeIndexByLoc = new Map<string, number[]>();
  private weightOf: (p: Place) => number = p => p.locations.length;
  /** The renderer draws the city's stops from its own catalog (RendererCapabilities.stopCatalog, contract §17): send only the open place's sides. */
  private rendererStopCatalog = false;
  private lang: Lang = DEFAULT_LANG;
  private themes: ViewThemes = { ...DEFAULT_THEMES };
  private framingInsets: Insets = { top: 70, right: 0, bottom: 140, left: 0 };
  private selectedLocs: StopLocation[] = [];
  private selectedLocId: string | null = null;
  /** The zero-state sheet's stop highlights (#328): location id → palette index. Drawn only while no stop or route is open. */
  private marks = new Map<string, number>();
  /** The carousel card in view's side (glows on the map). */
  private activeMark: string | null = null;
  private locLabels: readonly string[] = [];
  private laneData = new Map<string, LaneBranch[]>();
  private islandFeats: PlatformFeature[] = [];
  private routeMode = false;
  private routeDrawable = false;
  private routeApprox = false;
  /** The route's stops as built, and as drawn: without the focus stops while `setRouteFocusVisible(false)` holds. */
  private routeStopsAll: StopPresentation[] = [];
  private routeStops: StopPresentation[] = [];
  private routeFocusVisible = true;
  private routeLoops: ReadonlySet<string> = new Set();
  /** The route overlay's lines as last set, and whether the ride hides them (`hideLayers`). */
  private routeLines: RouteGeometry[] = [];
  private routeLinesHidden = false;
  private highlights: SemanticHighlight[] = [];
  private deviceFix: DeviceGpsFix | null = null;
  private sentLocation: LocationPresentation | null = null;
  private journeyMode: RiderJourneyMode = 'browsing';
  private trackedBusAvailable = false;
  private lowPower = false;
  private rideSolid = false;
  private obscured = false;
  private reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private mapListeners = new Map<string, Set<(e: Record<string, unknown>) => void>>();
  /** The camera half (step 3.2c): frames to commands, the animation in flight, chained eases, Smart Follow fits. */
  private readonly cam = new CameraDriver({
    presenter: () => this.presenter,
    insets: () => this.framingInsets,
    setInsets: insets => this.setFramingInsets(insets),
    now: () => performance.now(),
  });
  private lastDiag: RendererDiagnosticsSnapshot | null = null;
  private rideRotateEnabled = true;
  private interactive = true;

  /**
   * TEMPORARY (#241 deletes it): the camera reads, camera intents and event hooks main.ts still calls through `adapter.map`. It carries no
   * projection (`project`, `getBounds`, field of view are gone): visibility comes from native checkpoints (`visibleBounds`, framing
   * watches) and fitting from native commands. Add no new callers.
   */
  readonly map: {
    readonly kind: 'native';
    getCenter: () => { lng: number; lat: number; toArray: () => [number, number] };
    getZoom: () => number;
    getPitch: () => number;
    getBearing: () => number;
    getPadding: () => Insets;
    jumpTo: (o: { center?: [number, number]; zoom?: number; pitch?: number; bearing?: number }) => void;
    easeTo: (o: { center?: [number, number]; zoom?: number; pitch?: number; bearing?: number; duration?: number; easeId?: string }) => void;
    stop: () => void;
    on: (ev: string, fn: (e: Record<string, unknown>) => void) => void;
    off: (ev: string, fn: (e: Record<string, unknown>) => void) => void;
    getContainer: () => HTMLElement;
    getCanvas: () => { clientWidth: number; clientHeight: number; getBoundingClientRect: () => DOMRect };
    scrollZoom: { isEnabled: () => boolean; enable: (o?: unknown) => void; disable: () => void };
    dragRotate: { isEnabled: () => boolean; enable: () => void; disable: () => void };
    touchZoomRotate: {
      isEnabled: () => boolean;
      enable: (o?: unknown) => void;
      disable: () => void;
      enableRotation: () => void;
      disableRotation: () => void;
    };
    touchPitch: { isEnabled: () => boolean; enable: () => void; disable: () => void };
  };

  onRouteContact: () => void = () => {};
  onRouteRelease: () => void = () => {};
  onEmptyMapTap: () => void = () => {};
  onRouteGestureMove: (camera: Camera) => void = () => {};
  onPlaceTap: (placeId: string, locationId?: string) => void = () => {};
  onPlaceWarm: (placeId: string, locationId: string) => void = () => {};
  onFreeMove: (c: Camera, userInitiated?: boolean) => void = () => {};
  onStopMove: (c: Camera, userInitiated?: boolean) => void = () => {};
  onRouteStopTap: (occurrence: number, locationId: string) => void = () => {};
  onRouteLoopStopTap: (direction: Direction, occurrence: number) => void = () => {};
  onLocationTap: (locationId: string) => void = () => {};
  onStopChoose: (options: TapDot[]) => void = () => {};
  onEmptyTap: () => boolean = () => false;
  onRouteOverlayChange: () => void = () => {};

  /** Native renderer recreations after a failure in this session (bounded, so a renderer that keeps failing is left failed). */
  private recoveries = 0;
  private static readonly MAX_RECOVERIES = 2;

  constructor(
    renderer?: NativeRendererClient,
    private readonly makeRenderer: () => NativeRendererClient = () =>
      isNativeAndroidRendererAvailable() ? new NativeAndroidRenderer() : new NativeIOSRenderer(),
  ) {
    this.renderer = renderer ?? makeRenderer();
    this.buses = new NativeFleetCoordinator(this, { deviceNow: realNow, dev: import.meta.env.DEV });
    this.offExperiments = onNativeExperimentsChange(() => this.syncProfile()); // a Debug tab switch applies at once
    this.signals = new NativeSignalCoordinator(this, { deviceNow: realNow });
    this.baseUsablePromise = new Promise<void>(resolve => {
      this.baseUsableResolve = resolve;
    });

    this.map = {
      kind: 'native',
      getCenter: () => {
        const c = this.camera().center;
        return { lng: c[0], lat: c[1], toArray: () => [c[0], c[1]] };
      },
      getZoom: () => this.camera().zoom,
      getPitch: () => this.camera().pitch,
      getBearing: () => this.camera().bearing,
      getPadding: () => ({ ...this.framingInsets }),
      jumpTo: o => this.jumpTo(o),
      easeTo: o => (o.easeId ? this.cam.easeChained(o.easeId, o, o.duration ?? 550) : this.easeTo(o, o.duration ?? 550)),
      stop: () => this.stopCamera(),
      on: (ev, fn) => {
        let s = this.mapListeners.get(ev);
        if (!s) this.mapListeners.set(ev, (s = new Set()));
        s.add(fn);
      },
      off: (ev, fn) => {
        this.mapListeners.get(ev)?.delete(fn);
      },
      getContainer: () => document.getElementById('map') ?? document.body,
      getCanvas: () => ({
        clientWidth: window.innerWidth || 390,
        clientHeight: window.innerHeight || 844,
        getBoundingClientRect: () => new DOMRect(0, 0, window.innerWidth || 390, window.innerHeight || 844),
      }),
      scrollZoom: {
        isEnabled: () => true,
        enable: () => {},
        disable: () => {},
      },
      dragRotate: {
        isEnabled: () => this.rideRotateEnabled,
        enable: () => {
          this.rideRotateEnabled = true;
          this.syncInteraction();
        },
        disable: () => {
          this.rideRotateEnabled = false;
          this.syncInteraction();
        },
      },
      touchZoomRotate: {
        isEnabled: () => true,
        enable: () => {},
        disable: () => {},
        enableRotation: () => {
          this.rideRotateEnabled = true;
          this.syncInteraction();
        },
        disableRotation: () => {
          this.rideRotateEnabled = false;
          this.syncInteraction();
        },
      },
      touchPitch: {
        isEnabled: () => false,
        enable: () => {},
        disable: () => {},
      },
    };
  }

  get tpbusRenderer(): NativeRendererClient {
    return this.renderer;
  }

  async init(_container: string, places: readonly Place[], start: Camera, weightOf?: (p: Place) => number): Promise<this | null> {
    this.places = places;
    this.indexPlaces();
    if (weightOf) this.weightOf = weightOf;
    document.documentElement.classList.add('native-map');

    const viewport = measureViewport(this.framingInsets);
    const initialScene: SceneSnapshot = {
      contextEpoch: 1,
      viewport,
      basemap: {
        theme: this.themes.map,
        stopTheme: this.themes.stop,
        stylized: 0,
        language: this.lang,
        landmarkPriority: 'normal',
      },
      context: { routes: [], stops: this.buildPlaceStops(), highlights: [] },
      fleet: { tracks: [] },
      signals: { heads: [] },
      location: { source: 'device', visibility: 'hidden' },
      interaction: { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true },
      profile: { ...this.profile(), detail: this.lowPower ? 'simplified' : 'adaptive' },
    };

    this.presenter = new ScenePresenter({
      renderer: this.renderer,
      generation: 1,
      initialCamera: toAxes(start),
      initialScene,
      callbacks: {
        onStatus: st => {
          if (st.basemap === 'usable' || st.basemap === 'unavailable') {
            this.baseUsableResolve?.();
            this.baseUsableResolve = null;
          }
          if (st.phase === 'failed') void this.recoverRenderer();
        },
        onStopTap: (placeId, locationId) => {
          // a hidden focus marker sits over its own place's marker and absorbs the tap, as on the web map
          if (this.hiddenFocus().some(s => s.locationId === locationId)) return;
          this.onPlaceTap(placeId, locationId);
        },
        onStopChoose: options => this.onStopChoose(options.map(o => ({ lid: o.locationId, pid: o.placeId, x: 0, y: 0, r: 8 }))),
        onRouteStopTap: (_routeId, direction, occurrence, locationId) => {
          const tap = routeStopTap(this.routeLoops, { direction, occurrence, locationId });
          if (tap.kind === 'loop') this.onRouteLoopStopTap(tap.direction, tap.occurrence);
          else this.onRouteStopTap(tap.occurrence, tap.locationId);
        },
        onEmptyMapTap: coordinate => {
          const hidden = this.hiddenFocus().map(s => s.coordinate);
          if (hidden.length && coordinate && absorbedByHiddenFocus(hidden, [coordinate[0], coordinate[1]], this.camera().zoom)) return;
          if (!this.onEmptyTap()) this.onEmptyMapTap();
        },
        onGestureStarted: axes => {
          this.cam.gestureStarted();
          if (this.routeMode) this.onRouteContact();
          if (axes.includes('center')) this.fire('dragstart', { originalEvent: { type: 'native-gesture' } });
          if (axes.includes('zoom')) this.fire('zoomstart', { originalEvent: { type: 'native-gesture' } }); // a pinch is a move of the person's own too
          if (axes.includes('bearing')) this.fire('rotatestart', { originalEvent: { type: 'native-gesture' } });
          if (axes.includes('tilt')) this.fire('pitchstart', { originalEvent: { type: 'native-gesture' } });
        },
        onGestureEnded: (_axes, cam) => {
          this.cam.gestureEnded();
          const c = toCamera(cam);
          this.fire('rotate', {});
          this.fire('pitch', {});
          this.fire('moveend', {});
          if (this.routeMode) {
            this.onRouteGestureMove(c);
            this.onRouteRelease();
          } else {
            this.onFreeMove(c, true);
          }
        },
        onCommandEnded: id => this.cam.commandEnded(id),
        onFramingWatchChanged: w => {
          const m = /^ride-bus-(\d+)$/.exec(w.id);
          if (m) this.onRideWatchChange(Number(m[1]), w.inside);
        },
        onCameraSettled: (cam, userInitiated) => {
          // App-camera settling follows the native terminal event, not synthetic per-frame `moved()` calls.
          this.appCamera.moved();
          this.fire('rotate', {});
          this.fire('pitch', {});
          this.fire('moveend', {});
          if (!userInitiated) return;
          this.buses.cameraSettled(); // a gesture, not the app's own camera steps (a ride's Smart Follow ends one every step)
          const c = toCamera(cam);
          if (this.routeMode) this.onRouteGestureMove(c);
          else this.onFreeMove(c, true);
        },
      },
    });

    try {
      this.noteCapabilities(await this.presenter.start());
    } catch (error) {
      if (isNativeAndroidRendererAvailable() && reloadWithWebMap()) return null;
      throw error;
    }
    this.viewportObserver = observeViewportRects(
      () => this.framingInsets,
      vp => this.presenter?.updateViewport(vp),
    );
    this.syncLocation(); // a fix that came before the renderer
    return this;
  }

  /**
   * The native renderer failed while JS lives on: replace it with a new instance (a new generation). The presenter re-mints the live
   * fleet's paths, replays the desired scene and restores the camera from its checkpoint without replaying old commands (review P1).
   */
  private async recoverRenderer(): Promise<void> {
    if (!this.presenter) return;
    if (this.recoveries >= NativeMapHost.MAX_RECOVERIES) {
      if (isNativeAndroidRendererAvailable()) reloadWithWebMap();
      return;
    }
    this.recoveries++;
    this.renderer = this.makeRenderer();
    this.cam.rendererReplaced();
    try {
      this.noteCapabilities(await this.presenter.attachReplacement(this.renderer));
    } catch (error) {
      if (isNativeAndroidRendererAvailable()) reloadWithWebMap();
      else console.error('[tpbus] renderer replacement failed', error);
    }
  }

  private noteCapabilities(caps: RendererCapabilities): void {
    if (caps.stopCatalog === this.rendererStopCatalog) return;
    this.rendererStopCatalog = caps.stopCatalog;
    this.syncStops();
  }

  async whenBaseShown(capMs = 400): Promise<boolean> {
    let settled = false;
    await Promise.race([
      this.baseUsablePromise.then(() => {
        settled = true;
      }),
      new Promise<void>(r => setTimeout(r, capMs)),
    ]);
    return settled;
  }

  async whenIdle(capMs = 10_000): Promise<void> {
    await this.whenBaseShown(capMs);
  }

  showLaunchGrid(_splashGone: Promise<void>): void {}
  /**
   * The ride hides the route overlay's own lines (main.ts `RIDE_HIDDEN_LAYERS`): its smoothed road ahead replaces them, where the raw road
   * shape under it zigzagged at every junction. Other layer ids have no native counterpart.
   */
  hideLayers(layers: unknown, hide = true): void {
    if (!Array.isArray(layers) || !layers.includes('rt-line') || this.routeLinesHidden === hide) return;
    this.routeLinesHidden = hide;
    this.presenter?.updateContextPart({ routes: hide ? [] : this.routeLines });
  }
  setRideAhead(points: readonly (readonly [number, number])[] | null, muted = false): void {
    const rest = this.highlights.filter(h => h.id !== 'ride-ahead');
    if (points && points.length >= 2) {
      this.highlights = [
        ...rest,
        {
          id: 'ride-ahead',
          kind: 'approach',
          // A smoothed path with a point every 5 m, resent as the ride advances: kept to its bends, at 0.1 m precision (was 60–90 KB).
          points: simplifyLine(points),
          selected: !muted,
        },
      ];
    } else {
      this.highlights = rest;
    }
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }
  setMarchPaused(_paused: boolean): void {}
  renderNow(_holdMs?: number): void {}
  setRouteFocusVisible(visible: boolean): void {
    if (this.routeFocusVisible === visible) return;
    this.routeFocusVisible = visible;
    if (!this.routeStopsAll.some(s => s.routeOccurrence?.isContext || s.routeOccurrence?.isSelected)) return; // nothing to hide or show
    this.routeStops = visibleRouteStops(this.routeStopsAll, visible);
    this.syncStops();
    this.syncCallouts();
  }

  private hiddenFocus(): StopPresentation[] {
    return hiddenFocusStops(this.routeStopsAll, this.routeFocusVisible);
  }
  setRouteChrome(_chrome: unknown): void {}
  stopRouteMotion(): void {
    this.stopCamera();
  }
  stopRouteGesture(): void {
    this.cam.gestureEnded();
  }
  routeOverlayObstacles(): { rects: never[]; segs: never[] } {
    return { rects: [], segs: [] };
  }
  routePillLids(): Set<string> {
    return new Set();
  }
  selectDot(lid: string, pid: string): void {
    this.onPlaceTap(pid, lid);
  }

  /** Ground visible in the framing band at the latest native checkpoint (native projection), or null before the first one. */
  visibleBounds(): GeoBounds | null {
    return this.presenter?.visibleBounds ?? null;
  }

  camera(): Camera {
    return this.cam.camera();
  }

  jumpTo(c: Partial<Camera>): void {
    this.cam.jumpTo(c);
  }

  easeTo(c: Partial<Camera>, durationMs = 550): string | undefined {
    return this.cam.easeTo(c, durationMs);
  }

  stopCamera(): void {
    this.cam.stopCamera();
  }

  /** A scene frame from SceneController (CameraDriver.apply). */
  apply(frame: SceneFrame): void {
    this.cam.apply(frame);
  }

  /** One interruptible native camera command for a whole SceneController transition (CameraDriver.animateCamera). */
  animateCamera(frame: SceneFrame, ms: number, onEnd: () => void): void {
    this.cam.animateCamera(frame, ms, onEnd);
  }

  /** Smart Follow: one native fit of a ride leg (CameraDriver.fitRide). */
  fitRide(
    points: readonly (readonly [number, number])[],
    opts: {
      bearingDeg: number;
      tilted: boolean;
      zoomRange: { min: number; max: number };
      marginPt: number;
      durationMs: number;
      /** Points kept in view too when they fit with `points` in the zoom range; the renderer sheds them otherwise. */
      preferred?: readonly (readonly [number, number])[];
    },
    onEnd?: (camera: Camera) => void,
  ): string | null {
    return this.cam.fitRide(points, opts, onEnd);
  }

  /** Framing watches on the followed bus (margins in pt), or none. Results: `rideBusInBand`, `onRideWatchChange`. */
  setRideWatches(vehicle: VehicleKey | null, marginsPt: readonly number[] = []): void {
    this.presenter?.updateWatches(
      vehicle ? marginsPt.map(m => ({ id: `ride-bus-${m}`, target: { kind: 'vehicle' as const, id: vehicle }, marginPt: m })) : [],
    );
  }

  /** Whether the followed bus was inside the band (with this margin) at the latest native report; undefined before one. */
  rideBusInBand(marginPt: number): boolean | undefined {
    return this.presenter?.watchInside(`ride-bus-${marginPt}`);
  }

  onRideWatchChange: (marginPt: number, inside: boolean) => void = () => {};

  private setFramingInsets(insets: Insets): void {
    const f = this.framingInsets;
    if (f.top === insets.top && f.right === insets.right && f.bottom === insets.bottom && f.left === insets.left) return;
    this.framingInsets = insets;
    this.sendViewport();
  }

  /** The viewport for the current insets, through the observer once it runs (it holds its measurement while the sheet moves). */
  private sendViewport(): void {
    if (this.viewportObserver) this.viewportObserver.refresh();
    else this.presenter?.updateViewport(measureViewport(this.framingInsets));
  }

  /**
   * SceneController: the sheet starts moving (at most `maxSheetPx` tall on the way) or comes to rest. The page is not measured while it
   * moves; its touch area covers the sheet's whole path meanwhile (ViewportObserver.holdForSheet).
   */
  sheetMotion(moving: boolean, maxSheetPx = 0): void {
    if (moving) this.viewportObserver?.holdForSheet(maxSheetPx);
    else this.viewportObserver?.release();
    this.buses.hold(moving);
  }

  setPlaces(places: readonly Place[], weightOf?: (p: Place) => number): void {
    this.places = places;
    this.indexPlaces();
    if (weightOf) this.weightOf = weightOf;
    this.syncStops();
  }

  setThemes(themes: ViewThemes): void {
    this.themes = { ...themes };
    this.presenter?.updateBasemap({
      theme: themes.map,
      stopTheme: themes.stop,
      language: this.lang,
      landmarkPriority: this.routeMode ? 'subdued' : 'normal',
    });
  }

  setLanguage(lang: Lang): void {
    this.lang = lang;
    this.signals.lang = lang;
    this.presenter?.updateBasemap({
      theme: this.themes.map,
      stopTheme: this.themes.stop,
      language: lang,
      landmarkPriority: this.routeMode ? 'subdued' : 'normal',
    });
    this.syncStops();
  }

  setTopPadding(px: number): void {
    this.framingInsets = { ...this.framingInsets, top: Math.round(px) };
    this.sendViewport();
  }

  setInteractive(on: boolean): void {
    this.interactive = on;
    this.syncInteraction();
  }

  /**
   * The interaction policy: the sheet decides whether the map takes gestures, the ride whether it rotates. While following a bus, pinch
   * and rotate stay anchored to the camera centre, so a zoom in place keeps following (the ride judges a gesture by whether the centre
   * moved, as GL JS's zoom around the bus does).
   */
  private syncInteraction(): void {
    const on = this.interactive;
    this.presenter?.updateInteraction({
      pan: on,
      zoom: on,
      rotate: on && this.rideRotateEnabled,
      // A two-finger tilt while browsing, as the GL JS map allows (MapAdapter: touchPitch outside route mode); it settles flat or tilted.
      pitch: on && !this.routeMode,
      doubleTapZoom: on,
      ...(this.journeyMode === 'remoteFollow' || this.journeyMode === 'ridingConfident' ? { anchorGesturesToCenter: true } : {}),
    });
  }

  setRideProfile(p: RideProfile | null): void {
    this.lowPower = !!p?.lowPower;
    this.rideSolid = p?.buses === 'solid';
    this.syncProfile();
  }

  setRouteMode(on: boolean): void {
    if (this.routeMode === on) return;
    this.routeMode = on;
    // The epoch advance first: the interaction, signals, callouts and basemap below, and the route set or cleared with them, then go in
    // the one transaction of this action (#272).
    this.presenter?.advanceContextEpoch();
    this.syncInteraction();
    this.signals.setRouteContext(on);
    this.syncCallouts();
    this.presenter?.updateBasemap({
      theme: this.themes.map,
      stopTheme: this.themes.stop,
      language: this.lang,
      landmarkPriority: on ? 'subdued' : 'normal',
    });
  }

  isRouteGestureActive(): boolean {
    return this.cam.gestureActive;
  }

  hasDrawableRoute(): boolean {
    return this.routeDrawable;
  }

  hasApproximateRouteGeometry(): boolean {
    return this.routeApprox;
  }

  setLocations(locs: StopLocation[], selectedId: string | null, labels: readonly string[] = []): void {
    // Another place (or none): the previous place's islands and crossings go in this same transaction (contract §19 C5), not when the
    // new place's own arrive. A side switch or a language change keeps the place's sides, and its islands and crossings.
    const prevIds = new Set(this.selectedLocs.map(l => l.id));
    if (locs.length !== this.selectedLocs.length || locs.some(l => !prevIds.has(l.id))) {
      this.islandFeats = [];
      this.highlights = this.highlights.filter(h => h.kind !== 'crossing');
    }
    this.selectedLocs = locs;
    this.selectedLocId = selectedId;
    this.locLabels = labels;
    this.syncStops();
    // Lanes and boarding-side pills belong to the selected place's locations (GL draws lanes from its last locations too): clearing the
    // locations clears them (re-shoot: stale lanes on the home map).
    this.syncLanes();
    this.syncIslands();
    this.syncCallouts();
  }

  setLanes(branches: Map<string, LaneBranch[]>): void {
    this.laneData = branches;
    this.syncLanes();
  }

  /** The free map's carousel card in view (no place open): its side's lanes and marching chevrons, as a selected side in palette colour `ci`. */
  private laneFocus: { loc: StopLocation; ci: number } | null = null;
  setLaneFocus(loc: StopLocation | null, ci = 0): void {
    if (loc?.id === this.laneFocus?.loc.id && ci === (this.laneFocus?.ci ?? 0)) return;
    this.laneFocus = loc ? { loc, ci } : null;
    this.syncLanes();
  }

  /** Each boarding side's lanes and the selected side's bay (presentation/context-channels' `laneHighlights`). */
  private syncLanes(): void {
    const lanes = laneHighlights({
      selectedLocs: this.selectedLocs,
      selectedLocId: this.selectedLocId,
      laneFocus: this.laneFocus,
      laneData: this.laneData,
    });
    this.highlights = [...this.highlights.filter(h => h.kind !== 'lane' && h.kind !== 'bay'), ...lanes];
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }

  /** Boarding-side destination pills for the selected place, and the selected route stop's pill. */
  private syncCallouts(): void {
    const first = this.selectedLocs[0];
    const placeId = first ? this.places[this.placeIndexByLoc.get(first.id)?.[0] ?? -1]?.id : undefined;
    this.presenter?.updateContextPart({
      callouts: callouts({
        routeMode: this.routeMode,
        placeId,
        selectedLocs: this.selectedLocs,
        selectedLocId: this.selectedLocId,
        locLabels: this.locLabels,
        routeStops: this.routeStops,
      }),
    });
  }

  setIslands(features: PlatformFeature[]): void {
    this.islandFeats = features;
    this.syncIslands();
  }

  /** The open place's islands, coloured by the side each serves (presentation/context-channels' `islandHighlights`). */
  private syncIslands(): void {
    const isl = islandHighlights(this.islandFeats, this.selectedLocs, this.selectedLocId);
    this.highlights = [...this.highlights.filter(h => h.kind !== 'island'), ...isl];
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }

  setCrossings(lines: [number, number][][]): void {
    const cross = crossingHighlights(lines);
    this.highlights = [...this.highlights.filter(h => h.kind !== 'crossing'), ...cross];
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }

  setRoute(input: RouteMapRenderInput | null): void {
    if (!input) {
      this.routeStopsAll = [];
      this.routeLoops = new Set();
      this.routeStops = [];
      this.routeFocusVisible = true; // as MapAdapter's clearRouteOverlay
      this.routeLines = [];
      this.routeDrawable = false;
      this.routeApprox = false;
      this.presenter?.updateContextPart({ routes: [], stops: this.buildPlaceStops() }, true);
      this.syncCallouts();
      this.onRouteOverlayChange();
      return;
    }
    const { routes, stops: rStops, approximate, loops } = routeChannels(input);
    this.routeLoops = loops;
    this.routeStopsAll = rStops;
    this.routeStops = visibleRouteStops(rStops, this.routeFocusVisible);
    this.routeLines = routes;
    this.routeDrawable = routes.length > 0;
    this.routeApprox = approximate;
    this.presenter?.updateContextPart(
      { routes: this.routeLinesHidden ? [] : routes, stops: [...this.buildPlaceStops(), ...this.routeStops] },
      true,
    );
    this.syncCallouts();
    this.onRouteOverlayChange();
  }

  /**
   * Same call shape as `MapAdapter.setYou`, which main.ts uses for both hosts. `stale` has no v1
   * counterpart: the native location scene carries no in-map staleness styling.
   */
  setYou(lonLat: [number, number] | null, opts: { accuracyM?: number | null; stale?: boolean } = {}): void {
    if (!lonLat) return this.clearYou();
    this.deviceFix = {
      coordinate: [lonLat[0], lonLat[1]],
      accuracyMetres: opts.accuracyM ?? null,
      headingDeg: this.deviceFix?.headingDeg ?? null,
      takenAtMs: Date.now(),
    };
    this.syncLocation();
  }

  clearYou(): void {
    this.deviceFix = null;
    this.syncLocation();
  }

  setHeading(deg: number | null): void {
    if (this.deviceFix) {
      this.deviceFix = { ...this.deviceFix, headingDeg: deg };
      this.syncLocation();
    }
  }

  setJourneyPresentation(mode: RiderJourneyMode, trackedBusAvailable: boolean): void {
    this.journeyMode = mode;
    this.trackedBusAvailable = trackedBusAvailable;
    this.presenter?.setSmartFollowActive(mode === 'ridingConfident' || mode === 'remoteFollow');
    this.syncInteraction();
    this.syncLocation();
  }

  setPowerAndVisibility(lowPower: boolean, obscured: boolean): void {
    this.lowPower = lowPower;
    this.obscured = obscured;
    this.syncProfile();
  }

  syncProfile(): void {
    this.presenter?.updateProfile(this.profile());
  }

  private profile(): RenderProfile {
    // Debug builds only: a value saved by a dev build must not switch it on in a release installed over it.
    const avoid = import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1' ? effectiveLabelsAvoidBusPaths() : 'off';
    return {
      power: this.lowPower ? 'low' : 'normal',
      visibility: this.obscured ? 'obscured' : 'visible',
      // A ride draws solid buses whatever the 3D-bus setting (as GL JS's ride does, ui/bus-layer.ts); Low Power Mode draws them flat.
      detail: this.lowPower || (!this.buses.solidEnabled && !this.rideSolid) ? 'simplified' : 'adaptive',
      motion: this.reducedMotion ? 'reduced' : 'standard',
      ...(avoid !== 'off' ? { labelsAvoidBusPaths: avoid } : {}),
    };
  }

  /** The route view's next-bus line (from the first stop ahead of the bus to the selected stop), or null for none. */
  setNextBusLine(points: readonly (readonly [number, number])[] | null): void {
    const rest = this.highlights.filter(h => h.id !== 'next-bus');
    if (!points && rest.length === this.highlights.length) return;
    this.highlights = points ? [...rest, { id: 'next-bus', kind: 'nextBus', points: points.map(p => [p[0], p[1]] as const) }] : rest;
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }

  pathRefFor(shapeKey: string, geom: PathGeometrySource | (() => PathGeometrySource)) {
    return this.presenter?.pathRefFor(shapeKey, geom) ?? null;
  }

  pushFleetTracks(tracks: readonly VehicleTrack[]): void {
    this.presenter?.updateFleet(tracks);
  }

  pushSignals(heads: readonly SignalHead[]): void {
    this.presenter?.updateSignals(heads);
  }

  /** Dev and perf builds: the last messages across the renderer bridge (bridge-trace.ts). */
  bridgeRecords() {
    return this.renderer.bridgeRecords();
  }

  async frames(): Promise<number> {
    const d = await this.renderer.getDiagnostics();
    return d.basemapFrames;
  }

  async phaseExtras(): Promise<Record<string, string | number>> {
    const d: RendererDiagnosticsSnapshot = await this.renderer.getDiagnostics();
    const prev = this.lastDiag;
    this.lastDiag = d;
    return {
      basemapFrames: prev ? Math.max(0, d.basemapFrames - prev.basemapFrames) : d.basemapFrames,
      overlayFrames: prev ? Math.max(0, d.overlayFrames - prev.overlayFrames) : d.overlayFrames,
      nbSteps: prev ? Math.max(0, d.overlayMotionTicks - prev.overlayMotionTicks) : d.overlayMotionTicks,
      nbOnScreen: d.overlayVehiclesVisible,
      nbBuses: d.overlayVehiclesTotal,
      bridgeIn: prev ? Math.max(0, d.bridgeMessagesIn - prev.bridgeMessagesIn) : d.bridgeMessagesIn,
      bridgeOut: prev ? Math.max(0, d.bridgeMessagesOut - prev.bridgeMessagesOut) : d.bridgeMessagesOut,
      pinnedPaths: d.pinnedPathCount,
      cachedPaths: d.cachedPathCount,
      thermal: d.thermalState ?? 'nominal',
      lowPower: d.lowPowerMode ? 1 : 0,
    };
  }

  async dispose(): Promise<void> {
    this.offExperiments();
    this.buses.detach();
    this.signals.dispose();
    this.viewportObserver?.dispose();
    await this.presenter?.dispose();
  }

  /**
   * The free map's stop highlights: the zero-state carousel card in view and the starred sides. They go as `relevant` sides with a palette
   * colour and never `selected` or `focused`, so a backend draws them in its colour over the base layer without dimming the other stops
   * (iOS: StopSplit's active layer, every zoom from 11, named first). Ignored while a stop or route is open.
   */
  setStopMarks(marks: { active: string | null; starred: readonly string[] }, colors: { active: number; starred: number }): void {
    const next = new Map<string, number>(marks.starred.map(id => [id, colors.starred] as const));
    if (marks.active) next.set(marks.active, colors.active);
    if (next.size === this.marks.size && [...next].every(([id, c]) => this.marks.get(id) === c) && marks.active === this.activeMark) return;
    this.marks = next;
    this.activeMark = marks.active;
    this.syncStops();
  }

  /** Index the place list by location id: once per place list (`setPlaces`), so a tap never walks the city (#272). */
  private indexPlaces(): void {
    this.placeIndexByLoc = indexPlaces(this.places, this.perfCounters);
  }

  /** The place stops channel (presentation/context-channels). */
  private buildPlaceStops(): StopPresentation[] {
    return placeStops(
      {
        places: this.places,
        placeIndexByLoc: this.placeIndexByLoc,
        weightOf: this.weightOf,
        lang: this.lang,
        rendererStopCatalog: this.rendererStopCatalog,
        selectedLocs: this.selectedLocs,
        selectedLocId: this.selectedLocId,
        routeMode: this.routeMode,
        marks: this.marks,
        activeMark: this.activeMark,
      },
      this.perfCounters,
    );
  }

  private syncStops(): void {
    this.presenter?.updateContextPart({ stops: [...this.buildPlaceStops(), ...this.routeStops] });
  }

  private syncLocation(): void {
    const loc = computeLocationPresentation({
      mode: this.journeyMode,
      deviceFix: this.deviceFix,
      trackedBusAvailable: this.trackedBusAvailable,
      nowMs: Date.now(),
    });
    // Sent when a device location's kind changes, or on every change of a journey estimate (location-channel.ts).
    if (!locationNeedsSend(this.sentLocation, loc) || !this.presenter) return; // before init, the initial scene's location is hidden and init sends the current one
    this.sentLocation = loc;
    this.presenter.updateLocation(loc);
  }

  private fire(ev: string, data: Record<string, unknown>): void {
    for (const fn of this.mapListeners.get(ev) ?? []) fn(data);
  }
}

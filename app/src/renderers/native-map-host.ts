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
import { pillVisit, type RouteMapRenderInput } from '../presentation/context-channels';
import {
  HIGHLIGHT_PART,
  NO_MARKS,
  NO_SIDES,
  SceneChannelBuilder,
  applySceneWrite,
  replaceHighlights,
  type SceneInputs,
  type SceneWrite,
} from '../presentation/scene-channels';
import type { MapHost } from '../presentation/map-intent';
import type { CameraHostPort, CameraMove, CameraOutcome } from '../presentation/camera-director';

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
export class NativeMapHost implements MapHost, CameraHostPort {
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
  /**
   * What the context channels are built from (presentation/scene-channels.ts). Each write replaces the fields it sets with new objects,
   * so the memoised builders rebuild what reads them. The place index is built when the places change (`setPlaces`), never on a tap
   * (#272); with `rendererStopCatalog` the renderer draws the city's stops from its own catalog (contract §17) and only the open place's
   * sides are sent. The home marks (#328) are drawn only while no stop or route is open.
   */
  private scene: SceneInputs = {
    catalog: { places: [], placeIndexByLoc: new Map(), weightOf: p => p.locations.length },
    lang: DEFAULT_LANG,
    rendererStopCatalog: false,
    sides: NO_SIDES,
    routeMode: false,
    marks: NO_MARKS,
    laneFocus: null,
    lanes: new Map(),
    islands: [],
    crossings: [],
    route: null,
    routeFocusVisible: true,
    rideAhead: null,
    nextBus: null,
  };
  private readonly channels: SceneChannelBuilder;
  private themes: ViewThemes = { ...DEFAULT_THEMES };
  private framingInsets: Insets = { top: 70, right: 0, bottom: 140, left: 0 };
  /** Whether the ride hides the route overlay's lines (`hideLayers`). */
  private routeLinesHidden = false;
  /** The context's highlights as last sent: each part in the order it was last set (scene-channels' `replaceHighlights`). */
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
    this.channels = new SceneChannelBuilder(this.perfCounters);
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
    this.applyWrite({ places: { list: places, weight: weightOf } });
    document.documentElement.classList.add('native-map');

    const viewport = measureViewport(this.framingInsets);
    const initialScene: SceneSnapshot = {
      contextEpoch: 1,
      viewport,
      basemap: {
        theme: this.themes.map,
        stopTheme: this.themes.stop,
        stylized: 0,
        language: this.scene.lang,
        landmarkPriority: 'normal',
      },
      context: { routes: [], stops: [...this.channels.placeStops(this.scene)], highlights: [] },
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
        onRouteStopTap: (_routeId, direction, occurrence, locationId, viaCallout) => {
          const route = this.channels.route(this.scene);
          // A pill opens the visit it is drawn for, which for a stop visited twice need not be its marker's (the callout's target, which
          // the renderer's labels key on): the web map's rule (ui/route-draw.ts `routePills`).
          if (viaCallout && route) {
            const selected = this.channels
              .routeStops(this.scene)
              .some(
                s =>
                  s.locationId === locationId &&
                  s.routeOccurrence?.direction === direction &&
                  s.routeOccurrence.occurrence === occurrence &&
                  !!s.routeOccurrence.isSelected,
              );
            occurrence = pillVisit(route, { direction, occurrence, locationId }, selected);
          }
          const tap = routeStopTap(route?.loops ?? new Set(), { direction, occurrence, locationId });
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
          if (this.scene.routeMode) this.onRouteContact();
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
          if (this.scene.routeMode) {
            this.onRouteGestureMove(c);
            this.onRouteRelease();
          } else {
            this.onFreeMove(c, true);
          }
        },
        onCommandEnded: (id, outcome) => this.cam.commandEnded(id, outcome),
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
          if (this.scene.routeMode) this.onRouteGestureMove(c);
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
    if (caps.stopCatalog === this.scene.rendererStopCatalog) return;
    this.scene = { ...this.scene, rendererStopCatalog: caps.stopCatalog };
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
    this.presenter?.updateContextPart({ routes: hide ? [] : this.channels.routes(this.scene) });
  }
  setRideAhead(points: readonly (readonly [number, number])[] | null, muted = false): void {
    this.updateScene({ rideAhead: points ? { points, muted } : null });
  }
  setMarchPaused(_paused: boolean): void {}
  renderNow(_holdMs?: number): void {}
  setRouteFocusVisible(visible: boolean): void {
    this.updateScene({ routeFocusVisible: visible });
  }

  private hiddenFocus(): readonly StopPresentation[] {
    return this.channels.hiddenFocus(this.scene);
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

  /**
   * The camera director's port (step 3.5b): the same driver calls the `map` facade made for main.ts's direct calls. A jump is one instant
   * command, an ease one animated command (a chain carries on the one running, `easeChained`), every one sent as the selection's. Native
   * has no `originalEvent`: a `byUser` move (the compass on a route) is the app's here, as it was, and the easing is the renderer's own.
   */
  moveCamera(m: CameraMove): Promise<CameraOutcome> {
    if (m.durationMs === null) return this.cam.whenEnded(this.cam.jumpTo(m.target));
    if (m.chain) {
      const chain = m.chain,
        ms = m.durationMs;
      return new Promise(resolve => this.cam.easeChained(chain, m.target, ms, resolve));
    }
    return this.cam.whenEnded(this.cam.easeTo(m.target, m.durationMs));
  }

  /** A scene frame from SceneController (CameraDriver.apply). */
  apply(frame: SceneFrame): void {
    this.cam.apply(frame);
  }

  /** One interruptible native camera command for a whole SceneController transition (CameraDriver.animateCamera). */
  animateCamera(frame: SceneFrame, ms: number, onEnd: (outcome: CameraOutcome) => void): void {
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

  /**
   * The map intent's context fields (MapIntentStore hands one a call), applied in `SceneWrite`'s order. Each field's inputs come from the
   * shared `applySceneWrite` (presentation/scene-channels.ts); the host sends the channels that field's legacy setter sent, rebuilt by the
   * memoised builders only where an input they read changed.
   */
  updateScene(w: Partial<SceneWrite>): void {
    if (w.places !== undefined) {
      this.applyWrite({ places: w.places });
      this.syncStops();
    }
    if (w.lang !== undefined) this.writeLang(w.lang);
    if (w.sides !== undefined) this.writeSides(w.sides);
    if (w.islands !== undefined) {
      this.applyWrite({ islands: w.islands });
      this.syncIslands();
    }
    if (w.crossings !== undefined) {
      this.applyWrite({ crossings: w.crossings });
      this.syncHighlights('crossings');
    }
    if (w.marks !== undefined && this.applyWrite({ marks: w.marks }).marks !== this.scene.marks) this.syncStops();
    // The lane focus before the lanes (MapIntentStore's home order), and the lanes sent once for both.
    const focusChanged = w.laneFocus !== undefined && this.applyWrite({ laneFocus: w.laneFocus }).laneFocus !== this.scene.laneFocus;
    if (w.lanes !== undefined) this.applyWrite({ lanes: w.lanes });
    if (focusChanged || w.lanes !== undefined) this.syncLanes();
    if (w.rideAhead !== undefined) {
      this.applyWrite({ rideAhead: w.rideAhead });
      this.syncHighlights('rideAhead');
    }
    if (w.route !== undefined) this.writeRoute(w.route);
    if (w.routeFocusVisible !== undefined) this.writeRouteFocusVisible(w.routeFocusVisible);
  }

  /** Apply one write to the scene's inputs (the shared `applySceneWrite`); returns the inputs before it. */
  private applyWrite(w: Partial<SceneWrite>): SceneInputs {
    const prev = this.scene;
    this.scene = applySceneWrite(prev, w, this.perfCounters);
    return prev;
  }

  setPlaces(places: readonly Place[], weightOf?: (p: Place) => number): void {
    this.updateScene({ places: { list: places, weight: weightOf } });
  }

  setThemes(themes: ViewThemes): void {
    this.themes = { ...themes };
    this.presenter?.updateBasemap({
      theme: themes.map,
      stopTheme: themes.stop,
      language: this.scene.lang,
      landmarkPriority: this.scene.routeMode ? 'subdued' : 'normal',
    });
  }

  setLanguage(lang: Lang): void {
    this.updateScene({ lang });
  }

  private writeLang(lang: Lang): void {
    this.applyWrite({ lang });
    this.signals.lang = lang;
    this.presenter?.updateBasemap({
      theme: this.themes.map,
      stopTheme: this.themes.stop,
      language: lang,
      landmarkPriority: this.scene.routeMode ? 'subdued' : 'normal',
    });
    this.syncStops();
  }

  setTopPadding(px: number): void {
    this.framingInsets = { ...this.framingInsets, top: Math.round(px) };
    this.sendViewport();
  }

  /** The camera port's interactivity (step 3.5d): only the camera director calls it, through ui/scene-camera-port. */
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
      pitch: on && !this.scene.routeMode,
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
    if (this.scene.routeMode === on) return;
    this.scene = { ...this.scene, routeMode: on };
    // The epoch advance first: the interaction, signals, callouts and basemap below, and the route set or cleared with them, then go in
    // the one transaction of this action (#272).
    this.presenter?.advanceContextEpoch();
    this.syncInteraction();
    this.signals.setRouteContext(on);
    this.syncCallouts();
    this.presenter?.updateBasemap({
      theme: this.themes.map,
      stopTheme: this.themes.stop,
      language: this.scene.lang,
      landmarkPriority: on ? 'subdued' : 'normal',
    });
  }

  isRouteGestureActive(): boolean {
    return this.cam.gestureActive;
  }

  hasDrawableRoute(): boolean {
    return this.channels.routes(this.scene).length > 0;
  }

  hasApproximateRouteGeometry(): boolean {
    return this.channels.route(this.scene)?.approximate ?? false;
  }

  setLocations(locs: StopLocation[], selectedId: string | null, labels: readonly string[] = []): void {
    this.updateScene({ sides: { locs, selectedId, labels } });
  }

  private writeSides(sides: SceneWrite['sides']): void {
    // Another place (or none): `applySceneWrite` clears the previous place's islands and crossings, and they go in this same transaction
    // (contract §19 C5), not when the new place's own arrive. A side switch or a language change keeps the place's sides, and its
    // islands and crossings.
    if (this.applyWrite({ sides }).crossings !== this.scene.crossings)
      this.highlights = replaceHighlights(this.highlights, HIGHLIGHT_PART.crossings, []);
    this.syncStops();
    // Lanes and boarding-side pills belong to the selected place's locations (GL draws lanes from its last locations too): clearing the
    // locations clears them (re-shoot: stale lanes on the home map).
    this.syncLanes();
    this.syncIslands();
    this.syncCallouts();
  }

  setLanes(branches: Map<string, LaneBranch[]>): void {
    this.updateScene({ lanes: branches });
  }

  /** The free map's carousel card in view (no place open): its side's lanes and marching chevrons, as a selected side in palette colour `ci`. */
  setLaneFocus(loc: StopLocation | null, ci = 0): void {
    this.updateScene({ laneFocus: { loc, ci } });
  }

  /** Each boarding side's lanes and the selected side's bay (the `lanes` channel). */
  private syncLanes(): void {
    this.syncHighlights('lanes');
  }

  /** Boarding-side destination pills for the selected place, and the selected route stop's pill (the `callouts` channel). */
  private syncCallouts(): void {
    this.presenter?.updateContextPart({ callouts: [...this.channels.callouts(this.scene)] });
  }

  setIslands(features: PlatformFeature[]): void {
    this.updateScene({ islands: features });
  }

  /** The open place's islands, coloured by the side each serves (the `islands` channel). */
  private syncIslands(): void {
    this.syncHighlights('islands');
  }

  setCrossings(lines: [number, number][][]): void {
    this.updateScene({ crossings: lines });
  }

  /** One highlight channel, moved to the end of the context's highlights (as each part was set before the channels). */
  private syncHighlights(part: keyof typeof HIGHLIGHT_PART): void {
    this.highlights = replaceHighlights(this.highlights, HIGHLIGHT_PART[part], this.channels[part](this.scene));
    this.presenter?.updateContextPart({ highlights: this.highlights });
  }

  setRoute(input: RouteMapRenderInput | null): void {
    this.updateScene({ route: input ?? null });
  }

  private writeRoute(input: RouteMapRenderInput | null): void {
    // No route: the focus shows again (`applySceneWrite`), as on the web map.
    this.applyWrite({ route: input });
    const routes = this.channels.routes(this.scene);
    this.presenter?.updateContextPart(
      {
        routes: this.routeLinesHidden ? [] : routes,
        stops: [...this.channels.placeStops(this.scene), ...this.channels.routeStops(this.scene)],
      },
      true,
    );
    this.syncCallouts();
    this.onRouteOverlayChange();
  }

  private writeRouteFocusVisible(visible: boolean): void {
    if (this.applyWrite({ routeFocusVisible: visible }).routeFocusVisible === visible) return;
    const stops = this.channels.route(this.scene)?.stops ?? [];
    if (!stops.some(s => s.routeOccurrence?.isContext || s.routeOccurrence?.isSelected)) return; // nothing to hide or show
    this.syncStops();
    this.syncCallouts();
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
    this.scene = { ...this.scene, nextBus: points };
    if (!points && !this.highlights.some(HIGHLIGHT_PART.nextBus)) return;
    this.syncHighlights('nextBus');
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
    this.cam.dispose();
    await this.presenter?.dispose();
  }

  /**
   * The free map's stop highlights: the zero-state carousel card in view and the starred sides. They go as `relevant` sides with a palette
   * colour and never `selected` or `focused`, so a backend draws them in its colour over the base layer without dimming the other stops
   * (iOS: StopSplit's active layer, every zoom from 11, named first). Ignored while a stop or route is open.
   */
  setStopMarks(marks: { active: string | null; starred: readonly string[] }, colors: { active: number; starred: number }): void {
    this.updateScene({ marks: { ...marks, colors } });
  }

  /** The place stops and the route's visible stops (the `placeStops` and `routeStops` channels). */
  private syncStops(): void {
    this.presenter?.updateContextPart({ stops: [...this.channels.placeStops(this.scene), ...this.channels.routeStops(this.scene)] });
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

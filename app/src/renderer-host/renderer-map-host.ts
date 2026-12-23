// The map host for any TPBusRenderer (step 3.6c, was NativeMapHost): ScenePresenter, the camera driver, the fleet and signal
// coordinators and the scene channels, over the renderer the composition root hands it (src/app/platform.ts: the native TPBusRenderer
// on iOS, or GlJsRenderer over MapLibre behind `?map=gl`). It never constructs a renderer: `makeRenderer` and the recovery policy are its
// options, and so is what only the native page does (its CSS class).
import { CAMERA_MS } from '../core/spring';
import {
  type GeoBounds,
  type Insets,
  type PathGeometrySource,
  type RendererCapabilities,
  type RendererDiagnostics,
  type RendererDiagnosticsSnapshot,
  type RendererStatus,
  type SceneSnapshot,
  type SemanticHighlight,
  type SignalHead,
  type BikeCountsState,
  type BikeStationsState,
  type MetroLayerState,
  type HitTarget,
  type StopPresentation,
  type TPBusRenderer,
  type VehicleTrack,
  type LocationPresentation,
  type RenderProfile,
} from '../renderer-api';
import type { BikeStation } from '../core/bike-stations';
import type { MetroStyle } from '../core/metro-style';

import { ScenePresenter } from './scene-presenter';
import { CameraDriver, toAxes, toCamera } from './camera-driver';

import { NativeFleetCoordinator } from './fleet-coordinator';

import { NativeSignalCoordinator } from './signal-coordinator';

import { measureViewport, observeViewportRects, type ViewportObserver } from '../presentation/viewport-observer';

import { computeLocationPresentation, type DeviceGpsFix, type RiderJourneyMode } from '../core/journey-position';

import { DEFAULT_THEMES, type ViewThemes } from '../core/theme';

import { DEFAULT_LANG, type Lang } from '../core/i18n';

import type { Direction, Place, StopLocation } from '../core/types';

import type { Camera, SceneFrame } from '../core/scene';

import type { PlatformFeature } from '../core/islands';

import type { LaneBranch } from '../core/lane-shards';

import type { VehicleKey } from '../core/prediction/types';

import type { RideProfile } from '../core/ride-power';

import type { TapDot } from '../core/maptap';

import { AppCamera } from '../presentation/app-camera';

import { locationNeedsSend } from '../presentation/location-channel';
import { absorbedByHiddenFocus } from '../presentation/tap-policy';

export { nativeSignalHeads, parseRealHead } from '../presentation/signal-channel';
import { resolveRouteStopTap, routeContextKey, type RouteMapRenderInput } from '../presentation/context-channels';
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
import { sameData } from '../core/same-data';
import { mapFraming } from '../core/framing';

/** What the host drives: a TPBusRenderer with its diagnostics; a native one also keeps its last bridge messages (dev and perf builds). */
export type HostRenderer = TPBusRenderer & RendererDiagnostics & { bridgeRecords?(): readonly unknown[] };

/** What happens when the renderer fails. */
export interface RecoveryPolicy {
  /** Replacement renderers (`makeRenderer` again, a new generation) allowed in a session before the failed one is left failed. */
  readonly maxReplacements: number;
  /**
   * The renderer could not start, a replacement failed, or none is left: true when the page takes over (native Android reloads with
   * the web map), so `init` resolves null. False: `init` throws, and a failure after it is logged.
   */
  fallBack(): boolean;
}

/** Labels avoid bus paths (renderer contract §7): the Developer options page's experiment, read into the render profile, applied at once on a change. */
export interface LabelsAvoidExperiment {
  mode(): 'off' | 'near' | 'all';
  onChange(fn: () => void): () => void;
}

/** What the host tells about its renderer's start-up: `started` once it answered `initialize`; `failed` when it could not start. */
export interface StartupProbe {
  state(started: boolean, status: RendererStatus | null, failed?: boolean): void;
  /** The code that runs next (the app's start-up awaiting the map) resumes from the renderer's answer or its first base map. */
  resumed(): void;
}

interface RendererMapHostCommon {
  /** A renderer to start with (tests); otherwise `init` makes one. */
  readonly renderer?: HostRenderer;
  /** Makes the renderer: at `init` (GL builds its map there, in `container`, at `start`), and again for a replacement after a failure. */
  readonly makeRenderer: (at: { container: string; start: Camera; themes: ViewThemes }) => HostRenderer | Promise<HostRenderer>;
  readonly recovery: RecoveryPolicy;
  /** The app's YouBike catalog for a renderer in the page (GL JS) that draws it from there; a native renderer reads its own file. */
  readonly bikeCatalog?: (stations: readonly BikeStation[]) => void;
  /** The MRT layer's source and style layers for a renderer in the page (GL JS), which adds them to its map; null takes them off. A
   *  native renderer gets them inside its base style instead (renderers/native-metro.ts). */
  readonly metroStyle?: (style: MetroStyle | null) => void;
  /** `gl`: the renderer's MapLibre map once it is built (`glMap`: the view hook's `view.gl`, the live camera and the map's events). */
  readonly glMap?: () => GlMap | undefined;
  /** A class the page's root element takes at `init` (native: `native-map`, which lets the native map show through the page). */
  readonly pageClass?: string;
  readonly labelsAvoidBusPaths?: LabelsAvoidExperiment;
  /** The device's own clock (perf scenario builds pin `Date`): the fleet and signal coordinators' frame of reference. */
  readonly deviceNow?: () => number;
  /** Dev builds: the fleet coordinator's dev checks. */
  readonly dev?: boolean;
  /** The signal heads show off the route view too (debug builds on `gl`, whose map always drew them there): the coordinator's `everywhere`. */
  readonly signalsEverywhere?: boolean;
  /** Telemetry (`ui_stall`): the renderer's start-up as it goes, and each point where start-up code resumes after the renderer answered. */
  readonly startup?: StartupProbe;
  /**
   * `gl`: the GL backend's stop view's side labels (backends/gl-js/gl-scene.ts), which bootstrap.ts drives through `labels` in place of the
   * native stub (null until `init` has built them). Its buses and signal heads are the scene's tracks and heads, as on native (the fleet
   * and signal coordinators); `busCanvas` is only what the view hook reads of the buses' drawing.
   */
  readonly overlays?: () => {
    /** The GL bus layer's canvas and draw state, for the view hook (ui/view-hook.ts): never driven by the app. */
    busCanvas?: unknown;
    /** GL's label layer: placed again after a camera change (`labels.schedule`). */
    labels: { schedule(ms?: number, why?: string): void };
    /** The chevron march: held while the sheet is dragged or settling (`GlScene.setMarchPaused`). */
    setMarchPaused?(paused: boolean): void;
    /** GL's stop layer: the search and nearby marks (`stops.setContext`) reach it. */
    stops?: {
      setContext(ctx: { nearby?: readonly string[] | null; search?: readonly string[] | null }): void;
      schedule(ms?: number): void;
    };
  } | null;
}

/** Which renderer this is: the view hook reports it, and on `gl` the host's `map` is the renderer's MapLibre map (`glMap`). */
export type RendererMapHostOptions =
  | (RendererMapHostCommon & { readonly kind: 'native'; readonly stopCatalog?: undefined })
  | (RendererMapHostCommon & {
      readonly kind: 'gl';
      /**
       * The renderer's own stop catalog (contract §17), in the page: the app's place list and label weight, handed over at `init` and
       * whenever the places change. GlJsRenderer reports `stopCatalog`, so the context carries only the open place's sides: a GL host
       * without it would draw no city stops, so it is required.
       */
      readonly stopCatalog: (places: readonly Place[], weightOf: (p: Place) => number) => void;
    });

export type { RouteMapRenderInput } from '../presentation/context-channels';

/** A map event bootstrap.ts and the view hook listen for: MapLibre's own on `gl`; on native the host fires them from the renderer's callbacks. */
export type MapEventName = 'dragstart' | 'zoomstart' | 'rotatestart' | 'pitchstart' | 'rotate' | 'pitch' | 'movestart' | 'moveend';
export type MapEventListener = (e: { originalEvent?: unknown }) => void;

/** A camera as MapLibre's `jumpTo`/`easeTo` take it. */
type GlCameraOptions = { center?: unknown; zoom?: number; pitch?: number; bearing?: number; duration?: number };
/**
 * What the app reads of the renderer's MapLibre map on `gl` (`glMap`; renderer-host/ names no backend, so MapLibre's own `Map` is not
 * imported here): the host's live camera, events, idle and bounds, and the view hook's camera calls (which it records) and projection.
 */
export interface GlMap {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getPitch(): number;
  getBearing(): number;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  on(ev: string, fn: MapEventListener): unknown;
  off(ev: string, fn: MapEventListener): unknown;
  once(ev: 'idle', fn: () => void): unknown;
  loaded(): boolean;
  isMoving(): boolean;
  areTilesLoaded(): boolean;
  jumpTo(o: GlCameraOptions, e?: unknown): unknown;
  easeTo(o: GlCameraOptions, e?: unknown): unknown;
  project(lonLat: [number, number]): { x: number; y: number };
  unproject(xy: [number, number]): { lng: number; lat: number };
}

/**
 * Application-facing map host backed by ScenePresenter and a TPBusRenderer (the native renderer, or GlJsRenderer).
 *
 * bootstrap.ts drives it directly (typed; step 3.7 deleted MapAdapter and the cast): camera reads and intents (`camera`, `liveCamera`,
 * `moveCamera`, `animateCamera`), the map's events (`onMapEvent`), the `stops`/`labels`/`buses`/`signals` layers, the `on*` callbacks and
 * the map intent's writes. On `gl`, the layers are the GL backend's (`overlays`).
 */
export class RendererMapHost implements MapHost, CameraHostPort {
  readonly kind: 'native' | 'gl';
  readonly appCamera = new AppCamera(
    f => requestAnimationFrame(f),
    () => performance.now(),
  );
  private readonly fleet: NativeFleetCoordinator;
  private offExperiments: () => void;
  private readonly signalFeed: NativeSignalCoordinator;
  /** What bootstrap.ts draws the live buses with: the fleet coordinator, which sends the renderer its tracks (native and `gl`). */
  get buses(): NativeFleetCoordinator {
    return this.fleet;
  }
  /** What bootstrap.ts draws the signals with: the signal coordinator, on every backend (the scene's signal heads). */
  get signals(): NativeSignalCoordinator {
    return this.signalFeed;
  }
  /**
   * `gl`: the GL backend's layers (`overlays`), kept once they exist (the getters above are read on hot paths). The GL host makes its
   * renderer, and so its layers, once (no replacement: platform.ts `GL_RECOVERY`; a style rebuild keeps them).
   */
  private overlayLayers: ReturnType<NonNullable<RendererMapHostOptions['overlays']>> = null;
  private overlay() {
    return (this.overlayLayers ??= this.opts.overlays?.() ?? null);
  }
  /** The search and nearby marks: on `gl`, GL's stop layer (`overlays`) draws them (its label room comes from the viewport, not here). */
  readonly stops = {
    setContext: (ctx: { nearby?: readonly string[] | null; search?: readonly string[] | null }) => this.overlay()?.stops?.setContext(ctx),
    schedule: (ms?: number) => this.overlay()?.stops?.schedule(ms),
  };
  /** `gl`: the GL bus layer's canvas and draw state, for the view hook only (`overlays.busCanvas`); null elsewhere. */
  get busCanvas(): unknown {
    return this.overlay()?.busCanvas ?? null;
  }
  /** The stop view's side labels, to place again: on `gl` the GL backend's label layer (`overlays`); native renderers place their own. */
  get labels(): { schedule(ms?: number, why?: string): void } | null {
    return this.opts.overlays ? (this.overlay()?.labels ?? null) : null;
  }

  /**
   * How often the context's sides were built by walking the city's place list, how often the place list was indexed, and how many places
   * those walks visited: JS work that scales with the city. Indexing happens when the places change (`setPlaces`), never on a tap;
   * with `stopCatalog` a tap builds its sides from the index. Read by the scale test and report (`tests/renderer-scale.test.ts`).
   */
  readonly perfCounters = { placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 };

  /** Null until `init` makes it (unless the options hand one in). */
  private renderer: HostRenderer | null;
  private presenter: ScenePresenter | null = null;
  private viewportObserver: ViewportObserver | null = null;
  private baseUsableResolve: (() => void) | null = null;
  private baseUsablePromise: Promise<void>;
  /**
   * What the context channels are built from (presentation/scene-channels.ts). Each write replaces the fields it sets with new objects,
   * so the memoised builders rebuild what reads them. The place index is built when the places change (`setPlaces`), never on a tap;
   * with `rendererStopCatalog` the renderer draws the city's stops from its own catalog (contract §17) and only the open place's
   * sides are sent. The home marks are drawn only while no stop or route is open.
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
    planLegs: [],
  };
  private readonly channels: SceneChannelBuilder;
  private themes: ViewThemes = { ...DEFAULT_THEMES };
  /**
   * The free map's band until the first framing write (`setTopPadding` at boot keeps its bottom). On `gl`, `mapFraming`'s
   * (the GL map's framing since before the cutover); native keeps its own, which its launch camera (and the device gate's calibrated map-tap
   * point) is drawn with.
   */
  private framingInsets: Insets;
  /** Whether the ride hides the route overlay's lines (`hideLayers`). */
  private routeLinesHidden = false;
  /** The route's interaction context as last written (`routeContextKey`): only a change of it advances the context epoch. */
  private routeContext = '';
  /** The context's highlights as last sent: each part in the order it was last set (scene-channels' `replaceHighlights`). */
  private highlights: SemanticHighlight[] = [];
  private deviceFix: DeviceGpsFix | null = null;
  /** The device fix is old or saved (bootstrap.ts's youDot): GL JS draws it grey. */
  private youStale = false;
  private sentLocation: LocationPresentation | null = null;
  private journeyMode: RiderJourneyMode = 'browsing';
  private trackedBusAvailable = false;
  private lowPower = false;
  private rideSolid = false;
  private obscured = false;
  private get reducedMotion(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches; // read live, as ui/motion does
  }
  /** Reduced motion is followed live: the renderers hear of a change in the setting while the app is open. */
  private readonly motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  private readonly onMotionChange = () => this.syncProfile();
  private readonly motionWatch = this.motionQuery?.addEventListener?.('change', this.onMotionChange);
  /** Native: the `onMapEvent` listeners, fired from the renderer's callbacks. */
  private mapListeners = new Map<string, Set<MapEventListener>>();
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
  /** The person touched the map. A native map keeps these touches from the page, which hears no `pointerdown`. */
  onTouched: () => void = () => {};
  /** A long press on the map (the GL JS renderer only, for now): the planner's dropped pin. */
  onLongPress: (
    coordinate: readonly [number, number],
    point: { x: number; y: number },
    stop: { placeId: string; locationId: string } | null,
  ) => void = () => {};
  onRouteOverlayChange: () => void = () => {};
  private signalTap: ((signalId: string) => void) | null = null;
  /**
   * A tap on a signal head the renderer drew. Null (the default) leaves signal hits to the targets below them (the presenter acts on a
   * hit only with a handler). The app binds it where signal cards are shown (debug builds: app/platform.ts `withSignalCards`).
   */
  get onSignalTap(): ((signalId: string) => void) | null {
    return this.signalTap;
  }
  set onSignalTap(fn: ((signalId: string) => void) | null) {
    this.signalTap = fn;
    this.presenter?.setCallbacks({ onSignalTap: fn ?? undefined });
  }

  private bikeTap: ((stationId: string) => void) | null = null;
  /** A tap on a YouBike station the renderer drew (`bikeStations`). Null leaves those hits to the targets below them. */
  get onBikeStationTap(): ((stationId: string) => void) | null {
    return this.bikeTap;
  }
  set onBikeStationTap(fn: ((stationId: string) => void) | null) {
    this.bikeTap = fn;
    this.presenter?.setCallbacks({ onBikeStationTap: fn ?? undefined });
  }
  private metroTap: ((markId: string) => void) | null = null;
  private metroHits: ((coordinate: readonly [number, number]) => readonly HitTarget[]) | null = null;
  /** A tap on an MRT station's disc (§21): the page finds them itself (`metroHitsAt`, from the tap's coordinate), then hands the station's
   *  disc (its mark id: the first station id of the disc tapped) here. Null leaves those taps to the targets below them. */
  setMetroTaps(
    hitsAt: ((coordinate: readonly [number, number]) => readonly HitTarget[]) | null,
    onTap: ((markId: string) => void) | null,
  ): void {
    this.metroHits = hitsAt;
    this.metroTap = onTap;
    this.presenter?.setCallbacks({ metroHitsAt: hitsAt ?? undefined, onMetroStationTap: onTap ?? undefined });
  }
  /** The bike station layer as the app last set it (contract §20). */
  private bikes: BikeStationsState | null = null;
  /** Show or hide the YouBike stations, and ring the open card's station. A renderer without `bikeStations` draws none. */
  setBikes(bikes: BikeStationsState): void {
    this.bikes = bikes;
    this.presenter?.updateBikes({ bikes });
  }
  /** Live counts on the badges near the camera (§20). A renderer without `bikeCounts` draws plain badges; a replacement renderer gets
   *  them with the next poll (within a minute). */
  setBikeCounts(counts: BikeCountsState): void {
    this.presenter?.updateBikes({ bikeCounts: counts });
  }
  /** Hand the app's YouBike catalog to a renderer in the page (`bikeCatalog`); a native renderer has its own copy. */
  setBikeCatalog(stations: readonly BikeStation[]): void {
    this.opts.bikeCatalog?.(stations);
  }
  /** The MRT layer as the app last set it (contract §21). */
  private metro: MetroLayerState | null = null;
  /** Show the MRT layer at full strength or faint, or hide it. A renderer without `metroLayer` shows none. */
  setMetro(metro: MetroLayerState): void {
    this.metro = metro;
    this.presenter?.updateMetro(metro);
  }
  /** Hand the MRT layer's style to a renderer in the page (`metroStyle`); a native renderer has it in its base style. */
  setMetroStyle(style: MetroStyle | null): void {
    this.opts.metroStyle?.(style);
  }
  /** What the renderer said it draws (`bikeStations`, `bikeCounts`...); undefined until it starts. */
  get caps(): RendererCapabilities | null | undefined {
    return this.presenter?.rendererCapabilities;
  }

  /** Renderer recreations after a failure in this session (bounded by the recovery policy), and whether one is being made. */
  private recoveries = 0;
  private recovering = false;
  /** Where the map is drawn and the camera it opened at (`init`'s), for a replacement renderer. */
  private at: { container: string; start: Camera } = { container: 'map', start: { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 } };

  constructor(private readonly opts: RendererMapHostOptions) {
    this.kind = opts.kind;
    this.framingInsets = opts.kind === 'gl' ? mapFraming(70) : { top: 70, right: 0, bottom: 140, left: 0 };
    this.renderer = opts.renderer ?? null;
    const deviceNow = opts.deviceNow ?? Date.now;
    this.channels = new SceneChannelBuilder(this.perfCounters);
    this.fleet = new NativeFleetCoordinator(this, {
      deviceNow,
      dev: !!opts.dev,
      detail: () => !!this.presenter?.rendererCapabilities?.vehicleDetail,
    });
    this.offExperiments = opts.labelsAvoidBusPaths?.onChange(() => this.syncProfile()) ?? (() => {}); // a Developer options page switch applies at once
    this.signalFeed = new NativeSignalCoordinator(this, {
      deviceNow,
      detail: () => !!this.presenter?.rendererCapabilities?.signalDetail,
      everywhere: !!opts.signalsEverywhere,
    });
    this.baseUsablePromise = new Promise<void>(resolve => {
      this.baseUsableResolve = resolve;
    });
  }

  /** `gl`: the renderer's MapLibre map once `init` built it (the view hook's `view.gl`, the perf hooks); undefined on native. */
  glMap(): GlMap | undefined {
    return this.opts.kind === 'gl' ? this.opts.glMap?.() : undefined;
  }
  /** Whether the map is there to read and listen to: native at once, `gl` once `init` built its MapLibre map. */
  mapReady(): boolean {
    return this.opts.kind !== 'gl' || !!this.glMap();
  }
  /**
   * The camera the map shows this moment: on `gl` MapLibre's own (it moves every frame of an animation or gesture, which the presenter's
   * camera learns only from the renderer's reports); on native the latest checkpoint (`camera`).
   */
  liveCamera(): Camera {
    const m = this.glMap();
    if (!m) return this.camera();
    const c = m.getCenter();
    return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() };
  }
  /** Listen for a map event (`MapEventName`) until the returned function is called. On `gl`, call it once `mapReady`. */
  onMapEvent(ev: MapEventName, fn: MapEventListener): () => void {
    const m = this.glMap();
    if (this.opts.kind === 'gl' && !m) throw new Error(`onMapEvent('${ev}') before the GL map is built: wait for mapReady()`);
    if (m) {
      m.on(ev, fn);
      return () => void m.off(ev, fn);
    }
    let set = this.mapListeners.get(ev);
    if (!set) this.mapListeners.set(ev, (set = new Set()));
    set.add(fn);
    return () => void this.mapListeners.get(ev)?.delete(fn);
  }

  /** The renderer answered `initialize`, and its latest status, for `ui_stall`'s renderer_state. */
  private started = false;
  private lastStatus: RendererStatus | null = null;

  async init(container: string, places: readonly Place[], start: Camera, weightOf?: (p: Place) => number): Promise<this | null> {
    this.writePlaces({ list: places, weight: weightOf });
    if (this.opts.pageClass) document.documentElement.classList.add(this.opts.pageClass);
    this.at = { container, start };
    this.started = false; // a host started again (a re-init) has not been answered yet
    this.opts.startup?.state(false, null);
    let renderer: HostRenderer;
    try {
      renderer = this.renderer ??= await this.opts.makeRenderer({ container, start, themes: this.themes });
    } catch (error) {
      this.opts.startup?.state(false, null, true);
      if (this.opts.recovery.fallBack()) return null;
      throw error;
    }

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
      renderer,
      generation: 1,
      initialCamera: toAxes(start),
      initialScene,
      callbacks: {
        onStatus: st => {
          this.lastStatus = st;
          this.opts.startup?.state(this.started, st);
          if (st.basemap === 'usable' || st.basemap === 'unavailable') {
            if (this.baseUsableResolve) this.opts.startup?.resumed(); // the start-up waiting for the base map resumes after this event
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
          // A pill opens the visit it is drawn for, which for a stop visited twice need not be its marker's (the callout's target, which
          // the renderer's labels key on): resolved here for every renderer, as the wire carries no visit.
          const tap = resolveRouteStopTap(
            this.channels.route(this.scene),
            this.channels.routeStops(this.scene),
            { direction, occurrence, locationId },
            viaCallout,
          );
          if (tap.kind === 'loop') this.onRouteLoopStopTap(tap.direction, tap.occurrence);
          else this.onRouteStopTap(tap.occurrence, tap.locationId);
        },
        onLongPress: (coordinate, point, stop) => this.onLongPress(coordinate, point, stop),
        onEmptyMapTap: coordinate => {
          const hidden = this.hiddenFocus().map(s => s.coordinate);
          if (hidden.length && coordinate && absorbedByHiddenFocus(hidden, [coordinate[0], coordinate[1]], this.camera().zoom)) return;
          if (!this.onEmptyTap()) this.onEmptyMapTap();
        },
        onTouched: () => this.onTouched(),
        onGestureStarted: (axes, cam) => {
          this.gestureStart = toCamera(cam);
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
        onSignalTap: this.signalTap ?? undefined,
        onBikeStationTap: this.bikeTap ?? undefined,
        metroHitsAt: this.metroHits ?? undefined,
        onMetroStationTap: this.metroTap ?? undefined,
        onCameraSettled: (cam, userInitiated) => {
          // App-camera settling follows the native terminal event, not synthetic per-frame `moved()` calls.
          this.appCamera.moved();
          this.fire('rotate', {});
          this.fire('pitch', {});
          this.fire('moveend', {});
          this.signalFeed.cameraSettled(); // the heads in view, picked again where the camera rests
          const c = toCamera(cam);
          if (!userInitiated) {
            // The app's own move (◎, a compass turn, the launch's centring) on the free map: where the map now rests, for the next
            // launch's view (the app decides what else it means; it never reads as a gesture).
            if (!this.scene.routeMode) this.onFreeMove(c, false);
            return;
          }
          this.fleet.cameraSettled(); // a gesture, not the app's own camera steps (a ride's Smart Follow ends one every step)
          if (this.scene.routeMode) this.onRouteGestureMove(c);
          else this.onFreeMove(c, true);
        },
      },
    });

    try {
      this.noteCapabilities(await this.presenter.start());
    } catch (error) {
      this.opts.startup?.state(true, this.lastStatus, true);
      if (this.opts.recovery.fallBack()) return null;
      throw error;
    }
    // The renderer answered: what follows, here and in the app's start-up awaiting this, runs after the reply's own span.
    this.opts.startup?.resumed();
    this.started = true;
    this.opts.startup?.state(true, this.lastStatus);
    this.viewportObserver = observeViewportRects(
      () => this.framingInsets,
      vp => this.presenter?.updateViewport(vp),
    );
    this.syncLocation(); // a fix that came before the renderer
    return this;
  }

  /**
   * The renderer failed while JS lives on: replace it with a new instance (a new generation), as often as the recovery policy allows.
   * The presenter re-mints the live fleet's paths, replays the desired scene and restores the camera from its checkpoint without
   * replaying old commands (review P1).
   */
  private async recoverRenderer(): Promise<void> {
    if (!this.presenter || this.recovering) return; // a failure reported again while the replacement is made is the same failure
    const policy = this.opts.recovery;
    if (this.recoveries >= policy.maxReplacements) {
      if (!policy.fallBack()) console.error('[tpbus] the map renderer failed, with no replacement left');
      return;
    }
    this.recoveries++;
    this.recovering = true;
    try {
      // A renderer made at once (native) is attached in the same task, as before the host took `makeRenderer`.
      const made = this.opts.makeRenderer({ ...this.at, themes: this.themes });
      this.renderer = made instanceof Promise ? await made : made;
      this.cam.rendererReplaced();
      this.noteCapabilities(await this.presenter.attachReplacement(this.renderer));
    } catch (error) {
      if (!policy.fallBack()) console.error('[tpbus] renderer replacement failed', error);
    } finally {
      this.recovering = false;
    }
  }

  private noteCapabilities(caps: RendererCapabilities): void {
    if (caps.bikeStations && this.bikes) this.presenter?.updateBikes({ bikes: this.bikes }); // set before the renderer said it draws them
    if (caps.metroLayer && this.metro) this.presenter?.updateMetro(this.metro);
    if (caps.signalDetail) this.signalFeed.refresh(); // heads sent before the capabilities came went without their look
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

  /** The base map is up; on `gl`, also MapLibre's map has drawn what it was given (its `idle`: no camera move, tile or source data pending). */
  async whenIdle(capMs = 10_000): Promise<void> {
    await this.whenBaseShown(capMs);
    const m = this.opts.glMap?.();
    if (!m || (m.loaded() && !m.isMoving() && m.areTilesLoaded())) return;
    let timer: ReturnType<typeof setTimeout> | undefined, onIdle: (() => void) | undefined;
    await Promise.race([
      new Promise<void>(r => m.once('idle', (onIdle = () => r()))),
      new Promise<void>(r => (timer = setTimeout(r, capMs))),
    ]);
    clearTimeout(timer);
    m.off('idle', onIdle!);
  }

  /**
   * The ride hides the route overlay's own lines (bootstrap.ts `RIDE_HIDDEN_LAYERS`): its smoothed road ahead replaces them, where the raw road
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
  setMarchPaused(paused: boolean): void {
    this.overlay()?.setMarchPaused?.(paused);
  }
  setRouteFocusVisible(visible: boolean): void {
    this.updateScene({ routeFocusVisible: visible });
  }

  private hiddenFocus(): readonly StopPresentation[] {
    return this.channels.hiddenFocus(this.scene);
  }
  stopRouteMotion(): void {
    this.stopCamera();
  }
  stopRouteGesture(): void {
    this.cam.gestureEnded();
  }
  selectDot(lid: string, pid: string): void {
    this.onPlaceTap(pid, lid);
  }

  /** Ground visible in the framing band at the latest native checkpoint (native projection), or null before the first one. */
  visibleBounds(): GeoBounds | null {
    return this.presenter?.visibleBounds ?? null;
  }

  /**
   * Where the signal gate looks for controllers: the framing band (`visibleBounds`) on native, and on `gl` the whole map view, as the web
   * map has always gated its heads (a junction under the sheet's edge or the top bar still gets its heads).
   */
  signalBounds(): GeoBounds | null {
    const m = this.glMap();
    if (!m) return this.visibleBounds();
    const b = m.getBounds();
    return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
  }

  camera(): Camera {
    return this.cam.camera();
  }

  jumpTo(c: Partial<Camera>): void {
    this.cam.jumpTo(c);
  }

  easeTo(c: Partial<Camera>, durationMs: number = CAMERA_MS.standard): string | undefined {
    return this.cam.easeTo(c, durationMs);
  }

  stopCamera(): void {
    this.cam.stopCamera();
  }

  /**
   * The camera director's port (step 3.5b), over the host's camera driver. A jump is one instant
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

  private gestureStart: Camera | null = null;
  /** The camera when the last map gesture began (null: none yet): a gesture that cut a ride's fit short is judged against it. */
  gestureFrom(): Camera | null {
    return this.gestureStart;
  }

  /** The framing band's insets as the host holds them (the view hook's padding): sent with each camera command and viewport update. */
  framing(): Insets {
    return { ...this.framingInsets };
  }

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
    this.fleet.hold(moving);
  }
  /**
   * Hold the bus pushes until the sheet's motion ends (a stop opening from the map: features/stop); the buses keep moving on the tracks
   * already sent.
   */
  holdBuses(): void {
    this.fleet.hold(true);
  }

  /**
   * The map intent's context fields (MapIntentStore hands one a call), applied in `SceneWrite`'s order. Each field's inputs come from the
   * shared `applySceneWrite` (presentation/scene-channels.ts); the host sends the channels that field's legacy setter sent, rebuilt by the
   * memoised builders only where an input they read changed.
   */
  updateScene(w: Partial<SceneWrite>): void {
    if (w.places !== undefined) {
      this.writePlaces(w.places);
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
    if (w.planLegs !== undefined) {
      this.applyWrite({ planLegs: w.planLegs });
      this.syncHighlights('planLegs');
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

  /** New place list (index refresh): the scene's catalog, and on `gl` the renderer's own (`stopCatalog`). */
  private writePlaces(places: SceneWrite['places']): void {
    const was = this.applyWrite({ places }).catalog,
      now = this.scene.catalog;
    // The same list written again with the same weight function is not a new catalog (a weight function stands for fixed weights,
    // `SceneWrite.places`): the stop layer would rebuild the city's stops for nothing.
    if (!this.handedCatalog || was.places !== now.places || was.weightOf !== now.weightOf)
      this.opts.stopCatalog?.(now.places, now.weightOf);
    this.handedCatalog = true;
  }
  private handedCatalog = false;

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
    this.signalFeed.lang = lang;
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

  /** The camera port's ride gesture policy (step 3.5e): only the camera director calls it, through ui/scene-camera-port. No rotation. */
  setRideGestures(on: boolean): void {
    this.rideRotateEnabled = !on;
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
    // the one transaction of this action.
    this.presenter?.advanceContextEpoch();
    this.syncInteraction();
    this.signals?.setRouteContext(on);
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

  /** Any gesture or animated camera command is in progress. */
  isCameraBusy(): boolean {
    return this.cam.moving;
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
    // `applySceneWrite` gives another place new (empty) crossings, and only another place: that is how the host sees the place change.
    const placeChanged = this.applyWrite({ sides }).crossings !== this.scene.crossings;
    if (placeChanged) this.highlights = replaceHighlights(this.highlights, HIGHLIGHT_PART.crossings, []);
    // Another place (a stop opened, switched to another place or closed) is another interaction context (contract §6, C5's examples); a
    // side switch inside the place, or the same place written again, is not. The advance joins this task's one transaction.
    if (placeChanged) this.presenter?.advanceContextEpoch();
    this.syncStops();
    // The fleet channel's side rule (presentation/fleet-channel.ts `fleetShows`): the open place's selected side's buses, and those with none.
    const open = this.scene.sides;
    this.fleet.setSelected(open.locs.length ? open.selectedId : null, 0);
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
    // The epoch advances only when what a tap or a camera command means changed (another route, direction, visit set or selection), not
    // on a redraw of the same route or a "no route" written again over no route: a native renderer ends its running camera command on
    // every advance (renderer contract, Ordering), which cut a route fit or the launch camera short at a random point (#136, #621).
    const context = routeContextKey(input);
    const advance = context !== this.routeContext;
    // Remembered only once a presenter has it: a route written before init is in no scene the renderer saw (its initial scene has no
    // route), so the next write of it still advances.
    if (this.presenter) this.routeContext = context;
    this.presenter?.updateContextPart(
      {
        routes: this.routeLinesHidden ? [] : routes,
        stops: this.channels.placeStops(this.scene),
        routeStops: this.channels.routeStops(this.scene),
      },
      advance,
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
   * The rider's dot (bootstrap.ts, both renderers). `stale` (an old or saved fix) reaches GL JS as
   * `LocationPresentation.stale`, its grey dot; a native renderer draws its own fixes and iOS ages them itself, so it is not sent there.
   */
  setYou(lonLat: [number, number] | null, opts: { accuracyM?: number | null; stale?: boolean } = {}): void {
    if (!lonLat) return this.clearYou();
    this.deviceFix = {
      coordinate: [lonLat[0], lonLat[1]],
      accuracyMetres: opts.accuracyM ?? null,
      headingDeg: this.deviceFix?.headingDeg ?? null,
      takenAtMs: Date.now(),
    };
    this.youStale = !!opts.stale;
    this.syncLocation();
  }

  clearYou(): void {
    this.deviceFix = null;
    this.youStale = false;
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
    const avoid = this.opts.labelsAvoidBusPaths?.mode() ?? 'off';
    return {
      power: this.lowPower ? 'low' : 'normal',
      visibility: this.obscured ? 'obscured' : 'visible',
      // A ride draws solid buses whatever the 3D-bus setting (backends/gl-js/bus-layer.ts draws them so too); Low Power Mode draws them flat.
      detail: this.lowPower || (!this.fleet.solidEnabled && !this.rideSolid) ? 'simplified' : 'adaptive',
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

  fleetKicked(): void {
    (this.busCanvas as { kick?(): void } | null)?.kick?.();
  }

  pushSignals(heads: readonly SignalHead[]): void {
    this.presenter?.updateSignals(heads);
  }

  /** Dev and perf builds: the last messages across a native renderer's bridge (renderers/bridge-trace.ts); none for GL. */
  bridgeRecords(): readonly unknown[] {
    return this.renderer?.bridgeRecords?.() ?? [];
  }

  async frames(): Promise<number> {
    const d = await this.renderer?.getDiagnostics();
    return d?.basemapFrames ?? 0;
  }

  async phaseExtras(): Promise<Record<string, string | number>> {
    if (!this.renderer) return {};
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
    this.motionQuery?.removeEventListener?.('change', this.onMotionChange);
    this.offExperiments();
    this.fleet.detach();
    this.signalFeed.dispose();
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

  /** The place stops and the route's visible stops (the `placeStops` and `routeStops` channels), two context parts (contract §19 C2). */
  private syncStops(): void {
    this.presenter?.updateContextPart({ stops: this.channels.placeStops(this.scene), routeStops: this.channels.routeStops(this.scene) });
  }

  private syncLocation(): void {
    const computed = computeLocationPresentation({
      mode: this.journeyMode,
      deviceFix: this.deviceFix,
      trackedBusAvailable: this.trackedBusAvailable,
      nowMs: Date.now(),
    });
    // Never a stale fix drawn as live: on gl, a shown device dot carries its staleness (not on the native wire: iOS ages its own dot).
    const loc =
      this.kind !== 'native' && this.youStale && computed.source === 'device' && computed.visibility === 'visible'
        ? { ...computed, stale: true }
        : computed;
    // Sent when a device location's kind changes, or on every change of a journey estimate (location-channel.ts); on `gl` every fix and
    // heading, as GL JS has no location subscription of its own.
    if (!this.presenter || (this.kind === 'native' ? !locationNeedsSend(this.sentLocation, loc) : sameData(this.sentLocation, loc))) return; // before init, the initial scene's location is hidden and init sends the current one
    this.sentLocation = loc;
    this.presenter.updateLocation(loc);
  }

  private fire(ev: string, data: Record<string, unknown>): void {
    for (const fn of this.mapListeners.get(ev) ?? []) fn(data);
  }
}

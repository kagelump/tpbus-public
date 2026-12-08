import type { AppMap, MapKind } from '../../ui/map-api';
import { type AppMarker, type MarkerCtor } from './map-kit';
import type { SignalLayer } from './signal-layer';
import type * as maplibregl from 'maplibre-gl';
import type { StopLayer } from './stop-layer';
import { AppCamera } from '../../presentation/app-camera';
import { pickStop, type TapDot } from '../../core/maptap';
import type { Direction, Place, StopLocation } from '../../core/types';
import { bearingDeg } from '../../core/geo';
import { palOf, DEFAULT_THEMES, type ViewThemes } from '../../core/theme';
import type { LabelLayer } from './labels';
import { styleWritable } from './map-rebuild';
import { RENDER_HOLD_MS, type RideProfile } from '../../core/ride-power';
import type { BusLayer } from './bus-layer';
import type { Rect, Seg } from '../../core/stoplabels';
import { type SceneFrame, type Camera } from '../../core/scene';
import { mapFraming } from '../../core/framing';
import { DEFAULT_LANG } from '../../core/i18n';
import { perfOn, installRenderProbe, tlog } from '../../perf';
import { TileLoadStats } from '../../data/tile-cache';
import { installTileRetry, prepareBaseMap } from './base-map';
import { MapLibreDriver, baseSettled, createGlMap, isGestureEvent, routeStopsAt, sideAt } from './gl-map-driver';
import {
  NO_MARKS,
  NO_SIDES,
  SceneChannelBuilder,
  applySceneWrite,
  type SceneInputs,
  type SceneWrite,
} from '../../presentation/scene-channels';
import type { MapHost } from '../../presentation/map-intent';
import type { RouteMapRenderInput } from '../../presentation/context-channels';
import { hiddenFocusKeys, routeStopHitTap } from './route-draw';
import { routeStopKey } from '../../presentation/tap-policy';
import { laneHeadings, placeStopStates, type LaneDraw } from './context-draw';
import { GlScene, blankImageResolver } from './gl-scene';

const LAUNCH_GRID = 'launch-grid';
/** Perf scenario builds with `VITE_PERF_MAP=none` (ui/perf-nomap): the map draws nothing. A build-time constant: false in every other build. */
const PERF_NO_MAP = !!import.meta.env.VITE_PERF_SCENARIO && import.meta.env.VITE_PERF_MAP === 'none';
const LAUNCH_TILE_CAP_MS = 5000;

/**
 * GL JS map adapter (web, Android until the GL JS cutover, browser E2E). iOS uses RendererMapHost -> TPBusRenderer directly.
 * @deprecated Retired by the GL JS cutover (step 3.6): GL JS moves behind `GlJsRenderer` (TPBusRenderer) driven by
 * `ScenePresenter`, and this class and its AppMap surface are deleted. Add no new members or callers; put new map behaviour in the
 * renderer contract and its backends. What it draws is GlScene's (backends/gl-js/gl-scene.ts, step 3.6b), which GlJsRenderer draws through
 * too; this keeps the scene's inputs, the taps, the gestures, the per-frame camera and the stop view's crossfade.
 */
export class MapAdapter implements MapHost {
  /** `offline` (`?fixture`): the bundled style with empty base tiles and no remote glyphs, so the map asks no host but the page's own. */
  constructor(private readonly opts: { offline?: boolean } = {}) {}
  map!: AppMap;
  /** The map's own mechanics (camera, interaction, gestures, double taps, picking): the driver GlJsRenderer drives (step 3.6a). */
  driver?: MapLibreDriver;
  /** What the map draws (step 3.6b); null until `init` has built the map's layers. */
  private gl: GlScene | null = null;
  /** Perf builds with the map switched off (PERF_NO_MAP): its WebGL call count. */
  declare noMap?: import('../../ui/perf-nomap').NoMap;
  readonly kind: MapKind = 'gl';
  /** The marker class of the map in use. */
  Marker!: MarkerCtor;
  private applying = false;
  /** The app's own camera animation (scene frames), for layers that act once the camera settles (see presentation/app-camera). */
  readonly appCamera = new AppCamera(
    f => requestAnimationFrame(f),
    () => performance.now(),
  );
  /**
   * What the scene's context channels are built from (presentation/scene-channels.ts), as RendererMapHost keeps it: each write replaces the
   * fields it sets (`applySceneWrite`), so the memoised builders rebuild only what reads them. This map draws the city's stops from its own
   * `stops` source, so the place stops channel carries only the open place's sides and the zero-state sheet's highlights
   * (`rendererStopCatalog`). While the route focus is hidden, this map keeps the focus stops drawn, faded out
   * (`applyRouteFocusVisibility`); their pills follow the callouts channel and their hit areas absorb taps (the hidden focus channel).
   */
  private scene: SceneInputs = {
    catalog: { places: [], placeIndexByLoc: new Map(), weightOf: p => p.locations.length },
    lang: DEFAULT_LANG,
    rendererStopCatalog: true,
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
  private readonly sceneCounters = { placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 };
  private readonly channels = new SceneChannelBuilder(this.sceneCounters);
  /** The open place's selected side (the browser flows read it). */
  private get lastSel(): string | null {
    return this.scene.sides.selectedId;
  }
  private last = { stylized: 0, markers: 1, buildings: -1, labels: -1 };
  /** Basemap colour themes for the map and stop views. Set before init, or later through setThemes. */
  private themes: ViewThemes = { ...DEFAULT_THEMES };
  get buses(): BusLayer | null {
    return this.gl?.buses ?? null;
  }
  get signals(): SignalLayer | null {
    return this.gl?.signals ?? null;
  }
  get labels(): LabelLayer {
    return this.gl?.labels as LabelLayer; // undefined until init, as before
  }
  /** The lanes as drawn (GlScene's): e2e/empty-overlay-sources.mjs reads it through `window.__tpbus.adapter` until step 3.7. */
  get laneDraw(): readonly LaneDraw[] {
    return this.gl?.laneDraw ?? [];
  }
  /** The base map's symbol layers (GlScene's): scripts/perf/browser.mjs reads them through `window.__tpbus.adapter` until step 3.7. */
  get labelLayers(): readonly string[] {
    return this.gl?.labelLayers ?? [];
  }
  get stops(): StopLayer | null {
    return this.gl?.stops ?? null;
  }
  private peekMarker: AppMarker | null = null;
  private peekMarkerEl: HTMLDivElement | null = null;
  private locPts = new Map<string, [number, number]>();
  /** The "you" dot and heading asked for before the map's layers exist (`init` draws them). */
  private youAsk: { lonLat: [number, number] | null; opts: { accuracyM?: number | null; stale?: boolean }; heading: number | null } = {
    lonLat: null,
    opts: {},
    heading: null,
  };
  /**
   * The gesture settings asked for (interactivity, the ride's gestures; the route view's tilt follows `routeMode`), kept so that those
   * asked before the map is built reach its driver when it is (`attachDriver`).
   */
  private gestureAsk = { interactive: true, ride: false };
  /** Whether the map takes gestures (`setInteractive`): MapAdapter's gesture provenance reads it. */
  private get interactive() {
    return this.driver?.interactive ?? this.gestureAsk.interactive;
  }
  private routeMode = false;
  private routePointers = new Set<number>();
  private routeGestureMoving = false;
  onRouteContact: () => void = () => {};
  onRouteRelease: () => void = () => {};
  onEmptyMapTap: () => void = () => {};
  /** Run what a tap on the map asks for: a finger's tap waits out a double tap first (the driver's `actOnTap`). */
  private actOnTap(e: MouseEvent, action: () => void) {
    this.driver!.actOnTap(e, action);
  }
  onRouteGestureMove: (camera: Camera) => void = () => {};
  onPlaceTap: (placeId: string, locationId?: string) => void = () => {};
  /** A finger's tap will open this place unless a second tap makes it a zoom: start loading what it shows now (it may go unused). */
  onPlaceWarm: (placeId: string, locationId: string) => void = () => {};
  onFreeMove: (c: Camera, userInitiated?: boolean) => void = () => {};
  onStopMove: (c: Camera, userInitiated?: boolean) => void = () => {};
  onRouteStopTap: (occurrence: number, locationId: string) => void = () => {};
  /** A marker on the loop after the last stop: it belongs to `direction`'s sequence at `occurrence`. */
  onRouteLoopStopTap: (direction: Direction, occurrence: number) => void = () => {};
  onLocationTap: (locationId: string) => void = () => {};
  /** Controls drawn over the map, and the map area left visible: the route view's pills and chip keep to it. */
  setRouteChrome(chrome: { band: Rect; rects: Rect[] }) {
    this.routeChrome = chrome; // init hands it on, if set before the map is built
    this.gl?.routeFocus.setChrome(chrome);
  }
  private routeChrome: { band: Rect; rects: Rect[] } | null = null;
  /** What the route view draws over the map's stop labels: pills, stop dots, the next bus, its chip and the approach path. */
  routeOverlayObstacles(): { rects: Rect[]; segs: Seg[] } {
    return this.gl?.routeOverlayObstacles() ?? { rects: [], segs: [] };
  }
  /** The locations the pills name. */
  routePillLids() {
    return this.gl?.routeFocus.lids() ?? [];
  }
  private places: readonly Place[] = [];
  private weightOf: (p: Place) => number = p => p.locations.length;
  /** A tap that could mean several stops (different places a few px apart): the page shows a chooser. */
  onStopChoose: (options: TapDot[]) => void = () => {};
  /** A tap on bare map: closes any card, and says whether one was open. */ onEmptyTap: () => boolean = () => false;
  /** Notifies route mode after a successful/failed overlay update so the caption can follow real geometry. */
  onRouteOverlayChange: () => void = () => {};
  /** One dispatcher for every way of picking a stop (dot, label, chooser). Route-mode taps arrive through the route hit layer instead. */
  selectDot(lid: string, pid: string) {
    this.onPlaceTap(pid, lid);
  }

  /**
   * The map intent's context fields (MapIntentStore hands one a call), applied in `SceneWrite`'s order. Each field's inputs come from the
   * shared `applySceneWrite` (presentation/scene-channels.ts), as on the native map; this map then draws the channels that changed
   * (GlScene's `drawContext`) and what it draws beside them (its own stop source, the side pins, the peek marker, the route's paint).
   */
  updateScene(w: Partial<SceneWrite>) {
    if (w.places !== undefined) this.writePlaces(w.places);
    if (w.lang !== undefined) this.writeLanguage(w.lang);
    if (w.sides !== undefined) this.writeSides(w.sides);
    if (w.islands !== undefined) this.writeContext({ islands: w.islands });
    if (w.crossings !== undefined) this.writeContext({ crossings: w.crossings });
    if (w.marks !== undefined) this.writeContext({ marks: w.marks });
    if (w.laneFocus !== undefined) this.writeLaneFocus(w.laneFocus);
    if (w.lanes !== undefined) this.writeContext({ lanes: w.lanes });
    if (w.rideAhead !== undefined) this.writeContext({ rideAhead: w.rideAhead });
    if (w.route !== undefined) this.writeRoute(w.route);
    if (w.routeFocusVisible !== undefined) this.writeRouteFocusVisible(w.routeFocusVisible);
  }
  /** Apply one write to the scene's inputs (the shared `applySceneWrite`); returns the inputs before it. */
  private applyWrite(w: Partial<SceneWrite>): SceneInputs {
    const prev = this.scene;
    this.scene = applySceneWrite(prev, w, this.sceneCounters);
    return prev;
  }
  /** Apply a write and draw the channels it changed. */
  private writeContext(w: Partial<SceneWrite>) {
    this.applyWrite(w);
    this.redrawContext();
  }
  /** New place list (index refresh). Safe before the map's source exists: the source is then created from this latest list. */
  private writePlaces(places: SceneWrite['places']) {
    this.applyWrite({ places });
    this.places = this.scene.catalog.places;
    this.weightOf = this.scene.catalog.weightOf;
    this.gl?.stops.setPlaces(this.places, this.weightOf);
    this.redrawContext();
  }

  /** Recolour the basemap for new map and stop view themes. Until the style has loaded it only records them: init builds the style in
   *  the latest themes and repaints once loaded if they changed in between. */
  setThemes(themes: ViewThemes) {
    this.themes = { ...themes };
    this.gl?.setThemes(themes);
  }

  async init(container: string, places: readonly Place[], start: Camera, weightOf?: (p: Place) => number) {
    this.applyWrite({ places: { list: places, weight: weightOf } });
    this.places = this.scene.catalog.places;
    this.weightOf = this.scene.catalog.weightOf;
    const t0 = performance.now();
    // Defer kept-tile upkeep until the base source settles, with a cap measured from map initialization.
    this.launchGridDeadline = t0 + LAUNCH_TILE_CAP_MS;
    let finishLaunch!: () => void;
    const quiet = new Promise<void>(resolve => (finishLaunch = resolve));
    const launchTimeout = setTimeout(finishLaunch, LAUNCH_TILE_CAP_MS);
    const tileLoads = (this.tileLoads = perfOn() ? new TileLoadStats() : undefined);
    const builtThemes = { ...this.themes };
    const { gl, style } = await prepareBaseMap({ offline: !!this.opts.offline, container, start, themes: builtThemes, tileLoads, quiet });
    const noMap = PERF_NO_MAP ? await import('../../ui/perf-nomap') : null;
    if (noMap) noMap.hideAllLayers(style);
    tlog('map: style ready', t0);
    this.Marker = gl.Marker;
    // The interface can reveal the map while base tiles are still loading: `createGlMap` resolves once the style has loaded.
    await createGlMap(gl, {
      container,
      style,
      start,
      onBuilt: map => {
        this.attachDriver(map);
        if (noMap) this.noMap = noMap.stopMapDrawing(map as unknown as maplibregl.Map);
        map.setMissingStyleImageResolver(blankImageResolver(map));
        if (tileLoads) {
          const maxZoom = style.sources.openmaptiles?.maxzoom ?? 14;
          const onSourceData = ({ sourceId, coord }: maplibregl.MapSourceDataEvent) => {
            if (sourceId === 'openmaptiles' && coord) tileLoads.sourceReady(coord.canonical, maxZoom);
          };
          map.on('sourcedata', onSourceData);
          installRenderProbe(map);
          void this.whenBaseShown(30_000).then(settled => {
            map.off('sourcedata', onSourceData);
            tileLoads.stop();
            tlog(settled ? 'map: base source settled' : 'map: base source still pending after 30 s', t0, { ...tileLoads.summary() });
          });
        }
        tlog('map: constructed', t0);
      },
    });
    tlog('map: style loaded', t0);
    const m = this.map;
    const checkLaunch = () => {
      if (this.baseSourceSettled()) finishLaunch();
    };
    m.on('render', checkLaunch);
    void quiet.then(() => {
      clearTimeout(launchTimeout);
      m.off('render', checkLaunch);
      this.launchGridDeadline = 0;
      this.dismissLaunchGrid();
    });
    installTileRetry(m);
    const scene = (this.gl = new GlScene(m, {
      Marker: this.Marker,
      style,
      themes: builtThemes,
      appCamera: this.appCamera,
      places: this.places,
      weightOf: this.weightOf,
      lang: this.scene.lang,
      laneStrength: () => this.laneStrength(),
      isRouteGestureActive: () => this.isRouteGestureActive(),
      onRouteDropped: () => void this.applyWrite({ route: null }),
      onRestore: () => this.restoreAfterRebuild(),
      t0,
    }));
    scene.setThemes(this.themes); // catch up with a theme picked while the style loaded
    if (this.routeChrome) scene.routeFocus.setChrome(this.routeChrome); // and with the route view's chrome and focus asked meanwhile
    scene.setRouteFocusVisible(this.scene.routeFocusVisible);
    scene.setYou(this.youAsk.lonLat, this.youAsk.opts); // a dot or heading set before the layer existed
    scene.setHeading(this.youAsk.heading);
    scene.labels.onTap = (id, e) => this.actOnTap(e, () => this.onLocationTap(id));
    this.redrawContext(); // what was written before the layers existed
    if (scene.hasDrawableRoute()) {
      // a route written before the layers existed: as setRoute does once it is drawn
      scene.applyRouteFocusVisibility();
      this.onRouteOverlayChange();
    }
    // hidden (opacity 0) features are still returned by queryRenderedFeatures, so gate on the visible state, then pick the NEAREST side
    const stHit = (pt: maplibregl.Point) => (this.last.stylized < 0.5 ? undefined : sideAt(m, pt, this.locPts));
    const pickAt = (pt: maplibregl.Point, mode: 'exact' | 'near') =>
      pickStop(pt.x, pt.y, scene.stops.dotsAt(pt.x, pt.y, 24, this.last.markers < 0.5), mode);
    const stopTap = (pt: maplibregl.Point, mode: 'exact' | 'near') => {
      const r = pickAt(pt, mode);
      if (!r) return false;
      if (r.kind === 'choose') this.onStopChoose(r.options);
      else this.selectDot(r.lid, r.pid);
      return true;
    };
    /** The stop a tap beside the route would open, in `tapAside`'s order, without opening it (a chooser opens no stop). A light
     *  beside a nearby stop is not checked: that tap opens the light, and warming the stop cost only a download. */
    const stopAt = (point: maplibregl.Point) => {
      const exact = pickAt(point, 'exact');
      if (exact) return exact.kind === 'choose' ? null : exact;
      const label = scene.stops.labelAt(point.x, point.y);
      if (label) return label;
      const near = pickAt(point, 'near');
      return near && near.kind !== 'choose' ? near : null;
    };
    // Contact interrupts app-owned motion before MapLibre sees the input. Only real movement changes follow.
    const canvasContainer = m.getCanvasContainer();
    canvasContainer.addEventListener(
      'pointerdown',
      e => {
        if (!this.routeMode) return;
        this.routePointers.add(e.pointerId);
        this.onRouteContact();
      },
      { capture: true, passive: true },
    );
    const endContact = (e: PointerEvent) => {
      if (!this.routePointers.delete(e.pointerId)) return;
      if (!this.isRouteGestureActive()) this.onRouteRelease();
      if (this.routePointers.size) return;
      // A mouse drag released over a button never reaches MapLibre's drag handler, which then stays active (and the gesture with it):
      // once the last pointer is up and the drag still holds a frame later, end it here.
      requestAnimationFrame(() => {
        if (this.routePointers.size || !this.map.dragPan.isActive()) return;
        this.stopRouteGesture();
        this.onRouteRelease();
      });
    };
    window.addEventListener('pointerup', endContact, true);
    window.addEventListener('pointercancel', endContact, true);
    window.addEventListener('blur', () => {
      if (this.routePointers.size) {
        this.routePointers.clear();
        this.onRouteRelease();
      }
    });
    canvasContainer.addEventListener(
      'wheel',
      () => {
        if (this.routeMode) this.onRouteContact();
      },
      { capture: true, passive: true },
    );
    // Any new contact anywhere (a second tap, a pan, the sheet, a button) means the tap still waiting must not act on top of it.
    // The driver keeps the second touch of a double tap for the map's zoom, and cancels a waiting tap on any new contact or zoom by hand.
    const driver = this.driver!;
    // What a tap away from the route's own stops (and, outside route view, any other tap) means.
    const tapAside = (point: maplibregl.Point) => {
      if (stopTap(point, 'exact')) return; // a stop dot's own body wins over a light pin behind it (in the stop view only the open route's stops are dots)
      const label = scene.stops.labelAt(point.x, point.y);
      if (label) {
        this.selectDot(label.lid, label.pid);
        return;
      } // a name's text can sit well away from its dot
      if (scene.signals.tap(point)) return;
      if (!stopTap(point, 'near')) {
        this.onEmptyTap();
        this.onEmptyMapTap();
      } // bare map: close any card or prompt
    };
    m.on('click', e => {
      driver.cancelWaitingTap(); // any later tap replaces a waiting one
      const side = stHit(e.point);
      if (side) {
        const lid = side.lid;
        this.actOnTap(e.originalEvent, () => this.onLocationTap(lid));
        return;
      }
      const pill = this.routeMode ? scene.routeFocus.pillAt(e.point) : null; // a pill paints on top, and may sit beside its stop
      if (pill) {
        this.actOnTap(e.originalEvent, () => this.onRouteStopTap(pill.occurrence, pill.lid));
        return;
      }
      // Route mode: the route's own hit layer owns taps, with hidden ordinary stops filtered out. The hidden focus stops (the scene's
      // channel: the context and selected stops while the focus is hidden, never the ride destination, presentation/context-channels.ts)
      // keep their hit areas as inert absorbers.
      const hidden = hiddenFocusKeys(scene.drawn?.hiddenFocus ?? []),
        isHidden = (p: GeoJSON.GeoJsonProperties) =>
          !!p && hidden.has(routeStopKey(Number(p.dir) === 1 ? 1 : 0, Number(p.occ), String(p.loc)));
      const routeHits = routeStopsAt(m, e.point, isHidden);
      const routeStop = routeHits.nearest?.properties;
      if (routeStop?.loc) {
        // A loop marker opens its own direction at its occurrence; any other stop that occurrence on the shown route (route-draw.ts).
        const tap = routeStopHitTap(routeStop, scene.drawn?.route?.loops ?? new Set());
        this.actOnTap(e.originalEvent, () =>
          tap.kind === 'loop'
            ? this.onRouteLoopStopTap(tap.direction, tap.occurrence)
            : this.onRouteStopTap(tap.occurrence, tap.locationId),
        );
        return;
      }
      // A suppressed context/selected marker keeps its 44 px hit area as an inert absorber: its tap must
      // not fall through to whatever lies behind it. Zoom-hidden ordinary
      // markers are not absorbers: their taps fall through to whatever label or map is really there.
      if (routeHits.absorbed) return;
      // Native hit candidates stay in tap-time screen coordinates. GL JS still queries the live view after the wait.
      const delayedPoint = () => (m.tapProjection ? e.point : m.project(e.lngLat));
      if (!this.routeMode) {
        const stop = driver.lastPointer === 'mouse' ? null : stopAt(e.point);
        if (stop) this.onPlaceWarm(stop.pid, stop.lid);
        this.actOnTap(e.originalEvent, () => {
          if (!this.routeMode) tapAside(driver.lastPointer === 'mouse' ? e.point : delayedPoint());
        });
        return;
      }
      // Tapping away from an open card only puts it away. It is still the first tap of a possible double tap.
      if (this.onEmptyTap()) {
        driver.afterDoubleTapWait(e.originalEvent, () => {});
        return;
      }
      driver.afterDoubleTapWait(e.originalEvent, () => {
        if (this.routeMode) tapAside(delayedPoint());
      });
    });
    // Gesture provenance comes from MapLibre's underlying input event, including inertial motion.
    // Marked from the start of the movement: a scene frame that runs before the first `move` would otherwise cancel a double-tap zoom.
    m.on('movestart', e => {
      if (this.routeMode && this.interactive && !this.applying && isGestureEvent(e)) this.routeGestureMoving = true;
    });
    m.on('move', e => {
      if (this.routeMode && this.interactive && !this.applying && isGestureEvent(e)) {
        this.routeGestureMoving = true;
        this.onRouteGestureMove(this.camera());
      }
    });
    m.on('moveend', e => {
      if (!this.interactive || this.applying) return; // our own scene frames (jumpTo) never count as the user's camera
      this.routeGestureMoving = false;
      const callback = this.last.stylized > 0.5 ? this.onStopMove : this.onFreeMove;
      callback(this.camera(), isGestureEvent(e));
    });
    return this;
  }
  /** Switch map place labels between source Chinese and English; data carries both fields. */
  private writeLanguage(lang: SceneWrite['lang']) {
    this.gl?.setLanguage(lang);
    this.writeContext({ lang });
  }
  /** Constant top padding (search bar) for ALL p so free-camera capture and re-entry share one padding: the free map's framing. */
  setTopPadding(top: number) {
    this.map.setPadding(mapFraming(top));
  }
  camera(): Camera {
    const m = this.map,
      c = m.getCenter();
    return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() };
  }

  /** The free map's carousel card in view (no place open): its side's lanes and marching chevrons, drawn as a selected side in palette colour `ci`. */
  private writeLaneFocus(laneFocus: SceneWrite['laneFocus']) {
    if (this.applyWrite({ laneFocus }).laneFocus === this.scene.laneFocus) return;
    this.redrawContext();
    if (styleWritable(this.map)) this.gl?.paintLaneOpacity();
  }
  /** Whose lanes are drawn: the open place's sides, else the card in view's (the lanes channel's rule). */
  private laneSides(): readonly StopLocation[] {
    const f = this.scene.laneFocus;
    return this.scene.sides.locs.length || !f ? this.scene.sides.locs : [f.loc];
  }
  /** How strongly the lanes show: with the stop view's extras, or fully for the card in view on the plain map. */
  private laneStrength(): number {
    return !this.scene.sides.locs.length && this.scene.laneFocus ? 1 : this.last.stylized;
  }

  /** Build the context channels from the scene's inputs and draw what changed (GlScene's `drawContext`; before init: nothing yet). */
  private redrawContext() {
    if (!this.gl) return; // before init: init draws the context once its layers exist
    const scene = this.scene;
    this.gl.drawContext(this.channels.build(scene), {
      stopStates: () => placeStopStates(this.channels.placeStops(scene), scene.sides),
      selectedSide: this.lastSel,
      laneHeadings: () => laneHeadings(this.laneSides(), scene.lanes),
    });
  }
  /** `accuracyM`: drawn as a pale ring of that radius (from 10 m up). `stale`: an old or saved fix, drawn as a grey dot until a fresh one. */
  setYou(lonLat: [number, number] | null, opts: { accuracyM?: number | null; stale?: boolean } = {}) {
    this.youAsk = { ...this.youAsk, lonLat, opts };
    this.gl?.setYou(lonLat, opts);
  }
  /** Phone compass heading in degrees clockwise from north (null = unknown). */
  setHeading(deg: number | null) {
    this.youAsk = { ...this.youAsk, heading: deg };
    this.gl?.setHeading(deg);
  }
  /** The open place's sides (none: no place open), the selected one and their pill texts. */
  private writeSides(sides: SceneWrite['sides']) {
    const { locs, selectedId, labels } = sides;
    this.gl?.buses.setSelected(
      selectedId,
      Math.max(
        0,
        locs.findIndex(l => l.id === selectedId),
      ) % 5,
    );
    const strength = this.laneStrength();
    // Another place (or none): `applySceneWrite` clears the previous place's islands and crossings, as on the native map.
    this.writeContext({ sides });
    // Opening a stop from the card in view (full-strength lanes) hands the lanes back to the stop view's fade-in.
    if (this.laneStrength() !== strength && styleWritable(this.map)) this.gl?.paintLaneOpacity();
    const arrows: GeoJSON.Feature[] = [],
      pts: GeoJSON.Feature[] = [];
    this.locPts = new Map(locs.map(l => [l.id, [l.lon, l.lat] as [number, number]]));
    locs.forEach((l, i) => {
      const sel = l.id === selectedId,
        deg = bearingDeg(l.bearing);
      pts.push({
        type: 'Feature',
        properties: { ci: i % 5, letter: labels[i] ?? String(i + 1), sel, lid: l.id },
        geometry: { type: 'Point', coordinates: [l.lon, l.lat] },
      });
      if (deg !== null)
        arrows.push({ ...arrowFeature(l, deg, i % 5, sel ? 1 : 0.5), properties: { ci: i % 5, dim: sel ? 1 : 0.5, lid: l.id } });
    });
    this.gl?.sources.write('arrows', { type: 'FeatureCollection', features: arrows });
    this.gl?.sources.write('locs', { type: 'FeatureCollection', features: pts });
    const selectedIndex = locs.findIndex(l => l.id === selectedId),
      selected = locs[selectedIndex];
    if (!selected) {
      this.peekMarker?.remove();
      this.peekMarker = null;
      this.peekMarkerEl = null;
    } else {
      if (!this.peekMarker) {
        const anchor = document.createElement('div'),
          el = document.createElement('div');
        anchor.className = 'peek-stop-anchor';
        anchor.setAttribute('aria-hidden', 'true');
        el.className = 'peek-stop';
        anchor.appendChild(el);
        const label = document.createElement('span'),
          dot = document.createElement('span');
        label.className = 'peek-stop-label';
        dot.className = 'peek-stop-dot';
        el.append(label, dot);
        this.peekMarkerEl = el;
        // Subpixel, like every marker here: whole-pixel rounding makes markers step against the map in the scene's camera moves (labels.ts).
        this.peekMarker = new this.Marker({ element: anchor, anchor: 'bottom', subpixelPositioning: true })
          .setLngLat([selected.lon, selected.lat])
          .addTo(this.map);
      }
      this.peekMarker.setLngLat([selected.lon, selected.lat]);
      this.peekMarkerEl!.style.setProperty('--p', palOf(selectedIndex).c);
      this.peekMarkerEl!.style.opacity = String(Math.max(0, this.last.markers));
      this.peekMarkerEl!.firstElementChild!.textContent = labels[selectedIndex] ?? selected.name;
    }
  }
  hasDrawableRoute() {
    return this.gl?.hasDrawableRoute() ?? false;
  }
  hasApproximateRouteGeometry() {
    return this.gl?.hasApproximateRouteGeometry() ?? false;
  }
  isRouteFocusVisible() {
    return this.gl?.isRouteFocusVisible() ?? true;
  }
  /** Hide/re-show only context/selected markers and their name pills when no truthful map band exists. */
  private writeRouteFocusVisible(visible: boolean) {
    this.writeContext({ routeFocusVisible: visible }); // the pills and the absorbing stops (the callouts and hidden focus channels)
    this.gl?.setRouteFocusVisible(visible);
  }
  /**
   * Occurrence-aware route overlay. The camera is owned by route mode; this hands the exact direction sequence, context occurrence and
   * selected occurrence to the route channels, which GlScene draws. A missing/invalid sequence clears the overlay; fewer than two
   * located stops still draws a single marker but no line.
   */
  private writeRoute(input: RouteMapRenderInput | null) {
    this.applyWrite({ route: input });
    try {
      this.channels.route(this.scene); // a malformed input throws here, before anything is drawn
    } catch (e) {
      // A malformed build must never leave an old line on screen as if it were current, nor fail every later context write.
      this.applyWrite({ route: null });
      console.warn('[tpbus] route overlay skipped:', e);
    }
    try {
      this.redrawContext(); // draws the route (or clears it) with whatever else changed
    } catch (e) {
      // Another channel failed: clear only the route (the next redraw draws it again), and still report the overlay below.
      console.warn('[tpbus] map context redraw failed:', e);
      this.dropRoute();
    }
    if (!input) {
      // Cleared again even when no route was drawn: the focus shows again (a hide written with no route open does not carry over).
      this.dropRoute();
      this.gl?.signals.wantRoute(null);
    } else if (this.gl?.drawn?.route) this.gl.applyRouteFocusVisibility();
    this.onRouteOverlayChange();
  }
  /** Clear the route overlay and the stop layer's route context, and forget the drawn route (the same input draws again). Never throws. */
  private dropRoute() {
    if (this.gl) this.gl.dropRoute();
    else this.applyWrite({ route: null });
  }

  /** Apply one scene frame. Only move the camera or repaint channels when their values change. */
  apply(f: SceneFrame) {
    const m = this.map,
      c = f.camera;
    // Main ↔ full drawer movement leaves the map fixed. Compare the live camera so user pans and resizes are still respected.
    const center = m.getCenter(),
      padding = m.getPadding();
    if (
      !this.channelsOnly &&
      !this.isRouteGestureActive() &&
      (m.isMoving() ||
        center.lng !== c.center[0] ||
        center.lat !== c.center[1] ||
        m.getZoom() !== c.zoom ||
        m.getPitch() !== c.pitch ||
        m.getBearing() !== c.bearing ||
        padding.top !== f.paddingTop ||
        padding.bottom !== f.paddingBottom ||
        padding.left !== f.paddingLeft ||
        padding.right !== f.paddingRight)
    ) {
      this.applying = true;
      this.appCamera.moved(); // before jumpTo: its moveend fires inside the call
      try {
        m.jumpTo({
          center: c.center,
          zoom: c.zoom,
          pitch: c.pitch,
          bearing: c.bearing,
          padding: { top: f.paddingTop, left: f.paddingLeft, right: f.paddingRight, bottom: f.paddingBottom },
        });
      } finally {
        this.applying = false;
      }
    }
    this.lastFrame = f;
    if (!styleWritable(m) || !this.gl) {
      // MapLibre is rebuilding its style: restoreAfterRebuild paints this frame's channels. `last` follows them meanwhile, because it is
      // also read as which view the camera belongs to (a moveend in the stop view is not the free map's camera).
      Object.assign(this.last, { stylized: f.channels.stylized, markers: f.channels.markers, labels: f.channels.labels });
      return;
    }
    const ch = f.channels,
      L = this.last;
    if (ch.stylized !== L.stylized) {
      L.stylized = ch.stylized;
      this.gl.setStylized(ch.stylized);
      this.gl.setExtras(ch.stylized);
    }
    if (ch.markers !== L.markers) {
      L.markers = ch.markers;
      if (this.peekMarkerEl) this.peekMarkerEl.style.opacity = String(ch.markers);
      this.gl.stops.setMarkers(ch.markers);
    }
    if (ch.labels !== L.labels) {
      L.labels = ch.labels;
      for (const id of this.gl.labelLayers) {
        m.setPaintProperty(id, 'text-opacity', ch.labels);
        m.setPaintProperty(id, 'icon-opacity', ch.labels);
      }
    }
  }
  /** Freeze the chevron march while the sheet is being dragged or settling (with `?nochevoverlay` each step is a `setData` and a map repaint). */
  setMarchPaused(v: boolean) {
    this.gl?.setMarchPaused(v);
  }
  /** End the previous direction's inertia without handing its moveend to the new route frame. */
  stopRouteMotion() {
    const wasApplying = this.applying;
    this.applying = true;
    try {
      this.map.stop();
    } finally {
      this.routeGestureMoving = false;
      this.applying = wasApplying;
    }
  }
  /** Keep these layers hidden (`on`), or let them show again while their source holds something. Use this, not `visibility`, for the
   *  adapter's overlay layers: it owns their visibility. */
  hideLayers(layerIds: string[], on: boolean) {
    this.gl?.sources.hide(layerIds, on);
  }
  isRouteGestureActive() {
    return this.routeMode && (this.routePointers.size > 0 || this.routeGestureMoving);
  }
  private heldFrame: ReturnType<typeof setTimeout> | undefined;
  /**
   * Render the map now, for a caller that moves the camera on its own clock (the ride view). After a camera move MapLibre asks for another
   * frame of its own (symbol fades, placement passes), so a ride stepping at 30 fps rendered about twice per step. That frame is held for
   * `holdMs`: the caller's next render does its work, and if none comes (the bus stopped) it is released, so nothing is left half-faded.
   */
  renderNow(holdMs = RENDER_HOLD_MS) {
    const m = this.map as unknown as { _frameRequest: AbortController | null };
    clearTimeout(this.heldFrame);
    this.map.redraw();
    if (!holdMs || !m._frameRequest) return;
    m._frameRequest.abort();
    m._frameRequest = null;
    this.heldFrame = setTimeout(() => this.map.triggerRepaint(), holdMs);
  }
  /** End a flick's inertia (or a drag stuck active) now, and the gesture state it held. MapLibre's stop() does both, before it returns:
   *  inertia is a camera ease, which it interrupts with its end events, moveend included (callers that must not judge that moveend as a
   *  gesture say so first); a drag still held is reset by the gesture handlers, which fire dragend but no moveend (they end it without
   *  the end animation). Nothing then clears the flag, so it is cleared here. */
  stopRouteGesture() {
    this.map.stop();
    this.routeGestureMoving = false;
  }
  /** The base map's 3D building layer, for a layer that must draw under the buildings; undefined when the style has none. */
  buildingLayerId(): string | undefined {
    return this.gl?.buildingLayerId();
  }
  /**
   * The follow-a-bus ride's profile (core/ride-power.ts), or null when the ride ends: the map side (flat buildings, tile level of detail,
   * pixel ratio, hidden symbols; restored after a style rebuild) and the signals' countdowns.
   */
  setRideProfile(p: RideProfile | null) {
    this.gl?.setRideProfile(p);
  }
  /** Build the map's driver (as soon as the map exists), with the gesture settings asked for before it. */
  private attachDriver(map: AppMap) {
    this.map = map;
    const driver = (this.driver = new MapLibreDriver(map, styleWritable));
    driver.setInteractive(this.gestureAsk.interactive);
    driver.allowTouchPitch(!this.routeMode);
    driver.setRideGestures(this.gestureAsk.ride);
  }
  setRouteMode(on: boolean) {
    if (on === this.routeMode) return;
    this.routeMode = on;
    this.scene = { ...this.scene, routeMode: on };
    this.redrawContext(); // no boarding-side pills and no home highlights in the route view
    this.gl?.signals.setRouteContext(on);
    this.driver?.cancelWaitingTap();
    // Gestures are switched on by SceneController through the camera director as it enters route mode, right after this.
    this.driver?.allowTouchPitch(!on);
    if (!on) {
      this.routePointers.clear();
      this.routeGestureMoving = false;
    }
  }
  /**
   * The GL camera port's interactivity (backends/gl-js/gl-camera-port, step 3.5d): only the camera director calls it, through the port.
   * The driver switches MapLibre's handlers, only when crossing the threshold (`MapLibreDriver.setInteractive`).
   */
  setInteractive(on: boolean) {
    this.gestureAsk.interactive = on;
    this.driver?.setInteractive(on);
  }
  /** The GL camera port's ride gesture policy (step 3.5e): the driver's (`MapLibreDriver.setRideGestures`). */
  setRideGestures(on: boolean) {
    this.gestureAsk.ride = on;
    this.driver?.setRideGestures(on);
  }
  private tileLoads?: TileLoadStats;
  private launchGridDeadline = 0;
  private launchGridPending = false;

  /** A loading cue for the first visible view. Liberty can leave the background exposed behind settled tiles, so only show it once. */
  showLaunchGrid(splashGone: Promise<void>) {
    const m = this.map;
    if (performance.now() >= this.launchGridDeadline || !styleWritable(m) || this.baseSourceSettled()) return;
    // Let cached tiles finish during the splash fade. A grid added while the splash is fading can flash for just a few frames.
    this.launchGridPending = true;
    m.on('movestart', this.dismissLaunchGrid);
    void splashGone.then(() => {
      if (!this.launchGridPending) return;
      this.launchGridPending = false;
      if (performance.now() >= this.launchGridDeadline || !styleWritable(m) || this.baseSourceSettled()) {
        this.dismissLaunchGrid();
        return;
      }
      this.installLaunchGrid();
    });
  }

  private installLaunchGrid() {
    const m = this.map;
    const order = m.getLayersOrder();
    const background = order.indexOf('background');
    if (background < 0 || m.getLayer('background')?.type !== 'background') return;

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.fillStyle = 'rgba(60,80,70,0.13)';
    ctx.fillRect(0, 0, 64, 2);
    ctx.fillRect(0, 0, 2, 64);
    m.addImage(LAUNCH_GRID, ctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
    m.addLayer({ id: LAUNCH_GRID, type: 'background', paint: { 'background-pattern': LAUNCH_GRID } }, order[background + 1]);
  }

  private dismissLaunchGrid = () => {
    this.launchGridPending = false;
    const m = this.map;
    m.off('movestart', this.dismissLaunchGrid);
    if (!styleWritable(m)) return;
    if (m.getLayer(LAUNCH_GRID)) m.removeLayer(LAUNCH_GRID);
    if (m.hasImage(LAUNCH_GRID)) m.removeImage(LAUNCH_GRID);
  };

  /** Launch timings of the base map's tiles, for the perf log. */
  tileSummary() {
    return this.tileLoads?.summary();
  }
  private baseSourceSettled() {
    return baseSettled(this.map, styleWritable);
  }

  /** Resolves on a frame where the base source has settled, including failures, or after the grace period (the driver's). */
  whenBaseShown(graceMs = 300) {
    return this.driver!.whenBaseShown(graceMs);
  }
  whenIdle(capMs = 4000) {
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        this.map.off('idle', finish);
        resolve();
      };
      const timeout = setTimeout(finish, capMs);
      this.map.on('idle', finish);
    });
  }

  // ---- After MapLibre rebuilds its style (a lost WebGL context, restarted workers: backends/gl-js/map-rebuild.ts) ----

  /** The last scene frame applied; a rebuild paints its channels again. */
  private lastFrame: SceneFrame | null = null;
  /** Set while `apply` repaints only the channels of a frame, leaving the camera where it is. */
  private channelsOnly = false;
  /**
   * The rebuilt style has lost the global state the stop view's crossfade writes (GlScene's restore writes back the rest, and calls this
   * on the way): write the last frame's channels again, so the next scene frame finds the map as `last` says it is.
   */
  private restoreAfterRebuild() {
    const L = this.last;
    this.last = { stylized: NaN, markers: NaN, buildings: L.buildings, labels: NaN }; // differs from every channel: apply writes them all
    if (this.lastFrame) {
      this.channelsOnly = true;
      try {
        this.apply(this.lastFrame);
      } finally {
        this.channelsOnly = false;
      }
    } else this.last = L; // GlScene wrote the base map's view back
    this.dismissLaunchGrid();
  }
}

function arrowFeature(l: StopLocation, deg: number, ci: number, dim: number): GeoJSON.Feature {
  const A = [
      [-13, -1.5],
      [7, -1.5],
      [7, -4.6],
      [20, 0],
      [7, 4.6],
      [7, 1.5],
      [-13, 1.5],
    ] as const,
    b = (deg * Math.PI) / 180,
    mLat = 111320,
    mLon = 111320 * Math.cos((l.lat * Math.PI) / 180);
  const ring = [...A, A[0]].map(([x, y]) => [
    l.lon + (x * Math.sin(b) - y * Math.cos(b)) / mLon,
    l.lat + (x * Math.cos(b) + y * Math.sin(b)) / mLat,
  ]);
  return { type: 'Feature', properties: { ci, dim }, geometry: { type: 'Polygon', coordinates: [ring] } };
}

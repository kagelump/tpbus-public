import { projectTapPosition, type AppMap, type MapKind } from '../../ui/map-api';
import { type AppMarker, type MarkerCtor } from './map-kit';
import { SignalLayer } from './signal-layer';
import type * as maplibregl from 'maplibre-gl';
import { StopLayer } from './stop-layer';
import { AppCamera } from '../../presentation/app-camera';
import { pickStop, type TapDot } from '../../core/maptap';
import type { Direction, Place, StopLocation } from '../../core/types';
import { bearingDeg, pointAlong } from '../../core/geo';
import { tune, onTune, fadeStops } from '../../ui/tune';
import {
  palOf,
  themeStyle,
  STATE_KEY,
  metresToPx,
  themeTarget,
  themePaint,
  DEFAULT_THEMES,
  ZEBRA_TARGET,
  PAINT_FADE,
  THEME_COLOUR_STEP,
  type ThemeTarget,
  type ViewThemes,
} from '../../core/theme';
import { LabelLayer } from './labels';
import { ChevronOverlay } from './chevron-overlay';
import { onStyleRebuilt, styleWritable } from './map-rebuild';
import { RENDER_HOLD_MS, type RideProfile } from '../../core/ride-power';
import { RideMapProfile, rideMapBaseline, type RideMapTarget } from './ride-map-profile';
import { chevronSlots, marchMetresPerSecond } from '../../core/chevrons';
import { BusLayer } from './bus-layer';
import { RouteFocus, type FocusPill } from './route-focus';
import { secondTapGuard, singleTap } from '../../core/single-tap';
import type { Rect, Seg } from '../../core/stoplabels';
import { FOV_DEG } from '../../core/fit';
import { coneBands, coneLengthM } from '../../core/cone';
import { type SceneFrame, type Camera } from '../../core/scene';
import { mapFraming } from '../../core/framing';
import { type Lang, DEFAULT_LANG } from '../../core/i18n';
import { perfOn, perfFlag, installRenderProbe, tlog } from '../../perf';
import { GLYPH_PROTOCOL, glyphSource, loadBaseStyle, useBundledIcons, useKeptTiles, withoutRemoteSources } from '../../data/base-style';
import {
  TILE_PROTOCOL,
  TileIndex,
  TileLoadStats,
  launchTiles,
  makeTileLoader,
  openTileStore,
  planTileRetry,
  type RetryEvent,
} from '../../data/tile-cache';
import { routeDirectionColour, routeStopHitTestable } from '../../core/route-map';
import { SourceWriter } from './source-writer';
import {
  NO_MARKS,
  NO_SIDES,
  SceneChannelBuilder,
  applySceneWrite,
  type SceneChannels,
  type SceneInputs,
  type SceneWrite,
} from '../../presentation/scene-channels';
import type { MapHost } from '../../presentation/map-intent';
import { LANE_FADE_M, type RouteMapRenderInput } from '../../presentation/context-channels';
import { hiddenFocusKeys, routeDraw, routeNamedLids, routePills, routeStopHitTap } from './route-draw';
import { routeStopKey } from '../../presentation/tap-policy';
import {
  bayFeatures,
  crossingFeatures,
  islandFeatures,
  laneDraws,
  laneFeatures,
  laneHeadings,
  placeStopStates,
  sidePills,
  type LaneDraw,
} from './context-draw';

/** Symbol fade (pills and labels appearing/disappearing as collisions change). MapLibre's default is 300 ms, which feels sluggish on zoom. */
export const FADE_MS = 120;
/** Zoom levels of out-of-view tiles each source keeps (MapLibre default 5); see the map options. */
export const TILE_CACHE_ZOOM_LEVELS = 2;
const LAUNCH_GRID = 'launch-grid';
/** Perf scenario builds with `VITE_PERF_MAP=none` (ui/perf-nomap): the map draws nothing. A build-time constant: false in every other build. */
const PERF_NO_MAP = !!import.meta.env.VITE_PERF_SCENARIO && import.meta.env.VITE_PERF_MAP === 'none';
const LAUNCH_TILE_CAP_MS = 5000;
const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
/** Our overlay sources, written through `SourceWriter`: their layers are hidden while they are empty. */
const OVERLAYS = 'arrows locs route route-approx route-casing route-stops islands zebra lanes bays chevs you-cone you-acc'.split(' ');

const MARCH_MS = 50;
/** The selected route stop's colour (its `rt-selected` marker), which its dot and the route's pills take. */
const SELECTED_STOP_HEX = '#c7703a';
const sameOrigin = (url: string) => new URL(url, location.href).origin === location.origin;
/** A fetch that refuses other hosts at once (offline `?fixture` maps). */
const sameOriginFetch = (url: string, init?: RequestInit) =>
  sameOrigin(url) ? fetch(url, init) : Promise.reject(new TypeError(`offline fixture map: no request to ${url}`));
/**
 * GL JS map adapter (web, Android until the GL JS cutover, browser E2E). iOS uses NativeMapHost -> TPBusRenderer directly.
 * @deprecated Retired by the GL JS cutover (step 3.6): GL JS moves behind `GlJsRenderer` (TPBusRenderer) driven by
 * `ScenePresenter`, and this class and its AppMap surface are deleted. Add no new members or callers; put new map behaviour in the
 * renderer contract and its backends.
 */
export class MapAdapter implements MapHost {
  /** `offline` (`?fixture`): the bundled style with empty base tiles and no remote glyphs, so the map asks no host but the page's own. */
  constructor(private readonly opts: { offline?: boolean } = {}) {}
  map!: AppMap;
  /** Perf builds with the map switched off (PERF_NO_MAP): its WebGL call count. */
  declare noMap?: import('../../ui/perf-nomap').NoMap;
  readonly kind: MapKind = 'gl';
  /** The marker class of the map in use. */
  Marker!: MarkerCtor;
  private labelLayers: string[] = [];
  private applying = false;
  /** The app's own camera animation (scene frames), for layers that act once the camera settles (see presentation/app-camera). */
  readonly appCamera = new AppCamera(
    f => requestAnimationFrame(f),
    () => performance.now(),
  );
  /** The selected direction's marching chevrons, on a canvas above the map; null with `?nochevoverlay` (the symbol layer draws them). */
  private chevOverlay: ChevronOverlay | null = null;
  /** Every write to our overlay sources goes through this: it drops writes that change nothing and hides an empty source's layers. */
  private sources: SourceWriter | null = null;
  /**
   * What the scene's context channels are built from (presentation/scene-channels.ts), as NativeMapHost keeps it: each write replaces the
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
  /** The context channels last drawn (null: none yet): `drawContext` redraws only the channels that changed. */
  private drawn: SceneChannels | null = null;
  /** The open place's selected side (the browser flows read it). */
  private get lastSel(): string | null {
    return this.scene.sides.selectedId;
  }
  private last = { stylized: 0, markers: 1, buildings: -1, labels: -1 };
  /** Basemap colour themes for the map and stop views. Set before init, or later through setThemes. */
  private themes: ViewThemes = { ...DEFAULT_THEMES };
  /** The base-style layer colours the themes set, found once in the loaded style, plus our zebra crossings. */
  private themeTargets: ThemeTarget[] = [];
  /** The themes the map's paint currently shows; null until the style has loaded and can take setPaintProperty. */
  private paintedThemes: ViewThemes | null = null;
  buses: BusLayer | null = null;
  signals: SignalLayer | null = null;
  labels!: LabelLayer;
  private peekMarker: AppMarker | null = null;
  private peekMarkerEl: HTMLDivElement | null = null;
  private locPts = new Map<string, [number, number]>();
  private interactive = true;
  private buildingLayer = 'building-3d';
  private routeMode = false;
  private routeApproximateGeometry = false;
  private routePointers = new Set<number>();
  private routeGestureMoving = false;
  onRouteContact: () => void = () => {};
  onRouteRelease: () => void = () => {};
  onEmptyMapTap: () => void = () => {};
  /** A tap waiting out a double tap, whose taps zoom the map: a finger's tap on anything, and in route view a tap beside the route. */
  private asideTap = singleTap();
  /** The kind of pointer that last touched down: a mouse's clicks act at once, a finger's wait (see `actOnTap`). */
  private lastPointer = 'mouse';
  /**
   * Run what a tap on the map asks for. A finger's tap first waits a moment for a second one (`TAP_WAIT_MS`): on a busy map the
   * first tap of a double tap (or of a double tap and drag, the one-finger zoom) nearly always lands on a stop, and must not open it.
   * A mouse double-click is rare and deliberate, so a click acts at once.
   */
  private actOnTap(e: MouseEvent, action: () => void) {
    if (this.lastPointer === 'mouse') action();
    else this.asideTap.tap(action, e);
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
  private lang: Lang = DEFAULT_LANG;
  /** The context and selected stops' dots over the bus canvas, and the route's pills (`drawRoutePills`). */
  private routeDotMarkers: AppMarker[] = [];
  private routePillMarkers: AppMarker[] = [];
  private routeDrawable = false;
  private routeFocusVisible = true;
  private routeFocus = new RouteFocus(
    lngLat => this.map.project(lngLat),
    () => this.isRouteGestureActive(),
    () => this.stops?.requestPlace(),
  );
  /** Controls drawn over the map, and the map area left visible: the route view's pills and chip keep to it. */
  setRouteChrome(chrome: { band: Rect; rects: Rect[] }) {
    this.routeFocus.setChrome(chrome);
  }
  /** What the route view draws over the map's stop labels: pills, stop dots, the next bus, its chip and the approach path. */
  routeOverlayObstacles(): { rects: Rect[]; segs: Seg[] } {
    const bus = this.buses?.labelObstacles();
    return { rects: [...this.routeFocus.obstacles(), ...(bus?.rects ?? [])], segs: bus?.segs ?? [] };
  }
  /** The locations the pills name. */
  routePillLids() {
    return this.routeFocus.lids();
  }
  stops: StopLayer | null = null;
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
   * (`drawContext`) and what it draws beside them (its own stop source, the side pins, the peek marker, the route's paint).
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
    // The ride's road ahead is main.ts's own layer on this map: kept in the inputs, not drawn here.
    if (w.rideAhead !== undefined) this.applyWrite({ rideAhead: w.rideAhead });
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
    this.stops?.setPlaces(this.places, this.weightOf);
    this.redrawContext();
  }

  /** Recolour the basemap for new map and stop view themes. Until the style has loaded it only records them: init builds the style in
   *  the latest themes and repaints once loaded if they changed in between. */
  setThemes(themes: ViewThemes) {
    this.themes = { ...themes };
    this.paintThemes();
  }
  private paintThemes() {
    const want = this.themes,
      had = this.paintedThemes;
    if (!had || (had.map === want.map && had.stop === want.stop) || !styleWritable(this.map)) return; // restoreAfterRebuild paints them
    const m = this.map;
    type Paint = Parameters<AppMap['setPaintProperty']>;
    const targets = this.themeTargets.filter(t => m.getLayer(t.id));
    // A new theme fades over PAINT_FADE, longer than the colours' standing THEME_COLOUR_STEP (which only blends the scene's steps).
    // MapLibre takes a property's transition when the next frame starts the change, so the fade is set for that frame and the standing
    // one put back after it; the running fade is kept (the value did not change again).
    for (const t of targets) {
      m.setPaintProperty(t.id, `${t.prop}-transition` as Paint[1], PAINT_FADE as Paint[2]);
      m.setPaintProperty(t.id, t.prop as Paint[1], themePaint(t, want) as Paint[2]);
    }
    this.restoreThemeTransitions();
    this.paintedThemes = { ...want };
  }

  /**
   * Puts the theme colours' standing transition (THEME_COLOUR_STEP) back once a frame has started the picker's fade. If MapLibre rebuilt
   * the style first (a restarted worker or a restored WebGL context: its snapshot carries the temporary fade), this waits on the map's
   * frames until the rebuilt style has loaded and fixes it there, so the long fade never stays.
   */
  private restoreThemeTransitions() {
    const m = this.map;
    const restore = () => {
      if (!styleWritable(m) || !m.isStyleLoaded()) {
        m.once('render', restore);
        return;
      }
      type Paint = Parameters<AppMap['setPaintProperty']>;
      for (const t of this.themeTargets)
        if (m.getLayer(t.id)) m.setPaintProperty(t.id, `${t.prop}-transition` as Paint[1], THEME_COLOUR_STEP as Paint[2]);
    };
    m.once('render', restore);
  }

  async init(container: string, places: readonly Place[], start: Camera, weightOf?: (p: Place) => number) {
    this.applyWrite({ places: { list: places, weight: weightOf } });
    this.places = this.scene.catalog.places;
    this.weightOf = this.scene.catalog.weightOf;
    const t0 = performance.now(),
      // Perf scenario builds draw the bundled style, never a copy kept from an earlier launch, so every run (and the native bound app,
      // which bundles the same file) draws the same layers.
      // Offline: no style refresh (a remote fetch is refused at once) and no kept copy, so it is always the bundled style.
      styleReady = loadBaseStyle(
        this.opts.offline ? sameOriginFetch : fetch,
        import.meta.env.VITE_PERF_SCENARIO || this.opts.offline ? null : undefined,
      ),
      glReady = import('./map-gl');
    // Defer kept-tile upkeep until the base source settles, with a cap measured from map initialization.
    this.launchGridDeadline = t0 + LAUNCH_TILE_CAP_MS;
    let finishLaunch!: () => void;
    const quiet = new Promise<void>(resolve => (finishLaunch = resolve));
    const launchTimeout = setTimeout(finishLaunch, LAUNCH_TILE_CAP_MS);
    const tileLoads = (this.tileLoads = perfOn() ? new TileLoadStats() : undefined);
    const loader = this.opts.offline ? null : makeTileLoader(new TileIndex(), openTileStore(), tileLoads, undefined, undefined, quiet);
    // Read the launch view's kept tiles now, while the style loads and before startup keeps this thread busy.
    const box = document.getElementById(container);
    loader?.prefetch(
      launchTiles(start.center, start.zoom, start.bearing ?? 0, box?.clientWidth || innerWidth, box?.clientHeight || innerHeight),
    );
    const builtThemes = { ...this.themes };
    const themed = themeStyle(await styleReady, builtThemes);
    const kept = useKeptTiles(themed, TILE_PROTOCOL);
    const style: any = useBundledIcons(this.opts.offline ? withoutRemoteSources(kept, location.origin) : kept, location.origin);
    const noMap = PERF_NO_MAP ? await import('../../ui/perf-nomap') : null;
    if (noMap) noMap.hideAllLayers(style);
    this.themeTargets = [...style.layers.map(themeTarget).filter((t: ThemeTarget | null): t is ThemeTarget => !!t), ZEBRA_TARGET];
    tlog('map: style ready', t0);
    this.labelLayers = style.layers.filter((l: any) => l.type === 'symbol').map((l: any) => l.id);
    this.buildingLayer = style.layers.find((l: any) => l.type === 'fill-extrusion')?.id ?? 'building-3d';
    const rideBaseline = rideMapBaseline(style);
    const gl = await glReady;
    this.Marker = gl.Marker;
    // Offline: every base tile is empty, so the map draws its background, our layers and nothing from the base source.
    gl.addProtocol(TILE_PROTOCOL, loader ? (params, abort) => loader(params.url, abort) : async () => ({ data: new ArrayBuffer(0) }));
    gl.addProtocol(GLYPH_PROTOCOL, async (params, abort) => {
      const src = glyphSource(params.url);
      if (!src) throw new Error(`not a glyph address: ${params.url}`);
      if (this.opts.offline && !sameOrigin(src)) return { data: new ArrayBuffer(0) };
      let r = await fetch(src, { signal: abort.signal });
      // a bundled file that is missing: the same range from OpenFreeMap, or nothing offline
      if (!r.ok && sameOrigin(src)) {
        if (this.opts.offline) return { data: new ArrayBuffer(0) };
        r = await fetch(glyphSource(params.url, { remote: true })!, { signal: abort.signal });
      }
      if (!r.ok) throw new Error(`glyphs ${src}: HTTP ${r.status}`);
      return { data: await r.arrayBuffer() };
    });
    const map = new gl.GlMap({
      container,
      style,
      center: start.center,
      zoom: start.zoom,
      pitch: start.pitch,
      bearing: start.bearing,
      maxPitch: 70,
      fadeDuration: FADE_MS,
      maxTileCacheZoomLevels: TILE_CACHE_ZOOM_LEVELS,
      attributionControl: { compact: true },
      canvasContextAttributes: { antialias: false },
      localIdeographFontFamily: '"PingFang TC","Noto Sans CJK TC",sans-serif',
    } as any);
    this.map = map as unknown as AppMap;
    if (noMap) this.noMap = noMap.stopMapDrawing(map);
    this.map.setMissingStyleImageResolver(this.blankImage);
    this.map.on('error', e =>
      console.error(`[tpbus] map error: ${String(e.error)}\n${e.error instanceof Error ? (e.error.stack ?? '') : ''}`),
    );
    if (tileLoads) {
      const map = this.map;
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
    this.rideMap = new RideMapProfile(this.map as unknown as RideMapTarget, rideBaseline, () => styleWritable(this.map));
    this.map.setVerticalFieldOfView(FOV_DEG);
    tlog('map: constructed', t0);
    // The interface can reveal the map while base tiles are still loading.
    await new Promise<void>(r => (this.map.isStyleLoaded() ? r() : this.map.once('style.load', () => r())));
    tlog('map: style loaded', t0);
    const m = this.map,
      cc = ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, palOf(i).c]), palOf(0).c] as any;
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
    this.installTileRetry(m);
    this.sources = new SourceWriter({
      writable: () => styleWritable(m),
      getSource: id => m.getSource<maplibregl.GeoJSONSource>(id),
      getLayer: id => m.getLayer(id),
      setLayoutProperty: (id, name, value) => m.setLayoutProperty(id, name, value),
    });
    m.addSource('arrows', { type: 'geojson', data: EMPTY });
    m.addSource('locs', { type: 'geojson', data: EMPTY });
    m.addSource('route', { type: 'geojson', data: EMPTY });
    m.addSource('route-approx', { type: 'geojson', data: EMPTY });
    m.addSource('route-casing', { type: 'geojson', data: EMPTY });
    m.addSource('route-stops', { type: 'geojson', data: EMPTY });
    m.addSource('islands', { type: 'geojson', data: EMPTY });
    m.addSource('zebra', { type: 'geojson', data: EMPTY });
    m.addSource('lanes', { type: 'geojson', data: EMPTY, lineMetrics: true });
    const wPx = (mtr: number) =>
      ['interpolate', ['linear'], ['zoom'], ...[14, 16, 17, 18, 19, 20, 22].flatMap(z => [z, metresToPx(mtr, z)])] as any;
    // Lanes are cut to a fixed length from the stop (the lanes channel's LANE_FADE_M) so the fade along travel reads the same everywhere. line-gradient can't read feature data, so one layer per direction colour.
    // Selected direction: pale wash + crisp edges in its deep colour + a solid boarding bay. Other directions: a thin greyed centre line only, so they never pile up in the junction.
    m.addSource('bays', { type: 'geojson', data: EMPTY });
    m.addSource('chevs', { type: 'geojson', data: EMPTY });
    const lane = { 'line-cap': 'butt', 'line-join': 'round' } as const;
    for (let k = 0; k < 5; k++)
      m.addLayer({
        id: `st-ghost${k}`,
        type: 'line',
        source: 'lanes',
        filter: ['all', ['==', ['get', 'ci'], k], ['!', ['get', 'sel']]],
        layout: lane,
        paint: { 'line-opacity': 0 },
      });
    for (let k = 0; k < 5; k++)
      m.addLayer({
        id: `st-lane${k}`,
        type: 'line',
        source: 'lanes',
        filter: ['all', ['==', ['get', 'ci'], k], ['get', 'sel']],
        layout: lane,
        paint: { 'line-opacity': 0 },
      });
    m.addLayer({ id: 'st-bay', type: 'line', source: 'bays', layout: lane, paint: { 'line-color': cc, 'line-opacity': 0 } });
    for (let k = 0; k < 5; k++)
      m.addLayer({
        id: `st-edge${k}`,
        type: 'line',
        source: 'lanes',
        filter: ['all', ['==', ['get', 'ci'], k], ['get', 'sel']],
        layout: lane,
        paint: { 'line-opacity': 0 },
      });
    // Chevrons: our own points every few metres along each lane (flat on the road, pointing the way the bus travels), fading with distance like the wash.
    // The selected direction's march on a canvas overlay (backends/gl-js/chevron-overlay.ts); these symbol layers draw the other directions, and all of them with `?nochevoverlay`.
    for (let k = 0; k < 5; k++) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 64;
      const g = cv.getContext('2d', { willReadFrequently: true })!;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      const path = () => {
        g.beginPath();
        g.moveTo(22, 14);
        g.lineTo(44, 32);
        g.lineTo(22, 50);
        g.stroke();
      };
      g.strokeStyle = 'rgba(255,255,255,0.75)';
      g.lineWidth = 11;
      path();
      g.strokeStyle = palOf(k).c;
      g.lineWidth = 7;
      path();
      m.addImage('chev' + k, g.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
    }
    m.addLayer({
      id: 'st-chev',
      type: 'symbol',
      source: 'chevs',
      filter: ['get', 'sel'],
      layout: {
        'icon-image': ['concat', 'chev', ['to-string', ['get', 'ci']]],
        'icon-rotate': ['get', 'rot'],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': 0 },
    });
    m.addLayer(
      {
        id: 'st-chev-dim',
        type: 'symbol',
        source: 'chevs',
        filter: ['!', ['get', 'sel']],
        layout: {
          'icon-image': ['concat', 'chev', ['to-string', ['get', 'ci']]],
          'icon-rotate': ['get', 'rot'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-opacity': 0 },
      },
      'st-lane0',
    ); // under the selected lane: it overpowers everything else
    // The lanes lie on the road, so a 3D building in front of one must cover it: draw the lane layers below the extrusions, in their order.
    if (m.getLayer(this.buildingLayer))
      for (const l of m.getStyle().layers)
        if (/^st-(ghost\d|chev-dim|lane\d|bay|edge\d|chev)$/.test(l.id)) m.moveLayer(l.id, this.buildingLayer);
    m.addLayer({
      id: 'zebra',
      type: 'line',
      source: 'zebra',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': themePaint(ZEBRA_TARGET, builtThemes) as NonNullable<maplibregl.LineLayerSpecification['paint']>['line-color'],
        'line-width': wPx(3.6),
        'line-dasharray': [0.25, 0.25],
        'line-opacity': 0,
      },
    });
    this.map.setPaintProperty('zebra', 'line-color-transition', THEME_COLOUR_STEP); // a theme colour like the base map's (core/theme.ts)
    this.paintedThemes = builtThemes; // every theme target exists now: catch up with a theme picked while the style loaded
    this.paintThemes();
    m.addLayer({
      id: 'isl-area',
      type: 'fill',
      source: 'islands',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'fill-color': ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, islandFill(palOf(i).c)]), islandFill(palOf(0).c)] as any,
        'fill-opacity': 0,
      },
    });
    m.addLayer({
      id: 'isl-edge',
      type: 'line',
      source: 'islands',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, islandKerb(palOf(i).c)]), islandKerb(palOf(0).c)] as any,
        'line-width': wPx(0.9),
        'line-opacity': 0,
      },
    }); // kerb in the direction's own deep colour: the pale island reads against the road and its wash
    m.addLayer({
      id: 'isl-shadow',
      type: 'line',
      source: 'islands',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, islandKerb(palOf(i).c)]), islandKerb(palOf(0).c)] as any,
        'line-width': wPx(6.2),
        'line-opacity': 0,
      },
    }); // kerb casing in the direction's deep colour
    m.addLayer({
      id: 'isl-top',
      type: 'line',
      source: 'islands',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, islandFill(palOf(i).c)]), islandFill(palOf(0).c)] as any,
        'line-width': wPx(4.8),
        'line-opacity': 0,
      },
    });
    m.addLayer({ id: 'st-arrow', type: 'fill', source: 'arrows', paint: { 'fill-color': cc, 'fill-opacity': 0 } });
    m.addLayer({
      id: 'st-pin',
      type: 'circle',
      source: 'locs',
      paint: {
        'circle-radius': ['case', ['get', 'sel'], 8, 5],
        'circle-color': cc,
        'circle-stroke-color': '#fff',
        'circle-stroke-width': 2,
        'circle-opacity': 0,
        'circle-stroke-opacity': 0,
      },
    });
    // For uncertain branches even the white casing must not bridge the dashes.
    const dirColour = ['match', ['get', 'dir'], 0, routeDirectionColour(0), 1, routeDirectionColour(1), routeDirectionColour(0)] as any;
    const ordinaryOpacity = ['step', ['zoom'], ['case', ['==', ['get', 'terminal'], 1], 1, 0], 13, 1] as any;
    m.addLayer({
      id: 'rt-casing',
      type: 'line',
      source: 'route-casing',
      filter: ['!=', ['get', 'branch'], 1],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': ['get', 'op'] },
    });
    m.addLayer({
      id: 'rt-line',
      type: 'line',
      source: 'route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': dirColour, 'line-width': 5, 'line-opacity': ['get', 'op'] },
    });
    m.addLayer({
      id: 'rt-line-approx',
      type: 'line',
      source: 'route-approx',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': dirColour, 'line-width': 5, 'line-dasharray': [0.5, 1.6], 'line-opacity': ['get', 'op'] },
    });
    // Still white chevrons along the solid route line, pointing the way the bus travels (each feature runs from one stop to the next).
    // Not on the dashed approximate stretches: the dashes already break the line. iOS draws the same (NativeRendererController `routeChev`).
    if (!m.hasImage('rt-chev')) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 24;
      const g = cv.getContext('2d')!;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.strokeStyle = '#ffffff';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(9.5, 7.5);
      g.lineTo(14, 12);
      g.lineTo(9.5, 16.5);
      g.stroke();
      m.addImage('rt-chev', g.getImageData(0, 0, 24, 24), { pixelRatio: 2 });
    }
    m.addLayer({
      id: 'rt-chev',
      type: 'symbol',
      source: 'route',
      minzoom: 14,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 72,
        'icon-image': 'rt-chev',
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': ['get', 'op'] },
    });
    m.addLayer({
      id: 'rt-stop',
      type: 'circle',
      source: 'route-stops',
      filter: ['all', ['==', ['get', 'ctx'], 0], ['==', ['get', 'sel'], 0], ['==', ['get', 'loop'], 0]],
      paint: {
        'circle-radius': 5,
        'circle-color': '#ffffff',
        'circle-stroke-color': dirColour,
        'circle-stroke-width': 2.5,
        'circle-opacity': ordinaryOpacity,
        'circle-stroke-opacity': ordinaryOpacity,
      },
    });
    m.addLayer({
      id: 'rt-context-halo',
      type: 'circle',
      source: 'route-stops',
      filter: ['all', ['==', ['get', 'ctx'], 1], ['==', ['get', 'sel'], 0]],
      paint: { 'circle-radius': 15, 'circle-color': dirColour, 'circle-opacity': 0.18 },
    });
    m.addLayer({
      id: 'rt-context',
      type: 'circle',
      source: 'route-stops',
      filter: ['all', ['==', ['get', 'ctx'], 1], ['==', ['get', 'sel'], 0], ['==', ['get', 'loop'], 0]],
      paint: { 'circle-radius': 8, 'circle-color': dirColour, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 },
    });
    m.addLayer({
      id: 'rt-selected-halo',
      type: 'circle',
      source: 'route-stops',
      filter: ['==', ['get', 'sel'], 1],
      paint: { 'circle-radius': 17, 'circle-color': '#c7703a', 'circle-opacity': 0.2 },
    });
    m.addLayer({
      id: 'rt-selected',
      type: 'circle',
      source: 'route-stops',
      filter: ['all', ['==', ['get', 'sel'], 1], ['==', ['get', 'loop'], 0]],
      paint: { 'circle-radius': 9, 'circle-color': '#c7703a', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 },
    });
    // A loop's start/end share one square, with the same direction and selection colours as the circles.
    const square = (id: string, radius: number, stroke: number, fill: string, border: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!,
        edge = (radius + stroke) * 2;
      ctx.fillStyle = border;
      ctx.fillRect(32 - edge, 32 - edge, edge * 2, edge * 2);
      ctx.fillStyle = fill;
      ctx.fillRect(32 - radius * 2, 32 - radius * 2, radius * 4, radius * 4);
      m.addImage(id, ctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
    };
    for (const d of [0, 1] as const) {
      square(`rt-loop-stop-${d}`, 5, 2.5, '#ffffff', routeDirectionColour(d));
      square(`rt-loop-ctx-${d}`, 8, 3, routeDirectionColour(d), '#ffffff');
    }
    square('rt-loop-selected', 9, 3, '#c7703a', '#ffffff');
    m.addLayer({
      id: 'rt-loop',
      type: 'symbol',
      source: 'route-stops',
      filter: ['==', ['get', 'loop'], 1],
      layout: {
        'icon-image': [
          'case',
          ['==', ['get', 'sel'], 1],
          'rt-loop-selected',
          ['concat', ['case', ['==', ['get', 'ctx'], 1], 'rt-loop-ctx-', 'rt-loop-stop-'], ['to-string', ['get', 'dir']]],
        ],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
    m.addLayer({
      id: 'rt-ride-destination',
      type: 'circle',
      source: 'route-stops',
      filter: ['==', ['get', 'rideDestination'], 1],
      paint: { 'circle-radius': 13, 'circle-opacity': 0, 'circle-stroke-color': '#81421e', 'circle-stroke-width': 3 },
    });
    // Invisible 44 px tap target at every zoom; visibility is gated in JS so hidden stops never paint a black disc.
    m.addLayer({
      id: 'rt-hit',
      type: 'circle',
      source: 'route-stops',
      paint: { 'circle-radius': 22, 'circle-color': '#000000', 'circle-opacity': 0, 'circle-stroke-width': 0 },
    });
    // The "you" view cone is a ground wedge in map space, so the map's own pitch, bearing and perspective foreshorten it. It goes just above the
    // base map's 3D buildings (they would otherwise hide it) and below the base map's symbols, so labels stay legible, and below every TPBUS overlay.
    m.addSource('you-cone', { type: 'geojson', data: EMPTY });
    m.addSource('you-acc', { type: 'geojson', data: EMPTY });
    const baseLayers = m.getStyle().layers;
    let lastExtrusion = -1;
    for (let i = 0; i < baseLayers.length; i++) if (baseLayers[i]!.type === 'fill-extrusion') lastExtrusion = i;
    m.addLayer(
      { id: 'you-cone', type: 'fill', source: 'you-cone', paint: { 'fill-color': '#2a7fff', 'fill-opacity': ['get', 'a'] as any } },
      baseLayers[lastExtrusion + 1]?.id,
    );
    m.addLayer(
      {
        id: 'you-acc',
        type: 'fill',
        source: 'you-acc',
        paint: { 'fill-color': '#2a7fff', 'fill-opacity': 0.1, 'fill-outline-color': '#2a7fff55' },
      },
      'you-cone',
    );
    // Each overlay source starts empty: hide its layers until it holds something (source-writer.ts says why).
    const order = m.getLayersOrder(),
      layersOf = (id: string) => order.filter(l => m.getLayer(l)?.source === id);
    for (const id of OVERLAYS) this.sources.track(id, layersOf(id));
    this.paintYouCone(); // a dot or heading set before the layer existed
    this.paintYouAccuracy();
    this.signals = new SignalLayer(m, this.blankImage, this.appCamera); // above the lane highlights and the base map; stop dots and labels (added later) sit above it
    this.buses = new BusLayer(m, 'sig-foot-s'); // the report dots paint BELOW the lights; the bus dots and labels live on the canvas, above the map
    {
      // Smart Follow countdown badges are drawn on the bus canvas (SignalLayer.setCountdownsOnCanvas)
      const sig = this.signals,
        buses = this.buses;
      buses.badges = { list: () => sig.canvasBadges, image: k => sig.badgeImage(k) };
      sig.onBadges = () => buses.badgesChanged();
    }
    this.buses.focusLayout = (bus, chip) => this.routeFocus.layout(bus, chip);
    this.buses.onObstaclesStale = () => this.stops?.requestPlace();
    tlog('map: overlay layers added', t0);
    this.stops = new StopLayer(m, 'bus-label', this.appCamera);
    this.stops.setPlaces(this.places, this.weightOf);
    this.stops.setLanguage(this.lang); // dots and a few labels: above the lights, below the bus labels
    tlog('map: stop layer ready', t0);
    this.labels = new LabelLayer(m, this.Marker);
    this.labels.onTap = (id, e) => this.actOnTap(e, () => this.onLocationTap(id));
    if (!perfFlag('nochevoverlay')) this.chevOverlay = new ChevronOverlay(m);
    this.redrawContext(); // what was written before the layers existed
    if (this.routeDrawable) {
      // a route written before the layers existed: as setRoute does once it is drawn
      this.applyRouteFocusVisibility();
      this.onRouteOverlayChange();
    }
    m.setGlobalStateProperty(STATE_KEY, 0); // plain map view until a stop is opened
    onStyleRebuilt(m, () => this.restoreAfterRebuild());
    const stHit = (pt: maplibregl.Point) => {
      // hidden (opacity 0) features are still returned by queryRenderedFeatures, so gate on the visible state, then pick the NEAREST side
      if (this.last.stylized < 0.5) return undefined;
      const hits = m.queryRenderedFeatures(
        [
          [pt.x - 22, pt.y - 22],
          [pt.x + 22, pt.y + 22],
        ],
        { layers: ['st-pin', 'st-arrow'] },
      );
      let best: { lid: string; d: number } | undefined;
      for (const h of hits) {
        const lid = h.properties?.lid as string | undefined,
          ll = lid ? this.locPts.get(lid) : undefined;
        if (!lid || !ll) continue;
        const q = projectTapPosition(m, ll),
          d = Math.hypot(q.x - pt.x, q.y - pt.y);
        if (!best || d < best.d) best = { lid, d };
      }
      return best ? { properties: { lid: best.lid } } : undefined;
    };
    const pickAt = (pt: maplibregl.Point, mode: 'exact' | 'near') =>
      pickStop(pt.x, pt.y, this.stops?.dotsAt(pt.x, pt.y, 24, this.last.markers < 0.5) ?? [], mode);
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
      const label = this.stops?.labelAt(point.x, point.y);
      if (label) return label;
      const near = pickAt(point, 'near');
      return near && near.kind !== 'choose' ? near : null;
    };
    const closest = (features: maplibregl.MapGeoJSONFeature[], point: maplibregl.Point) =>
      features
        .filter(f => f.geometry.type === 'Point')
        .map(f => {
          const p = projectTapPosition(m, (f.geometry as GeoJSON.Point).coordinates as [number, number]);
          return { f, distance: Math.hypot(p.x - point.x, p.y - point.y) };
        })
        .sort((a, b) => a.distance - b.distance)[0]?.f;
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
    window.addEventListener(
      'pointerdown',
      e => {
        this.lastPointer = e.pointerType;
        this.asideTap.cancel();
      },
      { capture: true, passive: true },
    );
    // Keep the second touch of a double tap for the map's zoom, in every view: iOS would otherwise run its own double-tap gesture on it,
    // and holding that touch still brings up the text-selection magnifier. MapLibre reads the touches itself, so double-tap zoom
    // and double-tap-and-drag zoom still work; only the browser's click for that second touch is dropped, and a double tap is a zoom.
    const doubleTouch = secondTapGuard();
    canvasContainer.addEventListener(
      'touchstart',
      e => {
        if (doubleTouch.start(e.touches, e.timeStamp) && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    canvasContainer.addEventListener(
      'touchend',
      e => {
        const t = e.changedTouches[0];
        if (t && !e.touches.length) doubleTouch.end(t, e.timeStamp);
      },
      { passive: true },
    );
    canvasContainer.addEventListener('touchcancel', () => doubleTouch.reset(), { passive: true });
    // A zoom by the rider's own hand (double or two-finger tap, pinch) means the tap before it was not asking to deselect.
    m.on('dblclick', () => this.asideTap.cancel());
    m.on('zoomstart', e => {
      if ((e as { originalEvent?: Event }).originalEvent) this.asideTap.cancel();
    });
    // What a tap away from the route's own stops (and, outside route view, any other tap) means.
    const tapAside = (point: maplibregl.Point) => {
      if (stopTap(point, 'exact')) return; // a stop dot's own body wins over a light pin behind it (in the stop view only the open route's stops are dots)
      const label = this.stops?.labelAt(point.x, point.y);
      if (label) {
        this.selectDot(label.lid, label.pid);
        return;
      } // a name's text can sit well away from its dot
      if (this.signals?.tap(point)) return;
      if (!stopTap(point, 'near')) {
        this.onEmptyTap();
        this.onEmptyMapTap();
      } // bare map: close any card or prompt
    };
    m.on('click', e => {
      this.asideTap.cancel(); // any later tap replaces a waiting one
      const side = stHit(e.point);
      if (side?.properties?.lid) {
        const lid = String(side.properties.lid);
        this.actOnTap(e.originalEvent, () => this.onLocationTap(lid));
        return;
      }
      const pill = this.routeMode ? this.routeFocus.pillAt(e.point) : null; // a pill paints on top, and may sit beside its stop
      if (pill) {
        this.actOnTap(e.originalEvent, () => this.onRouteStopTap(pill.occurrence, pill.lid));
        return;
      }
      // Route mode: the route's own hit layer owns taps, with hidden ordinary stops filtered out.
      const zoom = m.tapProjection?.zoom ?? m.getZoom();
      const rawHits = m.queryRenderedFeatures(
        [
          [e.point.x - 22, e.point.y - 22],
          [e.point.x + 22, e.point.y + 22],
        ],
        { layers: ['rt-hit'] },
      );
      // The hidden focus stops (the scene's channel: the context and selected stops while the focus is hidden, never the ride
      // destination, presentation/context-channels.ts) keep their hit areas as inert absorbers.
      const hidden = hiddenFocusKeys(this.drawn?.hiddenFocus ?? []),
        isHidden = (p: GeoJSON.GeoJsonProperties) =>
          !!p && hidden.has(routeStopKey(Number(p.dir) === 1 ? 1 : 0, Number(p.occ), String(p.loc)));
      const routeHits = rawHits
        // Filter hidden features before nearest-hit selection, so they cannot swallow a visible marker or label:
        // hidden ordinary stops stay gated below z13, and a suppressed focus band un-taps its context/selected
        // markers along with their paint (visible ordinary stops keep their hit target at z>=13).
        .filter(f => routeStopHitTestable(f.properties, zoom, true) && !isHidden(f.properties));
      const routeStop = closest(routeHits, e.point)?.properties;
      if (routeStop?.loc) {
        // A loop marker opens its own direction at its occurrence; any other stop that occurrence on the shown route (route-draw.ts).
        const tap = routeStopHitTap(routeStop, this.drawn?.route?.loops ?? new Set());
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
      if (rawHits.some(f => isHidden(f.properties))) return;
      // Native hit candidates stay in tap-time screen coordinates. GL JS still queries the live view after the wait.
      const delayedPoint = () => (m.tapProjection ? e.point : m.project(e.lngLat));
      if (!this.routeMode) {
        const stop = this.lastPointer === 'mouse' ? null : stopAt(e.point);
        if (stop) this.onPlaceWarm(stop.pid, stop.lid);
        this.actOnTap(e.originalEvent, () => {
          if (!this.routeMode) tapAside(this.lastPointer === 'mouse' ? e.point : delayedPoint());
        });
        return;
      }
      // Tapping away from an open card only puts it away. It is still the first tap of a possible double tap.
      if (this.onEmptyTap()) {
        this.asideTap.tap(() => {}, e.originalEvent);
        return;
      }
      this.asideTap.tap(() => {
        if (this.routeMode) tapAside(delayedPoint());
      }, e.originalEvent);
    });
    for (const l of ['rt-stop', 'rt-hit']) {
      m.on('mouseenter', l, () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', l, () => (m.getCanvas().style.cursor = ''));
    }
    m.on('mouseenter', 'stop-dot', () => (m.getCanvas().style.cursor = 'pointer'));
    m.on('mouseleave', 'stop-dot', () => (m.getCanvas().style.cursor = ''));
    m.on('zoom', () => this.paintYouCone()); // the cone is sized in pixels, so it follows zoom (writeCone skips unchanged wedges)
    // Gesture provenance comes from MapLibre's underlying input event, including inertial motion.
    // Marked from the start of the movement: a scene frame that runs before the first `move` would otherwise cancel a double-tap zoom.
    m.on('movestart', e => {
      if (this.routeMode && this.interactive && !this.applying && e.originalEvent) this.routeGestureMoving = true;
    });
    m.on('move', e => {
      if (this.routeMode && this.interactive && !this.applying && e.originalEvent) {
        this.routeGestureMoving = true;
        this.onRouteGestureMove(this.camera());
      }
    });
    m.on('moveend', () => {
      this.routeFocus.solve();
    }); // the bus layer may be paused: settle the pills on every finished move
    m.on('moveend', e => {
      if (!this.interactive || this.applying) return; // our own scene frames (jumpTo) never count as the user's camera
      this.routeGestureMoving = false;
      const callback = this.last.stylized > 0.5 ? this.onStopMove : this.onFreeMove;
      callback(this.camera(), !!e.originalEvent);
    });
    this.paintLanes();
    onTune(k => {
      if (k === 'unselDim' || k === 'chevSpacingM' || k === '*') this.drawLanes(this.drawn?.lanes ?? []);
      if (k === 'chevMarch' || k === '*') this.startMarch();
      if (k === 'islDim' || k === '*') this.drawIslands(this.drawn?.islands ?? []);
      this.paintLanes();
      if (k.startsWith('label') || k.startsWith('fade') || k === 'washWidth' || k === '*') this.labels.schedule(0, 'tuning');
    });
    return this;
  }
  /** Switch map place labels between source Chinese and English; data carries both fields. */
  private writeLanguage(lang: Lang) {
    this.lang = lang;
    if (this.signals) this.signals.lang = lang;
    this.stops?.setLanguage(lang);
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
    if (styleWritable(this.map)) this.paintLaneOpacity();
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
  /** Prepared lane pieces for drawing: cut to the fade length, with cumulative metres for chevron placement. */
  private laneDraw: LaneDraw[] = [];

  /** Build the context channels from the scene's inputs and draw what changed. */
  private redrawContext() {
    this.drawContext(this.channels.build(this.scene));
  }
  /**
   * Draw the scene's context channels (presentation/scene-channels.ts), as the native host draws them: the place stops channel's sides
   * as the stop layer's dot contexts, the lanes and bay, the islands, the crossings, the boarding-side pills and the route (its lines,
   * stops and pills: `drawRoute`). Each channel is redrawn only when it is a new object (the builders keep an unchanged channel's
   * identity). The next-bus line is the bus layer's own (drawn from the moving bus), and the ride's road ahead main.ts's. `ch` is built
   * from `this.scene`, whose open sides the stop layer's contexts also read.
   */
  private drawContext(ch: SceneChannels) {
    if (!this.stops) return; // before init: init draws the context once its layers exist
    const was = this.drawn;
    this.drawn = ch;
    if (ch.placeStops !== was?.placeStops) this.stops.setContext({ sides: placeStopStates(ch.placeStops, this.scene.sides) });
    if (ch.lanes !== was?.lanes) this.drawLanes(ch.lanes);
    if (ch.islands !== was?.islands) this.drawIslands(ch.islands);
    if (ch.crossings !== was?.crossings) this.sources?.write('zebra', crossingFeatures(ch.crossings));
    if (ch.callouts !== was?.callouts) {
      const pills = sidePills(ch.callouts);
      if (pills.length) this.labels.set(pills, this.lastSel);
      else this.labels.clear();
    }
    if (ch.route !== was?.route) this.drawRoute(ch);
    // The route's pills come from the callouts too: they change with the route and with the focus (hidden: the ride destination's only).
    if (ch.route && (ch.route !== was?.route || ch.callouts !== was?.callouts || ch.hiddenFocus !== was?.hiddenFocus))
      this.drawRoutePills(ch);
  }
  /** The lanes channel: the lanes, the bay, their chevrons, and the lanes and headings the pills keep clear of. */
  private drawLanes(lanes: SceneChannels['lanes']) {
    this.laneDraw = laneDraws(lanes);
    this.sources?.write('lanes', laneFeatures(this.laneDraw));
    // Boarding bay: buses stop with the pole at their front door, so the bay runs back along the approach ('in') and a few metres past the pole.
    this.sources?.write('bays', bayFeatures(lanes));
    this.setChevronPoints(0, !this.chevOverlay);
    this.chevOverlay?.setLanes(this.laneDraw.filter(d => d.sel));
    this.startMarch();
    // labels go on the building side of each stop: the right of its direction of travel
    this.labels?.setLanes(this.laneDraw.map(lane => ({ coords: lane.coords, dim: lane.sel ? 1 : tune.unselDim!, width: lane.w })));
    this.labels?.setHeadings(laneHeadings(this.laneSides(), this.scene.lanes));
  }
  /** "You are here" dot (decorative: nearby is announced through the hint). In memory only; null removes it. With a compass heading it grows a view cone (a map-space wedge). */
  private youMarker: AppMarker | null = null;
  private youPos: [number, number] | null = null;
  private youHeading: number | null = null;
  private coneKey = '';
  /** `accuracyM`: drawn as a pale ring of that radius (from 10 m up). `stale`: an old or saved fix, drawn as a grey dot until a fresh one. */
  setYou(lonLat: [number, number] | null, opts: { accuracyM?: number | null; stale?: boolean } = {}) {
    this.labels?.setAvoid(lonLat); // pills keep clear of the dot
    this.youPos = lonLat;
    this.youAccuracy = lonLat ? (opts.accuracyM ?? null) : null;
    this.paintYouAccuracy();
    if (!lonLat) {
      this.youMarker?.remove();
      this.youMarker = null;
      this.paintYouCone();
      return;
    }
    if (!this.youMarker) {
      const el = document.createElement('div');
      el.className = 'you';
      el.setAttribute('aria-hidden', 'true');
      el.style.zIndex = '5'; // above the stop pills
      el.innerHTML = '<div class="you-dot"></div>';
      this.youMarker = new this.Marker({ element: el, pitchAlignment: 'viewport', subpixelPositioning: true })
        .setLngLat(lonLat)
        .addTo(this.map);
    } else this.youMarker.setLngLat(lonLat);
    this.youMarker.getElement().classList.toggle('stale', !!opts.stale);
    this.paintYouCone();
  }
  private youAccuracy: number | null = null;
  private accKey = '';
  /** The accuracy ring: a circle in metres on the ground, so it scales with zoom by itself. */
  private paintYouAccuracy() {
    const src = this.map?.getSource('you-acc') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const pos = this.youPos,
      r = this.youAccuracy;
    const show = !!pos && r !== null && Number.isFinite(r) && r >= 10 && r <= 5000;
    const key = show ? `${pos![0]},${pos![1]},${Math.round(r!)}` : '';
    if (key === this.accKey) return;
    this.accKey = key;
    this.sources?.write('you-acc', show ? { type: 'FeatureCollection', features: [accuracyCircle(pos!, r!)] } : EMPTY);
  }
  /** Phone compass heading in degrees clockwise from north (null = unknown). */
  setHeading(deg: number | null) {
    this.youHeading = deg;
    this.paintYouCone();
  }
  /** Redraw the cone for the current dot, heading and zoom; no dot or no usable heading removes it. Skips the map's source update when the wedge is unchanged. */
  private paintYouCone() {
    const src = this.map.getSource('you-cone') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const pos = this.youPos,
      heading = this.youHeading;
    if (!pos || heading === null || !Number.isFinite(heading) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) {
      if (this.coneKey) {
        this.coneKey = '';
        this.sources?.write('you-cone', EMPTY);
      }
      return;
    }
    const len = coneLengthM(pos[1], this.map.getZoom()),
      key = `${pos[0]},${pos[1]},${heading},${Math.round(len * 10)}`;
    if (key === this.coneKey) return;
    this.coneKey = key;
    this.sources?.write('you-cone', { type: 'FeatureCollection', features: coneBands(pos, heading, len) });
  }
  /** The open place's sides (none: no place open), the selected one and their pill texts. */
  private writeSides(sides: SceneWrite['sides']) {
    const { locs, selectedId, labels } = sides;
    this.buses?.setSelected(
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
    if (this.laneStrength() !== strength && styleWritable(this.map)) this.paintLaneOpacity();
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
    this.sources?.write('arrows', { type: 'FeatureCollection', features: arrows });
    this.sources?.write('locs', { type: 'FeatureCollection', features: pts });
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
  /** The islands channel (mapped OSM bus platforms near the selected place; 4.5 m drawing width is exaggerated for legibility, like the roads; geometry is unmodified OSM): each platform in the colour of the side it serves; the selected side's full strength, the others `islDim`. */
  private drawIslands(islands: SceneChannels['islands']) {
    this.sources?.write('islands', islandFeatures(islands, tune.islDim!));
  }
  hasDrawableRoute() {
    return this.routeDrawable;
  }
  hasApproximateRouteGeometry() {
    return this.routeApproximateGeometry;
  }
  isRouteFocusVisible() {
    return this.routeFocusVisible;
  }
  /** Hide/re-show only context/selected markers and their name pills when no truthful map band exists. */
  private writeRouteFocusVisible(visible: boolean) {
    this.writeContext({ routeFocusVisible: visible }); // the pills and the absorbing stops (the callouts and hidden focus channels)
    if (this.routeFocusVisible === visible) return;
    this.routeFocusVisible = visible;
    this.applyRouteFocusVisibility();
  }
  private applyRouteFocusVisibility() {
    if (!this.map?.getLayer('rt-context')) return;
    const v = this.routeFocusVisible;
    // Not driven by the scene: these keep the fade they had before the style dropped its paint transition (core/theme.ts NO_TRANSITION).
    for (const id of ['rt-context-halo', 'rt-context', 'rt-selected-halo', 'rt-selected'])
      this.map.setPaintProperty(id, 'circle-opacity-transition', PAINT_FADE);
    this.map.setPaintProperty('rt-loop', 'icon-opacity-transition', PAINT_FADE);
    this.map.setPaintProperty('rt-context-halo', 'circle-opacity', v ? 0.18 : 0);
    this.map.setPaintProperty('rt-context', 'circle-opacity', v ? 1 : 0);
    this.map.setPaintProperty('rt-selected-halo', 'circle-opacity', v ? 0.2 : 0);
    this.map.setPaintProperty('rt-selected', 'circle-opacity', v ? 1 : 0);
    this.map.setPaintProperty(
      'rt-loop',
      'icon-opacity',
      // a hidden focus stop that is also the ride destination stays (the route stops channel: a destination only, pilled and tappable)
      v ? 1 : ['case', ['all', ['any', ['==', ['get', 'ctx'], 1], ['==', ['get', 'sel'], 1]], ['!=', ['get', 'rideDestination'], 1]], 0, 1],
    );
    // The pills follow the callouts (`drawRoutePills`): hidden with the focus, but for the ride destination's.
    for (const marker of this.routeDotMarkers) marker.getElement().style.display = v ? '' : 'none';
  }
  /** Clear every route source independently so one malformed source cannot leave stale line/markers behind. */
  private clearRouteOverlay() {
    this.routeDrawable = false;
    this.routeApproximateGeometry = false;
    this.routeFocusVisible = true;
    for (const id of ['route', 'route-approx', 'route-casing', 'route-stops']) {
      try {
        this.sources?.write(id, EMPTY);
      } catch (e) {
        console.warn(`[tpbus] route overlay clear skipped for ${id}:`, e);
      }
    }
    for (const marker of [...this.routeDotMarkers, ...this.routePillMarkers]) {
      try {
        marker.remove();
      } catch (e) {
        console.warn('[tpbus] route label clear skipped:', e);
      }
    }
    this.routeDotMarkers = [];
    this.routePillMarkers = [];
    this.routeFocus.clear();
  }
  /**
   * Occurrence-aware route overlay. The camera is owned by route mode; this hands the exact direction sequence, context occurrence and
   * selected occurrence to the route channels, which `drawRoute` draws. A missing/invalid sequence clears the overlay; fewer than two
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
      this.signals?.wantRoute(null);
    } else if (this.drawn?.route) this.applyRouteFocusVisibility();
    this.onRouteOverlayChange();
  }
  /** Clear the route overlay and the stop layer's route context, and forget the drawn route (the same input draws again). Never throws. */
  private dropRoute() {
    try {
      if (this.drawn) this.drawn = { ...this.drawn, route: null };
      // The inputs drop it too, as a route closed: the focus shows again in the channels as in this map's paint (`clearRouteOverlay`).
      this.applyWrite({ route: null });
      this.clearRouteOverlay();
      this.stops?.setContext({ route: null, routeTerminals: new Set(), pillLids: null }, false);
    } catch (e) {
      console.warn('[tpbus] route overlay clear failed:', e);
    }
  }
  /**
   * The route channel (presentation/scene-channels.ts) as the web map draws it (backends/gl-js/route-draw.ts): its lines, its stops, the stop
   * layer's route context, and the context and selected stops' dots over the bus canvas. Its pills: `drawRoutePills`.
   */
  private drawRoute(ch: SceneChannels) {
    if (!ch.route) {
      this.clearRouteOverlay();
      this.stops?.setContext({ route: null, routeTerminals: new Set(), pillLids: null }, false);
      return;
    }
    try {
      const d = routeDraw(ch.route);
      // Route mode paints the route's own stops (rt-*): the unified renderer hides exactly those dots
      // (no double-draw) while the surrounding city stops stay visible and tappable — the route's
      // place-prompt taps need them. The channel keeps owning dot visibility.
      this.stops?.setContext(d.stopContext, true);
      this.routeApproximateGeometry = d.approximate;
      this.sources?.write('route', d.line);
      this.sources?.write('route-approx', d.approx);
      this.sources?.write('route-casing', d.casing);
      this.sources?.write('route-stops', d.stops);
      this.routeDrawable = d.drawable;
      for (const marker of this.routeDotMarkers) marker.remove();
      // The live buses are a canvas above the map's own layers, so the rider's stops are repeated as DOM dots, which stack above it.
      this.routeDotMarkers = d.dots.map(dot => {
        const el = document.createElement('div');
        el.className = `rt-stop-top ${dot.role === 'selected' ? 'sel' : 'ctx'}${dot.sharedEnd ? ' loop' : ''}`;
        el.setAttribute('aria-hidden', 'true');
        el.style.setProperty('--p', dot.role === 'selected' ? SELECTED_STOP_HEX : routeDirectionColour(dot.direction));
        return new this.Marker({ element: el, anchor: 'center', subpixelPositioning: true }).setLngLat(dot.lngLat).addTo(this.map);
      });
    } catch (e) {
      // A drawing that failed half way must not leave an old line on screen as if it were current.
      console.warn('[tpbus] route overlay skipped:', e);
      this.dropRoute();
    }
  }
  /**
   * The route's pills, from the callouts channel (backends/gl-js/route-draw.ts `routePills`): the selected stop's and the ride destination's, as on
   * the native map. The stop layer leaves their names, and the hidden focus stops', to the route.
   */
  private drawRoutePills(ch: SceneChannels) {
    if (!ch.route || this.drawn?.route !== ch.route) return; // no route, or its drawing failed (`dropRoute`)
    try {
      const pills = routePills(ch.route, ch.callouts, ch.routeStops);
      this.stops?.setContext({ pillLids: routeNamedLids(pills, ch.hiddenFocus) });
      for (const marker of this.routePillMarkers) marker.remove();
      this.routePillMarkers = [];
      const focus: FocusPill[] = [];
      for (const label of pills) {
        const anchor = document.createElement('div'),
          pill = document.createElement('span');
        anchor.className = 'rt-pill-anchor';
        anchor.setAttribute('aria-hidden', 'true');
        pill.className = 'tag rt-pill sel';
        pill.dataset.occurrence = String(label.occurrence);
        pill.dataset.locationId = label.locationId;
        pill.dataset.role = label.role;
        pill.textContent = label.name;
        pill.style.setProperty('--p', SELECTED_STOP_HEX);
        anchor.appendChild(pill);
        this.routePillMarkers.push(
          new this.Marker({ element: anchor, anchor: 'center', subpixelPositioning: true }).setLngLat(label.lngLat).addTo(this.map),
        );
        focus.push({
          key: `${label.role}:${label.locationId}`,
          lid: label.locationId,
          occurrence: label.occurrence,
          lngLat: label.lngLat,
          el: pill,
          selected: true,
        });
      }
      this.routeFocus.setPills(focus); // measured while still displayed
      void document.fonts?.ready.then(() => this.routeFocus.measure());
    } catch (e) {
      console.warn('[tpbus] route pills skipped:', e);
      this.dropRoute();
    }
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
    if (!styleWritable(m)) {
      // MapLibre is rebuilding its style: restoreAfterRebuild paints this frame's channels. `last` follows them meanwhile, because it is
      // also read as which view the camera belongs to (a moveend in the stop view is not the free map's camera).
      Object.assign(this.last, { stylized: f.channels.stylized, markers: f.channels.markers, labels: f.channels.labels });
      return;
    }
    const ch = f.channels,
      L = this.last;
    if (ch.stylized !== L.stylized) {
      L.stylized = ch.stylized;
      m.setGlobalStateProperty(STATE_KEY, ch.stylized);
      m.setPaintProperty('isl-area', 'fill-opacity', ['*', ['get', 'dim'], ch.stylized]);
      m.setPaintProperty('zebra', 'line-opacity', 0.92 * ch.stylized);
      this.paintLaneOpacity();
      m.setPaintProperty('isl-shadow', 'line-opacity', ['*', ['get', 'dim'], 0.95 * ch.stylized]);
      m.setPaintProperty('isl-top', 'line-opacity', ['*', ['get', 'dim'], ch.stylized]);
      m.setPaintProperty('isl-edge', 'line-opacity', [
        '*',
        ['get', 'dim'],
        ch.stylized,
      ]); /* st-pin stays invisible: it is only a tap target; the lane highlight + arrow mark the stop */
      /* the big arrow is retired: st-arrow stays as an invisible tap target; chevrons on the lanes show direction */ this.labels.setStylized(
        ch.stylized,
      );
      this.startMarch();
    }
    if (ch.markers !== L.markers) {
      L.markers = ch.markers;
      if (this.peekMarkerEl) this.peekMarkerEl.style.opacity = String(ch.markers);
      this.stops?.setMarkers(ch.markers);
    }
    if (ch.labels !== L.labels) {
      L.labels = ch.labels;
      for (const id of this.labelLayers) {
        m.setPaintProperty(id, 'text-opacity', ch.labels);
        m.setPaintProperty(id, 'icon-opacity', ch.labels);
      }
    }
  }
  /** Reapply tunable lane and chevron styling when the tuning sliders change. */
  private paintLanes() {
    const m = this.map,
      { mid, tail } = fadeStops();
    if (!m.getLayer('st-lane0')) return;
    // a lane may carry its own width (metres): second-pass lanes on narrow service roads are drawn as wide as their road, not the fixed wash width
    const wLane = [
      'interpolate',
      ['linear'],
      ['zoom'],
      ...[14, 16, 17, 18, 19, 20, 22].flatMap(z => [z, ['*', ['coalesce', ['get', 'w'], tune.washWidth!], metresToPx(1, z)]]),
    ] as any;
    const e = tune.edgeWidth!,
      edgeW = ['interpolate', ['linear'], ['zoom'], 15, e * 0.5, 18, e, 20, e * 1.8] as any;
    for (let k = 0; k < 5; k++) {
      const c = palOf(k).c;
      const grad = (hex: string, scale = 1) => {
        const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(','),
          a = (o: number) => `rgba(${rgb},${Math.min(1, o * scale)})`;
        return [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0,
          a(tune.fadeStartA!),
          mid,
          a(tune.fadeMidA!),
          tail,
          a(tune.fadeTailA!),
          1,
          a(tune.fadeEndA!),
        ] as any;
      };
      m.setPaintProperty(`st-lane${k}`, 'line-gradient', grad(mix(c, '#fbfaf2', tune.washLighten!)));
      m.setPaintProperty(`st-lane${k}`, 'line-width', wLane);
      m.setPaintProperty(`st-lane${k}`, 'line-blur', tune.washBlur!);
      m.setPaintProperty(`st-edge${k}`, 'line-gradient', grad(c, 1.1));
      m.setPaintProperty(`st-edge${k}`, 'line-width', edgeW);
      m.setPaintProperty(`st-edge${k}`, 'line-gap-width', wLane);
      m.setPaintProperty(`st-ghost${k}`, 'line-gradient', grad(mix(c, '#7d8f89', 0.55)));
      m.setPaintProperty(`st-ghost${k}`, 'line-width', ['interpolate', ['linear'], ['zoom'], 15, 1.2, 18, 2.4, 20, 4]);
    }
    m.setPaintProperty('st-bay', 'line-width', [
      'interpolate',
      ['linear'],
      ['zoom'],
      ...[14, 16, 17, 18, 19, 20, 22].flatMap(z => [z, ['*', ['coalesce', ['get', 'w'], tune.washWidth!], 0.62 * metresToPx(1, z)]]),
    ] as any); // narrow second-pass roads carry their own width
    for (const id of ['st-chev', 'st-chev-dim'])
      m.setLayoutProperty(id, 'icon-size', [
        'interpolate',
        ['linear'],
        ['zoom'],
        15,
        0.35 * tune.chevSize!,
        17,
        0.55 * tune.chevSize!,
        19,
        1.1 * tune.chevSize!,
      ]);
    this.paintLaneOpacity();
  }
  /** Opacity channels: fade in with the stylized view; weaker when zoomed out, where the unselected directions drop out entirely. */
  private paintLaneOpacity() {
    const m = this.map,
      st = this.laneStrength(),
      low = tune.lowZoomStrength!,
      byZoom = (o: number) => ['interpolate', ['linear'], ['zoom'], 15, o * low, 19, o] as any;
    for (let k = 0; k < 5; k++) {
      m.setPaintProperty(`st-lane${k}`, 'line-opacity', byZoom(tune.washOpacity! * st));
      m.setPaintProperty(`st-edge${k}`, 'line-opacity', byZoom(tune.edgeOpacity! * st));
      m.setPaintProperty(`st-ghost${k}`, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16.5, tune.unselDim! * st]);
    }
    m.setPaintProperty('st-bay', 'line-opacity', byZoom(tune.bayOpacity! * st));
    const o = tune.chevOpacity! * st;
    m.setPaintProperty('st-chev', 'icon-opacity', [
      'interpolate',
      ['linear'],
      ['zoom'],
      15,
      ['*', ['get', 'f'], o * low],
      19,
      ['*', ['get', 'f'], o],
    ]);
    m.setPaintProperty('st-chev-dim', 'icon-opacity', [
      'interpolate',
      ['linear'],
      ['zoom'],
      15.5,
      0,
      16.5,
      ['*', ['get', 'f'], o * tune.unselDim! * 0.4],
    ]);
    this.chevOverlay?.setStyle({ spacing: tune.chevSpacingM!, fadeLen: LANE_FADE_M, size: tune.chevSize!, opacity: o, low });
  }
  /** Move the selected direction's chevrons `phase` metres along travel: a canvas redraw, or (with `?nochevoverlay`) a new set of points. */
  private placeChevrons(phase = 0) {
    if (this.chevOverlay) this.chevOverlay.setPhase(phase);
    else this.setChevronPoints(phase, true);
  }
  /**
   * Chevron points for the symbol layers, every `chevSpacingM` along each lane; `f` fades them towards the lane's far end. The selected
   * direction's are included (shifted by `phase` metres along travel) only when the canvas overlay is off; the others never move, so with
   * the overlay this runs only when the lanes change.
   */
  private setChevronPoints(phase: number, withSelected: boolean) {
    const D = Math.max(1, tune.chevSpacingM!),
      slots = new Float32Array(512),
      fs: GeoJSON.Feature[] = [];
    for (const d of this.laneDraw) {
      if (d.sel && !withSelected) continue;
      const n = chevronSlots(d.cum[d.cum.length - 1]!, D, phase, d.k, d.sel, LANE_FADE_M, slots);
      for (let i = 0; i < n; i++) {
        const a = pointAlong(d.coords, d.cum, slots[2 * i]!);
        if (!a) continue;
        fs.push({
          type: 'Feature',
          properties: { ci: d.ci, sel: d.sel, rot: (d.k === 'out' ? a.deg : a.deg + 180) - 90, f: slots[2 * i + 1]! },
          geometry: { type: 'Point', coordinates: a.p },
        });
      }
    }
    this.sources?.write('chevs', { type: 'FeatureCollection', features: fs });
  }
  /** Slowly march the selected direction's chevrons (MARCH_MS: ~20 fps canvas redraws, only while the stop view shows a selected lane; never under reduced motion). */
  private marching = false;
  private marchPaused = false;
  /** Freeze the chevron march while the sheet is being dragged or settling (with `?nochevoverlay` each step is a `setData` and a map repaint). */
  setMarchPaused(v: boolean) {
    this.marchPaused = v;
  }
  private startMarch() {
    if (this.marching) return;
    this.marching = true;
    const noMarch = perfFlag('nomarch');
    let phase = 0,
      prev = performance.now();
    const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // A step every MARCH_MS on a timer, drawn in the display frame after it: not a display-frame loop, which would keep WebKit's
    // rendering cycle running at 60 Hz to draw at 20 (iOS: most of the stop view's idle CPU).
    const next = () => setTimeout(() => requestAnimationFrame(tick), MARCH_MS);
    const tick = (now: number) => {
      const speed = noMarch ? 0 : tune.chevMarch!;
      if (speed <= 0 || reduced() || this.laneStrength() < 0.5 || !this.laneDraw.some(d => d.sel)) {
        this.marching = false;
        this.placeChevrons(0);
        return;
      }
      if (this.marchPaused) {
        prev = now;
        next();
        return;
      } // keep the loop alive, advance nothing
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;
      phase += dt * marchMetresPerSecond(speed, this.map.getZoom()); // the same speed on screen at any zoom
      this.placeChevrons(phase);
      next();
    };
    requestAnimationFrame(tick);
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
    this.sources?.hide(layerIds, on);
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
    return this.map.getLayer(this.buildingLayer) ? this.buildingLayer : undefined;
  }
  /** The ride profile's map side (backends/gl-js/ride-map-profile.ts); null until the map is built. */
  private rideMap: RideMapProfile | null = null;
  /**
   * The follow-a-bus ride's profile (core/ride-power.ts), or null when the ride ends: the map side (flat buildings, tile level of detail,
   * pixel ratio, hidden symbols; restored after a style rebuild) and the signals' countdowns.
   */
  setRideProfile(p: RideProfile | null) {
    this.rideMap?.set(p);
    this.signals?.setCountdownsOnCanvas(!!p);
  }
  setRouteMode(on: boolean) {
    if (on === this.routeMode) return;
    this.routeMode = on;
    this.scene = { ...this.scene, routeMode: on };
    this.redrawContext(); // no boarding-side pills and no home highlights in the route view
    this.signals?.setRouteContext(on);
    this.asideTap.cancel();
    if (on) {
      // Gestures are switched on by SceneController through the camera director as it enters route mode, right after this.
      this.map.touchPitch.disable();
    } else {
      this.routePointers.clear();
      this.routeGestureMoving = false;
      if (this.interactive) this.map.touchPitch.enable();
    }
  }
  /**
   * Toggle map gestures only when crossing the threshold, not per frame. The GL camera port's interactivity (backends/gl-js/gl-camera-port, step
   * 3.5d): only the camera director calls it, through the port.
   */
  setInteractive(on: boolean) {
    if (on === this.interactive) return;
    this.interactive = on;
    const m = this.map;
    for (const h of [m.dragPan, m.scrollZoom, m.touchZoomRotate, m.doubleClickZoom, m.dragRotate, m.keyboard] as any[])
      on ? h.enable() : h.disable();
    if (on && !this.routeMode) m.touchPitch.enable();
    else m.touchPitch.disable();
  }
  /**
   * The GL camera port's ride gesture policy (backends/gl-js/gl-camera-port, step 3.5e; moved from features/follow): only the camera director calls
   * it, through the port. While riding, pinch and wheel zoom around the camera's centre (the bus), so a zoom alone never moves the bus off
   * its place, and the map does not rotate. A handler `setInteractive` has switched off (a non-interactive mode) stays off: the zoom
   * handlers are skipped, touch rotation's flag is cleared without enabling it (MapLibre's `enableRotation` waits for its zoom handler),
   * and mouse rotation waits for `setInteractive(true)`, which enables it. (Before step 3.5e the ride's end enabled mouse rotation even
   * on a non-interactive map; not reached, since a ride ends on the route screen, which is interactive, or on leaving it.)
   */
  setRideGestures(on: boolean) {
    const m = this.map;
    for (const h of [m.scrollZoom, m.touchZoomRotate]) {
      if (!h.isEnabled()) continue;
      h.disable();
      h.enable(on ? { around: 'center' } : undefined);
    }
    if (on) {
      m.dragRotate.disable();
      m.touchZoomRotate.disableRotation();
    } else {
      if (this.interactive) m.dragRotate.enable();
      m.touchZoomRotate.enableRotation();
    }
  }
  /** Missing-image resolver for icons OpenFreeMap's style names but its icon sheet lacks: a transparent pixel. */
  private blankImage = (id: string) => {
    if (!this.map.hasImage(id)) this.map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
  };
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

  /** Asks the map again for base tiles whose download failed. MapLibre marks such a tile `errored` and, while it stays in view, never
   *  requests it again (TileManager._addTile returns the tile it holds; the window's `online` event only re-runs its update), so a blank
   *  would stay until the tile is panned away. When and how often is `planTileRetry`'s call; which tiles is read live from the map at
   *  each step, not tracked from events. */
  private installTileRetry(m: AppMap) {
    let attempt = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const plan = (ev: RetryEvent) => {
      const p = planTileRetry(ev, {
        attempt,
        failed: failedBaseTiles(m),
        pending: timer !== undefined,
        online: navigator.onLine !== false,
        visible: document.visibilityState !== 'hidden',
      });
      attempt = p.attempt;
      if (p.at === 'keep') return;
      clearTimeout(timer);
      timer = undefined;
      if (p.at === 'now') retry();
      else if (p.at !== 'none') timer = setTimeout(retry, p.at);
    };
    const retry = () => {
      timer = undefined;
      reloadFailedBaseTiles(m);
      plan('retried');
    };
    m.on('error', ev => {
      const e = ev as { sourceId?: string; tile?: unknown }; // a failed tile's error names no coord
      if (e.sourceId === 'openmaptiles' && e.tile) plan('failed');
    });
    window.addEventListener('online', () => plan('online'));
    window.addEventListener('offline', () => plan('offline'));
    document.addEventListener('visibilitychange', () => plan(document.visibilityState === 'hidden' ? 'background' : 'foreground'));
  }
  /** Launch timings of the base map's tiles, for the perf log. */
  tileSummary() {
    return this.tileLoads?.summary();
  }
  private baseSourceSettled() {
    const m = this.map;
    return styleWritable(m) && (!m.getSource('openmaptiles') || m.isSourceLoaded('openmaptiles'));
  }

  /** Resolves on a frame where the base source has settled, including failures, or after the grace period. */
  whenBaseShown(graceMs = 300) {
    return new Promise<boolean>(resolve => {
      const m = this.map;
      let done = false;
      const finish = (settled: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        m.off('render', check);
        resolve(settled);
      };
      const check = () => {
        if (this.baseSourceSettled()) finish(true);
      };
      const timeout = setTimeout(() => finish(false), graceMs);
      m.on('render', check);
      m.triggerRepaint();
    });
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
   * The rebuilt style has our sources, layers (with the paint set at runtime) and images as they were when it was lost, but none of the
   * global or feature state, and writes made meanwhile went nowhere. Write everything this adapter and its layers keep again, so the
   * next scene frame finds the map as its shadow copies (`last`, the layers' own) say it is.
   */
  private restoreAfterRebuild() {
    const m = this.map;
    this.sources?.afterRebuild(); // our overlay sources: what was written while the style was gone, and their layers' visibility
    this.coneKey = this.accKey = '';
    this.paintYouCone();
    this.paintYouAccuracy();
    const L = this.last;
    this.last = { stylized: NaN, markers: NaN, buildings: L.buildings, labels: NaN }; // differs from every channel: apply writes them all
    if (this.lastFrame) {
      this.channelsOnly = true;
      try {
        this.apply(this.lastFrame);
      } finally {
        this.channelsOnly = false;
      }
    } else {
      this.last = L;
      m.setGlobalStateProperty(STATE_KEY, L.stylized);
    }
    this.paintThemes();
    if (this.routeDrawable) this.applyRouteFocusVisibility(); // shown or hidden while the style was gone (setRoute paints a new route)
    this.stops?.restoreMapState();
    this.signals?.restoreMapState();
    this.buses?.restoreMapState();
    this.dismissLaunchGrid();
    this.rideMap?.restored(); // the snapshot may hold either profile's values: write the wanted one in full
  }
}

interface MapLibreTile {
  state: string;
  actor?: unknown;
}
/** The failed-tile retry uses MapLibre 6.19 internals: Style.tileManagers, TileManager._inViewTiles and TileManager._reloadTile.
 *  Check these on a MapLibre upgrade. */
interface MapLibreTileManager {
  _inViewTiles: { getAllIds(): string[]; getTileById(id: string): MapLibreTile | undefined };
  _reloadTile(id: string, state: string): Promise<void>;
}
const baseTiles = (m: AppMap) =>
  ((m as unknown as { style?: unknown }).style as unknown as { tileManagers?: Record<string, MapLibreTileManager> } | null)?.tileManagers
    ?.openmaptiles;
/** Base tiles sent again by reloadFailedBaseTiles, while that load runs. */
const retrying = new WeakSet<MapLibreTile>();
/** Base map tiles in view whose download failed, counting those being retried: a retry under way is not a recovery, and the wait
 *  before the next must keep growing while tiles keep failing. None while the map has no style (e.g. while it rebuilds one). */
function failedBaseTiles(m: AppMap) {
  const tm = baseTiles(m);
  let n = 0;
  if (tm)
    for (const id of tm._inViewTiles.getAllIds()) {
      const t = tm._inViewTiles.getTileById(id);
      if (t && (t.state === 'errored' || (t.state === 'loading' && retrying.has(t)))) n++;
    }
  return n;
}
/** Requests every failed base tile in view again, as a first load: state `loading` and no worker yet, so VectorTileSource.loadTile (dev
 *  build ~line 33132) sends a fresh load. Not map.refreshTiles: with tile ids it reloads as `expired`, which counts as having data
 *  (Tile.hasData), so a tile that leaves the view can be cached and come back failed with no event. Without ids it reloads as
 *  `loading` with the old worker kept, which loadTile takes for a load already under way and waits on forever.
 *  Leaving the view aborts and unloads a first load. Over-zoomed tiles cut from one z14 tile each send their own request. */
function reloadFailedBaseTiles(m: AppMap) {
  const tm = baseTiles(m);
  if (!tm) return;
  for (const id of tm._inViewTiles.getAllIds()) {
    const t = tm._inViewTiles.getTileById(id);
    if (t?.state !== 'errored') continue;
    delete t.actor;
    retrying.add(t);
    void tm._reloadTile(id, 'loading').finally(() => retrying.delete(t));
  }
}
/** A ground circle of `r` metres around `[lon, lat]`. */
function accuracyCircle([lon, lat]: [number, number], r: number): GeoJSON.Feature {
  const n = 48,
    mLat = 111320,
    mLon = 111320 * Math.cos((lat * Math.PI) / 180),
    ring: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    ring.push([lon + (r * Math.sin(a)) / mLon, lat + (r * Math.cos(a)) / mLat]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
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
/** Island colours: a pale tint of the direction's own colour (raised kerb-stone look) with a kerb in its deep colour, so it belongs to its lane yet reads clearly on the grey road. */
const islandFill = (hex: string) => mix(hex, '#fbfaf2', 0.62);
const islandKerb = (hex: string) => mix(hex, '#0b1f19', 0.12);
function mix(a: string, b: string, t: number) {
  const f = (s: string) => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const A = f(a),
    B = f(b);
  return (
    '#' +
    A.map((v, i) =>
      Math.round(v + (B[i]! - v) * t)
        .toString(16)
        .padStart(2, '0'),
    ).join('')
  );
}

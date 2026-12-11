// The map backend, chosen and built here only (step 3.6c; was renderers/map-kind.ts and renderers/native-availability.ts):
//  - `native`: the installed TPBusRenderer (iOS; Android only in builds with VITE_ANDROID_NATIVE_RENDERER=1) behind RendererMapHost,
//    with no maplibre-gl loaded;
//  - `gl`: GlJsRenderer over MapLibre (backends/gl-js/gl-map-driver.ts) behind the same host: web and Android since step 3.6d. It draws
//    the scene with the GL drawing (backends/gl-js/gl-scene.ts, step 3.6b): its buses from the scene's tracks, as native (#617), and its
//    signal layer as its own (owner decision 2026-12-08). MapAdapter, the GL JS map before it, was deleted in step 3.7.
// The default: native where a native renderer is installed, else gl (also on a page reloaded after the native renderer failed). `?map=`,
// then the Debug tab's choice (local storage), then VITE_MAP_BACKEND pick another; a perf build forcing GL JS (VITE_PERF_MAP `gl` or
// `none`: perf-ios, and ui/perf-nomap, which `glMapHost` applies) runs gl. `native` asked for where none is installed runs the default.
import { Capacitor } from '@capacitor/core';
import type { Camera } from '../core/scene';
import type { Place } from '../core/types';
import type { ViewThemes } from '../core/theme';
import { realNow } from '../perf-clock';
import { installRenderProbe, perfFlag, perfOn, tlog } from '../perf';
import { TileLoadStats, type TileSummary } from '../data/tile-cache';
import { RendererMapHost, type HostRenderer, type RecoveryPolicy } from '../renderer-host/renderer-map-host';
import { NativeAndroidRenderer } from '../renderers/native-android-renderer';
import { NativeIOSRenderer } from '../renderers/native-ios-renderer';
import { GlJsRenderer } from '../renderers/gl-js-renderer';
import { effectiveLabelsAvoidBusPaths, onNativeExperimentsChange } from '../renderers/native-experiments';
import { LAUNCH_TILE_CAP_MS, installTileRetry, prepareBaseMap } from '../backends/gl-js/base-map';
import { MapLibreDriver, baseSettled, createGlMap } from '../backends/gl-js/gl-map-driver';
import { LaunchGrid } from '../backends/gl-js/launch-grid';
import { GlScene, blankImageResolver } from '../backends/gl-js/gl-scene';
import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';
import type { NoMap } from '../ui/perf-nomap';
import { GlSceneFeed } from '../backends/gl-js/gl-scene-feed';
import { DEFAULT_LANG } from '../core/i18n';
import { styleWritable } from '../backends/gl-js/map-rebuild';

export type MapKind = 'native' | 'gl';
export const MAP_KINDS: readonly MapKind[] = ['native', 'gl'];
/** Where the choice came from (the Debug tab shows it). */
export type MapKindSource = 'url' | 'storage' | 'env' | 'perf' | 'recovery' | 'default';

/** The Debug tab's choice, kept across launches (dev and VITE_DEBUG builds). */
export const MAP_KIND_KEY = 'tpbus.debug.map';
const MAP_RECOVERY_KEY = 'tpbus.nativeRenderer.recovery';

/** What the choice reads, every input as given (`chooseMapKind` validates them). */
export interface MapKindInputs {
  /** `?map=` */
  url: string | null;
  /** The Debug tab's choice (`MAP_KIND_KEY`). */
  stored: string | null;
  /** VITE_MAP_BACKEND */
  env: string | undefined;
  /** VITE_PERF_MAP: `gl` or `none` force GL JS (`none`: with ui/perf-nomap). */
  perfMap: string | undefined;
  /** A native TPBusRenderer is installed and enabled for this platform. */
  nativeAvailable: boolean;
  /** This page was reloaded with the web map after the native renderer failed (`reloadWithWebMap`). */
  recovering: boolean;
}

const asKind = (v: string | null | undefined): MapKind | null => (MAP_KINDS as readonly string[]).find(k => k === v) as MapKind | null;

export function chooseMapKind(i: MapKindInputs): { kind: MapKind; source: MapKindSource } {
  if (i.perfMap === 'gl' || i.perfMap === 'none') return { kind: 'gl', source: 'perf' };
  const fallback: MapKind = i.nativeAvailable && !i.recovering ? 'native' : 'gl';
  for (const [v, source] of [
    [i.url, 'url'],
    [i.stored, 'storage'],
    [i.env, 'env'],
  ] as const) {
    const kind = asKind(v);
    if (!kind) continue;
    // A native renderer that is not installed, or failed this session, cannot run.
    if (kind === 'native' && fallback !== 'native') return { kind: fallback, source: i.nativeAvailable ? 'recovery' : 'default' };
    return { kind, source };
  }
  return { kind: fallback, source: i.nativeAvailable && i.recovering ? 'recovery' : 'default' };
}

const debugBuild = () => import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1';

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null; // storage unavailable
  }
}

/** The page's choice: `?map=` and the Debug tab's only in dev and VITE_DEBUG builds, so a release ignores them. */
export function pageMapKind(): { kind: MapKind; source: MapKindSource } {
  let nativeAvailable: boolean;
  try {
    nativeAvailable = isNativeIOSRendererAvailable() || isNativeAndroidRendererAvailable();
  } catch {
    nativeAvailable = false;
  }
  return chooseMapKind({
    url: debugBuild() ? new URLSearchParams(location.search).get('map') : null,
    stored: debugBuild() ? storedMapKind() : null,
    env: import.meta.env.VITE_MAP_BACKEND,
    perfMap: import.meta.env.VITE_PERF_MAP,
    nativeAvailable,
    recovering: !!read(() => sessionStorage, MAP_RECOVERY_KEY),
  });
}

/** The Debug tab's kept choice, as stored. */
export function storedMapKind(): string | null {
  return read(() => localStorage, MAP_KIND_KEY);
}

/** The Debug tab: keep a choice for the next launches (null: the default again). Applies on reload. */
export function storeMapKind(kind: MapKind | null): void {
  try {
    if (kind) localStorage.setItem(MAP_KIND_KEY, kind);
    else localStorage.removeItem(MAP_KIND_KEY);
  } catch {
    // storage unavailable: nothing kept
  }
}

/** Keep the current URL and let a fresh page wire up the fallback map once. */
export function reloadWithWebMap(): boolean {
  try {
    if (sessionStorage.getItem(MAP_RECOVERY_KEY)) return false;
    sessionStorage.setItem(MAP_RECOVERY_KEY, '1');
  } catch {
    return false;
  }
  location.reload();
  return true;
}

export function isNativeIOSRendererAvailable(): boolean {
  try {
    return Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TPBusRenderer');
  } catch {
    return false;
  }
}

export function isNativeAndroidRendererAvailable(): boolean {
  // Keep shipping Android on GL JS until device and store gates are signed off.
  try {
    return (
      import.meta.env.VITE_ANDROID_NATIVE_RENDERER === '1' &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('TPBusRenderer')
    );
  } catch {
    return false;
  }
}

/** The Debug tab's labels-avoid-bus-paths experiment, read only in dev and VITE_DEBUG builds (a saved value must not reach a release). */
const LABELS_AVOID = {
  mode: () => (debugBuild() ? effectiveLabelsAvoidBusPaths() : 'off'),
  onChange: onNativeExperimentsChange,
};

/**
 * Whether a tap on a signal head opens its card: debug builds only (contract §7, the `signal` hit target is debug-only), with the switch
 * the GL map's signal layer reads (the `debugsignals` perf flag, or `?fixture`).
 */
export function signalCardsShown(): boolean {
  return (
    (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') &&
    (perfFlag('debugsignals') || new URLSearchParams(location.search).has('fixture'))
  );
}

/** The native host with a tapped signal head opening its card (bootstrap.ts binds the card to `signals.onPick`), where cards are shown. */
export function withSignalCards(host: RendererMapHost, shown = signalCardsShown()): RendererMapHost {
  if (shown) host.onSignalTap = id => host.signals?.open(id);
  return host;
}

/**
 * The native host: the platform's TPBusRenderer (`renderer`, else one `makeRenderer` makes), replaced twice at most after a failure;
 * native Android then reloads the page with the web map, as it does when the renderer cannot start.
 */
export function nativeMapHost(
  renderer?: HostRenderer,
  makeRenderer: () => HostRenderer = () => (isNativeAndroidRendererAvailable() ? new NativeAndroidRenderer() : new NativeIOSRenderer()),
): RendererMapHost {
  const android = isNativeAndroidRendererAvailable();
  const host = new RendererMapHost({
    kind: 'native',
    renderer: renderer ?? makeRenderer(), // made at once, as before the GL host made its renderer at init
    makeRenderer,
    recovery: { maxReplacements: 2, fallBack: () => android && reloadWithWebMap() },
    pageClass: 'native-map',
    labelsAvoidBusPaths: LABELS_AVOID,
    deviceNow: realNow,
    dev: import.meta.env.DEV,
  });
  return withSignalCards(host);
}

/** A GL failure has no replacement: a new renderer needs a new map (the host logs it). */
const GL_RECOVERY: RecoveryPolicy = { maxReplacements: 0, fallBack: () => false };

/** Perf scenario builds with `VITE_PERF_MAP=none` (ui/perf-nomap): the map draws nothing. A build-time constant: false in every other build. */
const PERF_NO_MAP = !!import.meta.env.VITE_PERF_SCENARIO && import.meta.env.VITE_PERF_MAP === 'none';

/**
 * The GL JS backend's own objects, for the dev diagnostics (`__tpbus.diagnostics.gl()`, app/gl-diagnostics.ts) and the perf build only:
 * the MapLibre map, the drawing (GlScene: its stop, label, bus and signal layers), the launch's tile timings (perf builds) and, with the
 * map switched off (`VITE_PERF_MAP=none`), its WebGL call count. Each is undefined or null until `init` has built the map.
 */
export interface GlBackend {
  map(): MapLibreMap | undefined;
  scene(): GlScene | null;
  /** Launch timings of the base map's tiles (perf builds), else null. */
  tileSummary(): TileSummary | null;
  /** `VITE_PERF_MAP=none`: the WebGL calls made since the map was switched off. */
  glCalls(): number | undefined;
  /** The splash is going (it is gone when `splashGone` resolves): the launch grid, while the first view's base tiles still load. */
  showLaunchGrid(splashGone: Promise<void>): void;
}

/**
 * The GL host: GlJsRenderer over a MapLibreDriver, its map built at `init` from the base map (`offline`: `?fixture`'s), the scene drawn by
 * GlScene through a GlSceneFeed, its stop layer from the app's place list (the renderer's stop catalog, `stopCatalog`). Its buses are the
 * scene's tracks and its signal heads the scene's heads, from the host's fleet and signal coordinators as on native; GlScene's side label
 * layer is what bootstrap.ts drives as the host's `labels`; where cards are shown, a tap on a signal head opens its card (ringed on the
 * map). `backend` reads the GL objects for the diagnostics.
 */
export function glMapHost(opts: { offline: boolean }): { host: RendererMapHost; backend: GlBackend } {
  let driver: MapLibreDriver | null = null,
    scene: GlScene | null = null,
    feed: GlSceneFeed | null = null,
    noMap: NoMap | null = null,
    grid: LaunchGrid | null = null,
    // The app's place list as the host last handed it over (at `init`, before the scene exists): the renderer's stop catalog.
    catalog: { places: readonly Place[]; weightOf: (p: Place) => number } | null = null;
  const tileLoads = perfOn() ? new TileLoadStats() : undefined;
  const makeRenderer = async ({ container, start, themes }: { container: string; start: Camera; themes: ViewThemes }) => {
    const t0 = performance.now();
    // Kept-tile upkeep (a newer release's copy, a last-used time) waits until the base source settles, or LAUNCH_TILE_CAP_MS: it never
    // competes with the launch's own tile loads.
    let finishLaunch!: () => void;
    const quiet = new Promise<void>(resolve => (finishLaunch = resolve));
    const launchCap = setTimeout(finishLaunch, LAUNCH_TILE_CAP_MS);
    void quiet.then(() => {
      clearTimeout(launchCap);
      grid?.dismiss();
    });
    const { gl, style } = await prepareBaseMap({ offline: opts.offline, container, start, themes, tileLoads, quiet });
    const off = PERF_NO_MAP ? await import('../ui/perf-nomap') : null;
    if (off) off.hideAllLayers(style);
    const map = await createGlMap(gl, {
      container,
      style,
      start,
      onBuilt: m => {
        if (off) noMap = off.stopMapDrawing(m);
        m.setMissingStyleImageResolver(blankImageResolver(m));
        if (tileLoads) perfProbes(m, style, tileLoads, () => host.whenBaseShown(30_000), t0);
      },
    });
    installTileRetry(map);
    const own = (driver = new MapLibreDriver(map, styleWritable));
    grid = new LaunchGrid(map, {
      writable: styleWritable,
      settled: () => baseSettled(map, styleWritable),
      deadline: t0 + LAUNCH_TILE_CAP_MS,
    });
    own.onBasemapUsable(finishLaunch);
    scene = new GlScene(map, {
      Marker: gl.Marker,
      style,
      themes,
      appCamera: host.appCamera,
      places: catalog?.places ?? [],
      weightOf: catalog?.weightOf ?? (p => p.locations.length),
      lang: DEFAULT_LANG,
      laneStrength: () => 1,
      isRouteGestureActive: () => false,
      onRouteDropped: () => feed?.routeDropped(),
    });
    feed = new GlSceneFeed(scene, driver);
    const buses = scene.buses;
    buses.now = realNow; // the device clock the fleet coordinator's tracks are on
    // the framing watches' band crossings while the camera rests: the buses move on their canvas, not in a map frame
    buses.onFrameDrawn = () => own.fleetFrame();
    scene.signals.now = realNow; // the device clock the signal coordinator's windows are on
    return new GlJsRenderer(driver, { now: realNow });
  };
  const host = new RendererMapHost({
    kind: 'gl',
    makeRenderer,
    recovery: GL_RECOVERY,
    glMap: () => driver?.map,
    overlays: () => {
      const s = scene;
      return s
        ? {
            busCanvas: s.buses,
            labels: s.labels,
            stops: s.stops,
            setMarchPaused: v => s.setMarchPaused(v),
          }
        : null;
    },
    stopCatalog: (places, weightOf) => {
      catalog = { places, weightOf };
      scene?.stops.setPlaces(places, weightOf);
    },
    labelsAvoidBusPaths: LABELS_AVOID,
    deviceNow: realNow,
    dev: import.meta.env.DEV,
    signalsEverywhere: signalCardsShown(), // debug builds: the web map has always drawn the heads off the route view too
  });
  withSignalCards(host);
  host.signals.onSelected = id => scene?.signals.select(id); // the open card's head is ringed
  return {
    host,
    backend: {
      map: () => driver?.map as MapLibreMap | undefined,
      scene: () => scene,
      tileSummary: () => tileLoads?.summary() ?? null,
      glCalls: () => noMap?.glCalls(),
      showLaunchGrid: splashGone => grid?.show(splashGone),
    },
  };
}

/** Perf builds: the base tiles' launch timings until the base map shows (or 30 s), and MapLibre's frame cost (perf.ts). */
function perfProbes(
  map: MapLibreMap,
  style: { sources: Record<string, { maxzoom?: number }> },
  tiles: TileLoadStats,
  shown: () => Promise<boolean>,
  t0: number,
) {
  const maxZoom = style.sources.openmaptiles?.maxzoom ?? 14;
  const onSourceData = ({ sourceId, coord }: MapSourceDataEvent) => {
    if (sourceId === 'openmaptiles' && coord) tiles.sourceReady(coord.canonical, maxZoom);
  };
  map.on('sourcedata', onSourceData);
  installRenderProbe(map);
  void shown().then(settled => {
    map.off('sourcedata', onSourceData);
    tiles.stop();
    tlog(settled ? 'map: base source settled' : 'map: base source still pending after 30 s', t0, { ...tiles.summary() });
  });
}

/** The map backend for `kind`: the renderer host, and on `gl` the GL JS backend's own objects (`gl`, for the diagnostics). */
export function buildMap(kind: MapKind, opts: { offline: boolean }): { host: RendererMapHost; gl: GlBackend | null } {
  if (kind === 'native') return { host: nativeMapHost(), gl: null };
  const { host, backend } = glMapHost(opts);
  return { host, gl: backend };
}

// The GL host's renderer (app/platform.ts glMapHost), in its own chunk (tpbus#150): GlJsRenderer over a MapLibreDriver, its map built
// from the base map, and the scene GlScene draws through a GlSceneFeed. Only platform.ts imports it, dynamically, so the page's bundle
// carries none of the GL backend: iOS on its native map never loads it, and the web and Android load it alongside MapLibre.
import type { Camera } from '../core/scene';
import type { Place } from '../core/types';
import type { ViewThemes } from '../core/theme';
import { installRenderProbe, tlog } from '../perf';
import { realNow } from '../perf-clock';
import type { TileLoadStats } from '../data/tile-cache';
import type { RendererMapHost } from '../renderer-host/renderer-map-host';
import { GlJsRenderer } from '../renderers/gl-js-renderer';
import { LAUNCH_TILE_CAP_MS, installTileRetry, prepareBaseMap } from '../backends/gl-js/base-map';
import { MapLibreDriver, baseSettled, createGlMap } from '../backends/gl-js/gl-map-driver';
import { LaunchGrid } from '../backends/gl-js/launch-grid';
import { GlScene, blankImageResolver } from '../backends/gl-js/gl-scene';
import { GlSceneFeed } from '../backends/gl-js/gl-scene-feed';
import { DEFAULT_LANG } from '../core/i18n';
import { styleWritable } from '../backends/gl-js/map-rebuild';
import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';
import type { NoMap } from '../ui/perf-nomap';
import { workTurn } from '../measurement/work';

/** What the host gives the renderer it makes, and where the renderer's parts go back to it (platform.ts keeps them for the diagnostics). */
export interface GlRendererContext {
  /** `?fixture`'s offline base map. */
  offline: boolean;
  /** Perf scenario builds with `VITE_PERF_MAP=none` (ui/perf-nomap): the map draws nothing. */
  noMap: boolean;
  /** Perf builds: the launch tiles' timings. */
  tileLoads: TileLoadStats | undefined;
  host: RendererMapHost;
  /** The app's place list as the host last handed it over: the renderer's stop catalog. */
  catalog(): { places: readonly Place[]; weightOf: (p: Place) => number } | null;
  /** The renderer's parts as each is made: the driver and the launch grid first (so a scene that fails to build leaves them to the host,
   *  as before), then the scene and its feed. */
  built(parts: { driver?: MapLibreDriver; grid?: LaunchGrid; scene?: GlScene; feed?: GlSceneFeed }): void;
  noMapReady(noMap: NoMap): void;
  /** The feed in use (the scene's dropped route goes to it). */
  feed(): GlSceneFeed | null;
}

export async function makeGlRenderer(
  { container, start, themes }: { container: string; start: Camera; themes: ViewThemes },
  ctx: GlRendererContext,
): Promise<GlJsRenderer> {
  const t0 = performance.now(),
    { host, tileLoads } = ctx;
  let grid: LaunchGrid | null = null;
  // Kept-tile upkeep (a newer release's copy, a last-used time) waits until the base source settles, or LAUNCH_TILE_CAP_MS: it never
  // competes with the launch's own tile loads.
  let finishLaunch!: () => void;
  const quiet = new Promise<void>(resolve => (finishLaunch = resolve));
  const launchCap = setTimeout(finishLaunch, LAUNCH_TILE_CAP_MS);
  void quiet.then(() => {
    clearTimeout(launchCap);
    grid?.dismiss();
  });
  const { gl, style } = await prepareBaseMap({ offline: ctx.offline, container, start, themes, tileLoads, quiet });
  const off = ctx.noMap ? await import('../ui/perf-nomap') : null;
  if (off) off.hideAllLayers(style);
  workTurn('map_init'); // building the map (MapLibre's painter, the style) and the start-up around it
  const map = await createGlMap(gl, {
    container,
    style,
    start,
    onBuilt: m => {
      if (off) ctx.noMapReady(off.stopMapDrawing(m));
      m.setMissingStyleImageResolver(blankImageResolver(m));
      if (tileLoads) perfProbes(m, style, tileLoads, () => host.whenBaseShown(30_000), t0);
    },
  });
  workTurn('map_init');
  installTileRetry(map);
  const driver = new MapLibreDriver(map, styleWritable);
  grid = new LaunchGrid(map, {
    writable: styleWritable,
    settled: () => baseSettled(map, styleWritable),
    deadline: t0 + LAUNCH_TILE_CAP_MS,
  });
  driver.onBasemapUsable(finishLaunch);
  ctx.built({ driver, grid });
  const catalog = ctx.catalog();
  const scene = new GlScene(map, {
    Marker: gl.Marker,
    style,
    themes,
    appCamera: host.appCamera,
    places: catalog?.places ?? [],
    weightOf: catalog?.weightOf ?? (p => p.locations.length),
    lang: DEFAULT_LANG,
    laneStrength: () => 1,
    isRouteGestureActive: () => false,
    onRouteDropped: () => ctx.feed()?.routeDropped(),
  });
  const feed = new GlSceneFeed(scene, driver);
  ctx.built({ scene, feed });
  const buses = scene.buses;
  buses.now = realNow; // the device clock the fleet coordinator's tracks are on
  // the framing watches' band crossings while the camera rests: the buses move on their canvas, not in a map frame
  buses.onFrameDrawn = () => driver.fleetFrame();
  scene.signals.now = realNow; // the device clock the signal coordinator's windows are on
  return new GlJsRenderer(driver, { now: realNow });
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

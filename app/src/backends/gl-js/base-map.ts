// The base map MapLibre opens with (moved from MapAdapter.init, step 3.6c, so MapAdapter and GlJsRenderer's map share one copy): the
// style in the view's colours with kept tiles and bundled icons, MapLibre itself (`map-gl`, loaded here so iOS on its native map never
// fetches it), and the tile and glyph protocols. `createGlMap` (gl-map-driver.ts) builds the map from it.
import type { Camera } from '../../core/scene';
import { themeStyle, type ViewThemes } from '../../core/theme';
import { GLYPH_PROTOCOL, glyphSource, loadBaseStyle, useBundledIcons, useKeptTiles, withoutRemoteSources } from '../../data/base-style';
import {
  TILE_PROTOCOL,
  tileIndex,
  type TileLoadStats,
  type RetryEvent,
  launchTiles,
  makeTileLoader,
  openTileStore,
  planTileRetry,
} from '../../data/tile-cache';
import { tileHosts } from '../../data/tile-hosts';
import type { Map as MapLibreMap } from 'maplibre-gl';

export const sameOrigin = (url: string) => new URL(url, location.href).origin === location.origin;
/** A fetch that refuses other hosts at once (offline `?fixture` maps). */
const sameOriginFetch = (url: string, init?: RequestInit) =>
  sameOrigin(url) ? fetch(url, init) : Promise.reject(new TypeError(`offline fixture map: no request to ${url}`));

/** Kept-tile upkeep waits for the launch's base tiles at most this long from map initialisation. */
export const LAUNCH_TILE_CAP_MS = 5000;

export interface BaseMapOptions {
  /** `?fixture`: the bundled style with empty base tiles and no remote glyphs, so the map asks no host but the page's own. */
  offline: boolean;
  container: string;
  /** The camera the map opens at: its kept tiles are read while the style loads. */
  start: Camera;
  themes: ViewThemes;
  /** Perf builds: the tile loads, counted. */
  tileLoads?: TileLoadStats;
  /** Kept-tile upkeep waits for it (the launch's base tiles first). */
  quiet?: Promise<void>;
}

/** MapLibre, with the tile and glyph protocols added, and the style to build the map with. */
export async function prepareBaseMap(o: BaseMapOptions): Promise<{ gl: typeof import('./map-gl'); style: any }> {
  // Perf scenario builds draw the bundled style, never a copy kept from an earlier launch, so every run (and the native bound app,
  // which bundles the same file) draws the same layers.
  // Offline: no style refresh (a remote fetch is refused at once) and no kept copy, so it is always the bundled style.
  const styleReady = loadBaseStyle(o.offline ? sameOriginFetch : fetch, import.meta.env.VITE_PERF_SCENARIO || o.offline ? null : undefined),
    glReady = import('./map-gl');
  const loader = o.offline ? null : makeTileLoader(tileIndex(), openTileStore(), o.tileLoads, undefined, undefined, o.quiet);
  // Read the launch view's kept tiles now, while the style loads and before startup keeps this thread busy.
  const box = document.getElementById(o.container),
    { start } = o;
  loader?.prefetch(
    launchTiles(start.center, start.zoom, start.bearing ?? 0, box?.clientWidth || innerWidth, box?.clientHeight || innerHeight),
  );
  const themed = themeStyle(await styleReady, o.themes);
  const kept = useKeptTiles(themed, TILE_PROTOCOL);
  const style = useBundledIcons(o.offline ? withoutRemoteSources(kept, location.origin) : kept, location.origin);
  const gl = await glReady;
  // Offline: every base tile is empty, so the map draws its background, our layers and nothing from the base source.
  gl.addProtocol(TILE_PROTOCOL, loader ? (params, abort) => loader(params.url, abort) : async () => ({ data: new ArrayBuffer(0) }));
  gl.addProtocol(GLYPH_PROTOCOL, async (params, abort) => {
    if (!glyphSource(params.url)) throw new Error(`not a glyph address: ${params.url}`);
    // The bundled file if there is one, then the current map host's glyphs, then any other host's: each asked once.
    const current = o.offline ? null : tileIndex().host().glyphs,
      remote = current === null ? [] : [current, ...tileHosts().map(h => h.glyphs)].filter((g, i, all) => all.indexOf(g) === i),
      tries = [
        ...new Set([
          glyphSource(params.url, { glyphs: remote[0] })!,
          ...remote.map(g => glyphSource(params.url, { remote: true, glyphs: g })!),
        ]),
      ].filter(src => !o.offline || sameOrigin(src));
    let status = 0;
    for (const src of tries) {
      const r = await fetch(src, { signal: abort.signal }).catch(e => {
        if (abort.signal.aborted) throw e;
        return null;
      });
      if (r?.ok) return { data: await r.arrayBuffer() };
      status = r?.status ?? 0;
    }
    if (o.offline) return { data: new ArrayBuffer(0) }; // a bundled file that is missing: nothing offline
    throw new Error(`glyphs ${params.url}: HTTP ${status}`);
  });
  return { gl, style };
}

/** Asks the map again for base tiles whose download failed. MapLibre marks such a tile `errored` and, while it stays in view, never
 *  requests it again (TileManager._addTile returns the tile it holds; the window's `online` event only re-runs its update), so a blank
 *  would stay until the tile is panned away. When and how often is `planTileRetry`'s call; which tiles is read live from the map at
 *  each step, not tracked from events. */
export function installTileRetry(m: MapLibreMap): void {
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
const baseTiles = (m: MapLibreMap) =>
  ((m as unknown as { style?: unknown }).style as unknown as { tileManagers?: Record<string, MapLibreTileManager> } | null)?.tileManagers
    ?.openmaptiles;
/** Base tiles sent again by reloadFailedBaseTiles, while that load runs. */
const retrying = new WeakSet<MapLibreTile>();
/** Base map tiles in view whose download failed, counting those being retried: a retry under way is not a recovery, and the wait
 *  before the next must keep growing while tiles keep failing. None while the map has no style (e.g. while it rebuilds one). */
function failedBaseTiles(m: MapLibreMap) {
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
function reloadFailedBaseTiles(m: MapLibreMap) {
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

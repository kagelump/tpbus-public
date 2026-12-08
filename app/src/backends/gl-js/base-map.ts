// The base map MapLibre opens with (moved from MapAdapter.init, step 3.6c, so MapAdapter and GlJsRenderer's map share one copy): the
// style in the view's colours with kept tiles and bundled icons, MapLibre itself (`map-gl`, loaded here so iOS on its native map never
// fetches it), and the tile and glyph protocols. `createGlMap` (gl-map-driver.ts) builds the map from it.
import type { Camera } from '../../core/scene';
import { themeStyle, type ViewThemes } from '../../core/theme';
import { GLYPH_PROTOCOL, glyphSource, loadBaseStyle, useBundledIcons, useKeptTiles, withoutRemoteSources } from '../../data/base-style';
import { TILE_PROTOCOL, TileIndex, type TileLoadStats, launchTiles, makeTileLoader, openTileStore } from '../../data/tile-cache';

export const sameOrigin = (url: string) => new URL(url, location.href).origin === location.origin;
/** A fetch that refuses other hosts at once (offline `?fixture` maps). */
const sameOriginFetch = (url: string, init?: RequestInit) =>
  sameOrigin(url) ? fetch(url, init) : Promise.reject(new TypeError(`offline fixture map: no request to ${url}`));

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
  const loader = o.offline ? null : makeTileLoader(new TileIndex(), openTileStore(), o.tileLoads, undefined, undefined, o.quiet);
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
    const src = glyphSource(params.url);
    if (!src) throw new Error(`not a glyph address: ${params.url}`);
    if (o.offline && !sameOrigin(src)) return { data: new ArrayBuffer(0) };
    let r = await fetch(src, { signal: abort.signal });
    // a bundled file that is missing: the same range from OpenFreeMap, or nothing offline
    if (!r.ok && sameOrigin(src)) {
      if (o.offline) return { data: new ArrayBuffer(0) };
      r = await fetch(glyphSource(params.url, { remote: true })!, { signal: abort.signal });
    }
    if (!r.ok) throw new Error(`glyphs ${src}: HTTP ${r.status}`);
    return { data: await r.arrayBuffer() };
  });
  return { gl, style };
}

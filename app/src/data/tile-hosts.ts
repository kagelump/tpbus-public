// Where the base map comes from: the one place that names the hosts of its vector tiles, label glyphs and style. The app ships in this
// file, so an OTA update switches hosts: reorder TILE_HOSTS to make the fallback primary, or set FALLBACK to add one.
//
// Every host serves the same map: OpenMapTiles-schema vector tiles (the bundled style's layers read that schema) behind a TileJSON
// index whose `tiles[0]` is the {z}/{x}/{y} address, and glyph files at `glyphs`. OpenFreeMap itself, a self-hosted OpenFreeMap, or an
// OpenMapTiles-schema extract (Planetiler) served from R2 by a Worker all fit. A host with a different schema (Protomaps basemap,
// Shortbread) does not: it would need its own style.
//
// The client moves to the next host by itself when one stops answering (TileIndex in data/tile-cache.ts); the order here is the order
// it starts in.

export interface TileHost {
  /** Stable name: what the device remembers when it has moved to this host. */
  id: string;
  /** TileJSON index; its `tiles[0]` is the tile address template. */
  index: string;
  /** Glyph address template ({fontstack}, {range}). */
  glyphs: string;
}

export const OPENFREEMAP: TileHost = {
  id: 'openfreemap',
  index: 'https://tiles.openfreemap.org/planet',
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
};

/** Our own copy, tried when OpenFreeMap stops answering. None yet: set it once the hosting exists (issue #294), and ship it by OTA. */
export const FALLBACK: TileHost | null = null;

/** The base style refreshed in the background (data/base-style.ts). Only its layers are used: the app points its sources at TILE_HOSTS,
 *  so a style from the primary host draws the same map from any host, and a failed refresh keeps the copy the app has. */
export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

/** Debug builds: `?tileFallback=<TileJSON url>` adds a fallback host (the tile-fallback browser flow), with OpenFreeMap's glyphs. */
function debugFallback(): TileHost | null {
  if (!(import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') || typeof location === 'undefined') return null;
  const index = new URLSearchParams(location.search).get('tileFallback');
  return index && /^https:\/\//.test(index) ? { id: 'debug', index, glyphs: OPENFREEMAP.glyphs } : null;
}

/** The hosts in the order the map tries them. */
export function tileHosts(): TileHost[] {
  const fallback = FALLBACK ?? debugFallback();
  return fallback ? [OPENFREEMAP, fallback] : [OPENFREEMAP];
}

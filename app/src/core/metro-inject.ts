// The MRT layer's style fragment (contract §21) and how it goes into a style document. Small and dependency-free: the native map's base
// style takes it at each start (renderers/native-metro.ts), so this is in the launch bundle; the builder that makes a fragment from the
// network is in the MRT chunk (core/metro-style.ts).
//
// Layer ids:
//   `metro-…`       the free map (lines, stations, names)
//   `metro-dim-…`   a stop or route is open: the same network, faint, and only the interchange names
//   `metro-over-…`  a faint copy of the free map's lines just above the 3D buildings, so a line reads as passing under a block, not
//                   broken by it; the rest stays under the blocks, as the app's lanes do
//   `metro-sel-…`   the open station's ring, name and exits (source `metro-sel`, filled by the renderer from the scene's `metro.selected`)
//   `metro-base-…`  the base map's own subway drawing inside Greater Taipei (its lines, station and entrance icons): copies of the base
//                   layers, shown only while ours is not. The base layers themselves never draw it there, so the two never double up and
//                   the base map's subway comes back whenever ours is hidden (a ride, a plan, the Settings switch).

export const METRO_SOURCE = 'metro';
/** Every layer id starts with this; the faint set with METRO_DIM_PREFIX, the base map's stand-ins with METRO_BASE_PREFIX. */
export const METRO_PREFIX = 'metro-';
export const METRO_DIM_PREFIX = 'metro-dim-';
export const METRO_BASE_PREFIX = 'metro-base-';
/** The faint lines over the 3D buildings: they go just above the last 3D building layer (`metroOverBeforeId`), not with the rest. */
export const METRO_OVER_PREFIX = 'metro-over-';
/** The open station's ring, name and exits (the scene's `metro.selected`): their own source, which the renderer fills, and layers. */
export const METRO_SEL_SOURCE = 'metro-sel';
export const METRO_SEL_PREFIX = 'metro-sel-';
/** The selection source as a style starts it: empty. */
export const EMPTY_METRO_SEL = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } as const;

type StyleLayer = { id: string; type?: string; source?: unknown; 'source-layer'?: string; filter?: unknown; layout?: unknown };
export type StyleDoc = { sources?: Record<string, unknown>; layers?: StyleLayer[] };

/** The base map's drawing that ours stands in for: the layers it is in, and the filter term true for its MRT features in Greater Taipei. */
export interface MetroBaseHide {
  /** Layers by id, or every symbol layer of this source layer (`poi`: the base map's points of interest, however the theme split them). */
  ids?: readonly string[];
  sourceLayer?: string;
  term: unknown[];
}

export interface MetroStyleFragment {
  source: { type: 'geojson'; data: GeoJSON.FeatureCollection };
  /** Bottom to top. */
  layers: Record<string, unknown>[];
  hide: readonly MetroBaseHide[];
}

/** Which of the layer's layers draw (contract §21 `MetroLayerState`): none, the free map's or the faint set; the base stand-ins when
 *  neither does. */
export function metroLayerVisible(layerId: string, state: { visible: boolean; dim?: boolean } | undefined): boolean {
  if (layerId.startsWith(METRO_BASE_PREFIX)) return !state?.visible;
  if (!state?.visible) return false;
  if (layerId.startsWith(METRO_SEL_PREFIX)) return true; // empty unless a station is open

  return layerId.startsWith(METRO_DIM_PREFIX) === !!state.dim;
}

/** `filter` with `keep` ANDed on (no filter: `keep` alone). */
export function andFilter(filter: unknown, keep: unknown): unknown[] {
  return filter === undefined || filter === null ? (keep as unknown[]) : ['all', filter, keep];
}

/** The base layers `h` names in `layers` (not our own stand-ins). */
export function metroBaseLayers<L extends StyleLayer>(layers: readonly L[], h: MetroBaseHide): L[] {
  return layers.filter(
    l =>
      !l.id.startsWith(METRO_PREFIX) &&
      (h.ids ? h.ids.includes(l.id) : l.type === 'symbol' && h.sourceLayer !== undefined && l['source-layer'] === h.sourceLayer),
  );
}

/** A base layer's stand-in: the same layer, drawing only its MRT features in Greater Taipei, hidden until ours is. */
export function metroBaseCopy<L extends StyleLayer>(l: L, term: unknown): L {
  const c = JSON.parse(JSON.stringify(l)) as L;
  c.id = METRO_BASE_PREFIX + l.id;
  c.filter = andFilter(l.filter, term);
  c.layout = { ...(l.layout as object | undefined), visibility: 'none' };
  return c;
}

/**
 * The layer our layers go below: the first 3D building layer or base-map label, or the first of the page's own layers if one comes
 * earlier (the GL map's lane bands). So the lines are above roads, rail, bridges and flat buildings, under the 3D blocks and every label
 * and of the app's own drawing. A raster or background layer (the relief under the base map) never counts, nor a base symbol layer with
 * no text: the one-way arrows sit on the roads, under the bridges, and going below them put the lines under every bridge and building.
 */
export function metroBeforeId(layers: readonly StyleLayer[], baseSource = 'openmaptiles'): string | undefined {
  return layers.find(
    l =>
      !l.id.startsWith(METRO_PREFIX) &&
      (l.type === 'fill-extrusion' ||
        (l.type === 'symbol' &&
          l.source === baseSource &&
          (l.layout as { 'text-field'?: unknown } | undefined)?.['text-field'] !== undefined) ||
        (l.type !== 'background' && l.type !== 'raster' && l.source !== baseSource)),
  )?.id;
}

/** The layer the faint lines over the buildings go below: the one just after the last 3D building layer (undefined: none, or the top). */
export function metroOverBeforeId(layers: readonly StyleLayer[]): string | undefined {
  let last = -1;
  layers.forEach((l, i) => l.type === 'fill-extrusion' && !l.id.startsWith(METRO_PREFIX) && (last = i));
  return last < 0 ? undefined : layers[last + 1]?.id;
}

/** Puts the fragment into a style document (the native map's base style): the source, its layers, and the base map's stand-ins.
 *  Changes `style` in place. */
export function injectMetroStyle(style: StyleDoc, f: MetroStyleFragment): void {
  const layers = (style.layers ??= []);
  (style.sources ??= {})[METRO_SOURCE] = f.source;
  style.sources[METRO_SEL_SOURCE] = structuredClone(EMPTY_METRO_SEL);
  for (const h of f.hide)
    for (const l of metroBaseLayers(layers, h)) {
      layers.splice(layers.indexOf(l) + 1, 0, metroBaseCopy(l, h.term));
      l.filter = andFilter(l.filter, ['!', h.term]);
    }
  const all = f.layers as StyleLayer[],
    // No 3D buildings: nothing to see through, so the over set goes with the rest, in the fragment's order.
    over = layers.some(l => l.type === 'fill-extrusion') ? all.filter(l => l.id.startsWith(METRO_OVER_PREFIX)) : [];
  const at = (id: string | undefined) => (id === undefined ? layers.length : layers.findIndex(l => l.id === id));
  layers.splice(at(metroOverBeforeId(layers)), 0, ...over);
  layers.splice(at(metroBeforeId(layers)), 0, ...all.filter(l => !over.includes(l)));
}

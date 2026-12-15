// The MRT and light-rail map layer (contract §21): one GeoJSON source and a fixed set of MapLibre layers, built from the bundled network
// (core/metro.ts). Both renderers draw the same thing from it: the GL JS map adds them at runtime (backends/gl-js/metro-layer.ts), and
// the iOS map gets them inside the base style the page compiles for it (renderers/native-renderer-client.ts). Lines, station discs and
// names only: no sprites or images, so nothing here needs native drawing code. A renderer only switches the layers' visibility, by id:
//   `metro-…`      the free map (lines, stations, names)
//   `metro-dim-…`  a stop or route is open: the same network, faint, and only the interchange names
// Hidden altogether (both sets off) on a ride, an active trip or a plan. Values follow the MRT design (2026-12-15).
import type { Lang } from './i18n';
import type { MetroNetwork, MetroStation } from './metro';

export const METRO_SOURCE = 'metro';
/** Every layer id starts with this; the faint set with METRO_DIM_PREFIX. */
export const METRO_PREFIX = 'metro-';
export const METRO_DIM_PREFIX = 'metro-dim-';

/** Which set of the layers draws (contract §21 `MetroLayerState`): none, the free map's, or the faint one. */
export function metroLayerVisible(layerId: string, state: { visible: boolean; dim?: boolean } | undefined): boolean {
  if (!state?.visible) return false;
  return layerId.startsWith(METRO_DIM_PREFIX) === !!state.dim;
}

/** Y, O and LB are pale on the light maps: a darker edge under them, and the station rings in it. */
const EDGE: Readonly<Record<string, string>> = { Y: '#c9a700', O: '#c98300', LB: '#2a9cbd' };
/** Drawn bottom to top (R on top where lines share a corridor). */
const DRAW_ORDER = ['K', 'V', 'LB', 'Y', 'A', 'BR', 'O', 'G', 'BL', 'R'];
const INK = '#183d33',
  NAME = '#2a3b47',
  LINK = '#5b6670';
/** Same-name stations of one interchange this close share one disc (metres, between their marks on the track). */
const MERGE_M = 150;
/** Greater Taipei and the Airport MRT: the base map's own subway and light-rail drawing is hidden inside it (not elsewhere). */
export const METRO_BBOX: readonly [number, number, number, number] = [121.15, 24.9, 122.05, 25.32];
/** Half-size, in degrees, of the square round each station inside which the base map's rail-station icon is hidden (~120 m). */
const POI_HALF = 0.0012;

/** The base map's (OpenFreeMap Liberty's) subway and light-rail line layers: class `transit`. Mainline rail (`rail`) stays. */
export const BASE_TRANSIT_LAYERS = [
  'tunnel_transit_rail',
  'tunnel_transit_rail_hatching',
  'road_transit_rail',
  'road_transit_rail_hatching',
  'bridge_transit_rail',
  'bridge_transit_rail_hatching',
] as const;
/** Its station icons (class `rail`, which covers both mainline and metro stations: only those near our stations are hidden). */
export const BASE_STATION_LAYER = 'poi_transit';

export interface MetroFonts {
  regular: string[];
  bold: string[];
}

/** Puts the MRT layer into a style document (`injectMetroStyle`, bound to the network): the native map's hook (renderers/native-metro.ts). */
export type NativeMetroInjector = (style: { sources?: Record<string, unknown>; layers?: { id: string }[] }) => void;

export interface MetroStyle {
  source: { type: 'geojson'; data: GeoJSON.FeatureCollection };
  /** Bottom to top. */
  layers: Record<string, unknown>[];
  /** The base map's own drawing to hide inside METRO_BBOX: for each layer id, the filter term to AND onto its own filter. */
  hide: { layer: string; keep: unknown[] }[];
  /** For tests and the station hit-test later: each drawn mark. */
  marks: readonly MetroMark[];
}

export interface MetroMark {
  /** The stations it stands for (one, or several of an interchange). */
  stations: readonly string[];
  lon: number;
  lat: number;
  kind: 'station' | 'xfer';
  /** 0 interchange, 1 terminus, 2 other. */
  rank: 0 | 1 | 2;
  name: string;
  nameEn: string;
  /** Ring colour (a station) */
  ring: string;
  /** Whether it is labelled (one of an interchange's same-name marks is not). */
  named: boolean;
}

/** A station's display name: without the 站 / "Station" ending the Airport MRT's names carry (三重站 → 三重; 台北車站 keeps its 車站). */
export const metroShortName = (s: string) => s.replace(/(?<!車)站$/, '').replace(/\s+Station$/i, '');

const metres = (a: readonly [number, number], b: readonly [number, number]) => {
  const k = Math.PI / 180;
  return Math.hypot((b[0] - a[0]) * k * Math.cos(((a[1] + b[1]) / 2) * k), (b[1] - a[1]) * k) * 6_371_000;
};
const round = (x: number) => Math.round(x * 1e5) / 1e5;

/** Where each station's mark goes: its point on its line's track (MetroShape.stationVertex), else the station building. */
function stationPoints(net: MetroNetwork): Map<string, [number, number]> {
  const at = new Map<string, [number, number]>();
  for (const sh of net.shapes)
    sh.stations.forEach((id, i) => {
      const p = sh.coords[sh.stationVertex[i]!];
      if (p && !at.has(id)) at.set(id, [p[0], p[1]]);
    });
  for (const s of net.stations) if (!at.has(s.id)) at.set(s.id, [s.lon, s.lat]);
  return at;
}

/** The map's marks: stations of one interchange with one name within MERGE_M share a disc; the rest keep their own. */
export function metroMarks(net: MetroNetwork): MetroMark[] {
  const at = stationPoints(net);
  const termini = new Set<string>();
  for (const p of net.patterns)
    if (!p.express && p.stations.length) {
      termini.add(p.stations[0]!);
      termini.add(p.stations[p.stations.length - 1]!);
    }
  const marks: MetroMark[] = [];
  for (const members of net.complexes.values()) {
    // single-link clusters by short name and distance
    const groups: MetroStation[][] = [];
    for (const s of members) {
      const near = groups.filter(g =>
        g.some(o => metroShortName(o.nameZh) === metroShortName(s.nameZh) && metres(at.get(o.id)!, at.get(s.id)!) <= MERGE_M),
      );
      const merged = near.flat().concat(s);
      for (const g of near) groups.splice(groups.indexOf(g), 1);
      groups.push(merged);
    }
    const interchange = members.length > 1;
    // Of an interchange's marks that share a name (台北車站 and the Airport MRT's A1), only the biggest is labelled.
    const labelled = new Set<string>();
    // (a tie goes to the station whose own name is the short one: 三重 O15 over the Airport MRT's 三重站 A2)
    const plain = (g: MetroStation[]) => (g.some(s => metroShortName(s.nameZh) === s.nameZh) ? 0 : 1);
    for (const g of [...groups].sort((a, b) => b.length - a.length || plain(a) - plain(b) || (a[0]!.id < b[0]!.id ? -1 : 1))) {
      const name = metroShortName(g[0]!.nameZh);
      const ids = g.map(s => s.id).sort();
      const pts = ids.map(id => at.get(id)!);
      const line = net.lineById.get(g[0]!.lines[0] ?? '');
      marks.push({
        stations: ids,
        lon: round(pts.reduce((n, p) => n + p[0], 0) / pts.length),
        lat: round(pts.reduce((n, p) => n + p[1], 0) / pts.length),
        kind: g.length > 1 ? 'xfer' : 'station',
        rank: interchange ? 0 : ids.some(id => termini.has(id)) ? 1 : 2,
        name,
        nameEn: metroShortName(g[0]!.nameEn),
        ring: EDGE[line?.id ?? ''] ?? (line?.colour || INK),
        named: !labelled.has(name),
      });
      labelled.add(name);
    }
  }
  return marks.sort((a, b) => (a.stations[0]! < b.stations[0]! ? -1 : 1));
}

const zoomed = (stops: readonly (readonly [number, number])[]) => ['interpolate', ['linear'], ['zoom'], ...stops.flat()];

const LINE_WIDTH: [number, number][] = [
  [9, 1.2],
  [11, 2],
  [12, 2.5],
  [13, 3],
  [14, 3.5],
  [15, 4],
  [16, 4.75],
  [17, 5.5],
  [18, 6],
];
const LINE_OPACITY: [number, number][] = [
  [13, 0.9],
  [14, 0.8],
  [15, 0.7],
];
const STATION_R: [number, number][] = [
  [12, 1.8],
  [13, 2.5],
  [14, 3.5],
  [15, 4.5],
  [16, 5.5],
  [17, 6.25],
  [18, 7],
];
const STATION_STROKE: [number, number][] = [
  [12, 1],
  [13, 1.25],
  [14, 1.5],
  [15, 1.75],
  [16, 2],
];
const XFER_R: [number, number][] = [
  [10.5, 2],
  [11, 2.3],
  [12, 3],
  [13, 3.8],
  [14, 5],
  [15, 6],
  [16, 7.5],
  [17, 8.25],
  [18, 9],
];
const XFER_STROKE: [number, number][] = [
  [10.5, 1.2],
  [11, 1.3],
  [12, 1.6],
  [13, 1.8],
  [14, 2],
  [15, 2.3],
  [16, 2.5],
];
const NAME_SIZE: [number, number][] = [
  [11.5, 11],
  [13, 11.5],
  [14, 12],
  [15, 12.5],
  [16, 13],
];

/** A square of POI_HALF round a point, as a polygon ring. */
const square = (lon: number, lat: number) => [
  [
    [lon - POI_HALF, lat - POI_HALF],
    [lon + POI_HALF, lat - POI_HALF],
    [lon + POI_HALF, lat + POI_HALF],
    [lon - POI_HALF, lat + POI_HALF],
    [lon - POI_HALF, lat - POI_HALF],
  ],
];

/**
 * The source and layers for `net`, names in `lang`. `fonts`: the label font stacks (the GL map adds its local CJK faces; the native
 * map cannot use them).
 */
export function buildMetroStyle(net: MetroNetwork, lang: Lang, fonts: MetroFonts): MetroStyle {
  const marks = metroMarks(net);
  const features: GeoJSON.Feature[] = [];
  for (const sh of net.shapes) {
    const line = net.lineById.get(sh.line);
    if (!line || sh.coords.length < 2) continue;
    features.push({
      type: 'Feature',
      properties: {
        k: 'line',
        line: line.id,
        colour: line.colour || INK,
        ...(EDGE[line.id] ? { edge: EDGE[line.id] } : {}),
        order: DRAW_ORDER.indexOf(line.id),
      },
      geometry: { type: 'LineString', coordinates: sh.coords.map(p => [p[0], p[1]]) },
    });
  }
  // Interchanges whose stations keep their own marks (板橋, 新埔 / 新埔民生, the Airport MRT at 台北車站): a dotted link between them.
  const markOf = new Map<string, MetroMark>();
  for (const m of marks) for (const id of m.stations) markOf.set(id, m);
  const linked = new Set<string>();
  for (const t of net.transfers) {
    const a = markOf.get(t.from),
      b = markOf.get(t.to);
    if (!a || !b || a === b) continue;
    const key = [a.stations[0], b.stations[0]].sort().join('|');
    if (linked.has(key)) continue;
    linked.add(key);
    features.push({
      type: 'Feature',
      properties: { k: 'link' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [a.lon, a.lat],
          [b.lon, b.lat],
        ],
      },
    });
  }
  for (const m of marks)
    features.push({
      type: 'Feature',
      properties: {
        k: m.kind,
        id: m.stations.join(','),
        rank: m.rank,
        ring: m.ring,
        ...(m.named ? { name: lang === 'en' && m.nameEn ? m.nameEn : m.name } : {}),
      },
      geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
    });

  const kind = (k: string) => ['==', ['get', 'k'], k];
  const lineLayers = (prefix: string, opacity: unknown) => [
    {
      id: `${prefix}edge`,
      type: 'line',
      source: METRO_SOURCE,
      minzoom: 11,
      filter: ['all', kind('line'), ['has', 'edge']],
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'order'] },
      paint: { 'line-color': ['get', 'edge'], 'line-width': zoomed(LINE_WIDTH.map(([z, w]) => [z, w + 1])), 'line-opacity': opacity },
    },
    {
      id: `${prefix}line`,
      type: 'line',
      source: METRO_SOURCE,
      filter: kind('line'),
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'order'] },
      paint: { 'line-color': ['get', 'colour'], 'line-width': zoomed(LINE_WIDTH), 'line-opacity': opacity },
    },
  ];
  const discLayers = (prefix: string, opacity: number | null) => {
    const o = opacity === null ? {} : { 'circle-opacity': opacity, 'circle-stroke-opacity': opacity };
    return [
      {
        id: `${prefix}station`,
        type: 'circle',
        source: METRO_SOURCE,
        minzoom: 12,
        filter: kind('station'),
        paint: {
          'circle-radius': zoomed(STATION_R),
          'circle-color': '#ffffff',
          'circle-stroke-color': ['get', 'ring'],
          'circle-stroke-width': zoomed(STATION_STROKE),
          'circle-pitch-alignment': 'map',
          ...o,
        },
      },
      {
        id: `${prefix}xfer`,
        type: 'circle',
        source: METRO_SOURCE,
        minzoom: 10.5,
        filter: kind('xfer'),
        paint: {
          'circle-radius': zoomed(XFER_R),
          'circle-color': '#ffffff',
          'circle-stroke-color': INK,
          'circle-stroke-width': zoomed(XFER_STROKE),
          'circle-pitch-alignment': 'map',
          ...o,
        },
      },
    ];
  };
  const nameLayer = (id: string, minzoom: number, rank: number, bold: boolean, opacity?: number) => ({
    id,
    type: 'symbol',
    source: METRO_SOURCE,
    minzoom,
    filter: ['all', ['has', 'name'], ['==', ['get', 'rank'], rank]],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': bold ? fonts.bold : fonts.regular,
      'text-size': zoomed(NAME_SIZE),
      'text-max-width': 8,
      // beside the disc, right first, then left, then below and above (MapLibre's anchor is the side of the text at the point)
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': zoomed([
        [12, 0.6],
        [16, 0.9],
      ]),
      'text-justify': 'auto',
      'symbol-sort-key': rank,
      'text-padding': 2,
    },
    paint: {
      'text-color': NAME,
      'text-halo-color': '#ffffff',
      'text-halo-width': 1.3,
      ...(opacity !== undefined ? { 'text-opacity': opacity } : {}),
    },
  });
  const layers: Record<string, unknown>[] = [
    ...lineLayers(METRO_PREFIX, zoomed(LINE_OPACITY)),
    {
      id: `${METRO_PREFIX}link`,
      type: 'line',
      source: METRO_SOURCE,
      minzoom: 13,
      filter: kind('link'),
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': LINK, 'line-width': 2, 'line-dasharray': [0.5, 2], 'line-opacity': 0.85 },
    },
    ...discLayers(METRO_PREFIX, null),
    nameLayer(`${METRO_PREFIX}name-xfer`, 11.5, 0, true),
    nameLayer(`${METRO_PREFIX}name-end`, 11.5, 1, false),
    nameLayer(`${METRO_PREFIX}name`, 13, 2, false),
    ...lineLayers(METRO_DIM_PREFIX, 0.3),
    ...discLayers(METRO_DIM_PREFIX, 0.45),
    nameLayer(`${METRO_DIM_PREFIX}name-xfer`, 11.5, 0, true, 0.55),
  ];
  // A style starts with the free map's set showing and the faint one off, until the renderer hears the scene's `metro` part.
  for (const l of layers)
    if ((l.id as string).startsWith(METRO_DIM_PREFIX)) l.layout = { ...(l.layout as object | undefined), visibility: 'none' };

  // The base map's own subway drawing inside Greater Taipei, and its station icons at our stations.
  const [w, s, e, n] = METRO_BBOX;
  const box = {
    type: 'Polygon',
    coordinates: [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ],
  };
  const squares = { type: 'MultiPolygon', coordinates: marks.map(m => square(m.lon, m.lat)) };
  const hide = [
    ...BASE_TRANSIT_LAYERS.map(layer => ({ layer, keep: ['!', ['within', box]] })),
    { layer: BASE_STATION_LAYER, keep: ['!', ['all', ['==', ['get', 'class'], 'rail'], ['within', squares]]] },
  ];

  return { source: { type: 'geojson', data: { type: 'FeatureCollection', features } }, layers, hide, marks };
}

/** The first layer our layers go below: the first base-map label (symbol) layer, or the first layer that is not the base map's. */
export function metroBeforeId(
  layers: readonly { id: string; type?: string; source?: unknown }[],
  baseSource = 'openmaptiles',
): string | undefined {
  return layers.find(l => (l.type === 'symbol' && l.source === baseSource) || (l.type !== 'background' && l.source !== baseSource))?.id;
}

/** `filter` with `keep` ANDed on (no filter: `keep` alone). */
export function andFilter(filter: unknown, keep: unknown[]): unknown[] {
  return filter === undefined || filter === null ? keep : ['all', filter, keep];
}

/**
 * Puts the layer into a style document (the native map's): the source, the layers below the first base label, and the base map's own
 * subway drawing hidden where ours stands. Changes `style` in place.
 */
export function injectMetroStyle(
  style: { sources?: Record<string, unknown>; layers?: { id: string; type?: string; source?: unknown; filter?: unknown }[] },
  m: MetroStyle,
): void {
  const layers = (style.layers ??= []);
  (style.sources ??= {})[METRO_SOURCE] = m.source;
  for (const { layer, keep } of m.hide) {
    const l = layers.find(x => x.id === layer);
    if (l) l.filter = andFilter(l.filter, keep);
  }
  const before = metroBeforeId(layers);
  const at = before === undefined ? layers.length : layers.findIndex(l => l.id === before);
  layers.splice(at, 0, ...(m.layers as { id: string }[]));
}

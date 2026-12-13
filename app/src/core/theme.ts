// Visual theme ported from prototype/app/ (sage greens, wide road surfaces with casing, pale-green building tops, per-direction accents).
// `themeStyle` rewrites a MapLibre style JSON once, in the basemap colours of a preset theme (THEMES) chosen separately for the map
// (and route) view and the stop view (⋯ → Map colours). The "stylized" global state fades the stop view's extras in and out (building
// opacity, centre marks, and the islands, lanes and signals in ui/), and the colours too when the two views use different themes.
export interface Pal {
  c: string;
  tint: string;
  line: string;
  bg: string;
}
/** Per-side accents. `c` is text on `tint` (a boarding-side button) and carries white text: both at >= 4.5:1 (tests/route-sheet-contrast.test.ts). */
export const PALS: Pal[] = [
  { c: '#146d50', tint: '#d5ebdb', line: '#e0eee1', bg: '#edf7ef' },
  { c: '#4c5f9b', tint: '#dce3f4', line: '#e0e5f2', bg: '#eef1f9' },
  { c: '#8a5a12', tint: '#f3e3c3', line: '#efe6d2', bg: '#f9f4e8' },
  { c: '#9b3d5e', tint: '#f3d9e2', line: '#f0e0e6', bg: '#faf0f3' },
  { c: '#1f6f8b', tint: '#d9ecf2', line: '#dcebf0', bg: '#ecf5f8' },
];
export const palOf = (i: number) => PALS[((i % PALS.length) + PALS.length) % PALS.length]!;
export const INK = '#183d33',
  SAGE = '#dcebdc';
export const STATE_KEY = 'stylized';
/** 3D buildings are drawn squat: BUILDING_SCALE × the tile's height, capped. */
export const BUILDING_SCALE = 0.3,
  BUILDING_CAP_M = 26;
/** fill-extrusion-opacity at stylized = 0 and 1. */
export const BUILDING_OPACITY = [0.6, 0.34] as const;
/**
 * The style's paint transition: none. The stop view's crossfade is the app's own (the scene steps `stylized`, `markers` and `labels`
 * on its clock, which a finger on the sheet can drive), and MapLibre's default 300 ms ease would start again from the drawn value on
 * every step, so the map would trail the sheet and keep repainting after it stopped. A paint change that should still fade (the theme
 * picker's recolour, route focus) sets its own `*-transition` (PAINT_FADE).
 */
export const NO_TRANSITION = { duration: 0, delay: 0 } as const;
/** The fade for a paint change the scene does not drive: MapLibre's default transition, which these changes had before. */
export const PAINT_FADE = { duration: 300, delay: 0 } as const;
/**
 * The basemap colours' own transition, about one `stylized` step long. When the map and stop views use different themes, the colours
 * follow the 0.1 steps of `stylized`, and drawn at once each step shows as a jump of every road's colour during a slow sheet drag; this
 * blends one step into the next, so the colours trail the scene by at most this long. With one theme for both views they never change
 * with the scene. Building opacity, zebra, islands, lanes and chevrons stay exact (the occluders read the building opacity as applied).
 */
export const THEME_COLOUR_STEP = { duration: 100, delay: 0 } as const;
/**
 * A deliberate short fade on the base map's labels, which the scene switches 0/1 (`labels`) halfway through the crossfade: a fade on a
 * switch, not lag on a driven value. Shown at once they pop in and out in one frame. Stop labels switch at once with their dots.
 */
export const LABEL_FADE = { duration: 150, delay: 0 } as const;
/** Drawn base and top of a building, in metres, from its tile properties (the style's fill-extrusion-base/-height). */
export function buildingExtent(props: { render_height?: unknown; render_min_height?: unknown }): [number, number] {
  const h = typeof props.render_height === 'number' ? props.render_height : 10,
    b = typeof props.render_min_height === 'number' ? props.render_min_height : 0;
  return [Math.min(b * BUILDING_SCALE, BUILDING_CAP_M), Math.min(h * BUILDING_SCALE, BUILDING_CAP_M)];
}

/** Stylized road surface widths in METRES (prototype/app/: major 28, busway 14, other 9) with a casing 6 m wider. */
export const ROAD_M = { major: 26, majorOneway: 12, minor: 12, service: 8 }; // a one-way carriageway is drawn narrower so the gap to its opposite carriageway reads as the median
const MPP_Z0 = 78271.517 * Math.cos((25.03 * Math.PI) / 180); // metres per CSS px at zoom 0 (512 px tiles) at Taipei's latitude
export const metresToPx = (m: number, zoom: number) => (m * 2 ** zoom) / MPP_Z0;

type Stops = [number, number][];
/** Evaluate an `["interpolate", ["exponential"|"linear", b], ["zoom"], z, v, ...]` width at a zoom; null if the shape differs. */
export function readZoomStops(expr: unknown): { base: number; stops: Stops } | null {
  if (typeof expr === 'number')
    return {
      base: 1,
      stops: [
        [0, expr],
        [24, expr],
      ],
    };
  if (!Array.isArray(expr) || expr[0] !== 'interpolate' || !Array.isArray(expr[2]) || expr[2][0] !== 'zoom') return null;
  const kind = expr[1] as unknown[];
  const base = kind[0] === 'exponential' ? Number(kind[1]) : 1;
  const stops: Stops = [];
  for (let i = 3; i + 1 < expr.length; i += 2) {
    if (typeof expr[i] !== 'number' || typeof expr[i + 1] !== 'number') return null;
    stops.push([expr[i] as number, expr[i + 1] as number]);
  }
  return { base, stops };
}
export function evalStops({ base, stops }: { base: number; stops: Stops }, z: number): number {
  if (z <= stops[0]![0]) return stops[0]![1];
  const last = stops[stops.length - 1]!;
  if (z >= last[0]) return last[1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [z0, v0] = stops[i]!,
      [z1, v1] = stops[i + 1]!;
    if (z >= z0 && z <= z1) {
      const t = base === 1 ? (z - z0) / (z1 - z0) : (base ** (z - z0) - 1) / (base ** (z1 - z0) - 1);
      return v0 + (v1 - v0) * t;
    }
  }
  return last[1];
}
const G: unknown[] = ['global-state', STATE_KEY];
/** Keep road widths fixed across the map-to-stop transition. */
function fixedWideWidth(styleMetres: number): unknown[] {
  const out: unknown[] = ['interpolate', ['linear'], ['zoom']];
  for (let z = 10; z <= 22; z += 0.5) out.push(z, metresToPx(styleMetres, z));
  return out;
}

const CLASSIFY: Record<string, { kind: 'major' | 'minor' | 'service'; casing: boolean }> = {
  road_trunk_primary: { kind: 'major', casing: false },
  road_trunk_primary_casing: { kind: 'major', casing: true },
  road_secondary_tertiary: { kind: 'major', casing: false },
  road_secondary_tertiary_casing: { kind: 'major', casing: true },
  road_minor: { kind: 'minor', casing: false },
  road_minor_casing: { kind: 'minor', casing: true },
  road_service_track: { kind: 'service', casing: false },
  road_service_track_casing: { kind: 'service', casing: true },
};
type RoadTone = 'motorway' | 'major' | 'minor' | 'service';
type Tones = Record<RoadTone, string>;
/** Base layers a theme recolours (besides road lines), with the paint property it sets. */
const BASE_PROP = {
  background: 'background-color',
  park: 'fill-color',
  landcover_grass: 'fill-color',
  landcover_wood: 'fill-color',
  landuse_residential: 'fill-color',
  landuse_school: 'fill-color',
  landuse_hospital: 'fill-color',
  water: 'fill-color',
  building: 'fill-color',
  'building-3d': 'fill-extrusion-color',
  park_outline: 'line-color',
  waterway_river: 'line-color',
  waterway_other: 'line-color',
  waterway_tunnel: 'line-color',
} as const;
type BaseLayer = keyof typeof BASE_PROP;
/** One basemap colour scheme: road lines by tone (tunnels separately) and flat colours for the other base layers. */
export interface MapTheme {
  surface: Tones;
  casing: Tones;
  tunnelSurface: Tones;
  tunnelCasing: Tones;
  base: Record<BaseLayer, string>;
  /** Our stop-view road markings, which must stand out on this theme's road surfaces: zebra crossings and two-way centre dashes. */
  marks: { zebra: string; centre: string };
}
export const THEME_IDS = ['sage', 'classic', 'grey'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const isThemeId = (v: unknown): v is ThemeId => typeof v === 'string' && (THEME_IDS as readonly string[]).includes(v);
export const THEMES: Readonly<Record<ThemeId, MapTheme>> = {
  /** The prototype's sage greens (prototype/app/). */
  sage: {
    surface: { motorway: '#7b8f88', major: '#899c96', minor: '#c8d5ca', service: '#d3ddd3' },
    casing: { motorway: '#9db2a8', major: '#a9bdb3', minor: '#c3d6c7', service: '#cfdccf' },
    // tunnels: the same tones washed toward the background, so they read as below ground
    tunnelSurface: { motorway: '#b7c8bf', major: '#bccbc3', minor: '#d3e1d4', service: '#d7e4d7' },
    tunnelCasing: { motorway: '#c3d4ca', major: '#c6d6cc', minor: '#d0dfd1', service: '#d4e2d4' },
    base: {
      background: SAGE,
      park: '#cfe3cb',
      landcover_grass: '#cfe3cb',
      landcover_wood: '#cfe3cb',
      landuse_residential: 'hsla(120,16%,82%,0.45)',
      landuse_school: '#e1e8cf',
      landuse_hospital: '#ecdfe0',
      water: '#bcd8de',
      building: '#f0f5e8',
      'building-3d': '#f0f5e8',
      park_outline: '#c3dcbf',
      waterway_river: '#a9cbd3',
      waterway_other: '#a9cbd3',
      waterway_tunnel: '#a9cbd3',
    },
    marks: { zebra: '#fbfaf2', centre: '#f7f5e5' },
  },
  /** Approximately OpenFreeMap Liberty's own colours (yellow main roads, orange motorways), as the map view looked before the sage theme;
   *  Liberty's zoom ramps (motorways, residential) are flattened to their street-level colour. */
  classic: {
    surface: { motorway: '#fc8', major: '#fea', minor: '#fff', service: '#fff' },
    casing: { motorway: '#e9ac77', major: '#e9ac77', minor: '#cfcdca', service: '#cfcdca' },
    tunnelSurface: { motorway: '#ffdaa6', major: '#fff4c6', minor: '#fff', service: '#fff' },
    tunnelCasing: { motorway: '#e9ac77', major: '#e9ac77', minor: '#cfcdca', service: '#cfcdca' },
    base: {
      background: '#f4f3ee',
      park: '#d8e8c8',
      landcover_grass: 'rgba(176, 213, 154, 1)',
      landcover_wood: 'hsla(98,61%,72%,0.7)',
      landuse_residential: 'hsla(35,57%,88%,0.49)',
      landuse_school: 'rgb(236,238,204)',
      landuse_hospital: '#fde',
      water: 'rgb(158,189,255)',
      building: '#e6e3dc',
      'building-3d': '#e1e3da',
      park_outline: 'rgba(228, 241, 215, 1)',
      waterway_river: '#a0c8f0',
      waterway_other: '#a0c8f0',
      waterway_tunnel: '#a0c8f0',
    },
    marks: { zebra: '#b8b4aa', centre: '#d9b75f' }, // white and cream would vanish on Liberty's white and yellow roads
  },
  /** Neutral greys: the base map steps back so stops, routes and buses carry all the colour. */
  grey: {
    surface: { motorway: '#9a9d9f', major: '#a7aaac', minor: '#d4d6d7', service: '#dcdedf' },
    casing: { motorway: '#b6b9bb', major: '#bfc2c4', minor: '#cdd0d1', service: '#d6d8d9' },
    tunnelSurface: { motorway: '#c9cbcc', major: '#cdd0d1', minor: '#e0e2e3', service: '#e3e5e6' },
    tunnelCasing: { motorway: '#d2d4d5', major: '#d5d7d8', minor: '#dddfe0', service: '#e0e2e3' },
    base: {
      background: '#e9eaea',
      park: '#d8dfda',
      landcover_grass: '#d8dfda',
      landcover_wood: '#d8dfda',
      landuse_residential: 'hsla(0,0%,80%,0.35)',
      landuse_school: '#e2e3df',
      landuse_hospital: '#e8e1e1',
      water: '#c9d3da',
      building: '#f4f4f3',
      'building-3d': '#f4f4f3',
      park_outline: '#cfd6d1',
      waterway_river: '#b9c4cb',
      waterway_other: '#b9c4cb',
      waterway_tunnel: '#b9c4cb',
    },
    marks: { zebra: '#f7f7f7', centre: '#f2f2f2' },
  },
};
/** The theme for the plain map (and route view) and the one for the stop detail view. */
export interface ViewThemes {
  map: ThemeId;
  stop: ThemeId;
}
export const DEFAULT_THEMES: Readonly<ViewThemes> = { map: 'sage', stop: 'sage' };
const CENTRE_MARKS = 'road_centre_marks';
const ROAD_TONE: Record<string, RoadTone> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk_primary: 'major',
  secondary_tertiary: 'major',
  link: 'major',
  minor: 'minor',
  street: 'minor',
  service_track: 'service',
};
/** A base-style layer paint colour a theme sets, and how to read it from a theme. */
export interface ThemeTarget {
  id: string;
  prop: string;
  pick: (t: MapTheme) => string;
}
/** What a theme recolours in this layer: any OpenFreeMap road line (road_, bridge_ or tunnel_ family, surface or casing, and our _ow
 *  one-way twins) or one of the base layers; null for everything else (labels, rail, boundaries, our own layers). */
export function themeTarget(layer: { id: string; type?: string; paint?: Record<string, unknown> }): ThemeTarget | null {
  const { id } = layer;
  if (id === CENTRE_MARKS) return { id, prop: 'line-color', pick: t => t.marks.centre };
  if (layer.type === 'line' && !Object.hasOwn(BASE_PROP, id)) {
    const m = /^(road|bridge|tunnel)_(.+?)(_casing)?(_ow)?$/.exec(id);
    const tone = m && ROAD_TONE[m[2]!];
    if (m && tone) {
      const key = m[1] === 'tunnel' ? (m[3] ? 'tunnelCasing' : 'tunnelSurface') : m[3] ? 'casing' : 'surface';
      return { id, prop: 'line-color', pick: t => t[key][tone] };
    }
    return null;
  }
  if (!Object.hasOwn(BASE_PROP, id)) return null;
  if (BASE_PROP[id as BaseLayer] === 'line-color' && layer.type !== 'line') return null;
  const prop = BASE_PROP[id as BaseLayer];
  if (id === 'building' && layer.paint?.[prop] === undefined) return null; // a flat building layer without a colour keeps the style's
  return { id, prop, pick: t => t.base[id as BaseLayer] };
}
/** Our zebra crossings (backends/gl-js/gl-scene.ts adds the layer): themed like the base layers. */
export const ZEBRA_TARGET: ThemeTarget = { id: 'zebra', prop: 'line-color', pick: t => t.marks.zebra };
/** The paint value for a target: a plain colour when both views share a theme; otherwise a fade between them on the stylized state
 *  (0 = map, 1 = stop), which MapLibre re-evaluates as a stop opens and closes. */
export function themePaint(target: ThemeTarget, themes: ViewThemes): string | unknown[] {
  const a = target.pick(THEMES[themes.map]),
    b = target.pick(THEMES[themes.stop]);
  return a === b ? a : ['interpolate', ['linear'], G, 0, a, 1, b];
}

/** Base-style footpath/sidewalk lines, drawn as dotted white dashes. They read as stray dots at street scale; our own zebra layer is separate and unaffected. */
export const DOTTED_FOOTPATH_LAYERS: ReadonlySet<string> = new Set([
  'road_path_pedestrian',
  'tunnel_path_pedestrian',
  'bridge_path_pedestrian',
  'bridge_path_pedestrian_casing',
]);

/**
 * The base map's points of interest step back for the transit layers (map density review, 2026-12-13): each ranked POI layer starts a
 * zoom later than Liberty's own (15/16/17), shops, food, banks and hotels are not drawn at all (the classes riders navigate by stay:
 * rail, hospitals, schools, parks, town halls, stadiums, museums), and their names are smaller. One-way arrows and footpath names wait for z17.
 */
export const POI_MINZOOM: Readonly<Record<string, number>> = { poi_r1: 16, poi_r7: 17, poi_r20: 18 };
export const POI_DROPPED_CLASSES = [
  'shop',
  'grocery',
  'fast_food',
  'restaurant',
  'cafe',
  'bar',
  'beer',
  'ice_cream',
  'bakery',
  'alcohol_shop',
  'clothing_store',
  'jewelry',
  'hairdresser',
  'laundry',
  'furniture',
  'car',
  'lodging',
  'bank',
];
const LATE_SYMBOLS: Readonly<Record<string, number>> = { road_one_way_arrow: 17, road_one_way_arrow_opposite: 17, 'highway-name-path': 17 };

/** Pure: returns a themed copy of the style (does not mutate the input). */
export function themeStyle(style: any, themes: ViewThemes = DEFAULT_THEMES): any {
  const s = structuredClone(style);
  // The plain map's values: the style starts in them, and MapLibre falls back to these defaults (not to the values set at runtime) when
  // it rebuilds the style (a lost WebGL context, restarted workers), until the app writes its state again (backends/gl-js/map-rebuild.ts). `markers` and `ctxOn`
  // are the stop dots' (backends/gl-js/stop-layer.ts): dots shown, no context dimming the rest.
  s.state = { ...(s.state ?? {}), [STATE_KEY]: { default: 0 }, markers: { default: 1 }, ctxOn: { default: false } };
  s.layers = s.layers.filter((l: any) => !DOTTED_FOOTPATH_LAYERS.has(l.id));
  // OSM's own bus-stop markers compete with ours (a second bus icon beside every TPbus stop): keep airports and rail, drop buses. The
  // ranked POI layers draw every class too (their icon is the class), so bus stops and stations leave those as well.
  const transit = s.layers.find((l: any) => l.id === 'poi_transit');
  if (transit) transit.filter = ['match', ['get', 'class'], ['airport', 'rail'], true, false];
  const keep = ['!', ['match', ['get', 'class'], ['bus', ...POI_DROPPED_CLASSES], true, false]];
  // Shops come back close in (z18): a 7-Eleven or FamilyMart is how riders describe where a stop is (UX review).
  const r20 = s.layers.findIndex((l: any) => l.id === 'poi_r20');
  if (r20 >= 0) {
    const shops = structuredClone(s.layers[r20]);
    shops.id = 'poi_shop';
    shops.minzoom = 18;
    shops.filter = ['all', ['match', ['geometry-type'], ['MultiPoint', 'Point'], true, false], ['==', ['get', 'class'], 'shop']];
    shops.layout = { ...(shops.layout ?? {}), 'text-size': 11 };
    s.layers.splice(r20 + 1, 0, shops);
  }
  for (const l of s.layers) {
    if (l['source-layer'] === 'poi' && l.type === 'symbol' && l !== transit && l.id !== 'poi_shop') {
      l.filter = l.filter ? ['all', l.filter, keep] : keep;
      if (Object.hasOwn(POI_MINZOOM, l.id)) {
        l.minzoom = Math.max(l.minzoom ?? 0, POI_MINZOOM[l.id]!);
        l.layout = { ...(l.layout ?? {}), 'text-size': 11 };
      }
    }
    if (Object.hasOwn(LATE_SYMBOLS, l.id)) l.minzoom = Math.max(l.minzoom ?? 0, LATE_SYMBOLS[l.id]!);
  }
  const stops = [...s.layers];
  const twins: { after: string; layer: any }[] = [];
  for (const l of stops) {
    const id: string = l.id;
    l.paint = l.paint ?? {};
    const road = CLASSIFY[id];
    if (road) {
      const w = readZoomStops(l.paint['line-width']);
      const m = ROAD_M[road.kind];
      if (w) l.paint['line-width'] = fixedWideWidth(m + (road.casing ? 6 : 0));
      if (road.casing && l.paint['line-gap-width'] !== undefined) delete l.paint['line-gap-width'];
      l.layout = { ...(l.layout ?? {}), 'line-cap': 'butt', 'line-join': 'round' };
      if (road.kind === 'major' && w) {
        // one-way carriageways get their OWN layer (static filter) so widths stay layer-level, not per-feature expressions
        const ow = ['match', ['get', 'oneway'], [1, -1], true, false];
        const twin = structuredClone(l);
        twin.id = id + '_ow';
        twin.filter = ['all', l.filter, ow];
        twin.paint['line-width'] = fixedWideWidth(ROAD_M.majorOneway + (road.casing ? 6 : 0));
        l.filter = ['all', l.filter, ['!', ow]];
        twins.push({ after: id, layer: twin });
      }
    } else if (id === 'building-3d') {
      l.paint['fill-extrusion-opacity'] = ['interpolate', ['linear'], G, 0, BUILDING_OPACITY[0], 1, BUILDING_OPACITY[1]];
      // Squat blocks (≈0.3× height, capped) ALWAYS: per-feature height expressions must not depend on global state (re-evaluated for every building per step).
      const H = ['coalesce', ['get', 'render_height'], 10],
        B = ['coalesce', ['get', 'render_min_height'], 0];
      l.paint['fill-extrusion-height'] = ['min', ['*', H, BUILDING_SCALE], BUILDING_CAP_M];
      l.paint['fill-extrusion-base'] = ['min', ['*', B, BUILDING_SCALE], BUILDING_CAP_M];
      l.minzoom = 15;
    }
  }
  for (const { after, layer } of twins) {
    const i = s.layers.findIndex((x: any) => x.id === after);
    s.layers.splice(i + 1, 0, layer);
  }
  // The style hands the flat building layer over to the 3D one at a zoom (z14 in OpenFreeMap's): with the 3D blocks starting later
  // here, the flat layer runs on until they start, so no zoom range is left without buildings.
  const flat = s.layers.find((l: any) => l.id === 'building' && l.type === 'fill'),
    solid = s.layers.find((l: any) => l.id === 'building-3d');
  if (flat && solid && typeof flat.maxzoom === 'number' && flat.maxzoom < (solid.minzoom ?? 0)) flat.maxzoom = solid.minzoom;
  // Dashed centre marks on major roads (stop view only).
  const idx = s.layers.findIndex((l: any) => l.id === 'road_trunk_primary');
  if (idx >= 0)
    s.layers.splice(idx + 1, 0, {
      id: CENTRE_MARKS,
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 14,
      filter: [
        'all',
        ['match', ['get', 'class'], ['primary', 'trunk', 'secondary', 'tertiary'], true, false],
        ['match', ['get', 'brunnel'], ['bridge', 'tunnel'], false, true],
        ['!', ['match', ['get', 'oneway'], [1, -1], true, false]],
      ], // centre dashes only on two-way roads
      layout: { 'line-cap': 'butt' },
      paint: {
        'line-color': THEMES.sage.marks.centre, // replaced by the theme pass below
        'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 20, 1.6],
        'line-dasharray': [4, 4],
        'line-opacity': ['*', 0.75, G],
      },
    });
  // Colours last, so the one-way twins and the centre marks get theirs too. Widths above apply to the road_ layers only; bridges and tunnels keep theirs.
  for (const l of s.layers) {
    const t = themeTarget(l);
    if (t) {
      l.paint[t.prop] = themePaint(t, themes);
      l.paint[`${t.prop}-transition`] = { ...THEME_COLOUR_STEP };
    }
    if (l.type === 'symbol') {
      l.paint['text-opacity-transition'] = { ...LABEL_FADE };
      l.paint['icon-opacity-transition'] = { ...LABEL_FADE };
    }
  }
  s.transition = { ...NO_TRANSITION }; // the scene's own steps show at once, global-state changes included (see NO_TRANSITION)
  return s;
}

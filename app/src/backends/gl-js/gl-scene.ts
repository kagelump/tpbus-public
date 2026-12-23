// The scene GL JS draws over its base map (step 3.6b, moved from MapAdapter): the overlay sources, layers and images, the stop, label,
// bus and signal layers, the context channels (backends/gl-js/context-draw.ts, route-draw.ts), the ride's road ahead, the "you" dot,
// cone and accuracy ring, the base map's colour themes, the lanes' paint and the chevrons' march, the ride profile's map side, and
// what a style rebuild must write again. GlJsRenderer feeds it from the renderer contract's scene through MapLibreDriver and GlSceneFeed
// (backends/gl-js/wire-context.ts turns the wire into the channels); its hit targets (`hitsAt`) and viewport (`setViewport`) are its own.
import type { GeoJSONSource, LineLayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { AppMarker, MarkerCtor } from './map-kit';
import { SignalLayer } from './signal-layer';
import { StopLayer } from './stop-layer';
import { BikeLayer } from './bike-layer';
import { MetroLayer } from './metro-layer';
import { BIKE_DIRECT_PT } from '../../renderer-api/interaction';
import { withLocalCjk } from '../../data/base-style';
import type { AppCamera } from '../../presentation/app-camera';
import type { Place } from '../../core/types';
import { pointAlong } from '../../core/geo';
import { tune, onTune, fadeStops } from '../../ui/tune';
import { iconStyle, YOU_BLUE } from '../../ui/platform-look';
import {
  palOf,
  metresToPx,
  themeTarget,
  themePaint,
  ZEBRA_TARGET,
  PAINT_FADE,
  THEME_COLOUR_STEP,
  STATE_KEY,
  type ThemeTarget,
  type ViewThemes,
} from '../../core/theme';
import { sameData } from '../../core/same-data';
import { LabelLayer } from './labels';
import { ChevronOverlay } from './chevron-overlay';
import { onStyleRebuilt, styleWritable } from './map-rebuild';
import type { RideProfile } from '../../core/ride-power';
import { RideMapProfile, rideMapBaseline, type RideMapTarget } from './ride-map-profile';
import { chevronSlots, marchMetresPerSecond } from '../../core/chevrons';
import { BusLayer } from './bus-layer';
import { RouteFocus, type FocusPill } from './route-focus';
import type { Rect, Seg } from '../../core/stoplabels';
import { coneBands, coneLengthM } from '../../core/cone';
import type { Lang } from '../../core/i18n';
import { perfFlag, tlog } from '../../perf';
import { ROUTE_SELECTION_INK, routeDirectionColour } from '../../core/route-map';
import { TOKENS } from '../../presentation/tokens';
import { PLAN_WALK_COLOR, tripOpen, type SemanticHighlight } from '../../renderer-api';
import { SourceWriter } from './source-writer';
import { routeStopsAt } from './gl-map-driver';
import { addPlanMarks, PLAN_MARKS, planMarkFeatures } from './plan-marks-layer';
import { PlanNames } from './plan-name-sides';
import type { SceneChannels } from '../../presentation/scene-channels';
import { LANE_FADE_M } from '../../presentation/context-channels';
import { routeDraw, routeNamedLids, routePills } from './route-draw';
import {
  bayFeatures,
  crossingFeatures,
  islandFeatures,
  laneDraws,
  laneFeatures,
  sidePills,
  type LaneDraw,
  type PlaceStopStates,
} from './context-draw';
import type { HitTarget, Viewport } from '../../renderer-api';

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
/** Our overlay sources, written through `SourceWriter`: their layers are hidden while they are empty. */
const OVERLAYS =
  'route route-approx route-casing route-stops next-bus islands zebra lanes bays chevs ride-ahead plan-legs you-cone you-acc'.split(' ');

const MARCH_MS = 50;
/** The selected route stop's colour (its `rt-selected` marker), which its dot and the route's pills take. */
const SELECTED_STOP_HEX = '#c7703a';

/** Missing-image resolver for icons OpenFreeMap's style names but its icon sheet lacks: a transparent pixel. */
export function blankImageResolver(map: MapLibreMap): (id: string) => void {
  return id => {
    if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
  };
}

/** What the context's drawing reads beside the channels: the stop layer's dot contexts, the selected side, the lanes' headings. */
export interface ContextExtras {
  /** The stop layer's dot contexts (`placeStopStates`), read when the place stops channel changed. */
  stopStates(): PlaceStopStates;
  /** The open place's selected side (its pill is drawn selected). */
  selectedSide: string | null;
  /** Each side's direction of travel, for its pill (`laneHeadings`), read when the lanes channel changed. */
  laneHeadings(): Map<string, [[number, number], [number, number]]>;
}

export interface GlSceneOptions {
  /** The marker class of the map in use. */
  Marker: MarkerCtor;
  /** The style the map was built with: its symbol and building layers, its theme targets, the ride profile's baseline. */
  style: { layers: { id: string; type: string; source?: string; minzoom?: number; maxzoom?: number }[] };
  /** The themes the style was built in. */
  themes: ViewThemes;
  appCamera: AppCamera;
  places: readonly Place[];
  weightOf: (p: Place) => number;
  lang: Lang;
  /** How strongly the lanes, their bay and chevrons show (0–1). */
  laneStrength(): number;
  /** A route-view gesture holds the camera (the pills wait for it). */
  isRouteGestureActive(): boolean;
  /** A route that failed to draw was cleared: the owner forgets it too, so the same route draws again. */
  onRouteDropped(): void;
}

/** The stop labels' and route pills' margin round what they avoid on the page (the controls, the "you" dot), in px. */
const LABEL_CHROME_PAD = 8;
/** An old fix's dot and ring (style.css `.you.stale`). */
const YOU_STALE = '#8a9aa8';
/** The "you" dot's drawn size (style.css `.you-dot`: 16 px and a 3 px border). */
const YOU_DOT_PX = 22;
const padRect = (r: Rect, pad: number): Rect => ({ x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad, y1: r.y1 + pad });

/** The overlays GL JS draws over its base map, and their state (see the file comment). */
export class GlScene {
  readonly buses: BusLayer;
  readonly signals: SignalLayer;
  readonly bikes: BikeLayer;
  /** The MRT layer (contract §21): style layers below the base labels, from the page's MetroStyle. */
  readonly metro: MetroLayer;
  readonly stops: StopLayer;
  readonly labels: LabelLayer;
  private planNames: PlanNames;
  readonly routeFocus: RouteFocus;
  /** Every write to our overlay sources goes through this: it drops writes that change nothing and hides an empty source's layers. */
  readonly sources: SourceWriter;
  private buildingLayer: string;
  /** The selected direction's marching chevrons, on a canvas above the map; null with `?nochevoverlay` (the symbol layer draws them). */
  private chevOverlay: ChevronOverlay | null = null;
  /** The context channels last drawn (null: none yet): `drawContext` redraws only the channels that changed. */
  drawn: SceneChannels | null = null;
  /** The extras the last context was drawn with. */
  private extras: ContextExtras | null = null;
  /** Basemap colour themes for the map and stop views. */
  private themes: ViewThemes;
  /** The base-style layer colours the themes set, found once in the loaded style, plus our zebra crossings. */
  private themeTargets: ThemeTarget[];
  /** The themes the map's paint currently shows. */
  private paintedThemes: ViewThemes;
  /** The context and selected stops' dots over the bus canvas, and the route's pills (`drawRoutePills`). */
  private routeDotMarkers: AppMarker[] = [];
  private routePillMarkers: AppMarker[] = [];
  private routeDrawable = false;
  private routeApproximateGeometry = false;
  private routeFocusVisible = true;
  /** The ride profile's map side (backends/gl-js/ride-map-profile.ts). */
  private rideMap: RideMapProfile;
  private readonly Marker: MarkerCtor;

  /** The options but the first place list, which is the stop layer's (kept here it would hold a replaced index alive). */
  private readonly opts: Omit<GlSceneOptions, 'places' | 'weightOf'>;

  constructor(
    readonly map: MapLibreMap,
    options: GlSceneOptions,
  ) {
    const { places, weightOf, ...opts } = options;
    this.opts = opts;
    const m = map,
      style = opts.style,
      t0 = performance.now(),
      cc = ['match', ['get', 'ci'], ...[0, 1, 2, 3, 4].flatMap(i => [i, palOf(i).c]), palOf(0).c] as any;
    this.Marker = opts.Marker;
    this.themes = { ...opts.themes };
    this.paintedThemes = { ...opts.themes };
    this.themeTargets = [...style.layers.map(themeTarget).filter((t: ThemeTarget | null): t is ThemeTarget => !!t), ZEBRA_TARGET];
    this.buildingLayer = style.layers.find(l => l.type === 'fill-extrusion')?.id ?? 'building-3d';
    this.rideMap = new RideMapProfile(map as unknown as RideMapTarget, rideMapBaseline(style), () => styleWritable(map));
    this.routeFocus = new RouteFocus(
      lngLat => this.map.project(lngLat),
      () => opts.isRouteGestureActive(),
      () => this.stops?.requestPlace(),
    );
    this.sources = new SourceWriter({
      writable: () => styleWritable(m),
      getSource: id => m.getSource<GeoJSONSource>(id),
      getLayer: id => m.getLayer(id),
      setLayoutProperty: (id, name, value) => m.setLayoutProperty(id, name, value),
    });
    m.addSource('route', { type: 'geojson', data: EMPTY });
    m.addSource('route-approx', { type: 'geojson', data: EMPTY });
    m.addSource('route-casing', { type: 'geojson', data: EMPTY });
    m.addSource('route-stops', { type: 'geojson', data: EMPTY });
    m.addSource('next-bus', { type: 'geojson', data: EMPTY });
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
        'line-color': themePaint(ZEBRA_TARGET, this.paintedThemes) as NonNullable<LineLayerSpecification['paint']>['line-color'],
        'line-width': wPx(3.6),
        'line-dasharray': [0.25, 0.25],
        'line-opacity': 0,
      },
    });
    m.setPaintProperty('zebra', 'line-color-transition', THEME_COLOUR_STEP); // a theme colour like the base map's (core/theme.ts)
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
    // The route view's next bus: its road from the first stop ahead of it to the selected stop (the scene's `nextBus` line), bold in the
    // approach colour on a white casing over the route line and under its stop dots, as the native maps draw it. The bus layer draws the
    // moving rest, from the bus to that first stop (bus-layer.ts `drawApproach`).
    m.addLayer({
      id: 'next-bus-casing',
      type: 'line',
      source: 'next-bus',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9 },
    });
    m.addLayer({
      id: 'next-bus',
      type: 'line',
      source: 'next-bus',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': TOKENS.bus.approachHex, 'line-width': 6 },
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
    this.addPlanLegs();
    this.addRideAhead();
    // The "you" view cone is a ground wedge in map space, so the map's own pitch, bearing and perspective foreshorten it. It goes just above the
    // base map's 3D buildings (they would otherwise hide it) and below the base map's symbols, so labels stay legible, and below every TPBUS overlay.
    const you = YOU_BLUE[iconStyle()]; // the platform's you-are-here blue, as the DOM dot (style.css --you)
    m.addSource('you-cone', { type: 'geojson', data: EMPTY });
    m.addSource('you-acc', { type: 'geojson', data: EMPTY });
    const baseLayers = m.getStyle().layers;
    let lastExtrusion = -1;
    for (let i = 0; i < baseLayers.length; i++) if (baseLayers[i]!.type === 'fill-extrusion') lastExtrusion = i;
    m.addLayer(
      { id: 'you-cone', type: 'fill', source: 'you-cone', paint: { 'fill-color': you, 'fill-opacity': ['get', 'a'] as any } },
      baseLayers[lastExtrusion + 1]?.id,
    );
    m.addLayer(
      {
        id: 'you-acc',
        type: 'fill',
        source: 'you-acc',
        paint: {
          'fill-color': ['case', ['get', 'stale'], YOU_STALE, you] as any,
          'fill-opacity': 0.1,
          'fill-outline-color': ['case', ['get', 'stale'], `${YOU_STALE}55`, `${you}55`] as any,
        },
      },
      'you-cone',
    );
    // Each overlay source starts empty: hide its layers until it holds something (source-writer.ts says why).
    const order = m.getLayersOrder(),
      layersOf = (id: string) => order.filter(l => m.getLayer(l)?.source === id);
    for (const id of OVERLAYS) this.sources.track(id, layersOf(id));
    this.signals = new SignalLayer(m, blankImageResolver(m), opts.appCamera); // above the lane highlights and the base map; stop dots and labels (added later) sit above it
    this.buses = new BusLayer(m, 'sig-foot-l'); // the report dots paint BELOW the lights; the bus dots and labels live on the canvas, above the map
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
    this.stops = new StopLayer(m, 'bus-label', opts.appCamera);
    this.stops.setPlaces(places, weightOf);
    this.stops.setLanguage(opts.lang); // dots and a few labels: above the lights, below the bus labels
    this.bikes = new BikeLayer(m, 'stop-halo', withLocalCjk(['Noto Sans Bold'])); // above the lights, below the stop dots and labels: a stop wins where both sit
    this.metro = new MetroLayer(m);
    this.sources.track(PLAN_MARKS, addPlanMarks(m)); // over the stops and lines
    this.planNames = new PlanNames(m, marks => this.sources.write(PLAN_MARKS, marks));
    tlog('map: stop layer ready', t0);
    this.labels = new LabelLayer(m, this.Marker);
    if (!perfFlag('nochevoverlay')) this.chevOverlay = new ChevronOverlay(m);
    m.setGlobalStateProperty(STATE_KEY, 0); // the map view until a stop is opened
    onStyleRebuilt(m, () => this.restoreAfterRebuild());
    for (const l of ['rt-stop', 'rt-hit']) {
      m.on('mouseenter', l, () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', l, () => (m.getCanvas().style.cursor = ''));
    }
    m.on('mouseenter', 'stop-dot', () => (m.getCanvas().style.cursor = 'pointer'));
    m.on('mouseleave', 'stop-dot', () => (m.getCanvas().style.cursor = ''));
    m.on('zoom', () => this.paintYouCone()); // the cone is sized in pixels, so it follows zoom (writeCone skips unchanged wedges)
    m.on('moveend', () => {
      this.routeFocus.solve();
    }); // the bus layer may be paused: settle the pills on every finished move
    this.paintLanes();
    onTune(k => {
      if (k === 'unselDim' || k === 'chevSpacingM' || k === '*') this.drawLanes(this.drawn?.lanes ?? []);
      if (k === 'chevMarch' || k === '*') this.startMarch();
      if (k === 'islDim' || k === '*') this.drawIslands(this.drawn?.islands ?? []);
      this.paintLanes();
      if (k.startsWith('label') || k.startsWith('fade') || k === 'washWidth' || k === '*') this.labels.schedule(0, 'tuning');
    });
  }

  /**
   * The ride's line, as a map line under the 3D buildings (a canvas path would be drawn over them): the road ahead of the followed bus, or,
   * while the bus is off its route, the whole route muted (thin and faint, so it reads as where the bus is meant to go, not where it is).
   * Moved from main.ts (step 3.6b): drawn from the ride-ahead channel on both feeders.
   */
  /** The journey planner's option lines (features/plan), under the 3D buildings like the ride's line. */
  private addPlanLegs() {
    const m = this.map;
    m.addSource('plan-legs', { type: 'geojson', data: EMPTY });
    const below = this.buildingLayerId(),
      walk = ['boolean', ['get', 'walk'], false],
      sel = ['boolean', ['get', 'sel'], true];
    m.addLayer(
      {
        id: 'plan-legs-casing',
        type: 'line',
        source: 'plan-legs',
        filter: ['!', walk] as any,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 6, 17, 12] as any,
          'line-opacity': ['case', sel, 1, 0] as any,
        },
      },
      below,
    );
    m.addLayer(
      {
        id: 'plan-legs',
        type: 'line',
        source: 'plan-legs',
        filter: ['!', walk] as any,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          // Options not chosen are thin and grey (design review 2026-12-11): colour belongs to the one being read.
          'line-color': ['case', sel, ['get', 'color'], '#9aa3ab'] as any,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['case', sel, 3.5, 2], 17, ['case', sel, 7, 4]] as any,
          'line-opacity': ['case', sel, 1, 0.6] as any,
        },
      },
      below,
    );
    m.addLayer(
      {
        id: 'plan-legs-walk',
        type: 'line',
        source: 'plan-legs',
        filter: walk as any,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#5b6670', 'line-width': 3, 'line-dasharray': [0.5, 2], 'line-opacity': ['case', sel, 0.9, 0.4] as any },
      },
      below,
    );
  }

  private addRideAhead() {
    const m = this.map;
    m.addSource('ride-ahead', { type: 'geojson', data: EMPTY });
    const below = this.buildingLayerId(),
      muted = ['boolean', ['get', 'muted'], false],
      width = (...stops: [number, number, number][]) =>
        ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, w, mutedW]) => [z, ['case', muted, mutedW, w]])] as any;
    m.addLayer(
      {
        id: 'ride-ahead-casing',
        type: 'line',
        source: 'ride-ahead',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': width([15, 7, 6], [18, 13, 10], [19, 18, 13]),
          'line-opacity': ['case', muted, 0.7, 1] as any,
        },
      },
      below,
    );
    m.addLayer(
      {
        id: 'ride-ahead',
        type: 'line',
        source: 'ride-ahead',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': TOKENS.bus.approachHex,
          'line-width': width([15, 4, 3], [18, 8, 5], [19, 12, 7]),
          'line-opacity': ['case', muted, 0.55, 1] as any,
        },
      },
      below,
    );
  }

  // ---- The base map's colours ----

  /** Recolour the basemap for new map and stop view themes. */
  setThemes(themes: ViewThemes) {
    this.themes = { ...themes };
    this.paintThemes();
  }
  private paintThemes() {
    const want = this.themes,
      had = this.paintedThemes;
    if ((had.map === want.map && had.stop === want.stop) || !styleWritable(this.map)) return; // restoreAfterRebuild paints them
    const m = this.map;
    type Paint = Parameters<MapLibreMap['setPaintProperty']>;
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
      type Paint = Parameters<MapLibreMap['setPaintProperty']>;
      for (const t of this.themeTargets)
        if (m.getLayer(t.id)) m.setPaintProperty(t.id, `${t.prop}-transition` as Paint[1], THEME_COLOUR_STEP as Paint[2]);
    };
    m.once('render', restore);
  }

  /** The stop layer's language. */
  setLanguage(lang: Lang) {
    this.stops.setLanguage(lang);
  }

  /** The base map's 3D building layer, for a layer that must draw under the buildings; undefined when the style has none. */
  buildingLayerId(): string | undefined {
    return this.map.getLayer(this.buildingLayer) ? this.buildingLayer : undefined;
  }

  // ---- The context channels ----

  /**
   * Draw the scene's context channels (presentation/scene-channels.ts), as the native host draws them: the place stops channel's sides
   * as the stop layer's dot contexts, the lanes and bay, the islands, the crossings, the boarding-side pills, the ride's road ahead and
   * the route (its lines, stops and pills: `drawRoute`) and its next bus's line. Each channel is redrawn only when it is a new object (the
   * builders keep an unchanged channel's identity). The next bus's road from the bus to that line is the bus layer's (it moves with the bus).
   */
  drawContext(ch: SceneChannels, extras: ContextExtras) {
    const was = this.drawn;
    this.drawn = ch;
    this.extras = extras;
    if (ch.placeStops !== was?.placeStops) this.stops.setContext({ sides: extras.stopStates() });
    if (ch.lanes !== was?.lanes) this.drawLanes(ch.lanes);
    if (ch.islands !== was?.islands) this.drawIslands(ch.islands);
    if (ch.crossings !== was?.crossings) this.sources.write('zebra', crossingFeatures(ch.crossings));
    if (ch.callouts !== was?.callouts) {
      const pills = sidePills(ch.callouts);
      if (pills.length) this.labels.set(pills, extras.selectedSide);
      else this.labels.clear();
    }
    if (ch.rideAhead !== was?.rideAhead) this.drawRideAhead(ch.rideAhead);
    if (ch.planLegs !== was?.planLegs) this.drawPlanLegs(ch.planLegs);
    if (ch.nextBus !== was?.nextBus)
      this.sources.write('next-bus', {
        type: 'FeatureCollection',
        features: ch.nextBus.map(h => ({
          type: 'Feature' as const,
          properties: {},
          geometry: { type: 'LineString' as const, coordinates: h.points.map(p => [p[0], p[1]]) },
        })),
      });
    if (ch.route !== was?.route) this.drawRoute(ch);
    // The route's pills come from the callouts too: they change with the route and with the focus (hidden: the ride destination's only).
    if (ch.route && (ch.route !== was?.route || ch.callouts !== was?.callouts)) this.drawRoutePills(ch);
  }
  /** The journey planner's option lines, each leg in its palette colour, walks (the neutral slot) dashed; and the trip's marks. */
  private drawPlanLegs(legs: SceneChannels['planLegs']) {
    const pal = TOKENS.palette,
      color = (h: SemanticHighlight) =>
        h.colour && /^#[0-9a-fA-F]{6}$/.test(h.colour) ? h.colour : pal[(((h.colorIndex ?? 0) % pal.length) + pal.length) % pal.length]!;
    this.stops.setHidden(tripOpen(legs)); // the trip's own stops only
    this.planNames.set(planMarkFeatures(legs, color));
    this.sources.write('plan-legs', {
      type: 'FeatureCollection',
      features: legs
        .filter(h => h.kind === 'planLeg')
        .map(h => ({
          type: 'Feature' as const,
          properties: {
            color: color(h),
            walk: h.colorIndex === PLAN_WALK_COLOR,
            sel: h.selected !== false,
          },
          geometry: { type: 'LineString' as const, coordinates: h.points.map(p => [p[0], p[1]]) },
        })),
    });
  }
  /** The ride-ahead channel: the road ahead of the followed bus, or the whole route muted. */
  private drawRideAhead(ahead: SceneChannels['rideAhead']) {
    this.sources.write('ride-ahead', {
      type: 'FeatureCollection',
      features: ahead.map(h => ({
        type: 'Feature' as const,
        properties: { muted: !h.selected },
        geometry: { type: 'LineString' as const, coordinates: h.points.map(p => [p[0], p[1]]) },
      })),
    });
  }
  /** Prepared lane pieces for drawing: cut to the fade length, with cumulative metres for chevron placement. */
  /** The lanes as drawn (empty-overlay-sources reads them through the diagnostics' `gl().scene`). */
  laneDraw: LaneDraw[] = [];
  /** The lanes channel: the lanes, the bay, their chevrons, and the lanes and headings the pills keep clear of. */
  private drawLanes(lanes: SceneChannels['lanes']) {
    this.laneDraw = laneDraws(lanes);
    this.sources.write('lanes', laneFeatures(this.laneDraw));
    // Boarding bay: buses stop with the pole at their front door, so the bay runs back along the approach ('in') and a few metres past the pole.
    this.sources.write('bays', bayFeatures(lanes));
    this.setChevronPoints(0, !this.chevOverlay);
    this.chevOverlay?.setLanes(this.laneDraw.filter(d => d.sel));
    this.startMarch();
    // labels go on the building side of each stop: the right of its direction of travel
    this.labels.setLanes(this.laneDraw.map(lane => ({ coords: lane.coords, dim: lane.sel ? 1 : tune.unselDim!, width: lane.w })));
    this.labels.setHeadings(this.extras?.laneHeadings() ?? new Map());
  }
  /** The islands channel (mapped OSM bus platforms near the selected place; 4.5 m drawing width is exaggerated for legibility, like the roads; geometry is unmodified OSM): each platform in the colour of the side it serves; the selected side's full strength, the others `islDim`. */
  private drawIslands(islands: SceneChannels['islands']) {
    this.sources.write('islands', islandFeatures(islands, tune.islDim!));
  }

  /** How strongly the stop view's extras show (islands, crossings, the lanes outside the card in view, the side pills): 0–1. */
  setExtras(v: number) {
    const m = this.map;
    m.setPaintProperty('isl-area', 'fill-opacity', ['*', ['get', 'dim'], v]);
    m.setPaintProperty('zebra', 'line-opacity', 0.92 * v);
    this.paintLaneOpacity();
    m.setPaintProperty('isl-shadow', 'line-opacity', ['*', ['get', 'dim'], 0.95 * v]);
    m.setPaintProperty('isl-top', 'line-opacity', ['*', ['get', 'dim'], v]);
    m.setPaintProperty('isl-edge', 'line-opacity', ['*', ['get', 'dim'], v]);
    this.labels.setStylized(v);
    this.startMarch();
  }

  // ---- The route ----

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
  setRouteFocusVisible(visible: boolean) {
    if (this.routeFocusVisible === visible) return;
    this.routeFocusVisible = visible;
    this.applyRouteFocusVisibility();
  }
  applyRouteFocusVisibility() {
    if (!this.map.getLayer('rt-context')) return;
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
        this.sources.write(id, EMPTY);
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
  /** Clear the route overlay and the stop layer's route context, and forget the drawn route (the same input draws again). Never throws. */
  dropRoute() {
    try {
      if (this.drawn) this.drawn = { ...this.drawn, route: null };
      // The owner drops it too, as a route closed: the focus shows again in the channels as in this map's paint (`clearRouteOverlay`).
      this.opts.onRouteDropped();
      this.clearRouteOverlay();
      this.stops.setContext({ route: null, routeTerminals: new Set(), pillLids: null }, false);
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
      this.stops.setContext({ route: null, routeTerminals: new Set(), pillLids: null }, false);
      return;
    }
    try {
      const d = routeDraw(ch.route);
      // Route mode paints the route's own stops (rt-*): the unified renderer hides exactly those dots
      // (no double-draw) while the surrounding city stops stay visible and tappable — the route's
      // place-prompt taps need them. The channel keeps owning dot visibility.
      this.stops.setContext(d.stopContext, true);
      this.routeApproximateGeometry = d.approximate;
      this.sources.write('route', d.line);
      this.sources.write('route-approx', d.approx);
      this.sources.write('route-casing', d.casing);
      this.sources.write('route-stops', d.stops);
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
   * the native map. The stop layer leaves their names to them.
   */
  private drawRoutePills(ch: SceneChannels) {
    if (!ch.route || this.drawn?.route !== ch.route) return; // no route, or its drawing failed (`dropRoute`)
    try {
      const pills = routePills(ch.route, ch.callouts, ch.routeStops);
      this.stops.setContext({ pillLids: routeNamedLids(pills) });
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
        pill.style.setProperty('--p', ROUTE_SELECTION_INK); // white name text at >= 4.5:1; the dot keeps SELECTED_STOP_HEX
        anchor.appendChild(pill);
        this.routePillMarkers.push(
          new this.Marker({ element: anchor, anchor: 'center', subpixelPositioning: true }).setLngLat(label.lngLat).addTo(this.map),
        );
        focus.push({
          key: `${label.role}:${label.locationId}`,
          calloutId: label.calloutId,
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
  /** What the route view draws over the map's stop labels: pills, stop dots, the next bus, its chip and the approach path. */
  routeOverlayObstacles(): { rects: Rect[]; segs: Seg[] } {
    const bus = this.buses.labelObstacles();
    return { rects: [...this.routeFocus.obstacles(), ...(bus?.rects ?? [])], segs: bus?.segs ?? [] };
  }

  // ---- Lanes and chevrons ----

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
  paintLaneOpacity() {
    const m = this.map,
      st = this.opts.laneStrength(),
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
    this.sources.write('chevs', { type: 'FeatureCollection', features: fs });
  }
  /** Slowly march the selected direction's chevrons (MARCH_MS: ~20 fps canvas redraws, only while the stop view shows a selected lane; never under reduced motion). */
  private marching = false;
  private marchPaused = false;
  /** Freeze the chevron march while the sheet is being dragged or settling (the host's `setMarchPaused` reaches it through `overlays`; with `?nochevoverlay` each step is a `setData` and a map repaint). */
  setMarchPaused(v: boolean) {
    this.marchPaused = v;
  }
  startMarch() {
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
      if (speed <= 0 || reduced() || this.opts.laneStrength() < 0.5 || !this.laneDraw.some(d => d.sel)) {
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

  // ---- You ----

  /** "You are here" dot (decorative: nearby is announced through the hint). In memory only; null removes it. With a compass heading it grows a view cone (a map-space wedge). */
  private youMarker: AppMarker | null = null;
  private youPos: [number, number] | null = null;
  private youHeading: number | null = null;
  private coneKey = '';
  /** `accuracyM`: drawn as a pale ring of that radius (from 10 m up). `stale`: an old or saved fix, drawn as a grey dot until a fresh one. */
  setYou(lonLat: [number, number] | null, opts: { accuracyM?: number | null; stale?: boolean } = {}) {
    this.labels.setAvoid(lonLat); // pills keep clear of the dot
    this.planNames.you = lonLat;
    this.youPos = lonLat;
    // The stop labels keep clear of it too: placed again when it comes, goes, or has moved more than its radius since (not for GPS jitter).
    const was = this.youLabelled,
      now = this.youObstacle();
    if (!was !== !now || (was && now && Math.hypot(now.x0 - was.x0, now.y0 - was.y0) > YOU_DOT_PX / 2)) this.stops.schedule();
    this.youAccuracy = lonLat ? (opts.accuracyM ?? null) : null;
    this.youStale = !!opts.stale;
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
    this.youMarker.getElement().classList.toggle('stale', this.youStale);
    this.paintYouCone();
  }
  /** The "you" dot's obstacle as the stop labels last read it (their placement, at its camera). */
  private youLabelled: Rect | null = null;
  /** Where the "you" dot is on screen, with the labels' margin round it; null with no dot. */
  private youObstacle(): Rect | null {
    if (!this.youPos) return null;
    const q = this.map.project(this.youPos),
      r = YOU_DOT_PX / 2 + LABEL_CHROME_PAD;
    return { x0: q.x - r, y0: q.y - r, x1: q.x + r, y1: q.y + r };
  }
  private youAccuracy: number | null = null;
  private youStale = false;
  private accKey = '';
  /** The accuracy ring: a circle in metres on the ground, so it scales with zoom by itself. */
  private paintYouAccuracy() {
    const pos = this.youPos,
      r = this.youAccuracy;
    const show = !!pos && r !== null && Number.isFinite(r) && r >= 10 && r <= 5000;
    const key = show ? `${pos![0]},${pos![1]},${Math.round(r!)},${this.youStale}` : '';
    if (key === this.accKey) return;
    this.accKey = key;
    this.sources.write('you-acc', show ? { type: 'FeatureCollection', features: [accuracyCircle(pos!, r!, this.youStale)] } : EMPTY);
  }
  /** Phone compass heading in degrees clockwise from north (null = unknown). */
  setHeading(deg: number | null) {
    this.youHeading = deg;
    this.paintYouCone();
  }
  /** Redraw the cone for the current dot, heading and zoom; no dot or no usable heading removes it. Skips the map's source update when the wedge is unchanged. */
  private paintYouCone() {
    const pos = this.youPos,
      heading = this.youHeading;
    if (!pos || heading === null || !Number.isFinite(heading) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) {
      if (this.coneKey) {
        this.coneKey = '';
        this.sources.write('you-cone', EMPTY);
      }
      return;
    }
    const len = coneLengthM(pos[1], this.map.getZoom()),
      key = `${pos[0]},${pos[1]},${heading},${Math.round(len * 10)}`;
    if (key === this.coneKey) return;
    this.coneKey = key;
    this.sources.write('you-cone', { type: 'FeatureCollection', features: coneBands(pos, heading, len) });
  }

  // ---- The ride profile ----

  /**
   * The follow-a-bus ride's profile (core/ride-power.ts), or null when the ride ends: the map side (flat buildings, tile level of detail,
   * pixel ratio, hidden symbols; restored after a style rebuild).
   */
  setRideProfile(p: RideProfile | null) {
    this.rideMap.set(p);
  }
  /** The ride profile's map side only (the gl feeder: its render profile's power). */
  setMapProfile(p: RideProfile | null) {
    this.rideMap.set(p);
  }

  // ---- The gl feeder: the viewport, hit targets, signals ----

  /**
   * The renderer's viewport (the gl feeder): the stop labels keep clear of the controls drawn over the map (`inputExclusionRects`), the
   * lights' and the route view's own marks, inside the framing band; the route view's pills keep to the same band and clear of the same
   * controls.
   */
  /** The room `setViewport` last gave the labels and pills. */
  private viewportRoom: { band: object; rects: object[] } | null = null;
  setViewport(vp: Viewport) {
    const f = vp.framingInsets,
      band = { x0: f.left, y0: f.top, x1: vp.widthPt - f.right, y1: vp.heightPt - f.bottom },
      rects = vp.inputExclusionRects.map(r => ({ x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height }));
    if (this.viewportRoom && sameData(this.viewportRoom, { band, rects })) return; // the labels' room is unchanged: no new placement
    this.viewportRoom = { band, rects };
    this.planNames.schedule();
    this.bikes.labelTop = band.y0;
    // The stop labels and the route view's pills keep a margin round the controls (a pill flush against a FAB's edge read as part of it),
    // and the labels keep clear of the "you" dot (a marker over the map, which the viewport, measuring the page's chrome, leaves out): the
    // room the page gave them before the renderer contract.
    const chrome = rects.map(r => padRect(r, LABEL_CHROME_PAD));
    this.routeFocus.setChrome({ band, rects: chrome });
    this.stops.getObstacles = () => {
      const route = this.routeOverlayObstacles(),
        you = (this.youLabelled = this.youObstacle());
      return {
        rects: [
          ...chrome,
          ...(you ? [you] : []),
          ...this.signals.obstacleRects(),
          ...this.bikes.obstacleRects(),
          ...this.metro.obstacleRects(),
          ...route.rects,
        ],
        segs: route.segs,
        band: { ...band, x0: band.x0 + 8, x1: band.x1 - 8 },
      };
    };
    this.stops.schedule(0);
  }

  /**
   * The scene's targets at a screen point (the gl feeder's hit source, contract §7): the route's and the boarding sides' pills
   * (callouts, by their ids), the route's stops as the wire draws them (the host absorbs a tap where it hides a focus stop), the stop dots and
   * names, and a signal light. The presenter ranks them; the stop dots are all given, so it can offer a chooser.
   */
  hitsAt(point: { x: number; y: number }): HitTarget[] {
    const hits: HitTarget[] = [];
    const pill = this.routeFocus.pillAt(point);
    if (pill) hits.push({ kind: 'callout', id: pill.calloutId, screenDistancePt: 0 });
    const near = routeStopsAt(this.map, point).nearest;
    if (near?.properties?.loc) {
      const p = near.properties,
        direction = Number(p.dir) === 1 ? 1 : 0,
        occurrence = Number(p.occ),
        drawn = this.drawn?.routeStops.find(
          s => s.routeOccurrence?.direction === direction && s.routeOccurrence.occurrence === occurrence && s.locationId === String(p.loc),
        );
      hits.push({
        kind: 'routeStop',
        routeId: drawn?.routeOccurrence?.routeId ?? `dir:${direction}`, // the route the scene drew the stop for (the presenter checks it)
        direction,
        occurrence,
        locationId: String(p.loc),
        screenDistancePt: near.distance,
      });
    }
    for (const d of this.stops.dotsAt(point.x, point.y, 24))
      hits.push({ kind: 'stop', placeId: d.pid, locationId: d.lid, screenDistancePt: Math.hypot(d.x - point.x, d.y - point.y) });
    const bike = this.bikes.pick(point);
    const label = this.stops.labelAt(point.x, point.y);
    if (label && !hits.some(h => h.kind === 'stop' && h.locationId === label.lid)) {
      // A name tapped is the stop (distance 0), unless the tap is on a bike badge under that name (§20): then the stop counts from its
      // marker, as on iOS, so the badge wins.
      const onBadge = bike && bike.screenDistancePt <= BIKE_DIRECT_PT && label.at;
      const d = onBadge ? Math.hypot(label.at!.x - point.x, label.at!.y - point.y) : 0;
      hits.push({ kind: 'stop', placeId: label.pid, locationId: label.lid, screenDistancePt: d });
    }
    if (bike) hits.push({ kind: 'bikeStation', id: bike.id, screenDistancePt: bike.screenDistancePt });
    const head = this.signals.pick(point);
    if (head) {
      // the scene's own head id: the presenter checks it against the scene and hands it to `onSignalTap`
      const at = this.map.project([head.lon, head.lat]);
      hits.push({ kind: 'signal', id: head.id, screenDistancePt: Math.hypot(at.x - point.x, at.y - point.y) });
    }
    return hits;
  }

  // ---- After MapLibre rebuilds its style (a lost WebGL context, restarted workers: backends/gl-js/map-rebuild.ts) ----

  /**
   * The rebuilt style has our sources, layers (with the paint set at runtime) and images as they were when it was lost, but none of the
   * global or feature state, and writes made meanwhile went nowhere. Write everything this scene and its layers keep again, so the next
   * write finds the map as their shadow copies say it is.
   */
  private restoreAfterRebuild() {
    this.sources.afterRebuild(); // our overlay sources: what was written while the style was gone, and their layers' visibility
    this.coneKey = this.accKey = '';
    this.paintYouCone();
    this.paintYouAccuracy();
    this.map.setGlobalStateProperty(STATE_KEY, 0); // MapLibre's style snapshot drops global state: gl only ever draws the map view's colours
    this.paintThemes();
    if (this.routeDrawable) this.applyRouteFocusVisibility(); // shown or hidden while the style was gone (setRoute paints a new route)
    this.stops.restoreMapState();
    this.signals.restoreMapState();
    this.bikes.restoreMapState();
    this.metro.restoreMapState();
    this.buses.restoreMapState();
    this.rideMap.restored(); // the snapshot may hold either profile's values: write the wanted one in full
  }
}

/** A ground circle of `r` metres around `[lon, lat]`. */
function accuracyCircle([lon, lat]: [number, number], r: number, stale: boolean): GeoJSON.Feature {
  const n = 48,
    mLat = 111320,
    mLon = 111320 * Math.cos((lat * Math.PI) / 180),
    ring: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    ring.push([lon + (r * Math.sin(a)) / mLon, lat + (r * Math.cos(a)) / mLat]);
  }
  return { type: 'Feature', properties: { stale }, geometry: { type: 'Polygon', coordinates: [ring] } };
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

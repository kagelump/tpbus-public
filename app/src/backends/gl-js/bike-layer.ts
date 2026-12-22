// The YouBike stations on the GL JS map (contract §20): one marker per station from the app's bike catalog (core/bike-stations.ts),
// drawn from BIKE_MIN_ZOOM up while the scene's `bikes` part is visible; the tapped station ringed, with the page's label beside it. A
// generic bicycle glyph on a round badge: not the operator's logo (a registered trademark). The badges sit below the stop dots and
// labels; the label sits above them, so it always shows once tapped.
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { BikeStation } from '../../core/bike-stations';
import { BIKE_FADE_ZOOM, BIKE_MIN_ZOOM } from '../../core/bike-zoom';
import type { BikeCountsState, BikeStationsState } from '../../renderer-api';
import { styleWritable } from './map-rebuild';

export const BIKE_SOURCE = 'bikes';
export const BIKE_COUNT_SOURCE = 'bike-counts';
export const BIKE_LAYERS = ['bike-ring', 'bike-icon', 'bike-count-dot', 'bike-count', 'bike-label'] as const;
/** From this zoom a counted station's badge is a pill with its number; below it, a plain disc in the count's tone. */
export const BIKE_COUNT_ZOOM = 16.5;
const IMAGE = 'bike-badge';
import { BIKE_BLUE, BIKE_INK } from '../../ui/bike-glyph';
/** Pixels round a tap that still find a badge: a 44 pt target (stops still win where both are hit). */
const HIT_PX = 22;

type Box = { x0: number; y0: number; x1: number; y1: number };
/** The tapped station's label (`bike-label`): its type size by zoom, wrap width, line height and how far under the badge it starts, in ems. */
const LABEL_SIZE: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 13, 18, 14];
const LABEL_MAX_EM = 18, // features/bikes/controller.ts LABEL_MAX_EM: the count line fits on one line
  LABEL_LINE_EM = 1.25,
  LABEL_TOP_EM = 1.15;
/** The label's box on screen, under (or `above`) the badge at `at` (px): widths estimated as in the controller, CJK and full-width 1 em,
 *  the rest 0.6. */
export function bikeLabelBox(at: { x: number; y: number }, label: string, zoom: number, above = false): Box {
  const px = 13 + Math.min(1, Math.max(0, (zoom - BIKE_MIN_ZOOM) / 3));
  let widest = 0,
    lines = 0;
  for (const line of label.split('\n')) {
    let w = 0;
    for (const ch of line) w += ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.6;
    widest = Math.max(widest, Math.min(w, LABEL_MAX_EM));
    lines += Math.max(1, Math.ceil(w / LABEL_MAX_EM));
  }
  const half = (widest * px) / 2 + 2, // 2 px: the halo
    near = LABEL_TOP_EM * px - 2,
    far = near + lines * LABEL_LINE_EM * px + 4;
  return { x0: at.x - half, x1: at.x + half, y0: above ? at.y - far : at.y + near, y1: above ? at.y - near : at.y + far };
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** A badge's colours: its fill, the ring round it and the bicycle (and a count's text). */
export interface BikeLook {
  fill: string;
  ring: string;
  ink: string;
}
/** The tones a count's badge reads in (renderer-api `BikeTone`, by index): normal, empty (hollow), out of service (grey), warn. */
export const BIKE_TONE_LOOKS: readonly BikeLook[] = [
  { fill: BIKE_BLUE, ring: '#ffffff', ink: '#ffffff' },
  { fill: '#ffffff', ring: BIKE_BLUE, ink: BIKE_BLUE },
  { fill: '#6b717a', ring: '#ffffff', ink: '#ffffff' },
  { fill: BIKE_BLUE, ring: '#e8a33d', ink: '#ffffff' },
];

/** The bicycle (a 24-unit box), centred on (cx, cy), `size` px across. */
function drawBicycle(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, ink: string): void {
  const u = size / 24,
    x = (v: number) => cx + (v - 12) * u,
    y = (v: number) => cy + (v - 12) * u;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2 * u;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(x(5.5), y(16), 4 * u, 0, Math.PI * 2); // back wheel
  ctx.moveTo(x(22.5), y(16));
  ctx.arc(x(18.5), y(16), 4 * u, 0, Math.PI * 2); // front wheel
  ctx.moveTo(x(5.5), y(16)); // frame: rear hub → crank → head → seat → rear hub
  ctx.lineTo(x(11), y(16));
  ctx.lineTo(x(16), y(8.5));
  ctx.lineTo(x(9), y(8.5));
  ctx.lineTo(x(5.5), y(16));
  ctx.moveTo(x(11), y(16));
  ctx.lineTo(x(8), y(6.5)); // seat tube up to the saddle
  ctx.moveTo(x(6.5), y(6.5));
  ctx.lineTo(x(10), y(6.5)); // saddle
  ctx.moveTo(x(18.5), y(16));
  ctx.lineTo(x(15.5), y(6)); // fork up to the bars
  ctx.lineTo(x(18), y(6));
  ctx.stroke();
}

/** A rounded shape (a disc when w = h), filled and ringed in `look`. Flat, no shadow: the badges are a secondary layer, below the stops. */
function drawBody(ctx: CanvasRenderingContext2D, cx: number, cy: number, w: number, h: number, scale: number, look: BikeLook): void {
  const r = h / 2,
    path = () => {
      ctx.beginPath();
      ctx.moveTo(cx - w / 2 + r, cy - r);
      ctx.lineTo(cx + w / 2 - r, cy - r);
      ctx.arc(cx + w / 2 - r, cy, r, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(cx - w / 2 + r, cy + r);
      ctx.arc(cx - w / 2 + r, cy, r, Math.PI / 2, (Math.PI * 3) / 2);
      ctx.closePath();
    };
  path();
  ctx.fillStyle = look.fill;
  ctx.fill();
  ctx.lineWidth = 2 * scale;
  ctx.strokeStyle = look.ring;
  ctx.stroke();
}

/** A bicycle on a round badge with a ring, on a `px` CSS pixel canvas drawn at `scale`: the disc is 24 px across (drawn at 0.5–0.8). */
export function drawBikeBadge(ctx: CanvasRenderingContext2D, px: number, scale: number, look: BikeLook = BIKE_TONE_LOOKS[0]!): void {
  const s = px * scale,
    c = s / 2,
    d = 24 * scale;
  ctx.clearRect(0, 0, s, s);
  drawBody(ctx, c, c, d, d, scale, look);
  drawBicycle(ctx, c, c, d * 0.62, look.ink);
}

/** Size of a count's pill (CSS px, drawn at 1, without the ring's margin) and where its number is centred, from the pill's centre. */
export const BIKE_PILL = { w: 40, h: 20, margin: 2, textDx: 8 } as const;
/** The plain badge's scale by zoom (24 px disc): about 12 px at z15, 14 at z16, 19 at z18, under the stops' 14–17 px markers. */
const BADGE_SIZE: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 0.5, 16, 0.6, 18, 0.8];
/** The tapped station's ring: round the badge, and from BIKE_COUNT_ZOOM a count's 40 px pill (one zoom curve: MapLibre takes no zoom step
 *  round a zoom interpolate, so 16.49 → 16.5 is the jump). Dimmed there are no pills: the badge's size throughout. */
const RING_RADIUS: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  BIKE_MIN_ZOOM,
  9,
  16,
  10.5,
  BIKE_COUNT_ZOOM - 0.01,
  10.75,
  BIKE_COUNT_ZOOM,
  23,
];
const RING_RADIUS_DIM: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 9, 16, 10.5, 18, 12.5];
/** A dimmed badge's opacity (§20 `dim`: a stop or route is open). */
const DIM_OPACITY = 0.6; // UX review: 0.45 fell under WCAG 1.4.11's 3:1 on the light map
const fadeIn = (to: number): ExpressionSpecification => [
  'interpolate',
  ['linear'],
  ['zoom'],
  BIKE_MIN_ZOOM,
  0,
  BIKE_MIN_ZOOM + BIKE_FADE_ZOOM,
  to,
];

/** A count's pill: the bicycle at its left, room for "99+" at its right (the number is the layer's text). */
export function drawBikePill(ctx: CanvasRenderingContext2D, scale: number, look: BikeLook): void {
  const w = (BIKE_PILL.w + BIKE_PILL.margin * 2) * scale,
    h = (BIKE_PILL.h + BIKE_PILL.margin * 2) * scale,
    pw = BIKE_PILL.w * scale,
    ph = BIKE_PILL.h * scale;
  ctx.clearRect(0, 0, w, h);
  drawBody(ctx, w / 2, h / 2, pw, ph, scale, look);
  drawBicycle(ctx, w / 2 - pw / 2 + ph / 2 + 1 * scale, h / 2, ph * 0.62, look.ink);
}

/** A count as the pill shows it: above 99, "99+". */
export function bikeCountText(n: number): string {
  return n > 99 ? '99+' : String(Math.max(0, Math.round(n)));
}

/** A tone the renderer knows (`BIKE_TONE_LOOKS`), or normal. */
export function bikeToneIndex(tone: number | undefined): number {
  return tone !== undefined && Number.isInteger(tone) && tone >= 0 && tone < BIKE_TONE_LOOKS.length ? tone : 0;
}

function stationFeatures(stations: readonly BikeStation[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: stations.map(s => ({ type: 'Feature', properties: { id: s.id }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })),
  };
}

export class BikeLayer {
  private stations: readonly BikeStation[] = [];
  private state: BikeStationsState = { visible: false };
  /** Whether the source holds the stations (written once, when first shown). */
  private written = false;
  private counts: BikeCountsState | undefined;
  private countsWritten = true;
  private byId: ReadonlyMap<string, BikeStation> | null = null;
  /** Whether the badges' opacity is the dimmed one (set on change only; null: unknown, after a style rebuild). */
  private dimmed: boolean | null = false;
  /** The tapped station's label goes above its badge: chosen as it is tapped, then kept, so it does not jump as the map moves. */
  private labelAbove = false;
  /** The top of the map's clear room (screen px, under the search bar): a label above its badge must fit below it. */
  labelTop = 0;

  constructor(
    private readonly map: MapLibreMap,
    /** The layer the badges go under (the stop dots' lowest). */
    before: string | undefined,
    /** The labels' and numbers' font stack (base-style `withLocalCjk`, passed in so this chunk shares no module with the map's). */
    font: string[],
  ) {
    const m = map;
    this.addImage();
    m.addSource(BIKE_SOURCE, { type: 'geojson', data: EMPTY });
    m.addLayer(
      {
        id: 'bike-ring',
        type: 'circle',
        source: BIKE_SOURCE,
        minzoom: BIKE_MIN_ZOOM,
        filter: ['==', ['get', 'id'], ''],
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': RING_RADIUS,
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-color': BIKE_BLUE,
          'circle-stroke-width': 2.5,
        },
      },
      before,
    );
    m.addLayer(
      {
        id: 'bike-icon',
        type: 'symbol',
        source: BIKE_SOURCE,
        minzoom: BIKE_MIN_ZOOM,
        layout: {
          visibility: 'none',
          'icon-image': IMAGE,
          'icon-size': BADGE_SIZE,
          'icon-allow-overlap': true,
          // In the collision index: the base map's own labels (placed after, from lower layers) move off the badges.
          'icon-ignore-placement': false,
        },
        paint: { 'icon-opacity': fadeIn(1) },
      },
      before,
    );
    // Live counts (§20 `bikeCounts`), over the plain badges of the stations they name: below BIKE_COUNT_ZOOM a disc in the count's tone
    // (normal adds nothing there), from it a pill with the number. Image and text are written per feature (`img`, `t`), no expressions.
    m.addSource(BIKE_COUNT_SOURCE, { type: 'geojson', data: EMPTY });
    m.addLayer(
      {
        id: 'bike-count-dot',
        type: 'symbol',
        source: BIKE_COUNT_SOURCE,
        minzoom: BIKE_MIN_ZOOM,
        maxzoom: BIKE_COUNT_ZOOM,
        filter: ['!=', ['get', 'tone'], 0],
        layout: {
          visibility: 'none',
          'icon-image': ['get', 'dot'],
          'icon-size': BADGE_SIZE,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-opacity': fadeIn(1) },
      },
      before,
    );
    m.addLayer(
      {
        id: 'bike-count',
        type: 'symbol',
        source: BIKE_COUNT_SOURCE,
        minzoom: BIKE_COUNT_ZOOM,
        layout: {
          visibility: 'none',
          'icon-image': ['get', 'img'],
          'icon-size': 1, // one size: 40 × 20
          'icon-allow-overlap': true,
          'icon-ignore-placement': false, // base map labels move off the pill too
          'text-field': ['get', 't'],
          'text-font': font,
          'text-size': 11,
          'text-offset': [BIKE_PILL.textDx / 11, 0], // the pill's number area, in ems
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': ['get', 'ink'] },
      },
      before,
    );
    // The tapped station's label (name, then "YouBike 2.0 · N docks"), the page's text: on top of the map's own labels and the stops'.
    m.addLayer({
      id: 'bike-label',
      type: 'symbol',
      source: BIKE_SOURCE,
      minzoom: BIKE_MIN_ZOOM,
      filter: ['==', ['get', 'id'], ''],
      layout: {
        visibility: 'none',
        'text-field': '',
        'text-font': font,
        'text-size': LABEL_SIZE,
        'text-line-height': LABEL_LINE_EM,
        'text-max-width': LABEL_MAX_EM,
        // Centred under the badge or pill (above it where that covers fewer stops, `clearerAbove`): to one side it ran off the screen's
        // edge near it, and covered the neighbours' pills.
        'text-anchor': 'top',
        'text-offset': [0, LABEL_TOP_EM],
        'text-allow-overlap': true,
      },
      paint: { 'text-color': BIKE_INK, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2, 'text-halo-blur': 0.3 },
    });
    m.on('mouseenter', 'bike-icon', () => (m.getCanvas().style.cursor = 'pointer'));
    m.on('mouseleave', 'bike-icon', () => (m.getCanvas().style.cursor = ''));
  }

  private addImage() {
    if (this.map.hasImage(IMAGE) || typeof document === 'undefined') return;
    const scale = 2,
      put = (name: string, w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
        const canvas = document.createElement('canvas');
        canvas.width = w * scale;
        canvas.height = h * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        draw(ctx);
        this.map.addImage(name, ctx.getImageData(0, 0, w * scale, h * scale), { pixelRatio: scale });
      };
    put(IMAGE, 26, 26, ctx => drawBikeBadge(ctx, 26, scale));
    const pw = BIKE_PILL.w + BIKE_PILL.margin * 2,
      ph = BIKE_PILL.h + BIKE_PILL.margin * 2;
    BIKE_TONE_LOOKS.forEach((look, tone) => {
      put(`${IMAGE}-dot${tone}`, 26, 26, ctx => drawBikeBadge(ctx, 26, scale, look));
      put(`${IMAGE}-pill${tone}`, pw, ph, ctx => drawBikePill(ctx, scale, look));
    });
  }

  /** The catalog (the app's youbike.json): drawn once the layer is visible. */
  setStations(stations: readonly BikeStation[]): void {
    if (stations === this.stations) return;
    this.stations = stations;
    this.byId = null;
    this.written = false;
    this.countsWritten = false;
    this.apply();
  }

  /** Live counts: a pill (or a toned disc) on each named station the catalog has; the rest keep the plain badge. */
  setCounts(counts: BikeCountsState | undefined): void {
    this.counts = counts;
    this.countsWritten = false;
    this.apply();
  }

  setState(state: BikeStationsState | undefined): void {
    const was = this.state.selectedId;
    this.state = state ?? { visible: false };
    if (this.state.selectedId !== was) this.labelAbove = this.clearerAbove();
    this.apply();
  }

  /** Whether the tapped station's label covers fewer stop markers above its badge than under it, and has the room there. */
  private clearerAbove(): boolean {
    const m = this.map,
      { selectedId, label } = this.state,
      s = selectedId ? this.station(selectedId) : undefined;
    if (!s || !label || !m.getLayer('stop-dot')) return false;
    const at = m.project([s.lon, s.lat]),
      covered = (b: Box) =>
        m
          .queryRenderedFeatures(
            [
              [b.x0, b.y0],
              [b.x1, b.y1],
            ],
            { layers: ['stop-dot'] },
          )
          .filter(f => {
            if (f.geometry.type !== 'Point') return false;
            // The icon's own box has room round it (stop-layer DOT): count a marker by its middle, 8 px to its edge.
            const q = m.project(f.geometry.coordinates as [number, number]);
            return q.x > b.x0 - 8 && q.x < b.x1 + 8 && q.y > b.y0 - 8 && q.y < b.y1 + 8;
          }).length,
      up = bikeLabelBox(at, label, m.getZoom(), true);
    return up.y0 >= this.labelTop && covered(up) < covered(bikeLabelBox(at, label, m.getZoom()));
  }

  /** The station badge nearest a screen point, if one is drawn within reach. */
  pick(point: { x: number; y: number }): { id: string; screenDistancePt: number } | null {
    if (!this.state.visible || !this.written || !this.map.getLayer('bike-icon')) return null;
    if (this.map.getZoom() < BIKE_MIN_ZOOM + BIKE_FADE_ZOOM) return null; // not yet (fully) drawn: a tap there is a tap on the map
    const found = this.map.queryRenderedFeatures(
      [
        [point.x - HIT_PX, point.y - HIT_PX],
        [point.x + HIT_PX, point.y + HIT_PX],
      ],
      { layers: ['bike-icon'] },
    );
    const z = this.map.getZoom(),
      counted = z >= BIKE_COUNT_ZOOM && !this.state.dim ? new Set(this.counts?.ids ?? []) : null,
      halfRun = (BIKE_PILL.w - BIKE_PILL.h) / 2;
    let best: { id: string; screenDistancePt: number } | null = null;
    for (const f of found) {
      const id = f.properties?.id;
      if (typeof id !== 'string' || f.geometry.type !== 'Point') continue;
      const at = this.map.project(f.geometry.coordinates as [number, number]),
        // A count's pill is wider than the disc: a tap anywhere along it counts as on the badge (its length off the distance across).
        dx = counted?.has(id) ? Math.max(0, Math.abs(at.x - point.x) - halfRun) : at.x - point.x,
        d = Math.hypot(dx, at.y - point.y);
      if (!best || d < best.screenDistancePt) best = { id, screenDistancePt: d };
    }
    return best;
  }

  /**
   * The drawn badges' boxes (screen px), for the stop names to keep clear of (gl-scene's label obstacles): a name moves to another side
   * of its stop rather than sit on a bike's number. The tapped station's label too, which draws over the names. While dimmed, only that
   * label: the open stop's or route's names may cover the badges.
   */
  obstacleRects(): Box[] {
    const m = this.map,
      z = m.getZoom();
    if (!this.state.visible || !this.written || z < BIKE_MIN_ZOOM) return [];
    const tapped = this.state.selectedId ? this.station(this.state.selectedId) : undefined,
      label = tapped && this.state.label ? [bikeLabelBox(m.project([tapped.lon, tapped.lat]), this.state.label, z, this.labelAbove)] : [];
    if (this.state.dim || z < BIKE_MIN_ZOOM + BIKE_FADE_ZOOM || !m.getLayer('bike-icon')) return label;
    const counted = z >= BIKE_COUNT_ZOOM ? new Set(this.counts?.ids ?? []) : null,
      r = (24 * (z < 16 ? 0.5 + 0.1 * (z - BIKE_MIN_ZOOM) : Math.min(0.8, 0.6 + 0.1 * (z - 16)))) / 2 + 1,
      out: Box[] = label;
    for (const f of m.queryRenderedFeatures({ layers: ['bike-icon'] })) {
      if (f.geometry.type !== 'Point') continue;
      const q = m.project(f.geometry.coordinates as [number, number]),
        pill = counted?.has(String(f.properties?.id)),
        hw = pill ? BIKE_PILL.w / 2 + 1 : r,
        hh = pill ? BIKE_PILL.h / 2 + 1 : r;
      out.push({ x0: q.x - hw, y0: q.y - hh, x1: q.x + hw, y1: q.y + hh });
    }
    return out;
  }

  private station(id: string): BikeStation | undefined {
    return (this.byId ??= new Map(this.stations.map(s => [s.id, s]))).get(id);
  }

  private countFeatures(): GeoJSON.FeatureCollection {
    const c = this.counts;
    if (!c?.ids.length) return EMPTY;
    const features: GeoJSON.Feature[] = [];
    c.ids.forEach((id, i) => {
      const s = this.station(id);
      if (!s) return;
      const n = c.n[i] ?? 0,
        tone = bikeToneIndex(c.tone[i]);
      features.push({
        type: 'Feature',
        properties: {
          id,
          tone,
          t: bikeCountText(n),
          dot: `${IMAGE}-dot${tone}`,
          img: `${IMAGE}-pill${tone}`,
          ink: BIKE_TONE_LOOKS[tone]!.ink,
        },
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      });
    });
    return { type: 'FeatureCollection', features };
  }

  /** After MapLibre rebuilt its style: the snapshot kept the data, the layers and their visibility; write the selection again. */
  restoreMapState(): void {
    this.addImage();
    this.dimmed = null; // set the opacity again on the rebuilt style
    this.apply();
  }

  private apply() {
    if (!styleWritable(this.map)) return; // restoreMapState applies it once the style is back
    const on = this.state.visible && this.stations.length > 0;
    if (on && !this.written) {
      (this.map.getSource(BIKE_SOURCE) as GeoJSONSource | undefined)?.setData(stationFeatures(this.stations));
      this.written = true;
    }
    if (on && !this.countsWritten) {
      (this.map.getSource(BIKE_COUNT_SOURCE) as GeoJSONSource | undefined)?.setData(this.countFeatures());
      this.countsWritten = true;
    }
    // Dimmed (§20 `dim`): plain, faint badges and no counts; the ring and label still draw.
    const dim = !!this.state.dim;
    for (const id of BIKE_LAYERS) {
      const shown = on && !(dim && (id === 'bike-count-dot' || id === 'bike-count'));
      this.map.setLayoutProperty(id, 'visibility', shown ? 'visible' : 'none');
    }
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      this.map.setPaintProperty('bike-icon', 'icon-opacity', fadeIn(dim ? DIM_OPACITY : 1));
      this.map.setPaintProperty('bike-ring', 'circle-radius', dim ? RING_RADIUS_DIM : RING_RADIUS);
    }
    const sel = ['==', ['get', 'id'], this.state.selectedId ?? ''] as FilterSpecification;
    this.map.setFilter('bike-ring', sel);
    this.map.setFilter('bike-label', sel);
    this.map.setLayoutProperty('bike-label', 'text-anchor', this.labelAbove ? 'bottom' : 'top');
    this.map.setLayoutProperty('bike-label', 'text-offset', [0, this.labelAbove ? -LABEL_TOP_EM : LABEL_TOP_EM]);
    this.map.setLayoutProperty('bike-label', 'text-field', this.state.selectedId ? (this.state.label ?? '') : '');
  }
}

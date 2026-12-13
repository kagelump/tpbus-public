// The YouBike stations on the GL JS map (contract §20): one marker per station from the app's bike catalog (core/bike-stations.ts),
// drawn from BIKE_MIN_ZOOM up while the scene's `bikes` part is visible; the tapped station ringed, with the page's label beside it. A
// generic bicycle glyph on a round badge: not the operator's logo (a registered trademark). The badges sit below the stop dots and
// labels; the label sits above them, so it always shows once tapped.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type * as maplibregl from 'maplibre-gl';
import type { BikeStation } from '../../core/bike-stations';
import { BIKE_FADE_ZOOM, BIKE_MIN_ZOOM } from '../../core/bike-zoom';
import type { BikeStationsState } from '../../renderer-api';
import { styleWritable } from './map-rebuild';

export const BIKE_SOURCE = 'bikes';
export const BIKE_LAYERS = ['bike-ring', 'bike-icon', 'bike-label'] as const;
const IMAGE = 'bike-badge';
import { BIKE_BLUE, BIKE_INK } from '../../ui/bike-glyph';
import { withLocalCjk } from '../../data/base-style';
/** Pixels round a tap that still find a badge: a 44 pt target (stops still win where both are hit). */
const HIT_PX = 22;

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** A bicycle in white on a round blue badge with a white ring and a soft shadow, on a `px` CSS pixel canvas drawn at `scale`: the disc
 *  is 24 px across, the rest is room for the shadow. */
export function drawBikeBadge(ctx: CanvasRenderingContext2D, px: number, scale: number): void {
  const s = px * scale,
    c = s / 2,
    r = 12 * scale;
  ctx.clearRect(0, 0, s, s);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.28)';
  ctx.shadowBlur = 3 * scale;
  ctx.shadowOffsetY = 1 * scale;
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = BIKE_BLUE;
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 2 * scale;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  // The bicycle, in a 24-unit box centred on the badge.
  const u = (2 * r * 0.62) / 24,
    x = (v: number) => c + (v - 12) * u,
    y = (v: number) => c + (v - 12) * u;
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

  constructor(
    private readonly map: MapLibreMap,
    /** The layer the badges go under (the stop dots' lowest). */
    before: string | undefined,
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
          'circle-radius': ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 13, 18, 18],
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
          'icon-size': ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 0.7, 18, 1],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true, // the stop labels and the base map's own labels place over it
        },
        paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 0, BIKE_MIN_ZOOM + BIKE_FADE_ZOOM, 1] },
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
        'text-font': withLocalCjk(['Noto Sans Bold']),
        'text-size': ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 13, 18, 14],
        'text-line-height': 1.25,
        'text-max-width': 12,
        'text-justify': 'auto',
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': ['interpolate', ['linear'], ['zoom'], BIKE_MIN_ZOOM, 0.95, 18, 1.25],
        'text-allow-overlap': true,
      },
      paint: { 'text-color': BIKE_INK, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2, 'text-halo-blur': 0.3 },
    });
    m.on('mouseenter', 'bike-icon', () => (m.getCanvas().style.cursor = 'pointer'));
    m.on('mouseleave', 'bike-icon', () => (m.getCanvas().style.cursor = ''));
  }

  private addImage() {
    if (this.map.hasImage(IMAGE) || typeof document === 'undefined') return;
    const px = 30,
      scale = 2,
      canvas = document.createElement('canvas');
    canvas.width = canvas.height = px * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawBikeBadge(ctx, px, scale);
    this.map.addImage(IMAGE, ctx.getImageData(0, 0, px * scale, px * scale), { pixelRatio: scale });
  }

  /** The catalog (the app's youbike.json): drawn once the layer is visible. */
  setStations(stations: readonly BikeStation[]): void {
    if (stations === this.stations) return;
    this.stations = stations;
    this.written = false;
    this.apply();
  }

  setState(state: BikeStationsState | undefined): void {
    this.state = state ?? { visible: false };
    this.apply();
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
    let best: { id: string; screenDistancePt: number } | null = null;
    for (const f of found) {
      const id = f.properties?.id;
      if (typeof id !== 'string' || f.geometry.type !== 'Point') continue;
      const at = this.map.project(f.geometry.coordinates as [number, number]),
        d = Math.hypot(at.x - point.x, at.y - point.y);
      if (!best || d < best.screenDistancePt) best = { id, screenDistancePt: d };
    }
    return best;
  }

  /** After MapLibre rebuilt its style: the snapshot kept the data, the layers and their visibility; write the selection again. */
  restoreMapState(): void {
    this.addImage();
    this.apply();
  }

  private apply() {
    if (!styleWritable(this.map)) return; // restoreMapState applies it once the style is back
    const on = this.state.visible && this.stations.length > 0;
    if (on && !this.written) {
      (this.map.getSource(BIKE_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(stationFeatures(this.stations));
      this.written = true;
    }
    for (const id of BIKE_LAYERS) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const sel = ['==', ['get', 'id'], this.state.selectedId ?? ''] as maplibregl.FilterSpecification;
    this.map.setFilter('bike-ring', sel);
    this.map.setFilter('bike-label', sel);
    this.map.setLayoutProperty('bike-label', 'text-field', this.state.selectedId ? (this.state.label ?? '') : '');
  }
}

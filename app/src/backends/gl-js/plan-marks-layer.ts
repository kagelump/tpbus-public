// The journey planner's marks on the GL JS map (contract §22): the stops the shown option uses, ringed in their ride's colour and named,
// a hollow ring at the start and the red pin at the destination, the signs of the planner's From and To fields. Drawn over the trip's
// lines and every other layer, so the base map's names move off them (a circle takes no room among the labels: `plan-ring-space` does). iOS draws the same from TripMarks.swift: keep the two alike.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { SemanticHighlight } from '../../renderer-api';
import { withLocalCjk } from '../../data/base-style';
import { NAME_MAX_EM, NAME_PAD, NAME_SIZE, PIN_EDGE, PIN_R, PIN_SIZE } from './plan-name-sides';

/** The source of the marks. */
export const PLAN_MARKS = 'plan-marks';
const LAYERS = ['plan-start', 'plan-stop', 'plan-ring-space', 'plan-stop-label', 'plan-destination'];
/** The room a ring takes among the labels, in px across. */
const RING_SPACE = 18;

/** The marks among the planner's highlights as features; `color`: a leg's or mark's colour. */
export function planMarkFeatures(
  highlights: readonly SemanticHighlight[],
  color: (h: SemanticHighlight) => string,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: 'FeatureCollection',
    features: highlights.flatMap((h, i) => {
      const at = h.points[0];
      if (!at || h.kind === 'planLeg' || (h.kind === 'planStart' && h.selected === false)) return [];
      return [
        {
          type: 'Feature' as const,
          properties: { kind: h.kind, label: h.label ?? '', color: color(h), order: i },
          geometry: { type: 'Point' as const, coordinates: [at[0], at[1]] },
        },
      ];
    }),
  };
}

/** Adds the marks' source and layers on top of the style; returns the layers' ids. */
export function addPlanMarks(m: MapLibreMap): string[] {
  m.addSource(PLAN_MARKS, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } as Parameters<
    MapLibreMap['addSource']
  >[1]);
  m.addImage('plan-pin', pinImage(), { pixelRatio: 3 });
  const of = (kind: SemanticHighlight['kind']): any => ['==', ['get', 'kind'], kind];
  m.addLayer({
    id: 'plan-start',
    type: 'circle',
    source: PLAN_MARKS,
    filter: of('planStart'),
    paint: { 'circle-radius': 6, 'circle-color': '#ffffff', 'circle-stroke-color': '#5b6670', 'circle-stroke-width': 3 },
  });
  m.addLayer({
    id: 'plan-stop',
    type: 'circle',
    source: PLAN_MARKS,
    filter: of('planStop'),
    paint: { 'circle-radius': 5, 'circle-color': '#ffffff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 3 },
  });
  // Below the names, which are placed first and may touch their own ring.
  m.addImage('plan-ring-space', { width: RING_SPACE, height: RING_SPACE, data: new Uint8Array(RING_SPACE * RING_SPACE * 4) });
  m.addLayer({
    id: 'plan-ring-space',
    type: 'symbol',
    source: PLAN_MARKS,
    filter: ['!=', ['get', 'kind'], 'planDestination'],
    layout: { 'icon-image': 'plan-ring-space', 'icon-allow-overlap': true, 'icon-padding': 0 },
  });
  m.addLayer({
    id: 'plan-stop-label',
    type: 'symbol',
    source: PLAN_MARKS,
    filter: ['all', of('planStop'), ['has', 'sides']],
    layout: {
      'text-field': ['get', 'label'],
      'text-font': withLocalCjk(['Noto Sans Bold']),
      'text-size': NAME_SIZE,
      'text-max-width': NAME_MAX_EM,
      'text-padding': NAME_PAD,
      'text-variable-anchor-offset': ['get', 'sides'] as any,
      'text-justify': 'auto',
      'symbol-sort-key': ['get', 'order'],
    },
    paint: { 'text-color': '#26323a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.8 },
  });
  m.addLayer({
    id: 'plan-destination',
    type: 'symbol',
    source: PLAN_MARKS,
    filter: of('planDestination'),
    layout: { 'icon-image': 'plan-pin', 'icon-anchor': 'bottom', 'icon-allow-overlap': true },
  });
  return LAYERS;
}

/** The red pin, its tip at the image's bottom edge: the planner's To sign (plan.css `.is-dest`, a square with one sharp corner, turned). */
function pinImage(): ImageData {
  const scale = 3,
    { w, h } = PIN_SIZE,
    cv = document.createElement('canvas');
  cv.width = w * scale;
  cv.height = h * scale;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.scale(scale, scale);
  g.beginPath();
  g.arc(w / 2, PIN_EDGE + PIN_R, PIN_R, (3 * Math.PI) / 4, Math.PI / 4);
  g.lineTo(w / 2, h);
  g.closePath();
  g.lineJoin = 'round';
  g.lineWidth = PIN_EDGE * 2;
  g.strokeStyle = '#ffffff';
  g.stroke();
  g.fillStyle = '#c9372c';
  g.fill();
  return g.getImageData(0, 0, cv.width, cv.height);
}

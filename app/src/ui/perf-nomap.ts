// Perf scenario builds with `VITE_PERF_MAP=none` only (W-nomap in docs/native-map-spike.md, stage 2): the app with the map drawing nothing,
// everything else running, as the floor of what a native map could not remove (WebView, UI, buses, predictor). Loaded with a dynamic
// import behind a build-time constant, so no other build bundles it.
//
// How, and why this way. The bus canvas, the chevrons and the HTML labels redraw on the map's `render` and `move` events and place things
// with `map.project`, and the scenario moves the camera with MapLibre's camera API. So MapLibre's frame loop (Map._render: camera
// animation, transform, events) keeps running; only what it would draw is switched off, in three parts:
//  - Every layer is `visibility: none` (the base style's before the map is built, ours as they are added or shown). A source whose layers
//    are all hidden is not used, so no base tile is requested, parsed or placed: a native map would do that work itself, and N-alone
//    (research/native-map-bound) already pays for it, so counting it here too would count it twice. The layers stay in the style, so the
//    app's `addLayer(…, beforeId)` calls and layer lookups work as before. Cost: what reads the map's rendered features
//    (queryRenderedFeatures: stop labels, tap targets) finds nothing, so that part of the UI is missing here. GeoJSON the app writes
//    still goes to MapLibre's worker (setData), work a native map would take over too, so the floor errs slightly high.
//  - The painter does nothing: `painter.render` (the draw) and `painter.setBaseState` (which re-sends every GL state at the start of each
//    frame) are no-ops, so a frame issues no WebGL calls. Private MapLibre names (6.19, kept in its minified build): check on an upgrade;
//    the `gl=` count on every phase-end says whether any WebGL call still happens.
//  - The canvas is `visibility: hidden` (not `display: none`, which would make its size and box 0 for the overlays that read them), so
//    WebKit neither draws nor composites it.
// The rejected alternative, hiding the canvas and stubbing the painter but leaving the layers on, would still load, parse and place every
// base tile in JavaScript: a measure of drawing alone, not of the floor.
import type { Map as MapLibreMap } from 'maplibre-gl';

type Layer = { layout?: Record<string, unknown> };
const hidden = <L extends Layer>(l: L): L => ({ ...l, layout: { ...(l.layout ?? {}), visibility: 'none' } });

/** Every layer of the style hidden (a copy of the layers; the style object itself is changed, as the adapter's other style passes do). */
export function hideAllLayers<S extends { layers?: Layer[] }>(style: S): S {
  if (style.layers) style.layers = style.layers.map(hidden);
  return style;
}

interface Drawable {
  painter: { render: (...a: unknown[]) => unknown; setBaseState: () => void; context: { gl: object } };
}
export interface NoMap {
  /** WebGL calls made since the map was switched off (expected to stay 0). */
  glCalls(): number;
}

/** Counts every call to a method of `gl` (its own or its prototypes') from now on: own properties shadow the prototype's methods. */
export function countCalls(gl: object): () => number {
  let n = 0;
  const g = gl as Record<string, unknown>,
    names = new Set<string>();
  for (let o: object | null = gl; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const k of Object.getOwnPropertyNames(o)) if (k !== 'constructor') names.add(k);
  for (const k of names) {
    const d = findDescriptor(gl, k);
    if (!d || !('value' in d)) continue; // accessors (canvas, drawingBufferWidth…) stay as they are
    const f = d.value;
    if (typeof f !== 'function') continue;
    g[k] = (...a: unknown[]) => {
      n++;
      return (f as (...x: unknown[]) => unknown).apply(gl, a);
    };
  }
  return () => n;
}

function findDescriptor(o: object | null, k: string): PropertyDescriptor | undefined {
  for (; o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k);
    if (d) return d;
  }
  return undefined;
}

/** Switches a constructed map's drawing off (see the top of this file). Call right after `new Map`, before its style loads. */
export function stopMapDrawing(map: MapLibreMap): NoMap {
  const m = map as unknown as MapLibreMap & Drawable;
  const glCalls = countCalls(m.painter.context.gl);
  m.painter.render = () => undefined;
  m.painter.setBaseState = () => undefined;
  type Fn = (...a: unknown[]) => unknown;
  const own = map as unknown as Record<'addLayer' | 'setLayoutProperty', Fn>,
    addLayer = own.addLayer.bind(map),
    setLayoutProperty = own.setLayoutProperty.bind(map);
  own.addLayer = (layer, ...rest) => addLayer(hidden(layer as Layer), ...rest);
  own.setLayoutProperty = (id, name, value, ...rest) => setLayoutProperty(id, name, name === 'visibility' ? 'none' : value, ...rest);
  map.getCanvas().style.visibility = 'hidden';
  return { glCalls };
}

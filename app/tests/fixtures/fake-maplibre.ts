// A fake MapLibre GL JS map for the GL JS driver's tests (backends/gl-js/gl-map-driver.ts): the camera calls fire their events with the
// call's event data, as MapLibre does (`movestart`, the axes' start events, `move`, `moveend`; a jump's inside the call, an ease's at its
// end, or where `stop` or another ease interrupts it); gestures carry an `originalEvent`; the handlers keep their switches; a flat
// projection turned by the bearing, with the padding's centre at the band's centre (512-pt tiles, as the GlJsRenderer mock driver's). Needs a DOM
// (happy-dom) for the canvas container.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Camera } from '../../src/core/scene';
import type { Insets } from '../../src/renderer-api';

type Ev = Record<string, unknown>;
type Listener = (e: Ev) => void;

export interface FakeHandler {
  enabled: boolean;
  /** The options of the last `enable` (`{ around: 'center' }` while riding). */
  options?: unknown;
  rotation?: boolean;
  enable(options?: unknown): void;
  disable(): void;
  isEnabled(): boolean;
  isActive(): boolean;
  enableRotation?(): void;
  disableRotation?(): void;
}

function handler(rotation = false): FakeHandler {
  const h: FakeHandler = {
    enabled: true,
    enable(options) {
      h.enabled = true;
      h.options = options;
    },
    disable() {
      h.enabled = false;
    },
    isEnabled: () => h.enabled,
    isActive: () => false,
  };
  if (rotation) {
    h.rotation = true;
    h.enableRotation = () => void (h.rotation = true);
    h.disableRotation = () => void (h.rotation = false);
  }
  return h;
}

export interface RenderedFeature {
  layer: string;
  coordinates: [number, number];
  properties: Record<string, unknown>;
}

/** A style layer as the fake keeps it. */
export interface FakeLayer {
  id: string;
  type: string;
  source?: string;
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  filter?: unknown;
  [k: string]: unknown;
}

export function fakeMapLibre(
  opts: {
    camera?: Camera;
    size?: { w: number; h: number };
    /** Land an ease's camera when it starts (its `moveend` still waits for `finish` or `stop`), as the renderer mock driver does. */
    landAtStart?: boolean;
  } = {},
) {
  const size = opts.size ?? { w: 375, h: 812 };
  const calls: { kind: string; options?: Ev; eventData?: Ev }[] = [];
  const listeners = new Map<string, Set<Listener>>();
  let cam: Camera = opts.camera ?? { center: [121, 25], zoom: 15, pitch: 0, bearing: 0 };
  let padding: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let running: { target: Ev; eventData: Ev; easeId?: string } | null = null;
  const fire = (type: string, e: Ev = {}) => [...(listeners.get(type) ?? [])].forEach(l => l({ ...e, type }));
  const container = document.createElement('div');
  const canvasContainer = document.createElement('div');
  container.appendChild(canvasContainer);
  const canvas = document.createElement('canvas');
  canvasContainer.appendChild(canvas);
  const sources = new Map<string, { data: unknown; setData(d: unknown): void }>();
  const features: RenderedFeature[] = [];
  /** The style's layers (in order, with their paint and layout as last set), images, global state and feature states. */
  const layers: FakeLayer[] = [];
  const images = new Map<string, unknown>();
  const globalState = new Map<string, unknown>();
  const featureState = new Map<string, Record<string, unknown>>();
  const layerAt = (id: string) => layers.findIndex(l => l.id === id);
  let sourceLoaded = true;
  // MapLibre clamps the zoom and pitch to the map's limits.
  const land = (t: Ev) => {
    if (t.padding) padding = { ...(t.padding as Insets) };
    cam = {
      ...cam,
      center: t.center ? [(t.center as number[])[0]!, (t.center as number[])[1]!] : cam.center,
      zoom: Math.min(19, (t.zoom as number | undefined) ?? cam.zoom),
      pitch: Math.min(60, (t.pitch as number | undefined) ?? cam.pitch),
      bearing: (t.bearing as number | undefined) ?? cam.bearing,
    };
  };
  const axisEvents = (t: Ev, e: Ev) => {
    if (t.zoom !== undefined) fire('zoomstart', e);
    if (t.bearing !== undefined) fire('rotatestart', e);
    if (t.pitch !== undefined) fire('pitchstart', e);
  };
  const mPerPt = () => (78271.517 * Math.cos((cam.center[1] * Math.PI) / 180)) / 2 ** cam.zoom;
  const centre = () => ({
    x: padding.left + (size.w - padding.left - padding.right) / 2,
    y: padding.top + (size.h - padding.top - padding.bottom) / 2,
  });
  const cosLat = () => Math.cos((cam.center[1] * Math.PI) / 180);
  const project = (ll: [number, number]) => {
    const east = ((ll[0] - cam.center[0]) * 111_320 * cosLat()) / mPerPt(),
      north = ((ll[1] - cam.center[1]) * 111_320) / mPerPt();
    const b = ((cam.bearing ?? 0) * Math.PI) / 180;
    return { x: centre().x + east * Math.cos(b) - north * Math.sin(b), y: centre().y - (east * Math.sin(b) + north * Math.cos(b)) };
  };
  const handlers = {
    dragPan: handler(),
    scrollZoom: handler(),
    touchZoomRotate: handler(true),
    doubleClickZoom: handler(),
    dragRotate: handler(),
    keyboard: handler(),
    touchPitch: handler(),
  };

  function finish() {
    const r = running;
    running = null;
    if (!r) return;
    land(r.target);
    fire('move', r.eventData);
    fire('moveend', r.eventData);
  }

  const map = {
    ...handlers,
    jumpTo(o: Ev, eventData?: Ev) {
      calls.push({ kind: 'jumpTo', options: o, eventData });
      if (running) map.stop();
      fire('movestart', eventData);
      axisEvents(o, eventData ?? {});
      land(o);
      fire('move', eventData);
      fire('moveend', eventData);
    },
    easeTo(o: Ev, eventData?: Ev) {
      calls.push({ kind: 'easeTo', options: o, eventData });
      const { duration, easing: _e, easeId, ...target } = o as Ev & { duration: number; easeId?: string };
      const chained = !!(running && easeId && running.easeId === easeId);
      if (running && !chained) map.stop();
      if (!chained) {
        fire('movestart', eventData);
        axisEvents(target, eventData ?? {});
      }
      running = { target, eventData: eventData ?? {}, easeId };
      if (opts.landAtStart) land(target);
      if (duration === 0) finish();
    },
    stop() {
      calls.push({ kind: 'stop' });
      const r = running;
      running = null;
      if (r) fire('moveend', r.eventData); // interrupted where it is
    },
    on(type: string, a: unknown, b?: unknown) {
      const l = (typeof a === 'function' ? a : b) as Listener;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(l);
    },
    off(type: string, a: unknown, b?: unknown) {
      listeners.get(type)?.delete((typeof a === 'function' ? a : b) as Listener);
    },
    once(type: string, l: Listener) {
      const w: Listener = e => {
        map.off(type, w);
        l(e);
      };
      map.on(type, w);
    },
    getCenter: () => ({ lng: cam.center[0], lat: cam.center[1] }),
    getZoom: () => cam.zoom,
    getPitch: () => cam.pitch,
    getBearing: () => cam.bearing,
    getPadding: () => ({ ...padding }),
    getMinZoom: () => 0,
    getMaxZoom: () => 19,
    getMinPitch: () => 0,
    getMaxPitch: () => 60,
    isMoving: () => !!running,
    project: (ll: [number, number]) => project(ll),
    unproject: (p: [number, number]) => {
      const x = p[0] - centre().x,
        y = centre().y - p[1];
      const b = ((cam.bearing ?? 0) * Math.PI) / 180;
      const east = x * Math.cos(b) + y * Math.sin(b),
        north = -x * Math.sin(b) + y * Math.cos(b);
      return { lng: cam.center[0] + (east * mPerPt()) / (111_320 * cosLat()), lat: cam.center[1] + (north * mPerPt()) / 111_320 };
    },
    getBounds: () => {
      const corners = [
        [0, 0],
        [size.w, size.h],
        [0, size.h],
        [size.w, 0],
      ].map(p => map.unproject(p as [number, number]));
      const lons = corners.map(c => (Array.isArray(c) ? c[0] : (c as { lng: number }).lng)),
        lats = corners.map(c => (Array.isArray(c) ? c[1] : (c as { lat: number }).lat));
      const [w, e, s, n] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
      return { getWest: () => w, getEast: () => e, getSouth: () => s, getNorth: () => n };
    },
    getContainer: () => container,
    getCanvasContainer: () => canvasContainer,
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: { data: unknown }) => {
      const s = {
        data: spec.data,
        setData(d: unknown) {
          s.data = d;
        },
      };
      sources.set(id, s);
    },
    removeSource: (id: string) => void sources.delete(id),
    /** A loaded style takes writes (map-rebuild.ts `styleWritable`). */
    style: { _loaded: true },
    getStyle: () => ({ layers: layers.map(l => ({ ...l })), sources: Object.fromEntries(sources) }),
    getLayersOrder: () => layers.map(l => l.id),
    getLayer: (id: string) => layers[layerAt(id)],
    addLayer: (spec: FakeLayer, before?: string) => {
      const l = { ...spec, paint: { ...spec.paint }, layout: { ...spec.layout } };
      const i = before ? layerAt(before) : -1;
      if (i < 0) layers.push(l);
      else layers.splice(i, 0, l);
    },
    removeLayer: (id: string) => void (layerAt(id) >= 0 && layers.splice(layerAt(id), 1)),
    moveLayer: (id: string, before?: string) => {
      const i = layerAt(id);
      if (i < 0) return;
      const [l] = layers.splice(i, 1);
      const j = before ? layerAt(before) : -1;
      if (j < 0) layers.push(l!);
      else layers.splice(j, 0, l!);
    },
    setPaintProperty: (id: string, k: string, v: unknown) => void (layers[layerAt(id)] && (layers[layerAt(id)]!.paint![k] = v)),
    getPaintProperty: (id: string, k: string) => layers[layerAt(id)]?.paint?.[k],
    setLayoutProperty: (id: string, k: string, v: unknown) => void (layers[layerAt(id)] && (layers[layerAt(id)]!.layout![k] = v)),
    getLayoutProperty: (id: string, k: string) => layers[layerAt(id)]?.layout?.[k],
    setFilter: (id: string, f: unknown) => void (layers[layerAt(id)] && (layers[layerAt(id)]!.filter = f)),
    getFilter: (id: string) => layers[layerAt(id)]?.filter,
    setLayerZoomRange: () => {},
    addImage: (id: string, img: unknown) => void images.set(id, img),
    updateImage: (id: string, img: unknown) => void images.set(id, img),
    hasImage: (id: string) => images.has(id),
    removeImage: (id: string) => void images.delete(id),
    setGlobalStateProperty: (k: string, v: unknown) => void globalState.set(k, v),
    getGlobalState: () => Object.fromEntries(globalState),
    setFeatureState: (f: { source: string; id: string | number }, st: Record<string, unknown>) =>
      void featureState.set(`${f.source}/${f.id}`, { ...featureState.get(`${f.source}/${f.id}`), ...st }),
    removeFeatureState: (f: { source: string; id?: string | number }) => {
      for (const k of [...featureState.keys()]) if (k.startsWith(`${f.source}/${f.id ?? ''}`)) featureState.delete(k);
    },
    getCanvas: () => canvas,
    getPixelRatio: () => 1,
    setPixelRatio: () => {},
    setSourceTileLodParams: () => {},
    setMissingStyleImageResolver: () => {},
    loaded: () => true,
    isSourceLoaded: () => sourceLoaded,
    isStyleLoaded: () => true,
    triggerRepaint: () => {},
    queryRenderedFeatures: (box: [[number, number], [number, number]], q: { layers: string[] }) =>
      features
        .filter(f => q.layers.includes(f.layer))
        .filter(f => {
          const p = project(f.coordinates);
          return p.x >= box[0][0] && p.x <= box[1][0] && p.y >= box[0][1] && p.y <= box[1][1];
        })
        .map(f => ({ geometry: { type: 'Point', coordinates: f.coordinates }, properties: f.properties, layer: { id: f.layer } })),
  };

  return {
    map: map as unknown as MapLibreMap,
    calls,
    handlers,
    sources,
    features,
    layers,
    images,
    globalState,
    featureState,
    canvasContainer,
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
    camera: () => cam,
    padding: () => padding,
    finish,
    /** A frame of the running animation: the camera moves part of the way (`at`). */
    frame(at: Partial<Camera>) {
      if (!running) return;
      land(at as Ev);
      fire('move', running.eventData);
    },
    fire,
    render: () => fire('render'),
    setSourceLoaded: (v: boolean) => void (sourceLoaded = v),
    /** A gesture by hand: its events carry the input event, the camera lands on `next`; `inertia`: the end waits for `endGesture`. */
    gesture(axes: readonly ('center' | 'zoom' | 'bearing' | 'tilt')[], next: Partial<Camera>, o: { inertia?: boolean } = {}) {
      const e = { originalEvent: { type: 'touchmove' } };
      // As MapLibre's handler manager: the input stops an animation, and the gesture's first frame lands before its first event fires.
      if (running) map.stop();
      land(next as Ev);
      fire('movestart', e);
      const starts = { center: 'dragstart', zoom: 'zoomstart', bearing: 'rotatestart', tilt: 'pitchstart' } as const;
      for (const a of axes) fire(starts[a], e);
      fire('move', e);
      if (!o.inertia) fire('moveend', e);
      else running = { target: next as Ev, eventData: e };
    },
    /** A tap at a screen point: MapLibre's `click`, with the input event (`pointerType` read by the driver from `pointerdown`). */
    click(point: { x: number; y: number }, pointerType = 'mouse') {
      window.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType }));
      const ll = map.unproject([point.x, point.y]);
      fire('click', { point, lngLat: ll, originalEvent: { clientX: point.x, clientY: point.y } });
    },
  };
}

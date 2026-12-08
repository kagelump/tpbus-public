// A fake MapLibre GL JS map for the GL JS driver's tests (backends/gl-js/gl-map-driver.ts): the camera calls fire their events with the
// call's event data, as MapLibre does (`movestart`, the axes' start events, `move`, `moveend`; a jump's inside the call, an ease's at its
// end, or where `stop` or another ease interrupts it); gestures carry an `originalEvent`; the handlers keep their switches; a flat
// projection turned by the bearing, with the padding's centre at the band's centre (512-pt tiles, as the GlJsRenderer mock driver's). Needs a DOM
// (happy-dom) for the canvas container.
import type { AppMap } from '../../src/ui/map-api';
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
  const sources = new Map<string, { data: unknown; setData(d: unknown): void }>();
  const features: RenderedFeature[] = [];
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
    map: map as unknown as AppMap,
    calls,
    handlers,
    sources,
    features,
    canvasContainer,
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
    camera: () => cam,
    padding: () => padding,
    finish,
    fire,
    render: () => fire('render'),
    setSourceLoaded: (v: boolean) => void (sourceLoaded = v),
    /** A gesture by hand: its events carry the input event, the camera lands on `next`; `inertia`: the end waits for `endGesture`. */
    gesture(axes: readonly ('center' | 'zoom' | 'bearing' | 'tilt')[], next: Partial<Camera>, o: { inertia?: boolean } = {}) {
      const e = { originalEvent: { type: 'touchmove' } };
      fire('movestart', e);
      const starts = { center: 'dragstart', zoom: 'zoomstart', bearing: 'rotatestart', tilt: 'pitchstart' } as const;
      for (const a of axes) fire(starts[a], e);
      land(next as Ev);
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

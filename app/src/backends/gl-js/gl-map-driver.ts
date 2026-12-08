// GlMapDriver over MapLibre GL JS (step 3.6a): the map's own mechanics that GlJsRenderer (renderers/gl-js-renderer.ts) drives, and that
// MapAdapter, until step 3.7 deletes it, calls for the same jobs, so each has one copy:
//  - map creation (`createGlMap`: the map's options, its field of view, the error log) and whether the base map shows (`baseSettled`);
//  - the camera: every move tagged as the app's own (moved from the GL camera port, step 3.5b), chained eases (`easeId`), stop,
//    `setCamera` in contract axes;
//  - the interaction policy: MapAdapter's interactivity and the ride's gesture policy (steps 3.5d, 3.5e, moved as they were), and the
//    contract's `InteractionPolicy`;
//  - gestures with their provenance: only an `originalEvent` marks a gesture (`isGestureEvent`; the compass's `byUser` move carries one);
//  - double taps: the second touch of a double tap kept from the system's own gestures, and a finger's tap waiting out a double tap
//    (moved from MapAdapter);
//  - taps to hit targets (`onTap`, with the hit sources the drawing registers; MapAdapter's click dispatch reads the same pickers:
//    `sideAt`, `routeStopsAt`), and project/unproject.
// Drawing (the scene's sources and layers) is step 3.6b's; this file only writes a source's data and the map's visibility.
import { angleDelta } from '../../core/heading';
import { secondTapGuard, singleTap } from '../../core/single-tap';
import { FOV_DEG } from '../../core/fit';
import { routeStopHitTestable } from '../../core/route-map';
import type { Camera } from '../../core/scene';
import type { CameraMove, CameraOutcome } from '../../presentation/camera-director';
import type { CameraAxes, CameraAxis, HitTarget, InteractionPolicy, Insets } from '../../renderer-api';
// The contract's discrete tilt as MapLibre's pitch, both ways: the native host's own conversion, so both hosts agree.
import { toAxes, toCamera } from '../../renderer-host/camera-driver';
import type { GlMapDriver } from '../../renderers/gl-js-renderer';
import { projectTapPosition, type AppMap } from '../../ui/map-api';
import type { MarkerCtor } from './map-kit';
import type * as maplibregl from 'maplibre-gl';

/** Symbol fade (pills and labels appearing/disappearing as collisions change). MapLibre's default is 300 ms, which feels sluggish on zoom. */
export const FADE_MS = 120;
/** Zoom levels of out-of-view tiles each source keeps (MapLibre default 5); see the map options. */
export const TILE_CACHE_ZOOM_LEVELS = 2;

/** What `map-gl` (the one run-time import of maplibre-gl) gives map creation. */
export interface GlModule {
  GlMap: new (options: maplibregl.MapOptions) => maplibregl.Map;
  Marker: MarkerCtor;
}

/**
 * The app's MapLibre map, with the style given (built by the caller) and the camera it opens at; resolves once the style has loaded, the
 * interface's cue that it can reveal the map while base tiles still load. `onBuilt` runs on the map as soon as it exists, before the
 * style loads (MapAdapter's perf hooks).
 */
export async function createGlMap(
  gl: GlModule,
  opts: { container: string; style: unknown; start: Camera; onBuilt?: (map: AppMap) => void },
): Promise<AppMap> {
  const { container, style, start } = opts;
  const map = new gl.GlMap({
    container,
    style,
    center: start.center,
    zoom: start.zoom,
    pitch: start.pitch,
    bearing: start.bearing,
    maxPitch: 70,
    fadeDuration: FADE_MS,
    maxTileCacheZoomLevels: TILE_CACHE_ZOOM_LEVELS,
    attributionControl: { compact: true },
    canvasContextAttributes: { antialias: false },
    localIdeographFontFamily: '"PingFang TC","Noto Sans CJK TC",sans-serif',
  } as maplibregl.MapOptions) as unknown as AppMap;
  map.on('error', e => console.error(`[tpbus] map error: ${String(e.error)}\n${e.error instanceof Error ? (e.error.stack ?? '') : ''}`));
  map.setVerticalFieldOfView(FOV_DEG);
  opts.onBuilt?.(map);
  await new Promise<void>(r => (map.isStyleLoaded() ? r() : map.once('style.load', () => r())));
  return map;
}

/** Whether the map is between style rebuilds (backends/gl-js/map-rebuild.ts); the driver takes it so it can be tested without one. */
type Writable = (map: AppMap) => boolean;

/** Whether the base map's source has settled (loaded, failures included), or the style has none. */
export function baseSettled(map: AppMap, writable: Writable): boolean {
  return writable(map) && (!map.getSource('openmaptiles') || map.isSourceLoaded('openmaptiles'));
}

// ---- The camera: the app's own moves ----

/** The tag on a move's event data (and so on each of its events). */
export const CAMERA_MOVE_TAG = 'tpbusCameraMove';

type MoveEvent = { [CAMERA_MOVE_TAG]?: string; originalEvent?: unknown };

/**
 * Whether a map event comes from the person's own input: MapLibre hands it the input event (`originalEvent`), inertia included. The
 * app's moves never carry one (`move`), but for a move the intent marks as the person's (`byUser`, the compass on a route).
 */
export function isGestureEvent(e: unknown): boolean {
  return !!(e as { originalEvent?: unknown } | undefined)?.originalEvent;
}

const linear = (t: number) => t;
const clamp = (v: number, lo = -Infinity, hi = Infinity) => Math.min(hi, Math.max(lo, v));
/** How near the target counts as on it: the route camera's own sameness (features/route/camera.ts `sameCameraValue`) for the centre. */
const CENTER_EPS_DEG = 2e-4,
  ZOOM_EPS = 1e-3,
  ANGLE_EPS_DEG = 0.01;

/** The MapLibre calls a move makes. */
type CameraMap = Pick<AppMap, 'jumpTo' | 'easeTo' | 'on' | 'off' | 'getCenter' | 'getZoom' | 'getPitch' | 'getBearing'> & {
  /** MapLibre's limits, which it clamps a move to (outside `AppMap`'s members, so optional: without them nothing is clamped). */
  getMinZoom?(): number;
  getMaxZoom?(): number;
  getMinPitch?(): number;
  getMaxPitch?(): number;
};

/** Whether the camera stands on the move's target, an axis MapLibre clamps (zoom, pitch limits) compared at its limit. */
function reached(map: CameraMap, t: Partial<Camera>): boolean {
  if (t.center) {
    const c = map.getCenter();
    if (Math.abs(c.lng - t.center[0]) > CENTER_EPS_DEG || Math.abs(c.lat - t.center[1]) > CENTER_EPS_DEG) return false;
  }
  if (t.zoom !== undefined && Math.abs(map.getZoom() - clamp(t.zoom, map.getMinZoom?.(), map.getMaxZoom?.())) > ZOOM_EPS) return false;
  if (t.pitch !== undefined && Math.abs(map.getPitch() - clamp(t.pitch, map.getMinPitch?.(), map.getMaxPitch?.())) > ANGLE_EPS_DEG)
    return false;
  if (t.bearing !== undefined && Math.abs(angleDelta(t.bearing, map.getBearing())) > ANGLE_EPS_DEG) return false;
  return true;
}

/** A move's MapLibre options beyond its target. */
interface MoveOptions {
  /** null: a jump (`jumpTo`); a number: an ease of that length (`easeTo`, even at 0 ms). */
  durationMs: number | null;
  easing?: 'linear';
  /** Links of one chain continue each other (MapLibre's `easeId`). */
  chain?: string;
  /** The person's own move: its events carry `{ type: source }` as their `originalEvent`, so they read as a gesture. */
  byUser?: { source: string };
  /** The framing band's padding, moved with the camera. */
  padding?: Insets;
}

// ---- Taps ----

/** What a hit source finds at a tap: its targets, nearest first by `screenDistancePt` (the renderer sorts across sources). */
export type HitSource = (point: { x: number; y: number }) => readonly HitTarget[];

/** Point features under a tap, nearest first, measured in the tap's own screen coordinates. */
function byDistance(map: AppMap, features: readonly maplibregl.MapGeoJSONFeature[], point: { x: number; y: number }) {
  return features
    .filter(f => f.geometry.type === 'Point')
    .map(f => {
      const p = projectTapPosition(map, (f.geometry as GeoJSON.Point).coordinates as [number, number]);
      return { f, distance: Math.hypot(p.x - point.x, p.y - point.y) };
    })
    .sort((a, b) => a.distance - b.distance);
}

/** The 44 px box a tap queries. */
const tapBox = (pt: { x: number; y: number }): [[number, number], [number, number]] => [
  [pt.x - 22, pt.y - 22],
  [pt.x + 22, pt.y + 22],
];

/**
 * The open place's side under a tap: the nearest side whose pin or arrow (`st-pin`, `st-arrow`) the 44 px box hits, measured to the
 * side's own location (`locations`), since a hidden (opacity 0) feature is still returned. The caller gates on whether they show.
 */
export function sideAt(map: AppMap, point: { x: number; y: number }, locations: ReadonlyMap<string, [number, number]>) {
  let best: { lid: string; distance: number } | undefined;
  for (const h of map.queryRenderedFeatures(tapBox(point), { layers: ['st-pin', 'st-arrow'] })) {
    const lid = h.properties?.lid as string | undefined,
      ll = lid ? locations.get(lid) : undefined;
    if (!lid || !ll) continue;
    const q = projectTapPosition(map, ll),
      distance = Math.hypot(q.x - point.x, q.y - point.y);
    if (!best || distance < best.distance) best = { lid, distance };
  }
  return best;
}

/**
 * The route's stop markers under a tap (`rt-hit`, a 44 px target at every zoom): the nearest one that is hit-testable at the tap's zoom
 * (core/route-map `routeStopHitTestable`) and not hidden (`isHidden`: the hidden focus stops), with its distance; and whether a hidden
 * one is there (`absorbed`: it keeps its hit area as an inert absorber, so the tap must not fall through to what lies behind it).
 */
export function routeStopsAt(map: AppMap, point: { x: number; y: number }, isHidden: (p: GeoJSON.GeoJsonProperties) => boolean) {
  const zoom = map.tapProjection?.zoom ?? map.getZoom();
  const raw = map.queryRenderedFeatures(tapBox(point), { layers: ['rt-hit'] });
  // Hidden features are filtered before the nearest is chosen, so they cannot swallow a visible marker or label: hidden ordinary stops
  // stay gated below z13, and a suppressed focus band un-taps its context/selected markers along with their paint.
  const nearest = byDistance(
    map,
    raw.filter(f => routeStopHitTestable(f.properties, zoom, true) && !isHidden(f.properties)),
    point,
  )[0];
  return {
    nearest: nearest && { properties: nearest.f.properties, distance: nearest.distance },
    absorbed: raw.some(f => isHidden(f.properties)),
  };
}

// ---- The driver ----

type Handler = { enable(options?: unknown): void; disable(): void; isEnabled(): boolean };
const AXIS_OF = { dragstart: 'center', zoomstart: 'zoom', rotatestart: 'bearing', pitchstart: 'tilt' } as const;

export class MapLibreDriver implements GlMapDriver {
  private seq = 0;
  private interactiveOn = true;
  /** Whether the two-finger tilt may be on: off in the route view (`allowTouchPitch`). */
  private touchPitchAllowed = true;
  private policy: InteractionPolicy | null = null;
  private hitSources = new Set<HitSource>();
  /** A tap waiting out a double tap, whose taps zoom the map. */
  private waitingTap = singleTap();
  /** The kind of pointer that last touched down: a mouse's clicks act at once, a finger's wait (see `actOnTap`). */
  private pointer = 'mouse';
  private offs: (() => void)[] = [];

  /** `writable`: whether the map is between style rebuilds (map-rebuild's `styleWritable`). */
  constructor(
    readonly map: AppMap,
    private readonly writable: Writable,
  ) {
    this.installDoubleTaps();
  }

  /** Listen on the map, undone with the rest of `offs` (by default the driver's own, which `dispose` removes). */
  private listen(type: string, fn: (e: never) => void, offs = this.offs) {
    const m = this.map as unknown as { on(t: string, f: unknown): void; off(t: string, f: unknown): void };
    m.on(type, fn);
    offs.push(() => m.off(type, fn));
  }
  private listenDom(target: EventTarget, type: string, fn: (e: never) => void, options?: AddEventListenerOptions) {
    target.addEventListener(type, fn as EventListener, options);
    this.offs.push(() => target.removeEventListener(type, fn as EventListener, options));
  }

  // -- the camera --

  /** The camera move the director asks for (presentation/camera-director `CameraMove`), resolved with its own end (see `run`). */
  move(m: CameraMove): Promise<CameraOutcome> {
    return this.run(m.target, {
      durationMs: m.durationMs,
      easing: m.easing,
      chain: m.chain,
      byUser: m.byUser ? { source: m.source } : undefined,
    });
  }

  /**
   * Move the camera, every move tagged as the app's own. MapLibre hands a call's event data to every event the move fires, and GL's
   * user-move checks read `originalEvent` there (`isGestureEvent`): the event data never carries one, so an app move never reads as a
   * gesture, but for a move marked as the person's own (`byUser`). Resolves with the move's own end, and nothing else: its `moveend`
   * (MapLibre fires it at the end, and when a gesture, `stop` or another move interrupts it) is `completed` when the camera stands on the
   * target, else `interrupted`; `rejected` when the call throws. The links of a chain share one tag, since MapLibre fires one `moveend`
   * for the whole chain: each resolves with it. Supersession is the caller's.
   */
  private run(target: Partial<Camera>, o: MoveOptions): Promise<CameraOutcome> {
    const map = this.map as unknown as CameraMap;
    const tag = o.chain ? `chain:${o.chain}` : `move:${++this.seq}`;
    const eventData: MoveEvent = o.byUser
      ? { originalEvent: { type: o.byUser.source }, [CAMERA_MOVE_TAG]: tag }
      : { [CAMERA_MOVE_TAG]: tag };
    const options = o.padding ? { ...target, padding: { ...o.padding } } : target;
    return new Promise<CameraOutcome>(resolve => {
      const end = (outcome: CameraOutcome) => {
        map.off('moveend', onEnd);
        resolve(outcome);
      };
      // Listening before the call: a jump, or a 0 ms ease, fires its moveend inside it.
      const onEnd = (e: MoveEvent) => {
        if (e?.[CAMERA_MOVE_TAG] === tag) end(reached(map, target) ? 'completed' : 'interrupted');
      };
      map.on('moveend', onEnd);
      try {
        if (o.durationMs === null) map.jumpTo(options, eventData);
        else
          map.easeTo(
            {
              ...options,
              duration: o.durationMs,
              ...(o.easing === 'linear' ? { easing: linear } : {}),
              ...(o.chain ? { easeId: o.chain } : {}),
            },
            eventData,
          );
      } catch {
        end('rejected');
      }
    });
  }

  getCamera(): CameraAxes {
    const c = this.map.getCenter();
    return toAxes({ center: [c.lng, c.lat], zoom: this.map.getZoom(), pitch: this.map.getPitch(), bearing: this.map.getBearing() });
  }

  /**
   * GlJsRenderer's camera: the axes in the framing band `insets` (MapLibre's padding), a jump at 0 ms. `onEnd` once the move has ended,
   * whatever its outcome: the renderer settles the ends it causes itself (a gesture, its own stop or a newer command) before this runs, so
   * what reaches it is a move that completed, or one that ended short of its target otherwise (a target MapLibre clamped), which must not
   * leave the command pending.
   */
  setCamera(axes: CameraAxes, insets: Insets, durationMs: number, onEnd?: () => void): void {
    void this.run(toCamera(axes), { durationMs: durationMs > 0 ? durationMs : null, padding: insets }).then(() => onEnd?.());
  }

  /** End a camera animation (or inertia) where it is. */
  stopCamera(): void {
    this.map.stop();
  }

  // -- interaction --

  /** Whether the map takes gestures (`setInteractive`); MapAdapter's gesture provenance reads it. */
  get interactive(): boolean {
    return this.interactiveOn;
  }

  /**
   * MapAdapter's interactivity (step 3.5d, behind the camera director): toggle the map's gestures only when crossing the threshold, not
   * per frame. The two-finger tilt also needs `allowTouchPitch`.
   */
  setInteractive(on: boolean): void {
    if (on === this.interactiveOn) return;
    this.interactiveOn = on;
    const m = this.map;
    for (const h of [m.dragPan, m.scrollZoom, m.touchZoomRotate, m.doubleClickZoom, m.dragRotate, m.keyboard] as Handler[])
      on ? h.enable() : h.disable();
    if (on && this.touchPitchAllowed) m.touchPitch.enable();
    else m.touchPitch.disable();
  }

  /** The two-finger tilt: off in the route view (MapAdapter's route mode), back on with it when the map is interactive. */
  allowTouchPitch(on: boolean): void {
    this.touchPitchAllowed = on;
    if (!on) this.map.touchPitch.disable();
    else if (this.interactiveOn) this.map.touchPitch.enable();
  }

  /**
   * The ride's gesture policy (step 3.5e, behind the camera director). While riding, pinch and wheel zoom around the camera's centre (the
   * bus), so a zoom alone never moves the bus off its place, and the map does not rotate. A handler `setInteractive` has switched off (a
   * non-interactive mode) stays off: the zoom handlers are skipped, touch rotation's flag is cleared without enabling it (MapLibre's
   * `enableRotation` waits for its zoom handler), and mouse rotation waits for `setInteractive(true)`, which enables it.
   */
  setRideGestures(on: boolean): void {
    const m = this.map;
    for (const h of [m.scrollZoom, m.touchZoomRotate] as Handler[]) {
      if (!h.isEnabled()) continue;
      h.disable();
      h.enable(on ? { around: 'center' } : undefined);
    }
    if (on) {
      m.dragRotate.disable();
      m.touchZoomRotate.disableRotation();
    } else {
      if (this.interactiveOn) m.dragRotate.enable();
      m.touchZoomRotate.enableRotation();
    }
  }

  /**
   * The contract's interaction policy (renderer-api `InteractionPolicy`), as MapLibre's handlers: pan (drag and keyboard), zoom (wheel,
   * pinch), rotate (mouse drag and the pinch's twist), pitch (the two-finger tilt), double-tap zoom, every handler set each time (the
   * renderer sends a policy only when it changed). One caller each until step 3.7: MapAdapter switches the handlers with `setInteractive`
   * and `setRideGestures`, GlJsRenderer with this.
   */
  setInteraction(policy: InteractionPolicy): void {
    this.policy = { ...policy };
    const m = this.map;
    const set = (h: Handler, on: boolean) => (on ? h.enable() : h.disable());
    set(m.dragPan as Handler, policy.pan);
    set(m.keyboard as Handler, policy.pan || policy.zoom);
    set(m.scrollZoom as Handler, policy.zoom);
    set(m.touchZoomRotate as Handler, policy.zoom);
    if (policy.rotate) m.touchZoomRotate.enableRotation();
    else m.touchZoomRotate.disableRotation();
    set(m.dragRotate as Handler, policy.rotate);
    set(m.touchPitch as Handler, policy.pitch);
    set(m.doubleClickZoom as Handler, policy.doubleTapZoom);
    this.interactiveOn = policy.pan || policy.zoom || policy.rotate;
  }

  // -- gestures --

  /**
   * A gesture's start and end, in contract axes. A gesture is a move whose events carry the person's input (`isGestureEvent`): it starts
   * at its first `move` (or its `moveend`, if it has none), with the axes its start events took (`dragstart` the centre, `zoomstart` the
   * zoom, `rotatestart` the bearing, `pitchstart` the tilt; MapLibre fires them right after `movestart`), and ends at its own `moveend`,
   * after inertia (or at the first `moveend` once the map has stopped moving, should a gesture's own end come without its input). An app
   * move's events (tagged, no `originalEvent`) never start one, and end none while the gesture still moves the map.
   */
  onGesture(callbacks: { onStart: (axes: CameraAxis[], cam: CameraAxes) => void; onEnd: (axes: CameraAxis[], cam: CameraAxes) => void }) {
    let active: { axes: Set<CameraAxis>; started: boolean } | null = null;
    const axesOf = (a: Set<CameraAxis>): CameraAxis[] => (a.size ? [...a] : ['center', 'zoom', 'bearing', 'tilt']);
    const start = () => {
      if (!active || active.started) return;
      active.started = true;
      callbacks.onStart(axesOf(active.axes), this.getCamera());
    };
    const offs: (() => void)[] = [];
    const on = (type: string, fn: (e: unknown) => void) => this.listen(type, fn, offs);
    on('movestart', e => {
      if (isGestureEvent(e) && !active) active = { axes: new Set(), started: false };
    });
    for (const [type, axis] of Object.entries(AXIS_OF))
      on(type, e => {
        if (active && isGestureEvent(e)) active.axes.add(axis);
      });
    on('move', e => {
      if (isGestureEvent(e)) start();
    });
    on('moveend', e => {
      if (!active || (!isGestureEvent(e) && this.map.isMoving())) return;
      start();
      const axes = axesOf(active.axes);
      active = null;
      callbacks.onEnd(axes, this.getCamera());
    });
    return () => offs.forEach(off => off());
  }

  // -- double taps --

  /**
   * Keep the second touch of a double tap for the map's zoom, in every view: iOS would otherwise run its own double-tap gesture on it,
   * and holding that touch still brings up the text-selection magnifier. MapLibre reads the touches itself, so double-tap zoom and
   * double-tap-and-drag zoom still work; only the browser's click for that second touch is dropped, and a double tap is a zoom. Any new
   * contact anywhere (a second tap, a pan, the sheet, a button) means a tap still waiting must not act on top of it, and a zoom by the
   * person's own hand (double or two-finger tap, pinch) means the tap before it was not asking for anything.
   */
  private installDoubleTaps() {
    const container = this.map.getCanvasContainer();
    const doubleTouch = secondTapGuard();
    this.listenDom(
      container,
      'touchstart',
      (e: TouchEvent) => {
        if (doubleTouch.start(e.touches, e.timeStamp) && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    this.listenDom(
      container,
      'touchend',
      (e: TouchEvent) => {
        const t = e.changedTouches[0];
        if (t && !e.touches.length) doubleTouch.end(t, e.timeStamp);
      },
      { passive: true },
    );
    this.listenDom(container, 'touchcancel', () => doubleTouch.reset(), { passive: true });
    this.listenDom(
      window,
      'pointerdown',
      (e: PointerEvent) => {
        this.pointer = e.pointerType;
        this.waitingTap.cancel();
      },
      { capture: true, passive: true },
    );
    this.listen('dblclick', () => this.waitingTap.cancel());
    this.listen('zoomstart', (e: unknown) => {
      if (isGestureEvent(e)) this.waitingTap.cancel();
    });
  }

  /** The kind of pointer that last touched down (`mouse`, `touch`, `pen`). */
  get lastPointer(): string {
    return this.pointer;
  }

  /**
   * Run what a tap on the map asks for. A finger's tap first waits a moment for a second one (core/single-tap `TAP_WAIT_MS`): on a busy
   * map the first tap of a double tap (or of a double tap and drag, the one-finger zoom) nearly always lands on a stop, and must not open
   * it. A mouse double-click is rare and deliberate, so a click acts at once.
   */
  actOnTap(e: MouseEvent, action: () => void): void {
    if (this.pointer === 'mouse') action();
    else this.waitingTap.tap(action, e);
  }

  /** Wait out a double tap whatever the pointer (a tap beside the route); a second tap near the first makes both a zoom. */
  afterDoubleTapWait(e: MouseEvent, action: () => void): void {
    this.waitingTap.tap(action, e);
  }

  /** The tap still waiting must not act (another kind of tap, a change of view). */
  cancelWaitingTap(): void {
    this.waitingTap.cancel();
  }

  // -- taps --

  /** Add what the drawing hit-tests at a tap (its layers' targets); returns its removal. */
  addHitSource(source: HitSource): () => void {
    this.hitSources.add(source);
    return () => this.hitSources.delete(source);
  }

  /** Every registered source's targets at a screen point, as found at that moment. */
  hitsAt(point: { x: number; y: number }): HitTarget[] {
    return [...this.hitSources].flatMap(s => [...s(point)]);
  }

  /**
   * A tap: its point, its coordinate and the targets under it as they were when it landed (touch-time hits, contract §7). While double-tap
   * zoom is on, a finger's tap waits out a double tap (`actOnTap`), so a double tap on a stop zooms without tapping it; with it off (the
   * policy's `doubleTapZoom`), a tap acts at once.
   */
  onTap(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void {
    const onClick = (e: maplibregl.MapMouseEvent) => {
      this.waitingTap.cancel(); // any later tap replaces a waiting one
      const point = { x: e.point.x, y: e.point.y },
        coord: [number, number] = [e.lngLat.lng, e.lngLat.lat],
        hits = this.hitsAt(point),
        act = () => cb(point, coord, hits);
      if (this.policy && !this.policy.doubleTapZoom) act();
      else this.actOnTap(e.originalEvent, act);
    };
    this.map.on('click', onClick);
    return () => this.map.off('click', onClick);
  }

  // -- the base map and frames --

  /** Once, on a frame where the base map's source has settled (loaded, failures included). */
  onBasemapUsable(cb: () => void): () => void {
    const check = () => {
      if (!baseSettled(this.map, this.writable)) return;
      this.map.off('render', check);
      cb();
    };
    this.map.on('render', check);
    this.map.triggerRepaint();
    return () => this.map.off('render', check);
  }

  /** Resolves on a frame where the base source has settled, including failures (true), or after the grace period (false). */
  whenBaseShown(graceMs = 300): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => {
        off();
        resolve(false);
      }, graceMs);
      const off = this.onBasemapUsable(() => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
  }

  /** Each frame MapLibre draws. */
  onFrame(cb: () => void): () => void {
    this.map.on('render', cb);
    return () => this.map.off('render', cb);
  }

  // -- drawing (step 3.6b draws the scene) --

  /** A GeoJSON source's data: written, or the source added with it. Nothing while the style is being rebuilt. */
  setSourceData(sourceId: string, fc: GeoJSON.FeatureCollection): void {
    if (!this.writable(this.map)) return;
    const source = this.map.getSource<maplibregl.GeoJSONSource>(sourceId);
    if (source) source.setData(fc);
    else this.map.addSource(sourceId, { type: 'geojson', data: fc });
  }

  /** The stop layers step 3.6b adds read the emphasis; nothing draws it yet. */
  setStopEmphasis(_activeLocationIds: readonly string[], _dim: boolean): void {}

  /** Whether the map shows at all (the scene profile's visibility). */
  setVisible(visible: boolean): void {
    this.map.getContainer().style.visibility = visible ? '' : 'hidden';
  }

  // -- projection --

  /** Screen point (logical pt from the map's top-left) of a coordinate under the current camera. */
  project(lonLat: readonly [number, number]): { x: number; y: number } {
    const p = this.map.project([lonLat[0], lonLat[1]]);
    return { x: p.x, y: p.y };
  }

  /** Coordinate under a screen point. */
  unproject(point: { x: number; y: number }): [number, number] {
    const ll = this.map.unproject([point.x, point.y]);
    return [ll.lng, ll.lat];
  }

  /** Remove the driver's own listeners and end a waiting tap. The map is its creator's to remove. */
  dispose(): void {
    this.waitingTap.cancel();
    this.offs.forEach(off => off());
    this.offs = [];
    this.hitSources.clear();
  }
}

// GlMapDriver over MapLibre GL JS (step 3.6a): the map's own mechanics that GlJsRenderer (renderers/gl-js-renderer.ts) drives:
//  - map creation (`createGlMap`: the map's options, its field of view, the error log) and whether the base map shows (`baseSettled`);
//  - the camera: every move tagged as the app's own (moved from the GL camera port, step 3.5b), continuing moves (`easeId`), stop,
//    `setCamera` in contract axes;
//  - the interaction policy: the map's interactivity, the ride's gesture policy (steps 3.5d, 3.5e) and the contract's `InteractionPolicy`;
//  - gestures with their provenance: only an `originalEvent` marks a gesture (`isGestureEvent`; the compass's `byUser` move carries one),
//    each starting from the camera before its first frame;
//  - double taps: the second touch of a double tap kept from the system's own gestures, and a finger's tap waiting out a double tap;
//  - taps to hit targets (`onTap`, with the hit sources the drawing registers; the route-stop picker `routeStopsAt`), and
//    project/unproject.
// Drawing (the scene's sources and layers) is GlScene's; this file only writes a source's data and the map's visibility.
// The framing band (MapLibre's padding): the renderer host owns it, sent with each `setCamera` as its viewport's insets.
import { settleEase } from '../../core/spring';
import { angleDelta } from '../../core/heading';
import { secondTapGuard, singleTap } from '../../core/single-tap';
import { FOV_DEG } from '../../core/fit';
import { routeStopHitTestable } from '../../core/route-map';
import type { Camera } from '../../core/scene';
import type { CameraMove, CameraOutcome } from '../../presentation/camera-director';
import type {
  BasemapState,
  CameraAxes,
  CameraAxis,
  HitTarget,
  InteractionPolicy,
  Insets,
  LocationPresentation,
  RenderProfile,
  SignalHead,
  BikeCountsState,
  BikeStationsState,
  MetroLayerState,
  TransitContext,
  Viewport,
} from '../../renderer-api';
// The contract's discrete tilt as MapLibre's pitch, both ways: the native host's own conversion, so both hosts agree.
import { toAxes, toCamera } from '../../renderer-host/camera-driver';
import type { GlMapDriver, GlSceneDrawing } from '../../renderers/gl-js-renderer';
import type { FleetTrack } from '../../core/fleet-motion';

/** What draws the scene's parts on the driver's map. */
export interface SceneSink extends GlSceneDrawing {
  /** A bus is followed (the ride: the interaction policy's `anchorGesturesToCenter`, contract §7): the bus layer draws the ride's look. */
  setFollowing(on: boolean): void;
}
import type { MapGeoJSONFeature, MapMouseEvent, MapOptions, Map as MapLibreMap } from 'maplibre-gl';
import type { MarkerCtor } from './map-kit';

/** Symbol fade (pills and labels appearing/disappearing as collisions change). MapLibre's default is 300 ms, which feels sluggish on zoom. */
export const FADE_MS = 120;
/** Zoom levels of out-of-view tiles each source keeps (MapLibre default 5); see the map options. */
export const TILE_CACHE_ZOOM_LEVELS = 2;

/** The open attribution's height on one line (24px, plus a 1.3 text scale's taller line); two lines are 40px or more. */
export const ATTRIBUTION_ONE_LINE_PX = 34;

/**
 * The compact attribution opens on its own at launch. Where its credit line does not fit on one line (a large system text size, a narrow
 * screen), it would wrap up under the floating buttons, which keep clear of one line only: fold it to its ⓘ button, as a drag does. A
 * tap on ⓘ still opens it. Run once, at the first idle (`foldAttributionAtIdle`), so a rider's own tap is never undone.
 */
export function foldWrappedAttribution(root: ParentNode): boolean {
  const attrib = root.querySelector<HTMLElement>('.maplibregl-compact-show');
  if (!attrib || attrib.offsetHeight <= ATTRIBUTION_ONE_LINE_PX) return false;
  attrib.classList.remove('maplibregl-compact-show');
  return true;
}

/** `foldWrappedAttribution` at the map's first idle, unless the rider has tapped the attribution before then (their tap stands). */
export function foldAttributionAtIdle(map: Pick<MapLibreMap, 'getContainer' | 'once'>): void {
  const box = map.getContainer();
  let tapped = false;
  box.querySelector('.maplibregl-ctrl-attrib')?.addEventListener('click', () => (tapped = true), { once: true });
  map.once('idle', () => tapped || foldWrappedAttribution(box));
}

/** What `map-gl` (the one run-time import of maplibre-gl) gives map creation. */
export interface GlModule {
  GlMap: new (options: MapOptions) => MapLibreMap;
  Marker: MarkerCtor;
}

/**
 * The app's MapLibre map, with the style given (built by the caller) and the camera it opens at; resolves once the style has loaded, the
 * interface's cue that it can reveal the map while base tiles still load. `onBuilt` runs on the map as soon as it exists, before the
 * style loads (MapAdapter's perf hooks).
 */
export async function createGlMap(
  gl: GlModule,
  opts: { container: string; style: unknown; start: Camera; onBuilt?: (map: MapLibreMap) => void },
): Promise<MapLibreMap> {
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
  } as MapOptions) as unknown as MapLibreMap;
  map.on('error', e => console.error(`[tpbus] map error: ${String(e.error)}\n${e.error instanceof Error ? (e.error.stack ?? '') : ''}`));
  foldAttributionAtIdle(map);
  map.setVerticalFieldOfView(FOV_DEG);
  opts.onBuilt?.(map);
  await new Promise<void>(r => (map.isStyleLoaded() ? r() : map.once('style.load', () => r())));
  return map;
}

/** Whether the map is between style rebuilds (backends/gl-js/map-rebuild.ts); the driver takes it so it can be tested without one. */
type Writable = (map: MapLibreMap) => boolean;

/** Whether the base map's source has settled (loaded, failures included), or the style has none. */
export function baseSettled(map: MapLibreMap, writable: Writable): boolean {
  return writable(map) && (!map.getSource('openmaptiles') || map.isSourceLoaded('openmaptiles'));
}

// ---- The camera: the app's own moves ----

/** The `easeId` of GlJsRenderer's continuing camera commands (CameraCommand `continues`). */
const CONTINUING = 'tpbus-continuing';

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
type CameraMap = Pick<MapLibreMap, 'jumpTo' | 'easeTo' | 'on' | 'off' | 'getCenter' | 'getZoom' | 'getPitch' | 'getBearing'> & {
  /** MapLibre's limits, which it clamps a move to (outside `MapLibreMap`'s members, so optional: without them nothing is clamped). */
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

/** A long press: held this long (ms), moving at most this far (CSS px); and not starting this soon after a release (a double tap). */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 10;
const DOUBLE_TAP_GUARD_MS = 300;

/** The point feature nearest a tap (the first of equals), measured in the tap's own screen coordinates. */

function nearestPoint(map: MapLibreMap, features: readonly MapGeoJSONFeature[], point: { x: number; y: number }) {
  let best: { f: MapGeoJSONFeature; distance: number } | undefined;
  for (const f of features) {
    if (f.geometry.type !== 'Point') continue;
    const p = map.project(f.geometry.coordinates as [number, number]),
      distance = Math.hypot(p.x - point.x, p.y - point.y);
    if (!best || distance < best.distance) best = { f, distance };
  }
  return best;
}

/** The 44 px box a tap queries. */
const tapBox = (pt: { x: number; y: number }): [[number, number], [number, number]] => [
  [pt.x - 22, pt.y - 22],
  [pt.x + 22, pt.y + 22],
];

/**
 * The route's stop markers under a tap (`rt-hit`, a 44 px target at every zoom): the nearest one that is hit-testable at the tap's zoom
 * (core/route-map `routeStopHitTestable`), with its distance.
 */
export function routeStopsAt(map: MapLibreMap, point: { x: number; y: number }) {
  const zoom = map.getZoom();
  const raw = map.queryRenderedFeatures(tapBox(point), { layers: ['rt-hit'] });
  // Untappable features are filtered before the nearest is chosen, so they cannot swallow a visible marker or label: hidden ordinary
  // stops stay gated below z13.
  const nearest = nearestPoint(
    map,
    raw.filter(f => routeStopHitTestable(f.properties, zoom, true)),
    point,
  );
  return { nearest: nearest && { properties: nearest.f.properties, distance: nearest.distance } };
}

// ---- The driver ----

type Handler = { enable(options?: unknown): void; disable(): void; isEnabled(): boolean };
const AXIS_OF = { dragstart: 'center', zoomstart: 'zoom', rotatestart: 'bearing', pitchstart: 'tilt' } as const;

/**
 * What the map's gestures follow, one model for both ways of setting it: `policy` (the contract's `InteractionPolicy`: GlJsRenderer's
 * `setInteraction`, or MapAdapter's `setInteractive`, which is all on or all off), `touchPitch` (the two-finger tilt allowed: off in
 * MapAdapter's route view) and `ride` (the ride's gestures: zoom about the centre, no rotation).
 */
export interface GestureState {
  policy: InteractionPolicy;
  touchPitch: boolean;
  ride: boolean;
}

const ALL_ON: InteractionPolicy = { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true };
const ALL_OFF: InteractionPolicy = { pan: false, zoom: false, rotate: false, pitch: false, doubleTapZoom: false };
export class MapLibreDriver implements GlMapDriver {
  private seq = 0;
  /** Each chain's link still waiting for its end: a link carried on by the next one ends `superseded` (one listener per chain). */
  private chainLinks = new Map<string, (outcome: CameraOutcome) => void>();
  private gestures: GestureState = { policy: ALL_ON, touchPitch: true, ride: false };
  /** The zoom handlers' `around` as last enabled, and the pinch's twist as last set (MapLibre does not report either). */
  private zoomAround: 'center' | undefined = undefined;
  private twist = true;
  private hitSources = new Set<HitSource>();
  /** A tap waiting out a double tap, whose taps zoom the map. */
  private waitingTap = singleTap();
  /** The kind of pointer that last touched down: a mouse's clicks act at once, a finger's wait (see `actOnTap`). */
  private pointer = 'mouse';
  private offs: (() => void)[] = [];

  /**
   * `writable`: whether the map is between style rebuilds (map-rebuild's `styleWritable`). The gestures start as MapLibre's own (all on).
   * The driver disposes of itself when its map is removed.
   */
  constructor(
    readonly map: MapLibreMap,
    private readonly writable: Writable,
  ) {
    this.installDoubleTaps();
    this.listen('remove', () => this.dispose());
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
   * for the whole chain: a link resolves `superseded` when the next one carries it on (so a long chain, a compass turn, keeps one
   * listener), the last with the chain's end. Other supersession is the caller's.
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
        if (o.chain && this.chainLinks.get(o.chain) === end) this.chainLinks.delete(o.chain);
        resolve(outcome);
      };
      if (o.chain) {
        this.chainLinks.get(o.chain)?.('superseded');
        this.chainLinks.set(o.chain, end);
      }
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
              easing: o.easing === 'linear' ? linear : settleEase, // the app's one camera curve (ui/motion): a sheet settles on it too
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
  setCamera(axes: CameraAxes, insets: Insets, durationMs: number, onEnd?: () => void, continues = false): void {
    const move: MoveOptions = { durationMs: durationMs > 0 ? durationMs : null, padding: insets };
    // A continuing move carries on the one running (MapLibre's `easeId`: no stop, no moveend and movestart between them), at a
    // constant speed: an ease in and out per link would slow the camera at every join.
    if (continues && move.durationMs !== null) Object.assign(move, { chain: CONTINUING, easing: 'linear' });
    void this.run(toCamera(axes), move).then(() => onEnd?.());
  }

  /** End a camera animation (or inertia) where it is. */
  stopCamera(): void {
    this.map.stop();
  }

  // -- interaction --

  /** Whether the map takes gestures (pan, zoom or rotate on); MapAdapter's gesture provenance reads it. */
  get interactive(): boolean {
    const p = this.gestures.policy;
    return p.pan || p.zoom || p.rotate;
  }

  /** What the gestures follow now (a copy). */
  gestureState(): GestureState {
    return { ...this.gestures, policy: { ...this.gestures.policy } };
  }

  /**
   * MapAdapter's interactivity (step 3.5d, behind the camera director): every gesture on or off, as a policy. Only a crossing switches
   * anything, as before (a handler something else switched since stays as it is).
   */
  setInteractive(on: boolean): void {
    if (on === this.interactive) return;
    this.gestures = { ...this.gestures, policy: on ? ALL_ON : ALL_OFF };
    this.applyGestures();
  }

  /** The two-finger tilt: off in the route view (MapAdapter's route mode), back with the policy's `pitch` outside it. */
  allowTouchPitch(on: boolean): void {
    this.gestures = { ...this.gestures, touchPitch: on };
    this.applyGestures();
  }

  /**
   * The ride's gesture policy (step 3.5e, behind the camera director). While riding, pinch and wheel zoom around the camera's centre (the
   * bus), so a zoom alone never moves the bus off its place, and the map does not rotate. It narrows the policy and never widens it: a
   * gesture the policy has off (a non-interactive mode) stays off, and comes back, about the centre, when the policy turns it on.
   */
  setRideGestures(on: boolean): void {
    this.gestures = { ...this.gestures, ride: on };
    this.applyGestures();
  }

  /**
   * The contract's interaction policy (renderer-api `InteractionPolicy`): pan (drag and keyboard), zoom (wheel, pinch), rotate (mouse drag
   * and the pinch's twist), pitch (the two-finger tilt), double-tap zoom. Every handler is set each time (the renderer sends a policy only
   * when it changed).
   */
  setInteraction(policy: InteractionPolicy): void {
    this.gestures = { ...this.gestures, policy: { ...policy } };
    this.applyGestures(true);
    this.scene?.setFollowing(!!policy.anchorGesturesToCenter);
  }

  /**
   * MapLibre's handlers from the gesture state. A handler is switched only when it differs from what it should be (`force`: every one),
   * so a setting that changes nothing switches nothing.
   */
  private applyGestures(force = false) {
    const m = this.map,
      { policy: p, touchPitch, ride } = this.gestures;
    const around = ride ? ('center' as const) : undefined;
    const set = (h: Handler, on: boolean, options?: unknown, reEnable = false) => {
      if (!on) {
        if (force || h.isEnabled()) h.disable();
      } else if (force || reEnable || !h.isEnabled()) {
        h.disable();
        h.enable(options);
      }
    };
    const aroundChanged = around !== this.zoomAround;
    set(m.dragPan as Handler, p.pan);
    set(m.keyboard as Handler, p.pan || p.zoom);
    set(m.scrollZoom as Handler, p.zoom, around && { around }, aroundChanged);
    set(m.touchZoomRotate as Handler, p.zoom, around && { around }, aroundChanged);
    if (p.zoom) this.zoomAround = around;
    // The pinch's twist: off while riding or when the policy has no rotation (MapLibre applies it whenever its zoom handler is on).
    const twist = p.rotate && !ride;
    if (force || twist !== this.twist) {
      if (twist) m.touchZoomRotate.enableRotation();
      else m.touchZoomRotate.disableRotation();
      this.twist = twist;
    }
    set(m.dragRotate as Handler, p.rotate && !ride);
    set(m.touchPitch as Handler, p.pitch && touchPitch);
    set(m.doubleClickZoom as Handler, p.doubleTapZoom);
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
    // Where the camera stood before the gesture: MapLibre applies a gesture's first frame before it fires the gesture's first event, so
    // the camera read then has already moved (a pinch's first step, up to 0.05 zoom). The camera is kept as each move that is not a
    // gesture leaves it (an ease's frames, and the frame a gesture stopped it on), so the gesture starts from where the camera was.
    let before = this.getCamera();
    const axesOf = (a: Set<CameraAxis>): CameraAxis[] => (a.size ? [...a] : ['center', 'zoom', 'bearing', 'tilt']);
    const start = () => {
      if (!active || active.started) return;
      active.started = true;
      callbacks.onStart(axesOf(active.axes), before);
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
      else if (!active) before = this.getCamera();
    });
    on('moveend', e => {
      if (!active && !isGestureEvent(e)) before = this.getCamera();
      if (!active || (!isGestureEvent(e) && this.map.isMoving())) return;
      start();
      const axes = axesOf(active.axes);
      active = null;
      before = this.getCamera();
      callbacks.onEnd(axes, before);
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
   *
   * Installed with the driver, as soon as the map exists and before its style has loaded (MapAdapter installed them after): harmless, as
   * the guard only keeps a second touch on the map's own canvas from the system (the map takes double taps itself from the start, a
   * zoom), and the rest only cancels a waiting tap, of which there is none before a click handler runs.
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
        if (e.isPrimary) this.longPressed = false;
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
   * map's double-click zoom handler: the policy's `doubleTapZoom`, or a non-interactive map), a tap acts at once.
   */
  onTap(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void {
    const onClick = (e: MapMouseEvent) => {
      this.waitingTap.cancel(); // any later tap replaces a waiting one
      const point = { x: e.point.x, y: e.point.y },
        coord: [number, number] = [e.lngLat.lng, e.lngLat.lat],
        hits = this.hitsAt(point),
        act = () => cb(point, coord, hits);
      this.actOnMapTap(e.originalEvent, act);
    };
    this.map.on('click', onClick);
    this.taps.add(cb);
    return () => {
      this.map.off('click', onClick);
      this.taps.delete(cb);
    };
  }

  /** The `onTap` listeners. */
  private taps = new Set<(point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void>();

  /**
   * Act on a tap as `onTap` does: at once while double-tap zoom is off, else as `actOnTap` (a mouse at once, a finger after the double-tap
   * wait). A keyboard's activation of a page control (`detail` 0) acts at once: it cannot be a double tap. The click a long press's
   * release makes is not a tap, on the map or on a pill.
   */
  actOnMapTap(e: MouseEvent, action: () => void): void {
    if (this.longPressed && e.detail !== 0) return;
    if (e.detail === 0 || !(this.map.doubleClickZoom as Handler).isEnabled()) action();
    else this.actOnTap(e, action);
  }

  /**
   * A tap on something drawn over the map that takes its own clicks (a DOM pill): to `onTap`'s listeners at once, with its targets, as a
   * map tap would be (the caller waits out a double tap first, `actOnMapTap`). `point` in the map's own coordinates.
   */
  tapAt(point: { x: number; y: number }, hits: HitTarget[]): void {
    const coord = this.unproject(point);
    for (const cb of [...this.taps]) cb(point, coord, hits);
  }

  /** The last press was a long one: the click its release makes, however long the hold, is not a tap. Until the next press. */
  private longPressed = false;
  /** A touch's own menu that comes until then (performance.now ms) belongs to the long press that just fired. */
  private longPressedUntil = 0;

  /**
   * A long press (trip setup design 2.4b): one finger (or pen) held LONG_PRESS_MS within LONG_PRESS_SLOP_PX, with no second finger and
   * not on a control over the map; or a mouse's right-click. MapLibre has no such event and iOS Safari sends no contextmenu for touch, so
   * it is timed here on pointer events.
   */
  onLongPress(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void {
    const el = this.map.getCanvasContainer();
    let start: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
    let lastUp = -Infinity;
    const cancel = () => {
      if (start) clearTimeout(start.timer);
      start = null;
    };
    const fire = (clientX: number, clientY: number) => {
      const r = el.getBoundingClientRect();
      const point = { x: clientX - r.left, y: clientY - r.top };
      this.longPressed = true;
      this.longPressedUntil = performance.now() + 800;
      cb(point, this.unproject(point), this.hitsAt(point));
    };
    const down = (e: PointerEvent) => {
      if (start) return cancel(); // a second finger: a pinch, not a press
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      if (performance.now() - lastUp < DOUBLE_TAP_GUARD_MS) return; // the second tap of a double-tap-drag zoom
      const { pointerId: id, clientX: x, clientY: y } = e;
      start = { id, x, y, timer: setTimeout(() => ((start = null), fire(x, y)), LONG_PRESS_MS) };
    };
    const move = (e: PointerEvent) => {
      if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > LONG_PRESS_SLOP_PX) cancel();
    };
    const up = () => {
      lastUp = performance.now();
      cancel();
    };
    const menu = (e: MouseEvent) => {
      e.preventDefault();
      if ((e as PointerEvent).pointerType && (e as PointerEvent).pointerType !== 'mouse') return; // a touch's own menu: the timer has it
      // A WebView that sends a touch's menu without a pointerType: the touch timer has it (pending, or just fired).
      if (start || performance.now() < this.longPressedUntil) return;
      fire(e.clientX, e.clientY);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('contextmenu', menu);
    this.map.on('movestart', cancel);
    return () => {
      cancel();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('contextmenu', menu);
      this.map.off('movestart', cancel);
    };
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

  // -- drawing (step 3.6b) --

  /** What draws the scene on this map (backends/gl-js/gl-scene-feed.ts); none: the driver draws nothing (MapAdapter draws its own). */
  scene: SceneSink | null = null;

  drawContext(context: TransitContext): void {
    this.scene?.drawContext(context);
  }
  setViewport(viewport: Viewport): void {
    this.scene?.setViewport(viewport);
  }
  setLocation(location: LocationPresentation): void {
    this.scene?.setLocation(location);
  }
  setBasemap(basemap: BasemapState): void {
    this.scene?.setBasemap(basemap);
  }
  setProfile(profile: RenderProfile): void {
    this.scene?.setProfile(profile);
  }
  setFleet(fleet: readonly FleetTrack[]): void {
    this.scene?.setFleet(fleet);
  }
  setSignals(heads: readonly SignalHead[]): void {
    this.scene?.setSignals(heads);
  }
  setBikes(bikes: BikeStationsState | undefined): void {
    this.scene?.setBikes?.(bikes);
  }

  setBikeCounts(counts: BikeCountsState | undefined): void {
    this.scene?.setBikeCounts?.(counts);
  }

  setMetro(metro: MetroLayerState | undefined): void {
    this.scene?.setMetro?.(metro);
  }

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

  private readonly fleetFrames = new Set<() => void>();
  /** Each frame the bus layer draws (GlMapDriver.onFleetFrame): its buses move on its own canvas while the map may not redraw. */
  onFleetFrame(cb: () => void): () => void {
    this.fleetFrames.add(cb);
    return () => this.fleetFrames.delete(cb);
  }
  /** The bus layer drew a frame (wired by the GL host's builder). */
  fleetFrame(): void {
    for (const cb of this.fleetFrames) cb();
  }

  /** Remove the driver's own listeners and end a waiting tap. The map is its creator's to remove. */
  dispose(): void {
    this.waitingTap.cancel();
    this.offs.forEach(off => off());
    this.offs = [];
    this.hitSources.clear();
  }
}

// Renderer-neutral test hook: `window.__tpbus.view` in dev and VITE_DEBUG builds (the test gate for the GL JS cutover).
// The browser flows that check product behaviour read the map through this hook, not through the map host's or the GL backend's own
// objects, so they hold on every backend.
// It answers what the app asked the map to show (the last route scene, the ride's line, the last camera command) and what the map
// shows now (its camera, whether it moves, when it is idle), whatever draws it. `gl` is the raw MapLibre GL JS map on a GL JS backend
// (null on a native one), for the parts of a flow that inspect how GL JS drew something (its layer ids): those parts are GL-specific
// and must keep the layer ids, or be ported, when the backend changes.
import type { FleetView } from '../core/prediction/contract';
import { routeMapFeatures, type RouteMapInput } from '../core/route-map';
import { callouts, routeChannels } from '../presentation/context-channels';
// eslint-disable-next-line no-restricted-syntax -- the routes scene as GL draws it (route-draw), for the flows' routeScene
import { routeLineFeatures, routePills, routeStopFeatures, type RoutePill } from '../backends/gl-js/route-draw';
import type { Camera } from '../core/scene';
import type { CameraMove as DirectorMove } from '../presentation/camera-director';

export type LonLat = [number, number];

/** A camera command the map received: from the app, or (with `user`) from a gesture's own animation (inertia, a double tap). */
export interface CameraCommandRecord {
  kind: 'jump' | 'ease';
  /** Counts every command since the hook was installed. */
  seq: number;
  center?: LonLat;
  zoom?: number;
  pitch?: number;
  bearing?: number;
  durationMs?: number;
  user: boolean;
}

/** One camera movement starting or ending; `user` when a gesture moved it. */
export interface CameraMove {
  phase: 'start' | 'end';
  user: boolean;
  camera: Camera;
}

/** The ride's line as the app last asked for it: the road ahead, or with `muted` the whole route faint. */
export interface RideAheadRecord {
  points: LonLat[];
  muted: boolean;
}

/** The feature properties of the route overlay the app asked for, as the web map draws it (backends/gl-js/route-draw.ts), per part of the overlay. */
export interface RouteSceneRecord {
  stops: Record<string, unknown>[];
  /** Solid links. */
  line: Record<string, unknown>[];
  /** Dashed (approximate) links. */
  approx: Record<string, unknown>[];
  /** Every link's casing. */
  casing: Record<string, unknown>[];
  /** The stops' name pills, as both maps draw them (backends/gl-js/route-draw.ts `routePills`: the selected stop's and the ride destination's). */
  labels: Pick<RoutePill, 'occurrence' | 'locationId' | 'name' | 'role'>[];
  /** Where each stop marker is, by location id. */
  stopAt: Record<string, LonLat>;
}

type CameraOptions = { center?: unknown; zoom?: number; pitch?: number; bearing?: number; duration?: number };
type MapEvent = { originalEvent?: unknown };
type Listener = (e: MapEvent) => void;

/** What the hook uses of the raw MapLibre map on gl (RendererMapHost `glMap`): its camera calls, which it records, and its projection. */
interface GlMapHook {
  jumpTo(o: CameraOptions, e?: unknown): unknown;
  easeTo(o: CameraOptions, e?: unknown): unknown;
  isMoving(): boolean;
  loaded(): boolean;
  project(lonLat: LonLat): { x: number; y: number };
  unproject(xy: [number, number]): { lng: number; lat: number };
}

/** What the hook needs of the map host: RendererMapHost, on native and gl. */
export interface ViewHookHost {
  readonly kind: 'gl' | 'native';
  camera(): Camera;
  whenIdle(capMs?: number): Promise<unknown>;
  whenBaseShown(capMs?: number): Promise<unknown>;
  isRouteGestureActive(): boolean;
  isRouteFocusVisible?(): boolean;
  /** The map intent's context writes (presentation/map-intent.ts `MapHost`): the hook records the route each one asks for. */
  updateScene(w: { route?: RouteMapInput | null }): void;
  setYou(lonLat: [number, number] | null, opts?: { accuracyM?: number | null; stale?: boolean }): void;
  buses?: unknown;
  /** `gl`: the bus layer that draws the fleet's tracks on the page's canvas (renderer-map-host.ts `busCanvas`). */
  busCanvas?: unknown;
  signals?: unknown;
  labels?: unknown;
  /**
   * The host's camera port (presentation/camera-director), which moves its camera without the map's own `jumpTo`/`easeTo` on native:
   * recorded as those were (step 3.5b).
   */
  moveCamera?(m: DirectorMove): Promise<unknown>;
  /** The renderer host's framing insets, which it sends with each camera command (on gl the map's padding lags them between commands). */
  framing(): { top: number; bottom: number; left: number; right: number };
  /** The renderer host's own jump and ease (its camera driver's), so `camera()` follows. */
  jumpTo(camera: Partial<Camera>): void;
  easeTo(camera: Partial<Camera>, durationMs: number): unknown;
  /** The renderer's MapLibre map on gl (undefined on native): its own camera calls are recorded, and it projects. */
  glMap(): unknown;
  /** The camera the map shows this moment (on gl MapLibre's own, ahead of the host's reported one). */
  liveCamera(): Camera;
  /** The map's movement events: MapLibre's on gl, the host's from the renderer's callbacks on native. */
  onMapEvent(ev: 'movestart' | 'moveend', fn: Listener): () => void;
}

export interface ViewHook {
  /** Which map backend draws the map (src/app/platform.ts): GlJsRenderer (`gl`) or a native renderer. */
  readonly backend: 'gl' | 'native';
  /** The raw MapLibre GL JS map on a GL JS backend, null otherwise: for GL-specific drawing checks only. */
  readonly gl: unknown;
  /** The camera the map shows now. */
  camera(): Camera;
  /** The map's framing insets (CSS px): the part of the map the app frames into lies inside them. */
  padding(): { top: number; bottom: number; left: number; right: number };
  /** The camera is animating, or a gesture is moving it. */
  moving(): boolean;
  /** A map gesture in the route view holds the camera (a finger down, or its inertia). */
  gestureActive(): boolean;
  /** The map has loaded what it shows (GL JS: style, sources and their tiles, failed ones included). */
  loaded(): boolean;
  /** Resolves once the map has drawn what it was asked to (at once if it already has and is still), or after `capMs`. */
  whenIdle(capMs?: number): Promise<void>;
  /** Resolves once the base map has shown (or failed), or after `capMs`. */
  whenBaseShown(capMs?: number): Promise<void>;
  /** Move the camera at once, as the app does; with `user`, as a gesture would (the app then treats it as the rider's own move). */
  jumpTo(camera: Partial<Camera>, opts?: { user?: boolean }): void;
  /** Animate the camera, as the app does. */
  easeTo(camera: Partial<Camera>, durationMs: number): void;
  /** Screen position (CSS px in the map) of a coordinate, and back. */
  project(lonLat: LonLat): { x: number; y: number };
  unproject(xy: [number, number]): LonLat;
  /** Camera movements as they start and end, until the returned function is called. */
  onMove(listener: (move: CameraMove) => void): () => void;
  /** The last camera command the map received, and every one since the hook was installed (the last 200). On GL JS this includes the
   *  map's own jumpTo/easeTo calls made for other camera methods (setZoom, panBy, a gesture's inertia: `user` marks the gesture ones). */
  lastCameraCommand(): CameraCommandRecord | null;
  cameraCommands(): CameraCommandRecord[];
  /** The route overlay the app last asked for, as it was when asked (null when it cleared it, or the request was malformed). */
  routeScene(): RouteSceneRecord | null;
  /** Whether the route view's selected and context markers are shown (hidden when no map band is left for them). */
  routeFocusVisible(): boolean;
  /** The ride's line as the app last asked for it (null: no line). */
  rideAhead(): RideAheadRecord | null;
  /** The FleetView the live buses are drawn from (core/prediction/contract.ts), null while none is. */
  fleetView(): FleetView | null;
  /** How many buses the map was last given to draw (null: unknown, or none yet). */
  fleetShown(): number | null;
  /** The live buses are paused under a covering panel (ride search). */
  fleetObscured(): boolean;
  /** Step the live buses now, as a gesture's end or a resumed ride does, rather than at their next scheduled step. */
  kickFleet(): void;
  /** How long the live buses have not moved on screen, ms (a still ride lets the bus loop sleep); null when unknown. */
  fleetQuietMs(): number | null;
  /** The bus canvas, where the page draws the buses itself (GL JS backends), else null. */
  fleetCanvas(): HTMLCanvasElement | null;
  /** Wipe the bus canvas as a lost frame would: the next step must draw it again even though nothing moved. */
  clearFleetCanvas(): void;
  /** The traffic-signal data has reached the map: the directional (TSDM) controllers, and the live state where the backend takes it. */
  signalsLoaded(): boolean;
  /** The basemap colour themes the map was last handed, for the map view and the stop view (null: unknown). */
  mapThemes(): { map: string; stop: string } | null;
  /** Signal countdown badges drawn on the bus canvas (the ride view), by position. */
  signalBadges(): { lon: number; lat: number }[];
  /** Relabel the live buses, as a language change does. */
  refreshFleetLabels(): void;
  /** The stop view's direction label overlay (backends/gl-js/labels.ts LabelLayer), where the page places the labels itself (GL JS), else null. */
  stopLabels(): unknown;
  /** Place the rider's position dot, as a GPS fix would (null removes it). */
  setYou(lonLat: LonLat | null, opts?: { accuracyM?: number | null; stale?: boolean }): void;
}

const MAX_COMMANDS = 200;
let installed = false,
  rideAheadRecord: RideAheadRecord | null = null;

/** The app's ride line, as it asks the map for it (bootstrap.ts drawRideAhead). A no-op until a hook is installed. */
export function noteRideAhead(points: readonly (readonly [number, number])[] | null, muted = false) {
  if (!installed) return;
  rideAheadRecord = points && points.length > 1 ? { points: points.map(p => [p[0], p[1]]), muted } : null;
}

const lonLatOf = (c: unknown): LonLat | undefined => {
  if (Array.isArray(c)) return [Number(c[0]), Number(c[1])];
  if (c && typeof c === 'object' && 'lng' in c && 'lat' in c) return [Number(c.lng), Number(c.lat)];
  return undefined;
};

function summarise(input: RouteMapInput): RouteSceneRecord {
  // The lines and stops as the web map draws them from the route channel (backends/gl-js/route-draw.ts), so a flow comparing them with the GL JS
  // sources checks that the drawing is current; backends/gl-js/route-draw's tests hold them to core/route-map's features.
  const f = routeMapFeatures(input),
    route = routeChannels(input),
    lines = routeLineFeatures(route),
    stops = routeStopFeatures(route),
    props = (fc: { features: { properties: unknown }[] }) => fc.features.map(x => ({ ...(x.properties as Record<string, unknown>) })),
    stopAt: Record<string, LonLat> = {};
  for (const s of f.stops.features) {
    const loc = s.properties?.loc;
    if (typeof loc === 'string' && !stopAt[loc]) stopAt[loc] = [s.geometry.coordinates[0]!, s.geometry.coordinates[1]!];
  }
  // The pills as both maps draw them with the route focus shown (the callouts carry the selected stop's and the ride destination's).
  const labels = routePills(
    route,
    callouts({
      routeMode: true,
      placeId: undefined,
      selectedLocs: [],
      selectedLocId: null,
      locLabels: [],
      routeStops: route.stops,
    }),
  ).map(p => ({ occurrence: p.occurrence, locationId: p.locationId, name: p.name, role: p.role }));
  return {
    stops: props(stops),
    line: props(lines.line),
    approx: props(lines.approx),
    casing: props(lines.casing),
    labels,
    stopAt,
  };
}

/** Wrap the host's map entry points so the hook records what the app asked for. Call once, in dev and VITE_DEBUG builds only. */
export function installViewHook(host: ViewHookHost): ViewHook {
  installed = true;
  const gl = (host.glMap() as GlMapHook | undefined) ?? null,
    commands: CameraCommandRecord[] = [];
  let seq = 0,
    routeScene: RouteSceneRecord | null = null;

  const record = (kind: CameraCommandRecord['kind'], o: CameraOptions, e: unknown) => {
    const rec: CameraCommandRecord = { kind, seq: ++seq, user: !!(e as MapEvent | undefined)?.originalEvent };
    const center = lonLatOf(o?.center);
    if (center) rec.center = center;
    for (const k of ['zoom', 'pitch', 'bearing'] as const) if (typeof o?.[k] === 'number') rec[k] = o[k];
    if (kind === 'ease' && typeof o?.duration === 'number') rec.durationMs = o.duration;
    commands.push(rec);
    if (commands.length > MAX_COMMANDS) commands.shift();
  };
  if (gl) {
    const jumpTo = gl.jumpTo,
      easeTo = gl.easeTo;
    gl.jumpTo = function (o, e) {
      record('jump', o, e);
      return jumpTo.call(this, o, e);
    };
    gl.easeTo = function (o, e) {
      record('ease', o, e);
      return easeTo.call(this, o, e);
    };
  }
  const moveCamera = host.moveCamera;
  if (moveCamera)
    host.moveCamera = function (m) {
      const o = { ...m.target, ...(m.durationMs === null ? {} : { duration: m.durationMs }) };
      record(m.durationMs === null ? 'jump' : 'ease', o, m.byUser ? { originalEvent: { type: m.source } } : undefined);
      return moveCamera.call(this, m);
    };
  const updateScene = host.updateScene;
  host.updateScene = function (w) {
    // A snapshot now: the app may change the index the input points into afterwards.
    if (w.route !== undefined)
      try {
        routeScene = w.route ? summarise(w.route) : null;
      } catch {
        routeScene = null; // the host clears its overlay for a malformed request too
      }
    return updateScene.call(this, w);
  };

  // The fleet's state, read here so the flows do not: the coordinator that sends the tracks (NativeFleetCoordinator, every backend), and
  // on GL JS the bus layer that draws them on the page's canvas (BusLayer).
  const fleet = () =>
    host.buses as
      | { view?: FleetView | null; obscured?: boolean; rideCovered?: boolean; kick?: () => void; refreshLabels?: () => void }
      | null
      | undefined;
  const canvas = () =>
    (host.busCanvas ?? null) as {
      lastBuses?: readonly unknown[] | null;
      obscured?: boolean;
      wake?: () => void;
      quietSince?: number;
      overlay?: HTMLCanvasElement | null;
      clearOverlay?: () => void;
    } | null;
  return {
    backend: host.kind,
    gl,
    camera: () => host.camera(),
    padding: () => {
      const p = host.framing();
      return { top: p.top ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0, right: p.right ?? 0 };
    },
    moving: () => !!gl?.isMoving() || host.isRouteGestureActive(),
    gestureActive: () => host.isRouteGestureActive(),
    loaded: () => gl?.loaded() ?? true,
    whenIdle: async capMs => {
      // GL JS fires `idle` only after a frame: a map that is already loaded and still would make this wait out the cap.
      if (gl?.loaded() && !gl.isMoving()) return;
      await host.whenIdle(capMs);
    },
    whenBaseShown: async capMs => void (await host.whenBaseShown(capMs)),
    jumpTo: (camera, opts) => {
      // The host jumps through its own camera, so `camera()` follows; a gesture's jump goes to the GL map as input (native has no such
      // input: the host's jump).
      if (opts?.user && gl) gl.jumpTo(camera, { originalEvent: { type: 'fixture' } });
      else host.jumpTo(camera);
    },
    easeTo: (camera, durationMs) => void host.easeTo(camera, durationMs),
    project: lonLat => {
      if (!gl) throw new Error('this renderer has no projection in the page');
      const p = gl.project(lonLat);
      return { x: p.x, y: p.y };
    },
    unproject: xy => {
      if (!gl) throw new Error('this renderer has no projection in the page');
      const p = gl.unproject(xy);
      return [p.lng, p.lat];
    },
    onMove: listener => {
      // The camera the move left, read from the map itself on gl (`liveCamera`): the host learns a move's end from the renderer's own
      // `moveend` listener, which may run after this one.
      const start: Listener = e => listener({ phase: 'start', user: !!e?.originalEvent, camera: host.liveCamera() }),
        end: Listener = e => listener({ phase: 'end', user: !!e?.originalEvent, camera: host.liveCamera() });
      const offs = [host.onMapEvent('movestart', start), host.onMapEvent('moveend', end)];
      return () => offs.forEach(off => off());
    },
    lastCameraCommand: () => commands.at(-1) ?? null,
    cameraCommands: () => commands.slice(),
    routeScene: () => routeScene,
    routeFocusVisible: () => host.isRouteFocusVisible?.() ?? true,
    rideAhead: () => rideAheadRecord,
    fleetView: () => fleet()?.view ?? null,
    fleetShown: () => canvas()?.lastBuses?.length ?? null,
    fleetObscured: () => {
      const c = canvas();
      return c ? !!c.obscured : !!(fleet()?.obscured || fleet()?.rideCovered);
    },
    kickFleet: () => {
      fleet()?.kick?.();
      canvas()?.wake?.();
    },
    fleetQuietMs: () => {
      const q = canvas()?.quietSince;
      return typeof q === 'number' ? performance.now() - q : null;
    },
    fleetCanvas: () => canvas()?.overlay ?? null,
    clearFleetCanvas: () => canvas()?.clearOverlay?.(),
    refreshFleetLabels: () => fleet()?.refreshLabels?.(),
    stopLabels: () => (host.kind !== 'native' ? (host.labels ?? null) : null),
    signalsLoaded: () => {
      // GL's SignalLayer keeps both bundles; NativeSignalCoordinator keeps only the directional one and passes live state through.
      const s = host.signals as { dir?: unknown; bundle?: unknown } | null | undefined;
      return !!s?.dir && (!('bundle' in s) || !!s.bundle);
    },
    mapThemes: () => {
      // Both hosts keep the themes setThemes last handed them in a `themes` field (private in TypeScript, read at runtime).
      const t = (host as { themes?: { map?: unknown; stop?: unknown } | null }).themes;
      return typeof t?.map === 'string' && typeof t.stop === 'string' ? { map: t.map, stop: t.stop } : null;
    },
    signalBadges: () =>
      ((host.signals as { canvasBadges?: { lon: number; lat: number }[] } | null | undefined)?.canvasBadges ?? []).map(b => ({
        lon: b.lon,
        lat: b.lat,
      })),
    setYou: (lonLat, opts) => host.setYou(lonLat, opts),
  };
}

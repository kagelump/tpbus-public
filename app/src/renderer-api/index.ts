// Frozen TPBusRenderer application boundary (Renderer Contract v0.4 → v1.0).
// Pure domain/presentation types: zero MapLibre, Capacitor or DOM dependencies.
import type { City, Direction, Id } from '../core/types';
import type { VehicleKey } from '../core/prediction/types';

/**
 * 2 (contract §19): a transaction's `replace.context` carries only the parts it replaces, and route stop occurrences are their own part
 * (`routeStops`). A native binary reports the version it decodes; the client refuses any other.
 */
export const RENDERER_PROTOCOL_VERSION = 2 as const;

export type LonLat = readonly [longitudeDeg: number, latitudeDeg: number];
export type TiltLevel = 'flat' | 'tilted';
export type CameraAxis = 'center' | 'zoom' | 'bearing' | 'tilt';
export type TransitRole = 'focused' | 'relevant' | 'context';
export type CityFeedId = City;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  widthPt: number;
  heightPt: number;
  /** Steady-state safe-area and chrome insets (also drives ODbL attribution placement). */
  framingInsets: Insets;
  /** Solid UI rects (sheets, banners, FABs) in map-local logical points that keep touches out of the map. */
  inputExclusionRects: readonly Rect[];
}

export interface CameraAxes {
  center: LonLat;
  zoom: number;
  bearingDeg: number;
  tilt: TiltLevel;
}

export interface FitTarget {
  points: readonly LonLat[];
  priority: 'required' | 'preferred';
}

export interface FitConstraints {
  mutableAxes: readonly CameraAxis[];
  preferredZoom?: number;
  zoomRange: { min: number; max: number };
  /** Maximum automatic zoom-out from sticky preferredZoom before shedding preferred targets. */
  maxAutoZoomOut?: number;
  bearingDeg?: number;
  tilt?: TiltLevel;
  /**
   * Clear margin (logical pt) kept between fitted targets and every edge of the framing band, on top of the framing insets.
   * Backends clamp it to a quarter of the band's width or height. Omitted: the backend's own small default.
   */
  marginPt?: number;
}

export interface CameraCommand {
  id: string;
  generation: number;
  contextEpoch: number;
  source: 'selection' | 'recenter' | 'smartFollow' | 'restore';
  target: { kind: 'axes'; axes: Partial<CameraAxes> } | { kind: 'fit'; targets: readonly FitTarget[]; constraints: FitConstraints };
  /** Optional target insets animated atomically with the camera for coordinated sheet transitions. */
  framingInsets?: Insets;
  transition:
    | { kind: 'instant' }
    | {
        kind: 'animate';
        durationMs: number;
        /**
         * Carry on the camera's movement instead of starting anew: the command supersedes a continuing command still in flight without
         * stopping the camera, and moves at a constant speed, so a stream of them (the compass heading, many a second) reads as one
         * movement. Sent only to a renderer that reports `continuousCamera`; the host chains the rest itself.
         */
        continues?: boolean;
      };
}

export type CameraOutcome = 'completed' | 'interrupted' | 'superseded' | 'rejected';

/** Geographic bounding box (degrees). */
export interface GeoBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Whether one registered framing watch's target lies inside the framing band (see FramingWatch). */
export interface FramingWatchState {
  id: string;
  inside: boolean;
}

/** Actual camera checkpoint at a terminal event. Sticky follow zoom is owned separately by the app. */
export interface CameraCheckpoint {
  contextEpoch: number;
  axes: CameraAxes;
  /**
   * Bounding box of the ground visible inside the framing band (for a tilted camera, the box around the far trapezoid), from the
   * backend's own projection. The app uses it for viewport-scoped queries instead of projecting in JS.
   */
  visibleBounds?: GeoBounds;
  /** Every framing watch of the applied scene, evaluated by the backend's own projection at this checkpoint. */
  watches?: readonly FramingWatchState[];
}

export type CameraEvent =
  | {
      kind: 'cameraCommandEnded';
      generation: number;
      contextEpoch: number;
      commandId: string;
      outcome: CameraOutcome;
      checkpoint?: CameraCheckpoint;
    }
  | {
      kind: 'cameraGestureStarted' | 'cameraGestureAxesChanged' | 'cameraGestureEnded';
      generation: number;
      contextEpoch: number;
      gestureId: string;
      axes: readonly CameraAxis[];
      checkpoint: CameraCheckpoint;
    };

export interface BasemapState {
  theme: string;
  /** Optional separate theme for stylized stop detail mode. */
  stopTheme?: string;
  /** 0 = normal map view, 1 = stylized stop detail view. */
  stylized?: number;
  language: 'zh-Hant' | 'en';
  landmarkPriority: 'normal' | 'subdued';
}

/**
 * A stretch of a road shape the app ships (`geo/route-shapes*.json`, `EncodedPattern`): pattern `key` ("routeId:direction"), its
 * geometry `token` (`routeShapeToken`) and the decoded vertex range `fromVertex..toVertex` inclusive. A renderer that reports
 * `routeShapes` draws the stretch from its own copy, so the line's points need not cross its bridge (contract §17).
 */
export interface RouteShapeRef {
  key: string;
  token: string;
  fromVertex: number;
  toVertex: number;
}

export interface RouteGeometry {
  id: string;
  routeId: Id;
  direction: Direction;
  /** The line. With `shape`, the same points as that stretch of the shape; a backend encoder may omit them for a renderer that has it. */
  points: readonly LonLat[];
  approximate: boolean;
  branch?: boolean;
  opacity?: number;
  shape?: RouteShapeRef;
}

export interface RouteStopOccurrence {
  routeId: Id;
  direction: Direction;
  occurrence: number;
  isContext?: boolean;
  isSelected?: boolean;
  /** A circular route's start and end, one marker for both visits (the web map draws it square). */
  isLoop?: boolean;
  isTerminal?: boolean;
  isRideDestination?: boolean;
}

export interface StopPresentation {
  placeId: Id;
  locationId: Id;
  coordinate: LonLat;
  label: string;
  secondaryLabel?: string;
  role: TransitRole;
  /** Optional display priority weight (higher = more important in label collision). */
  weight?: number;
  /** Optional travel direction bearing for boarding-side arrows/pins. */
  bearingDeg?: number;
  /** Palette index (0–4) for boarding-side colour grouping. */
  colorIndex?: number;
  selected?: boolean;
  /** Optional route-mode stop occurrence metadata. */
  routeOccurrence?: RouteStopOccurrence;
  /** The free map's side for the zero-state carousel card in view: drawn with a soft glow in its colour under the marker, so the eye
   *  finds it on the map. At most one side, never while a stop or route is open. A backend without it draws the side as before. */
  glow?: boolean;
}

/** The palette slot of a journey-planner walk leg (`planLeg`): a backend with its own style draws it as a walk (dashed). */
export const PLAN_WALK_COLOR = 4;

export interface SemanticHighlight {
  id: string;
  /**
   * `nextBus`: the route view's road from the first stop ahead of the next bus to the selected stop (the bold line the web map drew from the
   * bus); the backend draws the rest, from the bus to `points[0]`, from the track's `approachToMetres`.
   *
   * `planLeg`: one leg of a journey-planner option (features/plan): a bus leg along its road, or a walk as a straight line, in palette slot
   * `colorIndex`. A backend without its own style draws it as a generic highlight line (the iOS renderer's fallthrough does).
   *
   * `planStop`, `planStart`, `planDestination`: the marks of a journey-planner trip (contract §22), each with one point. `planStop`: a stop
   * or station the chosen option boards, changes or gets off at, ringed in its ride's colour with its name (`label`). `planStart`: a
   * hollow ring where the trip starts (`selected: false`: from the rider's own location, which has its own dot, so nothing is drawn).
   * `planDestination`: the red pin. A backend that does not know them draws nothing for a single point.
   */
  kind:
    | 'boardingArea'
    | 'approach'
    | 'lane'
    | 'bay'
    | 'island'
    | 'crossing'
    | 'nextBus'
    | 'planLeg'
    | 'planStop'
    | 'planStart'
    | 'planDestination';
  points: readonly LonLat[];
  polygon?: readonly LonLat[];
  colorIndex?: number;
  /** `planStop` only: the stop's name as drawn (empty: a mark without a name). */
  label?: string;
  /** `planLeg` and `planStop`: a train ride's official line colour (`#RRGGBB`), over `colorIndex`; a backend that does not know it uses the slot. */
  colour?: string;
  selected?: boolean;
  /** A lane whose buses travel towards its first point (the approach to a stop): its chevrons point back along `points`. */
  towardStart?: boolean;
  /** A lane or bay as wide as its road (metres), for narrow service roads; omitted uses the backend's lane width. */
  widthMetres?: number;
}

/** Whether `h` belongs to the journey planner's trip (its lines and marks). */
export const isPlanHighlight = (h: SemanticHighlight): boolean => h.kind.startsWith('plan');

/**
 * Whether a trip is on the map: a line of it, or both its ends while it is planned. The map then shows the trip's own stops and none of
 * the city's (contract §22; `WireTransitContext.tripOpen` in Swift).
 */
export const tripOpen = (highlights: readonly SemanticHighlight[]): boolean =>
  highlights.some(h => h.kind === 'planLeg') || ['planStart', 'planDestination'].every(k => highlights.some(h => h.kind === k));

/** What a callout stands for; a tap on the callout acts on this target (ScenePresenter resolves it). */
export type CalloutTarget =
  | { kind: 'stop'; placeId: Id; locationId: Id }
  | { kind: 'routeStop'; routeId: Id; direction: Direction; occurrence: number; locationId: Id };

/**
 * A map-anchored text callout (pill) the backend draws natively and places with its own collision: boarding-side destination pills,
 * the selected stop's name, route stop and terminus names. The backend places it in the same label collision as its other map labels,
 * may offset it from its anchor and may drop a lower-priority callout that cannot be placed (§15: one collision system).
 */
export interface MapCallout {
  id: string;
  kind: 'boardingSide' | 'selectedStop' | 'routeStop' | 'terminus';
  /** The geographic point the callout belongs to: the pill is placed at or beside it. */
  anchor: LonLat;
  text: string;
  secondaryText?: string;
  /** Boarding-side palette index (0–4); omitted uses the route/selection colour for the kind. */
  colorIndex?: number;
  emphasis: 'selected' | 'normal' | 'muted';
  /** Higher places first in collision. */
  priority: number;
  /**
   * A hint that the pill may sit away from its anchor and that a link back to it helps. Backends may draw a leader line or not: the iOS
   * backend draws none and keeps each pill touching its marker instead, as one label collision system cannot report where a pill went.
   */
  leader: boolean;
  target?: CalloutTarget;
}

export interface TransitContext {
  routes: readonly RouteGeometry[];
  /** Stop state: the sides whose look depends on what is open (every side for a backend without `stopCatalog`). No `routeOccurrence`. */
  stops: readonly StopPresentation[];
  /** Route stop occurrences, each with `routeOccurrence` (contract §19 C2). Omitted in a snapshot means none. */
  routeStops?: readonly StopPresentation[];
  highlights: readonly SemanticHighlight[];
  /** Map-anchored callouts for this context. Omitted in a snapshot means none. */
  callouts?: readonly MapCallout[];
}

/** The context's parts, in the order a renderer merges them. */
export const CONTEXT_PARTS = ['routes', 'stops', 'routeStops', 'highlights', 'callouts'] as const;
export type ContextPart = (typeof CONTEXT_PARTS)[number];

/**
 * A transaction's context (contract §19 C1): a part present replaces that part whole, a part left out is unchanged, an empty array clears
 * it. A snapshot's context is always whole.
 */
export type ContextReplace = Partial<TransitContext>;

/** `ctx` with the parts of `replace` over it: what a renderer holds after a transaction. An optional part absent from both stays absent (none). */
export function mergeContext(ctx: TransitContext, replace: ContextReplace | undefined): TransitContext {
  if (!replace) return ctx;
  // A whole context (every part the held one has) is kept as it is: a renderer that redraws on a new object redraws nothing more.
  if (
    replace.routes &&
    replace.stops &&
    replace.highlights &&
    (replace.routeStops || !ctx.routeStops) &&
    (replace.callouts || !ctx.callouts)
  )
    return replace as TransitContext;
  const routeStops = replace.routeStops ?? ctx.routeStops;
  const callouts = replace.callouts ?? ctx.callouts;
  return {
    routes: replace.routes ?? ctx.routes,
    stops: replace.stops ?? ctx.stops,
    ...(routeStops ? { routeStops } : {}),
    highlights: replace.highlights ?? ctx.highlights,
    ...(callouts ? { callouts } : {}),
  };
}

export interface PathRef {
  generation: number;
  id: string;
}

/** A whole road shape of the app's `route-shapes*.json`: its pattern key and geometry token (`routeShapeToken`, contract §17). */
export interface RoadShapeKey {
  key: string;
  token: string;
}

export interface MotionPath {
  ref: PathRef;
  points: readonly LonLat[];
  cumulativeMetres: readonly number[];
  /**
   * The road shape these points are, vertex for vertex, with `cumulativeMetres` measured in an equirectangular frame at the first vertex
   * (`RouteShape`). A backend that reports `routeShapes` may receive the path without its points and build both itself (contract §18).
   */
  shape?: RoadShapeKey;
}

export interface MotionKnot {
  atEpochMs: number;
  distanceMetres: number;
  speedMetresPerSecond: number;
  breakBefore?: boolean;
}

export interface RouteMatchedMotion {
  pathRef: PathRef;
  knots: readonly MotionKnot[];
  offsetMetres?: readonly [east: number, north: number];
}

export interface OffRouteMotion {
  pointPosition: { coordinate: LonLat; headingDeg?: number };
}

/** One GPS report of a bus: where, and when it was reported (device clock, epoch ms). */
export interface VehicleReport {
  coordinate: LonLat;
  atEpochMs: number;
}

export type VehicleTrack = {
  id: VehicleKey;
  label: string;
  role: TransitRole;
  /** Livery or emphasis colour (#rrggbb). */
  colorHex?: string;
  /** Optional focused next-bus chip text (bilingual). */
  chipText?: string;
  /** True when the vehicle has already passed the selected boarding stop. */
  passed?: boolean;
  /**
   * True for a bus that does not matter to what is open (the stop view: not heading for the open stop's selected side): drawn faint and
   * without its route label, so the buses that do stand out.
   */
  muted?: boolean;
  /**
   * Route-matched only: metres along its path where the `nextBus` highlight starts. The backend draws the road from the bus to there with
   * it, moving with the bus, while the bus is short of it.
   */
  approachToMetres?: number;
  /** When the bus last reported its position (device clock, epoch ms): a debug build shows its age beside the bus. */
  lastReportEpochMs?: number;
  /** City feed source for independent freshness isolation. */
  feedId?: CityFeedId;
  /**
   * `vehicleDetail` renderers only: the bus's own livery colour where it differs from `colorHex` (a focused bus, drawn in the focus colour
   * on native), and its livery's stripe colour when it has one (the web map's 3D bus).
   */
  bodyHex?: string;
  stripeHex?: string;
  /** `vehicleDetail` renderers only: the bus's recent GPS reports, oldest first (a faint trail behind the bus). */
  reports?: readonly VehicleReport[];
  validUntilEpochMs: number;
  correction: 'continuous' | 'snap';
} & (RouteMatchedMotion | OffRouteMotion);

export interface FleetState {
  paths?: readonly MotionPath[];
  tracks: readonly VehicleTrack[];
}

export interface SignalPhaseWindow {
  state: 'red' | 'amber' | 'green';
  /** The ball flashes (flashing amber or red) instead of showing steadily. */
  flashing?: boolean;
  validUntilEpochMs: number;
}

/** A turning movement served by an arrow lamp on a Taipei-style head. */
export type SignalMove = 'L' | 'S' | 'R';

/** One window of an arrow lamp: lit (green arrow) or dark until the given instant. */
export interface SignalLampWindow {
  on: boolean;
  validUntilEpochMs: number;
}

/** An arrow lamp in the row under the balls, with its own timeline (ticked locally by the backend like `phases`). */
export interface SignalArrowLamp {
  move: SignalMove;
  windows: readonly SignalLampWindow[];
}

export interface SignalHead {
  id: Id;
  coordinate: LonLat;
  bearingDeg: number;
  /** The balls (red/amber/green), for the movement this head is shown for. */
  phases: readonly SignalPhaseWindow[];
  showCountdown?: boolean;
  /** Arrow lamps in head order (L, S, R), for movements the approach ever gets on an arrow. Omitted: balls only. */
  arrowLamps?: readonly SignalArrowLamp[];
  /** The selected route's movement through this head, marked on its lamp (or on the balls when no lamp serves it). */
  emphasisMove?: SignalMove;
  /** 'kerbPost' stands the head on a post at its left edge so it never covers the road (follow view). Default 'junction'. */
  placement?: 'junction' | 'kerbPost';
  /** `signalDetail` renderers only: the web map's look of the head (its chevrons, unknown lights and route dimming). */
  look?: SignalHeadLook;
}

/** A light as the web map draws it: a state the model may not know, steady or flashing. */
export interface SignalLight {
  state: 'red' | 'amber' | 'green' | 'unknown';
  flashing?: boolean;
}

/**
 * The web map's look of a head (`RendererCapabilities.signalDetail`): what it shows now. A `signalDetail` renderer draws the latest look it
 * was sent (the host sends a head again whenever its look changes), and reads only the countdown from the windows.
 */
export interface SignalHeadLook {
  /** The balls as the head shows them now (unknown: all unlit). `phases` keep the countdown's state (the route's movement). */
  ball: SignalLight;
  /** Every movement the approach has, in L S R order, with its light now: the zoomed-out chevron head (one arrow per movement). */
  movements: readonly (SignalLight & { move: SignalMove })[];
  /** A route is selected: whether it goes through this head (drawn in full, else dimmed). Absent: no route. */
  routeUse?: boolean;
}

export interface SignalState {
  heads: readonly SignalHead[];
}

/**
 * Contextual rider presentation. Strictly preserves the distinction between raw observed device GPS
 * ('device') and estimated rider/journey position ('estimatedJourney'). Native backends may consume
 * 'device' fixes directly from platform LocationService without WebView round-trips.
 */
export interface LocationPresentation {
  source: 'device' | 'estimatedJourney';
  visibility: 'visible' | 'hidden';
  /** Coordinate for 'estimatedJourney' or web/fallback 'device' delivery. */
  coordinate?: LonLat;
  accuracyMetres?: number;
  /** Device compass heading clockwise from north (degrees), when available. */
  headingConeDeg?: number;
  /** Show device compass heading cone when source === 'device' and heading is available. */
  showHeading?: boolean;
  /** An old or saved device fix ('device' only): drawn as a grey dot with no cone until a fresh one. Optional; omitted means fresh. GL JS
   * only: the host never sends it to a native renderer, which gets its fixes itself (iOS ages its own dot: LocationPolicy.swift). */
  stale?: boolean;
}

export interface InteractionPolicy {
  pan: boolean;
  zoom: boolean;
  /** Always true on interactive map views. */
  rotate: boolean;
  /** Pitch is app-controlled (false on standard/follow views). */
  pitch: boolean;
  /** Double-tap and double-tap-drag zoom, transit targets included; while on, a semantic tap waits out the double-tap interval (contract §6). */
  doubleTapZoom: boolean;
  anchorGesturesToCenter?: boolean;
}

export interface RenderProfile {
  /** Effective low power = OS battery saver OR explicit app setting. */
  power: 'normal' | 'low';
  /** 'obscured' stops visual drawing and hides underlying map from accessibility tree. */
  visibility: 'visible' | 'obscured';
  detail: 'adaptive' | 'simplified';
  motion: 'standard' | 'reduced';
  /**
   * Debug experiment (iOS): labels, pills included, keep off the road the buses that matter here ('near': the focused bus, the route's, and
   * in the stop view those heading for the open stop) or every bus ('all') is about to drive. Omitted: off. A backend without it ignores the field.
   */
  labelsAvoidBusPaths?: 'near' | 'all';
}

export interface AppearanceTokens {
  schemaVersion: 1;
  approachColorHex: string;
  selectedColorHex: string;
  defaultVehicleColorHex: string;
  dotRadiusPt: { minZoom: number; midZoom: number; closeZoom: number };
  vehicle3dMetres: { length: number; width: number; height: number };
  closeUpZoomThreshold: number;
  minFleetZoom: number;
  badgeFontSizePt: number;
}

export interface RenderingPreferences {
  schemaVersion: 1;
  focusedFleetHz: number;
  contextFleetHz: number;
  lowPowerFleetHz: number;
  normalMaxFps: number;
  lowPowerMaxFps: number;
  maxCachedPaths: number;
}

export interface RendererStyleConfig {
  schemaVersion: 1;
  configRevision: string;
  appearance: AppearanceTokens;
  preferences: RenderingPreferences;
}

/**
 * Ask the backend to report whether a target lies inside the framing band (viewport minus framing insets, shrunk by `marginPt`).
 * The backend evaluates watches with its own projection: on every camera checkpoint, and with a `framingWatchChanged` event when a
 * target crosses the boundary while the camera rests (a moving vehicle leaving the band). Replaces JS-side screen projection.
 */
export interface FramingWatch {
  id: string;
  target: { kind: 'vehicle'; id: VehicleKey } | { kind: 'point'; coordinate: LonLat };
  marginPt: number;
}

/**
 * The YouBike station layer (contract §20). A renderer that reports `bikeStations` draws every station from its own catalog (the app's
 * `geo/youbike.json`, never over the bridge) from `BIKE_MIN_ZOOM` up while `visible`, and rings `selectedId`'s. Sent only to such a
 * renderer; absent means hidden.
 */
export interface BikeStationsState {
  visible: boolean;
  /** The tapped station: ringed, with `label` beside it. */
  selectedId?: Id;
  /** The tapped station's label, already in the UI language (name, then its dock count, one per line). Only with `selectedId`. */
  label?: string;
  /**
   * A stop or route is open: the badges step back (plain, faint, no counts) so the open context leads. The tapped station's ring and
   * label still draw. Omitted means full strength.
   */
  dim?: boolean;
}

/**
 * The MRT and light-rail layer (contract §21). Its lines, stations and names are part of the base map style (core/metro-style.ts:
 * layers `metro-…` and the faint set `metro-dim-…`), put there by the page; the renderer only switches which set shows. Sent only to a
 * renderer that reports `metroLayer`; absent means hidden.
 */
export interface MetroLayerState {
  visible: boolean;
  /** A stop or route is open: the faint set (lines at 30%, interchange names only) instead of the free map's. Omitted: full strength. */
  dim?: boolean;
  /** The station whose sheet is open: ringed, with its exits. Only with `visible`. Omitted: none. */
  selected?: MetroSelection;
}

/**
 * The open station on the map (§21): a ring at `at` with the station's `name`, and a numbered dot per exit (`near`: the rider's nearest,
 * filled). The renderer writes them into the style's `metro-sel` source as points (`k`: `ring` or `exit`, `name`, `label`, `near`); the
 * style's `metro-sel-…` layers draw them. While `name` shows, the free map's own names leave that name out. Nothing else is decided by
 * the renderer.
 */
export interface MetroSelection {
  at: LonLat;
  /** The name beside the ring, always drawn (omitted: none). An iOS build from before it ignores it. */
  name?: string;
  exits: readonly { at: LonLat; label: string; near?: boolean }[];
}

/** How a counted station's badge reads (§20). The renderer draws an unknown value as `normal`. */
export const BikeTone = { normal: 0, empty: 1, off: 2, warn: 3 } as const;
export type BikeTone = (typeof BikeTone)[keyof typeof BikeTone];

/**
 * Live counts for the stations near the camera (contract §20), as parallel arrays keyed by station id (never a catalog index: the
 * binary's catalog and an OTA page's can differ). The renderer draws `n[i]` on station `ids[i]`'s badge (above 99 as "99+") in
 * `tone[i]`; which number, when it is stale and the tones are the page's call. A station not listed keeps the plain badge, which never
 * means live. Sent only to a renderer that reports `bikeCounts`; absent or empty means plain badges everywhere.
 */
export interface BikeCountsState {
  ids: readonly Id[];
  /** Whole numbers, 0 to 999. */
  n: readonly number[];
  tone: readonly number[];
}

export interface SceneSnapshot {
  contextEpoch: number;
  viewport: Viewport;
  basemap: BasemapState;
  context: TransitContext;
  fleet: FleetState;
  signals: SignalState;
  location: LocationPresentation;
  interaction: InteractionPolicy;
  profile: RenderProfile;
  /** Framing watches. Omitted means none. */
  watches?: readonly FramingWatch[];
  /** The bike station layer (§20), only to a renderer that reports `bikeStations`. Omitted means hidden. */
  bikes?: BikeStationsState;
  /** Live counts on the bike badges (§20), only to a renderer that reports `bikeCounts`. Omitted means none. */
  bikeCounts?: BikeCountsState;
  /** The MRT layer (§21), only to a renderer that reports `metroLayer`. Omitted means hidden. */
  metro?: MetroLayerState;
}

export interface SceneTransaction {
  generation: number;
  revision: number;
  contextEpoch?: number;
  replace: Partial<Omit<SceneSnapshot, 'contextEpoch' | 'context'>> & { context?: ContextReplace };
}

export type HitTarget =
  | { kind: 'stop'; placeId: Id; locationId: Id; screenDistancePt: number }
  | { kind: 'routeStop'; routeId: Id; direction: Direction; occurrence: number; locationId: Id; screenDistancePt: number }
  | { kind: 'vehicle'; id: VehicleKey; screenDistancePt: number }
  | { kind: 'signal'; id: Id; screenDistancePt: number }
  | { kind: 'bikeStation'; id: Id; screenDistancePt: number }
  /** An MRT station's mark (§21): `id` is its complex. Never from a renderer: the page finds these from the tap's coordinate. */
  | { kind: 'metroStation'; id: Id; screenDistancePt: number }
  | { kind: 'callout'; id: string; screenDistancePt: number }
  | { kind: 'map'; coordinate: LonLat };

export interface TapEvent {
  kind: 'tap';
  interactionId: string;
  generation: number;
  sceneRevision: number;
  contextEpoch: number;
  coordinate: LonLat;
  candidates: readonly HitTarget[];
}

/**
 * A long press on the map (one finger held ~0.5 s without moving, or a right-click): the journey planner's dropped pin (trip setup
 * design 2.4b). Optional: a renderer that does not recognise it never sends it (the GL JS map does; the native maps come later), and
 * the planner stays reachable without it (its picker's 在地圖上選擇).
 */
export interface LongPressEvent {
  kind: 'longPress';
  generation: number;
  contextEpoch: number;
  coordinate: LonLat;
  /** Where it landed in the map view (CSS px from its top left), for the pin. */
  point: { x: number; y: number };
  candidates: readonly HitTarget[];
}

export interface RendererStatus {
  generation: number;
  phase: 'initializing' | 'ready' | 'suspended' | 'recovering' | 'failed' | 'disposed';
  basemap: 'loading' | 'usable' | 'unavailable';
}

export type SceneRejectionReason = 'missingPath' | 'missingRouteShape' | 'invalidPayload' | 'staleGeneration' | 'internalError';

export type RendererEvent =
  | CameraEvent
  | TapEvent
  | LongPressEvent
  | { kind: 'status'; status: RendererStatus }
  | { kind: 'sceneApplied'; generation: number; revision: number }
  | {
      /** A framing watch's target crossed the band boundary while no command or gesture was moving the camera. */
      kind: 'framingWatchChanged';
      generation: number;
      contextEpoch: number;
      watch: FramingWatchState;
    }
  | {
      kind: 'sceneRejected';
      generation: number;
      revision: number;
      reason: SceneRejectionReason;
      missingPaths?: readonly PathRef[];
      /** `missingRouteShape`: the shape keys the renderer could not resolve. */
      missingRouteShapes?: readonly string[];
      recoverable: boolean;
    };

export interface SceneReplay {
  revision: number;
  snapshot: SceneSnapshot;
}

export interface RendererConfig {
  protocolVersion?: typeof RENDERER_PROTOCOL_VERSION;
  generation: number;
  initialCamera: CameraAxes;
  initialScene: SceneSnapshot;
  styleConfig?: RendererStyleConfig;
}

export interface RendererCapabilities {
  closeUpVehicleQuads: boolean;
  tiltLevels: readonly TiltLevel[];
  persistentOfflineBasemap: boolean;
  /**
   * The renderer draws every boarding side in the city from a stop catalog it ships with (contract §17). `TransitContext.stops` then
   * carries only the sides whose look depends on what is open (and route occurrences); a stop hit may name any catalog side.
   */
  stopCatalog: boolean;
  /**
   * The renderer has the app's road shapes (contract §17): a route line with a `shape` reference may reach it without its points. A
   * reference it cannot resolve (missing, or a different token) is rejected with `missingRouteShape`, and the line is sent again with points.
   */
  routeShapes: boolean;
  /**
   * The renderer draws the web map's signal look (`SignalHead.look`). The sender then adds each head's look, also sends heads whose state
   * is unknown (with no `phases`), and sends a head again whenever its look changes, not only when a window ends. Absent: false.
   */
  signalDetail?: boolean;
  /**
   * The renderer draws the web map's bus detail: each track's own livery (`VehicleTrack.bodyHex`, `stripeHex`) and its recent GPS reports
   * (`reports`, a faint trail behind the bus). The sender adds those fields only for a renderer that reports this. Absent: false.
   */
  vehicleDetail?: boolean;
  /** The renderer carries on its camera's movement for an animated command marked `continues` (CameraCommand). Absent: false. */
  continuousCamera?: boolean;
  /** The renderer draws and hit-tests the YouBike stations from its own catalog (`SceneSnapshot.bikes`, §20). Absent: false. */
  bikeStations?: boolean;
  /** The renderer draws `SceneSnapshot.bikeCounts` on the bike badges (§20). Absent: false. */
  bikeCounts?: boolean;
  /** The renderer shows and hides the MRT layer's `metro-` style layers by `SceneSnapshot.metro` (§21). Absent: false. */
  metroLayer?: boolean;
}

export interface RendererDiagnosticsSnapshot {
  generation: number;
  presentedRevision: number;
  basemapFrames: number;
  overlayFrames: number;
  overlayMotionTicks: number;
  overlayVehiclesVisible: number;
  overlayVehiclesTotal: number;
  bridgeMessagesIn: number;
  bridgeMessagesOut: number;
  effectivePreferences: RenderingPreferences;
  thermalState?: 'nominal' | 'fair' | 'serious' | 'critical';
  lowPowerMode?: boolean;
  pinnedPathCount: number;
  cachedPathCount: number;
  /**
   * Writes per map source since the last reset: each one re-tiles that source. Ids are backend-private (iOS: one per source;
   * Android: baseStops, activeStops, routes, highlights). Optional: a backend without the counters omits it.
   */
  transitSourceWrites?: Readonly<Record<string, number>>;
  /** Features in each map source's last write (iOS). */
  transitSourceFeatures?: Readonly<Record<string, number>>;
}

/** Optional diagnostics interface outside mandatory TPBusRenderer product surface (perf & E2E). */
export interface RendererDiagnostics {
  getDiagnostics(): Promise<RendererDiagnosticsSnapshot>;
  resetDiagnostics(): Promise<void>;
  /** Optional explicit config update validation check for conformance/OTA diagnostics. */
  applyStyleConfig?(config: RendererStyleConfig): Promise<{ accepted: boolean; clamped: boolean; effective: RendererStyleConfig }>;
}

export interface TPBusRenderer {
  initialize(config: RendererConfig): Promise<RendererCapabilities>;
  /** Enqueue desired scene state (no render wait). Revisions strictly increase per generation. */
  update(transaction: SceneTransaction): void;
  requestCamera(command: CameraCommand): void;
  cancelCamera(commandId: string): void;
  subscribe(listener: (event: RendererEvent) => void): () => void;
  suspend(): Promise<void>;
  resume(scene: SceneReplay): Promise<void>;
  dispose(): Promise<void>;
}

export * from './config';
export * from './interaction';
export * from './camera-restoration';
export * from './fleet-sync';
export * from './scene-validation';

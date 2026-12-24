// Bounded destination history shared by the map, search, stop and route modes.
// This is deliberately smaller than an app-wide router: it models the journeys that route
// mode needs (map → stop → route → another stop), and it is pure so the transitions are unit-testable.
import type { Direction, Id } from './types';
import type { PatternKey, TimedArrivalEvidence } from './prediction/types';

/** A camera snapshot, including the stop view's pitch/bearing. Free-map cameras are normally top-down. */
export interface CameraSnapshot {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

/** The three resting positions of the shared sheet: -1 full, 0 half/main, 1 peek. */
export type Detent = 'peek' | 'half' | 'full';
/** `auto` keeps re-framing the route; the first manual map gesture switches to `user`. */
export type FollowMode = 'auto' | 'user';

export interface MapFrame {
  kind: 'map';
  camera: CameraSnapshot;
}

export interface SearchFrame {
  kind: 'search';
  query: string;
  camera: CameraSnapshot;
  resultsScrollTop: number;
  resultsScrollLeft: number;
  /** Logical control to focus when this destination is restored. */
  focusKey?: string;
}

export interface StopFrame {
  kind: 'stop';
  placeId: Id;
  locationId: Id | null;
  /** Alias used by the original contract: the selected boarding-side tab. */
  tab?: Id | null;
  /** The stop-view camera (pitch/bearing matter), not the free-map camera. */
  camera: CameraSnapshot;
  /** Free map behind the stop, used by Close-to-map. */
  freeCamera: CameraSnapshot;
  /** Facing preference at capture time, so Stop B and Back to Stop A keep it truthful. */
  detent: Detent;
  cardsScrollTop: number;
  cardsScrollLeft: number;
  focusKey?: string;
}

export interface RouteFrame {
  kind: 'route';
  /** Exact source id; never matched by name. */
  routeId: Id;
  direction: Direction;
  /** Where Back returns. Entry from the map is kept even though the Back chip is hidden. */
  origin: RouteOrigin;
  /** The physical boarding location that opened this route, if any (an arrival card's stop). */
  contextLocationId: Id | null;
  /** Exact source stop occurrence that opened this route, kept separately from the physical location. */
  contextStopId?: string | null;
  /** Entry direction keeps the exact original occurrence in reach after switching away (including loops). */
  contextDirection?: Direction;
  /** Opened from search with the rider's position known: where they were. Each direction's nearest stop is found from it
   *  (core/route-direction `nearestOccurrence`). Never set together with a boarding stop.
   *  From a trip on this bus: where its next stop is, and which one it is (`next`). */
  near?: { lat: number; lon: number; next?: { direction: Direction; occurrence: number } };
  /** Index into the current direction's displayed sequence (no occurrence identity for old cached indexes). */
  selectedOccurrence: number | null;
  /** Source stop id at the selected occurrence, used to keep or clear the selection across an index refresh. */
  selectedStopId?: string | null;
  /** The single selected occurrence is expanded inline; tapping it again collapses it but keeps selection. */
  selectedExpanded?: boolean;
  /** The camera follows the buses approaching the stop an arrival card opened, until the user takes it. Live marker identity is tracked separately. */
  cameraIntent?: 'arrival';
  /** Stop-card evidence carried across entry until the route poll supplies its own ETA. */
  entryArrival?: { pattern: PatternKey; locationId: Id; stopId: string; eta: TimedArrivalEvidence };
  follow: FollowMode;
  detent: Detent;
  listScrollTop: number;
  /** A marker tap while the list is hidden at peek: hold its reveal until the next settled half/full. */
  pendingReveal?: { occurrence: number; behavior: 'auto' | 'smooth' };
  /** The user explicitly asked to frame the whole route past the >25 km default prefix. */
  wholeRouteFrame?: boolean;
  /** Viewport/layout identity that produced `camera`; a changed key makes auto-follow re-fit on restore. */
  viewportKey?: string;
  /** Explicit selected-stop camera owns the view; it is not an auto-fit partial/min-zoom frame. */
  selectedCamera?: boolean;
  /** The user explicitly selected this occurrence from a row/marker; retry its focus frame when space returns. */
  selectedFocus?: boolean;
  /** Top-down route camera. Stop pitch/bearing live only in `origin`. */
  camera: CameraSnapshot;
  focusKey?: string;
}

/**
 * One end of a planned trip (features/plan, trip setup design of 2026-12-11): the rider's own location (resolved when planning, so it
 * follows the fix), or a fixed point: a place from place search, a stop, or a point on the map.
 */
export type PlanEndpoint =
  | { kind: 'you' }
  | {
      kind: 'place' | 'stop' | 'pin';
      name: string;
      lat: number;
      lon: number;
      /** Place search's stable POI id (e.g. "n3495094870"). */
      poiId?: string;
      /** A stop's location id. */
      locationId?: string;
      /** An MRT station's TDX StationID (a station picked on the map or in search): the planner starts or ends the trip on its platform. */
      station?: string;
      /** ...chosen by name, not by its disc: any station of its complex is it (core/planner PlanEnd). */
      anyPlatform?: boolean;
      /** A place that is a train station (features/search/places): the planner finds which (core/planner stationOf). */
      transit?: boolean;
      /** The point is an estimate (an interpolated house number): its name reads 約略位置. */
      approx?: boolean;
      /** Where it is, as its search row said (路 · 區 · 市), in the language it was picked in: tells namesakes apart once picked. */
      where?: string;
    };
export type PlanPoint = Exclude<PlanEndpoint, { kind: 'you' }>;

/**
 * The journey planner's options between two ends (features/plan; Ryan's design 2026-12-11: tapping a place opens its options with the
 * sheet at about half height). The options themselves are recomputed on show: they depend on the time and live arrivals, never on
 * history. Either end may be empty while the rider is choosing it.
 */
export interface PlanFrame {
  kind: 'plan';
  origin: PlanEndpoint | null;
  destination: PlanEndpoint | null;
  /** Leave at this time (epoch ms); null: now. */
  departAt: number | null;
  /** `departAt` is when to be there by, not when to leave. */
  arrive?: true;
  /** The option shown, by its key (features/plan `OptionRow.key`); null: the first. */
  selectedKey: string | null;
  /** The started trip (features/trip) this frame shows, by its number: the sheet follows it instead of listing options, while it runs. */
  trip?: number;
  detent: Detent;
  camera: CameraSnapshot;
}

/** Route entry origins. The origin keeps the full snapshot needed to restore it exactly. */
export type RouteOrigin = MapFrame | SearchFrame | StopFrame | PlanFrame;
export type NavigationFrame = MapFrame | SearchFrame | StopFrame | RouteFrame | PlanFrame;

export interface NavigationState {
  current: NavigationFrame;
  /** Previous destinations, oldest first. Bounded; never contains incidental UI state changes. */
  stack: NavigationFrame[];
}

/** Bounded history. Enough for a long exploration, small enough that stale snapshots cannot accumulate. */
export const MAX_NAVIGATION_HISTORY = 20;

/** A copy of a camera, its centre included. */
export const copyCamera = (c: CameraSnapshot): CameraSnapshot => ({
  center: [c.center[0], c.center[1]],
  zoom: c.zoom,
  pitch: c.pitch,
  bearing: c.bearing,
});

export function cloneFrame(frame: NavigationFrame): NavigationFrame {
  switch (frame.kind) {
    case 'map':
      return { kind: 'map', camera: copyCamera(frame.camera) };
    case 'search':
      return { ...frame, camera: copyCamera(frame.camera) };
    case 'stop':
      return { ...frame, camera: copyCamera(frame.camera), freeCamera: copyCamera(frame.freeCamera) };
    case 'route':
      return { ...frame, origin: cloneFrame(frame.origin) as RouteOrigin, camera: copyCamera(frame.camera) };
    case 'plan':
      return {
        ...frame,
        origin: frame.origin && { ...frame.origin },
        destination: frame.destination && { ...frame.destination },
        camera: copyCamera(frame.camera),
      };
  }
}

/** Destination identity used for duplicate suppression. Detent, scroll and camera changes are not destinations. */
export function frameKey(frame: NavigationFrame): string {
  switch (frame.kind) {
    case 'map':
      return 'map';
    case 'search':
      return 'search';
    case 'stop':
      return `stop:${frame.placeId}:${frame.locationId ?? ''}`;
    case 'route':
      return `route:${frame.routeId}`;
    case 'plan':
      // A started trip is not the plan it came from: a new plan to the same place opens over it.
      return `plan:${endpointKey(frame.origin)}>${endpointKey(frame.destination)}${frame.trip === undefined ? '' : `#${frame.trip}`}`;
  }
}

/** A trip end's identity: a place by its POI id, a stop by its location, else its point. */
export function endpointKey(e: PlanEndpoint | null): string {
  if (!e) return '';
  if (e.kind === 'you') return 'you';
  return e.poiId ?? e.locationId ?? (e.station ? `metro:${e.station}` : `${e.lat.toFixed(5)},${e.lon.toFixed(5)}`);
}

export function initialNavigation(frame: NavigationFrame): NavigationState {
  return { current: cloneFrame(frame), stack: [] };
}

/**
 * Move to a destination, remembering the current one. Repeating the same destination (a fast double
 * tap, a direction switch re-opening the same route) updates it rather than adding a Back step.
 */
export function pushFrame(state: NavigationState, next: NavigationFrame): NavigationState {
  const frame = cloneFrame(next);
  if (frameKey(state.current) === frameKey(frame)) return { current: frame, stack: state.stack.map(cloneFrame) };
  const stack = [...state.stack.map(cloneFrame), cloneFrame(state.current)];
  if (stack.length > MAX_NAVIGATION_HISTORY) stack.splice(0, stack.length - MAX_NAVIGATION_HISTORY);
  return { current: frame, stack };
}

/** Replace the current destination without creating history (Back must not return to itself). */
export function replaceCurrent(state: NavigationState, next: NavigationFrame): NavigationState {
  return { current: cloneFrame(next), stack: state.stack.map(cloneFrame) };
}

/** Take the screens of a trip that another one replaced out of the history: Back would show its old plan. */
export function dropTrip(state: NavigationState, trip: number): NavigationState {
  const stack: NavigationFrame[] = [];
  for (const f of state.stack) {
    if (f.kind === 'plan' && f.trip === trip) continue;
    // Two visits of one screen with the trip between them are one now: the later look of it, and the way out of the earlier.
    const under = stack.at(-1);
    if (under && frameKey(under) === frameKey(f))
      stack[stack.length - 1] = f.kind === 'route' && under.kind === 'route' ? { ...f, origin: under.origin } : f;
    else stack.push(f);
  }
  const top = stack.at(-1);
  if (top && frameKey(top) === frameKey(state.current)) stack.pop();
  return { current: state.current, stack };
}

/** Mutate the current destination in place, e.g. a direction toggle, detent, scroll or camera. No history. */
export function updateCurrent(state: NavigationState, update: (frame: NavigationFrame) => NavigationFrame): NavigationState {
  return { current: cloneFrame(update(cloneFrame(state.current))), stack: state.stack.map(cloneFrame) };
}

/**
 * Apply an update only if the expected frame is still current. Asynchronous work (a camera fit, a
 * refresh or a focus restore) uses this so a completion from a destination the user already left
 * cannot overwrite the new one.
 */
export function updateCurrentIf(
  state: NavigationState,
  expected: NavigationFrame,
  update: (frame: NavigationFrame) => NavigationFrame,
): NavigationState {
  if (frameKey(state.current) !== frameKey(expected) || state.current.kind !== expected.kind) return state;
  return updateCurrent(state, update);
}

export interface BackResult {
  state: NavigationState;
  changed: boolean;
}

/**
 * Back reverses one meaningful destination transition. It never invents a destination when the
 * bounded stack is empty; the host decides what Close means in that case.
 */
export function back(state: NavigationState): BackResult {
  const previous = state.stack[state.stack.length - 1];
  if (!previous) return { state, changed: false };
  return { state: { current: cloneFrame(previous), stack: state.stack.slice(0, -1).map(cloneFrame) }, changed: true };
}

/**
 * Whether system Back still has an app-internal destination or overlay to consume (PR 59
 * review). The spare browser history entry is re-armed only while this holds: at the true root
 * (free map, empty history, no overlay) the spent entry is not replaced, so the browser/WebView
 * handles the next Back (leaving the page or exiting the app) instead of every Back being trapped.
 */
export function systemBackConsumable(state: {
  screen: NavigationFrame['kind'];
  stackDepth: number;
  dialog?: boolean;
  menu?: boolean;
  searchOverlay?: boolean;
  /** The bus route keypad is up: Back puts it away first, like a system keyboard. */
  keypad?: boolean;
}): boolean {
  return !!state.dialog || !!state.menu || !!state.searchOverlay || !!state.keypad || state.screen !== 'map' || state.stackDepth > 0;
}

/**
 * Close deliberately exits the exploration context: go to the free map at the current camera and
 * clear every history entry, so Back cannot reopen the closed route or a stale stop.
 */
export function closeToMap(_state: NavigationState, camera: CameraSnapshot): NavigationState {
  return { current: { kind: 'map', camera: copyCamera(camera) }, stack: [] };
}

export function routeOf(state: NavigationState): RouteFrame | null {
  return state.current.kind === 'route' ? state.current : null;
}

/**
 * Where Back returns for a new route entry. A route chosen from the transient
 * search overlay over a mounted Stop/Route keeps that overlay's snapshot (query, results scroll,
 * focus) as a SearchFrame-like origin even though the mounted stop stays the history destination:
 * Back then restores the search results over/alongside the still-mounted stop instead of jumping
 * straight to the bare stop.
 */
export function routeEntryOrigin(
  current: NavigationFrame,
  source: 'card' | 'search' | 'map' | undefined,
  overlay: SearchFrame | null,
): RouteOrigin {
  if (source === 'search' && overlay && current.kind !== 'search') return cloneFrame(overlay) as SearchFrame;
  return (current.kind === 'route' ? current.origin : cloneFrame(current)) as RouteOrigin;
}

/**
 * The transient search overlay snapshot Back must reopen when leaving a route, or null when Back
 * follows the ordinary history. A route entered from the overlay over a still-mounted Stop/Route
 * restores that overlay's query/results over it; a route entered from a real
 * Search destination restores that destination itself.
 */
export function searchOverlayForBack(leaving: NavigationFrame | null, restored: NavigationFrame): SearchFrame | null {
  if (!leaving || leaving.kind !== 'route' || leaving.origin.kind !== 'search') return null;
  return restored.kind === 'stop' || restored.kind === 'route' ? leaving.origin : null;
}

/** Keep a route occurrence only when the refreshed sequence still has that exact occurrence. */
export function reconcileRouteOccurrence(
  frame: RouteFrame,
  stops: readonly { occurrence: number; stopId: string }[],
  stopId: string | null = frame.selectedStopId ?? null,
): RouteFrame {
  if (frame.selectedOccurrence === null) return frame;
  const hit = stops.find(s => s.occurrence === frame.selectedOccurrence && (!stopId || s.stopId === stopId));
  return hit ? frame : { ...frame, selectedOccurrence: null, selectedStopId: null, selectedExpanded: false };
}

/** Keep the selected-row Back target when focus is merely on a transient row action such as pinned Open. */
export function routeFocusIntent(candidate: string | undefined, saved: string | undefined): string | undefined {
  if (candidate && !candidate.startsWith('rd:open:')) return candidate;
  return saved;
}

/** First direction with a sequence, used only for an undirected route search entry. */
export function firstAvailableDirection(detail: { directions: [{ available: boolean }, { available: boolean }] }): Direction {
  return detail.directions[0].available ? 0 : 1;
}

/** The displayed occurrence for a physical boarding location, or null when this direction does not serve it. */
export function occurrenceForLocation(
  stops: readonly { occurrence: number; locationId: Id | null }[],
  locationId: Id | null,
): number | null {
  if (!locationId) return null;
  return stops.find(s => s.locationId === locationId)?.occurrence ?? null;
}

/**
 * Exact source-stop occurrence identity. A present stopId that this direction does not contain returns
 * null: never fall back to location/opposite-side matching when the source gave us the occurrence.
 */
export function occurrenceForStop(
  stops: readonly { occurrence: number; stopId: string }[],
  stopId: string | null | undefined,
): number | null {
  if (!stopId) return null;
  return stops.find(s => s.stopId === stopId)?.occurrence ?? null;
}

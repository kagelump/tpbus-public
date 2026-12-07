import { reconcileRouteOccurrence, type CameraSnapshot, type Detent, type RouteFrame } from './navigation';

export interface SyncStop {
  occurrence: number;
  stopId: string;
  locationId: string | null;
}

type CameraCmd = { kind: 'cancel' | 'entry' | 'current' } | { kind: 'selected'; occurrence: number };
export interface RouteSyncResult {
  state: RouteFrame;
  cameraCmd?: CameraCmd;
  scrollCmd?: { occurrence: number; behavior: 'auto' | 'smooth' };
  placePrompt?: string;
}

type RouteSyncEvent =
  | { kind: 'entry' | 'direction' | 'reframe' | 'whole' | 'next-bus' }
  | { kind: 'row'; stop: SyncStop; camera: CameraSnapshot; offscreen: boolean; listScrollTop: number }
  | { kind: 'marker'; stop: SyncStop; stops: readonly SyncStop[]; context: number | null; reduced: boolean }
  | { kind: 'place'; placeId: string }
  | { kind: 'contact'; camera: CameraSnapshot; cameraMoving: boolean }
  | { kind: 'map-move'; camera: CameraSnapshot; cameraMoving: boolean }
  | { kind: 'detent'; detent: Detent; inputActive: boolean }
  | { kind: 'layout'; inputActive: boolean }
  | { kind: 'list-scroll'; top: number }
  | { kind: 'refresh'; stops: readonly SyncStop[]; listScrollTop: number }
  | { kind: 'back' };

function selection(stop: SyncStop) {
  return {
    selectedOccurrence: stop.occurrence,
    selectedStopId: stop.stopId || null,
    focusKey: `rd:stop:${stop.stopId}:${stop.occurrence}`,
  };
}

/** A marker can represent multiple visits to the same location. Use the first visit strictly after context. */
export function occurrenceAfterContext<T extends SyncStop>(stops: readonly T[], context: number | null): T | undefined {
  let first: T | undefined, next: T | undefined;
  for (const stop of stops) {
    if (!first || stop.occurrence < first.occurrence) first = stop;
    if (context !== null && stop.occurrence > context && (!next || stop.occurrence < next.occurrence)) next = stop;
  }
  return next ?? first;
}

/** Route selection and camera intent. Layout measurement and side effects belong to the caller. */
export function routeSync(state: RouteFrame, event: RouteSyncEvent): RouteSyncResult {
  switch (event.kind) {
    case 'entry':
    case 'reframe':
    case 'whole':
      return {
        state: {
          ...state,
          follow: 'auto',
          selectedFocus: false,
          selectedCamera: false,
          wholeRouteFrame: event.kind === 'whole',
          cameraIntent: event.kind === 'entry' ? state.cameraIntent : undefined,
        },
        cameraCmd: { kind: 'entry' },
      };
    case 'next-bus': // hand the camera back to the selected stop's next bus
      return {
        state: {
          ...state,
          follow: 'auto',
          selectedFocus: false,
          selectedCamera: false,
          wholeRouteFrame: false,
          cameraIntent: 'arrival',
          pendingReveal: undefined,
        },
      };
    case 'direction':
      return {
        state: {
          ...state,
          follow: 'auto',
          wholeRouteFrame: false,
          cameraIntent: undefined,
          entryArrival: undefined,
          listScrollTop: 0,
          focusKey: undefined,
          selectedOccurrence: null,
          selectedStopId: null,
          selectedExpanded: false,
          selectedCamera: false,
          selectedFocus: false,
          // A direction swap replaces the stop list, so any retained occurrence reveal is stale.
          pendingReveal: undefined,
        },
        cameraCmd: { kind: 'entry' },
      };
    case 'row':
      return {
        state: {
          ...state,
          ...selection(event.stop),
          cameraIntent: undefined,
          camera: event.camera,
          listScrollTop: event.listScrollTop,
          // Retain the route sheet's inline disclosure toggle on a second tap.
          selectedExpanded: state.selectedOccurrence === event.stop.occurrence ? state.selectedExpanded !== true : true,
          selectedFocus: true,
          selectedCamera: false,
          pendingReveal: undefined,
        },
        ...(event.offscreen ? { cameraCmd: { kind: 'selected', occurrence: event.stop.occurrence } } : {}),
      };
    case 'marker': {
      const stop =
        occurrenceAfterContext(
          event.stops.filter(s => !!s.locationId && s.locationId === event.stop.locationId),
          event.context,
        ) ?? event.stop;
      const reveal = { occurrence: stop.occurrence, behavior: event.reduced ? 'auto' : 'smooth' } as const;
      return {
        state: {
          ...state,
          ...selection(stop),
          cameraIntent: undefined,
          selectedExpanded: true,
          selectedFocus: false,
          selectedCamera: false,
          detent: state.detent === 'full' ? 'half' : state.detent,
          // Peek must not move the hidden list: retain the occurrence reveal for the next settled
          // half/full, where the caller's reveal hook consumes it. A direct tap scrolls immediately.
          pendingReveal: state.detent === 'peek' ? reveal : undefined,
        },
        ...(state.detent !== 'peek' ? { scrollCmd: reveal } : {}),
      };
    }
    case 'contact':
      return event.cameraMoving
        ? { state: { ...state, camera: event.camera, selectedCamera: false }, cameraCmd: { kind: 'cancel' } }
        : { state };
    case 'map-move':
      return {
        state: { ...state, camera: event.camera, follow: 'user', selectedCamera: false, cameraIntent: undefined },
        ...(event.cameraMoving ? { cameraCmd: { kind: 'cancel' } } : {}),
      };
    case 'detent':
    case 'layout':
      return {
        state: event.kind === 'detent' ? { ...state, detent: event.detent } : state,
        ...(state.follow === 'auto' && !event.inputActive && (event.kind === 'layout' || event.detent !== state.detent)
          ? { cameraCmd: { kind: 'current' } }
          : {}),
      };
    case 'list-scroll':
      // A manual list scroll supersedes any reveal retained from a peek marker tap.
      return { state: { ...state, listScrollTop: event.top, pendingReveal: undefined } };
    case 'place':
      return { state, placePrompt: event.placeId };
    case 'refresh': {
      const next = reconcileRouteOccurrence(state, event.stops);
      return {
        state: {
          ...next,
          listScrollTop: event.listScrollTop,
          ...(next.selectedOccurrence === null
            ? { selectedFocus: false, selectedCamera: false, cameraIntent: undefined, pendingReveal: undefined }
            : {}),
        },
      };
    }
    case 'back':
      return { state, cameraCmd: { kind: 'cancel' } };
  }
}

export type RouteGestureOwner = 'pending' | 'map' | 'sheet' | 'list' | 'none';
export function routeGestureOwner(input: {
  from: 'map' | 'sheet' | 'list';
  mapActive: boolean;
  detent: Detent;
  scrollTop: number;
  dx: number;
  dy: number;
}): RouteGestureOwner {
  const { from, mapActive, detent, scrollTop, dx, dy } = input;
  if (from === 'map' || mapActive) return 'map';
  if (Math.hypot(dx, dy) < 6) return 'pending'; // leave a tap available to its target
  if (Math.abs(dx) > Math.abs(dy)) return 'none';
  if (from === 'list' && detent === 'full' && (scrollTop > 0 || dy < 0)) return 'list';
  if (from === 'list' && dy > 0 && dy < 12) return 'pending'; // deliberate handoff, not a tap wobble
  return 'sheet';
}

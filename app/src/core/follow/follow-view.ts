// The follow view's camera mode (Phase 2 step 2.3, docs/architecture/active-journey.md#the-follow-view-browsing): the transitions that
// main.ts's ride section made by setting `ride` flags in place, as pure functions that return a patch. The follow controller keeps
// the one mutable `ride` object (callbacks guard on its identity) and applies each patch where the flags were set before, so nothing
// runs in another order.
//
// Not here yet (recorded in the plan row): the GL JS per-step scene camera (`smartRideCamera`, deprecated, goes with the GL JS cutover), the banner,
// the line and the follow button's fields, and a `CameraIntent` output. The state lives on features/follow's `FollowController.ride`
// (step 2.4b), which applies these patches as main.ts did. The rider's sticky zoom is not here: it is the camera director's
// (`CameraDirector.sticky.followZoomOffset`, step 3.5e), which the follow controller updates beside these patches and passes in.

import { RIDE } from '../ride';
import type { Camera } from '../scene';
import type { SmartLeg, SmartScene } from '../smart-follow';

/** The flight onto the bus: when it started, from which camera, from which top padding (null: already at the ride padding), how long. */
export interface FollowFlight {
  at: number;
  from: Camera;
  fromTop: number | null;
  ms: number;
}

/** The camera fields of a ride that these transitions read and write. */
export interface FollowViewState {
  flight: FollowFlight;
  /** A user gesture moved the camera since the last gesture end. */
  touched: boolean;
  /** Looking around: the view holds where the user left it until this time (ms), then flies back. 0: not looking. */
  lookUntil: number;
  /** The last camera the ride applied; a gesture is judged against it. */
  applied: Camera | null;
  paused: boolean;
  smart: {
    reframe: boolean;
    lastCut: number;
    leg: SmartLeg | null;
    /**
     * The sticky zoom (the director's `followZoomOffset`) the current scene or leg was framed at: not a copy of it, the baseline a step
     * compares it with to see that the rider zoomed (a new frame then).
     */
    zoomOffset: number;
    target: Camera | null;
    next: SmartScene | null;
    halfway?: number;
  };
}

/** What a transition changes: top-level fields, and some of `smart`'s. */
export type FollowPatch = Partial<Omit<FollowViewState, 'smart'>> & { smart?: Partial<FollowViewState['smart']> };

/** Apply a patch to the ride in place (its identity is what callbacks check). */
export function applyFollow<S extends FollowViewState>(s: S, p: FollowPatch): void {
  const { smart, ...top } = p;
  Object.assign(s, top);
  if (smart) Object.assign(s.smart, smart);
}

export type FollowMode = 'flying' | 'following' | 'looking' | 'paused';
/** The mode a ride is in at `now` (flying is derived from the flight's clock, not stored). */
export function followMode(s: Pick<FollowViewState, 'paused' | 'lookUntil' | 'flight'>, now: number): FollowMode {
  if (s.paused) return 'paused';
  if (s.lookUntil && now < s.lookUntil) return 'looking';
  return s.flight.fromTop !== null || now - s.flight.at < s.flight.ms ? 'flying' : 'following';
}

/** The follow button paused the ride, or a gesture left the bus out of the band. */
export function pauseFollow(): FollowPatch {
  return { paused: true, lookUntil: 0 };
}

/**
 * The follow button resumes: in a new entry-length flight from where the camera is. Back to the ride's own zoom too: the controller sends
 * the director a `recenter` beside it.
 */
export function resumeFollow(now: number, camera: Camera): FollowPatch {
  return {
    paused: false,
    flight: { at: now, from: camera, fromTop: null, ms: RIDE.flightMs },
    touched: false,
    lookUntil: 0,
    applied: null,
    smart: { reframe: true },
  };
}

export type GestureVerdict = 'paused' | 'follow' | 'look';
/**
 * Where a gesture left the bus: out of the band pauses; a zoom with the centre where the ride put it (pinch and wheel zoom around the
 * bus) keeps following; anything else looks around.
 */
export function gestureVerdict(camera: Camera, applied: Camera | null, outOfBand: boolean): GestureVerdict {
  if (outOfBand) return 'paused';
  const zoomedInPlace =
    applied &&
    Math.abs(camera.zoom - applied.zoom) >= 0.01 &&
    Math.hypot(camera.center[0] - applied.center[0], camera.center[1] - applied.center[1]) < 1e-6;
  return zoomedInPlace ? 'follow' : 'look';
}

/**
 * A gesture that kept the bus in the band has ended (`verdict` is not 'paused'): its zoom is kept (`zoomOffset`: the director's sticky
 * zoom with this gesture's, `CameraDirector.onGesture`), then either keep following at the new camera (the flight counts as done) or look
 * around, holding until `now + RIDE.look.holdMs` before a return flight. `padTop` is the map's top padding now, read only during the entry
 * flight (its padding then continues from where it is).
 */
export function gestureEnd(
  s: FollowViewState,
  i: { camera: Camera; now: number; verdict: Exclude<GestureVerdict, 'paused'>; zoomOffset: number; padTop: () => number | null },
): FollowPatch {
  if (i.verdict === 'follow')
    return {
      smart: { target: i.camera, next: null, halfway: undefined, zoomOffset: i.zoomOffset },
      flight: { ...s.flight, fromTop: null, at: i.now - s.flight.ms },
      applied: i.camera,
    };
  return {
    smart: { reframe: true },
    flight: { at: i.now, from: i.camera, fromTop: s.flight.fromTop === null ? null : i.padTop(), ms: RIDE.look.returnMs },
    applied: null,
    lookUntil: i.now + RIDE.look.holdMs,
  };
}

/**
 * The follow button while zoomed, looking around or mid-gesture: a return flight to the bus. At the ride's own zoom: the controller sends
 * the director a `recenter` beside it.
 */
export function returnToBus(s: FollowViewState, i: { camera: Camera; now: number; padTop: () => number | null }): FollowPatch {
  return {
    smart: { reframe: true },
    lookUntil: 0,
    flight: { at: i.now, from: i.camera, fromTop: s.flight.fromTop === null ? null : i.padTop(), ms: RIDE.look.returnMs },
    applied: null,
  };
}

/**
 * A ride step while looking around: null while the hold lasts, else the return flight from where the camera is (`camera` is read only
 * then). On the native map the leg is fitted again.
 */
export function lookEnd(s: FollowViewState, i: { now: number; camera: () => Camera; native: boolean }): FollowPatch | null {
  if (i.now < s.lookUntil) return null;
  return {
    lookUntil: 0,
    flight: { at: i.now, from: i.camera(), fromTop: null, ms: RIDE.look.returnMs },
    applied: null,
    ...(i.native ? { smart: { reframe: true } } : {}),
  };
}

/** A ride step while the user's hands are on the map: a running flight's clock waits (a finished one must not restart). */
export function holdFlight(s: FollowViewState, now: number, dt: number): FollowPatch | null {
  return now - s.flight.at < s.flight.ms ? { flight: { ...s.flight, at: s.flight.at + dt } } : null;
}

/** After the last cut, a 'recover' cuts again only after this long (a bus that keeps leaving the band must not pump the camera). */
export const FOLLOW_RECOVER_MS = 850;
/**
 * Native map: whether this step fits a new leg. Yes with none yet, after a reframe or a zoom change, when the bus nears the leg's end or
 * its halfway, and when it left the band (no more often than FOLLOW_RECOVER_MS).
 */
export function nativeLegCut(
  smart: Pick<FollowViewState['smart'], 'leg' | 'reframe' | 'lastCut'>,
  i: { zoomChanged: boolean; change: 'advance' | 'halfway' | 'recover' | null; now: number },
): boolean {
  return (
    !smart.leg ||
    smart.reframe ||
    i.zoomChanged ||
    i.change === 'advance' ||
    i.change === 'halfway' ||
    (i.change === 'recover' && i.now - smart.lastCut > FOLLOW_RECOVER_MS)
  );
}
/** A leg was fitted (the renderer accepted it): it is the current one, at this sticky zoom (`zoomOffset`), cut now. */
export function legCut(smart: Pick<FollowViewState['smart'], 'leg'>, leg: SmartLeg | null, zoomOffset: number, now: number): FollowPatch {
  return { smart: { leg: leg ?? smart.leg, zoomOffset, reframe: false, lastCut: now } };
}

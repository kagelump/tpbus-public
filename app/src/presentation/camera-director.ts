// The camera director (steps 3.5b–3.5e): the one place the app's own camera moves go through, `bootstrap.ts`'s and the route and stop
// screens', the one switch for whether the map takes gestures (`interactive`, step 3.5d) and how it takes them while following a bus
// (`rideGestures`, step 3.5e), and the one copy of the sticky axes (`sticky`, step 3.5e: the rider's zoom while following). A move is a
// `CameraIntent` that names the axes it owns; the director keeps only those (the axes an intent does not own are left as the camera has
// them, not filled from a snapshot), owns supersession, and hands one `CameraMove` to the map host's port (`CameraHostPort`):
// `backends/gl-js/gl-camera-port.ts` over MapLibre, `RendererMapHost` over its camera driver, both behind `ui/scene-camera-port.ts`, which hands a scene
// move (`SceneMove`: the open place's camera) to SceneController. Pure: no DOM, no map SDK.
//
// Reduced motion is left to the backends, which already honour it with the requested duration: MapLibre zeroes a non-essential ease, and
// both native renderers make a command instant under `RenderProfile.motion = 'reduced'`.
//
// Transitional (docs/architecture/map-presentation.md#cameradirector-one-writer-of-camera-commands): targets are axes only, with the
// app's numeric pitch (`Camera`), not the contract's discrete tilt, so a move frames exactly as the direct call it replaced. The sheet's
// per-frame scrub (SceneController's `apply`) is not an intent yet, nor is the follow view's camera (the renderer's leg fits,
// features/follow; one loop since step 3.6d), which reads the sticky zoom from here.
import { CAMERA_MS } from '../core/spring';
import { RIDE, rideZoomOffset } from '../core/ride';
import type { Camera } from '../core/scene';
import type { CameraAxis, CameraOutcome } from '../renderer-api';

export type { CameraAxis, CameraOutcome };

/** Every axis: an intent that places the whole camera (a stop opened off screen, ◎, the launch view). `tilt` is the pitch. */
export const EVERY_AXIS: readonly CameraAxis[] = ['center', 'zoom', 'bearing', 'tilt'];

/**
 * Who asked for a move (diagnostics and tests; the hosts send every move as the selection's, as before). `route`: a route fit (entry,
 * refit, the whole route); `arrival`: the selected stop's approaching buses; `restore`: the route camera reasserted over a late stop
 * camera; `layout`: a resize re-aiming the stop view.
 */
export type CameraIntentSource =
  'selection' | 'reveal' | 'recenter' | 'launch' | 'heading' | 'compass' | 'route' | 'arrival' | 'restore' | 'layout';

/**
 * A move of the open place's scene camera rather than the map's: `ui/scene-camera-port.ts` hands it to SceneController, the animator that
 * keeps `ctl.stop`/`ctl.free` true and frames them in the sheet's band, on both hosts (GL JS: its per-frame tween; native: one
 * `animateCamera` command). A scene move owns every axis.
 * - `fit`: a route fit (entry, refit, arrival, ◎ on a route, the selected stop, a reassert): the stop and the free (peek) camera both, so
 *   every detent shows it. `from`: where GL's tween starts (native animates from where the camera is). A ride owning the camera ignores it
 *   (`rejected`).
 * - `anchor`: the stop view's camera alone (a side or tab, a resize). It tweens even while the sheet moves.
 * - `open`: a place opened: the sheet rises into the stop view at the target in one settle of the ease's duration (an ease only). `free`
 *   seeds the peek camera; by default the camera the map shows, when that is the plain map's.
 *
 * A scene move's target is passed on as given, as the controller's calls took it before (an owned axis must be there, but a non-finite
 * value is not refused), so an opening always opens. An exception from the controller reaches the caller, as before.
 */
export type SceneMove = { kind: 'fit' } | { kind: 'anchor' } | { kind: 'open'; free?: Camera };

/** A place opening (the sheet's settle into the stop view: the sheet spring sets its real length; 0 means at once) and a stop anchor's
 *  tween, by default. */
export const SCENE_OPEN_MS = 380;
export const SCENE_ANCHOR_MS: number = CAMERA_MS.nudge;

/**
 * What `stop` ends. `map`: the map's own animation (an ease the port started, a gesture's inertia). `gesture`: the same, and a route
 * gesture with it, as the app's own: its `moveend` never reads as the person's pan (a direction switch, ◎ or the recenter button ending
 * the inertia of a fling). `scene`: the scene's camera transition, not the map's own motion. On GL JS that is a scene fit's tween only
 * (an anchor's tween runs on); on native it is whichever scene transition is running (a fit, an anchor, an opening's or a settle's
 * camera), the one native command they share. Both as `cancelCameraAnimation` always did.
 */
export type CameraStopScope = 'map' | 'gesture' | 'scene';

export type CameraIntent = {
  source: CameraIntentSource;
  /** The axes this intent moves. The others are left as the camera has them, even while it moves: a heading turn owns the bearing only. */
  owns: readonly CameraAxis[];
  /** A value for every owned axis (`tilt` is `pitch`). Values for the axes it does not own are ignored. */
  target: Partial<Camera>;
  /**
   * The person's own move, made with a control rather than a gesture (the compass on a route): GL JS reports it as a gesture, so the route
   * hands its camera to the person, as a pan does. Every other move is the app's own and never reads as a gesture.
   */
  byUser?: boolean;
  /** The open place's scene camera, not the map's (see `SceneMove`). */
  scene?: SceneMove;
} & (
  | { animation: 'instant' }
  | {
      animation: 'ease';
      durationMs: number;
      /** The ease's curve: the hosts' default, or linear (the heading's continuous turn). */
      easing?: 'linear';
      /** Eases sharing a chain carry on the one still running instead of each starting anew (GL JS's `easeId`): the compass heading. */
      chain?: string;
    }
);

/** One move as the port runs it. `durationMs` null: a jump (`jumpTo`); a number: an ease (`easeTo`), even at 0. */
export interface CameraMove {
  source: CameraIntentSource;
  /** Only the owned axes. */
  target: Partial<Camera>;
  durationMs: number | null;
  easing?: 'linear';
  chain?: string;
  byUser: boolean;
  scene?: SceneMove;
}

/** What a map host gives the director. Both hosts implement it: backends/gl-js/gl-camera-port.ts (MapLibre) and RendererMapHost (its CameraDriver). */
export interface CameraHostPort {
  /**
   * Run the move. Resolves with the move's own end, as well as the host can tell; never rejects. The port need not resolve a move that a
   * later one replaced (a chain link carried on, a waiting target dropped): the director has already settled it as superseded.
   */
  moveCamera(move: CameraMove): Promise<CameraOutcome>;
  /** End a camera animation where it is: the map's (by default), with a route gesture (`gesture`), or a scene fit's (`scene`). */
  stopCamera(scope?: CameraStopScope): void;
  /**
   * Whether the map takes gestures (pan, zoom, rotate, double-tap zoom; tilt while browsing): the host's interaction policy (RendererMapHost on both
   * renderers): the policy's `pan`/`zoom`/`rotate`/`pitch`/`doubleTapZoom` (`updateInteraction`).
   */
  setInteractive(on: boolean): void;
  /**
   * The gesture policy while following a bus (`on`) or not: pinch and wheel zoom about the camera's centre (the bus), so a zoom alone
   * never moves the bus off its place, and no rotation. RendererMapHost on both renderers: the policy's
   * `rotate` (`updateInteraction`; the zoom about the centre is the policy's
   * `anchorGesturesToCenter`, from the journey mode).
   */
  setRideGestures(on: boolean): void;
}

/**
 * The sticky axes (renderer contract §4): what the person chose with a gesture that the app's own moves keep. One copy, here. Only the
 * follow view's zoom has one: a pan while following is the follow view's mode (looking around, paused), and the ride takes no rotation.
 */
export interface StickyAxes {
  /**
   * The rider's zoom while following a bus, relative to the ride's own (`RIDE.zoom`): 0 until a gesture zooms the ride, back to 0 when the
   * follow button takes it back to the bus. The follow view frames at `RIDE.zoom + followZoomOffset`; its automatic zoom-out (a leg's
   * fit) never writes it.
   */
  readonly followZoomOffset: number;
}
/** The sticky axes before any gesture: what a new ride starts from, and what is left when it ends. */
export const NO_STICKY: StickyAxes = Object.freeze({ followZoomOffset: 0 });

/** A follow zoom offset within the ride's zoom range (`RIDE.minZoom`..`RIDE.maxZoom`); an in-range value unchanged, a non-finite one 0. */
function rideOffsetInRange(offset: number): number {
  return Number.isFinite(offset) ? Math.max(RIDE.minZoom - RIDE.zoom, Math.min(RIDE.maxZoom - RIDE.zoom, offset)) : 0;
}

/**
 * What the person did that the sticky axes keep (`onGesture`). Only the follow view sends these, so each is a follow's.
 * - `end`: a gesture that kept the bus in the band ended while following (one that left it pauses the ride, keeping nothing), with the
 *   camera where it left it. Its zoom, relative to `from` (the camera the follow last set), is added to the sticky zoom, clamped to the
 *   ride's zoom range; with no `from` (none set since the last look around or return) the sticky zoom stays as it is.
 * - `recenter`: the person asked for the bus again (the follow button: back to the bus, or resume after a pause): the ride's own zoom.
 */
export type CameraGesture = { kind: 'end'; camera: Camera; from: Camera | null } | { kind: 'recenter' };

/** A scene fit (`SceneMove` `fit`): the open place's stop and peek cameras to `to` over `ms` (0: at once), from where the map's camera is. */
export function sceneFit(source: CameraIntentSource, to: Camera, ms: number): CameraIntent {
  return {
    source,
    owns: EVERY_AXIS,
    target: to,
    scene: { kind: 'fit' },
    ...(ms > 0 ? { animation: 'ease' as const, durationMs: ms } : { animation: 'instant' as const }),
  };
}
/** A plain move of every axis to `to` over `ms` (not a scene move: a scene fit does nothing on the free map, where no place is open). */
export function cameraEase(source: CameraIntentSource, to: Camera, ms: number): CameraIntent {
  return { source, owns: EVERY_AXIS, target: to, animation: 'ease', durationMs: ms };
}
/** A scene anchor (`SceneMove` `anchor`): the stop view's camera to `to` over `ms` (0: at once). */
export function sceneAnchor(source: CameraIntentSource, to: Camera, ms = SCENE_ANCHOR_MS): CameraIntent {
  return {
    source,
    owns: EVERY_AXIS,
    target: to,
    scene: { kind: 'anchor' },
    ...(ms > 0 ? { animation: 'ease' as const, durationMs: ms } : { animation: 'instant' as const }),
  };
}

/** A scene opening (`SceneMove` `open`): the place opens at `target` in a settle of `ms`; `free` seeds the peek camera. */
export function sceneOpen(source: CameraIntentSource, target: Camera, free?: Camera, ms = SCENE_OPEN_MS): CameraIntent {
  return {
    source,
    owns: EVERY_AXIS,
    target,
    scene: free ? { kind: 'open', free } : { kind: 'open' },
    animation: 'ease',
    durationMs: ms,
  };
}

const AXIS_KEYS: Record<CameraAxis, keyof Camera> = { center: 'center', zoom: 'zoom', bearing: 'bearing', tilt: 'pitch' };

/**
 * The owned axes of `target` (the centre copied), or null when an owned axis has no value. `finite` (map moves): a non-finite value counts
 * as none too.
 */
export function ownedTarget(owns: readonly CameraAxis[], target: Partial<Camera>, finite = true): Partial<Camera> | null {
  const out: Partial<Camera> = {};
  for (const axis of owns) {
    const key = AXIS_KEYS[axis];
    const v = target[key];
    if (v === undefined || (finite && typeof v === 'number' && !Number.isFinite(v))) return null;
    if (key === 'center') {
      const c = v as Camera['center'];
      if (finite && (!Number.isFinite(c[0]) || !Number.isFinite(c[1]))) return null;
      out.center = [c[0], c[1]];
    } else out[key as 'zoom' | 'pitch' | 'bearing'] = v as number;
  }
  return out;
}

export interface CameraDirectorDeps {
  /** The map host's port, or null before there is one (the request is rejected). */
  port(): CameraHostPort | null;
  /** A request that went wrong: a rejected scene move, or a map move the port threw on (the app's console). */
  log?(message: string, data?: unknown): void;
}

export class CameraDirector {
  /**
   * The latest request still waiting for its outcome: a newer request supersedes it (bookkeeping only: the move it replaced is not
   * stopped, as before the director: a map ease such as the compass on a route runs over a scene fit's GL tween, whose next frame jumps
   * the map back onto the fit), and a `stop` of its scope interrupts it (`stoppedBy`: a map move by `map` or `gesture`, a scene fit by
   * `scene`; an anchor or an opening by none, though on native `stop('scene')` ends an anchor's command, and the port then resolves it
   * `interrupted` itself).
   */
  private pending: { settle: (o: CameraOutcome) => void; stoppedBy: readonly CameraStopScope[] } | null = null;
  private stickyAxes: StickyAxes = NO_STICKY;

  constructor(private readonly d: CameraDirectorDeps) {}

  /**
   * Move the camera. Resolves once: with the port's outcome, or `superseded` when a newer request came first (a chained ease carries on
   * from it), `interrupted` when `stop` came first, `rejected` with no port, an owned axis without a value (a map move: or not finite), a
   * scene move that does not own every axis, or an instant `open` (logged). Never rejects. A map move the port throws on resolves
   * `rejected` (logged); a scene move's exception is thrown to the caller, as the controller's calls threw before.
   */
  request(intent: CameraIntent): Promise<CameraOutcome> {
    const port = this.d.port();
    const scene = intent.scene;
    const target = ownedTarget(intent.owns, intent.target, !scene);
    const rejected = (why: string) => {
      if (scene) this.d.log?.(`[tpbus] camera: scene ${scene.kind} rejected: ${why}`, intent);
      return Promise.resolve<CameraOutcome>('rejected');
    };
    if (!port) return rejected('no camera port');
    if (!target || !intent.owns.length) return rejected('an owned axis has no value');
    if (scene && EVERY_AXIS.some(a => !intent.owns.includes(a))) return rejected('a scene move owns every axis');
    if (scene?.kind === 'open' && intent.animation === 'instant') return rejected('an opening is an ease');
    const durationMs = intent.animation === 'instant' ? null : Math.max(0, intent.durationMs);
    const move: CameraMove = {
      source: intent.source,
      target,
      durationMs,
      byUser: intent.byUser === true,
      ...(intent.animation === 'ease' && intent.easing ? { easing: intent.easing } : {}),
      ...(intent.animation === 'ease' && intent.chain ? { chain: intent.chain } : {}),
      ...(scene ? { scene } : {}),
    };
    const stoppedBy: readonly CameraStopScope[] = !scene ? ['map', 'gesture'] : scene.kind === 'fit' ? ['scene'] : [];
    this.settlePending('superseded');
    let resolve!: (o: CameraOutcome) => void;
    const outcome = new Promise<CameraOutcome>(r => (resolve = r));
    let done = false;
    const entry = {
      stoppedBy,
      settle: (o: CameraOutcome) => {
        if (done) return;
        done = true;
        if (this.pending === entry) this.pending = null;
        resolve(o);
      },
    };
    this.pending = entry;
    // Outside the promise, so a scene move's exception reaches the caller.
    let ended: Promise<CameraOutcome>;
    try {
      ended = port.moveCamera(move);
    } catch (e) {
      entry.settle('rejected');
      if (scene) throw e;
      this.d.log?.(`[tpbus] camera: ${move.source} move failed`, e);
      return outcome;
    }
    ended.then(entry.settle, () => entry.settle('rejected'));
    return outcome;
  }

  /**
   * End a camera animation where it is (`CameraStopScope`): the map's (Back cancelling a route ease, the route screen closing), with a
   * route gesture's inertia (`gesture`), or a scene fit's tween (`scene`: leaving the route, a route sync cancelling its camera). A pending
   * request of that scope resolves `interrupted`.
   */
  stop(scope: CameraStopScope = 'map'): void {
    if (this.pending?.stoppedBy.includes(scope)) this.settlePending('interrupted');
    this.d.port()?.stopCamera(scope);
  }

  /**
   * Whether the map takes gestures (step 3.5d): on wherever the person may move the map (the plain map, a stop's settled peek or full
   * detent, the route screen), off while the stop sheet is between detents. Passed to the port every time, not remembered here: the GL
   * host skips a call that changes nothing, the native host re-sends its interaction policy on every call, and SceneController's
   * threshold is what keeps the calls to one per crossing, not one per frame. With no port it does nothing. Not a camera move: no request
   * is superseded or stopped.
   */
  interactive(on: boolean): void {
    this.d.port()?.setInteractive(on);
  }

  /**
   * The gesture policy while following a bus (step 3.5e): on when a ride starts, off when it ends. Passed to the port every time, not
   * remembered, as `interactive`; with no port it does nothing. Not a camera move.
   */
  rideGestures(on: boolean): void {
    this.d.port()?.setRideGestures(on);
  }

  /**
   * The sticky axes (step 3.5e): the one copy. Read-only and replaced on every change, so a snapshot (the follow view's suspend memo) is
   * this object as it is.
   */
  get sticky(): StickyAxes {
    return this.stickyAxes;
  }

  /** A gesture or an explicit recenter that the sticky axes keep (`CameraGesture`). The camera is not moved. */
  onGesture(g: CameraGesture): void {
    if (g.kind === 'recenter') {
      this.stickyAxes = { ...this.stickyAxes, followZoomOffset: 0 };
      return;
    }
    if (!g.from) return;
    const followZoomOffset = rideZoomOffset(RIDE.zoom + this.stickyAxes.followZoomOffset + g.camera.zoom - g.from.zoom);
    this.stickyAxes = { ...this.stickyAxes, followZoomOffset };
  }

  /**
   * Give the sticky axes back from a snapshot (a suspended ride resuming), or start afresh (`NO_STICKY`: a ride starting or ending). The
   * zoom is kept within the ride's range (a non-finite one is 0), as a gesture's is, so no path stores an offset the ride cannot frame.
   */
  restoreSticky(s: StickyAxes): void {
    const followZoomOffset = rideOffsetInRange(s.followZoomOffset);
    this.stickyAxes = followZoomOffset === s.followZoomOffset ? s : { ...s, followZoomOffset };
  }

  private settlePending(o: CameraOutcome) {
    const p = this.pending;
    this.pending = null;
    p?.settle(o);
  }
}

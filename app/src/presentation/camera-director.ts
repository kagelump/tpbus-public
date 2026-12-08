// The camera director (step 3.5b): the one place main.ts's own camera moves go through. A move is a `CameraIntent` that names the axes it
// owns; the director keeps only those (the axes an intent does not own are left as the camera has them, not filled from a snapshot), owns
// supersession, and hands one `CameraMove` to the map host's port (`CameraHostPort`): `ui/gl-camera-port.ts` over MapLibre,
// `NativeMapHost` over its camera driver. Pure: no DOM, no map SDK.
//
// Reduced motion is left to the backends, which already honour it with the requested duration: MapLibre zeroes a non-essential ease, and
// both native renderers make a command instant under `RenderProfile.motion = 'reduced'`.
//
// Transitional (docs/architecture/map-presentation.md#cameradirector-one-writer-of-camera-commands): targets are axes only, with the
// app's numeric pitch (`Camera`), not the contract's discrete tilt, so a move frames exactly as the direct call it replaced. The sheet's
// frames (SceneController), the route screen's eases, Smart Follow, the sticky axes and interactivity are not intents yet (3.5c–3.5f).
import type { Camera } from '../core/scene';
import type { CameraAxis, CameraOutcome } from '../renderer-api';

export type { CameraAxis, CameraOutcome };

/** Every axis: an intent that places the whole camera (a stop opened off screen, ◎, the launch view). `tilt` is the pitch. */
export const EVERY_AXIS: readonly CameraAxis[] = ['center', 'zoom', 'bearing', 'tilt'];

/** Who asked for a move (diagnostics and tests; the hosts send every move as the selection's, as before). */
export type CameraIntentSource = 'selection' | 'reveal' | 'recenter' | 'launch' | 'heading' | 'compass';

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
}

/** What a map host gives the director. Both hosts implement it: ui/gl-camera-port.ts (MapLibre) and NativeMapHost (its CameraDriver). */
export interface CameraHostPort {
  /**
   * Run the move. Resolves with the move's own end, as well as the host can tell; never rejects. The port need not resolve a move that a
   * later one replaced (a chain link carried on, a waiting target dropped): the director has already settled it as superseded.
   */
  moveCamera(move: CameraMove): Promise<CameraOutcome>;
  /** End any camera animation where it is. */
  stopCamera(): void;
}

const AXIS_KEYS: Record<CameraAxis, keyof Camera> = { center: 'center', zoom: 'zoom', bearing: 'bearing', tilt: 'pitch' };

/** The owned axes of `target`, or null when an owned axis has no value. */
export function ownedTarget(owns: readonly CameraAxis[], target: Partial<Camera>): Partial<Camera> | null {
  const out: Partial<Camera> = {};
  for (const axis of owns) {
    const key = AXIS_KEYS[axis];
    const v = target[key];
    if (v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return null;
    if (key === 'center') {
      const c = v as Camera['center'];
      if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
      out.center = [c[0], c[1]];
    } else out[key as 'zoom' | 'pitch' | 'bearing'] = v as number;
  }
  return out;
}

export interface CameraDirectorDeps {
  /** The map host's port, or null before there is one (the request is rejected). */
  port(): CameraHostPort | null;
}

export class CameraDirector {
  /** The latest request still waiting for its outcome: a newer request supersedes it, `stop` interrupts it. */
  private pending: { settle: (o: CameraOutcome) => void } | null = null;

  constructor(private readonly d: CameraDirectorDeps) {}

  /**
   * Move the camera. Resolves once: with the port's outcome, or `superseded` when a newer request came first (a chained ease carries on
   * from it), `interrupted` when `stop` came first, `rejected` with no port or an owned axis without a value. Never rejects.
   */
  request(intent: CameraIntent): Promise<CameraOutcome> {
    const port = this.d.port();
    const target = ownedTarget(intent.owns, intent.target);
    if (!port || !target || !intent.owns.length) return Promise.resolve('rejected');
    const durationMs = intent.animation === 'instant' ? null : Math.max(0, intent.durationMs);
    const move: CameraMove = {
      source: intent.source,
      target,
      durationMs,
      byUser: intent.byUser === true,
      ...(intent.animation === 'ease' && intent.easing ? { easing: intent.easing } : {}),
      ...(intent.animation === 'ease' && intent.chain ? { chain: intent.chain } : {}),
    };
    this.settlePending('superseded');
    return new Promise<CameraOutcome>(resolve => {
      let done = false;
      const entry = {
        settle: (o: CameraOutcome) => {
          if (done) return;
          done = true;
          if (this.pending === entry) this.pending = null;
          resolve(o);
        },
      };
      this.pending = entry;
      let ended: Promise<CameraOutcome>;
      try {
        ended = port.moveCamera(move);
      } catch {
        entry.settle('rejected');
        return;
      }
      ended.then(entry.settle, () => entry.settle('rejected'));
    });
  }

  /** End any camera animation where it is (Back cancelling a route ease, the route screen closing). */
  stop(): void {
    this.settlePending('interrupted');
    this.d.port()?.stopCamera();
  }

  private settlePending(o: CameraOutcome) {
    const p = this.pending;
    this.pending = null;
    p?.settle(o);
  }
}

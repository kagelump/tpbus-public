// The camera half of the native map host (step 3.2c), moved out of the native map host (renderer-host/renderer-map-host.ts) as it was: scene frames to camera
// commands (sent only when the camera or its band changed, never while a gesture owns the camera), one animated command at a time with
// the latest frame deferred behind it, chained eases (GL JS's `easeId`), Smart Follow fits, and what a gesture or a lost renderer
// clears. The host keeps the framing insets and the viewport (it measures the page); the presenter runs the commands.
import { CAMERA_MS } from '../core/spring';
import type { CameraAxes, CameraOutcome, FitConstraints, FitTarget, Insets } from '../renderer-api';
import type { Camera, SceneFrame } from '../core/scene';
import type { ScenePresenter } from './scene-presenter';
import { TILTED_PITCH_DEG } from '../core/fit';

export function toCamera(axes: CameraAxes): Camera {
  return {
    center: [axes.center[0], axes.center[1]],
    zoom: axes.zoom,
    pitch: axes.tilt === 'tilted' ? TILTED_PITCH_DEG : 0,
    bearing: axes.bearingDeg,
  };
}

export function toAxes(c: Camera): CameraAxes {
  return {
    center: [c.center[0], c.center[1]],
    zoom: c.zoom,
    bearingDeg: c.bearing ?? 0,
    tilt: (c.pitch ?? 0) > 15 ? 'tilted' : 'flat',
  };
}

export function sameInsets(a: Insets, b: Insets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

function sameAxes(a: CameraAxes, b: CameraAxes): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) < 1e-9 &&
    Math.abs(a.center[1] - b.center[1]) < 1e-9 &&
    Math.abs(a.zoom - b.zoom) < 1e-6 &&
    Math.abs(a.bearingDeg - b.bearingDeg) < 1e-6 &&
    a.tilt === b.tilt
  );
}

/** Where the map stands before the first checkpoint (Taipei City Hall area). */
const FALLBACK_AXES: CameraAxes = { center: [121.5487, 25.0335], zoom: 15, bearingDeg: 0, tilt: 'flat' };

/** The presenter's camera commands the driver uses. */
export type CameraPresenter = Pick<
  ScenePresenter,
  'moveCamera' | 'fitCamera' | 'cancelActiveCamera' | 'currentCamera' | 'continuousCamera'
>;

export interface CameraDriverDeps {
  /** The presenter, once the renderer is up (null before). */
  presenter(): CameraPresenter | null;
  /** The framing insets the host last set, and setting them (the host sends the viewport when they change). */
  insets(): Insets;
  setInsets(insets: Insets): void;
  /** A monotonic clock (performance.now): when a chained ease gives up on a command whose end never arrives. */
  now(): number;
}

/** How many ends with no one waiting are kept (an end inside the send is claimed at once; the rest are scene frames' and fits'). */
const MAX_UNCLAIMED_ENDS = 8;

/** A chained ease in flight, and the latest target waiting behind it. */
interface EaseChain {
  until: number;
  next: Partial<Camera> | null;
  nextMs: number;
  nextEnd?: (outcome: CameraOutcome) => void;
}

export class CameraDriver {
  /** A gesture owns the camera: scene frames move only the insets. */
  gestureActive = false;
  /** The camera last commanded through apply/animateCamera (null after a gesture or a fit: the next frame is sent). */
  private lastSent: CameraAxes | null = null;
  private commandEnds = new Map<string, (outcome: CameraOutcome) => void>();
  /** The latest ends that came with no one waiting, a few: an end the renderer reports inside the send, before `whenEnded` can wait. */
  private unclaimedEnds = new Map<string, CameraOutcome>();
  private easeChains = new Map<string, EaseChain>();
  /** The animated command in flight (transition or Smart Follow fit), and the latest scene frame waiting for it. */
  private animating: string | null = null;
  private deferredFrame: SceneFrame | null = null;

  constructor(private d: CameraDriverDeps) {}

  /** A gesture or an animated command is moving the camera (read by responsiveness telemetry). */
  get moving(): boolean {
    return this.gestureActive || this.animating !== null;
  }

  camera(): Camera {
    return toCamera(this.d.presenter()?.currentCamera ?? FALLBACK_AXES);
  }

  /** A gesture took the camera: an interrupted animation's waiting frame is stale, and the next frame is sent. */
  gestureStarted(): void {
    this.gestureActive = true;
    this.lastSent = null;
    this.deferredFrame = null;
  }

  gestureEnded(): void {
    this.gestureActive = false;
  }

  /** The renderer reported a command's end. */
  commandEnded(id: string, outcome: CameraOutcome = 'completed'): void {
    const end = this.commandEnds.get(id);
    this.commandEnds.delete(id);
    if (end) {
      end(outcome);
      return;
    }
    this.unclaimedEnds.set(id, outcome);
    if (this.unclaimedEnds.size > MAX_UNCLAIMED_ENDS) this.unclaimedEnds.delete(this.unclaimedEnds.keys().next().value!);
  }

  /**
   * The outcome of a command sent with `jumpTo` or `easeTo` (the camera director's moves, step 3.5b): the renderer's terminal event, or
   * `interrupted` when the renderer is replaced or the host disposed first. Undefined `id` (no renderer yet): `rejected`. Call it right
   * after the send: an end reported inside the send is kept (`unclaimedEnds`) for it.
   */
  whenEnded(id: string | undefined): Promise<CameraOutcome> {
    if (!id) return Promise.resolve('rejected');
    return new Promise(resolve => this.onCommandEnd(id, resolve));
  }

  /** Run `end` when command `id` ends: now, if its end came inside the send. */
  private onCommandEnd(id: string, end: (outcome: CameraOutcome) => void): void {
    const early = this.unclaimedEnds.get(id);
    if (early === undefined) {
      this.commandEnds.set(id, end);
      return;
    }
    this.unclaimedEnds.delete(id);
    end(early);
  }

  /** The host is disposed: no command will end, so end every one now (nothing waits on a dead renderer). */
  dispose(): void {
    this.rendererReplaced();
    this.unclaimedEnds.clear();
  }

  /** The renderer was replaced: its commands will never end, so end them now; a chained ease's waiting target was for its camera. */
  rendererReplaced(): void {
    this.lastSent = null;
    this.animating = null;
    this.deferredFrame = null;
    this.endChains();
    for (const end of this.commandEnds.values()) end('interrupted');
    this.commandEnds.clear();
  }

  /** End every chained ease (MapLibre's `stop` ends an `easeId` chain too): the targets waiting behind them are never sent. */
  private endChains(): void {
    const waiting = [...this.easeChains.values()];
    this.easeChains.clear();
    for (const chain of waiting) chain.nextEnd?.('interrupted');
  }

  /** A partial camera's axes, each axis it leaves out the current one. */
  private axesFrom(c: Partial<Camera>): CameraAxes {
    const cur = this.camera();
    return toAxes({
      center: c.center ?? cur.center,
      zoom: c.zoom ?? cur.zoom,
      pitch: c.pitch ?? cur.pitch,
      bearing: c.bearing ?? cur.bearing,
    });
  }

  jumpTo(c: Partial<Camera>): string | undefined {
    this.lastSent = null;
    return this.d.presenter()?.moveCamera(this.axesFrom(c), { source: 'selection', durationMs: 0, framingInsets: this.d.insets() });
  }

  easeTo(c: Partial<Camera>, durationMs: number = CAMERA_MS.standard): string | undefined {
    this.lastSent = null;
    return this.d.presenter()?.moveCamera(this.axesFrom(c), { source: 'selection', durationMs, framingInsets: this.d.insets() });
  }

  /**
   * GL JS's `easeId`: eases sharing an id carry on one another instead of each starting its own animation. A compass reports every couple
   * of degrees, many times a second.
   *
   * A renderer that carries on its camera's movement (`continuousCamera`: GL JS) gets each link at once, as a continuing command: the
   * camera's movement is retargeted, never stopped, so the turn is one continuous movement. Each link ends `superseded` when the next
   * one arrives.
   *
   * Otherwise (native), sent one by one, each was a separate animated native command that cancelled the last, so the map re-planned its
   * camera continuously and the bridge queued behind them. There one ease runs at a time and, when it ends, the latest target waiting
   * behind it is sent (earlier ones are dropped).
   *
   * The chain carries on only from an ease that completed: one interrupted (a gesture, `stopCamera`) or rejected ends the chain, and the
   * target waiting behind it is dropped, as MapLibre's `stop` ends an `easeId` chain.
   *
   * `onEnd` (the camera director's outcome): the ease's own end once its command ends, `interrupted` when the chain ends before it is
   * sent, `rejected` with no renderer. A waiting target replaced by a later one is dropped without a word (the director has already
   * superseded it).
   */
  easeChained(key: string, c: Partial<Camera>, durationMs: number, onEnd?: (outcome: CameraOutcome) => void): void {
    const presenter = this.d.presenter();
    if (presenter?.continuousCamera) {
      this.lastSent = null;
      const id = presenter.moveCamera(this.axesFrom(c), {
        source: 'selection',
        durationMs,
        framingInsets: this.d.insets(),
        continues: true,
      });
      void this.whenEnded(id).then(outcome => onEnd?.(outcome));
      return;
    }
    const chain = this.easeChains.get(key);
    // A command whose end never arrives (renderer restarted) must not hold the chain: give up on it after its duration plus a margin.
    if (chain && this.d.now() < chain.until) {
      chain.next = { ...chain.next, ...c };
      chain.nextMs = durationMs;
      chain.nextEnd = onEnd;
      return;
    }
    const id = this.easeTo(c, durationMs);
    if (!id) {
      onEnd?.('rejected');
      return;
    }
    const entry: EaseChain = { until: this.d.now() + durationMs + 500, next: null, nextMs: durationMs };
    this.easeChains.set(key, entry);
    this.onCommandEnd(id, outcome => {
      onEnd?.(outcome);
      if (this.easeChains.get(key) !== entry) return;
      this.easeChains.delete(key);
      if (!entry.next) return;
      if (outcome === 'completed') this.easeChained(key, entry.next, entry.nextMs, entry.nextEnd);
      else entry.nextEnd?.('interrupted');
    });
  }

  stopCamera(): void {
    this.endChains();
    this.d.presenter()?.cancelActiveCamera();
    // The camera stopped wherever the animation had got to, not at its target: the next frame must be sent even if it equals that target
    // (closing a stop on a slow phone cancelled the close's ease part-way and left the map tilted).
    this.lastSent = null;
  }

  /**
   * A scene frame from SceneController: framing insets and, when it differs from the last camera sent, one instant camera command.
   * Repeated frames for an unchanged camera send nothing; while a gesture owns the camera only the insets follow (review P1: no
   * per-frame camera stream overwriting gesture-owned axes). Transitions arrive through `animateCamera` as one animated command.
   */
  apply(frame: SceneFrame): void {
    if (this.gestureActive) {
      this.d.setInsets(this.frameInsets(frame));
      return;
    }
    // An animated command (a transition or a Smart Follow fit) owns the camera until it ends: the latest frame waits for it.
    if (this.animating) {
      this.deferredFrame = frame;
      return;
    }
    const insets = this.frameInsets(frame);
    const insetsChanged = !sameInsets(insets, this.d.insets());
    this.d.setInsets(insets);
    const axes = toAxes(frame.camera);
    // A new band (the sheet moved) re-frames the same camera into it; an unchanged camera and band sends nothing.
    if (!insetsChanged && this.lastSent && sameAxes(this.lastSent, axes)) return;
    this.lastSent = axes;
    this.d.presenter()?.moveCamera(axes, { source: 'selection', durationMs: 0, framingInsets: insets });
  }

  /**
   * Track an animated command: frames arriving meanwhile are deferred. When it ends, a transition applies the latest frame (its camera is
   * the transition's target or newer); a Smart Follow fit keeps the fitted camera and takes only the frame's band (`keepCamera`), since
   * frames deferred during a fit still carry the camera from before it.
   */
  private beginAnimation(id: string, onEnd: (outcome: CameraOutcome) => void, keepCamera = false): void {
    this.animating = id;
    // onCommandEnd, not commandEnds.set: an end the renderer reported inside the send ends the animation now, not never.
    this.onCommandEnd(id, outcome => {
      if (this.animating === id) this.animating = null;
      onEnd(outcome);
      const deferred = this.deferredFrame;
      this.deferredFrame = null;
      if (!deferred || this.animating) return;
      if (!keepCamera) {
        this.apply(deferred);
        return;
      }
      const insets = this.frameInsets(deferred);
      const presenter = this.d.presenter();
      if (sameInsets(insets, this.d.insets()) || !presenter) return;
      this.d.setInsets(insets);
      this.lastSent = presenter.currentCamera;
      presenter.moveCamera(presenter.currentCamera, { source: 'smartFollow', durationMs: 0, framingInsets: insets });
    });
  }

  /**
   * One interruptible native camera command for a whole SceneController transition (see CameraAnimator). `onEnd` gets the command's
   * outcome, `rejected` with no renderer.
   */
  animateCamera(frame: SceneFrame, ms: number, onEnd: (outcome: CameraOutcome) => void): void {
    const insets = this.frameInsets(frame);
    const axes = toAxes(frame.camera);
    this.lastSent = axes;
    this.deferredFrame = null;
    // The command first: it animates the band with the camera. The viewport carrying the new band follows it, so a renderer that applies
    // a viewport's insets at once (iOS contentInset) does not re-frame the map before the animation starts (an instant jump on close).
    const id = this.d.presenter()?.moveCamera(axes, { source: 'selection', durationMs: ms, framingInsets: insets });
    this.d.setInsets(insets);
    if (id) this.beginAnimation(id, onEnd);
    else onEnd('rejected');
  }

  /**
   * Smart Follow: one native fit of a ride leg (review P1: no JS projection, no per-step camera). `points` are required in the band.
   * Returns the command ID; the native camera animates and reports its checkpoint (with the ride framing watches) when it ends.
   */
  fitRide(
    points: readonly (readonly [number, number])[],
    opts: {
      bearingDeg: number;
      tilted: boolean;
      zoomRange: { min: number; max: number };
      marginPt: number;
      durationMs: number;
      /** Points kept in view too when they fit with `points` in the zoom range; the renderer sheds them otherwise. */
      preferred?: readonly (readonly [number, number])[];
    },
    onEnd?: (camera: Camera) => void,
  ): string | null {
    const presenter = this.d.presenter();
    if (!presenter || points.length === 0) return null;
    this.lastSent = null;
    const constraints: FitConstraints = {
      mutableAxes: ['center', 'zoom', 'bearing', 'tilt'],
      preferredZoom: opts.zoomRange.max,
      zoomRange: opts.zoomRange,
      bearingDeg: opts.bearingDeg,
      tilt: opts.tilted ? 'tilted' : 'flat',
      marginPt: opts.marginPt,
    };
    const targets: FitTarget[] = [{ points, priority: 'required' }];
    if (opts.preferred?.length) targets.push({ points: opts.preferred, priority: 'preferred' });
    const id = presenter.fitCamera(targets, constraints, {
      source: 'smartFollow',
      durationMs: opts.durationMs,
      framingInsets: this.d.insets(),
    });
    this.deferredFrame = null;
    this.beginAnimation(
      id,
      () => {
        // The fitted camera is now the commanded one: an identical scene frame afterwards sends nothing.
        this.lastSent = this.d.presenter()?.currentCamera ?? null;
        onEnd?.(this.camera());
      },
      true,
    );
    return id;
  }

  /** A frame's band, rounded, each side the current one where the frame leaves it out. */
  private frameInsets(frame: SceneFrame): Insets {
    const cur = this.d.insets();
    return {
      top: Math.round(frame.paddingTop ?? cur.top),
      right: Math.round(frame.paddingRight ?? cur.right),
      bottom: Math.round(frame.paddingBottom ?? cur.bottom),
      left: Math.round(frame.paddingLeft ?? cur.left),
    };
  }
}

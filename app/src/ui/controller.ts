import { sceneAt, HANDLE_PX, type Camera, type SceneFrame } from '../core/scene';
import {
  drawerHeight,
  drawerProgress,
  drawerTarget,
  INITIAL_SHEET,
  type DrawerSizes,
  type DrawerStop,
  type SheetGeometry,
} from '../core/drawer';
export type { SheetGeometry } from '../core/drawer';
import { framing, type FramingMode, type RouteBand } from '../core/framing';
import type { Detent } from '../core/navigation';
import { routeGestureOwner } from '../core/route-sync';
import { nowMs, tlog, perfOn, renderStatsTake } from '../perf';
import { SCENE_ANCHOR_MS, SCENE_OPEN_MS, type CameraOutcome } from '../presentation/camera-director';
import type { SceneAnimator } from './scene-camera-port';

/** Drag profiling: per-gesture frame stats, plus one line for every frame slower than SLOW_MS. Logs only when perf is on. */
const SLOW_MS = 12;
const prof = {
  on: false,
  lastInput: 0,
  lastRender: 0,
  n: 0,
  slow: 0,
  scene: 0,
  apply: 0,
  frame: 0,
  total: 0,
  maxTotal: 0,
  maxApply: 0,
  maxFrame: 0,
  maxGap: 0,
  maxLag: 0,
  inputs: 0,
  handler: 0,
  maxHandler: 0,
};
const profReset = () => {
  Object.assign(prof, {
    lastRender: 0,
    n: 0,
    slow: 0,
    scene: 0,
    apply: 0,
    frame: 0,
    total: 0,
    maxTotal: 0,
    maxApply: 0,
    maxFrame: 0,
    maxGap: 0,
    maxLag: 0,
    inputs: 0,
    handler: 0,
    maxHandler: 0,
  });
};
const profSummary = (why: string) => {
  if (!prof.on || !prof.n) return;
  const r = (v: number) => Math.round(v * 10) / 10,
    a = (v: number) => r(v / prof.n);
  const m = renderStatsTake(),
    mr = (v: number) => Math.round(v * 10) / 10;
  tlog(`DRAG ${why} summary`, undefined, {
    mapRenders: m.n,
    avgRenderCpu: mr(m.cpu / Math.max(1, m.n)),
    maxRenderCpu: mr(m.maxCpu),
    maxRenderGap: mr(m.maxGap),
    frames: prof.n,
    slow: prof.slow,
    inputs: prof.inputs,
    avgTotal: a(prof.total),
    maxTotal: r(prof.maxTotal),
    avgScene: a(prof.scene),
    avgApply: a(prof.apply),
    maxApply: r(prof.maxApply),
    avgOnFrame: a(prof.frame),
    maxOnFrame: r(prof.maxFrame),
    maxFrameGap: r(prof.maxGap),
    maxInputToRender: r(prof.maxLag),
    avgHandler: r(prof.handler / Math.max(1, prof.inputs)),
    maxHandler: r(prof.maxHandler),
  });
};

/** Owns p, the anchor and the captured free camera; renders at most once per animation frame. */
/**
 * A map that animates a camera transition itself (the native renderer): given the transition's final scene frame and duration, it runs
 * one interruptible camera command and calls `onEnd` when it ends, instead of the controller stepping the camera every animation frame.
 */
export interface CameraAnimator {
  /** `onEnd` gets the command's outcome (`rejected` with no renderer). */
  animateCamera(frame: SceneFrame, ms: number, onEnd: (outcome: CameraOutcome) => void): void;
  stopCamera(): void;
}

/**
 * What the controller uses of the map host (its Deps): `MapAdapter` on gl-legacy, `RendererMapHost` on native and gl. The optional members are the
 * native host's: it measures the page while the sheet moves (`sheetMotion`), and animates a whole transition itself (`CameraAnimator`).
 */
export interface SceneMapHost extends Partial<CameraAnimator> {
  /** Show one scene frame now: the camera in the frame's band, and its channels. */
  apply(frame: SceneFrame): void;
  /** The live camera. */
  camera(): Camera;
  setRouteMode(on: boolean): void;
  /** Hold the chevron march while the sheet moves. */
  setMarchPaused(paused: boolean): void;
  readonly buses?: { setObscured(on: boolean): void } | null;
  sheetMotion?(moving: boolean, maxSheetPx?: number): void;
}

/**
 * Where the controller says whether the map takes gestures (step 3.5d): the camera director (`interactive`), which hands it to the map
 * host's port. Not the host itself: main.ts and features/ never switch the map's gestures directly (lint).
 */
export interface MapInteractivity {
  interactive(on: boolean): void;
}

/** Whether two scene frames put the same camera in the same band (main and full drawers frame the map alike). */
const sameFraming = (a: SceneFrame, b: SceneFrame): boolean =>
  a.camera.center[0] === b.camera.center[0] &&
  a.camera.center[1] === b.camera.center[1] &&
  a.camera.zoom === b.camera.zoom &&
  a.camera.pitch === b.camera.pitch &&
  a.camera.bearing === b.camera.bearing &&
  a.paddingTop === b.paddingTop &&
  a.paddingBottom === b.paddingBottom &&
  a.paddingLeft === b.paddingLeft &&
  a.paddingRight === b.paddingRight;

/** The drawer stop whose map framing a sheet position takes (the map holds one framing per detent). */
const detentFor = (p: number): DrawerStop => (p <= -0.995 ? -1 : p >= 0.995 ? 1 : 0);

/** Where that geometry lives: the page passes shell/layout's (step 1.7b), so the controller and the layout share one copy. */
export interface SheetGeometryCell {
  get(): Readonly<SheetGeometry>;
  set(next: SheetGeometry): void;
}
/** A controller's own geometry, for one made without a layout (tests). */
export function geometryCell(initial: Readonly<SheetGeometry> = INITIAL_SHEET): SheetGeometryCell {
  let g: Readonly<SheetGeometry> = { ...initial };
  return { get: () => g, set: next => void (g = next) };
}

type CameraEnd = (outcome: CameraOutcome) => void;

/**
 * The sheet and the open place's scene: `p`, the stop (`stop`) and peek (`free`) cameras, and the frame each sheet position shows. It is
 * also the camera director's animator for the place's camera (`SceneAnimator`, through ui/scene-camera-port): main.ts and the features
 * ask the director for a route fit, a stop anchor or a place opening, never the controller (step 3.5c).
 */
export class SceneController implements SceneAnimator {
  p = 1;
  private mapDetent: DrawerStop = 1;
  stop: Camera = { center: [121.5, 25.03], zoom: 18.5, pitch: 60, bearing: -21 };
  free: Camera | null = null;
  // The geometry, read and written through its cell (shell/layout's in the page).
  get sheetPx(): number {
    return this.geometry.get().sheetPx;
  }
  set sheetPx(v: number) {
    this.geometry.set({ ...this.geometry.get(), sheetPx: v });
  }
  get peekPx(): number {
    return this.geometry.get().peekPx;
  }
  set peekPx(v: number) {
    this.geometry.set({ ...this.geometry.get(), peekPx: v });
  }
  get fullPx(): number {
    return this.geometry.get().fullPx;
  }
  set fullPx(v: number) {
    this.geometry.set({ ...this.geometry.get(), fullPx: v });
  }
  get topPx(): number {
    return this.geometry.get().topPx;
  }
  set topPx(v: number) {
    this.geometry.set({ ...this.geometry.get(), topPx: v });
  }
  get padRight(): number {
    return this.geometry.get().padRight;
  }
  set padRight(v: number) {
    this.geometry.set({ ...this.geometry.get(), padRight: v });
  }
  hasPlace = false;
  /** True while a sheet drag is in progress (set by bindSheet). */
  dragging = false;
  /**
   * Stop view has no peek of its own (docs/stop-sheet-peek-design.md): a release toward it is handed here instead, and main.ts closes the
   * stop into the zero-state sheet. Returns true when it took the release. Null (route view, the plain map): the sheet settles to peek.
   */
  onReleaseToPeek: (() => boolean) | null = null;
  /** Where the sheet was when the drag began: a fling from full stops at mid, only a drag from mid or lower closes. */
  private dragFromP = 0;
  /** A sheet drag started/ended. Starting holds the chevron march; the settle that follows a release resumes it when it finishes. */
  setDragging(v: boolean) {
    if (v && !this.dragging) this.dragFromP = this.p;
    this.dragging = v;
    if (v) this.a.setMarchPaused(true);
    // A drag can take the sheet anywhere up to full; the release settles it (and reports its own motion).
    if (v) this.sheetMotion(true, this.fullPx);
    else if (!this.settling) this.sheetMotion(false);
  }
  /** Tell an adapter that measures the page (native: touch areas) that the sheet moves or rests (RendererMapHost.sheetMotion). */
  private sheetMotion(moving: boolean, maxSheetPx = 0) {
    this.a.sheetMotion?.(moving, maxSheetPx);
  }
  private routePad: RouteBand | null = null;
  private pending = false;
  private anim = 0;
  private settling = false;
  private anchorAnim = 0;
  private cameraAnim = 0;
  /** Token of the latest one-shot native transition; a stale completion must not clear a newer one's `cameraMoving`. */
  private nativeAnim = 0;
  /** The running camera move's end (a fit's tween, or any native transition), and the GL stop-anchor tween's. */
  private cameraEnd: CameraEnd | null = null;
  private anchorEnd: CameraEnd | null = null;
  private endCamera(outcome: CameraOutcome) {
    const end = this.cameraEnd;
    this.cameraEnd = null;
    end?.(outcome);
  }
  private endAnchor(outcome: CameraOutcome) {
    const end = this.anchorEnd;
    this.anchorEnd = null;
    end?.(outcome);
  }
  private cameraMoving = false;
  private threshold = true;
  onFrame: (f: SceneFrame, p: number) => void = () => {};
  readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  constructor(
    private a: SceneMapHost,
    private readonly geometry: SheetGeometryCell = geometryCell(),
    /** Whether the map takes gestures: the camera director (main.ts). */
    private readonly interactivity: MapInteractivity,
  ) {}
  /** The adapter's own camera animation, when it has one (native): transitions become one command, not per-frame jumps. */
  private get animator(): CameraAnimator | null {
    const a = this.a;
    return typeof a.animateCamera === 'function' && typeof a.stopCamera === 'function' ? (a as CameraAnimator) : null;
  }
  /**
   * Hand a whole transition to a native animator: final state now, one command, `cameraMoving` until it ends. `end` gets its outcome; it
   * replaces the running one's, which ends `interrupted`.
   */
  private animateNatively(ms: number, end?: CameraEnd): boolean {
    const animator = this.animator;
    if (!animator || this.reduced || ms <= 0) return false;
    if (!this.hasPlace) {
      end?.('completed'); // nothing shows the scene camera: it is in place
      return true;
    }
    const token = ++this.nativeAnim;
    this.endCamera('interrupted');
    this.cameraEnd = end ?? null;
    this.cameraMoving = true;
    animator.animateCamera(this.sceneFrame(), ms, outcome => {
      if (token !== this.nativeAnim) return;
      this.cameraMoving = false;
      this.endCamera(outcome);
    });
    return true;
  }
  setP(v: number) {
    this.p = Math.max(-1, Math.min(1, v));
    if (!this.dragging && !this.settling) this.mapDetent = detentFor(v);
    this.schedule();
  }
  schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      if (!this.pending) return; // a settle step rendered this state in its own frame already
      this.pending = false;
      this.render();
    });
  }
  /** Render inside the animation frame that computed `p` (a settle step), so the frame shows this step and not the one before it. */
  private renderFrame() {
    this.pending = false;
    this.render();
  }
  /** Route mode's exact map band (shell/layout's `routeBand`). The same numbers feed the fit; the live drawer height supplies the bottom. */
  setRoutePadding(pad: RouteBand | null) {
    if (!!pad !== !!this.routePad) {
      this.a.setRouteMode(!!pad);
      // The route screen takes gestures at every sheet position: on at once on entering it, on both hosts, whatever the stop sheet set.
      if (pad) {
        this.threshold = true;
        this.interactivity.interactive(true);
      }
    }
    this.routePad = pad;
  }
  /**
   * The follow-a-bus view (route mode only): while set, it alone moves the camera, and `top()` gives the top padding that puts the
   * followed bus low in the map band (read each frame: it eases during the entry flight). Route-mode camera eases started meanwhile are
   * ignored; the ride eases back to the route camera itself.
   */
  ride: { top: () => number } | null = null;
  /** Route mode's own top padding (the band under the top chrome). */
  get routePadTop(): number {
    return this.routePad?.top ?? 0;
  }
  /** Take a camera the map reached by itself (a native Smart Follow fit) as the scene's camera, without re-applying it. */
  adoptCamera(camera: Camera) {
    this.stop = { ...camera, center: [camera.center[0], camera.center[1]] };
    if (this.hasPlace) this.free = { ...this.stop, center: [camera.center[0], camera.center[1]] };
  }
  /** Ride step: show this camera now, through the same path as every scene frame (so the adapter never mistakes it for the user's). */
  showRideCamera(camera: Camera) {
    cancelAnimationFrame(this.cameraAnim);
    this.cameraMoving = false;
    this.endCamera('interrupted');
    this.stop = { ...camera, center: [camera.center[0], camera.center[1]] };
    if (this.hasPlace) this.free = { ...this.stop, center: [camera.center[0], camera.center[1]] };
    this.renderCameraOnly();
  }
  /**
   * The frame's mode for the framing insets: the stop sheet, else the route band, else the ride's. `rideTop`: the ride band's top, read
   * once by a caller that compares two frames (follow's `bandTop` ends the entry flight on the read that finds it over).
   */
  private framingMode(rideTop?: number): FramingMode {
    const detent = this.mapDetent;
    if (!this.routePad) return { kind: 'stop', detent };
    return this.ride ? { kind: 'ride', detent, rideTop: rideTop ?? this.ride.top() } : { kind: 'route', detent };
  }
  /** `f` with the framing insets (core/framing) for `mode` over the stored geometry and route band. */
  private framed(f: SceneFrame, mode: FramingMode): SceneFrame {
    const pad = framing(mode, { sheet: this.geometry.get(), route: this.routePad });
    return { ...f, paddingTop: pad.top, paddingBottom: pad.bottom, paddingLeft: pad.left, paddingRight: pad.right };
  }
  private sceneFrame(rideTop?: number): SceneFrame {
    // sceneAt gives the camera and channels; the insets are framing's (sceneAt's own are the stop sheet's: the same stopPadding).
    const f = this.framed(
      sceneAt(this.mapDetent, this.sheetPx, this.stop, this.free, this.topPx, this.peekPx, this.padRight),
      this.framingMode(rideTop),
    );
    if (!this.routePad) return f;
    return { ...f, channels: { ...f.channels, stylized: 0, markers: 0.65 } };
  }
  render(applyCamera = true) {
    // With no selected place the scene is the plain map: the free camera is the truth, nothing is driven.
    if (!this.hasPlace) return;
    const t0 = nowMs();
    const f = this.sceneFrame();
    const t1 = nowMs();
    if (applyCamera && !this.dragging && !this.settling) this.a.apply(f);
    const t2 = nowMs();
    const interactive = this.routePad !== null || this.p > 0.98 || this.p < 0.02;
    if (interactive !== this.threshold) {
      this.threshold = interactive;
      this.interactivity.interactive(interactive);
    }
    const t3 = nowMs();
    // Only a full stop sheet covers the whole map. A full route sheet always leaves map showing: a band above it in portrait
    // (routeFullPx keeps the map controls clear), a column beside the landscape side sheet. On iOS an obscured map is hidden outright, so
    // marking the route sheet as covering turned that band black.
    this.a.buses?.setObscured(this.p <= -0.9 && !this.routePad);
    this.onFrame(f, this.p);
    const t4 = nowMs();
    if (prof.on) {
      const total = t4 - t0,
        gap = prof.lastRender ? t0 - prof.lastRender : 0,
        lag = prof.lastInput ? t0 - prof.lastInput : 0;
      prof.n++;
      prof.scene += t1 - t0;
      prof.apply += t2 - t1;
      prof.frame += t4 - t3;
      prof.total += total;
      prof.maxTotal = Math.max(prof.maxTotal, total);
      prof.maxApply = Math.max(prof.maxApply, t2 - t1);
      prof.maxFrame = Math.max(prof.maxFrame, t4 - t3);
      prof.maxGap = Math.max(prof.maxGap, gap);
      prof.maxLag = Math.max(prof.maxLag, lag);
      prof.lastRender = t0;
      if (total >= SLOW_MS || gap >= 34) {
        prof.slow++;
        tlog('DRAG slow frame', undefined, {
          total: Math.round(total * 10) / 10,
          scene: Math.round((t1 - t0) * 10) / 10,
          apply: Math.round((t2 - t1) * 10) / 10,
          interactiveToggle: Math.round((t3 - t2) * 10) / 10,
          onFrame: Math.round((t4 - t3) * 10) / 10,
          gapSincePrev: Math.round(gap),
          inputToRender: Math.round(lag),
          p: Math.round(this.p * 100) / 100,
        });
      }
    }
  }
  cancel() {
    cancelAnimationFrame(this.anim);
    if (this.settling && !this.dragging) this.sheetMotion(false);
    this.settling = false;
  }
  isSettling() {
    return this.settling;
  }
  /** Cancel only a route camera ease (the camera director's `stop('scene')`). */
  cancelCameraAnimation() {
    cancelAnimationFrame(this.cameraAnim);
    if (this.cameraMoving && this.animator) {
      this.nativeAnim++;
      this.animator.stopCamera();
    }
    this.cameraMoving = false;
    this.endCamera('interrupted');
  }
  /** True while a route camera ease owns the map. */
  isCameraMoving() {
    return this.cameraMoving;
  }
  /** Move only the map camera for a tween; do not run the sheet-frame side effects on every animation frame. */
  private renderCameraOnly() {
    if (!this.hasPlace) return;
    this.a.apply(this.sceneFrame());
  }
  /** Cancel both the drawer settle and a camera target tween before a destination change. */
  cancelMotion() {
    this.cancel();
    this.cancelAnchor();
    this.cancelCameraAnimation();
  }
  private cancelAnchor() {
    cancelAnimationFrame(this.anchorAnim);
    this.endAnchor('interrupted');
  }
  /** Interruption-safe settle; a new drag or settle cancels the previous one. */
  settle(target: DrawerStop, ms = 260) {
    this.cancel();
    const from = this.p;
    if (this.reduced || from === target) {
      this.setP(target);
      this.a.setMarchPaused(this.dragging);
      return;
    }
    this.settling = true;
    this.sheetMotion(true, Math.max(drawerHeight(from, this.sizes()), drawerHeight(target, this.sizes())));
    this.a.setMarchPaused(true); // the chevron march redraws its canvas overlay every 50 ms (a map source with ?nochevoverlay); hold it while the sheet moves
    const t0 = performance.now(),
      dur = ms * Math.max(0.35, Math.abs(target - from));
    // The map holds still while the sheet moves (no per-frame camera over the bridge), so a settle into another detent's framing (the map
    // view to the stop view on open, or back) is one native camera animation over the settle, started with it. Without it the new
    // framing landed as one instant jump when the sheet stopped (tilt, bearing and zoom at once). GL JS keeps its own path.
    const nextDetent = detentFor(target);
    if (this.hasPlace && this.animator && nextDetent !== this.mapDetent) {
      const rideTop = this.ride?.top(); // one read for both compared frames
      const before = this.sceneFrame(rideTop);
      this.mapDetent = nextDetent;
      if (!sameFraming(before, this.sceneFrame(rideTop))) this.animateNatively(dur);
    }
    this.settleTo = target;
    this.settleMs = dur;
    // Each step renders in its own frame: through setP's schedule() the frame showed the previous step's p, and one late frame on a phone
    // (the opening stop's first paint) then drew a p that was already ~150 ms old.
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / dur);
      if (k < 1) {
        this.p = from + (target - from) * (1 - (1 - k) ** 3);
        this.anim = requestAnimationFrame(step);
      } else {
        this.settling = false;
        this.p = target;
        if (!this.dragging) this.mapDetent = detentFor(target);
        this.a.setMarchPaused(this.dragging);
        if (!this.dragging) this.sheetMotion(false);
      }
      this.renderFrame();
    };
    this.anim = requestAnimationFrame(step);
  }
  private settleTo: DrawerStop = 0;
  private settleMs = 0;
  /** The settle running now: where it goes and how long it takes in all (ms, ease-out cubic), or null when none runs. */
  settleMotion(): { to: DrawerStop; ms: number } | null {
    return this.settling ? { to: this.settleTo, ms: this.settleMs } : null;
  }
  release(v: number) {
    let target = drawerTarget(this.p, v);
    if (target === 1 && this.onReleaseToPeek) {
      if (this.dragFromP < -0.5) target = 0;
      else if (this.onReleaseToPeek()) return;
    }
    this.settle(target);
  }
  sizes(): DrawerSizes {
    return { peek: this.peekPx, main: this.sheetPx, full: this.fullPx };
  }
  /**
   * Tween the stop-view target (place change, tab fallback, resize; the director's scene `anchor`). The target is immutable while dragging:
   * callers tween, never jump. `ms` 0: at once.
   */
  moveTarget(to: Camera, ms = SCENE_ANCHOR_MS): Promise<CameraOutcome> {
    this.cancelAnchor();
    if (this.animator && !this.reduced && ms > 0 && !this.dragging && !this.settling) {
      this.stop = { ...to, center: [to.center[0], to.center[1]] };
      return new Promise(resolve => this.animateNatively(ms, resolve));
    }
    const from = this.stop,
      t0 = performance.now();
    const set = (e: number) => {
      this.stop = {
        center: [from.center[0] + (to.center[0] - from.center[0]) * e, from.center[1] + (to.center[1] - from.center[1]) * e],
        zoom: from.zoom + (to.zoom - from.zoom) * e,
        pitch: from.pitch + (to.pitch - from.pitch) * e,
        bearing: from.bearing + (((to.bearing - from.bearing + 540) % 360) - 180) * e,
      };
      this.schedule();
    };
    if (this.reduced || ms <= 0) {
      set(1);
      return Promise.resolve('completed');
    }
    return new Promise(resolve => {
      this.anchorEnd = resolve;
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        set(1 - (1 - k) ** 3);
        if (k < 1) this.anchorAnim = requestAnimationFrame(step);
        else this.endAnchor('completed');
      };
      this.anchorAnim = requestAnimationFrame(step);
    });
  }
  /**
   * Route-mode camera fit/ease (the director's scene `fit`). Animates both the stop anchor and the free-map seed so a peek (free) and
   * half/full (stop) reveal the same target; `ms = 0` is the reduced-motion path. Resolves with the move's end (`rejected` while a ride
   * owns the camera).
   */
  // The per-frame stepping below is the GL JS fallback (MapAdapter has no `animateCamera`). DEPRECATED (the GL JS cutover, step 3.6): once GL JS runs behind
  // GlJsRenderer every transition is one camera command and this loop goes.
  easeCameraFrom(from: Camera, to: Camera, ms = 450): Promise<CameraOutcome> {
    if (this.ride) return Promise.resolve('rejected'); // the ride owns the camera
    cancelAnimationFrame(this.cameraAnim);
    if (this.reduced || ms <= 0) {
      this.cameraMoving = false;
      this.endCamera('interrupted');
      this.stop = { ...to, center: [to.center[0], to.center[1]] };
      if (this.hasPlace) this.free = { ...to, center: [to.center[0], to.center[1]] };
      this.renderCameraOnly();
      return Promise.resolve('completed');
    }
    if (this.animator) {
      this.stop = { ...to, center: [to.center[0], to.center[1]] };
      if (this.hasPlace) this.free = { ...to, center: [to.center[0], to.center[1]] };
      return new Promise(resolve => this.animateNatively(ms, resolve));
    }
    this.endCamera('interrupted');
    this.cameraMoving = true;
    const a = { ...from, center: [from.center[0], from.center[1]] as [number, number] },
      b = { ...to, center: [to.center[0], to.center[1]] as [number, number] };
    const bearing = ((b.bearing - a.bearing + 540) % 360) - 180,
      t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms),
        e = 1 - (1 - k) ** 3;
      const next: Camera = {
        center: [a.center[0] + (b.center[0] - a.center[0]) * e, a.center[1] + (b.center[1] - a.center[1]) * e],
        zoom: a.zoom + (b.zoom - a.zoom) * e,
        pitch: a.pitch + (b.pitch - a.pitch) * e,
        bearing: a.bearing + bearing * e,
      };
      this.stop = next;
      if (this.hasPlace) this.free = { ...next, center: [next.center[0], next.center[1]] };
      this.renderCameraOnly();
      if (k < 1) this.cameraAnim = requestAnimationFrame(step);
      else {
        this.cameraMoving = false;
        this.endCamera('completed');
      }
    };
    return new Promise(resolve => {
      this.cameraEnd = resolve;
      this.cameraAnim = requestAnimationFrame(step);
    });
  }
  /**
   * Enter a sheet mode from wherever the user is looking (the director's scene `open`): the sheet settles into the stop view in `ms`.
   * `free` explicitly seeds the peek/map camera.
   */
  enterStop(target: Camera, free?: Camera, ms = SCENE_OPEN_MS) {
    if (free) this.free = { ...free, center: [free.center[0], free.center[1]] };
    else if (!this.hasPlace || this.p > 0.98 || !this.free) this.free = this.a.camera(); // never capture the pitched stop camera as the 'free' map camera
    this.stop = target;
    this.hasPlace = true;
    this.threshold = true;
    this.p = 1;
    this.mapDetent = 1;
    this.interactivity.interactive(true);
    // A native map goes from where it is to the stop view in the settle's one animation, band included. Applying the map view's frame
    // first re-framed the map into the band above the coming sheet: an instant jump of a quarter screen before the sheet appeared.
    this.render(!this.animator || this.reduced);
    this.settle(0, ms);
  }
  /**
   * Close the open place in one movement: the sheet settles away to its handle while the map animates once to the plain map's framing
   * (the free camera, no sheet band). That is the frame `showFreeMap` then applies, so a native host, which drops a frame equal to its last
   * camera and band, sends nothing more. Settling to the stop's own map detent first left the band at the stop's peek, and the plain map's
   * band came as a second movement after it. Returns the movement's length (ms): the caller leaves the stop when it ends.
   */
  closeTo(ms = 300): number {
    const dur = this.reduced ? 0 : ms * Math.max(0.35, Math.abs(1 - this.p));
    const rideTop = this.ride?.top(); // one read for both compared frames
    const before = this.sceneFrame(rideTop);
    this.peekPx = HANDLE_PX;
    this.padRight = 0;
    this.mapDetent = 1; // the settle below then starts no animation of its own
    // From any detent, the lowest included (the sheet already at its peek: only the band changes).
    // GL JS has no native animator, and the settle never moves the camera: ease it here, or the map stayed tilted until the stop was left
    // and then snapped flat.
    if (this.hasPlace && !sameFraming(before, this.sceneFrame(rideTop)) && !this.animateNatively(dur) && this.free)
      this.easeCameraFrom(this.a.camera(), this.free, dur);
    this.settle(1, ms);
    return dur;
  }
  /** Leave stop view back to the free map exactly where the free camera is. */
  exitStop() {
    this.cancel();
    this.cancelAnchor();
    this.cancelCameraAnimation();
    this.dragging = false;
    this.a.setMarchPaused(false);
    this.hasPlace = false;
    this.interactivity.interactive(true);
    this.threshold = true;
  }
  showFreeMap(camera: Camera) {
    this.cancel();
    this.cancelAnchor();
    this.cancelCameraAnimation();
    this.hasPlace = false;
    this.threshold = true;
    this.p = 1;
    this.free = { ...camera, center: [camera.center[0], camera.center[1]] };
    const f = this.framed(sceneAt(1, this.sheetPx, this.stop, this.free, this.topPx, HANDLE_PX, 0), { kind: 'map' });
    this.a.apply(f);
    this.interactivity.interactive(true);
    // Free map and search bypass render(), so clear the old sheet's occlusion here.
    this.a.buses?.setObscured(false);
  }
}
export function bindSheet(
  sheet: HTMLElement,
  ctl: SceneController,
  cards: HTMLElement,
  routeInput: {
    mapActive: () => boolean;
    onClaim: () => void;
  },
) {
  type Drag = {
    startX: number;
    startY: number;
    startHeight: number;
    lastY: number;
    lastTime: number;
    velocity: number;
    dragging: boolean;
    fromCards: boolean;
    route: boolean;
    fromRouteList: boolean;
    detent: Detent;
    scrollTop: number;
    passThrough: boolean;
  };
  let drag: Drag | null = null;
  let suppressClick = false;
  let resetClick = 0;
  const blockDragClick = () => {
    suppressClick = true;
    clearTimeout(resetClick);
  };
  sheet.addEventListener(
    'click',
    e => {
      if (!suppressClick || e.detail === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  const routeList = () => sheet.querySelector<HTMLElement>('#route-sheet .rd-stops');
  const begin = (x: number, y: number, time: number, target: EventTarget | null) => {
    prof.on = perfOn();
    if (prof.on) {
      profReset();
      renderStatsTake();
      tlog('DRAG begin', undefined, { p: Math.round(ctl.p * 100) / 100, fromCards: cards.contains(target as Node) });
    }
    const el = target as Node | null;
    const route = sheet.classList.contains('is-route');
    if (route && routeInput.mapActive()) return;
    suppressClick = false;
    const list = route ? routeList() : null;
    drag = {
      startX: x,
      startY: y,
      startHeight: drawerHeight(ctl.p, ctl.sizes()),
      lastY: y,
      lastTime: time,
      velocity: 0,
      dragging: false,
      fromCards: cards.contains(el),
      route,
      fromRouteList: !!list?.contains(el),
      passThrough: false,
      detent: ctl.p <= -0.995 ? 'full' : ctl.p > 0.72 ? 'peek' : 'half',
      scrollTop: list?.scrollTop ?? 0,
    };
  };
  const move = (x: number, y: number, time: number): boolean => {
    if (!drag) return false;
    const dx = x - drag.startX,
      dy = y - drag.startY;
    if (!drag.dragging && !drag.passThrough && Math.hypot(dx, dy) >= 6) {
      if (drag.route) {
        const owner = routeGestureOwner({
          from: drag.fromRouteList ? 'list' : 'sheet',
          mapActive: routeInput.mapActive(),
          detent: drag.detent,
          scrollTop: drag.scrollTop,
          dx,
          dy,
        });
        if (owner === 'pending') return false;
        blockDragClick();
        if (owner === 'sheet' || owner === 'list') routeInput.onClaim();
        if (owner !== 'sheet') {
          drag.passThrough = true;
          return false;
        }
        ctl.cancel();
        drag.dragging = true;
        ctl.setDragging(true);
      } else if (drag.fromCards && ctl.p > 0.72 && Math.abs(dx) > Math.abs(dy)) {
        drag.passThrough = true;
        return false;
      }
      // At full height, allow the platform's native momentum scrolling unless pulling down from the top.
      else if (drag.fromCards && ctl.p <= -0.995 && (cards.scrollTop > 0 || dy < 0)) {
        drag.passThrough = true;
        return false;
      } else {
        ctl.cancel();
        drag.dragging = true;
        ctl.setDragging(true);
      }
    }
    if (!drag.dragging) return false;
    const tIn = nowMs();
    if (prof.on) {
      prof.lastInput = tIn;
      prof.inputs++;
    }
    const rawHeight = drag.startHeight - dy,
      sizes = ctl.sizes();
    ctl.setP(drawerProgress(rawHeight, sizes));
    // Continue the same upward gesture into the list after reaching full height.
    if (drag.fromCards && rawHeight > sizes.full) cards.scrollTop = rawHeight - sizes.full;
    const dt = Math.max(1, time - drag.lastTime);
    drag.velocity = 0.7 * drag.velocity + 0.3 * (((y - drag.lastY) / dt) * 1000);
    drag.lastY = y;
    drag.lastTime = time;
    if (prof.on) {
      const h = nowMs() - tIn;
      prof.handler += h;
      prof.maxHandler = Math.max(prof.maxHandler, h);
    }
    return true;
  };
  const finish = (velocity: number) => {
    const shouldRelease = drag?.dragging;
    if (shouldRelease) {
      ctl.setDragging(false);
      profSummary('end');
    }
    drag = null;
    if (shouldRelease) ctl.release(velocity);
    if (suppressClick)
      resetClick = window.setTimeout(() => {
        suppressClick = false;
      }, 0);
  };
  const end = () => finish(drag?.velocity ?? 0);
  sheet.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length === 1) begin(e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp, e.target);
    },
    { passive: true },
  );
  sheet.addEventListener(
    'touchmove',
    e => {
      if (e.touches.length !== 1 || !drag) return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      const dy = y - drag.startY;
      // Reserve the initial downward pull on browsers without directional touch-action, before native scrolling can start.
      const pullAtTop =
        drag.fromRouteList &&
        !drag.passThrough &&
        drag.detent === 'full' &&
        drag.scrollTop <= 0 &&
        dy >= 3 &&
        dy >= Math.abs(x - drag.startX);
      if ((move(x, y, e.timeStamp) || pullAtTop) && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', () => finish(0));
  sheet.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') begin(e.clientX, e.clientY, e.timeStamp, e.target);
  });
  sheet.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && move(e.clientX, e.clientY, e.timeStamp)) {
      if (!sheet.hasPointerCapture(e.pointerId)) sheet.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
  });
  sheet.addEventListener('pointerup', e => {
    if (e.pointerType !== 'touch') end();
  });
  sheet.addEventListener('pointercancel', e => {
    if (e.pointerType !== 'touch') finish(0);
  });
  // Pointer up can happen outside the sheet for a drag that did not claim pointer capture.
  window.addEventListener('pointerup', e => {
    if (e.pointerType !== 'touch' && drag) end();
  });
  return {
    isDragging: () => drag?.dragging === true,
    yieldToMap: () => {
      if (drag?.route) finish(0);
    },
    cancel: () => {
      drag = null;
    },
  };
}

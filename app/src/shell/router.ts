// shell/router: the one owner of navigation state (docs/architecture/app-shell.md#navigation-router-and-screen-lifecycle). Phase 1
// step 1.5a: it holds the history (`nav`), the mounted screen, the navigation epoch (once `routeEpoch`) and the deferred close, and is
// the only writer of them. It applies core/navigation's pure model and nothing else: bootstrap.ts's `apply*Frame` functions still do each
// transition, in their own order. Since 1.5b bootstrap.ts's `route` mirrors `nav.current` through `state`; since 1.5c every frame is shown
// through `show`, which calls the registered screen's `mount`; since 1.6 `show` bumps the epoch first and calls the leaving one's
// `unmount`.

import {
  back,
  closeToMap,
  dropTrip,
  initialNavigation,
  pushFrame,
  replaceCurrent,
  updateCurrent,
  type BackResult,
  type CameraSnapshot,
  type NavigationFrame,
  type NavigationState,
} from '../core/navigation';
import type { RouteDetail } from '../core/route-detail';
import { store, type ReadStore } from '../core/store';
import type { Cancel } from '../ports';

export type ScreenKind = NavigationFrame['kind'];
type FrameOf<K extends ScreenKind> = Extract<NavigationFrame, { kind: K }>;

/** Why a frame is shown: a new destination, Back, Close, a refresh of the same one, or (route only) a direction switch. */
export type ShowReason = 'navigate' | 'back' | 'close' | 'refresh' | 'direction';
export interface ShowOptions {
  /** Route: detail already built by the caller. */
  detail?: RouteDetail;
  /** Route: a card-to-route entry stages its motion. */
  stageCardMotion?: boolean;
}
/** What a screen is told when the router shows a frame. */
export interface ShowContext {
  /** The new navigation epoch (bumped by `show`, first, as each `apply*Frame` did). */
  epoch: number;
  /** The kind last shown: the screen being left, or the same kind for an in-place change. */
  from: ScreenKind;
  /**
   * What the leaving screen's `capture` returned before it was unmounted (the entering one may need what it showed). In a redirect, a
   * half-mounted screen that captures nothing passes on what the screen before it captured.
   */
  left: unknown;
}
/**
 * A destination the router shows (step 1.5c). `mount` is the screen's `apply*Frame` in bootstrap.ts. A screen releases its own session in
 * `unmount`, which the router calls when a different kind is shown (step 1.6): mounting never clears another screen's state.
 */
export interface Screen<K extends ScreenKind = ScreenKind> {
  readonly kind: K;
  mount(frame: FrameOf<K>, reason: ShowReason, opts: ShowOptions, ctx: ShowContext): void;
  /** Read what the entering screen needs from this one, before it is unmounted. */
  capture?(): unknown;
  /** Release everything this screen's session started. Called only when a different kind is shown; must be idempotent. */
  unmount?(next: NavigationFrame, ctx: ShowContext): void;
}
/** Every host shows the four core destinations; the journey planner (`plan`) only where it is wired (the page, not the L3 kernel). */
type Screens = { [K in Exclude<ScreenKind, 'plan'>]: Screen<K> } & { plan?: Screen<'plan'> };

export interface RouterState {
  nav: NavigationState;
  /** Increments on each transition (and some in-place refreshes): async work captures it and checks `isCurrent` before applying. */
  epoch: number;
  /** The screen whose frame is applied; a transition reads it to know what it is leaving. */
  mounted: ScreenKind;
}

/** A close that finishes after its animation (closePlace). Any other navigation finishes it first, so it cannot flip the screen later. */
interface PendingClose {
  cancel: Cancel;
  finish: () => void;
}

export class Router {
  private readonly s;
  readonly state: ReadStore<RouterState>;
  private pending: PendingClose | null = null;
  private screens: Screens | null = null;
  /** The kind `show` last showed. Not `mounted`, which bootstrap.ts also sets by hand (a typed search mounts 'search' without showing it). */
  private shown: ScreenKind;
  /** The context of the `show` whose mount is running, if any (a redirect shows again from inside it). */
  private active: ShowContext | null = null;
  /** What else keeps the app from being idle (an open stop, a card motion: bootstrap.ts says, step 4.4). */
  private busy: () => boolean = () => false;
  /** One-shot callbacks waiting for `whenIdle`, in the order they asked. */
  private idleWaiters: (() => void)[] = [];

  constructor(initial: NavigationFrame) {
    this.s = store<RouterState>({ nav: initialNavigation(initial), epoch: 0, mounted: initial.kind });
    this.state = { get: this.s.get, subscribe: this.s.subscribe };
    this.shown = initial.kind;
  }

  get nav(): NavigationState {
    return this.s.get().nav;
  }
  get epoch(): number {
    return this.s.get().epoch;
  }
  get mounted(): ScreenKind {
    return this.s.get().mounted;
  }

  /** A new root (the free map at boot): no history. */
  reset(frame: NavigationFrame): void {
    this.setNav(initialNavigation(frame));
  }
  push(frame: NavigationFrame): void {
    this.setNav(pushFrame(this.nav, frame));
  }
  replace(frame: NavigationFrame): void {
    this.setNav(replaceCurrent(this.nav, frame));
  }
  /** The screens of a trip that another one replaced leave the history. */
  dropTrip(trip: number): void {
    this.setNav(dropTrip(this.nav, trip));
  }
  /** In place, no history (scroll, detent, camera, selection). */
  update(fn: (frame: NavigationFrame) => NavigationFrame): void {
    this.setNav(updateCurrent(this.nav, fn));
  }
  /** In place, only when the current frame is a `kind` one. */
  patch<K extends ScreenKind>(kind: K, fn: (f: Extract<NavigationFrame, { kind: K }>) => Extract<NavigationFrame, { kind: K }>): void {
    this.update(f => (f.kind === kind ? fn(f as Extract<NavigationFrame, { kind: K }>) : f));
  }
  /** Back one destination; the history changes only when there is one to go back to. */
  back(): BackResult {
    const result = back(this.nav);
    if (result.changed) this.setNav(result.state);
    return result;
  }
  /** Close to the free map: the history is cleared. */
  closeToMap(camera: CameraSnapshot): void {
    this.setNav(closeToMap(this.nav, camera));
  }

  /** The destinations, once, at startup. */
  register(screens: Screens): void {
    if (this.screens) throw new Error('router: screens are already registered');
    for (const [kind, s] of Object.entries(screens))
      if (s.kind !== kind) throw new Error(`router: the '${kind}' screen says it is '${s.kind}'`);
    this.screens = screens;
  }
  /**
   * Show `frame` (usually `nav.current`) through its screen, the only caller of `mount`: a new epoch, then the screen last shown captures
   * and (if `frame` is another kind) unmounts, then `frame`'s screen mounts. A screen that redirects shows again from inside its mount:
   * the half-mounted screen is unmounted in turn.
   */
  show(frame: NavigationFrame, reason: ShowReason, opts: ShowOptions = {}): void {
    if (!this.screens) throw new Error('router: no screens registered');
    const epoch = this.bumpEpoch();
    const from = this.shown,
      leaving = this.screens[from] as Screen,
      entering = this.screens[frame.kind] as Screen | undefined;
    if (!entering) throw new Error(`router: no '${frame.kind}' screen registered`);
    const ctx: ShowContext = { epoch, from, left: leaving.capture ? leaving.capture() : this.active?.left };
    if (from !== frame.kind) leaving.unmount?.(frame, ctx);
    // Set before mount, so a redirect from inside it unmounts the half-mounted screen. Every path flushes a pending close before showing,
    // so no other show runs inside a mount that then carries on (which would leave `shown` naming the inner screen).
    this.shown = frame.kind;
    const outer = this.active;
    this.active = ctx;
    try {
      entering.mount(frame as never, reason, opts, ctx);
    } finally {
      this.active = outer;
    }
  }
  /** The kind `show` last showed. */
  get showing(): ScreenKind {
    return this.shown;
  }

  /** The frame of `kind` is now applied. */
  mount(kind: ScreenKind): void {
    if (this.mounted !== kind) this.s.set({ ...this.s.get(), mounted: kind });
  }
  /** A new navigation epoch: async work started under an older one must not apply. Returns the new epoch. */
  bumpEpoch(): number {
    const epoch = this.epoch + 1;
    this.s.set({ ...this.s.get(), epoch });
    return epoch;
  }
  isCurrent(epoch: number): boolean {
    return epoch === this.epoch;
  }

  /** A close is finishing its animation. */
  get closing(): boolean {
    return this.pending !== null;
  }
  /** Defer `finish` until `cancel`'s timer fires, or until the next navigation flushes it. Flushes any earlier one first. */
  deferClose(finish: () => void, schedule: (run: () => void) => Cancel): void {
    this.flushClose();
    const run = () => {
      if (this.pending !== entry) return;
      this.pending = null;
      finish();
    };
    const entry: PendingClose = { cancel: () => {}, finish: run };
    this.pending = entry;
    entry.cancel = schedule(run);
  }
  /** Finish a deferred close now (every navigation does this first). */
  flushClose(): void {
    const p = this.pending;
    if (!p) return;
    p.cancel();
    p.finish();
  }

  /**
   * The rest of the idle condition (step 4.4, docs/architecture/app-shell.md#app-level-stores): the screens' own busy states, such as an
   * open stop or a route card's staged motion. Set once at startup.
   */
  setBusy(busy: () => boolean): void {
    this.busy = busy;
  }
  /** No deferred close is finishing and nothing `setBusy` names is under way: a refreshed index may replace the catalog now. */
  get isIdle(): boolean {
    return !this.closing && !this.busy();
  }
  /**
   * Run `fn` once the app is idle: now (synchronously) if it is, else at the first `settle()` that finds it idle. Returns a cancel.
   * The adoption gate (src/app/catalog-adoption.ts) uses this form, so an index adopted at a settle point is in place before the code
   * after that point runs, as it was before the gate moved here.
   */
  whenIdle(fn: () => void): Cancel {
    if (this.isIdle) {
      fn();
      return () => {};
    }
    const entry = () => fn();
    this.idleWaiters.push(entry);
    return () => {
      this.idleWaiters = this.idleWaiters.filter(w => w !== entry);
    };
  }
  /** Resolves when no transition, deferred close, open stop or card motion is pending (the promise face of `whenIdle`). */
  idle(): Promise<void> {
    return new Promise(resolve => this.whenIdle(resolve));
  }
  /**
   * Something that kept the app busy may have ended (a stop or a close finished, a card motion settled, a destination without a stop
   * mounted): run the waiters if it is idle now. The screens call this where they called `applyPending` before step 4.4.
   */
  settle(): void {
    if (!this.idleWaiters.length || !this.isIdle) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const fn of waiters) fn();
  }

  private setNav(nav: NavigationState) {
    this.s.set({ ...this.s.get(), nav });
  }
}

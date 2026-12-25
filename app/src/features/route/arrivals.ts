// features/route/arrivals: the route sheet's arrivals poll and its list-idle repaint (Phase 2 step 2.5, the arrivals cluster).
// One poll per (index, route, direction) feeds the sheet's ETAs, with the loop's other-direction rows asked alongside; a scroll,
// touch, wheel or key on the list defers a repaint wanted meanwhile until the list has been idle for ROUTE_LIST_IDLE_MS, so a flick is
// never rebuilt under the finger and the sheet still lands on the current ETAs once it stops.
//
// Moved from main.ts without changing what runs when (recorded in the plan row). The poll loop (a route watch of services/arrivals since
// step 4.5) and the arrivals fetch come in through `RouteArrivalsDeps` by shape (features/ never import data/); bootstrap.ts keeps `connectionChanged` (shared with the stop poller),
// the sheet's render, the route highlight and the arrival camera, which it passes in.

import type { Clock, Cancel, Scheduler } from '../../ports';
import type { RouteDetail } from '../../core/route-detail';
import type { RouteFrame } from '../../core/navigation';
import type { ArrivalScope, ArrivalsResult, Direction, Id, StaticIndex } from '../../core/types';
import {
  matchRouteArrivals,
  routeArrivalRequest,
  routeLoopArrivalRequest,
  withRouteLoopArrivals,
  type RouteArrivals,
} from '../../core/route-arrivals';
import { routeEtaNeed } from '../../core/live-demand';
import { FRESH_MS } from '../../core/status';
import type { RouteArrivalPhase } from '../../ui/route-detail';

/** How long the list must be still before a deferred repaint runs. updateArrivalCamera waits the same. */
export const ROUTE_LIST_IDLE_MS = 350;
/** A scroll event this soon after a render, restore or reveal moved the list is the app's own, not the person's. */
export const ROUTE_PROGRAMMATIC_SCROLL_MS = 250;

/** What a manual refresh asked for, and whether it started a request (data/poller's RefreshResult). */
export type ArrivalRefresh = 'started' | 'busy' | 'backoff' | 'inactive';
/** The poll loop, by shape (data/poller's Poller): visibility, backoff and stopped-request invalidation are its own. */
export interface ArrivalPoller {
  readonly retryAt: number | null;
  setPaused(paused: boolean): void;
  start(): void;
  stop(): void;
  refresh(manual?: boolean): ArrivalRefresh;
  retryNow(): ArrivalRefresh;
}

export interface RouteArrivalPoll {
  index: StaticIndex;
  routeId: string;
  direction: Direction;
  poller: ArrivalPoller;
  arrivals: RouteArrivals | null;
  phase?: Exclude<RouteArrivalPhase, 'offline'>;
  /** Failure backoff deadline (ms epoch) for the sheet's retry countdown; null once a poll starts or succeeds. */
  retryAt?: number | null;
}

export interface RouteArrivalsDeps {
  /** The current static index (bootstrap.ts catIndex); a poll for another index is not current. */
  index(): StaticIndex;
  /** The current route frame, read when a poll answers. */
  frame(): RouteFrame | null;
  /** `?fixture=long`: geometry only, no arrivals feed. */
  geometryOnly: boolean;
  online(): boolean;
  /** The arrivals for these locations (services/arrivals `fetch`). */
  fetch(locationIds: Id[], scope: ArrivalScope): Promise<ArrivalsResult>;
  /**
   * A poll loop around `fetch` (services/arrivals: a `route` watch, which keeps the 20 s cadence floor). `scope` is the route's own
   * request's, which dates a result with no rows by the route's city. Only the state's phase is read.
   */
  poller(
    fetch: () => Promise<ArrivalsResult>,
    scope: ArrivalScope,
    onResult: (r: ArrivalsResult) => void,
    onError: (e: unknown, meta: { retryAt: number }) => void,
    onState: (s: { phase: string }) => void,
  ): ArrivalPoller;
  /** After new arrivals, in this order: the route's bus highlight, the arrival camera, then the repaint. */
  refreshHighlight(): void;
  updateArrivalCamera(): void;
  /** Whether a repaint can run at all: the route is mounted, the page is in view and no card's entry motion is running. */
  canRepaint(): boolean;
  /** A finger on the map or the sheet (bootstrap.ts routeInputActive). */
  inputActive(): boolean;
  /** Rebuild the sheet in place from the current frame (keeping the live list scroll). */
  render(): void;
  clock: Clock;
  scheduler: Scheduler;
}

export class RouteArrivalsController {
  /** The running poll, current or not (the `refreshRoutePoll` debug hook reads it raw). */
  poll: RouteArrivalPoll | null = null;
  private idle: Cancel | null = null;
  private repaintPending = false;
  private programmaticUntil = 0;

  constructor(private readonly d: RouteArrivalsDeps) {}

  /** The poll, if it is for this frame's route and direction on the current index. */
  current(frame: RouteFrame): RouteArrivalPoll | null {
    const poll = this.poll;
    return poll?.index === this.d.index() && poll.routeId === frame.routeId && poll.direction === frame.direction ? poll : null;
  }
  /** Stop polling. The list's busy window is not the poll's: it stays. */
  stop() {
    this.poll?.poller.stop();
    this.poll = null;
    this.repaintPending = false;
  }
  start(frame: RouteFrame, detail: RouteDetail) {
    if (this.current(frame)) return;
    this.stop();
    if (this.d.geometryOnly) return;
    const request = routeArrivalRequest(detail, frame.direction);
    if (!request.locationIds.length) return;
    // The loop after the last stop is the other direction's in the source: asked alongside, the worker serves both from one download.
    const loopRequest = routeLoopArrivalRequest(detail, frame.direction);
    // A loop-only failure is kept as 'failed': the previous loop rows stay with their own clocks and the sheet says so.
    let loopResult: ArrivalsResult | 'failed' | null = null;
    const active = () => {
      const frame = this.d.frame();
      const poll = frame && this.current(frame);
      return poll && poll.poller === poller ? poll : null;
    };
    const poller = this.d.poller(
      async () => {
        const [main, loop] = await Promise.all([
          this.d.fetch(request.locationIds, request.scope),
          loopRequest ? this.d.fetch(loopRequest.locationIds, loopRequest.scope).catch(() => 'failed' as const) : null,
        ]);
        loopResult = loop;
        return main;
      },
      request.scope,
      r => {
        const poll = active();
        if (!poll) return;
        poll.arrivals = withRouteLoopArrivals(matchRouteArrivals(request, r), loopRequest, loopResult, poll.arrivals);
        poll.phase = undefined;
        poll.retryAt = null;
        this.d.refreshHighlight();
        this.d.updateArrivalCamera();
        this.repaint();
      },
      (_e, meta) => {
        const poll = active();
        if (!poll) return;
        poll.phase = 'error';
        poll.retryAt = meta.retryAt;
        this.repaint();
      },
      s => {
        const poll = active();
        if (!poll || s.phase !== 'loading') return;
        // Back from a pause (the phone was locked): what is held is old, and the rows without a time say that new ones are coming.
        const paused = !poll.phase && this.d.clock.now() - (poll.arrivals?.fetchedAt ?? Infinity) > FRESH_MS;
        if (!poll.phase && !paused) return;
        poll.retryAt = null;
        const phase = paused || poll.phase === 'refreshing' ? 'refreshing' : poll.arrivals ? 'retrying' : 'loading';
        if (poll.phase !== phase) {
          poll.phase = phase;
          this.repaint();
        }
      },
    );
    this.poll = { index: this.d.index(), routeId: frame.routeId, direction: frame.direction, poller, arrivals: null, phase: 'loading' };
    poller.setPaused(routeEtaNeed({ routeId: frame.routeId, online: this.d.online() }) === 'paused');
    poller.start(); // the shared Poller owns visibility, backoff and stopped-request invalidation
  }
  /** The connection changed (bootstrap.ts connectionChanged, which repaints after the stop poller's retry). */
  connection(online: boolean) {
    if (!this.poll) return;
    this.poll.poller.setPaused(routeEtaNeed({ routeId: this.poll.routeId, online }) === 'paused');
    if (online) this.poll.poller.retryNow();
  }
  /** The sheet's retry button: asks now; the poller's state callback paints it. Pressed again within a moment, the note simply stays. */
  retry() {
    const frame = this.d.frame();
    const poll = frame && this.current(frame);
    if (poll && this.d.online()) poll.poller.refresh();
  }
  /**
   * A native .rd-stops scroll (including momentum) owns the list DOM: rebuilding #route-sheet mid-flick loses the flick and can reset the
   * list (PR 91 review). Wheel/touch/scroll/keyboard activity on the list marks it busy for a short idle window; a repaint wanted
   * meanwhile is deferred and applied by the idle timer, so once scrolling stops the sheet still lands on the current ETAs (never stale
   * beyond the idle window).
   */
  noteListActivity() {
    this.idle?.();
    this.idle = this.d.scheduler.after(ROUTE_LIST_IDLE_MS, () => {
      this.idle = null;
      if (this.repaintPending) this.repaint(); // idle now: apply the deferred tick/poll update
    });
  }
  listBusy(): boolean {
    return this.idle !== null;
  }
  /**
   * A render/restore/reveal scrolls the list programmatically; that scroll event is not the user scrolling and must not defer the next
   * repaint (it would land right where the user is acting).
   */
  noteProgrammaticScroll() {
    this.programmaticUntil = this.d.clock.now() + ROUTE_PROGRAMMATIC_SCROLL_MS;
  }
  /** A scroll of the list: the person's, unless the app just moved it. */
  noteListScroll() {
    if (this.d.clock.now() > this.programmaticUntil) this.noteListActivity();
  }
  repaint() {
    if (!this.d.canRepaint()) return;
    if (this.listBusy() || this.d.inputActive()) {
      this.repaintPending = true;
      return;
    } // keep scrolling: repaint on scroll idle
    this.repaintPending = false;
    this.d.render();
  }
  /** A sheet frame: a repaint deferred under the list or a finger runs once both are gone. */
  flushPending() {
    if (this.repaintPending && !this.listBusy() && !this.d.inputActive()) this.repaint();
  }
}
